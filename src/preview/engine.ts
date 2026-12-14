import { isNeutralAdvancedColor, NEUTRAL_COLOR } from '../shared/color.js';
import { isNeutralDetail, NEUTRAL_DETAIL } from '../shared/detail.js';
import { gradeUsesLocalTone, isNeutralClipGrade } from '../shared/grade.js';
import { PROXY_GOP_FRAMES } from '../shared/media.js';
import { projectSchema, type ProjectDocument, type VideoClip } from '../shared/model.js';
import { musicTracks } from '../shared/music-lanes.js';
import {
  calculateLayout,
  layerClips,
  sampleSlots,
  sampleTimeline,
  type PlacedClip,
  type PreviewLayer,
  type TimelineLayout,
} from '../shared/timeline.js';
import { PROJECT_FPS, sameRate, secondsToFrames } from '../shared/timing.js';
import { Compositor, MAX_VIDEO_DECODERS, type CompositeGroup, type GradePath } from './compositor.js';
import { MusicPlayback } from './music.js';
import { VideoStreams } from './video-streams.js';

export type PreviewStatus = 'empty' | 'loading' | 'paused' | 'playing' | 'seeking' | 'buffering' | 'error' | 'disposed';
/** Authoritative original metadata, never dimensions inferred from a proxy. */
export interface OriginalDimensions {
  readonly width: number;
  readonly height: number;
}
export type OriginalDimensionsResolver = (mediaId: string) => OriginalDimensions;
/** What the Original preview bypasses: every grade, clip grades only, or adjustments only. */
export type OriginalMode = 'all' | 'clip' | 'adjustment';
export interface PreviewDiagnostics {
  status: PreviewStatus;
  message: string;
  playing: boolean;
  ungraded: boolean;
  original: OriginalMode | null;
  frame: number;
  duration: number;
  requestedFrame: number;
  /** Source frame in each decoder's texture, -1 when none. */
  decodedSourceFrames: number[];
  /** Decoded frames waiting in each decoder's queue. */
  queuedFrames: number[];
  previewFps: number;
  renderedFrames: number;
  decodedFrames: number;
  lastSeekMs: number | null;
  medianSeekMs: number | null;
  seekSamples: number;
  colorLatencyMs: number | null;
  stalls: number;
  boundaryStalls: number;
  stallMilliseconds: number;
  droppedDecodedFrames: number;
  activeDecoders: number;
  decoderCount: number;
  assignedClipIds: (string | null)[];
  renderer: string;
  gpuTextureMiB: number;
  jsHeapMiB: number | null;
  audioClock: boolean;
  musicDriftFrames: number;
}

/** Output frames whose source frames are requested ahead of the clock; the decoder budget bounds decoding. */
const STREAM_WINDOW = 60;
/** Decoded frames each active source holds before the clock starts. */
const PREFILL_FRAMES = 3;
/** A decoder that delivers nothing for this long has failed, not merely fallen behind. */
const STALL_DEADLINE_MS = 5_000;
/** Scrub requests closer than this are one moving gesture; after it, the pointer has settled. */
const SCRUB_MOVING_MS = 100;
/** How long the paused preview stays idle before a document's remaining program variants start linking. */
const PREWARM_IDLE_MS = 1_000;
/** Presenting a frame slower than this blocks input: the next scrub frame waits for newer requests. */
const SLOW_PRESENT_MS = 100;

