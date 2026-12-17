import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { createConfig } from '../../src/server/config.js';
import { fingerprintFile } from '../../src/server/files.js';
import { imageFileUrl, type ImageAsset } from '../../src/shared/images.js';
import type { OperationName } from '../../src/shared/operations/index.js';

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

async function writeExistingImage(sources: string, dataDir: string): Promise<{ image: ImageAsset; bytes: Buffer }> {
  const sourcePath = path.join(sources, 'legacy.jpg');
  const bytes = Buffer.from('existing image bytes');
  await writeFile(sourcePath, bytes);
  const image: ImageAsset = {
    id: 'legacy-image',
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
    expect(
      (await app.inject({ method: 'POST', url: '/api/ops/register_images', headers, payload: {} })).statusCode,
    ).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/ops/list_styles', headers, payload: {} })).statusCode).toBe(
      404,
    );
    expect(await readFile(path.join(dataDir, 'images.json'))).toEqual(imageRegistry);
    expect(await readFile(path.join(dataDir, 'styles.json'))).toEqual(stylesRegistry);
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
