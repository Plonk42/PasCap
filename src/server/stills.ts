import { randomUUID } from 'node:crypto';
import type { MediaAsset } from '../shared/media.js';
import { type ColorSettings } from '../shared/color.js';
import { originalSample, type OriginalMode } from '../shared/composition.js';
import type { DetailSettings } from '../shared/detail.js';
import type { LumaFrame } from '../shared/detail-estimate.js';
import { EXPORT_PROFILES } from '../shared/export.js';
import { createClip, createProject, type ProjectDocument } from '../shared/model.js';
import { FULL_FRAME_RENDER_TIMEOUT_MS, FULL_FRAME_VARIANTS, type FullFrameVariant } from '../shared/full-frame.js';
import { forEachSerial } from '../shared/serial.js';
import { calculateLayout, sampleSlots, sampleTimeline, type TimelineLayout } from '../shared/timeline.js';
import { framesToSeconds, PROJECT_FPS, sameRate, sourceFrameRate, type FrameRate } from '../shared/timing.js';
import { analysisSize, type AnalysisFrame } from '../shared/white-balance.js';
import type { AssistantImageBudget, ServiceConfig } from './config.js';
import { originalErrorArgs } from './damage.js';
import { ServiceError } from './errors.js';
import { assertSourceIdentity } from './files.js';
import { startGpuCompositor, type GpuCompositor } from './gpu-compositor.js';
import type { JobQueue } from './jobs.js';
import { ColorLutCache } from './layered-color.js';
import { gpuSources, layeredDecodeFilter, sourceOverGroup, usesGpuKernel } from './layered-export.js';
import { composeLayerFrame, fittedContent, validateLayerGroup, type LayerFrameSource } from './layered-frame.js';
import { CompositorPool } from './layered-pool.js';
import type { MediaLibrary } from './library.js';
import { NATIVE_THREADS } from './native-threads.js';
import { encodePng } from './png.js';
import { runProcess } from './process.js';
import { excerptInputArgs } from './retime-process.js';

/** Stills compose at the 720p proxy size, the size the preview shows. */
export const STILL_SIZE = Object.freeze({ width: 1280, height: 720 });
const PIXELS = STILL_SIZE.width * STILL_SIZE.height;
/** Full-resolution frames compose from the originals as the final 4K export does. */
export const FULL_FRAME_TARGET = EXPORT_PROFILES.final4k;
/** The last render's images stay readable this long, unless the next render replaces them. */
const FULL_FRAME_RETENTION_MS = 30 * 60_000;
const MAX_IMAGE_BYTES = 1024 * 1024;
/** Calls rendering or waiting their turn. */
const MAX_QUEUED = 16;
const QUEUE_TIMEOUT_MS = 5 * 60_000;
const RENDER_TIMEOUT_MS = 120_000;

export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface JpegImage {
  mimeType: 'image/jpeg';
  data: string;
  width: number;
  height: number;
}
export interface FullFrameRender {
  key: string;
  frame: number;
  width: number;
  height: number;
}
type DecodeFrame = (asset: MediaAsset, sourceFrame: number, signal: AbortSignal) => Promise<Buffer>;
type Size = Readonly<{ width: number; height: number }>;
/** Stills come from the 720p proxies, or crops from the originals at the final 4K export size. */
export type StillResolution = 'proxy' | 'original';
const NEVER = new AbortController().signal;

function requiredCrop(crop: Crop | null): Crop {
  const { width, height } = FULL_FRAME_TARGET;
  if (!crop || crop.x + crop.width > width || crop.y + crop.height > height)
    throw new ServiceError(
      `A still at original resolution needs a crop: a 1:1 region within the ${width} × ${height} composition.`,
      422,
    );
  return crop;
}

/** Exactly proxy frame `sourceFrame`, fitted and padded like the layered export's decode, as RGB8. */
export function proxyFrameArgs(proxy: string, asset: MediaAsset, sourceFrame: number): string[] {
  const bounds = fittedContent(asset.metadata, STILL_SIZE);
  return decodeArgs(
    proxy,
    sourceFrame,
    asset.metadata.frameRate,
    `scale=${bounds.width}:${bounds.height}:flags=bicubic:in_color_matrix=bt709:out_color_matrix=bt709:` +
      `in_range=tv:out_range=pc,format=rgb24,` +
      `pad=${STILL_SIZE.width}:${STILL_SIZE.height}:${bounds.x}:${bounds.y}:black,setsar=1`,
  );
}

