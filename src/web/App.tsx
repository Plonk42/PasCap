import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { GpuComparison, GpuCompositionComparison } from '../preview/compositor.js';
import type { OriginalMode, PreviewDiagnostics, PreviewEngine } from '../preview/engine.js';
import type { AudioAsset } from '../shared/audio.js';
import type { Brief } from '../shared/assistant-session.js';
import type { ColorSettings } from '../shared/color.js';
import { applyCommand, EditHistory, type EditCommand } from '../shared/commands.js';
import type { ExportProfile } from '../shared/export.js';
import { needsLayeredExport } from '../shared/export.js';
import {
  resolveMediaSelection,
  validateMediaSelection,
  type MediaSelection,
  type MediaSelections,
} from '../shared/media-selection.js';
import type { MediaAsset, MediaJob } from '../shared/media.js';
import type { ImageAsset, ImageRegistration } from '../shared/images.js';
import {
  createClip,
  createLayer,
  createProject,
  MAX_VIDEO_LAYERS,
  projectSchema,
  type ProjectDocument,
  type SelectRange,
  type VideoLayer,
} from '../shared/model.js';
import { musicClips } from '../shared/music-lanes.js';
import {
  projectAudioIds,
  projectVideoIds,
  removeProjectMedia,
  withVideoRates,
  type MediaRemoval,
  type ProjectSummary,
} from '../shared/projects.js';
import { removeSelectedRange, splitSourceFrame, trimAtPlayhead, type TimelineRange } from '../shared/rush-editing.js';
import { splitAdjustmentReason } from './adjustment-ui.js';
import { activeSelectIndex, appliedSelections, applySelectRange } from '../shared/selects.js';
import { forEachSerial } from '../shared/serial.js';
import { validateSourceRanges } from '../shared/source-range.js';
import { calculateLayout, layerClips } from '../shared/timeline.js';
import type { Toolchain } from '../shared/toolchain.js';
import type { AnalysisFrame } from '../shared/white-balance.js';
import type { OperationOutput } from '../shared/operations/index.js';
import { IMPORT_TIMEOUT_MS, proxyUrl, type RequestOptions } from './api.js';
import { Autosave, type SaveState } from './autosave.js';
import { AssistantEditingBanner, AssistantEndedBanner, useFollowAssistant } from './AssistantSession.js';
import type { BestRangeChange } from './best-ranges.js';
import { toggleBoundary, trackRange, type SelectionClick, type SelectionItem } from './boundary-selection.js';
import { callOperation } from './operations.js';
import { waitForService } from './connection.js';
import { DeferredPanel } from './DeferredPanel.js';
import { mediaReady } from './display.js';
import { Icon } from './icons.js';
import { PanelRail, toggleSidePanel, type SidePanel } from './PanelToggle.js';
import { trackPointerFocus, type PointerFocus } from './pointer-focus.js';
import { useRestingValue } from './use-delayed-flag.js';
import { followedItem, followedItemAt, type FollowedItem } from './follow-playhead.js';
import { chooseProjectFile, readProjectFile } from './project-file.js';
import type { InspectorMode, InspectorSectionRequest, InspectorSectionTarget } from './InspectorSection.js';
import { Jobs } from './Jobs.js';
import { KeyframeNavigationContext, previewFrameFor } from './keyframe-navigation.js';
import { clipStartRestriction } from './layer-actions.js';
import {
  addTrackClips,
  applyClipSelection,
  groupNudge,
  groupWithin,
  selectedClipIds,
  toggleClip,
  useClipGroup,
} from './clip-selection.js';
import { previewCommands, registerLivePreview } from './live-preview.js';
import { MediaLibrary, type MediaReveal, type ReviewTarget } from './MediaLibrary.js';
import { nextLayerName } from './move-to-track.js';
import type { ImageImportResult, ImportActions, ImportKind, ImportResult, RelinkTarget } from './ImportDialog.js';
import { useProjectImages } from './images.js';
import { MusicControls, MusicPlayheadContext, type MusicBoundaryRequest } from './MusicControls.js';
import { addMusicRangeEdit, musicAddTarget, nextMusicSelection } from './music-ui.js';
import { Popover } from './Popover.js';
import { readPreference, writePreference } from './preferences.js';
import { PreviewPanel } from './PreviewPanel.js';
import { ProjectTitle } from './ProjectTitle.js';
import { editorShortcut, typesSpace } from './shortcuts.js';
import type { MusicReviewPlayback } from './MusicReview.js';
import type { SourcePlayback } from './SourceReview.js';
import { planTimelineDrop } from './timeline-placement.js';
import { adjacentBookmark, rangeBookmarkCommands } from './timeline-bookmarks.js';
import { Timeline, type DraftPreview } from './Timeline.js';
import { ToolchainBanner } from './ToolchainBanner.js';
import { useReviewTarget } from './use-review-target.js';
import { useAutoEdit } from './use-auto-edit.js';
import {
  DEFAULT_LAYOUT,
  defaultTimelineHeight,
  useWorkspace,
  workspaceDockStyle,
  WorkspaceResizer,
} from './workspace.js';

interface EditorDebug {
  engine: PreviewEngine;
  project: () => ProjectDocument | null;
  verifyColor: (settings: ColorSettings) => GpuComparison;
  verifyComposition: () => GpuCompositionComparison;
  /** The pixels automatic analyses read from a recording's proxy, keyed by source frame. */
  sampleFrames: (mediaId: string, frames: readonly number[]) => Promise<Map<number, AnalysisFrame>>;
  setDocument: (document: ProjectDocument) => void;
  flush: () => Promise<void>;
}
declare global {
  interface Window {
    pascapLab?: EditorDebug;
  }
}

const IMPORT_OPTIONS: RequestOptions = { timeoutMs: IMPORT_TIMEOUT_MS };

async function loadDocument(projectId: string, options?: RequestOptions): Promise<ProjectDocument> {
  return (await callOperation('load_project', { projectId }, options)).document;
}

async function saveDocument(document: ProjectDocument, expectedRevision: number): Promise<ProjectDocument> {
  return (await callOperation('save_project', { document, expectedRevision })).document;
}

