import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import type { AudioAsset } from '../shared/audio.js';
import {
  resolveMediaSelection,
  sourceFrameAtRatio,
  sourcePointerRatio,
  type MediaSelections,
} from '../shared/media-selection.js';
import { damageLabel, type MediaAsset } from '../shared/media.js';
import type { ImageAsset } from '../shared/images.js';
import { MAX_VIDEO_LAYERS, type ProjectDocument } from '../shared/model.js';
import { mediaRemovalUsage } from '../shared/projects.js';
import { framesToSeconds } from '../shared/timing.js';
import {
  bestRangesHint,
  bestRangesReport,
  bestRangesUnavailable,
  recordingCount,
  replacingCount,
  useBestRanges,
  type BestRangeChange,
} from './best-ranges.js';
import { durationLabel, MEDIA_DRAG_TYPE, mediaReady, otherRateLabel, shortName } from './display.js';
import { Icon } from './icons.js';
import type { RelinkTarget } from './ImportDialog.js';
import './media-review.css';
import './media-import.css';
import { MediaMusicList, musicMatchesFilter } from './MediaMusicList.js';
import { imageMatchesFilter, MediaImageList } from './MediaImageList.js';
import './rush-source.css';
import { PanelCollapseButton, type SidePanel } from './PanelToggle.js';
import { readPreference, writePreference } from './preferences.js';
import { RemoveMediaDialog } from './RemoveMediaDialog.js';

interface Props {
  assets: MediaAsset[];
  music: AudioAsset[];
  project: ProjectDocument | null;
  ranges: MediaSelections;
  busy: boolean;
  onInsert: (mediaIds: string[]) => void;
  onInsertOnNewTrack: (mediaIds: string[]) => void;
  onDragMedia: (mediaIds: string[] | null) => void;
  onPrepare: (mediaIds: string[], blackOutDamage?: boolean) => Promise<void>;
  onPrepareMusic: (id: string) => Promise<void>;
  /** Recordings and music whose original is not at its registered path. */
  missing: ReadonlySet<string>;
  onRelink: (target: RelinkTarget | null) => void;
  onRemove: (mediaIds: string[]) => boolean;
  onRemoveMusic: (ids: string[]) => boolean;
  /** The registered images of the project's library, and those whose original is no longer in place. */
  images: readonly ImageAsset[];
  missingImages: ReadonlySet<string>;
  onRemoveImages: (ids: string[]) => boolean;
  /** Keeps each recording's best steady range as its only kept range, in one Undo step. */
  onKeepBestRanges: (changes: readonly BestRangeChange[]) => boolean;
  /** Marks a recording's range selection done, or still to review, in one Undo step. */
  onSelectionDone: (mediaId: string, done: boolean) => void;
  onImport: () => void;
  /** Changes after a successful import, so new media is not hidden by a search or filter. */
  importRevision: number;
  review: ReviewTarget | null;
  /** The reviewed recording's latest frame, which `review` does not follow. */
  currentReview: () => ReviewTarget | null;
  /** `choose` remembers the recording to return to once hovering ends. */
  onReview: (review: ReviewTarget, choose: boolean) => void;
  onReviewHoverEnd: () => void;
  /** Scrolls a recording into view, clearing a search or filter that hides it. */
  reveal: MediaReveal | null;
  /** The music recording shown in Source preview, and opening one there. */
  musicReview: string | null;
  onReviewMusic: (id: string) => void;
  /** The image shown in Source preview, and opening one there. */
  imageReview: string | null;
  onReviewImage: (id: string) => void;
  targetLayer: string;
  onCollapse: (panel: SidePanel) => void;
  collapseDisabled: boolean;
}

export interface ReviewTarget {
  mediaId: string;
  frame: number;
}
export interface MediaReveal {
  mediaId: string;
  serial: number;
}
interface HoverRequest {
  projectId: string | null;
  mediaId: string;
  element: HTMLElement;
  clientX: number;
}
interface HoverMarker {
  projectId: string | null;
  mediaId: string;
  ratio: number;
}

/**
 * The bin's recorded duration, preceded by the duration it keeps once any recording has kept ranges:
 * a recording without kept ranges counts in full.
 */
function LibraryDuration({
  assets,
  selects,
}: Readonly<{ assets: readonly MediaAsset[]; selects: ProjectDocument['selects'] | undefined }>) {
  const total = durationLabel(assets.reduce((sum, asset) => sum + asset.metadata.durationSeconds, 0));
  const kept =
    selects && assets.some((asset) => selects[asset.id])
      ? durationLabel(
          assets.reduce((sum, asset) => {
            const ranges = selects[asset.id];
            if (!ranges) return sum + asset.metadata.durationSeconds;
            return (
              sum +
              framesToSeconds(
                ranges.reduce((frames, range) => frames + range.sourceOut - range.sourceIn, 0),
                asset.metadata.frameRate,
              )
            );
          }, 0),
        )
      : null;
  return (
    <span
      className="count library-stat library-total"
      title={
        kept === null
          ? "Total duration of the project's video recordings"
          : `Kept ranges ${kept} of the ${total} recorded; a recording without kept ranges counts in full`
      }
    >
      <Icon name="clock" size={11} />
      {kept !== null && (
        <>
          <Duration className="library-kept" label={kept} />
          <span className="library-kept-separator">/</span>
          <Duration label={total} />
        </>
      )}
      {kept === null && total}
    </span>
  );
}

