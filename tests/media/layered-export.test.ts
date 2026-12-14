import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createConfig, type ServiceConfig } from '../../src/server/config.js';
import { renderExport, startExport, type ExportReceipt } from '../../src/server/export.js';
import { fingerprintFile } from '../../src/server/files.js';
import { JobQueue } from '../../src/server/jobs.js';
import { renderLayeredExport } from '../../src/server/layered-export.js';
import { MediaLibrary } from '../../src/server/library.js';
import { runProcess } from '../../src/server/process.js';
import { renderReference, validateReference } from '../../src/server/reference.js';
import { ProjectStore } from '../../src/server/storage.js';
import { HSL_BANDS, evaluateColorCurve } from '../../src/shared/advanced-color.js';
import { audioAssetSchema, type AudioAsset } from '../../src/shared/audio.js';
import {
  COLOR_CONTROLS,
  LOCAL_TONE_SETTINGS,
  NEUTRAL_COLOR,
  colorSchema,
  createColorSettings,
  isNeutralAdvancedColor,
  scalarColorValues,
  type ColorSettings,
} from '../../src/shared/color.js';
import { compositePixel } from '../../src/shared/composition.js';
import { estimateExportSpace } from '../../src/shared/export-space.js';
import {
  EXPORT_PROFILES,
  LAYERED_EXPORT_RESOURCES,
  exportAudioSample,
  needsLayeredExport,
  planExport,
  planLayeredExport,
} from '../../src/shared/export.js';
import {
  adjustmentAt,
  createAdjustment,
  gradeKeyAsLayerKey,
  layerKeyAsGradeKey,
  sourceGrades,
  type Adjustment,
  type ClipGrade,
  type GradeKeyframe,
} from '../../src/shared/grade.js';
import {
  EMPTY_KEY_VALUES,
  KEYFRAME_SETTINGS,
  evaluateLayerSetting,
  hasLayerKeys,
  type Interpolation,
  type LayerKeyValues,
  type LayerKeyframe,
  layerKeyframe,
  uniformKeyframe,
} from '../../src/shared/keyframes.js';
import type { MediaAsset } from '../../src/shared/media.js';
import {
  createClip,
  createLayer,
  createProject,
  projectSchema,
  type ProjectDocument,
  type VideoLayer,
} from '../../src/shared/model.js';
import { compileRetiming } from '../../src/shared/speed.js';
import {
  evaluateSpatial,
  SPATIAL_CHANNELS,
  type SpatialChannel,
  type SpatialKeyframe,
} from '../../src/shared/spatial.js';
import {
  calculateLayout,
  gradePosition,
  sampleSlots,
  sampleTimeline,
  type PreviewLayer,
  type TimelineLayout,
} from '../../src/shared/timeline.js';
import { framesToSeconds, PROJECT_FPS } from '../../src/shared/timing.js';
import { singleClipLane } from '../music-lanes.js';
import { observedJobBytes } from './scratch-observation.js';

// Observe actual native children; do not stub decoding, pipe backpressure or exits.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const enabled = process.env['PASCAP_MEDIA_TESTS'] === '1';
const WIDTH = 160;
const HEIGHT = 90;
const PIXELS = WIDTH * HEIGHT;
const FRAME_BYTES = PIXELS * 3;
// Existing positioned fixtures must keep their independent starts and widths.
function layer(id: string): VideoLayer {
  return createLayer(id, id, false);
}
function point(frame: number, values: Partial<LayerKeyValues>, interpolation: Interpolation = 'linear'): LayerKeyframe {
  return layerKeyframe(frame, { ...EMPTY_KEY_VALUES, ...values }, interpolation);
}
/** A clip grade or adjustment keyframe with only `values`. */
function gradePoint(
  frame: number,
  values: Partial<Omit<LayerKeyValues, 'opacity'>>,
  interpolation: Interpolation = 'linear',
): GradeKeyframe {
  return layerKeyAsGradeKey(point(frame, values, interpolation));
}
const NO_POSE = Object.fromEntries(SPATIAL_CHANNELS.map((channel) => [channel, null])) as Record<SpatialChannel, null>;
/** A track Transform keyframe keying only Opacity. */
function opacityKey(frame: number, opacity: number, interpolation: Interpolation = 'linear'): SpatialKeyframe {
  return uniformKeyframe(frame, { ...NO_POSE, opacity }, interpolation);
}
/** A track with base Opacity `opacity`. */
function faded(row: VideoLayer, opacity: number): VideoLayer {
  row.transform.base.opacity = opacity;
  return row;
}
/** An adjustment grading the whole film, from frame 0 to its end. */
function wholeFilm(project: ProjectDocument, color: ColorSettings, keyframes: GradeKeyframe[] = []): Adjustment {
  return { ...createAdjustment('look', 0, calculateLayout(project).duration), color, keyframes };
}

