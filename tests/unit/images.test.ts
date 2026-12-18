import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { createConfig } from '../../src/server/config.js';
import { fingerprintFile } from '../../src/server/files.js';
import { audioAssetSchema } from '../../src/shared/audio.js';
import { imageFileUrl, type ImageAsset } from '../../src/shared/images.js';
import { mediaAssetSchema } from '../../src/shared/media.js';
import { PROJECT_SCHEMA_VERSION, projectSchema, type ProjectDocument } from '../../src/shared/model.js';
import type { OperationName } from '../../src/shared/operations/index.js';
import { upgradeProject } from '../../src/shared/project-migrations.js';
import { framesToSeconds, videoRate } from '../../src/shared/timing.js';

const FIXTURES = path.join(import.meta.dirname, '../fixtures/projects');

const roots: string[] = [];
const services: Awaited<ReturnType<typeof createApp>>[] = [];
const headers = { host: '127.0.0.1:4318', 'x-pascap-client': 'preview-lab' };

function op(name: OperationName, payload: object) {
  return { method: 'POST' as const, url: `/api/ops/${name}`, headers, payload };
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pascap-images-'));
  roots.push(root);
  const sources = path.join(root, 'sources');
  const dataDir = path.join(root, 'cache');
  await mkdir(sources);
  const config = createConfig({
    dataDir,
    webDir: path.join(root, 'absent-web'),
    port: 4318,
    allowedHosts: new Set(['127.0.0.1:4318']),
    allowedOrigins: new Set(['http://127.0.0.1:4318']),
    mediaRoots: [sources],
  });
  return { root, sources, dataDir, config };
}

async function writeExistingImage(
  sources: string,
  dataDir: string,
  id = 'legacy-image',
): Promise<{ image: ImageAsset; bytes: Buffer }> {
  const sourcePath = path.join(sources, 'legacy.jpg');
  const bytes = Buffer.from('existing image bytes');
  await writeFile(sourcePath, bytes);
  const image: ImageAsset = {
    id,
    name: path.basename(sourcePath),
    sourcePath,
    format: 'jpeg',
    width: 4000,
    height: 2250,
    fingerprint: await fingerprintFile(sourcePath),
    registeredAt: '2026-11-17T00:00:00.000Z',
  };
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'images.json'), `${JSON.stringify({ version: 1, images: [image] }, null, 2)}\n`);
  return { image, bytes };
}