/** Narrow panels hide the tenths of a kept / total pair; the tooltip keeps them. */
function Duration({ label, className }: Readonly<{ label: string; className?: string }>) {
  const point = label.lastIndexOf('.');
  return (
    <span className={className}>
      {label.slice(0, point)}
      <span className="library-tenths">{label.slice(point)}</span>
    </span>
  );
}

// Crossing from one card to the next keeps the hover preview instead of closing it in between.
const HOVER_END_DELAY_MS = 150;

/** The part of a card that hover-scrubs: the thumbnail in grid view, the whole review button in list view. */
function scrubZone(card: HTMLElement, view: 'list' | 'grid'): HTMLElement | null {
  return card.querySelector<HTMLElement>(view === 'grid' ? '.media-thumb' : '.media-item-main');
}

function contains(bounds: DOMRect, x: number, y: number): boolean {
  return x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
}

/** List view's scrub zone spans the card: this strip maps it to the whole recording and its kept ranges. */
function ScrubStrip({
  frameCount,
  kept,
}: Readonly<{ frameCount: number; kept: ProjectDocument['selects'][string] | undefined }>) {
  return (
    <span className="media-scrub-strip" aria-hidden="true">
      {(kept ?? [{ sourceIn: 0, sourceOut: frameCount }]).map((range) => (
        <span
          key={range.sourceIn}
          style={{
            left: `${(range.sourceIn / frameCount) * 100}%`,
            width: `${((range.sourceOut - range.sourceIn) / frameCount) * 100}%`,
          }}
        />
      ))}
    </span>
  );
}

const STATUS_LABEL: Record<MediaAsset['status'], string> = {
  ready: 'Ready',
  registered: 'Not prepared',
  queued: 'Queued',
  preparing: 'Preparing',
  error: 'Preparation failed',
};
const STATUS_ICON = {
  ready: 'check',
  registered: 'activity',
  queued: 'activity',
  preparing: 'activity',
  error: 'warning',
} as const;

function externalFiles(transfer: DataTransfer): boolean {
  return Array.from(transfer.types).includes('Files') && !Array.from(transfer.types).includes(MEDIA_DRAG_TYPE);
}

function MissingOriginals({ count, busy, onRelink }: Readonly<{ count: number; busy: boolean; onRelink: () => void }>) {
  if (!count) return null;
  return (
    <div className="media-missing-bar">
      <Icon name="warning" size={14} />
      <span>
        {count} {count === 1 ? 'original is' : 'originals are'} missing
      </span>
      <button
        type="button"
        className="secondary-button small"
        title="Search the folder your recordings were moved to and relink every one found"
        disabled={busy}
        onClick={onRelink}
      >
        <Icon name="link" size={14} />
        Relink folder…
      </button>
    </div>
  );
}

function cardStatus(asset: MediaAsset, lost: boolean, readyLabel: string) {
  if (lost)
    return {
      state: 'missing',
      label: 'Original missing',
      spoken: 'Original missing',
      icon: 'warning',
      title: `Not found at ${asset.sourcePath}`,
    } as const;
  const label = asset.status === 'ready' ? readyLabel : STATUS_LABEL[asset.status];
  if (asset.status === 'error' && asset.damage.length)
    return { state: 'error', label: 'Damaged', spoken: 'Damaged', icon: 'warning', title: asset.error ?? '' } as const;
  return {
    state: asset.status,
    label,
    spoken: STATUS_LABEL[asset.status],
    icon: STATUS_ICON[asset.status],
    title: asset.error ?? label,
  };
}

