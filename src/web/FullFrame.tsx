import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  FULL_FRAME_RENDER_TIMEOUT_MS,
  FULL_FRAME_VARIANTS,
  fullFrameUrl,
  type FullFrameVariant,
} from '../shared/full-frame.js';
import type { ProjectDocument } from '../shared/model.js';
import { sampleSlots, sampleTimeline, type TimelineLayout } from '../shared/timeline.js';
import { formatTimecode } from '../shared/timing.js';
import { Icon } from './icons.js';
import { callOperation } from './operations.js';
import './full-frame.css';

export interface RenderedFrame {
  frame: number;
  signature: string;
  width: number;
  height: number;
  images: ReadonlyMap<FullFrameVariant, ImageBitmap>;
}
export type FullFrameTask =
  { status: 'rendering'; frame: number } | { status: 'failed'; frame: number; message: string };

/** Device pixels per image pixel. */
const MAX_ZOOM = 8;
const WHEEL_STEPS_PER_DOUBLING = 300;

/** Everything a frame's picture depends on: its sources, their settings and the track order. */
function frameSignature(document: ProjectDocument, layout: TimelineLayout, frame: number): string {
  return JSON.stringify([
    document.layers.map((layer) => layer.id),
    sampleTimeline(document, frame, layout),
    sampleSlots(document, frame, layout),
  ]);
}

async function loadImages(key: string, signal: AbortSignal): Promise<Map<FullFrameVariant, ImageBitmap>> {
  const loaded = await Promise.allSettled(
    FULL_FRAME_VARIANTS.map(async (variant) => {
      const response = await fetch(fullFrameUrl(key, variant), { signal });
      if (!response.ok) throw new Error(`The full-resolution image could not be read (HTTP ${response.status}).`);
      return [variant, await createImageBitmap(await response.blob())] as const;
    }),
  );
  const images = new Map(loaded.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])));
  const failed = loaded.find((result) => result.status === 'rejected');
  if (failed) {
    images.forEach((image) => image.close());
    throw failed.reason;
  }
  return images;
}

/**
 * One render at a time of the playhead frame from the originals. The last rendered frame stays shown
 * while the next one renders; a newer render, Cancel or Close stops it.
 */