async function rawRgb(config: ServiceConfig, filename: string, range = 'tv'): Promise<Buffer> {
  return runProcess(config.ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-threads',
    '2',
    '-i',
    filename,
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-filter_threads',
    '2',
    '-vf',
    `scale=${WIDTH}:${HEIGHT}:flags=area:in_color_matrix=bt709:out_color_matrix=bt709:in_range=${range}:out_range=pc,format=rgb24`,
    '-threads',
    '2',
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
}

function pixelError(
  project: ProjectDocument,
  frame: number,
  actual: Uint8Array,
  originals: Map<string, Buffer>,
  layout: TimelineLayout,
): number {
  const order = new Map(project.layers.map((row, index) => [row.id, index]));
  const samples = [...sampleTimeline(project, frame, layout), ...sampleSlots(project, frame, layout)].sort(
    (left, right) => order.get(left.layerId)! - order.get(right.layerId)!,
  );
  let error = 0;
  for (let pixel = 0; pixel < PIXELS; pixel++) {
    const expected = compositePixel(samples, (sample) => {
      const bytes = originals.get(sample.mediaId)!;
      const offset = sample.sourceFrame * FRAME_BYTES + pixel * 3;
      return [bytes[offset]! / 255, bytes[offset + 1]! / 255, bytes[offset + 2]! / 255];
    });
    for (let channel = 0; channel < 3; channel++)
      error += Math.abs(actual[pixel * 3 + channel]! - expected[channel]! * 255);
  }
  return error / FRAME_BYTES;
}

function coverage(samples: PreviewLayer[]): number {
  let result = 0;
  for (const id of new Set(samples.map((sample) => sample.layerId))) {
    const group = samples.filter((sample) => sample.layerId === id);
    const alpha = group.reduce((sum, sample) => sum + sample.opacity * sample.blendWeight, 0);
    result = alpha + result * (1 - alpha);
  }
  return result;
}

describe.skipIf(!enabled)('current-schema layered native export · disposable synthetic sources only', () => {
  let root: string;
  let config: ServiceConfig;
  let jobs: JobQueue;
  let library: MediaLibrary;
  let assets: MediaAsset[];
  let originals: Map<string, Buffer>;
  let originalBytes: Buffer[];
  let music: AudioAsset;
  let savedPath: string;
  let savedBytes: Buffer;
  let successfulDirectory = '';
  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'pascap-layered-media-'));
    const sources = path.join(root, 'sources');
    await mkdir(sources);
    config = createConfig({ dataDir: path.join(root, 'cache') });
    jobs = new JobQueue();
    library = new MediaLibrary(config, jobs);
    await library.initialize();
    assets = [];
    for (let index = 0; index < 3; index++) {
      const filename = path.join(sources, `pattern-${index}.mp4`);
      // Four broad patches and large per-frame steps reveal wrong source sampling.
      // Native tags are attached to lavfi frames as well as to the encoder.
      await runProcess(config.ffmpeg, [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-n',
        '-f',
        'lavfi',
        '-i',
        `nullsrc=size=${WIDTH}x${HEIGHT}:rate=30000/1001,geq=lum='45+7*N+12*gte(X,80)+7*gte(Y,45)':cb='${100 + index * 12}+N+8*lt(X,80)':cr='${165 - index * 12}-2*N-7*gte(Y,45)',setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709`,
        '-frames:v',
        '20',
        '-an',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '8',
        '-pix_fmt',
        'yuv420p',
        '-threads',
        '2',
        '-filter_threads',
        '2',
        '-bf',
        '0',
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
      assets.push(await library.register(filename));
    }
    originals = new Map(
      await Promise.all(assets.map(async (asset) => [asset.id, await rawRgb(config, asset.sourcePath)] as const)),
    );
    originalBytes = await Promise.all(assets.map((asset) => readFile(asset.sourcePath)));
    const store = new ProjectStore(config.dataDir);
    const saved = createProject('saved-edits', 'User edits remain read-only');
    saved.clips = [createClip('saved-instance', assets[0]!.id, 2, 8)];
    const persisted = await store.save(saved, 0);
    savedPath = path.join(config.dataDir, 'projects', `${persisted.id}.json`);
    savedBytes = await readFile(savedPath);
    const musicPath = path.join(sources, 'short-selected-music.wav');
    await runProcess(config.ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-n',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=880:sample_rate=48000:duration=${framesToSeconds(20)}`,
      '-threads',
      '2',
      '-c:a',
      'pcm_s16le',
      musicPath,
    ]);
    music = audioAssetSchema.parse({
      id: 'layered-music',
      name: 'short-selected-music.wav',
      sourcePath: musicPath,
      fingerprint: await fingerprintFile(musicPath),
      content: null,
      metadata: {
        codec: 'pcm_s16le',
        sampleRate: 48000,
        channels: 1,
        durationSeconds: framesToSeconds(20),
        frameCount: 20,
      },
      status: 'registered',
      error: null,
      waveform: [],
    });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await jobs?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  function nativeArguments(offset: number): (readonly string[])[] {
    return vi
      .mocked(spawn)
      .mock.calls.slice(offset)
      .filter((call) => call[0] === config.ffmpeg)
      .map((call) => (call[1] ?? []) as readonly string[]);
  }
  function simple(frames = 4): ProjectDocument {
    const project = createProject('native-layered', 'Disposable layered export');
    project.layers.push(faded(layer('video-2'), 0.5));
    project.clips = [
      createClip('base', assets[0]!.id, 0, frames),
      { ...createClip('overlay', assets[1]!.id, 8, 10), layerId: 'video-2', start: 1 },
    ];
    return projectSchema.parse(project);
  }
  async function complete(project: ProjectDocument, profile: 'draft720' | 'final4k' = 'draft720') {
    const job = startExport(project, profile, library, (id) => {
      expect(id).toBe(music.id);
      return music;
    });
    const result = await jobs.wait(job.id);
    expect(result.state, result.message).toBe('completed');
    const directory = path.join(config.dataDir, 'renders', job.id);
    expect((await readdir(directory)).sort()).toEqual(['export.mp4', 'receipt.json']);
    const receipt = JSON.parse(await readFile(path.join(directory, 'receipt.json'), 'utf8')) as ExportReceipt;
    expect(receipt.snapshot).toEqual(project);
    expect(receipt.verification.frameCount).toBe(calculateLayout(project).duration);
    expect(receipt.verification).toMatchObject({
      width: EXPORT_PROFILES[profile].width,
      height: EXPORT_PROFILES[profile].height,
      codec: 'h264',
      pixelFormat: 'yuv420p',
      colorRange: 'tv',
      fullDecode: true,
      faststart: true,
    });
    return { directory, filename: path.join(directory, 'export.mp4'), receipt };
  }
  async function parity(project: ProjectDocument, filename: string): Promise<number> {
    const actual = await rawRgb(config, filename);
    const layout = calculateLayout(project);
    const duration = layout.duration;
    expect(actual).toHaveLength(duration * FRAME_BYTES);
    let maximum = 0;
    for (let frame = 0; frame < duration; frame++) {
      const mae = pixelError(
        project,
        frame,
        actual.subarray(frame * FRAME_BYTES, (frame + 1) * FRAME_BYTES),
        originals,
        layout,
      );
      expect(mae, `frame ${frame}: shared compositePixel RGB MAE ${mae} / 255`).toBeLessThan(4);
      maximum = Math.max(maximum, mae);
    }
    return maximum;
  }
  it.each(['draft720', 'final4k'] as const)(
    'routes an otherwise static maximum-point sharp curve to exact layered grading at %s',
    async (profile) => {
      const project = createProject('native-sharp', 'Synthetic valid narrow curve');
      project.clips = [createClip('sharp', assets[0]!.id, 0, 2)];
      const input = originals.get(assets[0]!.id)![(20 * WIDTH + 20) * 3]! / 255;
      expect(input).toBeGreaterThan(0);
      expect(input).toBeLessThan(1);
      project.clips[0]!.grade.color.curves.master = [
        ...Array.from({ length: 7 }, (_, i) => ({ x: (input * i) / 8, y: 0 })),
        { x: input - 1e-7, y: 0 },
        { x: input, y: 1 },
        ...Array.from({ length: 6 }, (_, i) => ({ x: input + ((1 - input) * (i + 1)) / 7, y: 1 })),
        { x: 1, y: 1 },
      ];
      expect(projectSchema.parse(project)).toEqual(project);
      expect(needsLayeredExport(project)).toBe(true);
      expect(() => planExport(project)).toThrow('layered exporter');
      const result = await complete(project, profile);
      // Grading a steep knee and resampling do not commute. Decode the original
      // at the production resolution before grading, then independently area-
      // average the graded pixels to the inspection grid. The old small-image
      // oracle amplified a one-byte decode/resampling difference into a step.
      const { width, height } = EXPORT_PROFILES[profile];
      const decoded = await runProcess(
        config.ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-threads',
          '2',
          '-i',
          assets[0]!.sourcePath,
          '-frames:v',
          '2',
          '-an',
          '-filter_threads',
          '2',
          '-vf',
          `scale=${width}:${height}:flags=bicubic:in_color_matrix=bt709:out_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24`,
          '-threads',
          '2',
          '-fps_mode',
          'passthrough',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        { maxBytes: width * height * 3 * 2 },
      );
      expect(decoded).toHaveLength(width * height * 3 * 2);
      const actual = await rawRgb(config, result.filename);
      expect(actual).toHaveLength(FRAME_BYTES * 2);
      const curve = project.clips[0]!.grade.color.curves.master;
      const values = Array.from({ length: 256 }, (_, byte) => evaluateColorCurve(curve, byte / 255) * 255);
      const factor = width / WIDTH;
      expect(Number.isInteger(factor)).toBe(true);
      expect(height / HEIGHT).toBe(factor);
      for (let frame = 0; frame < 2; frame++) {
        let error = 0;
        for (let y = 0; y < HEIGHT; y++)
          for (let x = 0; x < WIDTH; x++) {
            for (let channel = 0; channel < 3; channel++) {
              let sum = 0;
              for (let dy = 0; dy < factor; dy++)
                for (let dx = 0; dx < factor; dx++) {
                  const offset = ((frame * height + y * factor + dy) * width + x * factor + dx) * 3 + channel;
                  sum += values[decoded[offset]!]!;
                }
              error += Math.abs(actual[frame * FRAME_BYTES + (y * WIDTH + x) * 3 + channel]! - sum / (factor * factor));
            }
          }
        expect(error / FRAME_BYTES, `sharp-curve frame ${frame} after native input scaling`).toBeLessThan(4);
      }
      bounds(result.receipt);
      expect(result.receipt.verification.frameCount).toBe(2);
      expect(result.receipt.settings.layered).toMatchObject({ peakLutEntries: 0, lutBytes: 0, lutsGenerated: 0 });
      await unchanged();
    },
  );
  it.each(['draft720', 'final4k'] as const)(
    'exports full clip-grade HSL/curves with scalar keys at %s without resource growth',
    async (profile) => {
      const project = simple(3);
      const color = createColorSettings();
      color.temperature = 0.8;
      color.tint = -0.6;
      HSL_BANDS.forEach((band, i) => {
        color.hsl[band] = { hue: i % 2 ? 8 : -6, saturation: -0.12, lightness: 0.015 };
      });
      color.curves.master = [
        { x: 0, y: 0.02 },
        { x: 0.35, y: 0.4 },
        { x: 0.7, y: 0.75 },
        { x: 1, y: 0.98 },
      ];
      color.curves.blue = [
        { x: 0, y: 0.03 },
        { x: 1, y: 0.93 },
      ];
      // Each track's one clip carries its grade; the base clip shows source frame f at frame f.
      const [base, overlay] = project.clips;
      base!.grade = {
        color,
        keyframes: [
          gradePoint(0, { exposure: -0.15, temperature: -0.8 }),
          gradePoint(1, { tint: 0.7 }, 'ease-out'),
          gradePoint(2, { exposure: 0.25, temperature: 0.9, tint: -0.5 }),
        ],
      };
      overlay!.grade.color = { ...color, temperature: -0.75, tint: 0.85, hue: 12 };
      assertSharedSamples(project);
      const samples = sampleTimeline(project, 1);
      expect(samples).toHaveLength(2);
      expect(samples[0]!.grade.temperature).toBeCloseTo(0.05, 12);
      expect(samples[0]!.grade.tint).toBe(0.7);
      expect(samples[1]!.grade).toMatchObject({ temperature: -0.75, tint: 0.85 });
      const result = await complete(project, profile);
      await parity(project, result.filename);
      bounds(result.receipt);
      expect(result.receipt.verification.frameCount).toBe(3);
      expect(result.receipt.snapshot.clips[0]!.grade.color).toEqual(color);
      expect(result.receipt.settings.layered).toMatchObject({ peakLutEntries: 0, lutBytes: 0, lutsGenerated: 0 });
      for (const [index, asset] of assets.entries())
        expect(await readFile(asset.sourcePath)).toEqual(originalBytes[index]);
    },
    // Exact CPU grading of UHD frames; hosted runner speed is not a correctness bound.
    120_000,
  );
  function bounds(receipt: ExportReceipt): void {
    expect(receipt.settings.pipeline).toBe('sequential-layered');
    expect(receipt.settings.resources).toEqual(LAYERED_EXPORT_RESOURCES);
    const report = receipt.settings.layered!;
    expect(report.peakOriginalVideoDecoders).toBeLessThanOrEqual(1);
    expect(report.peakIntermediateVideoDecoders).toBeLessThanOrEqual(2);
    expect(report.peakVideoEncoders).toBe(1);
    expect(report.peakNativeVideoChildren).toBeLessThanOrEqual(3);
    expect(report.peakLosslessClipFiles).toBeLessThanOrEqual(2);
    expect(report.peakLosslessTimelineRepresentations).toBeLessThanOrEqual(3);
    expect(report.rawFrameBuffers).toBe(4);
    expect(report.rawBufferBytes).toBe(receipt.verification.width * receipt.verification.height * 22);
    expect(report.peakLutEntries).toBeLessThanOrEqual(2);
    expect(report.lutBytes).toBeLessThanOrEqual(LAYERED_EXPORT_RESOURCES.lutBytes * 2);
    expect(report.largestReadChunkBytes).toBeLessThanOrEqual(256 * 1024);
    const groups = receipt.snapshot.layers.filter(
      (row) => row.enabled && receipt.snapshot.clips.some((clip) => clip.layerId === row.id),
    ).length;
    expect(report.layerPasses).toBe(groups);
    expect(report.sourceOverPasses).toBe(Math.max(0, groups - 1));
    expect(LAYERED_EXPORT_RESOURCES).toMatchObject({
      maxOriginalVideoDecoders: 1,
      maxIntermediateVideoDecoders: 2,
      maxVideoEncoders: 1,
      maxNativeVideoChildrenPerPass: 3,
      maxLosslessClipsOnDisk: 2,
      maxLosslessTimelineRepresentations: 3,
      rawFrameBuffers: 4,
      rawBytesPerPixel: 22,
      maxInMemoryLuts: 2,
      lutBytes: 3_295_500,
    });
    const layout = calculateLayout(receipt.snapshot);
    expect(report.renderedClipIds).toEqual(
      layout.clips
        .filter((placed) => receipt.snapshot.layers.find((row) => row.id === placed.clip.layerId)!.enabled)
        .map((placed) => placed.clip.id),
    );
    expect(receipt.retiming).toHaveLength(report.renderedClipIds.length);
    expect(report.compositeFrames).toBe(layout.duration * Math.max(1, 2 * groups - 1));
    for (const [index, report] of receipt.retiming.entries()) {
      const placed = layout.clips.find((item) => item.clip.id === receipt.settings.layered!.renderedClipIds[index])!;
      const clip = placed.clip;
      expect(report.decodedFrames).toBe(clip.sourceOut - clip.sourceIn);
      expect(report.outputFrames).toBe(placed.retiming.duration);
      expect(report.rawFrameBuffers).toBe(1);
    }
  }
  async function unchanged(): Promise<void> {
    expect(await readFile(savedPath)).toEqual(savedBytes);
    for (const [index, asset] of assets.entries()) {
      expect(await fingerprintFile(asset.sourcePath)).toEqual(asset.fingerprint);
      expect(await readFile(asset.sourcePath)).toEqual(originalBytes[index]);
    }
  }

  /** Each track's Opacity keys stay in its Transform; its Color becomes the same keyed grade on each of its clips. */
  function concurrentTracks(count: 2 | 3): ProjectDocument {
    const project = createProject(`concurrent-${count}`, 'Synthetic independent track dissolves');
    const packed = faded({ ...createLayer('packed-track', 'Ripple track', true), openingFade: 1, closingFade: 1 }, 0.6);
    packed.transform.keyframes = [opacityKey(2, 0.35), opacityKey(6, 0.85, 'smooth'), opacityKey(14, 0.55, 'hold')];
    const packedGrade: ClipGrade = {
      color: { ...NEUTRAL_COLOR, contrast: 0.9, saturation: 0.8, whites: -0.2 },
      keyframes: [
        gradePoint(2, { exposure: -0.3, brightness: 0.015, hue: -20, blacks: 0.2 }),
        gradePoint(6, { exposure: 0.25, brightness: 0.06, hue: 20, blacks: -0.1 }, 'smooth'),
        gradePoint(14, { exposure: -0.1, brightness: 0.025, hue: -5, blacks: 0.1 }, 'hold'),
      ],
    };
    const packedLeft = { ...createClip('packed-left', assets[0]!.id, 2, 8, packed.id), start: 2 };
    const packedRight = createClip('packed-right', assets[1]!.id, 8, 14, packed.id);
    packedLeft.grade = structuredClone(packedGrade);
    packedRight.grade = structuredClone(packedGrade);
    packedLeft.speed = {
      mode: 'curve',
      keyframes: [
        { frame: 2, rate: 0.5, interpolation: 'linear' },
        { frame: 6, rate: 1.5, interpolation: 'smooth' },
        { frame: 14, rate: 0.75, interpolation: 'hold' },
      ],
    };
    packedRight.speed = {
      mode: 'curve',
      keyframes: [
        { frame: 8, rate: 1.25, interpolation: 'ease-in' },
        { frame: 11, rate: 2.5, interpolation: 'ease-out' },
        { frame: 14, rate: 1.5, interpolation: 'hold' },
      ],
    };
    packed.transitions = [{ leftId: packedLeft.id, rightId: packedRight.id, type: 'cross-dissolve', duration: 2 }];
    project.layers = [packed];
    project.clips = [packedLeft, packedRight];
    const overlap = calculateLayout(project).transitions[0]!;
    packedRight.start = overlap.start;

    const positioned = faded(
      { ...createLayer('positioned-track', 'Independent track', false), openingFade: 1, closingFade: 1 },
      0.4,
    );
    const positionedGrade: ClipGrade = {
      color: { ...NEUTRAL_COLOR, brightness: 0.025, contrast: 1.1, saturation: 0.7, blacks: 0.2 },
      keyframes: [
        gradePoint(2, { exposure: -0.2, hue: 25 }, 'ease-in'),
        gradePoint(9, { exposure: 0.3, hue: -20 }, 'hold'),
      ],
    };
    const positionedLeft = {
      ...createClip('positioned-left', assets[1]!.id, 1, 5, positioned.id),
      start: overlap.end - 4,
      grade: structuredClone(positionedGrade),
    };
    const positionedRight = {
      ...createClip('positioned-right', assets[0]!.id, 11, 15, positioned.id),
      start: overlap.start,
      grade: structuredClone(positionedGrade),
    };
    const afterGap = {
      ...createClip('after-gap', assets[1]!.id, 17, 19, positioned.id),
      start: positionedRight.start + 6,
      grade: structuredClone(positionedGrade),
    };
    positioned.transitions = [
      { leftId: positionedLeft.id, rightId: positionedRight.id, type: 'cross-dissolve', duration: 2 },
      { leftId: positionedRight.id, rightId: afterGap.id, type: 'cut', duration: 0 },
    ];

    const third = faded(
      { ...createLayer('third-track', 'Another Ripple track', true), openingFade: 1, closingFade: 1 },
      0.55,
    );
    third.transform.keyframes = [opacityKey(3, 0.2), opacityKey(9, 0.75, 'hold')];
    const thirdGrade: ClipGrade = {
      color: { ...NEUTRAL_COLOR, exposure: -0.2, hue: -15, saturation: 1.1 },
      keyframes: [gradePoint(3, { brightness: 0.015 }), gradePoint(9, { brightness: 0.07 }, 'hold')],
    };
    const thirdLeft = {
      ...createClip('third-left', assets[0]!.id, 4, 8, third.id),
      start: positionedLeft.start,
      grade: structuredClone(thirdGrade),
    };
    const thirdRight = {
      ...createClip('third-right', assets[1]!.id, 12, 16, third.id),
      start: overlap.start,
      grade: structuredClone(thirdGrade),
    };
    third.transitions = [{ leftId: thirdLeft.id, rightId: thirdRight.id, type: 'cross-dissolve', duration: 2 }];
    const empty = { ...createLayer('empty-track', 'Dormant timing', false), openingFade: 7, closingFade: 9 };
    const hidden = { ...createLayer('hidden-track', 'Hidden tail', false), enabled: false };
    // Exercise a positioned first track as well as a different arbitrary stack.
    project.layers = count === 2 ? [positioned, packed, empty, hidden] : [packed, third, positioned, empty, hidden];
    project.clips = [
      positionedRight,
      packedLeft,
      ...(count === 3 ? [thirdLeft] : []),
      afterGap,
      packedRight,
      positionedLeft,
      ...(count === 3 ? [thirdRight] : []),
    ];
    project.clips.push({
      ...createClip('hidden-tail', assets[2]!.id, 17, 19, hidden.id),
      start: calculateLayout(project).duration + 2,
    });
    return projectSchema.parse(project);
  }

  function assertSharedSamples(project: ProjectDocument): void {
    const layout = calculateLayout(project);
    for (let frame = 0; frame < layout.duration; frame++) {
      const item = adjustmentAt(project.adjustments, frame);
      for (const sample of sampleTimeline(project, frame, layout)) {
        const placed = layout.clips.find((item) => item.clip.id === sample.clipId)!;
        const row = project.layers.find((item) => item.id === sample.layerId)!;
        expect(sample.sourceFrame).toBe(placed.retiming.sourceAt(frame - placed.start));
        expect(Number.isSafeInteger(sample.sourceFrame)).toBe(true);
        expect(sample.sourceFrame).toBeGreaterThanOrEqual(placed.clip.sourceIn);
        expect(sample.sourceFrame).toBeLessThan(placed.clip.sourceOut);
        // Opacity follows the track Transform in project time.
        expect(sample.opacity).toBe(evaluateSpatial(row.transform, frame).opacity);
        expect(sample).not.toHaveProperty('layerOpacity');
        // The clip grade follows its footage; the adjustment, project time.
        const position = gradePosition(placed, frame - placed.start);
        const { grade } = placed.clip;
        for (const { key } of COLOR_CONTROLS) {
          expect(sample.grade[key]).toBe(evaluateLayerSetting(grade, key, position, grade.color[key]));
          expect(sample.color[key]).toBe(
            item ? evaluateLayerSetting(item, key, frame - item.start, item.color[key]) : NEUTRAL_COLOR[key],
          );
        }
      }
    }
  }

  function expectedLutGenerations(project: ProjectDocument): number {
    const layout = calculateLayout(project);
    const keys: string[] = [];
    let generated = 0;
    // Grades are requested only while independently rendering each group, in
    // chronological source order. RGBA16 source-over must request no further LUT.
    for (const row of project.layers.filter((row) => row.enabled)) {
      for (let frame = 0; frame < layout.duration; frame++) {
        const samples = sampleTimeline(project, frame, layout).filter((sample) => sample.layerId === row.id);
        if (coverage(samples) === 0) continue;
        for (const sample of samples) {
          // One LUT per chain of the clip grade and the adjustment; local tone stays out of its identity, and
          // HSL or curves take the exact grade instead.
          const stages = sourceGrades(colorSchema.parse(sample.grade), colorSchema.parse(sample.color)).stages.map(
            (stage) => ({ ...stage, shadows: 0, highlights: 0, hdr: 0, localContrast: 0 }),
          );
          if (!stages.every(isNeutralAdvancedColor)) continue;
          const key = JSON.stringify(stages);
          const previous = keys.indexOf(key);
          if (previous >= 0) keys.splice(previous, 1);
          else {
            generated++;
            if (keys.length === 2) keys.shift();
          }
          keys.push(key);
        }
      }
    }
    return generated;
  }

  async function losslessParity(project: ProjectDocument, filename: string): Promise<number> {
    const bytes = await runProcess(config.ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-threads',
      '2',
      '-i',
      filename,
      '-map',
      '0:v:0',
      '-an',
      '-filter_threads',
      '2',
      '-threads',
      '2',
      '-pix_fmt',
      'rgba64le',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    const actual = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
    const layout = calculateLayout(project);
    expect(bytes).toHaveLength(layout.duration * PIXELS * 8);
    let maximum = 0;
    for (let frame = 0; frame < layout.duration; frame++) {
      const samples = sampleTimeline(project, frame, layout);
      const expectedAlpha = coverage(samples);
      let error = 0;
      for (let pixel = 0; pixel < PIXELS; pixel++) {
        const expected = compositePixel(samples, (sample) => {
          const original = originals.get(sample.mediaId)!;
          const offset = sample.sourceFrame * FRAME_BYTES + pixel * 3;
          return [original[offset]! / 255, original[offset + 1]! / 255, original[offset + 2]! / 255];
        });
        const offset = (frame * PIXELS + pixel) * 4;
        for (let channel = 0; channel < 3; channel++)
          error += Math.abs(actual[offset + channel]! / 65535 - expected[channel]!) * 255;
        expect(Math.abs(actual[offset + 3]! - Math.round(expectedAlpha * 65535))).toBeLessThanOrEqual(2);
        if (!samples.length) expect(Array.from(actual.subarray(offset, offset + 4))).toEqual([0, 0, 0, 0]);
      }
      const mae = error / FRAME_BYTES;
      expect(mae, `Lossless shared track-group RGB frame ${frame}`).toBeLessThan(1);
      maximum = Math.max(maximum, mae);
    }
    return maximum;
  }

  async function exactPackets(filename: string, duration: number): Promise<void> {
    const bytes = await runProcess(config.ffprobe, [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_packets',
      '-show_entries',
      'packet=pts,dts,duration',
      '-of',
      'json',
      filename,
    ]);
    const packets = (
      JSON.parse(bytes.toString('utf8')) as { packets: { pts: number; dts: number; duration: number }[] }
    ).packets;
    expect(packets).toHaveLength(duration);
    for (const [frame, packet] of packets.entries())
      expect(packet).toEqual({ pts: frame * 1001, dts: frame * 1001, duration: 1001 });
  }

  it.each([2, 3] as const)(
    'renders %i simultaneous arbitrary-track dissolves with independent Ripple, source maps, grades and transparent holds',
    async (count) => {
      const project = concurrentTracks(count);
      const captured = structuredClone(project);
      const layout = calculateLayout(project);
      const active = project.layers.filter(
        (row) => row.enabled && layout.clips.some((placed) => placed.clip.layerId === row.id),
      );
      const overlap = layout.transitions.find((item) => item.layerId === 'packed-track')!;
      expect(project.layers.map((row) => row.ripple)).toContain(false);
      expect(project.layers.map((row) => row.ripple)).toContain(true);
      expect(project.layers.some((row) => row.id === 'video-1')).toBe(false);
      expect(active).toHaveLength(count);
      expect(layout.clips.find((placed) => placed.clip.id === 'packed-left')!.start).toBe(2);
      expect(layout.clips.find((placed) => placed.clip.id === 'positioned-left')!.start).toBe(
        project.clips.find((clip) => clip.id === 'positioned-left')!.start,
      );
      const gapLeft = layout.clips.find((placed) => placed.clip.id === 'positioned-right')!;
      const gapRight = layout.clips.find((placed) => placed.clip.id === 'after-gap')!;
      expect(gapRight.start - gapLeft.end).toBe(2);
      expect(layout.duration).toBe(layout.clips.find((placed) => placed.clip.id === 'hidden-tail')!.end);
      for (const row of active) {
        const transition = layout.transitions.find(
          (item) => item.layerId === row.id && item.transition.type === 'cross-dissolve',
        )!;
        expect([transition.start, transition.end]).toEqual([overlap.start, overlap.end]);
        const clips = layout.clips.filter((placed) => placed.clip.layerId === row.id);
        for (const frame of [clips[0]!.start, clips.at(-1)!.end - 1]) {
          const group = sampleTimeline(project, frame, layout).filter((sample) => sample.layerId === row.id);
          expect(group).toHaveLength(1);
          expect(group[0]!.brightness).toBe(0);
          expect(group[0]!.blendWeight).toBe(1);
          expect(coverage(group)).toBeGreaterThan(0);
        }
        for (let frame = overlap.start; frame < overlap.end; frame++) {
          const group = sampleTimeline(project, frame, layout).filter((sample) => sample.layerId === row.id);
          expect(group).toHaveLength(2);
          expect(group.map((sample) => sample.clipId)).toEqual([
            transition.transition.leftId,
            transition.transition.rightId,
          ]);
          expect(group.map((sample) => sample.blendWeight)).toEqual([
            1 - (frame - overlap.start) / 2,
            (frame - overlap.start) / 2,
          ]);
        }
      }
      expect(sampleTimeline(project, overlap.start + 1, layout)).toHaveLength(count * 2);
      for (const placed of layout.clips.filter((placed) => placed.clip.layerId === 'packed-track')) {
        expect(placed.retiming).toBe(compileRetiming(placed.clip, PROJECT_FPS));
        const steps = Array.from(
          { length: placed.duration },
          (_, offset) => placed.retiming.sourcePositionAt(offset + 1) - placed.retiming.sourcePositionAt(offset),
        );
        expect(new Set(steps.map((step) => step.toFixed(9))).size).toBeGreaterThan(1);
      }
      assertSharedSamples(project);
      const plan = planLayeredExport(project);
      expect(plan).not.toHaveProperty('primary');
      expect(plan).not.toHaveProperty('baseDuration');
      expect(plan.layers.map((row) => row.id)).toEqual(project.layers.map((row) => row.id));
      for (const row of plan.layers) {
        expect(row.plan.duration).toBe(
          layout.clips.filter((placed) => placed.clip.layerId === row.id).at(-1)?.end ?? 0,
        );
        expect(row.plan.clips.map((clip) => clip.clipId)).toEqual(row.clips.map((clip) => clip.clipId));
        for (const chunk of row.plan.chunks.filter((chunk) => chunk.kind === 'dissolve')) {
          expect(chunk.start).toBe(overlap.start);
          expect(chunk.duration).toBe(2);
          expect(project.clips[chunk.leftIndex]!.layerId).toBe(row.id);
          expect(project.clips[chunk.rightIndex]!.layerId).toBe(row.id);
        }
      }
      const work = await mkdtemp(path.join(root, 'concurrent-lossless-'));
      try {
        const result = await renderLayeredExport({
          document: project,
          plan,
          assets: project.clips.map((clip) => library.get(clip.mediaId)),
          ffmpeg: config.ffmpeg,
          directory: work,
          target: { ...EXPORT_PROFILES.draft720, width: WIDTH, height: HEIGHT },
          context: { id: randomUUID(), signal: new AbortController().signal, update: () => {} },
        });
        const [output] = result.chunks;
        expect(result.chunks).toEqual([{ filename: output!.filename, duration: layout.duration }]);
        expect(await readdir(work)).toEqual([output!.filename]);
        expect(result.report).toMatchObject({
          layerPasses: count,
          sourceOverPasses: count - 1,
          peakOriginalVideoDecoders: 1,
          peakIntermediateVideoDecoders: 2,
          peakVideoEncoders: 1,
          peakNativeVideoChildren: 3,
          peakLosslessClipFiles: 2,
          peakLosslessTimelineRepresentations: 3,
          rawFrameBuffers: 4,
          rawBufferBytes: PIXELS * 22,
          peakLutEntries: 2,
          lutBytes: 6_591_000,
          lutsGenerated: expectedLutGenerations(project),
          compositeFrames: layout.duration * (2 * count - 1),
          compositePixels: layout.duration * (2 * count - 1) * PIXELS,
        });
        expect(result.report.renderedClipIds).toEqual(
          layout.clips
            .filter((placed) => active.some((row) => row.id === placed.clip.layerId))
            .map((placed) => placed.clip.id),
        );
        expect(result.report.skippedLayerIds).toEqual(['hidden-track']);
        expect(result.retiming).toHaveLength(count * 2 + 1);
        for (const [index, report] of result.retiming.entries()) {
          const placed = layout.clips.find((placed) => placed.clip.id === result.report.renderedClipIds[index])!;
          expect(report).toMatchObject({
            decodedFrames: placed.clip.sourceOut - placed.clip.sourceIn,
            outputFrames: placed.duration,
            rawFrameBuffers: 1,
            frameBytes: FRAME_BYTES,
          });
          expect(report.largestReadChunkBytes).toBeLessThanOrEqual(256 * 1024);
        }
        await losslessParity(project, path.join(work, output!.filename));
      } finally {
        await rm(work, { recursive: true, force: true });
      }
      const result = await complete(project);
      bounds(result.receipt);
      await parity(project, result.filename);
      await exactPackets(result.filename, layout.duration);
      expect(result.receipt.settings.layered!.lutsGenerated).toBe(expectedLutGenerations(project));
      expect(result.receipt.settings.layered!.compositeFrames).toBe(layout.duration * (2 * count - 1));
      expect(result.receipt.sources.map((source) => source.id).sort()).toEqual(assets.map((asset) => asset.id).sort());
      expect(result.receipt.verification.hasAudio).toBe(false);
      const pixels = await rawRgb(config, result.filename);
      const tail = layout.clips
        .filter((placed) => active.some((row) => row.id === placed.clip.layerId))
        .reduce((end, placed) => Math.max(end, placed.end), 0);
      for (const frame of [
        0,
        1,
        gapLeft.end,
        gapLeft.end + 1,
        ...Array.from({ length: layout.duration - tail }, (_, index) => tail + index),
      ]) {
        expect(sampleTimeline(project, frame, layout)).toHaveLength(0);
        const bytes = pixels.subarray(frame * FRAME_BYTES, (frame + 1) * FRAME_BYTES);
        expect(bytes.reduce((sum, value) => sum + value, 0) / FRAME_BYTES).toBeLessThan(1);
      }
      expect(project).toEqual(captured);
      await unchanged();
    },
    120_000,
  );

  it('exports shared track opacity and ten independently participating color channels over clip speed curves across dissolves, gaps and hidden black holds', async () => {
    const project = createProject('native-compound', 'Compound keyed layers');
    project.layers.push(layer('video-2'), layer('video-3'), { ...layer('video-4'), enabled: false });
    faded(project.layers[0]!, 0.7);
    faded(project.layers[1]!, 0.6);
    faded(project.layers[2]!, 0.45);
    project.layers[0]!.transform.keyframes = [
      opacityKey(0, 0.3, 'smooth'),
      opacityKey(8, 0.8, 'ease-out'),
      opacityKey(12, 0.4),
      opacityKey(18, 0.9, 'hold'),
    ];
    project.layers[1]!.transform.keyframes = [
      opacityKey(0, 0.2, 'ease-in'),
      opacityKey(6, 0.85, 'smooth'),
      opacityKey(10, 0.8, 'smooth'),
      opacityKey(24, 0.45, 'hold'),
    ];
    // The ten channels animate independently in project time on an adjustment grading the whole film.
    const channels = [
      gradePoint(
        0,
        {
          temperature: -0.8,
          shadowTint: -0.6,
          exposure: -0.5,
          hue: -25,
          saturation: 0.7,
          vibrance: 0.3,
          whites: -0.4,
          blacks: -0.2,
        },
        'smooth',
      ),
      gradePoint(4, { brightness: 0.02, contrast: 1.1, tint: 0.6 }, 'ease-in'),
      gradePoint(
        8,
        { temperature: 0.9, exposure: 0.4, hue: 30, saturation: 1.2, vibrance: -0.25, whites: -0.35 },
        'ease-out',
      ),
      gradePoint(12, { brightness: 0.06, contrast: 1.25, blacks: -0.1, tint: -0.7, shadowTint: 0.5 }),
      gradePoint(18, { whites: 0.3, blacks: 0.15 }, 'hold'),
    ];
    // Shadows, Highlights and HDR are source-tap stages, covered by tests/media/spatial-transforms.test.ts.
    const local: readonly string[] = LOCAL_TONE_SETTINGS;
    for (const { key } of COLOR_CONTROLS.filter((control) => !local.includes(control.key))) {
      expect(hasLayerKeys({ keyframes: channels.map(gradeKeyAsLayerKey) }, key)).toBe(true);
      expect(channels.filter((keyframe) => keyframe.values[key] !== null).length).toBeGreaterThanOrEqual(2);
    }
    const left = createClip('left', assets[0]!.id, 2, 10);
    const right = createClip('right', assets[1]!.id, 3, 11);
    left.speed = { mode: 'constant', rate: 0.5 };
    right.speed = { mode: 'constant', rate: 2 };
    // A reversed dissolve source decodes through the chunked reverse path.
    right.reverse = true;
    left.grade.color = { ...NEUTRAL_COLOR, exposure: 0.2, brightness: 0.015, blacks: 0.05 };
    right.grade.color = structuredClone(left.grade.color);
    project.clips = [left, right];
    project.layers[0]!.transitions = [{ leftId: left.id, rightId: right.id, type: 'cross-dissolve', duration: 2 }];
    project.layers[0]!.openingFade = 1;
    project.layers[0]!.closingFade = 1;
    const baseEnd = calculateLayout(project).duration;
    // The upper tracks' own Color keys become their clips' grades, at source frames inside the 20-frame recordings.
    const upperGrade: GradeKeyframe[] = [
      gradePoint(0, { hue: 40, whites: -0.3, tint: -0.5 }, 'ease-in'),
      gradePoint(6, { exposure: 0.2, blacks: 0.15, temperature: 0.8 }, 'smooth'),
      gradePoint(10, { hue: -35, exposure: 0.4, whites: -0.1, tint: 0.65 }, 'smooth'),
      gradePoint(20, { hue: 15, blacks: -0.2, temperature: -0.6 }, 'hold'),
    ];
    const early = { ...createClip('early-overlay', assets[0]!.id, 1, 6), layerId: 'video-2', start: 2 };
    early.grade.keyframes = structuredClone(upperGrade);
    early.speed = {
      mode: 'curve',
      keyframes: [
        { frame: 1, rate: 0.7, interpolation: 'ease-in' },
        { frame: 4, rate: 2, interpolation: 'smooth' },
        { frame: 6, rate: 0.8, interpolation: 'hold' },
      ],
    };
    const late = {
      ...createClip('late-overlay', assets[1]!.id, 9, 13),
      layerId: 'video-2',
      start: baseEnd + 2,
    };
    late.speed = { mode: 'constant', rate: 1.25 };
    late.grade.keyframes = structuredClone(upperGrade);
    const top = { ...createClip('top-overlay', assets[0]!.id, 4, 9), layerId: 'video-3', start: 4 };
    top.grade.keyframes = [
      gradePoint(0, { brightness: 0.08, hue: -15, temperature: -0.7, tint: 0.8 }, 'ease-out'),
      gradePoint(
        12,
        { exposure: -0.2, blacks: 0.4, saturation: 1.3, brightness: -0.02, hue: 40, temperature: 0.5, tint: -0.6 },
        'hold',
      ),
    ];
    project.clips = [late, left, top, early, right]; // Flat indices deliberately differ from track/chronological order.
    project.layers[1]!.transitions = [{ leftId: early.id, rightId: late.id, type: 'cut', duration: 0 }];
    const hiddenStart = calculateLayout(project).clips.find((placed) => placed.clip.id === late.id)!.end + 2;
    const hidden = {
      ...createClip('hidden-only-source', assets[2]!.id, 17, 19),
      layerId: 'video-4',
      start: hiddenStart,
    };
    project.clips.push(hidden);
    project.adjustments = [wholeFilm(project, NEUTRAL_COLOR, channels)];
    const layout = calculateLayout(project);
    const earlyPlaced = layout.clips.find((placed) => placed.clip.id === early.id)!;
    expect(late.start).toBeGreaterThan(earlyPlaced.end);
    assertSharedSamples(project);
    const updates: number[] = [];
    let peakObservedClipFiles = 0;
    let sawLutFile = false;
    const diskSamples: number[] = [];
    const submit = jobs.submit.bind(jobs);
    const spy = vi.spyOn(jobs, 'submit').mockImplementation((kind, label, task, settled = null) =>
      submit(
        kind,
        label,
        async (context) =>
          task({
            ...context,
            update: (progress, message) => {
              updates.push(progress);
              context.update(progress, message);
              diskSamples.push(observedJobBytes(path.join(config.dataDir, 'renders', context.id)));
              const work = path.join(config.dataDir, 'renders', context.id, 'work');
              try {
                const names = readdirSync(work);
                peakObservedClipFiles = Math.max(
                  peakObservedClipFiles,
                  names.filter((name) => /^clip-\d+\.nut$/.test(name)).length,
                );
                sawLutFile ||= names.some((name) => name.endsWith('.cube'));
              } catch {
                /* Work has been removed before successful publication. */
              }
            },
          }),
        settled,
      ),
    );
    let result: Awaited<ReturnType<typeof complete>>;
    try {
      result = await complete(project);
    } finally {
      spy.mockRestore();
    }
    successfulDirectory = result.directory;
    bounds(result.receipt);
    expect(Math.max(...diskSamples)).toBeGreaterThan(0);
    console.log(
      `Native scratch observation (layered 720p): maximum ${Math.max(...diskSamples)} allocated file bytes at ${diskSamples.length} progress points; planning allowance ${estimateExportSpace(project, 'draft720').totalBytes} bytes. Directory metadata and between-sample peaks are not measured.`,
    );
    const maximumMae = await parity(project, result.filename);
    expect(result.receipt.settings.layered!.renderedClipIds).toEqual([
      'left',
      'right',
      'early-overlay',
      'late-overlay',
      'top-overlay',
    ]);
    expect(result.receipt.settings.layered!.skippedLayerIds).toEqual(['video-4']);
    expect(result.receipt.sources.map((source) => source.id).sort()).toEqual(assets.map((asset) => asset.id).sort());
    expect(result.receipt.settings.layered!.peakIntermediateVideoDecoders).toBe(2);
    expect(result.receipt.settings.layered!.peakLosslessTimelineRepresentations).toBe(3);
    expect(result.receipt.settings.layered!.peakLosslessClipFiles).toBe(2);
    expect(peakObservedClipFiles).toBeLessThanOrEqual(2);
    expect(sawLutFile).toBe(false);
    expect(updates.every((value, index) => index === 0 || value >= updates[index - 1]!)).toBe(true);
    const pixels = await rawRgb(config, result.filename);
    for (let frame = hiddenStart - 2; frame < result.receipt.verification.frameCount; frame++) {
      expect(sampleTimeline(project, frame)).toHaveLength(0);
      const bytes = pixels.subarray(frame * FRAME_BYTES, (frame + 1) * FRAME_BYTES);
      expect(bytes.reduce((sum, value) => sum + value, 0) / FRAME_BYTES).toBeLessThan(1);
    }
    await unchanged();
    console.log(
      `Layered compound RGB parity: ${result.receipt.verification.frameCount} frames, maximum MAE ${maximumMae.toFixed(4)} / 255; ${JSON.stringify(result.receipt.settings.layered)}`,
    );
  }, 120_000);

  it('grades each dissolve source by its own keyed clip grade, then the keyed adjustment, over slow motion and reverse', async () => {
    const project = createProject('native-clip-grades', 'Clip grades · synthetic');
    const left = createClip('graded-left', assets[0]!.id, 2, 12);
    const right = createClip('graded-right', assets[1]!.id, 4, 14);
    left.speed = { mode: 'constant', rate: 0.5 };
    right.reverse = true;
    left.grade = {
      color: { ...NEUTRAL_COLOR, temperature: 0.7, saturation: 1.25 },
      keyframes: [3, 9].map((frame, index) =>
        layerKeyAsGradeKey(
          layerKeyframe(frame, { ...EMPTY_KEY_VALUES, exposure: index ? 0.4 : -0.3, hue: index ? -20 : 15 }, 'smooth'),
        ),
      ),
    };
    right.grade = {
      color: { ...createColorSettings(), contrast: 1.2, blacks: 0.06 },
      keyframes: [layerKeyAsGradeKey(layerKeyframe(8, { ...EMPTY_KEY_VALUES, tint: 0.5 }, 'linear'))],
    };
    // HSL in one clip grade takes its source through the exact grade, in sequence with the adjustment's.
    right.grade.color.hsl.blue = { hue: 12, saturation: 0.3, lightness: -0.1 };
    project.clips = [left, right];
    const row = project.layers[0]!;
    row.transitions = [{ leftId: left.id, rightId: right.id, type: 'cross-dissolve', duration: 4 }];
    project.adjustments = [
      wholeFilm(project, { ...NEUTRAL_COLOR, exposure: 0.1, whites: -0.15 }, [
        gradePoint(0, { saturation: 0.9 }),
        gradePoint(20, { saturation: 1.1, temperature: -0.4 }, 'ease-in'),
      ]),
    ];
    const captured = projectSchema.parse(project);
    expect(needsLayeredExport(captured)).toBe(true);
    const layout = calculateLayout(captured);
    // The grade follows the footage: the left clip's held slow-motion images take eased values.
    const held = sampleTimeline(captured, 1, layout).find((sample) => sample.clipId === left.id)!;
    expect(held.sourceFrame).toBe(2);
    expect(held.grade.exposure).toBe(-0.3);
    const result = await complete(captured);
    const maximumMae = await parity(captured, result.filename);
    await unchanged();
    console.log(`Clip grade layered parity: maximum MAE ${maximumMae.toFixed(4)} / 255`);
  }, 120_000);

  it.each(['draft720', 'final4k'] as const)(
    'grades both dissolve sources once with a shared keyed adjustment, track opacity and black fades at %s',
    async (profile) => {
      const project = createProject(`row-appearance-${profile}`, 'Joint appearance · synthetic');
      const row = faded(project.layers[0]!, 0.8);
      row.openingFade = 1;
      row.closingFade = 1;
      row.transform.keyframes = [opacityKey(0, 0.65), opacityKey(4, 0.9)];
      const left = createClip('joint-left', assets[0]!.id, 1, 4);
      const right = { ...createClip('joint-right', assets[1]!.id, 5, 8), start: 2 };
      project.clips = [left, right];
      row.transitions = [{ leftId: left.id, rightId: right.id, type: 'cross-dissolve', duration: 1 }];
      const lower = layer('joint-lower');
      project.layers.unshift(lower);
      const lowerClip = createClip('lower', assets[2]!.id, 0, 5, lower.id);
      lowerClip.grade.color = { ...NEUTRAL_COLOR, temperature: 0.7, tint: -0.6 };
      project.clips.push(lowerClip);
      // The keyed Color grades the whole film: both dissolve sources take the same one at each project frame.
      project.adjustments = [
        wholeFilm(
          project,
          { ...NEUTRAL_COLOR, temperature: 0.9, tint: -0.7, contrast: 1.1, brightness: 0.02, saturation: 0.85 },
          [
            gradePoint(0, { exposure: 0.15, temperature: -1 }),
            gradePoint(1, { tint: 0.8 }, 'ease-in'),
            gradePoint(4, { exposure: -0.1, temperature: 1, tint: -0.9 }),
          ],
        ),
      ];
      const before = structuredClone(project);
      for (const frame of [0, 2, 4]) {
        const sources = sampleTimeline(project, frame).filter((sample) => sample.layerId === row.id);
        expect(sources.length).toBeGreaterThan(0);
        for (const source of sources) expect(source.color).toEqual(sources[0]!.color);
        expect(project.clips.every((clip) => !('color' in clip) && !('correction' in clip))).toBe(true);
      }
      assertSharedSamples(project);
      const result = await complete(project, profile);
      bounds(result.receipt);
      await parity(project, result.filename);
      expect(result.receipt.snapshot).toEqual(before);
      expect(project).toEqual(before);
    },
  );

  it('rejects every shared setting even at neutral values and keeps the two-clip 1x diagnostic restricted and read-only', async () => {
    const plain = createProject('native-reference-guard', 'Plain diagnostic validation');
    plain.clips = [
      createClip('reference-left', assets[0]!.id, 2, 6),
      createClip('reference-right', assets[1]!.id, 3, 7),
    ];
    plain.layers[0]!.transitions = [{ leftId: 'reference-left', rightId: 'reference-right', type: 'cut', duration: 0 }];
    expect(validateReference(plain, library).clips).toHaveLength(2);
    const neutral: LayerKeyValues = { ...scalarColorValues(NEUTRAL_COLOR), opacity: 1 };
    const variants: ((document: ProjectDocument) => void)[] = [
      // Even a neutral keyframe of a clip grade or of the track Transform's Opacity.
      ...KEYFRAME_SETTINGS.map(({ key }) => (document: ProjectDocument) => {
        if (key === 'opacity') document.layers[0]!.transform.keyframes = [opacityKey(20, neutral.opacity!, 'smooth')];
        else document.clips[0]!.grade.keyframes = [gradePoint(20, { [key]: neutral[key]! }, 'smooth')];
      }),
      (document) => {
        document.adjustments = [createAdjustment('neutral', 0, 4)];
      },
      (document) => {
        document.layers[0]!.enabled = false;
      },
      (document) => {
        document.layers[0]!.transform.base.opacity = 0.6;
      },
      (document) => {
        document.layers.push(layer('video-2'));
      },
      (document) => {
        document.layers[0]!.transform.base.opacity = 0.5;
      },
    ];
    const before = jobs.list();
    for (const change of variants) {
      const document = structuredClone(plain);
      change(document);
      const id = randomUUID();
      expect(needsLayeredExport(document)).toBe(true);
      expect(() => validateReference(document, library)).toThrow(/diagnostic reference/i);
      await expect(
        renderReference(document, library, { id, signal: new AbortController().signal, update: () => {} }),
      ).rejects.toThrow(/diagnostic reference/i);
      await expect(readdir(path.join(config.dataDir, 'renders', id))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(jobs.list()).toEqual(before);
    await unchanged();
  });

  it('preserves RGBA16 premultiplied color/coverage before H.264, including uniform track opacity during dissolves and transparent gaps', async () => {
    const project = simple(3);
    project.clips[0]!.sourceOut = 2;
    const right = createClip('right', assets[1]!.id, 5, 7);
    project.clips.push(right);
    project.layers[0]!.transitions = [{ leftId: 'base', rightId: 'right', type: 'cross-dissolve', duration: 1 }];
    project.layers[0]!.openingFade = 1;
    project.layers[0]!.closingFade = 1;
    faded(project.layers[0]!, 0.7);
    // Both dissolve sources of the lower track share one grade; the overlay has its own.
    for (const clip of [project.clips[0]!, right])
      clip.grade.color = {
        ...NEUTRAL_COLOR,
        temperature: 0.8,
        tint: -0.6,
        exposure: 0.2,
        brightness: 0.02,
        hue: -30,
        blacks: 0.2,
      };
    project.clips[1]!.grade.color = { ...NEUTRAL_COLOR, temperature: -0.7, tint: 0.9 };
    project.layers[1]!.transform.keyframes = [opacityKey(0, 0.2), opacityKey(4, 0.9, 'hold')];
    expect(
      sampleTimeline(project, 1)
        .filter((sample) => sample.layerId === 'video-1')
        .map((sample) => sample.opacity),
    ).toEqual([0.7, 0.7]);
    const work = path.join(config.dataDir, `raw-layered-${randomUUID()}`);
    await mkdir(work);
    try {
      const result = await renderLayeredExport({
        document: project,
        plan: planLayeredExport(project),
        assets: project.clips.map((clip) => library.get(clip.mediaId)),
        ffmpeg: config.ffmpeg,
        directory: work,
        target: { ...EXPORT_PROFILES.draft720, width: WIDTH, height: HEIGHT },
        context: { id: randomUUID(), signal: new AbortController().signal, update: () => {} },
      });
      const duration = calculateLayout(project).duration;
      const [output] = result.chunks;
      expect(result.chunks).toEqual([{ filename: output!.filename, duration }]);
      expect(await readdir(work)).toEqual([output!.filename]);
      const bytes = await runProcess(config.ffmpeg, [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-threads',
        '2',
        '-i',
        path.join(work, output!.filename),
        '-map',
        '0:v:0',
        '-an',
        '-filter_threads',
        '2',
        '-threads',
        '2',
        '-pix_fmt',
        'rgba64le',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        'pipe:1',
      ]);
      const actual = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
      expect(bytes).toHaveLength(duration * PIXELS * 8);
      let maximumMae = 0;
      for (let frame = 0; frame < duration; frame++) {
        const samples = sampleTimeline(project, frame);
        const expectedAlpha = coverage(samples);
        let error = 0;
        for (let pixel = 0; pixel < PIXELS; pixel++) {
          const expected = compositePixel(samples, (sample) => {
            const original = originals.get(sample.mediaId)!;
            const offset = sample.sourceFrame * FRAME_BYTES + pixel * 3;
            return [original[offset]! / 255, original[offset + 1]! / 255, original[offset + 2]! / 255];
          });
          const offset = (frame * PIXELS + pixel) * 4;
          for (let channel = 0; channel < 3; channel++)
            error += Math.abs(actual[offset + channel]! / 65535 - expected[channel]!) * 255;
          expect(Math.abs(actual[offset + 3]! - Math.round(expectedAlpha * 65535))).toBeLessThanOrEqual(2);
        }
        maximumMae = Math.max(maximumMae, error / FRAME_BYTES);
      }
      expect(maximumMae).toBeLessThan(1);
      expect(result.report.nativeVideoProcesses).toBeLessThan(40);
      console.log(`Lossless premultiplied RGBA16 maximum RGB MAE: ${maximumMae.toFixed(5)} / 255`);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  it('samples fade-through-black in output frames after animated grading without changing coverage', async () => {
    const project = simple(4);
    project.clips.push(createClip('right', assets[1]!.id, 11, 15));
    project.layers[0]!.transitions = [{ leftId: 'base', rightId: 'right', type: 'fade-through-black', duration: 5 }];
    project.layers[0]!.openingFade = 1;
    project.layers[0]!.closingFade = 1;
    // Animated grading in project time: an adjustment over the whole film.
    project.adjustments = [
      wholeFilm(project, { ...NEUTRAL_COLOR, brightness: 0.1, exposure: 0.4, whites: -0.2 }, [
        gradePoint(0, { brightness: 0.05, blacks: 0.5 }),
        gradePoint(3, { exposure: -0.2 }),
        gradePoint(6, { brightness: 0.1, exposure: 0.5, hue: 25, blacks: 0.3 }, 'hold'),
      ]),
    ];
    const spawnOffset = vi.mocked(spawn).mock.calls.length;
    const result = await complete(project);
    bounds(result.receipt);
    await parity(project, result.filename);
    // The final source-over writes H.264 directly; only earlier groups stay lossless.
    const native = nativeArguments(spawnOffset);
    expect(native.filter((args) => args.includes('libx264') && args.includes('pipe:0'))).toHaveLength(1);
    expect(native.filter((args) => args.includes('libx264') && !args.includes('pipe:0'))).toHaveLength(0);
    for (const frame of [3, 4]) {
      const base = sampleTimeline(project, frame).find((sample) => sample.layerId === 'video-1')!;
      expect(base.brightness).toBe(0);
      expect(base.blendWeight).toBe(1);
      expect(base.opacity).toBe(1);
    }
  });

  it('renders a black pause timeslot as track-owned coverage over lower footage', async () => {
    const project = createProject('native-pause', 'Black pause between overlay clips');
    project.layers.push(faded(layer('video-2'), 0.5));
    project.clips = [
      createClip('base', assets[0]!.id, 0, 12),
      { ...createClip('up-a', assets[1]!.id, 2, 6), layerId: 'video-2', start: 1 },
      { ...createClip('up-b', assets[2]!.id, 8, 12), layerId: 'video-2', start: 8 },
    ];
    project.layers[1]!.transitions = [{ leftId: 'up-a', rightId: 'up-b', type: 'fade-black-pause', fade: 2, pause: 3 }];
    const layout = calculateLayout(projectSchema.parse(project));
    expect(layout.transitions[0]!.slot).toEqual({ start: 5, end: 8 });
    const result = await complete(project);
    bounds(result.receipt);
    await parity(project, result.filename);
    for (const frame of [5, 6, 7]) {
      expect(sampleTimeline(project, frame).map((sample) => sample.layerId)).toEqual(['video-1']);
      expect(sampleSlots(project, frame)).toEqual([
        expect.objectContaining({ layerId: 'video-2', brightness: 0, opacity: 0.5 }),
      ]);
    }
  });

  it('renders single-layer animated grade/opacity and sampled source holds rather than silently taking the static path', async () => {
    const project = createProject('native-single-animated', 'Animated single layer');
    const clip = createClip('animated', assets[0]!.id, 5, 9);
    project.clips = [clip];
    clip.speed = { mode: 'constant', rate: 0.5 };
    project.layers[0]!.transform.keyframes = [opacityKey(0, 0.2, 'smooth'), opacityKey(7, 0.9, 'hold')];
    // The grade animates in project time, over the clip's held source frames.
    project.adjustments = [
      wholeFilm(project, NEUTRAL_COLOR, [
        gradePoint(0, { exposure: -1, hue: -20, brightness: 0, saturation: 1 }, 'smooth'),
        gradePoint(4, { exposure: 0.1, hue: 10, brightness: 0.03, saturation: 0.9 }),
        gradePoint(7, { exposure: 0.7, hue: 40, brightness: 0.06, saturation: 0.8 }, 'hold'),
      ]),
    ];
    expect(needsLayeredExport(project)).toBe(true);
    const spawnOffset = vi.mocked(spawn).mock.calls.length;
    const result = await complete(project);
    bounds(result.receipt);
    await parity(project, result.filename);
    // The only track's span encodes H.264 directly, without a lossless RGBA16 timeline.
    const native = nativeArguments(spawnOffset);
    expect(native.filter((args) => args.includes('ffv1') && args.includes('gbrap16le'))).toHaveLength(0);
    expect(native.filter((args) => args.includes('libx264') && args.includes('pipe:0'))).toHaveLength(1);
    expect(result.receipt.retiming[0]).toMatchObject({ decodedFrames: 4, outputFrames: 8 });
    // The same held original frame receives different grades at distinct project frames.
    expect(result.receipt.settings.layered!.lutsGenerated).toBe(8);
  });

  it('supports overlay-only projects, hidden primary footage and final opaque-black empty holds', async () => {
    for (const hiddenPrimary of [false, true]) {
      const project = createProject(`native-no-primary-${hiddenPrimary}`, 'Overlay only / hidden primary');
      project.layers.push(faded(layer('video-2'), 0.7));
      project.clips = [{ ...createClip('overlay', assets[1]!.id, 5, 7), layerId: 'video-2', start: 2 }];
      if (hiddenPrimary) {
        project.layers[0]!.enabled = false;
        project.clips.push(createClip('hidden-base', assets[0]!.id, 0, 7));
      }
      const result = await complete(project);
      bounds(result.receipt);
      await parity(project, result.filename);
      expect(result.receipt.settings.layered!.renderedClipIds).toEqual(['overlay']);
      expect(result.receipt.verification.frameCount).toBe(hiddenPrimary ? 7 : 4);
    }
    const project = simple(3);
    project.layers.forEach((layer) => {
      layer.enabled = false;
    });
    project.clips[1]!.start = 5;
    const result = await complete(project);
    bounds(result.receipt);
    await parity(project, result.filename);
    expect(result.receipt.retiming).toEqual([]);
    expect(result.receipt.settings.layered).toMatchObject({
      peakOriginalVideoDecoders: 0,
      originalDecoderProcesses: 0,
      lutsGenerated: 0,
      lutBytes: 0,
    });
  });

  it('renders three genuine UHD frames with three layers and bounded reusable raw/LUT memory', async () => {
    const uhdPath = path.join(root, 'sources', 'uhd-three-frames.mp4');
    await runProcess(config.ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-n',
      '-f',
      'lavfi',
      '-i',
      "nullsrc=size=3840x2160:rate=30000/1001,geq=lum='60+20*N+8*gte(X,1920)':cb='100+N':cr='165-2*N',setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
      '-frames:v',
      '3',
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '10',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      '2',
      '-filter_threads',
      '2',
      '-bf',
      '0',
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
      uhdPath,
    ]);
    const uhd = await library.register(uhdPath);
    originals.set(uhd.id, await rawRgb(config, uhdPath));
    const project = simple(3);
    project.layers.push(layer('video-3'));
    project.clips[0]!.mediaId = uhd.id;
    faded(project.layers[0]!, 0.8);
    project.clips[0]!.grade.color = { ...NEUTRAL_COLOR, exposure: 0.15, blacks: 0.25 };
    project.layers[1]!.transform.keyframes = [opacityKey(1, 0.7), opacityKey(2, 0.3, 'hold')];
    faded(project.layers[2]!, 0.6);
    const top = { ...createClip('uhd-top', assets[1]!.id, 4, 5), layerId: 'video-3', start: 2 };
    top.grade.keyframes = [
      gradePoint(3, { ...scalarColorValues(NEUTRAL_COLOR), brightness: 0.08, hue: -30 }),
      gradePoint(6, { ...scalarColorValues(NEUTRAL_COLOR), exposure: -0.3, saturation: 0.6 }, 'hold'),
    ];
    project.clips.push(top);
    const started = performance.now();
    const result = await complete(project, 'final4k');
    const elapsed = performance.now() - started;
    bounds(result.receipt);
    expect(result.receipt.verification.frameCount).toBe(3);
    expect(result.receipt.settings.layered!.rawBufferBytes).toBe(182_476_800);
    const maximumMae = await parity(project, result.filename);
    expect(uhd.metadata).toMatchObject({ width: 3840, height: 2160, frameCount: 3 });
    expect(await fingerprintFile(uhdPath)).toEqual(uhd.fingerprint);
    console.log(
      `Layered UHD: 3 frames, ${elapsed.toFixed(0)} ms end-to-end, maximum MAE ${maximumMae.toFixed(4)} / 255, raw ${result.receipt.settings.layered!.rawBufferBytes} bytes + LUT ${result.receipt.settings.layered!.lutBytes} bytes; ${JSON.stringify(result.receipt.settings.layered)}`,
    );
    const draft = await complete(project, 'draft720');
    bounds(draft.receipt);
    const draftMae = await parity(project, draft.filename);
    console.log(
      `UHD original downscaled/tagged BT.709 before animated grade: maximum 720p MAE ${draftMae.toFixed(4)} / 255`,
    );
  }, 120_000);

  it('exports all eight video tracks without multiplying decoder or raw-buffer peaks', async () => {
    const project = createProject('native-eight-layers', 'Eight synthetic video tracks');
    for (let index = 1; index < 8; index++) project.layers.push(layer(`video-${index + 1}`));
    project.layers.forEach((row, index) => faded(row, 0.4 + index * 0.06));
    // Each track's one clip carries its own grade.
    project.clips = project.layers.map((row, index) => {
      const clip = { ...createClip(`eight-${index}`, assets[index % 2]!.id, index + 1, index + 3), layerId: row.id };
      clip.grade.color = {
        ...NEUTRAL_COLOR,
        exposure: index * 0.025,
        brightness: index * 0.003,
        saturation: 0.8 + index * 0.02,
      };
      return clip;
    });
    const result = await complete(project);
    bounds(result.receipt);
    const maximumMae = await parity(project, result.filename);
    expect(result.receipt.settings.layered!.layerPasses).toBe(8);
    expect(result.receipt.settings.layered!.sourceOverPasses).toBe(7);
    expect(result.receipt.settings.layered!.originalDecoderProcesses).toBe(8);
    expect(result.receipt.settings.layered!.peakLosslessClipFiles).toBe(1);
    expect(result.receipt.settings.layered!.peakLosslessTimelineRepresentations).toBe(3);
    expect(result.receipt.settings.layered!.rawBufferBytes).toBe(1280 * 720 * 22);
    console.log(
      `Eight-track maximum RGB MAE: ${maximumMae.toFixed(4)} / 255; decoder peaks remain 1 original / 2 intermediate`,
    );
  });

  it('reuses selected-range 48 kHz music for a black conclusion beyond every video track OUT', async () => {
    const project = simple(4);
    project.clips[1]!.start = 5;
    project.music = [
      singleClipLane({
        id: 'layered-music-instance',
        mediaId: music.id,
        sourceIn: 2,
        sourceOut: 6,
        start: 1,
        duration: 12,
        gainDb: -6,
        fadeIn: 1,
        fadeOut: 3,
        loop: true,
      }),
    ];
    const result = await complete(project);
    bounds(result.receipt);
    await parity(project, result.filename);
    expect(result.receipt.timeline.duration).toBe(13);
    expect(result.receipt.verification.frameCount).toBe(13);
    expect(sampleTimeline(project, 12)).toEqual([]);
    expect(result.receipt.settings.audio[0]!.activeSamples).toBe(exportAudioSample(12));
    expect(result.receipt.settings.audio[0]!.videoSamples).toBe(exportAudioSample(13));
    expect(result.receipt.verification.audio).toMatchObject({ codec: 'aac', sampleRate: 48000, channels: 2 });
    expect(result.receipt.verification.audio!.durationErrorSeconds).toBeLessThanOrEqual(framesToSeconds(1));
    const { content: _content, ...captured } = music;
    expect(result.receipt.musicSources).toEqual([captured]);
    expect(await fingerprintFile(music.sourcePath)).toEqual(music.fingerprint);
    await unchanged();
  });

  it('owns the queued immutable snapshot without modifying originals or saved user edits', async () => {
    const project = simple(4);
    project.layers[1]!.transform.keyframes = [opacityKey(8, 0.4, 'hold')];
    const captured = structuredClone(project);
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const busy = jobs.submit('prepare', 'unit-only scheduling gate', async () => gate);
    let id = '';
    try {
      const job = startExport(project, 'draft720', library);
      id = job.id;
      expect(job.state).toBe('queued');
      project.title = 'Later user edit';
      project.layers[1]!.transform.base.opacity = 0;
      project.layers[1]!.transform.keyframes[0]!.values.opacity = 1;
      release();
      await jobs.wait(busy.id);
      const result = await jobs.wait(id);
      expect(result.state, result.message).toBe('completed');
      const receipt = JSON.parse(
        await readFile(path.join(config.dataDir, 'renders', id, 'receipt.json'), 'utf8'),
      ) as ExportReceipt;
      expect(receipt.snapshot).toEqual(captured);
      expect(project.title).toBe('Later user edit');
      expect(project.layers[1]!.transform.base.opacity).toBe(0);
      await unchanged();
    } finally {
      release();
    }
  });

  it.each(['rgb-group', 'rgba-merge'] as const)(
    'cancels concurrent dissolves during %s, closes every real native child and preserves unrelated scratch/outputs',
    async (stage) => {
      if (!successfulDirectory) successfulDirectory = (await complete(simple())).directory;
      const successfulMp4 = await readFile(path.join(successfulDirectory, 'export.mp4'));
      const successfulReceipt = await readFile(path.join(successfulDirectory, 'receipt.json'));
      const project = concurrentTracks(2);
      const captured = structuredClone(project);
      const layout = calculateLayout(project);
      const overlap = layout.transitions.find((item) => item.layerId === 'packed-track')!;
      const renderRoot = path.join(config.dataDir, 'renders');
      const unrelated = await mkdtemp(path.join(renderRoot, 'unrelated-scratch-'));
      // The store writes only this disposable sentinel, never an owner project.
      const sentinelStore = new ProjectStore(unrelated);
      await sentinelStore.save(createProject('sentinel', 'Unrelated scratch'), 0);
      const sentinelPath = path.join(unrelated, 'projects', 'sentinel.json');
      const sentinelBytes = await readFile(sentinelPath);
      const before = (await readdir(renderRoot)).sort();
      const spawnOffset = vi.mocked(spawn).mock.calls.length;
      const observed: ChildProcess[] = [];
      const closed = new Set<ChildProcess>();
      const submit = jobs.submit.bind(jobs);
      let canceled = false;
      let liveFiles: string[] = [];
      const targetMessage =
        stage === 'rgb-group'
          ? `Rendering track “Ripple track”: project frame ${overlap.start + 1} / ${layout.duration}`
          : `Compositing track packed-track: 1 / ${layout.duration} frames`;
      const spy = vi.spyOn(jobs, 'submit').mockImplementation((kind, label, task, settled = null) =>
        submit(
          kind,
          label,
          async (context) =>
            task({
              ...context,
              update: (progress, message) => {
                context.update(progress, message);
                if (canceled || message !== targetMessage) return;
                const work = path.join(renderRoot, context.id, 'work');
                const native = vi.mocked(spawn);
                for (let index = spawnOffset; index < native.mock.calls.length; index++) {
                  const call = native.mock.calls[index]!;
                  const result = native.mock.results[index]!;
                  if (call[0] !== config.ffmpeg || call[2]?.cwd !== work || result.type !== 'return') continue;
                  const child = result.value as ChildProcess;
                  if (child.exitCode !== null || child.signalCode !== null) continue;
                  observed.push(child);
                  child.once('close', () => {
                    closed.add(child);
                  });
                }
                expect(observed).toHaveLength(3);
                const readers = observed.filter((child) => child.stdout !== null);
                const encoders = observed.filter((child) => child.stdin !== null);
                expect(readers).toHaveLength(2);
                expect(encoders).toHaveLength(1);
                for (const child of readers) {
                  const args =
                    native.mock.calls[
                      native.mock.results.findIndex((result) => result.type === 'return' && result.value === child)
                    ]![1]!;
                  expect(args).toContain(stage === 'rgb-group' ? 'rgb24' : 'rgba64le');
                }
                liveFiles = readdirSync(work);
                if (stage === 'rgb-group')
                  expect(liveFiles.filter((name) => /^clip-\d+\.nut$/.test(name))).toHaveLength(2);
                else {
                  expect(liveFiles).toContain('group-0.nut');
                  expect(liveFiles).toContain('group-1.nut');
                  expect(liveFiles.filter((name) => /^clip-\d+\.nut$/.test(name))).toHaveLength(0);
                }
                canceled = true;
                jobs.cancel(context.id);
              },
            }),
          settled,
        ),
      );
      let id = '';
      try {
        const job = startExport(project, 'draft720', library);
        id = job.id;
        const result = await jobs.wait(id);
        expect(result.state, result.message).toBe('canceled');
        expect(canceled).toBe(true);
        expect(result.outputUrl).toBeNull();
        expect(result.receiptUrl).toBeNull();
        expect(liveFiles.length).toBeGreaterThan(0);
        expect(closed.size).toBe(3);
        for (const child of observed) {
          expect(closed.has(child)).toBe(true);
          expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
        }
        await expect(readdir(path.join(renderRoot, id))).rejects.toMatchObject({ code: 'ENOENT' });
        expect((await readdir(renderRoot)).sort()).toEqual(before);
        expect(await readFile(path.join(successfulDirectory, 'export.mp4'))).toEqual(successfulMp4);
        expect(await readFile(path.join(successfulDirectory, 'receipt.json'))).toEqual(successfulReceipt);
        expect(await readFile(sentinelPath)).toEqual(sentinelBytes);
        expect(project).toEqual(captured);
        await unchanged();
        expect(jobs.list().some((job) => job.state === 'queued' || job.state === 'running')).toBe(false);
      } finally {
        spy.mockRestore();
        await rm(unrelated, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it('cancels active layer composition, reaps native pipes and removes only the owned render directory', async () => {
    if (!successfulDirectory) successfulDirectory = (await complete(simple())).directory;
    const before = await readFile(path.join(successfulDirectory, 'export.mp4'));
    const submit = jobs.submit.bind(jobs);
    let canceled = false;
    const spy = vi.spyOn(jobs, 'submit').mockImplementation((kind, label, task, settled = null) =>
      submit(
        kind,
        label,
        async (context) =>
          task({
            ...context,
            update: (progress, message) => {
              context.update(progress, message);
              if (!canceled && message.startsWith('Compositing track')) {
                canceled = true;
                jobs.cancel(context.id);
              }
            },
          }),
        settled,
      ),
    );
    let id = '';
    try {
      const job = startExport(simple(12), 'draft720', library);
      id = job.id;
      const result = await jobs.wait(id);
      expect(result.state, result.message).toBe('canceled');
      expect(canceled).toBe(true);
      expect(result.outputUrl).toBeNull();
      expect(result.receiptUrl).toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect(await readdir(path.join(config.dataDir, 'renders'))).not.toContain(id);
    expect(await readFile(path.join(successfulDirectory, 'export.mp4'))).toEqual(before);
    await unchanged();
  });

  it('cleans failed native work, checks even hidden source identities, and refuses to overwrite an existing UUID', async () => {
    const ffmpeg = config.ffmpeg;
    let failedId = '';
    try {
      config.ffmpeg = '/no-such-layered-ffmpeg';
      const job = startExport(simple(), 'draft720', library);
      failedId = job.id;
      expect((await jobs.wait(job.id)).state).toBe('failed');
    } finally {
      config.ffmpeg = ffmpeg;
    }
    expect(await readdir(path.join(config.dataDir, 'renders'))).not.toContain(failedId);
    const project = simple();
    project.layers.push({ ...layer('video-3'), enabled: false });
    project.clips.push({ ...createClip('hidden', assets[2]!.id, 0, 1), layerId: 'video-3', start: 6 });
    const get = library.get.bind(library);
    const spy = vi.spyOn(library, 'get').mockImplementation((id) => {
      const asset = get(id);
      return id === assets[2]!.id ? { ...asset, fingerprint: { ...asset.fingerprint, digest: 'f'.repeat(64) } } : asset;
    });
    let hiddenId = '';
    try {
      const job = startExport(project, 'draft720', library);
      hiddenId = job.id;
      const result = await jobs.wait(job.id);
      expect(result.state).toBe('failed');
      expect(result.message).toMatch(/changed|identity|fingerprint/i);
    } finally {
      spy.mockRestore();
    }
    expect(await readdir(path.join(config.dataDir, 'renders'))).not.toContain(hiddenId);
    if (!successfulDirectory) successfulDirectory = (await complete(simple())).directory;
    const receipt = await readFile(path.join(successfulDirectory, 'receipt.json'));
    await expect(
      renderExport(simple(), 'draft720', library, {
        id: path.basename(successfulDirectory),
        signal: new AbortController().signal,
        update: () => {},
      }),
    ).rejects.toThrow('EEXIST');
    expect(await readFile(path.join(successfulDirectory, 'receipt.json'))).toEqual(receipt);
    await unchanged();
  });
});