function MediaAction({
  asset,
  hasProject,
  trimmed,
  targetLayer,
  trackLimit,
  busy,
  missing,
  onInsert,
  onInsertOnNewTrack,
  onPrepare,
  onRelink,
}: Readonly<{
  asset: MediaAsset;
  hasProject: boolean;
  trimmed: boolean;
  targetLayer: string;
  trackLimit: boolean;
  busy: boolean;
  missing: boolean;
  onInsert: Props['onInsert'];
  onInsertOnNewTrack: Props['onInsertOnNewTrack'];
  onPrepare: Props['onPrepare'];
  onRelink: Props['onRelink'];
}>) {
  const rangeLabel = trimmed ? 'selected range' : 'full recording';
  if (missing)
    return (
      <>
        <button
          className="icon-button relink-media"
          aria-label={`Relink ${asset.name}`}
          title={`Original missing at ${asset.sourcePath}. Relink it to its moved copy`}
          disabled={busy}
          onClick={() => onRelink({ kind: 'video', id: asset.id, name: asset.name, sourcePath: asset.sourcePath })}
        >
          <Icon name="link" size={15} />
        </button>
        <span className="media-action-space" aria-hidden="true" />
      </>
    );
  if (mediaReady(asset))
    return (
      <>
        <button
          className="icon-button add-media"
          aria-label={`Add ${asset.name} to timeline`}
          title={`Add ${rangeLabel} to ${targetLayer}`}
          disabled={!hasProject || busy}
          onClick={() => onInsert([asset.id])}
        >
          <Icon name="plus" size={16} />
        </button>
        <button
          className="icon-button add-media-new-track"
          aria-label={`Add ${asset.name} to a new track`}
          title={
            trackLimit
              ? `A project can have at most ${MAX_VIDEO_LAYERS} video tracks`
              : `Add ${rangeLabel} to a new track`
          }
          disabled={!hasProject || busy || trackLimit}
          onClick={() => onInsertOnNewTrack([asset.id])}
        >
          <Icon name="layers" size={15} />
        </button>
      </>
    );
  if (asset.status === 'queued' || asset.status === 'preparing')
    return (
      <>
        <span className="media-action-space" aria-hidden="true" />
        <span className="media-action-space" aria-hidden="true" />
      </>
    );
  if (asset.damage.length)
    return (
      <>
        <button
          className="icon-button prepare-media"
          aria-label={`Prepare ${asset.name} with damaged frames shown black`}
          title={`Prepare with the damaged frames ${damageLabel(asset.damage)} shown black`}
          disabled={busy}
          onClick={() => {
            void onPrepare([asset.id], true);
          }}
        >
          <Icon name="wrench" size={15} />
        </button>
        <span className="media-action-space" aria-hidden="true" />
      </>
    );
  return (
    <>
      <button
        className="icon-button prepare-media"
        aria-label={`Prepare ${asset.name}`}
        title={asset.error ?? 'Prepare'}
        disabled={busy}
        onClick={() => {
          void onPrepare([asset.id]);
        }}
      >
        <Icon name={asset.status === 'error' ? 'reset' : 'wand'} size={15} />
      </button>
      <span className="media-action-space" aria-hidden="true" />
    </>
  );
}