export function useFullFrame(document: ProjectDocument, layout: TimelineLayout, frame: number) {
  const [shown, setShown] = useState<RenderedFrame | null>(null);
  const [task, setTask] = useState<FullFrameTask | null>(null);
  const running = useRef<AbortController | null>(null);
  const stop = useCallback(() => {
    running.current?.abort();
    running.current = null;
    setTask(null);
  }, []);
  const close = useCallback(() => {
    stop();
    setShown(null);
  }, [stop]);
  const render = useCallback(async () => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    const signature = frameSignature(document, layout, frame);
    setTask({ status: 'rendering', frame });
    try {
      const rendered = await callOperation(
        'render_full_frame',
        { document, frame },
        { signal: controller.signal, timeoutMs: 2 * FULL_FRAME_RENDER_TIMEOUT_MS },
      );
      const images = await loadImages(rendered.key, controller.signal);
      if (controller.signal.aborted) {
        images.forEach((image) => image.close());
        return;
      }
      setShown({ frame, signature, width: rendered.width, height: rendered.height, images });
      setTask(null);
    } catch (error) {
      if (controller.signal.aborted) return;
      setTask({ status: 'failed', frame, message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (running.current === controller) running.current = null;
    }
  }, [document, layout, frame]);
  useEffect(() => () => shown?.images.forEach((image) => image.close()), [shown]);
  useEffect(() => () => running.current?.abort(), []);
  const projectId = document.id;
  useEffect(() => close, [projectId, close]);
  const outdated = useMemo(
    () => !!shown && frameSignature(document, layout, frame) !== shown.signature,
    [shown, document, layout, frame],
  );
  return { shown, task, open: !!shown || !!task, render, stop, close, outdated };
}

interface View {
  /** Device pixels per image pixel; `fit` follows the stage size. */
  zoom: number | 'fit';
  /** Image point at the center of the stage. */
  x: number;
  y: number;
}

interface ViewProps {
  frame: RenderedFrame;
  variant: FullFrameVariant;
  outdated: boolean;
  onRenderAgain: () => void;
  onClose: () => void;
}

/** The rendered frame on a canvas the size of the preview: Fit or 1:1 and closer, dragged to pan. */
function FullFrameView({ frame, variant, outdated, onRenderAgain, onClose }: Readonly<ViewProps>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<View>({ zoom: 'fit', x: frame.width / 2, y: frame.height / 2 });
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const shown = useRef(variant);
  shown.current = variant;
  const [zoomLabel, setZoomLabel] = useState<{ zoom: number; fit: boolean }>({ zoom: 0, fit: true });

  const fitZoom = useCallback(
    (element: HTMLCanvasElement) => Math.min(element.width / frame.width, element.height / frame.height),
    [frame.width, frame.height],
  );
  const zoomOf = useCallback(
    (element: HTMLCanvasElement) => {
      const { zoom } = view.current;
      return zoom === 'fit' ? fitZoom(element) : zoom;
    },
    [fitZoom],
  );
  const draw = useCallback(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(element.clientWidth * ratio));
    const height = Math.max(1, Math.round(element.clientHeight * ratio));
    if (element.width !== width || element.height !== height) {
      element.width = width;
      element.height = height;
    }
    const zoom = zoomOf(element);
    // Keep the image over the stage: centered on an axis it does not fill.
    const current = view.current;
    const halfWidth = width / 2 / zoom;
    const halfHeight = height / 2 / zoom;
    current.x =
      frame.width <= 2 * halfWidth
        ? frame.width / 2
        : Math.min(frame.width - halfWidth, Math.max(halfWidth, current.x));
    current.y =
      frame.height <= 2 * halfHeight
        ? frame.height / 2
        : Math.min(frame.height - halfHeight, Math.max(halfHeight, current.y));
    context.fillStyle = '#060a07';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingEnabled = zoom < 1;
    context.imageSmoothingQuality = 'high';
    context.drawImage(
      frame.images.get(shown.current)!,
      width / 2 - current.x * zoom,
      height / 2 - current.y * zoom,
      frame.width * zoom,
      frame.height * zoom,
    );
    setZoomLabel((label) =>
      label.zoom === zoom && label.fit === (current.zoom === 'fit') ? label : { zoom, fit: current.zoom === 'fit' },
    );
  }, [frame, zoomOf]);

  useEffect(draw, [draw, variant]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    return () => observer.disconnect();
  }, [draw]);
  useEffect(() => {
    canvas.current?.focus({ preventScroll: true });
  }, []);

  /** Zooms to `zoom` keeping the image point under `at` (device pixels from the stage center) in place. */
  const zoomTo = useCallback(
    (zoom: number | 'fit', at?: { x: number; y: number }) => {
      const element = canvas.current;
      if (!element) return;
      const before = zoomOf(element);
      const fit = fitZoom(element);
      const after = zoom === 'fit' ? fit : Math.min(MAX_ZOOM, Math.max(Math.min(fit, 1), zoom));
      const current = view.current;
      const { x, y } = at ?? { x: 0, y: 0 };
      current.x += x / before - x / after;
      current.y += y / before - y / after;
      current.zoom = zoom === 'fit' || after <= fit ? 'fit' : after;
      draw();
    },
    [draw, fitZoom, zoomOf],
  );
  const fromCenter = (event: { clientX: number; clientY: number }) => {
    const rect = canvas.current!.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    return {
      x: (event.clientX - rect.left - rect.width / 2) * ratio,
      y: (event.clientY - rect.top - rect.height / 2) * ratio,
    };
  };
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomTo(zoomOf(element) * 2 ** (-event.deltaY / WHEEL_STEPS_PER_DOUBLING), fromCenter(event));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [zoomTo, zoomOf]);

  const pan = (dx: number, dy: number) => {
    const element = canvas.current;
    if (!element) return;
    const zoom = zoomOf(element);
    view.current.x -= dx / zoom;
    view.current.y -= dy / zoom;
    draw();
  };
  const pointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const pointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    const ratio = window.devicePixelRatio || 1;
    pan((event.clientX - start.x) * ratio, (event.clientY - start.y) * ratio);
    drag.current = { ...start, x: event.clientX, y: event.clientY };
  };
  const pointerUp = () => {
    drag.current = null;
  };
  const keyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    const element = canvas.current!;
    const step = { x: element.width / 8, y: element.height / 8 };
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step.x, 0],
      ArrowRight: [-step.x, 0],
      ArrowUp: [0, step.y],
      ArrowDown: [0, -step.y],
    };
    const move = moves[event.key];
    if (move) pan(...move);
    else if (event.key === 'Escape') onClose();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const percent = Math.round(zoomLabel.zoom * 100);
  return (
    <div className="full-frame">
      <canvas
        ref={canvas}
        className="full-frame-canvas"
        tabIndex={0}
        aria-label={`Full-resolution frame at ${formatTimecode(frame.frame)}: drag or use the arrow keys to move, scroll to zoom, Escape to close`}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerUp}
        onLostPointerCapture={pointerUp}
        onDoubleClick={(event) => zoomTo(zoomLabel.fit ? 1 : 'fit', fromCenter(event))}
        onKeyDown={keyDown}
      />
      <div className="full-frame-bar">
        <span className="full-frame-title">
          {frame.width} × {frame.height} · {formatTimecode(frame.frame)}
        </span>
        {outdated && (
          <>
            <span
              className="full-frame-outdated"
              title="The project or the playhead changed since this frame was rendered."
            >
              <Icon name="warning" size={13} />
              Out of date
            </span>
            <button type="button" className="full-frame-button" onClick={onRenderAgain}>
              <Icon name="reset" size={13} />
              Render again
            </button>
          </>
        )}
        <span className="full-frame-zoom" aria-live="off">
          {percent}%
        </span>
        <button
          type="button"
          className="full-frame-button"
          aria-pressed={zoomLabel.fit}
          title="Show the whole frame (double-click toggles)"
          onClick={() => zoomTo('fit')}
        >
          Fit
        </button>
        <button
          type="button"
          className="full-frame-button"
          aria-pressed={!zoomLabel.fit && percent === 100}
          title="One frame pixel per screen pixel (double-click toggles)"
          onClick={() => zoomTo(1)}
        >
          100%
        </button>
        <button
          type="button"
          className="full-frame-button icon-only"
          aria-label="Close full resolution"
          title="Close full resolution (Escape)"
          onClick={onClose}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
    </div>
  );
}