/** One timeline video decoder and its compositor texture. */
interface Lane {
  readonly index: number;
  clipId: string | null;
  streaming: boolean;
  /** Next local output frame of the clip whose source frame is not yet requested. */
  requested: number;
  lastRequested: number;
  firstRequested: number | null;
  requestedCount: number;
  /** A frame of the assigned clip has been presented, so a later wait is mid-clip. */
  presented: boolean;
  shown: { mediaId: string; sourceFrame: number } | null;
  aspect: number;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Appearance may change stacking/visibility, but never source clocks or music. */
function timingKey(project: ProjectDocument): string {
  return JSON.stringify({
    id: project.id,
    frameRate: project.frameRate,
    videoRates: project.videoRates,
    colorProfile: project.colorProfile,
    clips: project.clips
      .map(({ id, mediaId, layerId, start, sourceIn, sourceOut, speed }) => ({
        id,
        mediaId,
        layerId,
        start,
        sourceIn,
        sourceOut,
        speed,
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    tracks: project.layers
      .filter((layer) => project.clips.some((clip) => clip.layerId === layer.id))
      .map((layer) => ({
        id: layer.id,
        ripple: layer.ripple,
        order: layerClips(project, layer.id).map((clip) => clip.id),
        transitions: layer.transitions,
        opening: layer.openingFade,
        closing: layer.closingFade,
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    music: project.music,
  });
}

/**
 * Exact decoded source frames composed on one clock. WebCodecs decoders run in
 * a worker, two per track at most: the active clip and the next one, or both
 * dissolve sources. A frame is drawn only when every active source has its
 * exact frame for the clock frame; otherwise the image holds and playback is
 * buffering until the decoders deliver.
 */
export class PreviewEngine {
  #compositor: Compositor;
  readonly #music = new MusicPlayback();
  readonly #streams: VideoStreams;
  readonly #lanes: Lane[] = [];
  #proxyUrl: (mediaId: string) => string = () => {
    throw new Error('No media resolver loaded.');
  };
  #document: ProjectDocument | null = null;
  #originalDimensions: OriginalDimensionsResolver = () => {
    throw new Error('No original-dimensions resolver loaded.');
  };
  #layout: TimelineLayout = { clips: [], transitions: [], duration: 0 };
  #controller = new AbortController();
  #operationFrame = 0;
  /** The scrub operation drawing frames towards `#scrubTarget`, while it is current. */
  #scrubSignal: AbortSignal | null = null;
  #scrubTarget: number | null = null;
  /** A scrub request arrived while a frame was decoding: requests outpace the decoders. */
  #chasing = false;
  /** The frame being decoded is an intermediate one, not the latest request. */
  #approximating = false;
  #scrubRequestedAt = 0;
  #settleTimer: ReturnType<typeof setTimeout> | undefined;
  #presentMs = 0;
  readonly #listeners = new Set<(diagnostics: PreviewDiagnostics) => void>();
  #raf = 0;
  #disposed = false;
  #playing = false;
  #original: OriginalMode | null = null;
  #busy = false;
  #status: PreviewStatus = 'empty';
  #message = 'Add footage to the timeline';
  #frame = 0;
  /** Exclusive project frame where the current playback stops. */
  #playEnd = 0;
  #clockFrame = 0;
  #clockTime = 0;
  /** Without music, the clock stops at a frame the decoders have not delivered. */
  #clockHeld = false;
  #lastDrawnFrame = -1;
  #surfaceKey: string | null = null;
  #visible = true;
  #prewarming = false;
  #prewarmTimer: ReturnType<typeof setTimeout> | undefined;
  #dirty = true;
  #lastEmit = 0;
  #ticking = false;
  #emitPending = false;
  readonly #seekTimes: number[] = [];
  readonly #renderTimes: number[] = [];
  #renderedFrames = 0;
  #colorRequested = 0;
  #colorLatency: number | null = null;
  #stalls = 0;
  #boundaryStalls = 0;
  #stallStart = 0;
  #stallTotal = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    canvas.width = 1280;
    canvas.height = 720;
    try {
      if (typeof VideoDecoder !== 'function' || typeof VideoFrame !== 'function')
        throw new Error('Timeline preview requires WebCodecs video decoding. Use a current Chrome or Firefox.');
      this.#compositor = new Compositor(canvas, { linkInBackground: true });
    } catch (error) {
      this.#music.dispose();
      throw error;
    }
    this.#streams = new VideoStreams(MAX_VIDEO_DECODERS);
    canvas.addEventListener('webglcontextlost', this.#onContextLost);
    canvas.addEventListener('webglcontextrestored', this.#onContextRestored);
    this.#raf = requestAnimationFrame(this.#tick);
  }
  subscribe(listener: (diagnostics: PreviewDiagnostics) => void): () => void {
    this.#listeners.add(listener);
    if (this.#playing && !this.#ticking) this.#emitPending = true;
    else listener(this.diagnostics());
    return () => {
      this.#listeners.delete(listener);
    };
  }
  diagnostics(): PreviewDiagnostics {
    const now = performance.now();
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    const recent = this.#renderTimes.filter((time) => time >= now - 2_000);
    const interval = recent.length > 1 ? Math.max(1_000, recent.at(-1)! - recent[0]!) : 2_000;
    return {
      status: this.#status,
      message: this.#message,
      playing: this.#playing,
      ungraded: this.#original !== null,
      original: this.#original,
      frame: this.#frame,
      duration: this.#layout.duration,
      requestedFrame: this.#operationFrame,
      decodedSourceFrames: this.#lanes.map((lane) => lane.shown?.sourceFrame ?? -1),
      queuedFrames: this.#lanes.map((lane) => this.#streams.queued(lane.index)),
      previewFps: this.#playing ? (Math.max(0, recent.length - 1) / interval) * 1000 : 0,
      renderedFrames: this.#renderedFrames,
      decodedFrames: this.#streams.decodedFrames,
      lastSeekMs: this.#seekTimes.at(-1) ?? null,
      medianSeekMs: median(this.#seekTimes),
      seekSamples: this.#seekTimes.length,
      colorLatencyMs: this.#colorLatency,
      stalls: this.#stalls,
      boundaryStalls: this.#boundaryStalls,
      stallMilliseconds: this.#stallTotal + (this.#stallStart ? now - this.#stallStart : 0),
      droppedDecodedFrames: this.#streams.droppedFrames,
      activeDecoders: this.#lanes.filter((lane) => lane.streaming).length,
      decoderCount: this.#lanes.length,
      assignedClipIds: this.#lanes.map((lane) => lane.clipId),
      renderer: this.#compositor.renderer,
      gpuTextureMiB: this.#compositor.gpuTextureMiB,
      jsHeapMiB: memory ? memory.usedJSHeapSize / 1024 ** 2 : null,
      audioClock: this.#music.hasMusic,
      musicDriftFrames: this.#music.errorFrames,
    };
  }
  #emit(force = false): void {
    // While playing, the image is current only right after a tick draws it at the
    // clock: other changes are published by the next tick, not as a stale snapshot.
    if (this.#playing && !this.#ticking) {
      this.#emitPending = true;
      return;
    }
    const now = performance.now();
    if (!force && !this.#emitPending && now - this.#lastEmit < 100) return;
    this.#emitPending = false;
    this.#lastEmit = now;
    const diagnostics = this.diagnostics();
    for (const listener of this.#listeners) listener(diagnostics);
  }
  #setStatus(status: PreviewStatus, message: string): void {
    if (status === 'paused') this.#prewarm();
    if (this.#status === status && this.#message === message) return;
    this.#status = status;
    this.#message = message;
    this.#emit(true);
  }
  /**
   * While the paused preview stays idle this long, the variants this document may need link one at a time ahead of
   * their first draw. A link keeps the GPU busy, so seeks just after an edit or another seek never wait for one.
   */
  #prewarm(): void {
    clearTimeout(this.#prewarmTimer);
    this.#prewarmTimer = setTimeout(this.#prewarmNow, PREWARM_IDLE_MS);
  }
  readonly #prewarmNow = (): void => {
    if (this.#prewarming || this.#playing || this.#busy || this.#status !== 'paused') return;
    if (!this.#compositor.available || !this.#compositor.prewarm()) return;
    this.#prewarming = true;
    void this.#compositor.settled().then(() => {
      this.#prewarming = false;
      if (this.#status === 'paused') this.#prewarm();
    });
  };
  #beginStall(boundary: boolean, now: number): void {
    if (!this.#stallStart) {
      this.#stallStart = now;
      this.#stalls++;
      if (boundary) this.#boundaryStalls++;
    }
    this.#setStatus('buffering', boundary ? 'Loading next clip' : 'Waiting for decoded frames');
  }
  #endStall(now: number): void {
    if (!this.#stallStart) return;
    this.#stallTotal += now - this.#stallStart;
    this.#stallStart = 0;
  }
  #stopStreams(): void {
    for (const lane of this.#lanes) {
      if (!lane.streaming) continue;
      lane.streaming = false;
      this.#streams.stop(lane.index);
    }
  }
  #beginOperation(): AbortSignal {
    this.#music.pause();
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#busy = true;
    this.#stopStreams();
    return this.#controller.signal;
  }
  #isCurrent(signal: AbortSignal): boolean {
    return !this.#disposed && !signal.aborted && signal === this.#controller.signal;
  }

  /** Two decoders per track, and none without footage or WebGL. */
  #resizeLanes(): void {
    const count = this.#document?.clips.length && this.#compositor.available ? 2 * this.#document.layers.length : 0;
    while (this.#lanes.length > count) {
      const lane = this.#lanes.pop()!;
      if (lane.streaming) this.#streams.stop(lane.index);
    }
    while (this.#lanes.length < count)
      this.#lanes.push({
        index: this.#lanes.length,
        clipId: null,
        streaming: false,
        requested: 0,
        lastRequested: -1,
        firstRequested: null,
        requestedCount: 0,
        presented: false,
        shown: null,
        aspect: 16 / 9,
      });
    if (this.#compositor.available) this.#compositor.setDecoderCount(count);
  }
  #placed(clipId: string): PlacedClip {
    const placed = this.#layout.clips.find((item) => item.clip.id === clipId);
    if (!placed) throw new Error('A required clip is missing from the timeline layout.');
    return placed;
  }
  #laneOf(clipId: string): Lane | undefined {
    return this.#lanes.find((lane) => lane.clipId === clipId);
  }
  #shows(lane: Lane | undefined, layer: PreviewLayer): boolean {
    return lane?.shown?.mediaId === layer.mediaId && lane.shown.sourceFrame === layer.sourceFrame;
  }
  #release(lane: Lane): void {
    if (lane.streaming) this.#streams.stop(lane.index);
    lane.streaming = false;
    lane.clipId = null;
  }
  /** Keep assigned decoders, reuse a free one already showing the first frame, else the lowest free one. */
  #assignLanes(wanted: readonly { clip: VideoClip; sourceFrame: number }[]): Lane[] {
    const ids = new Set(wanted.map(({ clip }) => clip.id));
    for (const lane of this.#lanes) if (lane.clipId !== null && !ids.has(lane.clipId)) this.#release(lane);
    const lanes = wanted.map(
      ({ clip, sourceFrame }) =>
        this.#laneOf(clip.id) ??
        this.#claim(
          clip,
          this.#lanes.find(
            (lane) =>
              lane.clipId === null && lane.shown?.mediaId === clip.mediaId && lane.shown.sourceFrame === sourceFrame,
          ),
        ),
    );
    return wanted.map(({ clip }, index) => {
      const lane =
        lanes[index] ??
        this.#claim(
          clip,
          this.#lanes.find((item) => item.clipId === null),
        );
      if (!lane) throw new Error('Active clips exceed the decoder budget of two per track.');
      return lane;
    });
  }
  #claim(clip: VideoClip, lane: Lane | undefined): Lane | undefined {
    if (lane) {
      lane.clipId = clip.id;
      lane.presented = false;
    }
    return lane;
  }
  /** Request the source frames of the clip's next output frames, without repeats of a held frame. */
  #requestFrames(lane: Lane, placed: PlacedClip, until: number): number[] {
    const end = Math.min(until, placed.duration);
    const frames: number[] = [];
    for (; lane.requested < end; lane.requested++) {
      const source = placed.retiming.sourceAt(lane.requested);
      if (source === lane.lastRequested) continue;
      frames.push(source);
      lane.lastRequested = source;
    }
    lane.requestedCount += frames.length;
    return frames;
  }
  #startStream(lane: Lane, placed: PlacedClip, local: number): void {
    lane.streaming = true;
    lane.requested = local;
    lane.requestedCount = 0;
    const first = placed.retiming.sourceAt(local);
    lane.lastRequested = lane.shown?.mediaId === placed.clip.mediaId && lane.shown.sourceFrame === first ? first : -1;
    const frames = this.#requestFrames(lane, placed, local + STREAM_WINDOW);
    lane.firstRequested = frames[0] ?? null;
    this.#streams.start(
      lane.index,
      this.#proxyUrl(placed.clip.mediaId),
      frames,
      lane.requested >= placed.duration,
      placed.clip.reverse,
    );
  }
  #extendStream(lane: Lane, placed: PlacedClip, local: number): void {
    if (lane.requested >= placed.duration || lane.requested - local > STREAM_WINDOW / 2) return;
    const frames = this.#requestFrames(lane, placed, local + STREAM_WINDOW);
    this.#streams.extend(lane.index, frames, lane.requested >= placed.duration);
  }
  /** Keep decoders streaming the active clips and, on tracks with one active clip, the next one. */
  #schedule(frame: number, layers: readonly PreviewLayer[]): void {
    const wanted: { placed: PlacedClip; local: number }[] = [];
    for (const layer of this.#document!.layers) {
      if (!layer.enabled) continue;
      const active = layers.filter((item) => item.layerId === layer.id).map((item) => this.#placed(item.clipId));
      wanted.push(...active.map((placed) => ({ placed, local: frame - placed.start })));
      const next =
        active.length < 2 &&
        this.#layout.clips.find((placed) => placed.clip.layerId === layer.id && placed.start > frame);
      if (next) wanted.push({ placed: next, local: 0 });
    }
    const lanes = this.#assignLanes(
      wanted.map(({ placed, local }) => ({ clip: placed.clip, sourceFrame: placed.retiming.sourceAt(local) })),
    );
    wanted.forEach(({ placed, local }, index) => {
      const lane = lanes[index]!;
      if (lane.streaming) this.#extendStream(lane, placed, local);
      else this.#startStream(lane, placed, local);
    });
  }
  /** Upload the exact decoded frame for `layer`; false while it is not decoded yet. */
  #present(lane: Lane, layer: PreviewLayer): boolean {
    const frame = this.#streams.take(lane.index, layer.sourceFrame);
    if (!frame) return false;
    try {
      this.#compositor.uploadFrame(lane.index, frame);
      lane.aspect = frame.displayWidth / frame.displayHeight;
    } finally {
      frame.close();
    }
    lane.shown = { mediaId: layer.mediaId, sourceFrame: layer.sourceFrame };
    lane.presented = true;
    return true;
  }
  /** Decode and draw one exact paused frame, reusing textures that already show it. */
  async #showFrame(frame: number, signal: AbortSignal): Promise<void> {
    const layers = sampleTimeline(this.#document!, frame, this.#layout);
    const lanes = this.#assignLanes(
      layers.map((layer) => ({ clip: this.#placed(layer.clipId).clip, sourceFrame: layer.sourceFrame })),
    );
    await Promise.all(
      layers.map(async (layer, index) => {
        const lane = lanes[index]!;
        if (this.#shows(lane, layer)) return;
        lane.streaming = true;
        this.#streams.start(lane.index, this.#proxyUrl(layer.mediaId), [layer.sourceFrame], true, false);
        await this.#streams.ready(lane.index, layer.sourceFrame, 1, signal);
        if (!this.#isCurrent(signal)) return;
        this.#present(lane, layer);
        lane.streaming = false;
        this.#streams.stop(lane.index);
      }),
    );
    if (!this.#isCurrent(signal)) return;
    // An appearance update during the decode can make other sources visible.
    if (this.#drawFrame(frame)) return;
    if (!this.#compositor.available) throw new Error('WebGL context is unavailable.');
    // A program this frame needs may still be linking: wait for it without blocking the page.
    await this.#compositor.settled(signal);
    if (!this.#isCurrent(signal)) return;
    await this.#showFrame(frame, signal);
  }

  /**
   * The detail and clip grade program variants a document can use, ahead of any draw: the grade paths its HSL ranges,
   * curves and two-source transitions need, and a clip grade before an adjustment only when both exist.
   */
  #prepareDetail(): void {
    const document = this.#document;
    if (!this.#compositor.available || !document) return;
    const detail =
      document.clips.some((clip) => !isNeutralDetail(clip.detail) || gradeUsesLocalTone(clip.grade)) ||
      document.adjustments.some(gradeUsesLocalTone);
    const advanced = [...document.clips.map((clip) => clip.grade), ...document.adjustments].some(
      ({ color }) => !isNeutralAdvancedColor(color),
    );
    const twoSources = document.layers.some((layer) =>
      layer.transitions.some((transition) => transition.type !== 'cut'),
    );
    const paths: GradePath[] = ['scalar'];
    if (advanced) paths.push('single');
    if (advanced && twoSources) paths.push('full');
    if (detail) this.#compositor.prepareDetail(paths);
    if (document.adjustments.length && document.clips.some((clip) => !isNeutralClipGrade(clip.grade)))
      this.#compositor.prepareStaged(detail, paths);
  }
  async loadProject(
    document: ProjectDocument,
    proxyUrl: (mediaId: string) => string,
    originalDimensions: OriginalDimensionsResolver,
    initialFrame = 0,
  ): Promise<void> {
    if (this.#disposed) throw new Error('The preview engine is disposed.');
    if (typeof originalDimensions !== 'function') throw new Error('Original-dimensions resolver is required.');
    if (!Number.isFinite(initialFrame)) throw new Error('Initial preview frame must be finite.');
    const snapshot = projectSchema.parse(document);
    if (!sameRate(snapshot.frameRate, PROJECT_FPS)) throw new Error('Preview requires 30000/1001 fps video.');
    this.pause();
    const signal = this.#beginOperation();
    if (snapshot.id !== this.#document?.id) this.#original = null;
    this.#document = snapshot;
    this.#prepareDetail();
    this.#layout = calculateLayout(snapshot);
    this.#proxyUrl = proxyUrl;
    this.#originalDimensions = originalDimensions;
    this.#frame = Math.max(0, Math.min(Math.round(initialFrame), this.#layout.duration - 1));
    this.#operationFrame = this.#frame;
    this.#lastDrawnFrame = -1;
    this.#dirty = true;
    this.#setStatus('loading', 'Loading preview');
    try {
      this.#resizeLanes();
      await this.#music.configure(musicTracks(snapshot.music), signal);
      if (!this.#isCurrent(signal)) return;
      if (!this.#compositor.available) throw new Error('WebGL context is unavailable.');
      if (!this.#layout.duration) {
        this.#clearSurface();
        this.#busy = false;
        this.#setStatus('empty', 'Add footage to the timeline');
        return;
      }
      await this.#showFrame(this.#frame, signal);
      if (!this.#isCurrent(signal)) return;
      this.#busy = false;
      this.#setStatus('paused', 'Paused');
    } catch (error) {
      if (this.#isCurrent(signal)) this.#handleError(error);
    }
  }
  async seek(frame: number): Promise<void> {
    if (this.#disposed || !this.#document || !this.#layout.duration) return;
    if (!Number.isInteger(frame) || frame < 0 || frame >= this.#layout.duration)
      throw new Error('Requested project frame is outside the timeline.');
    this.pause();
    const signal = this.#beginOperation();
    const started = performance.now();
    this.#operationFrame = frame;
    this.#setStatus('seeking', `Seeking frame ${frame}`);
    try {
      await this.#showFrame(frame, signal);
      if (!this.#isCurrent(signal)) return;
      this.#busy = false;
      this.#seekTimes.push(performance.now() - started);
      if (this.#seekTimes.length > 200) this.#seekTimes.shift();
      this.#setStatus('paused', 'Paused');
    } catch (error) {
      if (this.#isCurrent(signal)) this.#handleError(error);
    }
  }
  /**
   * Interactive seek. While requests keep arriving, the frame being decoded is never canceled: the
   * latest request waits for it, and the next image may be a cheaper exact frame on the way to it.
   * Once requests stop, such an intermediate frame gives way, so the latest request is drawn exactly
   * as soon as possible.
   */
  scrub(frame: number): void {
    if (this.#disposed || !this.#document || !this.#layout.duration) return;
    if (!Number.isInteger(frame) || frame < 0 || frame >= this.#layout.duration)
      throw new Error('Requested project frame is outside the timeline.');
    this.#scrubTarget = frame;
    this.#operationFrame = frame;
    this.#scrubRequestedAt = performance.now();
    clearTimeout(this.#settleTimer);
    if (this.#scrubSignal && this.#isCurrent(this.#scrubSignal)) {
      this.#chasing = true;
      this.#settleTimer = setTimeout(this.#settle, SCRUB_MOVING_MS);
      return;
    }
    this.pause();
    this.#startScrub();
  }
  #startScrub(): void {
    const signal = this.#beginOperation();
    this.#scrubSignal = signal;
    this.#chasing = false;
    this.#setStatus('seeking', `Seeking frame ${this.#scrubTarget}`);
    void this.#runScrub(signal);
  }
  readonly #settle = (): void => {
    if (this.#scrubSignal && this.#isCurrent(this.#scrubSignal) && this.#approximating) this.#startScrub();
  };
  /** The frame to decode next: the latest request, or while it outpaces decoding a cheaper one on the way. */
  #nextScrubFrame(goal: number): number {
    // Once requests stop, an intermediate frame would only delay the exact one.
    const moving = performance.now() - this.#scrubRequestedAt < SCRUB_MOVING_MS;
    const frame = this.#chasing && moving ? this.#cheapestFrame(goal) : goal;
    this.#chasing = false;
    this.#approximating = frame !== goal;
    if (frame === goal) this.#scrubTarget = null;
    return frame;
  }
  /**
   * A presentation slower than SLOW_PRESENT_MS blocks input, so the latest request may not have
   * arrived yet: wait for it before choosing the next frame. Faster ones are only measured.
   */
  async #presented(): Promise<void> {
    const drawn = performance.now();
    const presented = new Promise<void>((resolve) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          this.#presentMs = performance.now() - drawn;
          resolve();
        }),
      ),
    );
    if (this.#scrubTarget !== null && this.#presentMs > SLOW_PRESENT_MS) await presented;
  }
  async #runScrub(signal: AbortSignal): Promise<void> {
    const started = performance.now();
    try {
      let goal = this.#scrubTarget;
      while (goal !== null) {
        await this.#showFrame(this.#nextScrubFrame(goal), signal);
        if (!this.#isCurrent(signal)) return;
        this.#approximating = false;
        await this.#presented();
        if (!this.#isCurrent(signal)) return;
        goal = this.#scrubTarget;
        if (goal !== null) {
          this.#message = `Seeking frame ${goal}`;
          this.#emit(true);
        }
      }
      this.#scrubSignal = null;
      this.#busy = false;
      this.#seekTimes.push(performance.now() - started);
      if (this.#seekTimes.length > 200) this.#seekTimes.shift();
      this.#setStatus('paused', 'Paused');
    } catch (error) {
      if (this.#isCurrent(signal)) this.#handleError(error);
    }
  }
  /** Decodes from each source's keyframe in the proxy's closed GOPs; shown sources cost none. */
  #decodeCost(frame: number): number {
    let decodes = 0;
    for (const layer of sampleTimeline(this.#document!, frame, this.#layout))
      if (!this.#shows(this.#laneOf(layer.clipId), layer)) decodes += (layer.sourceFrame % PROXY_GOP_FRAMES) + 1;
    return decodes;
  }
  /**
   * The cheapest exact frame in the half of the way to `goal` nearest it, at most one GOP before it,
   * when it needs at most half the goal's decodes: an intermediate frame costs a draw of its own.
   */
  #cheapestFrame(goal: number): number {
    const shown = this.#frame;
    const step = goal > shown ? -1 : 1;
    const reach = Math.min(PROXY_GOP_FRAMES - 1, Math.floor(Math.abs(goal - shown) / 2));
    const goalCost = this.#decodeCost(goal);
    let best = goal;
    let lowest = goalCost;
    for (let frame = goal + step, count = 1; count <= reach; frame += step, count++) {
      const decodes = this.#decodeCost(frame);
      // Walking from the goal, ties keep the frame closest to it.
      if (decodes < lowest) {
        best = frame;
        lowest = decodes;
      }
    }
    return lowest * 2 <= goalCost ? best : goal;
  }
  /** Paused redraws reuse the exact textures, decoding only when a source is not shown yet. */
  #redrawPaused(): void {
    if (!this.#playing && !this.#busy && this.#status === 'paused' && !this.#drawFrame(this.#frame))
      void this.seek(this.#frame);
  }
  /**
   * A hidden preview keeps its clock, music and decoded textures but draws nothing: a canvas that is not
   * displayed never slows its draws down, so a software renderer would queue unbounded work.
   */
  setVisible(visible: boolean): void {
    if (this.#disposed || this.#visible === visible) return;
    this.#visible = visible;
    if (!visible) return;
    this.#dirty = true;
    this.#redrawPaused();
  }
  /** Editor-only bypass of Color and clip detail filters: keep source clocks, coverage and saved settings. */
  setUngraded(enabled: boolean | OriginalMode): void {
    const mode = enabled === true ? 'all' : enabled || null;
    if (this.#disposed || !this.#document || this.#original === mode) return;
    this.#original = mode;
    this.#dirty = true;
    this.#redrawPaused();
    this.#emit(true);
  }
  /** No music configuration or retiming reload for opacity/color/spatial/stacking edits. */
  updateProjectAppearance(document: ProjectDocument): void {
    if (this.#disposed || !this.#document) throw new Error('Load a project before updating its appearance.');
    const snapshot = projectSchema.parse(document);
    if (timingKey(snapshot) !== timingKey(this.#document))
      throw new Error(
        'Appearance updates must preserve project timing; use loadProject for source, placement, speed, transitions or music changes.',
      );
    this.#document = snapshot;
    this.#prepareDetail();
    this.#layout = calculateLayout(snapshot);
    this.#resizeLanes();
    this.#dirty = true;
    this.#colorRequested = performance.now();
    if (!this.#layout.duration || !this.#compositor.available) {
      this.#clearSurface();
      return;
    }
    // Playback schedules newly visible sources on its next frame.
    this.#redrawPaused();
    if (this.#status === 'paused') this.#prewarm();
  }
  /** With a range (OUT exclusive), start inside it, or at IN, and stop on its last frame. */
  async play(range?: { inFrame: number; outFrame: number }): Promise<void> {
    if (!this.#document || !this.#layout.duration || this.#disposed || this.#playing || this.#busy) return;
    const duration = this.#layout.duration;
    const start = range ? Math.max(0, Math.min(range.inFrame, duration - 1)) : 0;
    const end = range ? Math.max(start + 1, Math.min(range.outFrame, duration)) : duration;
    if (this.#frame < start || this.#frame >= end - 1) {
      const reset = this.seek(start);
      const signal = this.#controller.signal;
      await reset;
      if (!this.#isCurrent(signal)) return;
    }
    if (this.#status === 'error') return;
    const signal = this.#beginOperation();
    this.#operationFrame = this.#frame;
    this.#playEnd = end;
    try {
      await this.#music.resumeContext(signal);
      if (!this.#isCurrent(signal)) return;
      this.#playing = true;
      this.#renderTimes.length = 0;
      await this.#startPlayback(this.#frame);
    } catch (error) {
      if (this.#isCurrent(signal)) this.#handleError(error);
    }
  }
  /** Prefill every active source, then start the clock (music output or wall clock) at `frame`. */
  async #startPlayback(frame: number): Promise<void> {
    const signal = this.#beginOperation();
    this.#operationFrame = frame;
    this.#setStatus('buffering', 'Starting playback');
    try {
      const layers = sampleTimeline(this.#document!, frame, this.#layout);
      this.#schedule(frame, layers);
      await Promise.all(
        layers.flatMap((layer) => {
          const lane = this.#laneOf(layer.clipId)!;
          if (lane.firstRequested === null) return [];
          const count = Math.min(PREFILL_FRAMES, lane.requestedCount);
          return [this.#streams.ready(lane.index, lane.firstRequested, count, signal)];
        }),
      );
      if (!this.#isCurrent(signal) || !this.#playing) return;
      // The clock never starts before the programs its frames need have linked.
      await this.#compositor.settled(signal);
      if (!this.#isCurrent(signal) || !this.#playing) return;
      await this.#music.start(frame, signal);
      if (!this.#isCurrent(signal) || !this.#playing) return;
      this.#clockFrame = frame;
      this.#clockTime = performance.now();
      this.#clockHeld = false;
      this.#busy = false;
      this.#advance(performance.now());
    } catch (error) {
      if (this.#isCurrent(signal)) this.#handleError(error);
    }
  }
  pause(): void {
    this.#music.pause();
    this.#playing = false;
    this.#controller.abort();
    this.#busy = false;
    this.#stopStreams();
    this.#endStall(performance.now());
    if (this.#document && this.#status !== 'empty' && this.#status !== 'error') this.#setStatus('paused', 'Paused');
  }
  #clearSurface(): void {
    this.#surfaceKey = null;
    this.#compositor.clear();
  }
  #drawFrame(frame: number, wait = false): boolean {
    if (!this.#document || !this.#compositor.available) return false;
    const layers = sampleTimeline(this.#document, frame, this.#layout);
    if (layers.some((layer) => !this.#shows(this.#laneOf(layer.clipId), layer))) return false;
    // A diagnostic readback (`wait`) needs the image even while hidden.
    if (!this.#visible && !wait) {
      this.#dirty = true;
      this.#frame = frame;
      return true;
    }
    // Transition timeslots need no decoded image, so any texture can back them.
    const slots = sampleSlots(this.#document, frame, this.#layout).map((layer) => ({
      layer,
      slot: 0,
      aspect: null as number | null,
    }));
    const groups: CompositeGroup[] = [];
    for (const group of this.#document.layers) {
      const members = [
        ...layers.map((layer) => {
          const lane = this.#laneOf(layer.clipId)!;
          return { layer, slot: lane.index, aspect: lane.aspect };
        }),
        ...slots,
      ].filter(({ layer }) => layer.layerId === group.id);
      if (!members.length) continue;
      groups.push({
        clips: members.map(({ layer, slot, aspect }) => {
          const dimensions = this.#originalDimensions(layer.mediaId);
          if (
            !dimensions ||
            !Number.isInteger(dimensions.width) ||
            dimensions.width <= 0 ||
            !Number.isInteger(dimensions.height) ||
            dimensions.height <= 0
          )
            throw new Error('Original media dimensions must be positive integers.');
          return {
            slot,
            grade: this.#original === 'all' || this.#original === 'clip' ? NEUTRAL_COLOR : layer.grade,
            settings: this.#original === 'all' || this.#original === 'adjustment' ? NEUTRAL_COLOR : layer.color,
            aspect: aspect ?? dimensions.width / dimensions.height,
            spatial: layer.spatial,
            detail: this.#original === 'all' || this.#original === 'clip' ? NEUTRAL_DETAIL : layer.detail,
            originalWidth: dimensions.width,
            originalHeight: dimensions.height,
            opacity: layer.opacity,
            blendWeight: layer.blendWeight,
            brightness: layer.brightness,
          };
        }),
      });
    }
    if (!this.#renderSurface(frame, layers, groups, wait)) return false;
    this.#dirty = false;
    this.#frame = frame;
    if (this.#colorRequested) {
      const requested = this.#colorRequested;
      this.#colorRequested = 0;
      requestAnimationFrame(() => {
        if (!this.#disposed) {
          this.#colorLatency = performance.now() - requested;
          this.#emit(true);
        }
      });
    }
    return true;
  }
  /** False when a program the frame needs is still linking: nothing is drawn and the last image stays. */
  #renderSurface(
    frame: number,
    layers: readonly PreviewLayer[],
    groups: readonly CompositeGroup[],
    wait: boolean,
  ): boolean {
    // A held source with identical evaluated appearance is the same image,
    // even at a later project frame: skip the redundant grade. Include every
    // composed value and source identity, not inverse source time.
    const surfaceKey = JSON.stringify({
      width: this.canvas.width,
      height: this.canvas.height,
      sources: layers.map(({ clipId, mediaId, sourceFrame }) => ({ clipId, mediaId, sourceFrame })),
      groups,
    });
    const redraw = this.#dirty || this.#surfaceKey !== surfaceKey;
    if (redraw) {
      if (!this.#compositor.drawFrame(groups, wait)) return false;
      this.#surfaceKey = surfaceKey;
    }
    if (redraw && (frame !== this.#lastDrawnFrame || this.#dirty)) {
      this.#renderedFrames++;
      if (this.#playing) {
        this.#renderTimes.push(performance.now());
        if (this.#renderTimes.length > 300) this.#renderTimes.shift();
      }
      this.#lastDrawnFrame = frame;
    }
    return true;
  }
  readonly #tick = (now: number): void => {
    if (this.#disposed) return;
    this.#raf = requestAnimationFrame(this.#tick);
    this.#ticking = true;
    try {
      if (this.#playing && this.#document && !this.#busy) this.#advance(now);
    } catch (error) {
      this.#handleError(error);
    } finally {
      this.#emit();
      this.#ticking = false;
    }
  };
  #expectedFrame(now: number): number {
    // rAF may precede a clock anchor established in this display cycle.
    const elapsed = Math.max(0, now - this.#clockTime);
    return this.#music.hasMusic
      ? this.#music.projectFrame()
      : this.#clockFrame + secondsToFrames(elapsed / 1000, this.#document!.frameRate, 'floor');
  }
  #advance(now: number): void {
    const document = this.#document!;
    const frame = this.#clockHeld ? this.#clockFrame : this.#expectedFrame(now);
    this.#operationFrame = frame;
    const end = Math.min(this.#playEnd, this.#layout.duration);
    if (frame >= end) {
      this.pause();
      void this.seek(end - 1);
      return;
    }
    if (!this.#music.sync()) {
      // Music cannot follow video: restart both at the current frame.
      this.#beginStall(false, now);
      void this.#startPlayback(frame);
      return;
    }
    const layers = sampleTimeline(document, frame, this.#layout);
    this.#schedule(frame, layers);
    const waiting = layers
      .map((layer) => ({ layer, lane: this.#laneOf(layer.clipId)! }))
      .filter(({ layer, lane }) => !this.#shows(lane, layer) && !this.#present(lane, layer));
    if (waiting.length) {
      // Music cannot wait for video; the wall clock can.
      if (!this.#music.hasMusic) {
        this.#clockFrame = frame;
        this.#clockHeld = true;
      }
      this.#beginStall(
        waiting.some(({ lane }) => !lane.presented),
        now,
      );
      if (now - this.#stallStart > STALL_DEADLINE_MS) {
        const { lane, layer } = waiting[0]!;
        throw new Error(
          `Video decoder ${lane.index + 1} did not deliver source frame ${layer.sourceFrame} within 5 seconds.`,
        );
      }
      return;
    }
    if (this.#clockHeld) {
      this.#clockTime = now;
      this.#clockHeld = false;
    }
    // A program an appearance edit needs is still linking: keep the last image until it can draw this one.
    if (!this.#drawFrame(frame)) {
      this.#setStatus('buffering', 'Preparing the preview');
      return;
    }
    this.#endStall(now);
    // A draw can outlast a frame on a slow renderer: Playing promises an image
    // within one frame of the clock, so a late image is reported as catching up.
    if (this.#expectedFrame(performance.now()) > frame + 1) this.#setStatus('buffering', 'Catching up with the clock');
    else this.#setStatus('playing', 'Playing');
  }
  #handleError(error: unknown): void {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    if (this.#disposed) return;
    this.#controller.abort();
    this.#playing = false;
    this.#busy = false;
    this.#music.pause();
    this.#stopStreams();
    this.#endStall(performance.now());
    this.#clearSurface();
    this.#setStatus('error', error instanceof Error ? error.message : 'Preview failed.');
  }
  capturePixels(): Uint8Array {
    // The presented image can be retained, but WebGL's non-preserved drawing
    // buffer may be discarded after presentation. Readback always needs a draw.
    this.#surfaceKey = null;
    // A diagnostic readback: waiting for the links here is the only way to read the exact image now.
    if (!this.#drawFrame(this.#frame, true))
      throw new Error('Cannot capture pixels without all required decoded frames.');
    return this.#compositor.readPixels();
  }
  readonly #onContextLost = (event: Event): void => {
    event.preventDefault();
    this.pause();
    this.#compositor.dispose();
    this.#resizeLanes();
    this.#setStatus('error', 'WebGL context lost. Playback stopped.');
  };
  readonly #onContextRestored = (): void => {
    if (this.#disposed) return;
    try {
      this.#compositor.dispose();
      this.#compositor = new Compositor(this.canvas, { linkInBackground: true });
      this.#prepareDetail();
      this.#resizeLanes();
      this.#dirty = true;
      if (this.#layout.duration) void this.seek(this.#frame);
      else this.#setStatus('empty', 'Add footage to the timeline');
    } catch (error) {
      this.#handleError(error);
    }
  };
  dispose(): void {
    if (this.#disposed) return;
    this.pause();
    this.#disposed = true;
    clearTimeout(this.#settleTimer);
    clearTimeout(this.#prewarmTimer);
    this.#original = null;
    cancelAnimationFrame(this.#raf);
    this.canvas.removeEventListener('webglcontextlost', this.#onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.#onContextRestored);
    this.#compositor.dispose();
    this.#resizeLanes();
    this.#streams.dispose();
    this.#music.dispose();
    this.#status = 'disposed';
    this.#listeners.clear();
  }
}