export function MediaLibrary({
  assets,
  music,
  project,
  ranges,
  busy,
  onInsert,
  onInsertOnNewTrack,
  onDragMedia,
  onPrepare,
  onPrepareMusic,
  missing,
  onRelink,
  onRemove,
  onRemoveMusic,
  images,
  missingImages,
  onRemoveImages,
  onKeepBestRanges,
  onSelectionDone,
  onImport,
  importRevision,
  review,
  currentReview,
  onReview,
  onReviewHoverEnd,
  reveal,
  musicReview,
  onReviewMusic,
  imageReview,
  onReviewImage,
  targetLayer,
  onCollapse,
  collapseDisabled,
}: Readonly<Props>) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('name');
  const [view, setView] = useState<'list' | 'grid'>(() =>
    readPreference('pascap-media-view') === 'grid' ? 'grid' : 'list',
  );
  const [hoverPreview, setHoverPreview] = useState(() => readPreference('pascap-media-hover-preview') !== 'off');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const rangeIdPrefix = useId();
  const selectAll = useRef<HTMLInputElement>(null);
  const [lastSelected, setLastSelected] = useState<string | null>(null);
  const [dropError, setDropError] = useState('');
  const [confirmPrepare, setConfirmPrepare] = useState(false);
  const [removing, setRemoving] = useState<readonly string[] | null>(null);
  const [hover, setHover] = useState<HoverMarker | null>(null);
  const hoverRequest = useRef<HoverRequest | null>(null);
  const hoverAnimation = useRef<number | null>(null);
  const hoverEnd = useRef<number | null>(null);
  const projectId = project?.id ?? null;
  const latestLibrary = useRef({ assets, projectId });
  latestLibrary.current = { assets, projectId };

  const cancelHoverEnd = (): void => {
    if (hoverEnd.current !== null) clearTimeout(hoverEnd.current);
    hoverEnd.current = null;
  };
  const clearHover = useCallback((): void => {
    if (hoverAnimation.current !== null) cancelAnimationFrame(hoverAnimation.current);
    hoverAnimation.current = null;
    hoverRequest.current = null;
    setHover(null);
  }, []);
  useEffect(() => {
    clearHover();
    setSelected(new Set());
    setLastSelected(null);
    setConfirmPrepare(false);
    setRemoving(null);
    return () => {
      if (hoverAnimation.current !== null) cancelAnimationFrame(hoverAnimation.current);
      if (hoverEnd.current !== null) clearTimeout(hoverEnd.current);
      hoverAnimation.current = null;
      hoverEnd.current = null;
      hoverRequest.current = null;
    };
  }, [clearHover, projectId]);
  useEffect(() => {
    if (importRevision === 0) return;
    setSearch('');
    setFilter('all');
  }, [importRevision]);
  useEffect(() => {
    const preventNavigation = (event: globalThis.DragEvent): void => {
      if (!event.dataTransfer || !externalFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
      // A refused desktop drop may never dispatch "drop"; explain it during dragover too.
      setDropError('Dropping files is not supported. Use Import to add recordings; originals stay in place.');
    };
    window.addEventListener('dragover', preventNavigation);
    window.addEventListener('drop', preventNavigation);
    return () => {
      window.removeEventListener('dragover', preventNavigation);
      window.removeEventListener('drop', preventNavigation);
    };
  }, []);

  const applyHover = (request: HoverRequest, choose = false): boolean => {
    if (request.projectId !== latestLibrary.current.projectId) return false;
    const asset = latestLibrary.current.assets.find((item) => item.id === request.mediaId);
    if (!asset || !mediaReady(asset) || !request.element.isConnected) return false;
    const bounds = request.element.getBoundingClientRect();
    if (bounds.width <= 0) return false;
    const ratio = sourcePointerRatio(request.clientX, bounds.left, bounds.width);
    cancelHoverEnd();
    onReview({ mediaId: asset.id, frame: sourceFrameAtRatio(ratio, asset.metadata.frameCount) }, choose);
    setHover({ projectId: request.projectId, mediaId: asset.id, ratio });
    return true;
  };
  /** Only the scrub zone moves the preview; the card's other controls hold the last hovered frame. */
  const queueHover = (event: PointerEvent<HTMLElement>, asset: MediaAsset): void => {
    if (!hoverPreview || !mediaReady(asset) || event.pointerType === 'touch' || event.buttons !== 0) return;
    const zone = scrubZone(event.currentTarget, view);
    if (!zone || !contains(zone.getBoundingClientRect(), event.clientX, event.clientY)) return;
    hoverRequest.current = { projectId, mediaId: asset.id, element: zone, clientX: event.clientX };
    if (hoverAnimation.current !== null) return;
    hoverAnimation.current = requestAnimationFrame(() => {
      hoverAnimation.current = null;
      const request = hoverRequest.current;
      hoverRequest.current = null;
      if (request) applyHover(request);
    });
  };
  const endHover = (): void => {
    cancelHoverEnd();
    clearHover();
    onReviewHoverEnd();
  };
  const leaveHover = (): void => {
    if (hoverAnimation.current !== null) cancelAnimationFrame(hoverAnimation.current);
    hoverAnimation.current = null;
    hoverRequest.current = null;
    setHover(null);
    cancelHoverEnd();
    hoverEnd.current = window.setTimeout(endHover, HOVER_END_DELAY_MS);
  };
  const toggleHoverPreview = (): void => {
    const next = !hoverPreview;
    setHoverPreview(next);
    writePreference('pascap-media-hover-preview', next ? 'on' : 'off');
    if (!next) endHover();
  };
  const activateReview = (asset: MediaAsset): void => {
    if (!mediaReady(asset)) return;
    // A click before the next animation frame chooses the frame under the pointer.
    const pending = hoverRequest.current;
    if (pending?.mediaId === asset.id) {
      hoverRequest.current = null;
      if (applyHover(pending, true)) return;
    }
    const range = resolveMediaSelection(asset.id, asset.metadata.frameCount, ranges);
    const shown = currentReview();
    onReview(shown?.mediaId === asset.id ? shown : { mediaId: asset.id, frame: range.sourceIn }, true);
  };
  const reviewedAsset = assets.find((asset) => asset.id === review?.mediaId && mediaReady(asset));

  const done = useMemo(() => new Set(project?.selectsDone), [project]);
  const usage = useMemo(() => {
    const counts = new Map<string, number>();
    project?.clips.forEach((clip) => counts.set(clip.mediaId, (counts.get(clip.mediaId) ?? 0) + 1));
    return counts;
  }, [project]);
  const visible = useMemo(
    () =>
      assets
        .filter((asset) => {
          if (!asset.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())) return false;
          if (filter === 'ready') return mediaReady(asset);
          if (filter === 'unprepared') return !mediaReady(asset);
          if (filter === 'used') return usage.has(asset.id);
          if (filter === 'unused') return !usage.has(asset.id);
          if (filter === 'done') return done.has(asset.id);
          if (filter === 'todo') return !done.has(asset.id);
          return true;
        })
        .sort((left, right) => {
          if (sort === 'duration')
            return (
              right.metadata.frameCount - left.metadata.frameCount ||
              left.name.localeCompare(right.name, undefined, { numeric: true })
            );
          if (sort === 'recent') return right.fingerprint.mtimeMs - left.fingerprint.mtimeMs;
          return left.name.localeCompare(right.name, undefined, { numeric: true });
        }),
    [assets, done, filter, search, sort, usage],
  );
  const revealed = useRef(reveal?.serial ?? 0);
  useEffect(() => {
    if (!reveal || reveal.serial === revealed.current) return;
    if (!visible.some((asset) => asset.id === reveal.mediaId)) {
      // Runs again once the cleared search and filter show it.
      setSearch('');
      setFilter('all');
      return;
    }
    revealed.current = reveal.serial;
    const card = document.querySelector<HTMLElement>(`.media-item[data-media-id="${CSS.escape(reveal.mediaId)}"]`);
    const list = card?.closest<HTMLElement>('.media-items');
    if (!card || !list) return;
    // Scrolls only the list: scrollIntoView could also scroll the workspace.
    const item = card.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [reveal, visible]);
  const selectedAssets = useMemo(() => assets.filter((asset) => selected.has(asset.id)), [assets, selected]);
  const selectionKey = [...selected].join('|');
  const best = useBestRanges(selectedAssets, project?.selects);
  const bestUnavailable = bestRangesUnavailable(best);
  const replacing = replacingCount(best);
  const [bestConfirm, setBestConfirm] = useState<string | null>(null);
  const [bestReport, setBestReport] = useState<{ key: string; text: string } | null>(null);
  const visibleMusic = music.filter((asset) => musicMatchesFilter(asset, project, search, filter));
  const visibleImages = images.filter((image) => imageMatchesFilter(image, missingImages, search, filter));
  // Damaged recordings need their own explicit choice to show the damage black.
  const prepareIds = selectedAssets
    .filter((asset) => !mediaReady(asset) && !['queued', 'preparing'].includes(asset.status) && !asset.damage.length)
    .map((asset) => asset.id);
  const allVisibleSelected = visible.length > 0 && visible.every((asset) => selected.has(asset.id));
  useEffect(() => {
    if (selectAll.current)
      selectAll.current.indeterminate = !allVisibleSelected && visible.some((asset) => selected.has(asset.id));
  }, [allVisibleSelected, selected, visible]);

  const toggle = (id: string): void => {
    setConfirmPrepare(false);
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setLastSelected(id);
  };
  const choose = (event: MouseEvent, id: string): void => {
    setConfirmPrepare(false);
    if (event.shiftKey && lastSelected !== null) {
      const from = visible.findIndex((asset) => asset.id === lastSelected);
      const to = visible.findIndex((asset) => asset.id === id);
      if (from >= 0 && to >= 0) {
        setSelected(
          (previous) =>
            new Set([
              ...previous,
              ...visible.slice(Math.min(from, to), Math.max(from, to) + 1).map((asset) => asset.id),
            ]),
        );
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) toggle(id);
    else setLastSelected(id);
  };
  const prepareSelected = (): void => {
    setBestConfirm(null);
    if (prepareIds.length > 1) setConfirmPrepare(true);
    else void onPrepare(prepareIds);
  };
  const keepBest = (): void => {
    setBestConfirm(null);
    if (onKeepBestRanges(best.changes)) setBestReport({ key: selectionKey, text: bestRangesReport(best) });
  };
  const requestBest = (): void => {
    if (!project || busy || bestUnavailable) return;
    setConfirmPrepare(false);
    setBestReport(null);
    if (replacing) setBestConfirm(selectionKey);
    else keepBest();
  };
  const setLibraryView = (next: 'list' | 'grid'): void => {
    setView(next);
    writePreference('pascap-media-view', next);
  };
  const clearSelected = (): void => {
    setSelected(new Set());
    setLastSelected(null);
    setConfirmPrepare(false);
  };
  const remove = (ids: readonly string[]): void => {
    const first = visible.findIndex((asset) => ids.includes(asset.id));
    const remaining = (asset: MediaAsset): boolean => !ids.includes(asset.id);
    const neighbor =
      visible.slice(first + 1).find(remaining) ?? visible.slice(0, Math.max(0, first)).reverse().find(remaining);
    setRemoving(null);
    if (!onRemove([...ids])) return;
    setSelected((previous) => new Set([...previous].filter((id) => !ids.includes(id))));
    setConfirmPrepare(false);
    // The removed card took focus with it; keep keyboard users in the list without opening a review.
    requestAnimationFrame(() => {
      const target = neighbor
        ? document.querySelector<HTMLElement>(`.media-item[data-media-id="${CSS.escape(neighbor.id)}"] .media-checkbox`)
        : document.querySelector<HTMLElement>('[aria-label="Search media"]');
      target?.focus();
    });
  };
  const requestRemove = (ids: readonly string[]): void => {
    if (!project || busy || !ids.length) return;
    if (mediaRemovalUsage(project, { videoIds: ids, audioIds: [], imageIds: [] }).clips > 0) setRemoving(ids);
    else remove(ids);
  };
  const removingUsage =
    removing && project ? mediaRemovalUsage(project, { videoIds: removing, audioIds: [], imageIds: [] }) : null;

  return (
    <aside className="media-panel panel editor-media" aria-label="Media library">
      <div className="panel-heading">
        <div className="library-heading-title">
          <h2>
            Media{' '}
            <span
              className="count library-stat"
              title={`${assets.length} video ${assets.length === 1 ? 'recording' : 'recordings'} in this project`}
            >
              <Icon name="video" size={11} />
              {assets.length}
            </span>
          </h2>
          {assets.length > 0 && <LibraryDuration assets={assets} selects={project?.selects} />}
        </div>
        <div className="library-heading-actions">
          <button
            className="secondary-button small"
            aria-label="Import media"
            title="Import video and music recordings and images; originals stay in place"
            disabled={busy}
            onClick={onImport}
          >
            <Icon name="plus" size={15} />
            <span className="library-import-label">Import</span>
          </button>
          <PanelCollapseButton panel="media" disabled={collapseDisabled} onToggle={onCollapse} />
        </div>
      </div>
      <div className="library-search-row">
        <div className="library-search">
          <Icon name="search" size={15} />
          <input
            aria-label="Search media"
            placeholder="Search recordings"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {search && (
            <button
              className="icon-button library-clear-search"
              aria-label="Clear media search"
              title="Clear search"
              onClick={() => setSearch('')}
            >
              <Icon name="x" size={14} />
            </button>
          )}
        </div>
        <div className="library-view-controls">
          <button
            className={`icon-button ${hoverPreview ? 'active' : ''}`}
            aria-label="Preview on hover"
            title={
              hoverPreview
                ? 'Preview on hover: the pointer over a thumbnail (a whole card in list view) shows its recording in Source preview until it leaves. Click to turn off'
                : 'Preview on hover is off: click a recording to show it in Source preview. Click to turn on'
            }
            aria-pressed={hoverPreview}
            onClick={toggleHoverPreview}
          >
            <Icon name="scrub" size={15} />
          </button>
          <span className="library-view-separator" aria-hidden="true" />
          <button
            className={`icon-button ${view === 'list' ? 'active' : ''}`}
            aria-label="List view"
            title="List view: compact recording list"
            aria-pressed={view === 'list'}
            onClick={() => setLibraryView('list')}
          >
            <Icon name="list" size={15} />
          </button>
          <button
            className={`icon-button ${view === 'grid' ? 'active' : ''}`}
            aria-label="Grid view"
            title="Grid view: thumbnail grid"
            aria-pressed={view === 'grid'}
            onClick={() => setLibraryView('grid')}
          >
            <Icon name="grid" size={15} />
          </button>
        </div>
      </div>
      <div className="library-filters">
        <select
          aria-label="Filter media"
          title="Show only some recordings"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        >
          <option value="all">All recordings</option>
          <option value="ready">Ready</option>
          <option value="unprepared">Not prepared</option>
          <option value="used">In timeline</option>
          <option value="unused">Not in timeline</option>
          <option value="done">Selection done</option>
          <option value="todo">Selection not done</option>
        </select>
        <select
          aria-label="Sort media"
          title="Order of the recordings"
          value={sort}
          onChange={(event) => setSort(event.target.value)}
        >
          <option value="name">By name</option>
          <option value="duration">By duration</option>
          <option value="recent">Newest first</option>
        </select>
      </div>
      <div className="library-summary" data-selected={selectedAssets.length}>
        <label>
          <input
            ref={selectAll}
            type="checkbox"
            aria-label="Select visible recordings"
            disabled={!visible.length}
            checked={allVisibleSelected}
            onChange={() => {
              setConfirmPrepare(false);
              setSelected((previous) => {
                const next = new Set(previous);
                visible.forEach((asset) => {
                  if (allVisibleSelected) next.delete(asset.id);
                  else next.add(asset.id);
                });
                return next;
              });
            }}
          />
          <span>{selectedAssets.length ? `${selectedAssets.length} selected` : 'Select all'}</span>
        </label>
        {visible.length !== assets.length && (
          <span className="library-visible-count" title="Matching recordings">
            {visible.length} / {assets.length}
          </span>
        )}
        {assets.length > 0 && !selectedAssets.length && (
          <span className="library-done-count" title="Recordings whose range selection is marked done">
            <Icon name="check" size={11} />
            {assets.filter((asset) => done.has(asset.id)).length}/{assets.length} done
          </span>
        )}
        {selectedAssets.length > 0 && (
          <span className="library-selection-actions">
            <button
              className="secondary-button small library-best-ranges"
              aria-label="Use best steady ranges"
              title={bestUnavailable ?? bestRangesHint(best)}
              aria-disabled={bestUnavailable !== null}
              aria-busy={best.loading}
              disabled={!project || busy}
              onClick={requestBest}
            >
              <Icon name="star" size={13} />
              <span className="library-action-label best">Use best</span>
              {!best.loading && best.changes.length > 0 && (
                <span className="library-best-count">{best.changes.length}</span>
              )}
            </button>
            {selectedAssets.length > 1 && prepareIds.length > 0 && (
              <button
                className="secondary-button small"
                aria-label="Prepare selected"
                title="Prepare editing proxies for the selected recordings"
                disabled={busy || confirmPrepare}
                onClick={prepareSelected}
              >
                <Icon name="wand" size={13} />
                <span className="library-action-label prepare">Prepare</span>
              </button>
            )}
            {selectedAssets.length > 1 && (
              <>
                <button
                  className="icon-button"
                  aria-label="Remove selected from project"
                  title="Remove the selected recordings from this project; original recordings are kept"
                  disabled={!project || busy}
                  onClick={() => requestRemove(selectedAssets.map((asset) => asset.id))}
                >
                  <Icon name="trash" size={14} />
                </button>
                <button
                  className="icon-button"
                  aria-label="Clear selected"
                  title="Clear selection"
                  onClick={clearSelected}
                >
                  <Icon name="x" size={14} />
                </button>
              </>
            )}
          </span>
        )}
      </div>
      {bestConfirm === selectionKey && replacing > 0 && (
        <fieldset className="prepare-confirm best-ranges-confirm">
          <legend>
            Replace the kept ranges of {recordingCount(replacing)}? Each selected recording keeps only its best steady
            range.
          </legend>
          <div>
            <button className="primary-button small" disabled={busy} onClick={keepBest}>
              Replace kept ranges
            </button>
            <button className="secondary-button small" onClick={() => setBestConfirm(null)}>
              Cancel
            </button>
          </div>
        </fieldset>
      )}
      {bestReport?.key === selectionKey && (
        <output className="media-best-report">
          <span>{bestReport.text}</span>
          <button
            className="icon-button"
            aria-label="Dismiss best steady range report"
            onClick={() => setBestReport(null)}
          >
            <Icon name="x" size={14} />
          </button>
        </output>
      )}
      {confirmPrepare && prepareIds.length > 1 && (
        <fieldset className="prepare-confirm">
          <legend>Prepare {prepareIds.length} editing proxies?</legend>
          <div>
            <button
              className="primary-button small"
              disabled={busy}
              onClick={() => {
                setConfirmPrepare(false);
                void onPrepare(prepareIds);
              }}
            >
              Prepare {prepareIds.length}
            </button>
            <button className="secondary-button small" onClick={() => setConfirmPrepare(false)}>
              Cancel
            </button>
          </div>
        </fieldset>
      )}
      {dropError && (
        <div className="media-file-error" role="alert">
          <span>{dropError}</span>
          <button className="icon-button" aria-label="Dismiss file import error" onClick={() => setDropError('')}>
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
      <MissingOriginals
        count={[...assets, ...music].filter((asset) => missing.has(asset.id)).length}
        busy={busy}
        onRelink={() => onRelink(null)}
      />
      <div className={`media-items ${view}`} onScroll={clearHover}>
        {visible.map((asset) => {
          const count = asset.metadata.frameCount;
          const range = resolveMediaSelection(asset.id, count, ranges);
          const trimmed = range.sourceIn !== 0 || range.sourceOut !== count;
          const rangeId = `${rangeIdPrefix}-${asset.id}`;
          const excerptCount = usage.get(asset.id) ?? 0;
          const excerptLabel = `${excerptCount} ${excerptCount === 1 ? 'clip' : 'clips'}`;
          const usageDescription = excerptCount > 0 ? `, ${excerptLabel} in timeline` : '';
          const lost = missing.has(asset.id);
          const status = cardStatus(asset, lost, excerptCount > 0 ? `${excerptLabel} in timeline` : 'Ready');
          const usable = mediaReady(asset) && !lost;
          const marker = hover?.projectId === projectId && hover.mediaId === asset.id && (
            <span className="media-hover-marker" style={{ left: `${hover.ratio * 100}%` }} aria-hidden="true" />
          );
          return (
            <article
              key={asset.id}
              className={`media-item ${selected.has(asset.id) ? 'selected' : ''} ${reviewedAsset?.id === asset.id ? 'reviewing' : ''}`}
              data-media-id={asset.id}
              data-scrubs={hoverPreview && mediaReady(asset)}
              draggable={usable}
              onDragStart={(event) => {
                clearHover();
                const ids = selected.has(asset.id)
                  ? selectedAssets.filter(mediaReady).map((item) => item.id)
                  : [asset.id];
                event.dataTransfer.setData(MEDIA_DRAG_TYPE, JSON.stringify(ids));
                event.dataTransfer.effectAllowed = 'copy';
                onDragMedia(ids);
              }}
              onDragEnd={() => onDragMedia(null)}
              onPointerMove={(event) => queueHover(event, asset)}
              onPointerLeave={leaveHover}
            >
              <input
                className="media-checkbox"
                type="checkbox"
                aria-label={`Select ${asset.name}`}
                checked={selected.has(asset.id)}
                onChange={() => toggle(asset.id)}
              />
              <button
                className="media-item-main"
                aria-label={`Review ${asset.name}`}
                aria-describedby={trimmed ? rangeId : undefined}
                onClick={(event) => {
                  choose(event, asset.id);
                  activateReview(asset);
                }}
                onFocus={() => activateReview(asset)}
                onDoubleClick={() => {
                  if (project && !busy && usable) onInsert([asset.id]);
                }}
                title={
                  excerptCount > 0
                    ? `Choose another range from the original recording · ${asset.sourcePath}`
                    : asset.sourcePath
                }
              >
                <span className="media-thumb" data-source-in={range.sourceIn} data-source-out={range.sourceOut}>
                  {asset.prepared && !lost ? (
                    <img
                      loading="lazy"
                      draggable={false}
                      src={`/api/media/${asset.id}/thumbnail/${asset.prepared.thumbnailFrames[0]}`}
                      alt={`Thumbnail of ${asset.name}`}
                    />
                  ) : (
                    <Icon name="video" size={23} />
                  )}
                  {range.sourceIn > 0 && (
                    <span
                      className="media-thumb-omitted before"
                      style={{ width: `${(range.sourceIn / count) * 100}%` }}
                      aria-hidden="true"
                    />
                  )}
                  {range.sourceOut < count && (
                    <span
                      className="media-thumb-omitted after"
                      style={{ width: `${((count - range.sourceOut) / count) * 100}%` }}
                      aria-hidden="true"
                    />
                  )}
                  {view === 'grid' && marker}
                </span>
                <span className="media-item-info">
                  <strong>{shortName(asset.name)}</strong>
                  <span className="media-recording-meta">
                    <span
                      className="media-recording-duration"
                      title={`${durationLabel(asset.metadata.durationSeconds)}${otherRateLabel(asset)} · ${asset.metadata.frameCount} original source frames`}
                    >
                      {durationLabel(asset.metadata.durationSeconds)}
                      {otherRateLabel(asset)}{' '}
                      <span className="media-resolution">
                        · {asset.metadata.width} × {asset.metadata.height}
                      </span>
                    </span>
                    {excerptCount > 0 && (
                      <span className="media-usage-badge" title={`${excerptLabel} from this recording in this project`}>
                        {excerptLabel}
                      </span>
                    )}
                    {asset.status === 'ready' && asset.damage.length > 0 && (
                      <span
                        className="media-damage-badge"
                        title={`Damaged frames ${damageLabel(asset.damage)} cannot be decoded and are shown black`}
                      >
                        Damaged
                      </span>
                    )}
                    {status.state !== 'ready' && <span className="media-status-text">{status.label}</span>}
                  </span>
                  {trimmed && (
                    <span className="sr-only" id={rangeId}>
                      Selected range: frames {range.sourceIn} to {range.sourceOut} of {count}, OUT exclusive
                    </span>
                  )}
                </span>
                {view === 'list' && hoverPreview && mediaReady(asset) && (
                  <ScrubStrip frameCount={count} kept={project?.selects[asset.id]} />
                )}
                {view === 'list' && marker}
              </button>
              <button
                className="media-done"
                type="button"
                aria-label={`Range selection of ${asset.name} done`}
                aria-pressed={done.has(asset.id)}
                title={
                  done.has(asset.id)
                    ? 'Range selection done. Click to mark it still to review'
                    : 'Mark range selection done'
                }
                disabled={!project || busy}
                onClick={() => onSelectionDone(asset.id, !done.has(asset.id))}
              >
                <Icon name="check" size={11} />
              </button>
              <span
                className={`media-state ${status.state}`}
                data-used={usage.has(asset.id)}
                title={status.title}
                aria-label={`${asset.name}: ${status.spoken}${usageDescription}`}
              >
                <span className="media-state-icon" aria-hidden="true">
                  <Icon name={status.icon} size={13} />
                </span>
                <small>{status.label}</small>
              </span>
              <MediaAction
                asset={asset}
                hasProject={project !== null}
                trimmed={trimmed}
                targetLayer={targetLayer}
                trackLimit={(project?.layers.length ?? 0) >= MAX_VIDEO_LAYERS}
                busy={busy}
                missing={lost}
                onInsert={onInsert}
                onInsertOnNewTrack={onInsertOnNewTrack}
                onPrepare={onPrepare}
                onRelink={onRelink}
              />
              <button
                className="icon-button media-remove"
                aria-label={`Remove ${asset.name} from project`}
                title="Remove from this project; the original recording is kept"
                disabled={!project || busy}
                onClick={() => requestRemove([asset.id])}
              >
                <Icon name="trash" size={14} />
              </button>
            </article>
          );
        })}
        {!visible.length && !visibleMusic.length && !visibleImages.length && (
          <div className="empty-library">
            <Icon name="folder" size={30} />
            <strong>
              {assets.length || music.length || images.length ? 'No matching media' : 'Your media library is empty'}
            </strong>
            <p>
              {assets.length || music.length || images.length
                ? 'Try another search or filter.'
                : 'Import video and music recordings. Originals stay in place; PasCap prepares light editing copies.'}
            </p>
            {assets.length ? (
              <button
                className="secondary-button small"
                onClick={() => {
                  setSearch('');
                  setFilter('all');
                }}
              >
                Clear media filters
              </button>
            ) : (
              <button className="primary-button small" disabled={busy} onClick={onImport}>
                <Icon name="plus" size={14} />
                Import media
              </button>
            )}
          </div>
        )}
        <MediaMusicList
          music={visibleMusic}
          project={project}
          busy={busy}
          missing={missing}
          reviewing={musicReview}
          onReview={onReviewMusic}
          onPrepare={onPrepareMusic}
          onRelink={onRelink}
          onRemove={onRemoveMusic}
        />
        <MediaImageList
          images={visibleImages}
          projectId={projectId}
          busy={busy}
          missing={missingImages}
          reviewing={imageReview}
          onReview={onReviewImage}
          onRemove={onRemoveImages}
        />
      </div>
      {removing && removingUsage && (
        <RemoveMediaDialog
          names={removing.map((id) => assets.find((asset) => asset.id === id)?.name ?? id)}
          clips={removingUsage.clips}
          music={removingUsage.music}
          busy={busy}
          onCancel={() => setRemoving(null)}
          onConfirm={() => remove(removing)}
        />
      )}
    </aside>
  );
}
