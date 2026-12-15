import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { createConfig } from '../../src/server/config.js';
import { startExport } from '../../src/server/export.js';
import { layeredDecodeFilter } from '../../src/server/layered-export.js';
import { runProcess } from '../../src/server/process.js';
import { cropRgb8, FULL_FRAME_TARGET, originalFrameArgs } from '../../src/server/stills.js';
import { createAdjustment, createClipGrade } from '../../src/shared/grade.js';
import type { MediaAsset } from '../../src/shared/media.js';
import { createClip, createProject, projectSchema, type ProjectDocument } from '../../src/shared/model.js';
import { FULL_FRAME_VARIANTS, type FullFrameVariant } from '../../src/shared/full-frame.js';
import { decodeServicePng } from '../png.js';

const enabled = process.env['PASCAP_MEDIA_TESTS'] === '1';
const headers = { host: '127.0.0.1:4318', 'x-pascap-client': 'preview-lab' };
const { width: WIDTH, height: HEIGHT } = FULL_FRAME_TARGET;
const FRAME_BYTES = WIDTH * HEIGHT * 3;
/** Comparisons with the export's lossy H.264 at a reduced inspection size. */
const INSPECT = { width: 480, height: 270 };

describe.skipIf(!enabled)('full-resolution frames · disposable native fixture', () => {
  let root: string;
  let service: Awaited<ReturnType<typeof createApp>>;
  let asset: MediaAsset;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'pascap-full-frame-native-'));
    const sources = path.join(root, 'sources');
    await mkdir(sources);
    const config = createConfig({
      dataDir: path.join(root, 'cache'),
      webDir: path.join(root, 'absent-web'),
      port: 4318,
      allowedHosts: new Set(['127.0.0.1:4318']),
      allowedOrigins: new Set(['http://127.0.0.1:4318']),
      gpuCompositing: false,
    });
    service = await createApp(config);
    const filename = path.join(sources, 'pattern.mp4');
    // B-frames and short GOPs: a seeked decode must still reach the exact frame.
    await runProcess(config.ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-n',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=30000/1001',
      '-frames:v',
      '30',
      '-vf',
      'gblur=sigma=3,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=limited',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '18',
      '-bf',
      '2',
      '-g',
      '10',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      '2',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-colorspace',
      'bt709',
      '-color_range',
      'tv',
      '-video_track_timescale',
      '30000',
      filename,
    ]);
    const added = await service.library.addForEditing(filename);
    expect((await service.jobs.wait(added.job!.id)).state).toBe('completed');
    asset = service.library.get(added.asset.id);
  });
  afterAll(async () => {
    await service?.app.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function render(document: ProjectDocument, frame: number) {
    const response = await service.app.inject({
      method: 'POST',
      url: '/api/ops/render_full_frame',
      headers,
      payload: { document, frame },
    });
    expect(response.statusCode, response.body).toBe(200);
    const { key, width, height } = response.json<{ key: string; width: number; height: number }>();
    expect({ width, height }).toEqual({ width: WIDTH, height: HEIGHT });
    const images = {} as Record<FullFrameVariant, Buffer>;
    for (const variant of FULL_FRAME_VARIANTS) {
      const image = await service.app.inject({ method: 'GET', url: `/api/full-frame/${key}/${variant}`, headers });
      expect(image.statusCode).toBe(200);
      expect(image.headers['content-type']).toBe('image/png');
      const decoded = decodeServicePng(image.rawPayload);
      expect({ width: decoded.width, height: decoded.height }).toEqual({ width: WIDTH, height: HEIGHT });
      images[variant] = decoded.rgb;
    }
    return { key, images };
  }

  function project(): ProjectDocument {
    const document = createProject('full-frame', 'Full frame');
    document.media.videoIds = [asset.id];
    const clip = createClip('graded', asset.id, 0, 3);
    clip.grade.color.exposure = 0.4;
    clip.grade.color.temperature = 0.5;
    clip.detail = { sharpen: 0.4, clarity: 0, denoise: 0 };
    const adjustment = createAdjustment('cool', 0, 3);
    adjustment.color.tint = 0.4;
    adjustment.color.saturation = 1.3;
    return projectSchema.parse({ ...document, clips: [clip], adjustments: [adjustment] });
  }

  function inspected(rgb: Buffer): Promise<Buffer> {
    return runProcess(
      service.config.ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-s',
        `${WIDTH}x${HEIGHT}`,
        '-i',
        'pipe:0',
        '-vf',
        `scale=${INSPECT.width}:${INSPECT.height}:flags=area,format=rgb24`,
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { input: rgb },
    );
  }

  function exportedFrame(filename: string, frame: number): Promise<Buffer> {
    return runProcess(service.config.ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      filename,
      '-vf',
      `select=eq(n\\,${frame}),scale=${INSPECT.width}:${INSPECT.height}:flags=area:in_color_matrix=bt709:out_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
  }

  function meanError(left: Buffer, right: Buffer): number {
    expect(left).toHaveLength(right.length);
    let sum = 0;
    for (let index = 0; index < left.length; index++) sum += Math.abs(left[index]! - right[index]!);
    return sum / left.length;
  }

  it('decodes exactly the original frame the export reaches, across GOPs and B-frames', async () => {
    const forward = layeredDecodeFilter(
      { sourceIn: 0, sourceOut: 30, reverse: false, rate: asset.metadata.frameRate },
      asset,
      FULL_FRAME_TARGET,
    );
    for (const frame of [0, 1, 9, 10, 11, 17, 29]) {
      const seeked = await runProcess(service.config.ffmpeg, originalFrameArgs(asset, frame));
      const reference = await runProcess(service.config.ffmpeg, [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-i',
        asset.sourcePath,
        '-map',
        '0:v:0',
        '-an',
        '-vf',
        `${forward},select=eq(n\\,${frame})`,
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ]);
      expect(seeked.length, `frame ${frame}`).toBe(FRAME_BYTES);
      expect(seeked.equals(reference), `frame ${frame}`).toBe(true);
    }
  });

  // About 50 s on two cores: four 4K renders and a 4K export.
  it('renders the frame the 4K export shows, and each Original as the editor bypasses it', async () => {
    const graded = project();
    const before = await readFile(asset.sourcePath);
    const { images } = await render(graded, 1);

    const job = startExport(graded, 'final4k', service.library);
    expect((await service.jobs.wait(job.id)).state).toBe('completed');
    const exported = path.join(service.config.dataDir, 'renders', job.id, 'export.mp4');
    const shown = await inspected(images.graded);
    // The export's H.264 encode alone costs about 1.3; a neighboring frame differs by about 3.
    const errors = await Promise.all(
      [0, 1, 2].map(async (frame) => meanError(shown, await exportedFrame(exported, frame))),
    );
    expect(errors[1]).toBeLessThan(2);
    expect(errors[1]).toBeLessThan(Math.min(errors[0]!, errors[2]!));

    const withoutClipGrade = projectSchema.parse({
      ...graded,
      clips: graded.clips.map((clip) => ({
        ...clip,
        grade: createClipGrade(),
        detail: { ...clip.detail, sharpen: 0 },
      })),
    });
    const withoutAdjustments = projectSchema.parse({ ...graded, adjustments: [] });
    const plain = projectSchema.parse({ ...withoutClipGrade, adjustments: [] });
    expect(images.all.equals((await render(plain, 1)).images.graded)).toBe(true);
    expect(images.clip.equals((await render(withoutClipGrade, 1)).images.graded)).toBe(true);
    expect(images.adjustment.equals((await render(withoutAdjustments, 1)).images.graded)).toBe(true);
    expect(images.graded.equals(images.all)).toBe(false);
    expect(images.clip.equals(images.adjustment)).toBe(false);
    expect((await readFile(asset.sourcePath)).equals(before)).toBe(true);
  }, 150_000);

  it('crops an assistant still from the originals at original resolution, beside the ungraded one', async () => {
    const saved = await service.projects.save(project(), 0);
    const crop = { x: 1800, y: 1000, width: 240, height: 160 };
    const still = (payload: object) =>
      service.app.inject({
        method: 'POST',
        url: '/api/ops/still',
        headers,
        payload: { projectId: saved.id, frame: 1, ...payload },
      });
    const response = await still({ crop, resolution: 'original', compare: 'original' });
    expect(response.statusCode, response.body).toBe(200);
    const { image } = response.json<{ image: { data: string; width: number; height: number } }>();
    expect([image.width, image.height]).toEqual([2 * crop.width + 4, crop.height]);
    const shown = await runProcess(
      service.config.ffmpeg,
      ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      { input: Buffer.from(image.data, 'base64') },
    );
    const { images } = await render(saved, 1);
    const half = (left: number) => {
      const rows = Array.from({ length: crop.height }, (_, row) =>
        shown.subarray((row * image.width + left) * 3, (row * image.width + left + crop.width) * 3),
      );
      return Buffer.concat(rows);
    };
    // The JPEG encode alone costs about 1 / 255.
    expect(meanError(half(0), cropRgb8(images.all, crop, FULL_FRAME_TARGET))).toBeLessThan(2.5);
    expect(meanError(half(crop.width + 4), cropRgb8(images.graded, crop, FULL_FRAME_TARGET))).toBeLessThan(2.5);
    expect((await still({ resolution: 'original' })).statusCode).toBe(422);
    expect((await still({ resolution: 'original', crop: { ...crop, x: 3700 } })).statusCode).toBe(422);
  }, 90_000);

  it('keeps only the latest render readable', async () => {
    const first = await render(project(), 0);
    const second = await render(project(), 2);
    expect(second.images.graded.equals(first.images.graded)).toBe(false);
    const replaced = await service.app.inject({ method: 'GET', url: `/api/full-frame/${first.key}/graded`, headers });
    expect(replaced.statusCode).toBe(404);
    const unknown = await service.app.inject({ method: 'GET', url: `/api/full-frame/${second.key}/sepia`, headers });
    expect(unknown.statusCode).toBe(400);
    const outside = await service.app.inject({
      method: 'POST',
      url: '/api/ops/render_full_frame',
      headers,
      payload: { document: project(), frame: 3 },
    });
    expect(outside.statusCode).toBe(422);
  }, 90_000);
});