/**
 * Exactly original frame `sourceFrame`, decoded, repaired and fitted as the final 4K export decodes it, as RGB8:
 * a one-frame reversed excerpt is the export's own seeked decode.
 */
export function originalFrameArgs(asset: MediaAsset, sourceFrame: number): string[] {
  const excerpt = { sourceIn: sourceFrame, sourceOut: sourceFrame + 1, reverse: true, rate: asset.metadata.frameRate };
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    ...originalErrorArgs(asset),
    '-threads',
    NATIVE_THREADS,
    '-noautorotate',
    ...excerptInputArgs(excerpt),
    '-i',
    asset.sourcePath,
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-filter_threads',
    NATIVE_THREADS,
    '-vf',
    layeredDecodeFilter(excerpt, asset, FULL_FRAME_TARGET),
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ];
}

/**
 * Exactly proxy frame `sourceFrame` for analysis: RGBA at the size the editor reads it (`analysisSize`), as
 * the browser draws a decoded frame into a canvas, or full-range luma at the proxy's own size.
 */
export function analysisFrameArgs(
  proxy: string,
  size: { width: number; height: number },
  sourceFrame: number,
  rate: Readonly<FrameRate>,
  format: 'rgba' | 'gray',
): string[] {
  // Full chroma interpolation with accurate rounding comes closest to the browser's canvas readback.
  return decodeArgs(
    proxy,
    sourceFrame,
    rate,
    `scale=${size.width}:${size.height}:flags=area+accurate_rnd+full_chroma_int:` +
      `in_color_matrix=bt709:out_color_matrix=bt709:in_range=tv:out_range=pc,format=${format}`,
  );
}

function decodeArgs(proxy: string, sourceFrame: number, rate: Readonly<FrameRate>, filter: string): string[] {
  // A quarter frame early: accurate seeking keeps the first frame at or after the time, never one later.
  const seek = sourceFrame > 0 ? ['-ss', framesToSeconds(sourceFrame - 0.25, rate).toFixed(9)] : [];
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-threads',
    '2',
    ...seek,
    '-i',
    proxy,
    '-map',
    '0:v:0',
    '-frames:v',
    '1',
    '-an',
    '-vf',
    filter,
    '-f',
    'rawvideo',
    'pipe:1',
  ];
}

export interface ComposeContext {
  assetOf: (mediaId: string) => MediaAsset;
  decode: DecodeFrame;
  cache: ColorLutCache;
  signal: AbortSignal;
  pool?: CompositorPool | null;
  /** Decoded frames and the composition; the still size by default. */
  size?: Size;
  /** As the editor's Original preview in this mode: geometry, Opacity and fades remain. */
  original?: OriginalMode | null;
  /** Composes one track group instead of the CPU compositor, such as on the GPU. */
  composeGroup?: (group: Buffer, sources: readonly LayerFrameSource[]) => Promise<void>;
}

/**
 * Project frame `frame` as the layered export composes it: each enabled track one group,
 * source-over the tracks below, over opaque black; returns premultiplied RGBA16.
 * With a pool, every frame buffer is shared memory, as the workers require.
 */
export async function composeProjectFrame(
  document: ProjectDocument,
  layout: TimelineLayout,
  frame: number,
  {
    assetOf,
    decode,
    cache,
    signal,
    pool = null,
    size = STILL_SIZE,
    original = null,
    composeGroup = (group, sources) => composeLayerFrame(group, size, sources, cache, signal, pool),
  }: ComposeContext,
): Promise<Buffer> {
  const pixels = size.width * size.height;
  const allocate = (bytes: number): Buffer => (pool ? Buffer.from(new SharedArrayBuffer(bytes)) : Buffer.alloc(bytes));
  const shared = (frame: Buffer): Buffer => {
    if (!pool) return frame;
    const copy = allocate(frame.length);
    frame.copy(copy);
    return copy;
  };
  const accumulator = allocate(pixels * 8);
  const group = allocate(pixels * 8);
  const samples = sampleTimeline(document, frame, layout).map((sample) =>
    original ? originalSample(sample, original) : sample,
  );
  const slots = sampleSlots(document, frame, layout);
  // A timeslot draws geometry and coverage only: brightness 0 never reads its pixels.
  const blank = allocate(pixels * 3);
  const source = (sample: LayerFrameSource['sample'], rgb: Buffer): LayerFrameSource => {
    const { width, height } = assetOf(sample.mediaId).metadata;
    return { sample, rgb, original: { width, height }, bounds: fittedContent({ width, height }, size) };
  };
  await forEachSerial(document.layers, async (layer) => {
    const sources: LayerFrameSource[] = [];
    await forEachSerial(
      samples.filter((sample) => sample.layerId === layer.id),
      async (sample) => {
        const decoded = await decode(assetOf(sample.mediaId), sample.sourceFrame, signal);
        sources.push(source(sample, shared(decoded)));
      },
    );
    sources.push(...slots.filter((sample) => sample.layerId === layer.id).map((sample) => source(sample, blank)));
    if (!sources.length) return;
    group.fill(0);
    await composeGroup(group, sources);
    await sourceOverGroup(accumulator, group, signal);
  });
  return accumulator;
}