/** Rendering or failed, over the shown frame or the timeline preview, with Cancel or Try again. */
function FullFrameStatus({
  state,
  onRetry,
  onDismiss,
}: Readonly<{ state: FullFrameTask; onRetry: () => void; onDismiss: () => void }>) {
  return (
    <div className="full-frame-status" role={state.status === 'failed' ? 'alert' : undefined}>
      {state.status === 'rendering' ? (
        <>
          <span className="spinner" />
          <p>Rendering {formatTimecode(state.frame)} at full resolution from the original recordings…</p>
          <button type="button" className="secondary-button" onClick={onDismiss}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <p>{state.message}</p>
          <div className="full-frame-status-actions">
            <button type="button" className="secondary-button" onClick={onRetry}>
              Try again
            </button>
            <button type="button" className="secondary-button" onClick={onDismiss}>
              Close
            </button>
          </div>
        </>
      )}
    </div>
  );
}

type FullFrame = ReturnType<typeof useFullFrame>;

/** Opens the full-resolution view on the playhead frame, or closes it. */
export function FullFrameButton({ fullFrame, unavailable }: Readonly<{ fullFrame: FullFrame; unavailable: boolean }>) {
  return (
    <button
      type="button"
      className="full-frame-toggle"
      aria-label="Preview in full resolution"
      aria-pressed={fullFrame.open}
      title="Render this frame from the original recordings at the 4K export size, to judge grading and detail at full size. Hold Original to compare. Preview only; saved edits and exports are unchanged."
      disabled={!fullFrame.open && unavailable}
      onClick={() => (fullFrame.open ? fullFrame.close() : void fullFrame.render())}
    >
      <Icon name="expand" size={14} />
      <span className="full-frame-toggle-label">Full resolution</span>
    </button>
  );
}

/** The full-resolution frame and its rendering state, over the timeline preview. */
export function FullFrameLayer({ fullFrame, variant }: Readonly<{ fullFrame: FullFrame; variant: FullFrameVariant }>) {
  return (
    <>
      {fullFrame.shown && (
        <FullFrameView
          frame={fullFrame.shown}
          variant={variant}
          outdated={fullFrame.outdated}
          onRenderAgain={() => void fullFrame.render()}
          onClose={fullFrame.close}
        />
      )}
      {fullFrame.task && (
        <FullFrameStatus
          state={fullFrame.task}
          onRetry={() => void fullFrame.render()}
          onDismiss={fullFrame.shown ? fullFrame.stop : fullFrame.close}
        />
      )}
    </>
  );
}