/** Registers unit-only stand-ins for the recordings and music of a saved project, long enough for its ranges. */
async function registerSourcesOf(document: ProjectDocument, sources: string, dataDir: string): Promise<void> {
  const identity = async (name: string) => {
    const sourcePath = path.join(sources, name);
    await writeFile(sourcePath, `unit-only identity of ${name}`);
    return { sourcePath, fingerprint: await fingerprintFile(sourcePath) };
  };
  const videos = await Promise.all(
    document.media.videoIds.map(async (id) => {
      const frameRate = videoRate(document, id);
      return mediaAssetSchema.parse({
        id,
        name: `${id}.mp4`,
        ...(await identity(`${id}.mp4`)),
        content: null,
        metadata: {
          ...{ width: 320, height: 180, codec: 'h264', pixelFormat: 'yuv420p', frameRate, frameCount: 600 },
          durationSeconds: framesToSeconds(600, frameRate),
          ...{ colorPrimaries: 'bt709', colorTransfer: 'bt709', colorSpace: 'bt709', colorRange: 'tv' },
          hasAudio: false,
        },
        status: 'registered',
        error: null,
        prepared: null,
      });
    }),
  );
  const music = await Promise.all(
    document.media.audioIds.map(async (id) =>
      audioAssetSchema.parse({
        id,
        name: `${id}.wav`,
        ...(await identity(`${id}.wav`)),
        content: null,
        metadata: { codec: 'pcm_s16le', sampleRate: 48_000, channels: 2, durationSeconds: 20, frameCount: 600 },
        status: 'registered',
        error: null,
        waveform: [],
      }),
    ),
  );
  await writeFile(path.join(dataDir, 'videos.json'), JSON.stringify({ version: 3, assets: videos }));
  await writeFile(path.join(dataDir, 'music.json'), JSON.stringify({ version: 2, assets: music }));
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.app.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('existing image library data', () => {
  it('keeps existing images readable and leaves image and style registries untouched', async () => {
    const { sources, dataDir, config } = await fixture();
    const { image, bytes } = await writeExistingImage(sources, dataDir);
    const imageRegistry = await readFile(path.join(dataDir, 'images.json'));
    const stylesRegistry = Buffer.from('legacy styles are not read or rewritten\n');
    await writeFile(path.join(dataDir, 'styles.json'), stylesRegistry);
    await writeFile(path.join(sources, 'clip.mp4'), 'video bytes');
    const service = await createApp(config);
    services.push(service);
    const { app } = service;

    expect(await app.inject(op('list_images', {})).then((reply) => reply.json())).toEqual({
      images: [image],
      missing: [],
    });
    const served = await app.inject({ method: 'GET', url: imageFileUrl(image), headers });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('image/jpeg');
    expect(served.rawPayload).toEqual(bytes);

    const listing = await app.inject(op('browse_footage', { rootId: 'root-0' }));
    expect(listing.json().entries.map((entry: { name: string; kind: string }) => [entry.name, entry.kind])).toEqual([
      ['clip.mp4', 'video'],
    ]);
    for (const name of [
      'register_images',
      'register_image_path',
      'reference_still',
      'list_styles',
      'create_style',
      'delete_style',
      'browse_style_references',
    ]) {
      const reply = await app.inject({ method: 'POST', url: `/api/ops/${name}`, headers, payload: {} });
      expect(reply.statusCode, name).toBe(404);
    }
    expect(await readFile(path.join(dataDir, 'images.json'))).toEqual(imageRegistry);
    expect(await readFile(path.join(dataDir, 'styles.json'))).toEqual(stylesRegistry);
  });

  it('opens and saves a frozen project with images, keeping its images and both registries unchanged', async () => {
    const { sources, dataDir, config } = await fixture();
    const name = `schema-${PROJECT_SCHEMA_VERSION}.json`;
    const frozen = JSON.parse(await readFile(path.join(FIXTURES, name), 'utf8')) as ProjectDocument;
    expect(frozen.media.imageIds.length).toBeGreaterThan(0);
    await writeExistingImage(sources, dataDir, frozen.media.imageIds[0]);
    await registerSourcesOf(frozen, sources, dataDir);
    await writeFile(path.join(dataDir, 'styles.json'), 'legacy styles are not read or rewritten\n');
    await mkdir(path.join(dataDir, 'projects'));
    await writeFile(path.join(dataDir, 'projects', `${frozen.id}.json`), JSON.stringify(frozen));
    const registries = await Promise.all(
      ['images.json', 'styles.json'].map((file) => readFile(path.join(dataDir, file))),
    );
    const service = await createApp(config);
    services.push(service);
    const { app } = service;

    const loaded = await app.inject(op('load_project', { projectId: frozen.id }));
    expect(loaded.statusCode, loaded.body).toBe(200);
    const { document } = loaded.json<{ document: ProjectDocument }>();
    expect(document).toEqual(projectSchema.parse(upgradeProject(structuredClone(frozen))));
    const description = await app.inject(op('describe_project', { projectId: frozen.id, include: ['recordings'] }));
    expect(description.statusCode, description.body).toBe(200);
    expect(description.json()).not.toHaveProperty('images');
    const saved = await app.inject(op('save_project', { document, expectedRevision: document.revision }));
    expect(saved.statusCode, saved.body).toBe(200);
    const written = JSON.parse(await readFile(path.join(dataDir, 'projects', `${frozen.id}.json`), 'utf8'));
    expect(written.media).toEqual(frozen.media);
    expect(await Promise.all(['images.json', 'styles.json'].map((file) => readFile(path.join(dataDir, file))))).toEqual(
      registries,
    );
  });

  it('refuses to save a project whose image library holds an unregistered image', async () => {
    const { config } = await fixture();
    const service = await createApp(config);
    services.push(service);
    const { app } = service;
    const created = await app.inject(op('create_project', { title: 'Images' }));
    const { document } = created.json();
    const saved = await app.inject(
      op('save_project', {
        document: { ...document, media: { ...document.media, imageIds: ['unknown'] } },
        expectedRevision: 0,
      }),
    );
    expect(saved.statusCode).toBe(404);
    expect(saved.json().error).toBe('No image unknown is registered.');
  });
});