/** Drops coverage: over opaque black, premultiplied RGB is the picture. */
export function rgba16ToRgb8(frame: Buffer): Buffer {
  const input = new Uint16Array(frame.buffer, frame.byteOffset, frame.length / 2);
  const output = Buffer.alloc((input.length / 4) * 3);
  for (let pixel = 0, offset = 0; offset < input.length; pixel += 3, offset += 4) {
    output[pixel] = Math.round(input[offset]! / 257);
    output[pixel + 1] = Math.round(input[offset + 1]! / 257);
    output[pixel + 2] = Math.round(input[offset + 2]! / 257);
  }
  return output;
}

export function cropRgb8(frame: Buffer, crop: Crop, size: Size = STILL_SIZE): Buffer {
  if (crop.x + crop.width > size.width || crop.y + crop.height > size.height)
    throw new ServiceError(`The crop must lie within the ${size.width} × ${size.height} composition.`, 422);
  const output = Buffer.alloc(crop.width * crop.height * 3);
  for (let row = 0; row < crop.height; row++) {
    const start = ((crop.y + row) * size.width + crop.x) * 3;
    frame.copy(output, row * crop.width * 3, start, start + crop.width * 3);
  }
  return output;
}

/** Columns and rows of a contact sheet: as square as possible, filled row by row. */
export function sheetGrid(cells: number): { columns: number; rows: number } {
  const columns = Math.ceil(Math.sqrt(cells));
  return { columns, rows: Math.ceil(cells / columns) };
}

const SHEET_PADDING = 4;

function scaledHeight(width: number, source: { width: number; height: number }): number {
  return Math.max(2, Math.round((source.height * width) / source.width / 2) * 2);
}

/** Serial still and contact-sheet rendering from verified proxies; full-resolution frames from the originals. */
export class StillRenderer {
  readonly #cache = new ColorLutCache();
  #tail: Promise<unknown> = Promise.resolve();
  #pending = 0;
  #fullFrame: { key: string; images: ReadonlyMap<FullFrameVariant, Buffer>; expiry: NodeJS.Timeout } | null = null;
  constructor(
    private readonly config: Pick<ServiceConfig, 'ffmpeg'> & Partial<Pick<ServiceConfig, 'gpuCompositing' | 'chrome'>>,
    private readonly library: Pick<MediaLibrary, 'get' | 'proxyPath'>,
    private readonly jobs: Pick<JobQueue, 'list'>,
  ) {}