const Projects = lazy(() => import('./Projects.js').then((module) => ({ default: module.Projects })));
const ExportDialog = lazy(() => import('./ExportDialog.js').then((module) => ({ default: module.ExportDialog })));
const SaveRecovery = lazy(() => import('./SaveRecovery.js').then((module) => ({ default: module.SaveRecovery })));
const ShortcutHelp = lazy(() => import('./ShortcutHelp.js').then((module) => ({ default: module.ShortcutHelp })));
const SourceReview = lazy(() => import('./SourceReview.js').then((module) => ({ default: module.SourceReview })));
const MusicReview = lazy(() => import('./MusicReview.js').then((module) => ({ default: module.MusicReview })));
const ImageReview = lazy(() => import('./ImageReview.js').then((module) => ({ default: module.ImageReview })));
const ImportDialog = lazy(() => import('./ImportDialog.js').then((module) => ({ default: module.ImportDialog })));
const HandOffDialog = lazy(() => import('./HandOff.js').then((module) => ({ default: module.HandOffDialog })));
const AutoEditReportDialog = lazy(() =>
  import('./AutoEditReport.js').then((module) => ({ default: module.AutoEditReportDialog })),
);
const CheckpointsDialog = lazy(() =>
  import('./Checkpoints.js').then((module) => ({ default: module.CheckpointsDialog })),
);
/** The Properties tab holding each section a timeline marker or boundary opens. */
const INSPECTOR_TABS: Record<InspectorSectionTarget, InspectorMode> = {
  speed: 'clip',
  color: 'color',
  transform: 'track',
  transition: 'track',
};
const loadInspector = () => import('./Inspector.js').then((module) => ({ default: module.Inspector }));
const loadDiagnostics = () => import('./Diagnostics.js').then((module) => ({ default: module.Diagnostics }));
const EMPTY_PROJECT = createProject('preview-lab', 'Untitled');
/** While scrubbing, Properties shows the playhead once it has rested this long, like the preview's exact frame. */
const INSPECTOR_REST_MS = 100;
const FOLLOWING_MESSAGE = 'An assistant is editing this project: take over to edit it.';
const SAVE_LABEL: Record<SaveState['state'], string> = {
  saved: 'Saved locally',
  saving: 'Saving…',
  error: 'Save error',
  unsaved: 'Unsaved',
};
const NO_PROJECT_LABEL = 'Local workspace';
/** The save status reserves its longest label's width, so the controls before it never move. */
const WIDEST_SAVE_LABEL = Object.values(SAVE_LABEL).reduce(
  (widest, label) => (label.length > widest.length ? label : widest),
  NO_PROJECT_LABEL,
);
function timingKey(project: ProjectDocument): string {
  return JSON.stringify({
    id: project.id,
    frameRate: project.frameRate,
    videoRates: project.videoRates,
    colorProfile: project.colorProfile,
    layers: project.layers
      .filter((layer) => project.clips.some((clip) => clip.layerId === layer.id))
      .map((layer) => ({
        id: layer.id,
        ripple: layer.ripple,
        transitions: layer.transitions,
        openingFade: layer.openingFade,
        closingFade: layer.closingFade,
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    clips: project.clips.map(({ id, mediaId, layerId, start, sourceIn, sourceOut, speed }) => ({
      id,
      mediaId,
      layerId,
      start,
      sourceIn,
      sourceOut,
      speed,
    })),
    music: project.music,
  });
}
/** Transition and fade edits may shift clips, but the ruler range keeps its project frames. */
const RANGE_KEEPING_COMMANDS: ReadonlySet<EditCommand['type']> = new Set(['transition', 'fades']);
const NO_SELECTS: readonly SelectRange[] = [];

function rangeWithin(range: TimelineRange | null, duration: number): TimelineRange | null {
  if (!range || range.inFrame >= duration) return null;
  return range.outFrame <= duration ? range : { ...range, outFrame: duration };
}

const OVERLAYS = '.activity-drawer,.editor-popover,.editor-help,.clip-speed-curve-editor';
const FIELDS = 'input,textarea,select,[role="slider"],[role="separator"],[contenteditable="true"]';

/** Whether a key reaches the editor shortcuts, and whether Space keeps its native activation. */
function shortcutTarget(
  event: KeyboardEvent,
  pointerFocus: PointerFocus | null,
): { blocked: boolean; nativeSpace: boolean } {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (
    event.defaultPrevented ||
    document.querySelector('dialog[open]') ||
    target?.closest(OVERLAYS) ||
    (event.code !== 'Space' && target?.closest('.source-review'))
  )
    return { blocked: true, nativeSpace: true };
  // Space plays after a pointer press on a control; keyboard focus keeps its native activation.
  if (event.code === 'Space' && target && pointerFocus?.byPointer(target) && !typesSpace(target))
    return { blocked: false, nativeSpace: false };
  return {
    blocked: !!target?.closest(FIELDS),
    nativeSpace: !!target?.closest('button,a,summary,[role="tab"]'),
  };
}

function message(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/** A new clip of a recording's applied range, or of an explicit range such as a steady range. */
function clipForSource(
  source: string | MediaSelection,
  assets: readonly MediaAsset[],
  ranges: MediaSelections,
  layerId: string,
) {
  const id = typeof source === 'string' ? source : source.mediaId;
  const asset = assets.find((item) => item.id === id);
  if (!asset || !mediaReady(asset)) throw new Error('Prepare the recording before adding it to the timeline.');
  const range = typeof source === 'string' ? resolveMediaSelection(id, asset.metadata.frameCount, ranges) : source;
  return createClip(crypto.randomUUID(), id, range.sourceIn, range.sourceOut, layerId);
}

function withLayer(project: ProjectDocument, layer: VideoLayer): ProjectDocument {
  if (project.layers.length >= MAX_VIDEO_LAYERS)
    throw new Error(`A project can have at most ${MAX_VIDEO_LAYERS} video tracks.`);
  return applyCommand(project, { type: 'layer-add', layer });
}

/** The drop planner's slot for new clips inserted at a frame, as a native drop would place them. */
function dropSlot(
  project: ProjectDocument,
  clips: ReturnType<typeof clipForSource>[],
  layerId: string,
  frame: number,
  playhead: number,
): { index: number; start: number } {
  const plan = planTimelineDrop(project, { kind: 'media', clips }, layerId, frame, false, 0, playhead);
  if (plan.error) throw new Error(plan.error);
  return { index: plan.index, start: plan.start };
}
type ActionResult<T> = { ok: true; value: T } | { ok: false };
interface ConnectionState {
  state: 'connecting' | 'ready' | 'error';
  message: string;
}

function previewIsLoading(connection: ConnectionState, ready: boolean, error: string): boolean {
  return connection.state === 'connecting' || (!ready && !error);
}

/** Splits an adjustment at the playhead; the second piece becomes the selected one. */
function splitAdjustmentAt(
  document: ProjectDocument,
  adjustmentId: string,
  frame: number,
): { next: ProjectDocument; id: string } | string {
  const item = document.adjustments.find((entry) => entry.id === adjustmentId);
  if (!item) return 'The selected adjustment no longer exists.';
  const reason = splitAdjustmentReason(item, frame);
  if (reason) return reason;
  const id = crypto.randomUUID();
  try {
    return { next: applyCommand(document, { type: 'adjustment-split', adjustmentId, frame, newAdjustmentId: id }), id };
  } catch (cause) {
    return message(cause, 'Cannot split this adjustment.');
  }
}

const FAILED_IMAGE_IMPORT: ImageImportResult = { ok: false, added: 0, rejected: [], rejectedPaths: [] };

function imageImportResult({ images, errors }: ImageRegistration): ImageImportResult {
  return {
    ok: true,
    added: images.length,
    rejected: errors.map((issue) => `${issue.path.split('/').at(-1)}: ${issue.message}`),
    rejectedPaths: errors.map((issue) => issue.path),
  };
}

/** The project with these registered images in its library. */
function withImages(project: ProjectDocument, images: readonly ImageAsset[]): ProjectDocument {
  const imageIds = [...new Set([...project.media.imageIds, ...images.map((image) => image.id)])];
  return { ...project, media: { ...project.media, imageIds } };
}

function handOffBlocked(save: SaveState, drafting: boolean): string | null {
  if (save.state === 'error') return 'Resolve the save error first: the assistant edits the saved project.';
  return drafting ? 'Finish the current gesture first.' : null;
}

export function App() {
  const workspace = useWorkspace();
  const latestWorkspace = useRef(workspace);
  latestWorkspace.current = workspace;
  const [project, setProject] = useState<ProjectDocument | null>(null);
  const [draft, setDraft] = useState<DraftPreview | null>(null);
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [audioAssets, setAudioAssets] = useState<AudioAsset[]>([]);
  const projectImages = useProjectImages(project?.media.imageIds);
  const [missingOriginals, setMissingOriginals] = useState<ReadonlySet<string>>(new Set());
  const [relinking, setRelinking] = useState<{ target: RelinkTarget | null } | null>(null);
  const [projectList, setProjectList] = useState<ProjectSummary[]>([]);
  const [showProjects, setShowProjects] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showHandOff, setShowHandOff] = useState(false);
  const [showCheckpoints, setShowCheckpoints] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>({
    state: 'connecting',
    message: 'Connecting to the local service…',
  });
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [toolchain, setToolchain] = useState<Toolchain | null>(null);
  const [actionError, setActionError] = useState('');
  const [activityError, setActivityError] = useState('');
  const [importKind, setImportKind] = useState<ImportKind | null>(null);
  const [importRevision, setImportRevision] = useState(0);
  const [fitRequest, setFitRequest] = useState(0);
  const [revealRequest, setRevealRequest] = useState(0);
  const [timeRange, setTimeRange] = useState<TimelineRange | null>(null);
  const playRange = useRef(timeRange);
  playRange.current = timeRange;
  const playAfterSeek = useRef(false);
  const [inspectorMode, setInspectorMode] = useState<InspectorMode>(() => {
    const saved = readPreference('pascap-inspector-tab');
    return saved === 'color' || saved === 'track' || saved === 'audio' ? saved : 'clip';
  });
  useEffect(() => {
    writePreference('pascap-inspector-tab', inspectorMode);
  }, [inspectorMode]);
  const [sectionRequest, setSectionRequest] = useState<InspectorSectionRequest | null>(null);
  const [draggedMediaIds, setDraggedMediaIds] = useState<string[] | null>(null);
  const [viewerMode, setViewerMode] = useState<'timeline' | 'source'>('timeline');
  const viewer = useRef(viewerMode);
  viewer.current = viewerMode;
  // The viewer shown before a Media hover preview, restored when the hover ends without a click.
  const hoverViewer = useRef<'timeline' | 'source' | null>(null);
  const [mediaReveal, setMediaReveal] = useState<MediaReveal | null>(null);
  const sourcePlayback = useRef<SourcePlayback | null>(null);
  const [review, reviews, chosenReview] = useReviewTarget(sourcePlayback);
  // A music recording shown in Source preview instead of a video one, and its session-only ranges.
  const [musicReview, setMusicReview] = useState<string | null>(null);
  // An image shown in Source preview instead of a recording.
  const [imageReview, setImageReview] = useState<string | null>(null);
  const stillReviewOpen = useRef(false);
  stillReviewOpen.current = musicReview !== null || imageReview !== null;
  const musicPlayback = useRef<MusicReviewPlayback | null>(null);
  const [musicRanges, setMusicRanges] = useState<MediaSelections>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const clipGroup = useClipGroup();
  const [selectedMusicId, setSelectedMusicId] = useState<string | null>(null);
  /** An adjustment selected on the timeline; selecting a clip or track clears it. */
  /** Adjustments selected on the timeline; Ctrl/Cmd-click selects them together with clips. */
  const adjustmentGroup = useClipGroup();
  const [musicBoundary, setMusicBoundary] = useState<MusicBoundaryRequest | null>(null);
  const [selectedLayerId, setSelectedLayerId] = useState(EMPTY_PROJECT.layers[0]!.id);
  const [sourceInspectionEpoch, setSourceInspectionEpoch] = useState(0);
  /** A source navigation set a stored cursor since the last epoch: only then does a seek need a new one. */
  const sourceInspected = useRef(false);
  const seekLayout = useRef<{ document: ProjectDocument; duration: number } | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [activeSelects, setActiveSelects] = useState<Readonly<Record<string, number>>>({});
  const ranges = useMemo(
    () => appliedSelections(project?.selects ?? {}, activeSelects),
    [project?.selects, activeSelects],
  );
  const [boundaryIds, setBoundaryIds] = useState<readonly string[]>([]);
  const pointerFocus = useRef<PointerFocus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [diagnostics, setDiagnostics] = useState<PreviewDiagnostics | null>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [previewStartupError, setPreviewStartupError] = useState('');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>({
    state: 'saved',
    message: 'Local project',
    revision: 0,
    recovery: null,
  });
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<PreviewEngine | null>(null);
  const autosave = useRef<Autosave | null>(null);
  const history = useRef<EditHistory | null>(null);
  const current = useRef<ProjectDocument | null>(null);
  const latestAssets = useRef<MediaAsset[]>([]);
  const latestAudio = useRef<AudioAsset[]>([]);
  const selection = useRef<string | null>(null);
  /** Where a Shift-click range starts: the last clip or transition clicked without Shift. */
  const anchor = useRef<SelectionItem | null>(null);
  const musicSelection = useRef<string | null>(null);
  const selectedLayer = useRef(EMPTY_PROJECT.layers[0]!.id);
  const sourceRanges = useRef<MediaSelections>(ranges);
  sourceRanges.current = ranges;
  const drafting = useRef(false);
  /** True while an assistant session holds the project: the editor follows it read-only. */
  const following = useRef(false);
  const requestedFrame = useRef<number | null>(null);
  const restoreFrame = useRef(0);
  const lastPreview = useRef('');
  const mounted = useRef(false);
  const actionPending = useRef(false);
  const refreshSequence = useRef(0);
  const jobGeneration = useRef(0);
  const exportAccepted = useRef(false);
  const timelineTab = useRef<HTMLButtonElement>(null);
  const projectsTrigger = useRef<HTMLButtonElement>(null);
  const exportTrigger = useRef<HTMLButtonElement>(null);
  const handOffTrigger = useRef<HTMLButtonElement>(null);
  const autoEditTrigger = useRef<HTMLButtonElement>(null);
  const checkpointsTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      autosave.current?.dispose();
    };
  }, []);

  const togglePanel = useCallback((panel: SidePanel) => toggleSidePanel(latestWorkspace.current, panel), []);

  const select = useCallback(
    (id: string, extend = false) => {
      selection.current = id;
      anchor.current = { kind: 'clip', id };
      setSelectedId(id);
      clipGroup.set([]);
      // Ctrl/Cmd-click keeps the selected adjustments and transitions.
      if (!extend) {
        adjustmentGroup.set([]);
        setBoundaryIds([]);
      }
      setViewerMode('timeline');
      const layerId = current.current?.clips.find((clip) => clip.id === id)?.layerId;
      if (layerId) {
        selectedLayer.current = layerId;
        setSelectedLayerId(layerId);
      }
    },
    [clipGroup.set, adjustmentGroup.set],
  );
  /** Selects transitions (by left clip, the last primary) on their track; `extend` keeps the selected clips. */
  const selectBoundaries = useCallback(
    (ids: readonly string[], extend: boolean): void => {
      const primary = ids.at(-1);
      const layerId = current.current?.clips.find((clip) => clip.id === primary)?.layerId;
      if (drafting.current || primary === undefined || !layerId) return;
      if (!extend) {
        selection.current = null;
        setSelectedId(null);
        clipGroup.set([]);
        adjustmentGroup.set([]);
      }
      selectedLayer.current = layerId;
      setSelectedLayerId(layerId);
      anchor.current = { kind: 'transition', id: primary };
      setBoundaryIds(ids);
      setViewerMode('timeline');
    },
    [clipGroup.set, adjustmentGroup.set],
  );
  /** Shift-click: the clips and transitions between the anchor and the target on one track, else a plain click. */
  const selectRange = useCallback(
    (target: SelectionItem): void => {
      const document = current.current;
      if (drafting.current || !document) return;
      const from = anchor.current ?? (selection.current === null ? null : { kind: 'clip', id: selection.current });
      const range = trackRange(document, from, target);
      if (!range) {
        if (target.kind === 'clip') select(target.id);
        else selectBoundaries([target.id], false);
        return;
      }
      const primary = range.clipIds.at(-1);
      if (primary === undefined) selectBoundaries(range.boundaryIds, false);
      else select(primary);
      anchor.current = from;
      clipGroup.set(range.clipIds.length > 1 ? range.clipIds : []);
      setBoundaryIds(range.boundaryIds);
    },
    [select, selectBoundaries, clipGroup.set],
  );
  const clickBoundary = useCallback(
    (leftId: string, click: SelectionClick, selected: readonly string[]): void => {
      if (click === 'range') selectRange({ kind: 'transition', id: leftId });
      else if (click === 'toggle' && current.current)
        selectBoundaries(toggleBoundary(current.current, selected, leftId), true);
      else selectBoundaries([leftId], false);
    },
    [selectRange, selectBoundaries],
  );
  const selectClipRange = useCallback((id: string) => selectRange({ kind: 'clip', id }), [selectRange]);
  const toggleClipSelection = useCallback(
    (id: string): void => {
      if (drafting.current) return;
      // With adjustments selected too, the only selected clip can leave the selection.
      if (adjustmentGroup.latest.current.length && selection.current === id && !clipGroup.latest.current.length) {
        selection.current = null;
        setSelectedId(null);
        return;
      }
      const next = toggleClip({ primary: selection.current, group: clipGroup.latest.current }, id);
      applyClipSelection(next, selection.current, (clipId) => select(clipId, true), clipGroup.set);
      anchor.current = { kind: 'clip', id };
    },
    [select, clipGroup.set, clipGroup.latest, adjustmentGroup.latest],
  );
  const selectTrackClips = useCallback(
    (layerId: string): void => {
      if (drafting.current || !current.current) return;
      const selected = { primary: selection.current, group: clipGroup.latest.current };
      applyClipSelection(addTrackClips(selected, current.current, layerId), selection.current, select, clipGroup.set);
    },
    [select, clipGroup.set, clipGroup.latest],
  );
  const selectMusic = useCallback((id: string): void => {
    if (drafting.current || !current.current || !musicClips(current.current.music).some((clip) => clip.id === id))
      return;
    musicSelection.current = id;
    setSelectedMusicId(id);
    setInspectorMode('audio');
    setViewerMode('timeline');
    const workspace = latestWorkspace.current;
    if (!workspace.layout.inspectorOpen)
      workspace.update({ inspectorOpen: true, ...(workspace.viewport.width < 980 ? { mediaOpen: false } : {}) }, false);
  }, []);
  const refresh = useCallback(async (options?: RequestOptions) => {
    const sequence = ++refreshSequence.current;
    const generation = jobGeneration.current;
    const [library, queue, audio] = await Promise.all([
      callOperation('list_recordings', {}, options),
      callOperation('list_jobs', {}, options),
      callOperation('list_music', {}, options),
    ]);
    if (!mounted.current || options?.signal?.aborted || sequence !== refreshSequence.current) return;
    latestAssets.current = library.assets;
    setAssets(library.assets);
    latestAudio.current = audio.assets;
    setAudioAssets(audio.assets);
    setMissingOriginals((previous) => {
      const next = [...library.missing, ...audio.missing];
      return next.length === previous.size && next.every((id) => previous.has(id)) ? previous : new Set(next);
    });
    // A GET begun before a newly accepted job must not erase that job's feedback.
    if (generation === jobGeneration.current) setJobs(queue.jobs);
  }, []);
  const receiveJob = useCallback((job: MediaJob): void => {
    jobGeneration.current++;
    setJobs((previous) => [...previous.filter((item) => item.id !== job.id), job]);
  }, []);
  const validate = useCallback((document: ProjectDocument): void => {
    projectSchema.parse(document);
    validateSourceRanges(document, new Map(latestAssets.current.map((asset) => [asset.id, asset.metadata.frameCount])));
    for (const music of musicClips(document.music)) {
      const asset = latestAudio.current.find((item) => item.id === music.mediaId);
      if (!asset || music.sourceOut > asset.metadata.frameCount)
        throw new Error('Music range exceeds the registered original.');
    }
  }, []);
  const publish = useCallback(
    (next: ProjectDocument, keepRange = false) => {
      const previous = current.current;
      if (!previous || timingKey(previous) !== timingKey(next)) {
        engine.current?.pause();
        if (keepRange) setTimeRange((range) => rangeWithin(range, calculateLayout(next).duration));
        else setTimeRange(null);
      }
      current.current = next;
      setProject(next);
      const nextMusicId = nextMusicSelection(previous, next, musicSelection.current);
      if (musicSelection.current !== nextMusicId) {
        musicSelection.current = nextMusicId;
        setSelectedMusicId(nextMusicId);
      }
      autosave.current?.update(next);
      const keptAdjustments = adjustmentGroup.latest.current.filter((id) =>
        next.adjustments.some((item) => item.id === id),
      );
      if (keptAdjustments.length !== adjustmentGroup.latest.current.length) adjustmentGroup.set(keptAdjustments);
      setHistoryState({ canUndo: history.current?.canUndo ?? false, canRedo: history.current?.canRedo ?? false });
      if (!next.layers.some((layer) => layer.id === selectedLayer.current)) {
        selectedLayer.current = next.layers[0]!.id;
        setSelectedLayerId(selectedLayer.current);
        setBoundaryIds([]);
      }
      const selectedClip = next.clips.find((clip) => clip.id === selection.current);
      clipGroup.set(groupWithin(clipGroup.latest.current, next));
      if (!selectedClip && selection.current !== null) {
        const first = calculateLayout(next).clips.find((item) => item.clip.layerId === selectedLayer.current);
        if (first) select(first.clip.id);
        else {
          selection.current = null;
          setSelectedId(null);
          setBoundaryIds([]);
        }
      } else if (
        selectedClip &&
        previous?.clips.find((clip) => clip.id === selection.current)?.layerId !== selectedClip.layerId
      ) {
        selectedLayer.current = selectedClip.layerId;
        setSelectedLayerId(selectedClip.layerId);
      }
    },
    [select, clipGroup.set, clipGroup.latest, adjustmentGroup.set, adjustmentGroup.latest],
  );
  const commit = useCallback(
    (next: ProjectDocument, removed?: MediaRemoval, keepRange = false): boolean => {
      const previous = current.current;
      // Keep imported and previously used sources in the bin even after removing their last excerpt,
      // unless the user explicitly removed them from the project.
      const bin = (ids: Iterable<string>, gone: readonly string[] = []) =>
        [...new Set(ids)].filter((id) => !gone.includes(id));
      const document = withVideoRates(
        {
          ...next,
          media: {
            videoIds: bin(
              [...projectVideoIds(next), ...(previous ? projectVideoIds(previous) : [])],
              removed?.videoIds,
            ),
            audioIds: bin(
              [...projectAudioIds(next), ...(previous ? projectAudioIds(previous) : [])],
              removed?.audioIds,
            ),
            imageIds: bin([...next.media.imageIds, ...(previous?.media.imageIds ?? [])], removed?.imageIds),
          },
        },
        (id) => latestAssets.current.find((asset) => asset.id === id)?.metadata.frameRate,
      );
      validate(document);
      if (!history.current) throw new Error('Project has not loaded yet.');
      if (following.current) {
        setError(FOLLOWING_MESSAGE);
        return false;
      }
      publish(history.current.replace(document), keepRange);
      return true;
    },
    [publish, validate],
  );
  const edit = useCallback(
    (input: EditCommand | readonly EditCommand[], keepViewer = false): void => {
      if (!current.current) return;
      try {
        const commands = 'type' in input ? [input] : input;
        if (!commands.length) return;
        // Validate the whole transaction before one history/autosave publication.
        let next = current.current;
        for (const command of commands) next = applyCommand(next, command);
        validate(next);
        const command = commands.length === 1 ? commands[0] : undefined;
        if (command && (command.type === 'trim' || command.type === 'trim-place')) {
          const placed = calculateLayout(next).clips.find((item) => item.clip.id === command.clipId)!;
          const previous = current.current.clips.find((item) => item.id === command.clipId)!;
          requestedFrame.current = previous.sourceIn !== command.sourceIn ? placed.start : placed.end - 1;
        }
        if (
          !commit(
            next,
            undefined,
            commands.every((item) => RANGE_KEEPING_COMMANDS.has(item.type)),
          )
        )
          return;
        setError('');
        if (!keepViewer) setViewerMode('timeline');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Invalid edit');
      }
    },
    [commit, validate],
  );
  const undoRedo = useCallback(
    (direction: 'undo' | 'redo') => {
      if (!history.current || drafting.current) return;
      if (following.current) {
        setError(FOLLOWING_MESSAGE);
        return;
      }
      try {
        publish(history.current[direction]());
        setTimeRange(null);
        setError('');
        setViewerMode('timeline');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Cannot restore edit');
      }
    },
    [publish],
  );
  const insert = useCallback(
    (
      /** Recordings with their applied range, or explicit ranges such as the steady ranges. */
      sources: readonly (string | MediaSelection)[],
      index?: number,
      layerId?: string,
      start?: number,
      keepReview = false,
      newLayer?: VideoLayer,
    ): string | null => {
      if (!current.current || drafting.current || !sources.length) return null;
      try {
        let next = newLayer ? withLayer(current.current, newLayer) : current.current;
        const targetLayer = newLayer?.id ?? layerId ?? selectedLayer.current;
        const layer = next.layers.find((layer) => layer.id === targetLayer);
        if (!layer) throw new Error('Choose a video track before inserting.');
        const instances = sources.map((source) =>
          clipForSource(source, latestAssets.current, sourceRanges.current, targetLayer),
        );
        const lastClip = layerClips(next, targetLayer).at(-1);
        const last = calculateLayout(next).clips.find((item) => item.clip.id === lastClip?.id);
        let cursor = start ?? (layer.ripple && last ? last.end : (engine.current?.diagnostics().frame ?? 0));
        let position = index;
        // Normal Add appends on Ripple tracks and uses the playhead on positioned
        // tracks. Native drops already supply this same core planner's exact slot.
        // Full-overlap dissolves can have tied slot starts: keep explicit append
        // intent rather than letting nearest-slot tie-breaking reorder an Add.
        if (layer.ripple && last && start === undefined) position ??= next.clips.length;
        if (position === undefined) {
          ({ index: position, start: cursor } = dropSlot(
            next,
            instances,
            targetLayer,
            cursor,
            engine.current?.diagnostics().frame ?? 0,
          ));
        }
        for (const [offset, clip] of instances.entries()) {
          next = applyCommand(next, { type: 'insert', clip: { ...clip, start: cursor }, index: position + offset });
          cursor = calculateLayout(next).clips.find((item) => item.clip.id === clip.id)!.end;
        }
        validate(next);
        const first = instances[0]!; // The nonempty sources guard also guarantees a nonempty batch.
        requestedFrame.current = calculateLayout(next).clips.find((item) => item.clip.id === first.id)!.start;
        if (!commit(next)) return null;
        select(first.id);
        if (keepReview) setViewerMode('source');
        setError('');
        return first.id;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Cannot insert recording');
        return null;
      }
    },
    [commit, select, validate],
  );
  const insertOnNewTrack = useCallback(
    (mediaIds: string[]): void => {
      if (!current.current) return;
      const layer = createLayer(crypto.randomUUID(), nextLayerName(current.current));
      insert(mediaIds, undefined, undefined, undefined, false, layer);
    },
    [insert],
  );
  const boundarySelection = useRef(boundaryIds);
  boundarySelection.current = boundaryIds;
  /** The item a gap cleared, with the track selected then: the next settled playhead may select again. */
  const clearedFollow = useRef<{ item: FollowedItem; layerId: string } | null>(null);
  /** #349: once the playhead settles, one selected clip or adjustment becomes the one at that frame on its track. */
  const followSelection = useCallback(
    (frame: number): void => {
      const document = current.current;
      if (!document || drafting.current) return;
      const cleared = clearedFollow.current?.layerId === selectedLayer.current ? clearedFollow.current.item : null;
      const selected = {
        clip: selection.current,
        clipGroup: clipGroup.latest.current,
        adjustments: adjustmentGroup.latest.current,
        transitions: boundarySelection.current,
      };
      const item = followedItem(document, selected, cleared);
      if (!item) return;
      const id = followedItemAt(document, item, frame);
      if (id === item.id) return;
      clearedFollow.current = id === null ? { item: { ...item, id: null }, layerId: selectedLayer.current } : null;
      if (item.kind === 'adjustment') adjustmentGroup.set(id === null ? [] : [id]);
      else if (id !== null) select(id);
      else {
        selection.current = null;
        setSelectedId(null);
      }
    },
    [select, clipGroup.latest, adjustmentGroup.set, adjustmentGroup.latest],
  );
  const scrubbingNow = useRef(false);
  const lastSeek = useRef(0);
  const settled = useRef(followSelection);
  settled.current = followSelection;
  const scrub = useCallback(
    (active: boolean): void => {
      scrubbingNow.current = active;
      setScrubbing(active);
      // Deferred, so a seek ending the same gesture (a canceled ruler range) settles instead.
      if (!active)
        queueMicrotask(() => {
          if (!scrubbingNow.current) followSelection(lastSeek.current);
        });
    },
    [followSelection],
  );
  const seek = useCallback(
    (frame: number, preserveSourceInspection = false): void => {
      if (preserveSourceInspection) sourceInspected.current = true;
      const document = current.current;
      if (!document || drafting.current) return;
      playAfterSeek.current = false;
      if (!preserveSourceInspection && sourceInspected.current) {
        sourceInspected.current = false;
        setSourceInspectionEpoch((epoch) => epoch + 1);
      }
      // Scrubbing seeks on every pointer move: committed documents are immutable, so reuse their duration.
      if (seekLayout.current?.document !== document)
        seekLayout.current = { document, duration: calculateLayout(document).duration };
      const { duration } = seekLayout.current;
      if (duration) {
        setViewerMode('timeline');
        lastSeek.current = Math.max(0, Math.min(duration - 1, frame));
        engine.current?.scrub(lastSeek.current);
        if (!scrubbingNow.current) followSelection(lastSeek.current);
      }
    },
    [followSelection],
  );
  const seekBoundary = useCallback(
    (edge: 'start' | 'end'): void => {
      const range = playRange.current;
      if (range) seek(edge === 'start' ? range.inFrame : range.outFrame - 1);
      else if (edge === 'start') seek(0);
      else if (current.current) seek(calculateLayout(current.current).duration - 1);
    },
    [seek],
  );
  const togglePlayback = useCallback(() => {
    if (drafting.current) return;
    musicPlayback.current?.pause();
    sourceInspected.current = false;
    setSourceInspectionEpoch((epoch) => epoch + 1);
    setViewerMode('timeline');
    const preview = engine.current;
    if (!preview) return;
    const state = preview.diagnostics();
    if (state.playing) {
      preview.pause();
      followSelection(preview.diagnostics().frame);
    }
    // The engine ignores play() while seeking, e.g. while a finished playback settles on its last frame.
    else if (state.status === 'seeking') playAfterSeek.current = !playAfterSeek.current;
    else void preview.play(playRange.current ?? undefined);
  }, [followSelection]);
  const holdOriginal = useCallback((mode: OriginalMode | false) => {
    if (mode && drafting.current) return;
    engine.current?.setUngraded(mode);
  }, []);
  const revealClip = (id: string): void => {
    if (drafting.current || !current.current) return;
    const placed = calculateLayout(current.current).clips.find((item) => item.clip.id === id);
    if (!placed) return;
    select(id);
    setRevealRequest((value) => value + 1);
    seek(placed.start);
  };
  const split = useCallback(() => {
    if (!current.current || drafting.current) return;
    if (!selection.current && adjustmentGroup.latest.current.length === 1) {
      const result = splitAdjustmentAt(
        current.current,
        adjustmentGroup.latest.current[0]!,
        engine.current?.diagnostics().frame ?? 0,
      );
      if (typeof result === 'string') setError(result);
      else if (commit(result.next)) {
        adjustmentGroup.set([result.id]);
        setError('');
      }
      return;
    }
    if (!selection.current) return;
    const placed = calculateLayout(current.current).clips.find((item) => item.clip.id === selection.current);
    if (!placed) return;
    const frame = engine.current?.diagnostics().frame ?? 0;
    if (frame <= placed.start || frame >= placed.end) {
      setError('Place the playhead inside the selected clip to split it.');
      return;
    }
    const newClipId = crypto.randomUUID();
    try {
      const next = applyCommand(current.current, {
        type: 'split',
        clipId: placed.clip.id,
        sourceFrame: splitSourceFrame(placed, frame),
        newClipId,
      });
      requestedFrame.current = calculateLayout(next).clips.find((item) => item.clip.id === newClipId)!.start;
      if (!commit(next)) return;
      select(newClipId);
      setError('');
    } catch (cause) {
      setError(message(cause, 'Cannot split this clip.'));
    }
  }, [commit, select]);
  const quickTrim = useCallback(
    (edge: 'in' | 'out'): void => {
      if (!current.current || !selection.current || drafting.current) return;
      try {
        edit(trimAtPlayhead(current.current, selection.current, engine.current?.diagnostics().frame ?? 0, edge));
      } catch (cause) {
        setError(message(cause, 'Place the playhead inside the selected clip to trim it.'));
      }
    },
    [edit],
  );
  const cutRange = useCallback((): void => {
    const before = current.current;
    const clipId = selection.current;
    if (!before || !clipId || !timeRange || drafting.current) return;
    const newClipId = crypto.randomUUID();
    try {
      const next = applyCommand(before, removeSelectedRange(before, clipId, timeRange, newClipId));
      const start = calculateLayout(before).clips.find((item) => item.clip.id === clipId)?.start ?? 0;
      const previousIndex = before.clips.findIndex((clip) => clip.id === clipId);
      const retained =
        next.clips.find((clip) => clip.id === newClipId) ??
        next.clips.find((clip) => clip.id === clipId) ??
        next.clips[previousIndex] ??
        next.clips.at(-1);
      requestedFrame.current = Math.min(
        Math.max(timeRange.inFrame, start),
        Math.max(0, calculateLayout(next).duration - 1),
      );
      if (!commit(next)) return;
      if (retained) select(retained.id);
      setTimeRange(null);
      setError('');
      setViewerMode('timeline');
    } catch (cause) {
      setError(message(cause, 'Select a time range that overlaps the selected clip.'));
    }
  }, [commit, timeRange, select]);
  const remove = useCallback(() => {
    if (timeRange) cutRange();
    else if (!drafting.current) {
      // Selected clips and adjustments go together, in one Undo step.
      const clips = selection.current ? selectedClipIds(clipGroup.latest.current, selection.current) : [];
      const commands: EditCommand[] = [
        ...clips.map((clipId): EditCommand => ({ type: 'delete', clipId })),
        ...adjustmentGroup.latest.current.map((adjustmentId): EditCommand => ({
          type: 'adjustment-remove',
          adjustmentId,
        })),
      ];
      if (commands.length) edit(commands);
    }
  }, [edit, cutRange, timeRange, clipGroup.latest, adjustmentGroup.latest]);
  const addBookmark = useCallback(() => {
    if (!current.current || drafting.current) return;
    if (!calculateLayout(current.current).duration) {
      setError('Add footage or music before adding a bookmark.');
      return;
    }
    if (timeRange) {
      const commands = rangeBookmarkCommands(current.current.bookmarks, timeRange);
      if (commands.length) edit(commands);
      else setError('The selected range already has bookmarks at both ends.');
      return;
    }
    edit({ type: 'bookmark-add', frame: engine.current?.diagnostics().frame ?? 0 });
  }, [edit, timeRange]);
  const goToBookmark = useCallback(
    (direction: -1 | 1) => {
      if (!current.current || drafting.current) return;
      const document = current.current;
      const target = adjacentBookmark(
        document.bookmarks,
        engine.current?.diagnostics().frame ?? 0,
        calculateLayout(document).duration,
        direction,
      );
      if (target !== null) seek(target);
    },
    [seek],
  );
  const duplicate = useCallback(() => {
    if (!selection.current || !current.current || drafting.current) return;
    const newClipId = crypto.randomUUID();
    try {
      const next = applyCommand(current.current, { type: 'duplicate', clipId: selection.current, newClipId });
      requestedFrame.current = calculateLayout(next).clips.find((clip) => clip.clip.id === newClipId)!.start;
      if (!commit(next)) return;
      select(newClipId);
      setError('');
    } catch (cause) {
      setError(message(cause, 'The duplicate cannot fit here. Make room or use another track.'));
    }
  }, [commit, select]);
  const nudge = useCallback(
    (delta: number) => {
      if (!current.current || !selection.current || drafting.current) return;
      if (clipGroup.latest.current.length) {
        const command = groupNudge(current.current, clipGroup.latest.current, delta);
        if (typeof command === 'string') setError(command);
        else edit(command);
        return;
      }
      const index = current.current.clips.findIndex((clip) => clip.id === selection.current);
      const clip = current.current.clips[index];
      if (!clip) return;
      const restriction = clipStartRestriction(current.current, clip);
      if (restriction) {
        setError(restriction);
        return;
      }
      const placed = calculateLayout(current.current).clips.find((item) => item.clip.id === clip.id)!;
      edit({ type: 'place', clipId: clip.id, layerId: clip.layerId, start: placed.start + delta, index });
    },
    [edit, clipGroup.latest],
  );
  // Slider drags show their value in the preview only: no document, history, autosave or Inspector change.
  const livePending = useRef<{ commands: EditCommand | readonly EditCommand[] | null } | null>(null);
  const liveFrame = useRef<number | null>(null);
  const previewLive = useCallback((commands: EditCommand | readonly EditCommand[] | null): void => {
    livePending.current = { commands };
    if (liveFrame.current !== null) return;
    liveFrame.current = requestAnimationFrame(() => {
      liveFrame.current = null;
      const request = livePending.current;
      livePending.current = null;
      const document = current.current;
      const preview = engine.current;
      if (!request || !document || !preview || drafting.current) return;
      try {
        let next = document;
        for (const command of previewCommands(request.commands)) next = applyCommand(next, command);
        preview.updateProjectAppearance(next);
      } catch {
        // An invalid or timing-changing value is not previewed; the committed project stays shown.
        preview.updateProjectAppearance(document);
      }
    });
  }, []);
  useEffect(() => registerLivePreview(previewLive), [previewLive]);
  const previewDraft = useCallback((next: DraftPreview | null, frame?: number): void => {
    if (next && !drafting.current) restoreFrame.current = engine.current?.diagnostics().frame ?? 0;
    if (!next) requestedFrame.current = frame ?? restoreFrame.current;
    drafting.current = next !== null;
    setDraft(next);
  }, []);

  const installProject = useCallback(
    (loaded: ProjectDocument) => {
      engine.current?.pause();
      autosave.current?.dispose();
      history.current = new EditHistory(loaded);
      autosave.current = new Autosave(loaded, saveDocument, setSaveState);
      current.current = loaded;
      lastPreview.current = '';
      requestedFrame.current = 0;
      setProject(loaded);
      setDraft(null);
      drafting.current = false;
      setImportKind(null);
      setDraggedMediaIds(null);
      setTimeRange(null);
      setRevealRequest(0);
      setHistoryState({ canUndo: false, canRedo: false });
      setBoundaryIds([]);
      selection.current = null;
      setSelectedId(null);
      clipGroup.set([]);
      adjustmentGroup.set([]);
      musicSelection.current = loaded.music[0]?.clips[0]?.id ?? null;
      setSelectedMusicId(musicSelection.current);
      setMusicBoundary(null);
      selectedLayer.current = loaded.layers[0]!.id;
      setSelectedLayerId(selectedLayer.current);
      setActiveSelects({});
      reviews.close();
      setMusicReview(null);
      setImageReview(null);
      setMusicRanges({});
      setViewerMode('timeline');
      const first = calculateLayout(loaded).clips[0];
      if (first) select(first.clip.id);
      setSaveState({ state: 'saved', message: 'Saved on this device', revision: loaded.revision, recovery: null });
      try {
        localStorage.setItem('pascap-project', loaded.id);
      } catch {
        setError('The project is open; this browser cannot remember the last project. Its URL remains available.');
      }
      const url = new URL(location.href);
      url.searchParams.set('project', loaded.id);
      window.history.replaceState(null, '', url);
    },
    [select],
  );
  /** A newer saved revision replaces the editor's document without becoming an Undo step or a save. */
  const adoptSaved = useCallback(
    (loaded: ProjectDocument, editedAt: number | null = null) => {
      autosave.current?.dispose();
      autosave.current = null;
      history.current = new EditHistory(loaded);
      const duration = calculateLayout(loaded).duration;
      // The preview follows the assistant's latest edit, unless the user is playing.
      if (editedAt !== null && duration > 0 && !engine.current?.diagnostics().playing)
        requestedFrame.current = Math.min(editedAt, duration - 1);
      publish(loaded, true);
      autosave.current = new Autosave(loaded, saveDocument, setSaveState);
      setSaveState({ state: 'saved', message: 'Saved on this device', revision: loaded.revision, recovery: null });
    },
    [publish],
  );
  const savedRevision = useCallback(() => autosave.current?.revision ?? null, []);
  const editorIdle = useCallback(() => !autosave.current?.dirty && !drafting.current, []);
  const loadSaved = useCallback((id: string) => loadDocument(id), []);
  const assistant = useFollowAssistant({
    projectId: project?.id ?? null,
    revision: savedRevision,
    idle: editorIdle,
    load: loadSaved,
    adopt: adoptSaved,
  });
  following.current = assistant.following;
  const clearProject = (): void => {
    engine.current?.pause();
    autosave.current?.dispose();
    autosave.current = null;
    history.current = null;
    current.current = null;
    lastPreview.current = '';
    requestedFrame.current = 0;
    setProject(null);
    setDraft(null);
    drafting.current = false;
    setImportKind(null);
    setTimeRange(null);
    setRevealRequest(0);
    setHistoryState({ canUndo: false, canRedo: false });
    setBoundaryIds([]);
    selection.current = null;
    setSelectedId(null);
    clipGroup.set([]);
    adjustmentGroup.set([]);
    musicSelection.current = null;
    setSelectedMusicId(null);
    selectedLayer.current = EMPTY_PROJECT.layers[0]!.id;
    setSelectedLayerId(selectedLayer.current);
    setActiveSelects({});
    setDraggedMediaIds(null);
    reviews.close();
    setMusicReview(null);
    setImageReview(null);
    setMusicRanges({});
    setViewerMode('timeline');
    setSaveState({ state: 'saved', message: NO_PROJECT_LABEL, revision: 0, recovery: null });
    const url = new URL(location.href);
    url.searchParams.delete('project');
    window.history.replaceState(null, '', url);
  };
  const flushBeforeSwitch = async (): Promise<void> => {
    if (drafting.current) throw new Error('Finish or cancel the current drag before changing projects.');
    await autosave.current?.flush();
    if (autosave.current?.dirty)
      throw new Error('Current changes could not be saved. Resolve the save error before switching projects.');
  };

  useEffect(() => {
    if (!canvas.current) return;
    let disposed = false;
    let preview: PreviewEngine | null = null;
    let unsubscribe: (() => void) | null = null;
    let wasPlaying = false;
    setPreviewReady(false);
    setPreviewStartupError('');
    setDiagnostics(null);
    void import('../preview/bootstrap.js')
      .then((module) => {
        if (disposed || !canvas.current) return;
        preview = new module.PreviewEngine(canvas.current);
        engine.current = preview;
        lastPreview.current = '';
        unsubscribe = preview.subscribe((state) => {
          setDiagnostics(state);
          // Playback past its end stops by itself, before settling on the last frame.
          const end = Math.min(playRange.current?.outFrame ?? state.duration, state.duration);
          if (wasPlaying && !state.playing && state.requestedFrame >= end) settled.current(end - 1);
          wasPlaying = state.playing;
          if (!playAfterSeek.current || state.status === 'seeking') return;
          playAfterSeek.current = false;
          if (state.status === 'paused')
            queueMicrotask(() => {
              void engine.current?.play(playRange.current ?? undefined);
            });
        });
        window.pascapLab = {
          engine: preview,
          project: () => current.current,
          verifyColor: module.verifyGpuColor,
          verifyComposition: module.verifyLayerComposition,
          sampleFrames: (mediaId, frames) =>
            module.sampleProxyFrames(proxyUrl(mediaId), frames, new AbortController().signal),
          setDocument: commit,
          flush: async () => {
            await autosave.current?.flush();
          },
        };
        setPreviewReady(true);
      })
      .catch((cause: unknown) => {
        if (!disposed)
          setPreviewStartupError(message(cause, 'Preview could not be opened. Check the local service, then retry.'));
      });
    return () => {
      disposed = true;
      unsubscribe?.();
      preview?.dispose();
      if (engine.current === preview) {
        engine.current = null;
        delete window.pascapLab;
      }
    };
  }, [commit, previewAttempt]);
  useEffect(() => {
    const controller = new AbortController();
    setConnection({ state: 'connecting', message: 'Connecting to the local service…' });
    const initialize = async (): Promise<void> => {
      const health = await waitForService(controller.signal, (attempt, max) => {
        if (!controller.signal.aborted)
          setConnection({
            state: 'connecting',
            message: `Connecting to the local service · attempt ${attempt} of ${max}`,
          });
      });
      setToolchain(health.toolchain);
      await refresh({ signal: controller.signal });
      const list = (await callOperation('project_summaries', {}, { signal: controller.signal })).projects;
      if (controller.signal.aborted) return;
      setProjectList(list);
      let preferred = new URL(location.href).searchParams.get('project');
      if (!preferred) {
        try {
          preferred = localStorage.getItem('pascap-project');
        } catch {
          /* URL/project picker remain available. */
        }
      }
      const requested = list.find((item) => item.id === preferred);
      let chosen = requested?.compatible ? requested : undefined;
      if (!preferred) chosen = list.find((item) => item.compatible);
      if (chosen) {
        const loaded = await loadDocument(chosen.id, { signal: controller.signal });
        if (controller.signal.aborted) return;
        installProject(loaded);
      } else {
        if (requested)
          setError(requested.error ?? 'This project is unavailable. Its saved document has not been changed.');
        else if (preferred)
          setError('The requested project was not found. Choose another project or create one below.');
        // Opening an empty workspace never makes a hidden/retried project-creation POST.
        setShowProjects(true);
      }
      setConnection({ state: 'ready', message: 'Connected to the local service' });
    };
    void initialize().catch((cause: unknown) => {
      if (!controller.signal.aborted)
        setConnection({
          state: 'error',
          message: message(cause, 'The local service is unavailable. Start it, then retry connecting.'),
        });
    });
    return () => {
      controller.abort();
    };
  }, [refresh, installProject, connectionAttempt]);
  useEffect(() => {
    if (!engine.current) return;
    const document = draft?.document ?? project ?? EMPTY_PROJECT;
    const key = `${draft ? 'draft' : 'committed'}:${timingKey(document)}`;
    if (key !== lastPreview.current) {
      lastPreview.current = key;
      const frame = draft?.frame ?? requestedFrame.current ?? engine.current.diagnostics().frame;
      if (!draft) requestedFrame.current = null;
      void engine.current
        .loadProject(
          document,
          (id) => `/api/media/${id}/proxy`,
          (id) => {
            const asset = latestAssets.current.find((item) => item.id === id);
            if (!asset) throw new Error('Original media metadata is unavailable.');
            return { width: asset.metadata.width, height: asset.metadata.height };
          },
          frame,
        )
        .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Cannot load preview'));
    } else {
      try {
        engine.current.updateProjectAppearance(document);
      } catch (cause) {
        setError(message(cause, 'Cannot update the preview appearance. Retry preview without changing your project.'));
      }
      if (draft && draft.frame !== engine.current.diagnostics().frame) {
        // An appearance-only draft (e.g. a sliding Color keyframe) still previews its own frame.
        void engine.current
          .seek(draft.frame)
          .catch((cause: unknown) => setError(message(cause, 'Cannot preview this draft.')));
      } else if (requestedFrame.current !== null) {
        const frame = requestedFrame.current;
        requestedFrame.current = null;
        void engine.current
          .seek(frame)
          .catch((cause: unknown) => setError(message(cause, 'Cannot seek to the edited keyframe.')));
      }
    }
  }, [project, draft, previewReady]);
  useEffect(() => {
    engine.current?.setVisible(viewerMode === 'timeline');
  }, [viewerMode, previewReady]);
  const trackingJobs = jobs.some((job) => ['queued', 'running'].includes(job.state));
  useEffect(() => {
    if ((!trackingJobs && !showActivity) || connection.state !== 'ready') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (): Promise<void> => {
      let delay = 1000;
      try {
        await refresh({ signal: controller.signal });
        if (!controller.signal.aborted) setActivityError('');
      } catch (cause) {
        delay = 5000;
        if (!controller.signal.aborted)
          setActivityError(
            `${message(cause, 'Activity is unavailable.')} Last known job state is kept; Refresh only reads status, it does not resubmit work.`,
          );
      }
      if (!controller.signal.aborted)
        timer = setTimeout(() => {
          void poll();
        }, delay);
    };
    timer = setTimeout(() => {
      void poll();
    }, 1000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [trackingJobs, showActivity, connection.state, refresh]);
  useEffect(() => {
    const tracker = trackPointerFocus(document);
    pointerFocus.current = tracker;
    return () => {
      tracker.dispose();
      pointerFocus.current = null;
    };
  }, []);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent): void => {
      if (autosave.current?.dirty || drafting.current || document.querySelector('[data-dirty="true"]'))
        event.preventDefault();
    };
    const keyboard = (event: KeyboardEvent): void => {
      if (drafting.current) return;
      const { blocked, nativeSpace } = shortcutTarget(event, pointerFocus.current);
      if (blocked) return;
      const shortcut = editorShortcut(event, nativeSpace);
      if (!shortcut) return;
      event.preventDefault();
      switch (shortcut.type) {
        case 'help':
          setShowHelp(true);
          break;
        case 'undo':
          undoRedo('undo');
          break;
        case 'redo':
          undoRedo('redo');
          break;
        case 'play':
          if (viewer.current === 'source') (musicPlayback.current ?? sourcePlayback.current)?.toggle();
          else togglePlayback();
          break;
        case 'split':
          split();
          break;
        case 'trim-in':
          quickTrim('in');
          break;
        case 'trim-out':
          quickTrim('out');
          break;
        case 'remove-range':
          cutRange();
          break;
        case 'clear-range':
          setTimeRange(null);
          break;
        case 'bookmark':
          addBookmark();
          break;
        case 'bookmark-previous':
        case 'bookmark-next':
          goToBookmark(shortcut.type === 'bookmark-next' ? 1 : -1);
          break;
        case 'duplicate':
          duplicate();
          break;
        case 'nudge':
          nudge(shortcut.delta);
          break;
        case 'remove':
          remove();
          break;
        case 'fit':
          setFitRequest((value) => value + 1);
          break;
        case 'start':
          seekBoundary('start');
          break;
        case 'end':
          seekBoundary('end');
          break;
        case 'step':
          seek((engine.current?.diagnostics().frame ?? 0) + shortcut.delta);
          break;
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('keydown', keyboard);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('keydown', keyboard);
    };
  }, [
    remove,
    seek,
    seekBoundary,
    split,
    duplicate,
    nudge,
    togglePlayback,
    undoRedo,
    quickTrim,
    cutRange,
    addBookmark,
    goToBookmark,
  ]);

  const act = async <T,>(
    action: () => Promise<T>,
    target: 'action' | 'activity' = 'action',
  ): Promise<ActionResult<T>> => {
    if (actionPending.current) return { ok: false };
    actionPending.current = true;
    setBusy(true);
    const report = target === 'activity' ? setActivityError : setActionError;
    report('');
    try {
      return { ok: true, value: await action() };
    } catch (cause) {
      if (mounted.current) report(message(cause, 'The action could not be completed. Your current edit is kept.'));
      return { ok: false };
    } finally {
      actionPending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const refreshAfterAcceptance = (): void => {
    void refresh().catch((cause: unknown) => {
      if (mounted.current)
        setActivityError(
          `${message(cause, 'Cannot refresh status.')} The request was accepted; check Activity before submitting it again.`,
        );
    });
  };
  const savedForAutoEdit = async (): Promise<number> => {
    if (drafting.current) throw new Error('Finish the current gesture first.');
    await autosave.current?.flush();
    if (!autosave.current || autosave.current.dirty)
      throw new Error('Current changes could not be saved. Resolve the save error before an auto edit.');
    return autosave.current.revision;
  };
  const autoEdit = useAutoEdit({
    project,
    jobs,
    openProjectId: () => current.current?.id ?? null,
    saved: savedForAutoEdit,
    act: (action) => act(action),
    receiveJob,
    refreshJobs: refreshAfterAcceptance,
    open: async (id) => {
      await flushBeforeSwitch();
      installProject(await loadDocument(id));
      refreshProjectList();
    },
    replace: (document) => {
      const open = current.current;
      return open !== null && commit({ ...document, id: open.id, title: open.title, revision: open.revision });
    },
  });
  const visible = draft?.document ?? project ?? EMPTY_PROJECT;
  const layout = useMemo(() => calculateLayout(visible), [visible]);
  const referenceBusy = jobs.some((job) => job.kind === 'reference' && ['running', 'queued'].includes(job.state));
  const setSourceRange = (range: MediaSelection): void => {
    const asset = latestAssets.current.find((item) => item.id === range.mediaId);
    if (!asset || !current.current)
      throw new Error('Load a project and register this recording before selecting a range.');
    validateMediaSelection(range, asset.metadata.frameCount);
    const kept = current.current.selects[range.mediaId] ?? [];
    const command = applySelectRange(kept, activeSelects[range.mediaId], range, asset.metadata.frameCount);
    if (!command) return;
    const next = applyCommand(current.current, command);
    validate(next);
    if (commit(next)) setError('');
  };
  const setKeptRanges = (mediaId: string, ranges: readonly SelectRange[], active: number): void => {
    if (!current.current) return;
    const next = applyCommand(current.current, { type: 'select-set', mediaId, ranges: [...ranges] });
    validate(next);
    if (!commit(next)) return;
    setError('');
    setActiveSelects((chosen) => ({ ...chosen, [mediaId]: active }));
  };
  const keepBestRanges = (changes: readonly BestRangeChange[]): boolean => {
    if (!current.current || drafting.current || !changes.length) return false;
    try {
      const next = changes.reduce(
        (document, { mediaId, range }) => applyCommand(document, { type: 'select-set', mediaId, ranges: [range] }),
        current.current,
      );
      if (!commit(next)) return false;
    } catch (cause) {
      setError(message(cause, 'Cannot keep the best steady ranges.'));
      return false;
    }
    setError('');
    setActiveSelects((chosen) => ({ ...chosen, ...Object.fromEntries(changes.map(({ mediaId }) => [mediaId, 0])) }));
    return true;
  };
  const selectLayer = useCallback(
    (id: string): void => {
      if (drafting.current) return;
      clipGroup.set([]);
      adjustmentGroup.set([]);
      setViewerMode('timeline');
      selectedLayer.current = id;
      setSelectedLayerId(id);
      const first = current.current && calculateLayout(current.current).clips.find((item) => item.clip.layerId === id);
      if (first) select(first.clip.id);
      else {
        selection.current = null;
        setSelectedId(null);
        setBoundaryIds([]);
      }
    },
    [select],
  );
  /** Grade keyframe lists override this with their own frames; the base seeks a project frame. */
  const seekKeyframe = useCallback(
    (_owner: string, frame: number): void => {
      const document = current.current;
      if (!document || drafting.current) return;
      engine.current?.pause();
      seek(previewFrameFor(frame, calculateLayout(document).duration));
    },
    [seek],
  );
  const followPlayhead = useCallback((): void => undefined, []);
  const openInspectorSection = useCallback((section: InspectorSectionTarget): void => {
    setInspectorMode(INSPECTOR_TABS[section]);
    const workspace = latestWorkspace.current;
    if (!workspace.layout.inspectorOpen)
      workspace.update({ inspectorOpen: true, ...(workspace.viewport.width < 980 ? { mediaOpen: false } : {}) }, false);
    setSectionRequest((previous) => ({ section, nonce: (previous?.nonce ?? 0) + 1 }));
  }, []);
  const selectAdjustment = useCallback(
    (id: string): void => {
      if (drafting.current || !current.current?.adjustments.some((item) => item.id === id)) return;
      adjustmentGroup.set([id]);
      selection.current = null;
      setSelectedId(null);
      clipGroup.set([]);
      setBoundaryIds([]);
      setViewerMode('timeline');
      openInspectorSection('color');
    },
    [clipGroup.set, adjustmentGroup.set, openInspectorSection],
  );
  const toggleAdjustmentSelection = useCallback(
    (id: string): void => {
      if (drafting.current) return;
      const ids = adjustmentGroup.latest.current;
      const next = ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
      // The last selected item stays selected.
      if (next.length || selection.current) adjustmentGroup.set(next);
    },
    [adjustmentGroup.set, adjustmentGroup.latest],
  );
  const seekSourceKeyframe = useCallback((frame: number): void => seek(frame, true), [seek]);
  const navigationDisabled = !project || draft !== null || !previewReady;
  const keyframeNavigation = useMemo(
    () => ({
      inspection: null,
      duration: layout.duration,
      disabled: navigationDisabled,
      playing: diagnostics?.playing ?? false,
      sourceEpoch: sourceInspectionEpoch,
      onSeekSourceKeyframe: seekSourceKeyframe,
      onSeekKeyframe: seekKeyframe,
      onFollowPlayhead: followPlayhead,
    }),
    [
      layout.duration,
      navigationDisabled,
      diagnostics?.playing,
      sourceInspectionEpoch,
      seekSourceKeyframe,
      seekKeyframe,
      followPlayhead,
    ],
  );
  // While the ruler is scrubbed, the Inspector catches up whenever the pointer rests instead of rendering every
  // frame: a deferred render still completes in idle gaps between frames (every frame in Firefox), slowing scrubbing.
  const playheadFrame = diagnostics?.frame ?? 0;
  const playheadInspection = useMemo(
    () => ({ frame: playheadFrame, navigation: keyframeNavigation }),
    [playheadFrame, keyframeNavigation],
  );
  const { frame: inspectorFrame, navigation: inspectorNavigation } = useRestingValue(
    playheadInspection,
    scrubbing,
    INSPECTOR_REST_MS,
  );
  const pausePreview = useCallback(() => engine.current?.pause(), []);
  const pauseTimelinePlayback = useCallback(() => {
    playAfterSeek.current = false;
    if (engine.current?.diagnostics().playing) engine.current.pause();
  }, []);
  const openProject = async (id: string): Promise<boolean> =>
    (
      await act(async () => {
        await flushBeforeSwitch();
        installProject(await loadDocument(id));
        setError('');
      })
    ).ok;
  const refreshProjectList = (): void => {
    // A read failure cannot turn an accepted create into an invitation to retry the POST.
    void callOperation('project_summaries', {})
      .then((result) => {
        if (mounted.current) setProjectList(result.projects);
      })
      .catch(() => {
        /* Reopen Projects to read the latest list. */
      });
  };
  const createNewProject = async (title: string): Promise<boolean> =>
    (
      await act(async () => {
        await flushBeforeSwitch();
        const loaded = (await callOperation('create_project', { title })).document;
        installProject(loaded);
        setError('');
        refreshProjectList();
      })
    ).ok;
  const saveProjectFile = async (entry: ProjectSummary): Promise<boolean> =>
    (
      await act(async () => {
        const write = await chooseProjectFile(entry.title);
        if (!write) return;
        await flushBeforeSwitch();
        await write(await loadDocument(entry.id));
      })
    ).ok;
  const openProjectFile = async (file: File): Promise<boolean> =>
    (
      await act(async () => {
        const value = await readProjectFile(file);
        await flushBeforeSwitch();
        installProject((await callOperation('import_project', { document: value })).document);
        setError('');
        refreshProjectList();
      })
    ).ok;
  const deleteProject = async (entry: ProjectSummary): Promise<boolean> =>
    (
      await act(async () => {
        const isCurrent = current.current?.id === entry.id;
        if (isCurrent) await flushBeforeSwitch();
        const revision = isCurrent ? autosave.current!.revision : entry.revision;
        await callOperation('delete_project', {
          projectId: entry.id,
          expectedRevision: entry.compatible ? revision : null,
        });
        // Once deletion is accepted, a later read/storage failure must never invite a repeat DELETE.
        setProjectList((previous) => previous.filter((item) => item.id !== entry.id));
        if (isCurrent) {
          clearProject();
          setError('');
        }
        try {
          if (localStorage.getItem('pascap-project') === entry.id) localStorage.removeItem('pascap-project');
        } catch {
          setError('The project was deleted, but this browser could not clear its saved project preference.');
        }
      })
    ).ok;
  const exportProject = async (profile: ExportProfile, outputName: string): Promise<boolean> =>
    (
      await act(async () => {
        await flushBeforeSwitch();
        if (!current.current) throw new Error('Open and save a project before exporting.');
        receiveJob(
          (
            await callOperation('start_export', {
              document: { ...current.current, revision: autosave.current?.revision ?? current.current.revision },
              profile,
              outputName,
            })
          ).job,
        );
        exportAccepted.current = true;
        refreshAfterAcceptance();
      })
    ).ok;
  const closeExport = (): void => {
    setShowExport(false);
    if (exportAccepted.current) {
      exportAccepted.current = false;
      setShowActivity(true);
    }
  };
  const openProjects = (): void => {
    setActionError('');
    setShowProjects(true);
    void act(async () => {
      setProjectList((await callOperation('project_summaries', {})).projects);
    });
  };
  const prepare = async (ids: string[], blackOutDamage = false): Promise<void> => {
    const result = await act(async () => {
      // Serial requests respect the one-heavy-job queue; no hidden preparation on hover.
      const options = blackOutDamage ? { blackOutDamage } : {};
      await forEachSerial(new Set(ids), async (id) => {
        receiveJob((await callOperation('prepare_recording', { mediaId: id, ...options })).job);
      });
    });
    if (result.ok) refreshAfterAcceptance();
  };
  const prepareAudio = async (id: string): Promise<void> => {
    const result = await act(() => callOperation('prepare_music', { mediaId: id }));
    if (result.ok) {
      receiveJob(result.value.job);
      refreshAfterAcceptance();
    }
  };
  const requestRelink = (target: RelinkTarget | null): void => {
    setActionError('');
    setRelinking({ target });
  };
  const queueRelink = async (submit: () => Promise<{ job: MediaJob }>): Promise<boolean> => {
    const result = await act(submit);
    if (!result.ok) return false;
    receiveJob(result.value.job);
    refreshAfterAcceptance();
    setRelinking(null);
    setShowActivity(true);
    return true;
  };
  const relink = (path: string): Promise<boolean> => {
    const target = relinking?.target;
    if (!target) return Promise.resolve(false);
    return queueRelink(() =>
      callOperation(target.kind === 'video' ? 'relink_recording' : 'relink_music', { mediaId: target.id, path }),
    );
  };
  const relinkFolder = (directory: string): Promise<boolean> =>
    queueRelink(() => callOperation('relink_folder', { directory }));
  const importOriginals = async (
    operation: () => Promise<OperationOutput<'import_recording_folder'>>,
  ): Promise<ImportResult> => {
    const failed: ImportResult = {
      ok: false,
      added: 0,
      existing: 0,
      queued: 0,
      rejected: [],
      rejectedPaths: [],
      queueErrors: [],
    };
    if (!current.current) {
      setActionError('Create or open a project before importing recordings.');
      return failed;
    }
    const result = await act(operation);
    if (!result.ok) return failed;
    const imported = result.value;
    for (const job of imported.jobs) receiveJob(job);
    const merged = new Map(latestAssets.current.map((asset) => [asset.id, asset]));
    imported.assets.forEach((asset) => merged.set(asset.id, asset));
    latestAssets.current = [...merged.values()];
    setAssets(latestAssets.current);
    if (current.current)
      commit({
        ...current.current,
        media: {
          ...current.current.media,
          videoIds: [...new Set([...current.current.media.videoIds, ...imported.assets.map((asset) => asset.id)])],
        },
      });
    refreshAfterAcceptance();
    return {
      ok: true,
      added: imported.added,
      existing: imported.existing,
      queued: imported.jobs.length,
      rejected: imported.errors.map((issue) => `${issue.path.split('/').at(-1)}: ${issue.message}`),
      rejectedPaths: imported.errors.map((issue) => issue.path),
      queueErrors: imported.queueErrors.map(
        (issue) => `${merged.get(issue.mediaId)?.name ?? issue.mediaId}: ${issue.message}`,
      ),
    };
  };
  const importMusic = async (operation: () => Promise<OperationOutput<'register_music'>>): Promise<boolean> => {
    const importingProjectId = current.current?.id;
    if (!importingProjectId) {
      setActionError('Create or open a project before importing music.');
      return false;
    }
    const result = await act(async () => {
      const accepted = await operation();
      if (!mounted.current) return false;
      const asset = accepted.asset;
      latestAudio.current = [...latestAudio.current.filter((item) => item.id !== asset.id), asset];
      setAudioAssets(latestAudio.current);
      receiveJob(accepted.job);
      refreshAfterAcceptance();
      const importingProject = current.current;
      if (importingProject?.id !== importingProjectId)
        throw new Error(
          'Music registration was accepted, but the importing project is no longer open. No other project was changed. Check Activity and reopen the importing project before adding this music; do not repeat registration.',
        );
      try {
        commit({
          ...importingProject,
          media: { ...importingProject.media, audioIds: [...new Set([...importingProject.media.audioIds, asset.id])] },
        });
      } catch (cause) {
        throw new Error(
          `Music registration was accepted, but its project-bin update failed: ${message(cause, 'Cannot update the music bin.')} Check Activity and the project’s music bin before repeating the import.`,
        );
      }
      return true;
    });
    return result.ok && result.value;
  };
  const importImages = async (operation: () => Promise<ImageRegistration>): Promise<ImageImportResult> => {
    if (!current.current) {
      setActionError('Create or open a project before importing images.');
      return FAILED_IMAGE_IMPORT;
    }
    const result = await act(operation);
    if (!result.ok) return FAILED_IMAGE_IMPORT;
    projectImages.add(result.value.images);
    if (result.value.images.length && current.current) commit(withImages(current.current, result.value.images));
    return imageImportResult(result.value);
  };
  const importActions: ImportActions = {
    registerVideos: (paths) =>
      importOriginals(() => callOperation('register_recordings', { paths: [...paths] }, IMPORT_OPTIONS)),
    registerMusic: (path) => importMusic(() => callOperation('register_music', { path }, IMPORT_OPTIONS)),
    registerImages: (paths) =>
      importImages(() => callOperation('register_images', { paths: [...paths] }, IMPORT_OPTIONS)),
    importFolder: (directory) =>
      importOriginals(() => callOperation('import_recording_folder', { directory }, IMPORT_OPTIONS)),
    importVideoPath: (path) =>
      importOriginals(async () => {
        const { asset, job } = await callOperation('register_recording_path', { path }, IMPORT_OPTIONS);
        return {
          assets: [asset],
          errors: [],
          ignored: 0,
          added: 1,
          existing: 0,
          jobs: job ? [job] : [],
          queueErrors: [],
        };
      }),
    importMusicPath: (path) => importMusic(() => callOperation('register_music_path', { path }, IMPORT_OPTIONS)),
    importImagePath: (path) => importImages(() => callOperation('register_image_path', { path }, IMPORT_OPTIONS)),
  };
  const openMedia = (focusSearch = false): void => {
    workspace.update({ mediaOpen: true, ...(workspace.viewport.width < 980 ? { inspectorOpen: false } : {}) });
    if (!focusSearch) return;
    requestAnimationFrame(() =>
      document.querySelector<HTMLInputElement>('[aria-label="Search media"]')?.focus({ preventScroll: true }),
    );
  };
  const requestImport = (kind: ImportKind = 'all'): void => {
    if (!current.current) {
      openProjects();
      return;
    }
    setActionError('');
    setImportKind(kind);
  };
  const latestRequestImport = useRef(requestImport);
  latestRequestImport.current = requestImport;
  const importMusicFiles = useCallback(() => latestRequestImport.current('audio'), []);
  const closeImport = (imported: boolean): void => {
    setImportKind(null);
    if (imported) setImportRevision((value) => value + 1);
  };
  const retryPreview = (): void => {
    if (!engine.current) {
      setPreviewAttempt((attempt) => attempt + 1);
      return;
    }
    const document = current.current;
    if (!document) return;
    setViewerMode('timeline');
    void engine.current
      .loadProject(
        document,
        (id) => `/api/media/${id}/proxy`,
        (id) => {
          const asset = latestAssets.current.find((item) => item.id === id);
          if (!asset) throw new Error('Original media metadata is unavailable.');
          return { width: asset.metadata.width, height: asset.metadata.height };
        },
        engine.current.diagnostics().frame,
      )
      .catch((cause: unknown) => setError(message(cause, 'Preview could not be retried.')));
  };
  const reviewSource = (next: ReviewTarget, choose: boolean): void => {
    // Hovering a video recording never interrupts the music or image shown in Source preview.
    if (!choose && stillReviewOpen.current) return;
    if (choose) hoverViewer.current = null;
    else hoverViewer.current ??= viewer.current;
    setMusicReview(null);
    setImageReview(null);
    reviews.source(next, choose);
    if (viewer.current !== 'source') setViewerMode('source');
  };
  const endReviewHover = (): void => {
    const previous = hoverViewer.current;
    hoverViewer.current = null;
    reviews.endHover();
    if (previous && previous !== viewer.current) setViewerMode(previous);
  };
  // Using Source preview while hovering keeps the hovered recording once the pointer leaves Media.
  const keepHoveredReview = (): void => {
    if (hoverViewer.current === null) return;
    hoverViewer.current = null;
    reviews.chooseShown();
  };
  const showClipSource = (id: string, at?: number): void => {
    if (drafting.current || !current.current) return;
    const placed = calculateLayout(current.current).clips.find((item) => item.clip.id === id);
    const asset = placed && latestAssets.current.find((item) => item.id === placed.clip.mediaId);
    if (!placed || !asset || !mediaReady(asset)) return;
    const playhead = at ?? engine.current?.diagnostics().frame ?? placed.start;
    const offset = playhead >= placed.start && playhead < placed.end ? playhead - placed.start : 0;
    reviewSource({ mediaId: asset.id, frame: placed.retiming.sourceAt(offset) }, true);
    if (!workspace.layout.mediaOpen) openMedia();
    setMediaReveal((previous) => ({ mediaId: asset.id, serial: (previous?.serial ?? 0) + 1 }));
  };
  const reviewMusic = (id: string): void => {
    reviews.close();
    setImageReview(null);
    setMusicReview(id);
    setViewerMode('source');
  };
  const reviewImage = (id: string): void => {
    reviews.close();
    setMusicReview(null);
    setImageReview(id);
    setViewerMode('source');
  };
  const closeReview = (): void => {
    reviews.close();
    setMusicReview(null);
    setImageReview(null);
    setViewerMode('timeline');
    timelineTab.current?.focus({ preventScroll: true });
  };
  const removeMedia = (removal: MediaRemoval): boolean => {
    if (!current.current || drafting.current) return false;
    try {
      if (!commit(removeProjectMedia(current.current, removal), removal)) return false;
    } catch (cause) {
      setError(message(cause, 'Cannot remove the recording from this project.'));
      return false;
    }
    setError('');
    setTimeRange(null);
    // Release the removed recording's review decoder without moving keyboard focus.
    if (reviews.remove(removal.videoIds)) setViewerMode('timeline');
    if (musicReview !== null && removal.audioIds.includes(musicReview)) {
      setMusicReview(null);
      setViewerMode('timeline');
    }
    if (imageReview !== null && removal.imageIds.includes(imageReview)) {
      setImageReview(null);
      setViewerMode('timeline');
    }
    return true;
  };
  const refreshActivity = async (): Promise<boolean> => (await act(() => refresh(), 'activity')).ok;
  const downloadDraft = (): void => {
    if (!current.current) return;
    const snapshot = projectSchema.parse({
      ...current.current,
      revision: autosave.current?.revision ?? current.current.revision,
    });
    const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${snapshot.id}-unsaved.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const reloadSaved = async (): Promise<boolean> =>
    (
      await act(async () => {
        if (!current.current) throw new Error('No project is open.');
        const loaded = await loadDocument(current.current.id);
        installProject(loaded);
        setError('');
      })
    ).ok;
  const takeOver = (): void => {
    void act(async () => {
      if (!current.current) throw new Error('No project is open.');
      await callOperation('session_end', { projectId: current.current.id });
      await assistant.refresh();
    });
  };
  const handOff = async (brief: Brief): Promise<boolean> =>
    (
      await act(async () => {
        if (!current.current) throw new Error('Open a project before handing it off.');
        await autosave.current?.flush();
        if (!autosave.current || autosave.current.dirty)
          throw new Error('Current changes could not be saved. Resolve the save error before handing off.');
        await callOperation('session_start', {
          projectId: current.current.id,
          expectedRevision: autosave.current.revision,
          brief,
        });
        await assistant.refresh();
      })
    ).ok;
  const saveBeforeCheckpoint = async (): Promise<void> => {
    if (drafting.current) throw new Error('Finish or cancel the current drag first.');
    await autosave.current?.flush();
    if (autosave.current?.dirty)
      throw new Error('Current changes could not be saved. Resolve the save error before using checkpoints.');
  };
  const takeCheckpoint = async (label: string | null) => {
    const result = await act(async () => {
      if (!current.current) throw new Error('No project is open.');
      await saveBeforeCheckpoint();
      return callOperation('checkpoint', { projectId: current.current.id, label });
    });
    return result.ok ? result.value : null;
  };
  const openCheckpointCopy = async (checkpointId: string, suffix: string): Promise<boolean> =>
    (
      await act(async () => {
        if (!current.current) throw new Error('No project is open.');
        const { id, title } = current.current;
        await flushBeforeSwitch();
        const tail = ` (${suffix.slice(0, 60)})`;
        const copy = await callOperation('checkpoint_copy', {
          projectId: id,
          checkpointId,
          title: `${title.slice(0, 200 - tail.length)}${tail}`,
        });
        installProject(await loadDocument(copy.projectId));
        refreshProjectList();
      })
    ).ok;
  const restoreCheckpoint = async (checkpointId: string): Promise<boolean> =>
    (
      await act(async () => {
        if (!current.current) throw new Error('No project is open.');
        await saveBeforeCheckpoint();
        const projectId = current.current.id;
        await callOperation('checkpoint_restore', {
          projectId,
          checkpointId,
          expectedRevision: autosave.current!.revision,
        });
        adoptSaved(await loadDocument(projectId));
        assistant.dismiss();
      })
    ).ok;
  const reloadEditor = (): void => {
    void act(flushBeforeSwitch).then((result) => {
      if (result.ok) location.reload();
    });
  };
  const recoveryBusy = busy || draft !== null;
  const reviewAsset = assets.find((asset) => asset.id === review?.mediaId && mediaReady(asset));
  const reviewExcerpts = visible.clips
    .filter((clip) => clip.mediaId === reviewAsset?.id)
    .map((clip, index) => ({
      id: clip.id,
      index: index + 1,
      sourceIn: clip.sourceIn,
      sourceOut: clip.sourceOut,
      layerName: visible.layers.find((layer) => layer.id === clip.layerId)!.name,
    }));
  const navigateViewerTabs = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (
      !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) ||
      (!reviewAsset && !musicReview && !imageReview)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const mode = event.key === 'Home' || (event.key !== 'End' && viewerMode === 'source') ? 'timeline' : 'source';
    setViewerMode(mode);
    document.getElementById(`${mode}-view-tab`)?.focus({ preventScroll: true });
  };
  const targetLayer = visible.layers.find((layer) => layer.id === selectedLayerId)?.name ?? visible.layers[0]!.name;
  const videoIds = project ? projectVideoIds(project) : new Set<string>();
  const projectAssets = assets.filter((asset) => videoIds.has(asset.id));
  const projectAudio = useMemo(() => {
    const ids = project ? projectAudioIds(project) : new Set<string>();
    return audioAssets.filter((asset) => ids.has(asset.id));
  }, [audioAssets, project]);
  const musicAsset = projectAudio.find((asset) => asset.id === musicReview);
  const imageAsset = musicAsset ? undefined : projectImages.images.find((image) => image.id === imageReview);
  const addMusicRange = (range: MediaSelection): boolean => {
    const document = current.current;
    if (!document || drafting.current) return false;
    const target = musicAddTarget(document, musicSelection.current);
    if (target.reason) {
      setError(target.reason);
      return false;
    }
    edit(
      addMusicRangeEdit(document, target.laneId, range, { lane: crypto.randomUUID(), clip: crypto.randomUUID() }),
      true,
    );
    return current.current !== document;
  };
  const musicBusy = busy || !project || connection.state !== 'ready';
  const musicDrafting = draft !== null || !project;
  const musicControls = useMemo(
    () => (
      <MusicControls
        key={project?.id ?? 'empty'}
        project={visible}
        assets={projectAudio}
        busy={musicBusy}
        drafting={musicDrafting}
        selectedMusicId={selectedMusicId}
        boundary={musicBoundary}
        onSelectMusic={selectMusic}
        onImport={importMusicFiles}
        onEdit={edit}
        onSeek={seek}
      />
    ),
    [
      project?.id,
      visible,
      projectAudio,
      musicBusy,
      musicDrafting,
      selectedMusicId,
      musicBoundary,
      selectMusic,
      importMusicFiles,
      edit,
      seek,
    ],
  );
  const dockStyle = workspaceDockStyle(workspace.layout, workspace.sizes);
  const modalErrorVisible = showProjects || showExport || showRecovery || showCheckpoints || importKind !== null;

  return (
    <KeyframeNavigationContext.Provider value={keyframeNavigation}>
      <div className="app-shell product-workspace">
        <nav className="skip-navigation" aria-label="Skip to editor panel">
          <a
            href="#media-pane"
            onClick={() =>
              workspace.update({ mediaOpen: true, ...(workspace.viewport.width < 980 ? { inspectorOpen: false } : {}) })
            }
          >
            Media
          </a>
          <a href="#viewer-pane">Preview</a>
          <a
            href="#inspector-pane"
            onClick={() =>
              workspace.update({ inspectorOpen: true, ...(workspace.viewport.width < 980 ? { mediaOpen: false } : {}) })
            }
          >
            Properties
          </a>
          <a href="#timeline-pane">Timeline</a>
        </nav>
        <header className="app-header">
          <span className="brand" aria-label="PasCap">
            <span className="brand-mark">
              <Icon name="mountain" size={22} />
            </span>
            PasCap
          </span>
          <button
            ref={projectsTrigger}
            className="secondary-button small"
            aria-label="Open projects"
            disabled={busy || draft !== null || connection.state !== 'ready'}
            onClick={openProjects}
          >
            Projects
          </button>
          <ProjectTitle
            title={project?.title ?? 'No project open'}
            projectId={project?.id ?? null}
            disabled={!project || busy || draft !== null}
            onCommit={(title) => {
              if (current.current) {
                try {
                  commit({ ...current.current, title });
                } catch (cause) {
                  setError(message(cause, 'Cannot rename this project.'));
                }
              }
            }}
          />
          <div className="history-buttons">
            <button
              className="icon-button"
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
              disabled={!historyState.canUndo || draft !== null}
              onClick={() => undoRedo('undo')}
            >
              <Icon name="undo" size={17} />
            </button>
            <button
              className="icon-button"
              aria-label="Redo"
              title="Redo (Ctrl+Shift+Z)"
              disabled={!historyState.canRedo || draft !== null}
              onClick={() => undoRedo('redo')}
            >
              <Icon name="redo" size={17} />
            </button>
          </div>
          <output
            className={`save-status ${saveState.state}`}
            title={saveState.message}
            aria-live="polite"
            aria-atomic="true"
          >
            <span className="status-dot" />
            <span className="save-label" data-reserve={WIDEST_SAVE_LABEL}>
              <span>{project ? SAVE_LABEL[saveState.state] : NO_PROJECT_LABEL}</span>
            </span>
          </output>
          <button
            className="icon-button workspace-help"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            onClick={() => setShowHelp(true)}
          >
            <Icon name="help" size={18} />
          </button>
          <Popover label="Workspace options" className="workspace-options">
            <button
              className="secondary-button small"
              aria-label="Reset workspace layout"
              disabled={draft !== null}
              onClick={workspace.reset}
            >
              <Icon name="layout" size={16} />
              Reset layout
            </button>
            <button
              className="secondary-button small"
              aria-label="Toggle diagnostics"
              aria-pressed={showDiagnostics}
              onClick={() => setShowDiagnostics(!showDiagnostics)}
            >
              <Icon name="activity" size={16} />
              Diagnostics
            </button>
          </Popover>
          <button
            ref={checkpointsTrigger}
            className="secondary-button small"
            aria-label="Checkpoints"
            title="Keep a copy of the project as it is, and come back to it later"
            disabled={!project || busy || draft !== null || connection.state !== 'ready'}
            onClick={() => {
              setActionError('');
              setShowCheckpoints(true);
            }}
          >
            <Icon name="disk" size={15} />
            Checkpoints
          </button>
          <button
            ref={handOffTrigger}
            className="secondary-button small"
            aria-label="Hand off to an assistant"
            title="Let an assistant connected to PasCap edit this project while you watch"
            disabled={!project || busy || draft !== null || connection.state !== 'ready' || assistant.following}
            onClick={() => {
              setActionError('');
              setShowHandOff(true);
            }}
          >
            <Icon name="assistant" size={15} />
            Hand off
          </button>
          {autoEdit.hasReport && (
            <button
              ref={autoEditTrigger}
              className="secondary-button small"
              aria-label="Auto edit report"
              title="What Auto edit built and why, and Try again"
              disabled={!project || busy || connection.state !== 'ready'}
              onClick={() => {
                setActionError('');
                void autoEdit.showReport();
              }}
            >
              <Icon name="wand" size={15} />
              Report
            </button>
          )}
          <button
            ref={exportTrigger}
            className="primary-button small"
            aria-label="Export video"
            disabled={!project?.clips.length || busy || draft !== null}
            onClick={() => {
              setActionError('');
              setShowExport(true);
            }}
          >
            <Icon name="download" size={15} />
            Export
          </button>
        </header>
        {connection.state !== 'ready' && (
          <output
            className={`connection-banner ${connection.state}`}
            role={connection.state === 'error' ? 'alert' : undefined}
          >
            <span>
              {connection.state === 'connecting' && <span className="spinner" />}
              {connection.message}
            </span>
            {connection.state === 'error' && (
              <button className="secondary-button" onClick={() => setConnectionAttempt((value) => value + 1)}>
                Retry connecting
              </button>
            )}
          </output>
        )}
        <ToolchainBanner toolchain={toolchain} />
        {error && (
          <div className="error-banner" role="alert">
            <span>{error}</span>
            <button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}>
              <Icon name="x" size={16} />
            </button>
          </div>
        )}
        {actionError && !modalErrorVisible && (
          <div className="error-banner" role="alert">
            <span>{actionError}</span>
            <button className="icon-button" aria-label="Dismiss action error" onClick={() => setActionError('')}>
              <Icon name="x" size={16} />
            </button>
          </div>
        )}
        {saveState.state === 'error' && (
          <div className="save-recovery-banner" role="alert">
            <div>
              <strong>Unsaved changes are still in this editor</strong>
              <span>{saveState.message}</span>
            </div>
            {saveState.recovery === 'retry' && (
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => {
                  void act(async () => {
                    await autosave.current?.retry();
                  });
                }}
              >
                Retry save
              </button>
            )}
            <button className="secondary-button" onClick={downloadDraft}>
              Download unsaved project
            </button>
            <button
              className="text-button"
              disabled={busy || draft !== null}
              onClick={() => {
                setActionError('');
                setShowRecovery(true);
              }}
            >
              Review latest save
            </button>
          </div>
        )}
        {assistant.following && assistant.session && (
          <AssistantEditingBanner session={assistant.session} busy={busy} onTakeOver={takeOver} />
        )}
        {assistant.ended && (
          <AssistantEndedBanner
            session={assistant.ended}
            busy={busy}
            restoreReason={
              saveState.state === 'saved' ? null : 'Save or discard the unsaved changes in this editor first.'
            }
            onRestore={() => void restoreCheckpoint(assistant.ended!.checkpointId)}
            onOpenCopy={() => void openCheckpointCopy(assistant.ended!.checkpointId, 'before assistant')}
            onSeek={seek}
            onDismiss={assistant.dismiss}
          />
        )}
        <main
          className="workbench docked-workbench"
          style={dockStyle}
          data-media-open={workspace.layout.mediaOpen}
          data-inspector-open={workspace.layout.inspectorOpen}
        >
          <div className="workspace-media" id="media-pane" hidden={!workspace.layout.mediaOpen} tabIndex={-1}>
            <MediaLibrary
              key={project?.id ?? 'empty'}
              assets={projectAssets}
              music={projectAudio}
              project={project}
              ranges={ranges}
              busy={busy || !project || connection.state !== 'ready' || draft !== null}
              onInsert={insert}
              onInsertOnNewTrack={insertOnNewTrack}
              onDragMedia={setDraggedMediaIds}
              onPrepare={prepare}
              onPrepareMusic={prepareAudio}
              missing={missingOriginals}
              onRelink={requestRelink}
              onRemove={(videoIds) => removeMedia({ videoIds, audioIds: [], imageIds: [] })}
              onRemoveMusic={(audioIds) => removeMedia({ videoIds: [], audioIds, imageIds: [] })}
              images={projectImages.images}
              missingImages={projectImages.missing}
              onRemoveImages={(imageIds) => removeMedia({ videoIds: [], audioIds: [], imageIds })}
              onKeepBestRanges={keepBestRanges}
              onSelectionDone={(mediaId, done) => edit({ type: 'select-done', mediaId, done }, true)}
              onImport={() => requestImport()}
              importRevision={importRevision}
              chosenReview={chosenReview}
              currentReview={reviews.current}
              onReview={reviewSource}
              onReviewHoverEnd={endReviewHover}
              reveal={mediaReveal}
              musicReview={musicReview}
              onReviewMusic={reviewMusic}
              imageReview={imageReview}
              onReviewImage={reviewImage}
              targetLayer={targetLayer}
              onCollapse={togglePanel}
              collapseDisabled={draft !== null}
            />
          </div>
          {workspace.layout.mediaOpen ? (
            <WorkspaceResizer
              className="media-resizer"
              label="Resize Media panel"
              disabled={draft !== null}
              orientation="vertical"
              value={workspace.sizes.media}
              min={240}
              max={Math.floor(Math.max(240, Math.min(440, workspace.viewport.width * 0.29)))}
              defaultValue={DEFAULT_LAYOUT.mediaWidth}
              onChange={(mediaWidth, persist) => workspace.update({ mediaWidth }, persist)}
            />
          ) : (
            <PanelRail panel="media" disabled={draft !== null} onToggle={togglePanel} />
          )}
          <div className="preview-column" id="viewer-pane" tabIndex={-1}>
            <div className="viewer-tabs" role="tablist" aria-label="Preview mode">
              <button
                ref={timelineTab}
                id="timeline-view-tab"
                role="tab"
                tabIndex={viewerMode === 'timeline' ? 0 : -1}
                aria-selected={viewerMode === 'timeline'}
                aria-controls="timeline-view"
                onKeyDown={navigateViewerTabs}
                onClick={() => setViewerMode('timeline')}
              >
                Timeline preview
              </button>
              <button
                id="source-view-tab"
                role="tab"
                tabIndex={viewerMode === 'source' ? 0 : -1}
                aria-selected={viewerMode === 'source'}
                aria-controls="source-view"
                disabled={!reviewAsset && !musicAsset && !imageAsset}
                onKeyDown={navigateViewerTabs}
                onClick={() => setViewerMode('source')}
              >
                Source preview
              </button>
              <span>
                {reviewAsset && viewerMode === 'source'
                  ? 'Original source frames · muted'
                  : '720p proxies · originals on export'}
              </span>
            </div>
            <div
              id="timeline-view"
              className="viewer-panel"
              role="tabpanel"
              aria-labelledby="timeline-view-tab"
              hidden={viewerMode !== 'timeline'}
            >
              <PreviewPanel
                canvas={canvas}
                diagnostics={diagnostics}
                document={visible}
                layout={layout}
                duration={layout.duration}
                drafting={draft !== null}
                onTogglePlayback={togglePlayback}
                rangeSelected={timeRange !== null}
                onHoldOriginal={holdOriginal}
                onSeek={seek}
                onSeekBoundary={seekBoundary}
                onRetry={retryPreview}
                onMedia={() => openMedia(true)}
                onImport={() => requestImport()}
                loading={previewIsLoading(connection, previewReady, previewStartupError)}
                startupError={previewStartupError}
                onReload={reloadEditor}
                onDownload={downloadDraft}
                canDownload={project !== null}
                recoveryBusy={recoveryBusy}
              />
            </div>
            <div
              id="source-view"
              className="viewer-panel source-dock"
              role="tabpanel"
              aria-labelledby="source-view-tab"
              hidden={viewerMode !== 'source'}
              onPointerDownCapture={keepHoveredReview}
              onFocusCapture={keepHoveredReview}
            >
              <Suspense
                fallback={
                  <output className="source-loading">
                    <span className="spinner" />
                    Opening source preview…
                  </output>
                }
              >
                {musicAsset && (
                  <MusicReview
                    key={musicAsset.id}
                    ref={musicPlayback}
                    asset={musicAsset}
                    missing={missingOriginals.has(musicAsset.id)}
                    range={resolveMediaSelection(musicAsset.id, musicAsset.metadata.frameCount, musicRanges)}
                    visible={viewerMode === 'source'}
                    disabled={!project || busy || draft !== null}
                    target={
                      project
                        ? musicAddTarget(project, selectedMusicId)
                        : { laneId: null, name: 'a new music track', reason: 'Open a project first.' }
                    }
                    onRange={(range) => setMusicRanges((ranges) => ({ ...ranges, [range.mediaId]: range }))}
                    onAdd={addMusicRange}
                    onPlay={pauseTimelinePlayback}
                    onClose={closeReview}
                  />
                )}
                {imageAsset && (
                  <ImageReview
                    key={imageAsset.id}
                    image={imageAsset}
                    missing={projectImages.missing.has(imageAsset.id)}
                    projectId={project?.id ?? null}
                    onClose={closeReview}
                  />
                )}
                {!musicAsset && !imageAsset && reviewAsset && review && (
                  <SourceReview
                    ref={sourcePlayback}
                    asset={reviewAsset}
                    frame={review.frame}
                    range={resolveMediaSelection(reviewAsset.id, reviewAsset.metadata.frameCount, ranges)}
                    kept={project?.selects[reviewAsset.id] ?? NO_SELECTS}
                    activeKept={activeSelectIndex(
                      project?.selects[reviewAsset.id] ?? NO_SELECTS,
                      activeSelects[reviewAsset.id],
                    )}
                    onActivateKept={(index) => setActiveSelects((chosen) => ({ ...chosen, [reviewAsset.id]: index }))}
                    onKept={(kept, active) => setKeptRanges(reviewAsset.id, kept, active)}
                    excerpts={reviewExcerpts}
                    disabled={!project || busy || draft !== null}
                    onFrame={(frame) => reviews.displayed({ mediaId: reviewAsset.id, frame })}
                    onRange={setSourceRange}
                    onClose={closeReview}
                    onInsert={(steady) => {
                      reviews.chooseShown();
                      return insert(steady ?? [reviewAsset.id], undefined, undefined, undefined, true);
                    }}
                    onRevealClip={revealClip}
                    targetLayer={targetLayer}
                    selectionDone={project?.selectsDone.includes(reviewAsset.id) ?? false}
                    onSelectionDone={(done) => edit({ type: 'select-done', mediaId: reviewAsset.id, done }, true)}
                    projectId={project?.id ?? null}
                  />
                )}
              </Suspense>
            </div>
            {showDiagnostics && (
              <DeferredPanel
                label="Diagnostics"
                load={loadDiagnostics}
                onReload={reloadEditor}
                onDownload={downloadDraft}
                canDownload={project !== null}
                busy={recoveryBusy}
                fallback={<output className="source-loading">Opening diagnostics…</output>}
              >
                {(Diagnostics) => (
                  <Diagnostics
                    diagnostics={diagnostics}
                    color={visible.clips.find((clip) => clip.id === selectedId)?.grade.color ?? null}
                    canRenderReference={
                      !needsLayeredExport(visible) &&
                      visible.clips.length === 2 &&
                      visible.music.length === 0 &&
                      visible.clips.every((clip) => clip.speed.mode === 'constant' && clip.speed.rate === 1) &&
                      Object.keys(visible.videoRates).length === 0 &&
                      layout.duration <= 3600 &&
                      draft === null
                    }
                    referenceBusy={referenceBusy || busy}
                    onError={setError}
                    onReference={() => {
                      void act(async () => {
                        if (current.current)
                          receiveJob(
                            (
                              await callOperation('start_reference', {
                                document: {
                                  ...current.current,
                                  revision: autosave.current?.revision ?? current.current.revision,
                                },
                              })
                            ).job,
                          );
                      }).then((result) => {
                        if (result.ok) {
                          setShowActivity(true);
                          refreshAfterAcceptance();
                        }
                      });
                    }}
                  />
                )}
              </DeferredPanel>
            )}
          </div>
          {workspace.layout.inspectorOpen ? (
            <WorkspaceResizer
              className="inspector-resizer"
              label="Resize Properties panel"
              disabled={draft !== null}
              orientation="vertical"
              direction={-1}
              value={workspace.sizes.inspector}
              min={270}
              max={Math.floor(Math.max(270, Math.min(440, workspace.viewport.width * 0.3)))}
              defaultValue={DEFAULT_LAYOUT.inspectorWidth}
              onChange={(inspectorWidth, persist) => workspace.update({ inspectorWidth }, persist)}
            />
          ) : (
            <PanelRail panel="inspector" disabled={draft !== null} onToggle={togglePanel} />
          )}
          <div
            className="workspace-inspector"
            id="inspector-pane"
            hidden={!workspace.layout.inspectorOpen}
            tabIndex={-1}
          >
            <DeferredPanel
              label="Properties"
              load={loadInspector}
              onReload={reloadEditor}
              onDownload={downloadDraft}
              canDownload={project !== null}
              busy={recoveryBusy}
              fallback={
                <output className="panel inspector-loading">
                  <span className="spinner" />
                  Opening Properties…
                </output>
              }
            >
              {(Inspector) => (
                <KeyframeNavigationContext.Provider value={inspectorNavigation}>
                  <Inspector
                    project={visible}
                    assets={assets}
                    images={projectImages.images}
                    selectedClipId={selectedId}
                    selectedClipIds={clipGroup.group}
                    selectedAdjustmentIds={adjustmentGroup.group}
                    selectedLayerId={selectedLayerId}
                    boundaryIds={boundaryIds}
                    frame={inspectorFrame}
                    drafting={draft !== null || !project}
                    section={inspectorMode}
                    onSection={setInspectorMode}
                    sectionRequest={sectionRequest}
                    onSelectBoundaries={selectBoundaries}
                    onBoundaryClick={clickBoundary}
                    onEdit={edit}
                    onPreview={previewDraft}
                    onSeek={seek}
                    onPause={pausePreview}
                    onCollapse={togglePanel}
                    collapseDisabled={draft !== null}
                  >
                    <MusicPlayheadContext value={inspectorFrame}>{musicControls}</MusicPlayheadContext>
                  </Inspector>
                </KeyframeNavigationContext.Provider>
              )}
            </DeferredPanel>
          </div>
          <WorkspaceResizer
            className="timeline-resizer"
            label="Resize Timeline panel"
            disabled={draft !== null}
            orientation="horizontal"
            direction={-1}
            value={workspace.sizes.timeline}
            min={200}
            max={Math.max(200, Math.min(520, workspace.viewport.height - 360))}
            defaultValue={defaultTimelineHeight(workspace.viewport.height)}
            onChange={(timelineHeight, persist) => workspace.update({ timelineHeight }, persist)}
          />
          <Timeline
            key={project?.id ?? 'empty'}
            project={project ?? EMPTY_PROJECT}
            assets={assets}
            audioAssets={audioAssets}
            selectedClipId={selectedId}
            selectedClipIds={clipGroup.group}
            onToggleClip={toggleClipSelection}
            onSelectTrackClips={selectTrackClips}
            selectedLayerId={selectedLayerId}
            onSelectLayer={selectLayer}
            selectedMusicId={selectedMusicId}
            onSelectMusic={selectMusic}
            selectedAdjustmentIds={adjustmentGroup.group}
            onSelectAdjustment={selectAdjustment}
            onToggleAdjustment={toggleAdjustmentSelection}
            onMusicBoundary={(leftId) => {
              selectMusic(leftId);
              setMusicBoundary((previous) => ({ leftId, serial: (previous?.serial ?? 0) + 1 }));
            }}
            selectedBoundaryIds={boundaryIds}
            frame={diagnostics?.frame ?? 0}
            onSelect={select}
            onBoundary={(id, click) => {
              clickBoundary(id, click, boundaryIds);
              openInspectorSection('transition');
            }}
            onSelectRange={selectClipRange}
            onSeek={seek}
            onOpenSection={openInspectorSection}
            onPause={() => engine.current?.pause()}
            onEdit={edit}
            onInsert={insert}
            onPreview={previewDraft}
            onError={setError}
            onSplit={split}
            onDelete={remove}
            onDuplicate={duplicate}
            onShowSource={showClipSource}
            onQuickTrim={quickTrim}
            timeRange={timeRange}
            onTimeRange={setTimeRange}
            onCutRange={cutRange}
            onScrub={scrub}
            revealRequest={revealRequest}
            fitRequest={fitRequest}
            draggedMediaIds={draggedMediaIds}
            ranges={ranges}
          />
        </main>
        {workspace.storageError && <output className="workspace-preference-error">{workspace.storageError}</output>}
        <Jobs
          jobs={jobs}
          open={showActivity}
          onOpen={() => {
            setShowActivity(true);
            void refreshActivity();
          }}
          onClose={() => setShowActivity(false)}
          busy={busy}
          error={activityError}
          onRefresh={refreshActivity}
          onOpenAutoEdit={(jobId) => {
            setShowActivity(false);
            void autoEdit.open(jobId);
          }}
          onCancel={async (id) => {
            const result = await act(() => callOperation('cancel_job', { jobId: id }), 'activity');
            if (result.ok) receiveJob(result.value.job);
            return result.ok;
          }}
        />
        <Suspense fallback={<output className="workspace-dialog-loading">Opening controls…</output>}>
          {showProjects && (
            <Projects
              projects={projectList}
              currentId={project?.id ?? null}
              busy={busy}
              error={actionError}
              restoreFocusTo={projectsTrigger}
              onOpen={openProject}
              onCreate={createNewProject}
              onDelete={deleteProject}
              onSaveFile={saveProjectFile}
              onOpenFile={openProjectFile}
              onClose={() => setShowProjects(false)}
            />
          )}
          {showExport && project && (
            <ExportDialog
              project={project}
              jobs={jobs}
              busy={busy}
              error={actionError}
              restoreFocusTo={exportTrigger}
              onExport={exportProject}
              onClose={closeExport}
            />
          )}
          {showHelp && <ShortcutHelp onClose={() => setShowHelp(false)} />}
          {showHandOff && project && (
            <HandOffDialog
              project={project}
              musicName={(id) => audioAssets.find((asset) => asset.id === id)?.name ?? id}
              busy={busy}
              error={actionError}
              blocked={handOffBlocked(saveState, draft !== null)}
              restoreFocusTo={handOffTrigger}
              autoEditJob={autoEdit.job}
              onJobs={(accepted) => {
                accepted.forEach(receiveJob);
                refreshAfterAcceptance();
              }}
              onHandOff={handOff}
              onAutoEdit={autoEdit.start}
              onOpenAutoEdit={(jobId) => {
                setShowHandOff(false);
                void autoEdit.open(jobId);
              }}
              onClose={() => setShowHandOff(false)}
            />
          )}
          {autoEdit.result && project && (
            <AutoEditReportDialog
              result={autoEdit.result}
              job={autoEdit.retryJob}
              busy={busy}
              error={actionError}
              blocked={
                assistant.following
                  ? 'An assistant is editing this project.'
                  : handOffBlocked(saveState, draft !== null)
              }
              restoreFocusTo={autoEditTrigger}
              onTryAgain={() => {
                void autoEdit.tryAgain();
              }}
              onShowClip={(clipId) => {
                autoEdit.closeReport();
                const placed = calculateLayout(project).clips.find((item) => item.clip.id === clipId);
                if (!placed) return;
                select(clipId);
                seek(placed.start);
              }}
              onClose={autoEdit.closeReport}
            />
          )}
          {showCheckpoints && project && (
            <CheckpointsDialog
              projectId={project.id}
              restoreBlocked={
                assistant.following
                  ? 'An assistant is editing this project: take over before restoring a checkpoint.'
                  : null
              }
              busy={busy}
              error={actionError}
              restoreFocusTo={checkpointsTrigger}
              onTake={takeCheckpoint}
              onRestore={restoreCheckpoint}
              onOpenCopy={openCheckpointCopy}
              onClose={() => setShowCheckpoints(false)}
            />
          )}
          {importKind !== null && project && (
            <ImportDialog
              initialKind={importKind}
              busy={busy || connection.state !== 'ready'}
              error={actionError}
              actions={importActions}
              onClose={closeImport}
            />
          )}
          {relinking !== null && (
            <ImportDialog
              initialKind={relinking.target?.kind ?? 'all'}
              busy={busy || connection.state !== 'ready'}
              error={actionError}
              actions={importActions}
              relink={{ target: relinking.target, onRelink: relink, onRelinkFolder: relinkFolder }}
              onClose={() => setRelinking(null)}
            />
          )}
          {showRecovery && (
            <SaveRecovery
              title={project?.title ?? 'Untitled'}
              state={saveState}
              busy={busy}
              error={actionError}
              onDownload={downloadDraft}
              onReload={reloadSaved}
              onClose={() => setShowRecovery(false)}
            />
          )}
        </Suspense>
      </div>
    </KeyframeNavigationContext.Provider>
  );
}