  /**
   * One render at a time; up to MAX_QUEUED calls wait their turn, each at most QUEUE_TIMEOUT_MS before it starts.
   * Refused while an export or reference job runs.
   */
  #run<T>(task: (signal: AbortSignal) => Promise<T>, renderTimeoutMs = RENDER_TIMEOUT_MS): Promise<T> {
    const busy = this.jobs
      .list()
      .find((job) => job.state === 'running' && (job.kind === 'export' || job.kind === 'reference'));
    if (busy) throw new ServiceError(`Pictures wait while “${busy.label}” renders; try again when it finishes.`, 409);
    if (this.#pending >= MAX_QUEUED)
      throw new ServiceError(
        `${MAX_QUEUED} pictures and estimates are already rendering or waiting, one at a time; try again when one finishes.`,
        503,
      );
    this.#pending++;
    const late = () =>
      new ServiceError(
        `Waited ${QUEUE_TIMEOUT_MS / 60_000} minutes behind other pictures and estimates, which render one at a time; try again.`,
        503,
      );
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(late());
      }, QUEUE_TIMEOUT_MS);
    });
    const result = this.#tail.then(() => {
      clearTimeout(timer);
      if (expired) throw late();
      return task(AbortSignal.timeout(renderTimeoutMs));
    });
    this.#tail = result.catch(() => undefined);
    return Promise.race([result, timedOut]).finally(() => {
      this.#pending--;
    });
  }

  readyAsset(mediaId: string): MediaAsset {
    const asset = this.library.get(mediaId);
    if (asset.status !== 'ready' || !asset.prepared)
      throw new ServiceError(`Recording ${asset.name} has no verified proxy yet; prepare it first.`, 409);
    return asset;
  }

  readonly #decode: DecodeFrame = async (asset, sourceFrame, signal) =>
    this.#decodeRaw(
      asset,
      sourceFrame,
      proxyFrameArgs(this.library.proxyPath(asset), asset, sourceFrame),
      PIXELS * 3,
      signal,
    );

  async #decodeRaw(
    asset: MediaAsset,
    sourceFrame: number,
    args: string[],
    bytes: number,
    signal: AbortSignal,
  ): Promise<Buffer> {
    if (sourceFrame >= asset.metadata.frameCount)
      throw new ServiceError(`Recording ${asset.name} has ${asset.metadata.frameCount} frames.`, 422);
    const raw = await runProcess(this.config.ffmpeg, args, { signal, maxBytes: bytes });
    if (raw.length !== bytes)
      throw new ServiceError(`Recording ${asset.name} did not deliver source frame ${sourceFrame}.`, 500);
    return raw;
  }

  /** RGB8 compositions of project frames, decoded from the proxies of the clips they show. */
  async #projectFrames(
    document: ProjectDocument,
    frames: readonly number[],
    signal: AbortSignal,
    ungraded = false,
  ): Promise<Buffer[]> {
    const layout = calculateLayout(document);
    const outside = frames.find((frame) => frame >= layout.duration);
    if (outside !== undefined)
      throw new ServiceError(`Frame ${outside} is outside the project, which has ${layout.duration} frames.`, 422);
    const pictures: Buffer[] = [];
    // Local tone and Detail cost about 3 s per 720p frame in process, 1 s on the pool.
    const pool = CompositorPool.forHost();
    try {
      await forEachSerial(frames, async (frame) => {
        const composed = await composeProjectFrame(document, layout, frame, {
          assetOf: (mediaId) => this.readyAsset(mediaId),
          decode: this.#decode,
          cache: this.#cache,
          signal,
          pool,
          original: ungraded ? 'all' : null,
        });
        pictures.push(rgba16ToRgb8(composed));
      });
    } finally {
      await pool?.close();
    }
    return pictures;
  }

  async #encode(
    pictures: readonly Buffer[],
    size: { width: number; height: number },
    cellWidth: number,
    signal: AbortSignal,
    columnCount?: number,
  ): Promise<JpegImage> {
    const cellHeight = scaledHeight(cellWidth, size);
    const { columns, rows } = columnCount
      ? { columns: columnCount, rows: Math.ceil(pictures.length / columnCount) }
      : sheetGrid(pictures.length);
    const tiled = pictures.length > 1;
    const filters = [`scale=${cellWidth}:${cellHeight}:flags=area`];
    if (tiled) filters.push(`tile=${columns}x${rows}:padding=${SHEET_PADDING}:color=black`);
    const jpeg = await runProcess(
      this.config.ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-s',
        `${size.width}x${size.height}`,
        '-i',
        'pipe:0',
        '-vf',
        filters.join(','),
        '-frames:v',
        '1',
        '-c:v',
        'mjpeg',
        '-pix_fmt',
        'yuvj420p',
        '-q:v',
        '4',
        '-f',
        'image2',
        'pipe:1',
      ],
      { signal, input: Buffer.concat(pictures), maxBytes: MAX_IMAGE_BYTES },
    );
    return {
      mimeType: 'image/jpeg',
      data: jpeg.toString('base64'),
      width: tiled ? columns * cellWidth + (columns - 1) * SHEET_PADDING : cellWidth,
      height: tiled ? rows * cellHeight + (rows - 1) * SHEET_PADDING : cellHeight,
    };
  }

  /**
   * One project frame at `width`, or a 1:1 crop of its composition. At `original` resolution the crop,
   * required, comes from the originals composed at the final 4K export size.
   */
  still(
    document: ProjectDocument,
    frame: number,
    width: number,
    crop: Crop | null,
    resolution: StillResolution = 'proxy',
    signal = NEVER,
  ): Promise<JpegImage> {
    if (resolution === 'original') {
      const region = requiredCrop(crop);
      return this.#run(async (timeout) => {
        const [picture] = await this.#originalVersions(
          [{ document, original: null }],
          frame,
          AbortSignal.any([timeout, signal]),
          (rgb) => cropRgb8(rgb, region, FULL_FRAME_TARGET),
        );
        return this.#encode([picture!], region, region.width, timeout);
      }, FULL_FRAME_RENDER_TIMEOUT_MS);
    }
    return this.#run(async (signal) => {
      const [picture] = await this.#projectFrames(document, [frame], signal);
      if (!crop) return this.#encode([picture!], STILL_SIZE, width, signal);
      return this.#encode([cropRgb8(picture!, crop)], crop, crop.width, signal);
    });
  }

  /** The same frame of two versions side by side in one picture, each at `width` or as a 1:1 crop. */
  comparison(
    sides: readonly [
      { document: ProjectDocument; ungraded: boolean },
      { document: ProjectDocument; ungraded: boolean },
    ],
    frame: number,
    width: number,
    crop: Crop | null,
    resolution: StillResolution = 'proxy',
    signal = NEVER,
  ): Promise<JpegImage> {
    if (resolution === 'original') {
      const region = requiredCrop(crop);
      return this.#run(async (timeout) => {
        const pictures = await this.#originalVersions(
          sides.map(({ document, ungraded }) => ({ document, original: ungraded ? ('all' as const) : null })),
          frame,
          AbortSignal.any([timeout, signal]),
          (rgb) => cropRgb8(rgb, region, FULL_FRAME_TARGET),
        );
        return this.#encode(pictures, region, region.width, timeout, 2);
      }, FULL_FRAME_RENDER_TIMEOUT_MS);
    }
    return this.#run(async (signal) => {
      const pictures: Buffer[] = [];
      await forEachSerial(sides, async ({ document, ungraded }) => {
        const [picture] = await this.#projectFrames(document, [frame], signal, ungraded);
        pictures.push(crop ? cropRgb8(picture!, crop) : picture!);
      });
      return crop
        ? this.#encode(pictures, crop, crop.width, signal, 2)
        : this.#encode(pictures, STILL_SIZE, width, signal, 2);
    });
  }

  /** A contact sheet of project frames; a single frame renders at `stillWidth`. */
  timelineSheet(
    document: ProjectDocument,
    frames: readonly number[],
    budget: AssistantImageBudget,
  ): Promise<JpegImage> {
    return this.#run(async (signal) => {
      const pictures = await this.#projectFrames(document, frames, signal);
      return this.#encode(pictures, STILL_SIZE, frames.length > 1 ? budget.sheetCellWidth : budget.stillWidth, signal);
    });
  }

  /** A contact sheet of a recording's proxy frames, without track appearance. */
  recordingSheet(mediaId: string, frames: readonly number[], budget: AssistantImageBudget): Promise<JpegImage> {
    return this.#run(async (signal) => {
      const asset = this.readyAsset(mediaId);
      const pictures: Buffer[] = [];
      await forEachSerial(frames, async (frame) => {
        pictures.push(await this.#decode(asset, frame, signal));
      });
      return this.#encode(pictures, STILL_SIZE, frames.length > 1 ? budget.sheetCellWidth : budget.stillWidth, signal);
    });
  }

  /** One source frame of a recording alone, through `color` and `detail`, as the export composes a clip. */
  referenceFrame(
    mediaId: string,
    sourceFrame: number,
    color: ColorSettings,
    detail: DetailSettings,
  ): Promise<JpegImage> {
    return this.#run(async (signal) => {
      const asset = this.readyAsset(mediaId);
      if (sourceFrame >= asset.metadata.frameCount)
        throw new ServiceError(`Recording ${asset.name} has ${asset.metadata.frameCount} frames.`, 422);
      const document = createProject('reference', 'Reference');
      document.media.videoIds = [mediaId];
      const rate = sourceFrameRate(asset.metadata.frameRate);
      if (rate && !sameRate(rate, PROJECT_FPS)) document.videoRates = { [mediaId]: rate };
      const clip = createClip('reference', mediaId, sourceFrame, asset.metadata.frameCount);
      document.clips = [{ ...clip, detail: { ...detail }, grade: { color: structuredClone(color), keyframes: [] } }];
      const [picture] = await this.#projectFrames(document, [0], signal);
      return this.#encode([picture!], STILL_SIZE, STILL_SIZE.width, signal);
    });
  }

  /** Proxy frames of several recordings in one sheet, `columns` per row (else a square grid). */
  sourceSheet(
    cells: readonly { mediaId: string; frame: number }[],
    columns: number | null,
    budget: AssistantImageBudget,
  ): Promise<JpegImage> {
    return this.#run(async (signal) => {
      const pictures: Buffer[] = [];
      await forEachSerial(cells, async ({ mediaId, frame }) => {
        pictures.push(await this.#decode(this.readyAsset(mediaId), frame, signal));
      });
      const width = cells.length > 1 ? budget.sheetCellWidth : budget.stillWidth;
      return this.#encode(pictures, STILL_SIZE, width, signal, columns ?? undefined);
    });
  }

  /** Each distinct source frame of a recording's proxy as the editor's analyses read it, in RGBA. */
  analysisFrames(mediaId: string, sourceFrames: readonly number[]): Promise<Map<number, AnalysisFrame>> {
    return this.#run(async (signal) => {
      const asset = this.readyAsset(mediaId);
      const { width, height } = analysisSize(asset.prepared!.width, asset.prepared!.height);
      const frames = new Map<number, AnalysisFrame>();
      await forEachSerial([...new Set(sourceFrames)], async (frame) => {
        const args = analysisFrameArgs(
          this.library.proxyPath(asset),
          { width, height },
          frame,
          asset.metadata.frameRate,
          'rgba',
        );
        const data = await this.#decodeRaw(asset, frame, args, width * height * 4, signal);
        frames.set(frame, { width, height, data });
      });
      return frames;
    });
  }

  /** Source frames of a recording's proxy as full-range luma at the proxy's size. */
  lumaFrames(mediaId: string, sourceFrames: readonly number[]): Promise<LumaFrame[]> {
    return this.#run(async (signal) => {
      const asset = this.readyAsset(mediaId);
      const size = { width: asset.prepared!.width, height: asset.prepared!.height };
      const frames: LumaFrame[] = [];
      await forEachSerial(sourceFrames, async (frame) => {
        const args = analysisFrameArgs(this.library.proxyPath(asset), size, frame, asset.metadata.frameRate, 'gray');
        const data = await this.#decodeRaw(asset, frame, args, size.width * size.height, signal);
        frames.push({ ...size, data });
      });
      return frames;
    });
  }

  /**
   * Project frame `frame` from the originals at the final 4K export size, graded and as each Original
   * preview shows it, as lossless PNGs readable with `fullFrameImage` until the next render.
   */
  fullFrame(document: ProjectDocument, frame: number, signal: AbortSignal): Promise<FullFrameRender> {
    return this.#run(async (timeout) => {
      this.#releaseFullFrame();
      const { width, height } = FULL_FRAME_TARGET;
      const encoded = await this.#originalVersions(
        FULL_FRAME_VARIANTS.map((variant) => ({ document, original: variant === 'graded' ? null : variant })),
        frame,
        AbortSignal.any([timeout, signal]),
        (rgb) => encodePng(rgb, width, height),
      );
      const images = new Map(FULL_FRAME_VARIANTS.map((variant, index) => [variant, encoded[index]!]));
      const key = randomUUID();
      const expiry = setTimeout(() => this.#releaseFullFrame(), FULL_FRAME_RETENTION_MS);
      expiry.unref();
      this.#fullFrame = { key, images, expiry };
      return { key, frame, width: FULL_FRAME_TARGET.width, height: FULL_FRAME_TARGET.height };
    }, FULL_FRAME_RENDER_TIMEOUT_MS);
  }

  fullFrameImage(key: string, variant: FullFrameVariant): Buffer {
    const image = this.#fullFrame?.key === key ? this.#fullFrame.images.get(variant) : undefined;
    if (!image) throw new ServiceError('A newer render replaced this full-resolution frame; render it again.', 404);
    return image;
  }

  #releaseFullFrame(): void {
    if (this.#fullFrame) clearTimeout(this.#fullFrame.expiry);
    this.#fullFrame = null;
  }

  /**
   * Each version of project frame `frame` composed from the originals at the final 4K export size, through
   * `finish`; versions showing the same sources share one result.
   */
  async #originalVersions<T>(
    versions: readonly { document: ProjectDocument; original: OriginalMode | null }[],
    frame: number,
    signal: AbortSignal,
    finish: (rgb: Buffer) => T | Promise<T>,
  ): Promise<T[]> {
    const size = FULL_FRAME_TARGET;
    const shown = versions.map(({ document, original }) => {
      const layout = calculateLayout(document);
      if (frame >= layout.duration)
        throw new ServiceError(`Frame ${frame} is outside the project, which has ${layout.duration} frames.`, 422);
      const samples = sampleTimeline(document, frame, layout);
      const slots = sampleSlots(document, frame, layout);
      return {
        document,
        layout,
        original,
        sources: [...samples, ...slots],
        heavy: usesGpuKernel(samples.map((sample) => ({ sample }))),
        key: JSON.stringify([
          document.layers.map((layer) => layer.id),
          original ? samples.map((sample) => originalSample(sample, original)) : samples,
          slots,
        ]),
      };
    });
    const assets = new Map(
      shown.flatMap(({ sources }) => sources).map((sample) => [sample.mediaId, this.readyAsset(sample.mediaId)]),
    );
    const verifySources = () =>
      forEachSerial([...assets.values()], (asset) => assertSourceIdentity(asset.sourcePath, asset.fingerprint, true));
    await verifySources();
    // Each source frame decodes once for every version.
    const decoded = new Map<string, Buffer>();
    const decode: DecodeFrame = async (asset, sourceFrame, abort) => {
      const key = `${asset.id}:${sourceFrame}`;
      let rgb = decoded.get(key);
      if (!rgb) {
        rgb = await this.#decodeRaw(
          asset,
          sourceFrame,
          originalFrameArgs(asset, sourceFrame),
          size.width * size.height * 3,
          abort,
        );
        decoded.set(key, rgb);
      }
      return rgb;
    };
    const pool = CompositorPool.forHost();
    // Heavy groups go to the export's GPU worker, starting while the originals decode; a GPU failure finishes on the CPU.
    let gpu: Promise<GpuCompositor | null> = Promise.resolve(null);
    if (this.config.gpuCompositing && shown.some(({ heavy }) => heavy)) {
      const { width, height } = size;
      gpu = startGpuCompositor({ width, height, signal, chrome: this.config.chrome ?? null }).then(
        ({ compositor }) => compositor,
      );
      gpu.catch(() => undefined);
    }
    const composeGroup = async (group: Buffer, sources: readonly LayerFrameSource[]): Promise<void> => {
      const compositor = usesGpuKernel(sources) && validateLayerGroup(group, size, sources) > 0 ? await gpu : null;
      if (compositor) {
        try {
          await compositor.compose(group, gpuSources(sources));
          return;
        } catch (error) {
          if (signal.aborted) throw error;
          gpu = Promise.resolve(null);
          await compositor.close();
          group.fill(0);
        }
      }
      await composeLayerFrame(group, size, sources, this.#cache, signal, pool);
    };
    // Finishing (such as encoding) overlaps the next version's composition.
    const finished = new Map<string, Promise<T>>();
    try {
      await forEachSerial(shown, async ({ document, layout, original, key }) => {
        if (finished.has(key)) return;
        const composed = await composeProjectFrame(document, layout, frame, {
          assetOf: (mediaId) => assets.get(mediaId)!,
          decode,
          cache: this.#cache,
          signal,
          pool,
          size,
          original,
          composeGroup,
        });
        const result = Promise.resolve(finish(rgba16ToRgb8(composed)));
        result.catch(() => undefined);
        finished.set(key, result);
      });
      const results = await Promise.all(shown.map(({ key }) => finished.get(key)!));
      await verifySources();
      return results;
    } finally {
      await (await gpu.catch(() => null))?.close();
      await pool?.close();
    }
  }
}
