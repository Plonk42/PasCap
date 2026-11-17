import {
  Fragment,
  memo,
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { applyCommand, type EditCommand } from '../shared/commands.js';
import { COLOR_CONTROLS, NEUTRAL_COLOR, type ScalarColorSetting } from '../shared/color.js';
import { gradeColorAt, type Adjustment } from '../shared/grade.js';
import { activeLayerSetting, hasLayerKeys, isKeyframeFrame } from '../shared/keyframes.js';
import type { ImageAsset } from '../shared/images.js';
import type { MediaAsset } from '../shared/media.js';
import type { ProjectDocument, Transition, VideoClip, VideoLayer } from '../shared/model.js';
import { calculateLayout, transitionOffset, type PlacedClip, type TimelineLayout } from '../shared/timeline.js';
import { ColorCurvesSection, HslRangesSection } from './AdvancedColor.js';
import { adjustmentLabel } from './adjustment-ui.js';
import { TrackAnimationControls } from './AnimationControls.js';
import { AutoAdjust } from './AutoAdjust.js';
import { AutoWhiteBalance } from './AutoWhiteBalance.js';
import { followedBoundary, selectionClick, type SelectionClick } from './boundary-selection.js';
import { ClipSourceRange } from './ClipSourceRange.js';
import { ColorMatchSection } from './ColorMatch.js';
import { COLOR_GROUPS, colorGroupResetCommands, colorResetCommands } from './color-reset.js';
import { DetailSection } from './DetailControls.js';
import { shortName, sourceSeconds } from './display.js';
import { countOf } from './grade-clipboard.js';
import { HelpPopover } from './HelpPopover.js';
import { Icon } from './icons.js';
import {
  InspectorExpansionContext,
  InspectorExpansionControls,
  InspectorSection,
  useInspectorExpansion,
  type InspectorMode,
  type InspectorSectionRequest,
  type InspectorSectionTarget,
} from './InspectorSection.js';
import { ColorKeyframeList } from './ColorKeyframeList.js';
import {
  adjustmentColorOwner,
  clipColorOwner,
  colorTarget,
  displayedColor,
  gradeSeekFrame,
  gradeValuePosition,
  isClipOwner,
  ownerNoun,
  ownerTarget,
  withoutColorSetting,
  type ColorOwner,
} from './color-owner.js';
import { KeyframeNavigationContext, useKeyframeNavigation, type KeyframeNavigation } from './keyframe-navigation.js';
import { KeyframeToggle } from './KeyframeToggle.js';
import { clipStartRestriction } from './layer-actions.js';
import { NumberField } from './NumberField.js';
import { PanelCollapseButton, type SidePanel } from './PanelToggle.js';
import { settingPresentation } from './setting-scope.js';
import { livePreview } from './live-preview.js';
import { LockedCue, RangeSettingControl, ResetButton } from './SettingValueControl.js';
import { TransformSection } from './SpatialControls.js';
import { SpeedControls } from './SpeedControls.js';
import { planTimelineDrop } from './timeline-placement.js';
import type { DraftPreview } from './Timeline.js';
import './ui-controls.css';

export type { InspectorMode } from './InspectorSection.js';

interface Props {
  project: ProjectDocument;
  assets: MediaAsset[];
  /** The registered images of the project's library, which Color → Match can take as references. */
  images?: readonly ImageAsset[];
  selectedClipId: string | null;
  /** Clips selected together (Ctrl/Cmd-click), empty with one; Detail and Color → Match edit them all, a grade only one alone. */
  selectedClipIds?: readonly string[];
  /** The adjustments selected on the timeline; the Color tab edits one selected alone. */
  selectedAdjustmentIds?: readonly string[];
  selectedLayerId: string;
  /** Selected transitions by left clip; the last is primary, and a change applies to all of them. */
  boundaryIds: readonly string[];
  frame: number;
  drafting: boolean;
  section: InspectorMode;
  onSection: (section: InspectorMode) => void;
  sectionRequest?: InspectorSectionRequest | null;
  onSelectBoundaries: (leftIds: readonly string[], extend: boolean) => void;
  /** A click on a transition row; `selected` lists the transitions shown as selected. */
  onBoundaryClick: (leftId: string, click: SelectionClick, selected: readonly string[]) => void;
  onEdit: (command: EditCommand | readonly EditCommand[]) => void;
  children?: ReactNode;
  onPreview: (draft: DraftPreview | null, restoreFrame?: number) => void;
  onSeek: (frame: number) => void;
  onPause: () => void;
  onCollapse: (panel: SidePanel) => void;
  collapseDisabled: boolean;
}

const NO_ADJUSTMENTS: readonly string[] = [];
const NO_CLIPS: readonly string[] = [];
const NO_IMAGES: readonly ImageAsset[] = [];

const INSPECTOR_MODES: readonly { id: InspectorMode; label: string }[] = [
  { id: 'clip', label: 'Clip' },
  { id: 'color', label: 'Color' },
  { id: 'track', label: 'Track' },
  { id: 'audio', label: 'Audio' },
];

const SECTION_TITLES: Record<InspectorSectionTarget, string> = {
  color: 'Color',
  speed: 'Speed',
  transform: 'Transform',
  transition: 'Transitions',
};

/** Bring a section to the top of the Inspector panel, under its pinned rows, then its detail into view. */
function revealInPanel(section: Element, detail: Element | null): void {
  const panel = section.closest<HTMLElement>('.inspector-panel');
  if (!panel) return;
  const pinned = [
    ...panel.querySelectorAll(':scope > .panel-heading, :scope > [role="tabpanel"]:not([hidden]) > .color-target'),
  ].reduce((height, element) => height + element.getBoundingClientRect().height, 0);
  panel.scrollTop += section.getBoundingClientRect().top - panel.getBoundingClientRect().top - pinned;
  const overflow = (detail?.getBoundingClientRect().bottom ?? 0) - panel.getBoundingClientRect().bottom;
  if (overflow > 0) panel.scrollTop += overflow;
}

const TRANSITION_LABEL: Record<Transition['type'], string> = {
  cut: 'Cut',
  'fade-through-black': 'Fade through black',
  'cross-dissolve': 'Cross-dissolve',
  'fade-black-pause': 'Black pause',
};

function transitionTiming(item: Transition): string {
  if (item.type === 'cut') return '';
  return ` · ${sourceSeconds(item.type === 'fade-black-pause' ? item.pause : item.duration)}`;
}

/** Switching type keeps the visible fade length where both types have one. */
function transitionOfType(boundary: Transition, type: Transition['type']): Transition {
  const pair = { leftId: boundary.leftId, rightId: boundary.rightId };
  if (type === 'cut') return { ...pair, type, duration: 0 };
  const span = boundary.type === 'fade-black-pause' ? 2 * boundary.fade : boundary.duration || 30;
  if (type === 'fade-black-pause') return { ...pair, type, fade: Math.ceil(span / 2), pause: 15 };
  return { ...pair, type, duration: type === 'fade-through-black' ? Math.max(2, span) : span };
}

function commandNumberError(
  project: ProjectDocument,
  command: EditCommand | readonly EditCommand[],
  recovery: string,
): string | null {
  try {
    let next = project;
    for (const item of 'type' in command ? [command] : command) next = applyCommand(next, item);
    return null;
  } catch (cause) {
    return `${cause instanceof Error ? cause.message : 'This timing is not valid.'} ${recovery}`;
  }
}

function trackScope(clips: number): string {
  if (clips === 0) return 'Applies to every clip added to this track';
  return clips === 1 ? 'Applies to the clip on this track' : `Applies to all ${clips} clips on this track`;
}

function transitionHasGap(boundary: Transition, layout: TimelineLayout): boolean {
  if (transitionOffset(boundary) !== 0) return false;
  const left = layout.clips.find((item) => item.clip.id === boundary.leftId);
  const right = layout.clips.find((item) => item.clip.id === boundary.rightId);
  return !!left && !!right && left.end !== right.start;
}

/** A timing field's unit and seconds, or Mixed when the selected transitions differ. */
function FieldTiming({ frames, mixed }: Readonly<{ frames: number; mixed: boolean }>) {
  if (!mixed) return <small>frames · {sourceSeconds(frames)}</small>;
  return (
    <small
      className="boundary-mixed"
      title="The selected transitions differ: the field shows the outlined one's value, and a change sets all of them"
    >
      frames · Mixed
    </small>
  );
}

function InspectorTabs({
  id,
  section,
  onSection,
  trailing,
}: Readonly<{ id: string; section: InspectorMode; onSection: Props['onSection']; trailing?: ReactNode }>) {
  const navigate = (event: KeyboardEvent<HTMLButtonElement>, mode: InspectorMode): void => {
    const index = INSPECTOR_MODES.findIndex((item) => item.id === mode);
    let next: number;
    switch (event.key) {
      case 'ArrowLeft':
        next = (index + INSPECTOR_MODES.length - 1) % INSPECTOR_MODES.length;
        break;
      case 'ArrowRight':
        next = (index + 1) % INSPECTOR_MODES.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = INSPECTOR_MODES.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    const target = INSPECTOR_MODES[next]!.id;
    onSection(target);
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-inspector-mode="${target}"]`)?.focus();
  };
  return (
    <div className="panel-heading inspector-tabs">
      <div className="inspector-tab-list" role="tablist" aria-label="Properties sections">
        {INSPECTOR_MODES.map((mode) => (
          <button
            key={mode.id}
            type="button"
            role="tab"
            id={`${id}-${mode.id}-tab`}
            data-inspector-mode={mode.id}
            aria-selected={section === mode.id}
            aria-controls={`${id}-${mode.id}-panel`}
            tabIndex={section === mode.id ? 0 : -1}
            onClick={() => onSection(mode.id)}
            onKeyDown={(event) => navigate(event, mode.id)}
          >
            {mode.label}
          </button>
        ))}
      </div>
      {trailing}
    </div>
  );
}

interface LayerControlProps {
  layer: ColorOwner;
  frame: number;
  resetKey: string;
  disabled: boolean;
  onEdit: Props['onEdit'];
}

function settingState(layer: ColorOwner, setting: ScalarColorSetting, frame: number) {
  const keyed = hasLayerKeys(layer, setting);
  const active = activeLayerSetting(layer, setting, frame);
  return { keyed, active, editable: !keyed || (isKeyframeFrame(frame) && active) };
}

function SettingScope({ scope }: Readonly<{ scope: string }>) {
  return (
    <small className="layer-setting-kind" title={scope}>
      <span className="sr-only">{scope}</span>
    </small>
  );
}

type ColorControlDefinition = (typeof COLOR_CONTROLS)[number];

function ColorControl({
  layer,
  frame,
  resetKey,
  disabled,
  onEdit,
  control,
  value,
  id,
}: Readonly<LayerControlProps & { control: ColorControlDefinition; value: number; id: string }>) {
  const state = settingState(layer, control.key, frame);
  const { scope, hint } = settingPresentation({
    ...state,
    owner: ownerNoun(layer),
    label: control.label,
    frame,
  });
  const command = (nextValue: number): EditCommand =>
    state.keyed
      ? { type: 'layer-key-value', ...ownerTarget(layer), frame, setting: control.key, value: nextValue }
      : { type: 'color', ...colorTarget(layer), color: { ...layer.color, [control.key]: nextValue } };
  const commit = (nextValue: number): void => {
    if (!disabled && state.editable) onEdit(command(nextValue));
  };
  return (
    <div className="color-control layer-keyed-control" data-animated={state.keyed} data-key-at-playhead={state.active}>
      <RangeSettingControl
        setting={control.key}
        id={id}
        value={value}
        disabled={disabled || !state.editable}
        onCommit={commit}
        onDraft={(value) => livePreview(value === null ? null : command(value))}
        compare={withoutColorSetting(layer, control.key)}
        hint={hint}
        scope={<SettingScope scope={scope} />}
        locked={state.keyed && !state.active && <LockedCue />}
        exact={{ resetKey: `${resetKey}:${control.key}:${state.keyed ? 'key' : 'layer'}` }}
        actions={
          <KeyframeToggle
            layer={layer}
            setting={control.key}
            label={control.label}
            frame={frame}
            value={value}
            disabled={disabled}
            onEdit={onEdit}
          />
        }
      />
    </div>
  );
}

function ColorSection({
  project,
  layer,
  frame,
  duration,
  layout,
  assets,
  resetKey,
  disabled,
  onEdit,
  id,
  valueFrame = frame,
  playhead = frame,
}: Readonly<
  LayerControlProps & {
    project: ProjectDocument;
    duration: number;
    layout: TimelineLayout;
    assets: readonly MediaAsset[];
    id: string;
    /** Where the image evaluates the values, when it differs from the frame keyframes are captured at. */
    valueFrame?: number;
    /** The project frame at the playhead, where Auto analyzes a clip grade. */
    playhead?: number;
  }
>) {
  const color = gradeColorAt(layer, frame);
  const clipGrade = isClipOwner(layer);
  const noun = ownerNoun(layer);
  const animated = COLOR_CONTROLS.some((control) => hasLayerKeys(layer, control.key));
  const resetCommands = colorResetCommands(layer, frame);
  const adjusted = COLOR_CONTROLS.filter(
    (control) => color[control.key] !== NEUTRAL_COLOR[control.key] || hasLayerKeys(layer, control.key),
  ).length;
  const canReset = resetCommands.length > 0;
  const resetTitle = animated
    ? `Reset only the enabled settings of this ${noun}’s keyframe at the playhead. Other settings and keyframes stay unchanged.`
    : `Reset this ${noun}’s Color. Keyframes stay unchanged.`;
  const reset = (): void => {
    if (disabled || !canReset) return;
    onEdit(resetCommands);
  };
  const pointAtFrame = layer.keyframes.find((key) => key.frame === frame);
  const occupied = pointAtFrame !== undefined && !pointAtFrame.reset;
  let defaultTitle =
    'Add a default keyframe here: every Color setting returns to its default and holds until its next keyframe. Earlier frames keep their values.';
  if (pointAtFrame?.reset) defaultTitle = 'Remove the default keyframe at the playhead';
  else if (pointAtFrame)
    defaultTitle = 'A keyframe already exists at the playhead; move to another frame for a default keyframe';
  return (
    <InspectorSection
      id="color"
      title="Color"
      icon="color"
      modified={adjusted > 0}
      help={
        <HelpPopover label="Color animation" guide="color-speed-and-keyframes">
          {clipGrade ? (
            <p>
              These settings grade this clip only, before any adjustment; its keyframes stay with its footage when you
              trim or move it.
            </p>
          ) : (
            <p>
              These settings grade every video track within this adjustment’s range, after each clip’s own grade; its
              keyframes move with it.
            </p>
          )}
          <p className="editor-help-tip">
            Tip: hold Original above the preview to see the image without Color; with Shift only clip grades are
            bypassed, with Alt only adjustments.
          </p>
        </HelpPopover>
      }
    >
      <TrackAnimationControls
        label="Color"
        layer={layer}
        frame={frame}
        settings={COLOR_CONTROLS.map((control) => control.key)}
        disabled={disabled}
      >
        <button
          type="button"
          className="text-button"
          disabled={disabled || !canReset}
          aria-label="Reset color"
          title={resetTitle}
          onClick={reset}
        >
          <Icon name="reset" size={13} />
          Reset
        </button>
        <button
          type="button"
          className="icon-button default-keyframe-button"
          disabled={disabled}
          aria-disabled={occupied || undefined}
          aria-pressed={pointAtFrame?.reset === true}
          aria-label={pointAtFrame?.reset ? 'Remove default keyframe' : 'Add default keyframe'}
          title={defaultTitle}
          onClick={() => {
            if (pointAtFrame?.reset) onEdit([{ type: 'layer-key-remove', ...ownerTarget(layer), frame }]);
            else if (!occupied) onEdit([{ type: 'layer-key-set', ...ownerTarget(layer), frame, reset: true }]);
          }}
        >
          <Icon name="default-key" size={16} />
        </button>
        {isClipOwner(layer) && (
          <AutoAdjust
            project={project}
            clipId={layer.gradeClipId}
            layout={layout}
            assets={assets}
            playhead={playhead}
            disabled={disabled}
            onEdit={onEdit}
          />
        )}
      </TrackAnimationControls>
      <div className="color-controls">
        {COLOR_GROUPS.map((group) => (
          <ColorGroup
            key={group.name}
            group={group}
            layer={layer}
            frame={frame}
            valueFrame={valueFrame}
            resetKey={resetKey}
            disabled={disabled}
            onEdit={onEdit}
            id={id}
            afterTint={
              isClipOwner(layer) && (
                <AutoWhiteBalance
                  project={project}
                  clipId={layer.gradeClipId}
                  layout={layout}
                  assets={assets}
                  playhead={playhead}
                  disabled={disabled}
                  onEdit={onEdit}
                />
              )
            }
          />
        ))}
      </div>
      <ColorKeyframeList
        project={project}
        layer={layer}
        frame={frame}
        duration={duration}
        disabled={disabled}
        onEdit={onEdit}
      />
    </InspectorSection>
  );
}

function ColorGroup({
  group,
  layer,
  frame,
  resetKey,
  disabled,
  onEdit,
  id,
  afterTint,
  valueFrame,
}: Readonly<
  LayerControlProps & { group: (typeof COLOR_GROUPS)[number]; id: string; afterTint: ReactNode; valueFrame: number }
>) {
  const color = displayedColor(layer, frame, valueFrame);
  const headingId = `${id}-group-${group.name.toLowerCase()}`;
  const neutral = group.settings.every((setting) => color[setting] === NEUTRAL_COLOR[setting]);
  const commands = colorGroupResetCommands(layer, frame, group.settings);
  let blocked: string | null = null;
  if (disabled) blocked = 'These settings cannot be edited right now.';
  else if (neutral) blocked = 'Already at their default values.';
  else if (commands.length === 0) blocked = 'Add keyframes to edit these settings before resetting them.';
  return (
    <fieldset className="color-group" aria-labelledby={headingId}>
      <legend className="color-group-heading">
        <span id={headingId}>{group.name}</span>
        <ResetButton name={`the ${group.name} group`} blocked={blocked} onReset={() => onEdit(commands)} />
      </legend>
      {group.settings.map((setting) => (
        <Fragment key={setting}>
          <ColorControl
            layer={layer}
            frame={frame}
            resetKey={resetKey}
            disabled={disabled}
            onEdit={onEdit}
            control={COLOR_CONTROLS.find((item) => item.key === setting)!}
            value={color[setting]}
            id={`${id}-${setting}`}
          />
          {setting === 'tint' && afterTint}
        </Fragment>
      ))}
    </fieldset>
  );
}

function SequenceControls({
  project,
  layer,
  assets,
  boundaryIds,
  selectedClipId,
  layout,
  drafting,
  onEdit,
  onSelectBoundaries,
  onBoundaryClick,
  id,
}: Readonly<
  Pick<
    Props,
    | 'project'
    | 'assets'
    | 'boundaryIds'
    | 'selectedClipId'
    | 'drafting'
    | 'onEdit'
    | 'onSelectBoundaries'
    | 'onBoundaryClick'
  > & {
    layer: VideoLayer;
    layout: TimelineLayout;
    id: string;
  }
>) {
  const chosen = layer.transitions.filter((item) => boundaryIds.includes(item.leftId));
  // Without selected transitions, the selected clip's own transition stays open to edit.
  const boundary = chosen.length
    ? (chosen.find((item) => item.leftId === boundaryIds.at(-1)) ?? chosen.at(-1))
    : followedBoundary(layer, selectedClipId);
  const selected = chosen.length || !boundary ? chosen : [boundary];
  const several = selected.length > 1;
  const mixedType = selected.some((item) => item.type !== boundary?.type);
  const trackClips = layout.clips.filter((item) => item.clip.layerId === layer.id);
  const transitionGap = selected.some((item) => transitionHasGap(item, layout));
  const clipName = (clipId: string): string =>
    shortName(assets.find((item) => item.id === project.clips.find((clip) => clip.id === clipId)?.mediaId)?.name ?? '');
  const [keepCutChosen, setKeepCutChosen] = useState(false);
  // Only a Ripple track moves its later clips when an overlap changes.
  const keepCut = layer.ripple && keepCutChosen;
  // Every selected transition gets the same settings.
  const configure = (transition: Transition): EditCommand[] =>
    selected.map((item) => ({
      type: 'transition',
      transition: { ...transition, leftId: item.leftId, rightId: item.rightId },
      keepCut,
    }));
  const setTransition = (transition: Transition): void => onEdit(configure(transition));
  const transitionError = (transition: Transition): string | null =>
    commandNumberError(
      project,
      configure(transition),
      several
        ? 'Shorten these transitions or adjust conflicting fades/placements on this track.'
        : 'Shorten this transition or adjust conflicting fades/placements on this track.',
    );
  const choose = (event: MouseEvent, leftId: string): void =>
    onBoundaryClick(
      leftId,
      selectionClick(event),
      selected.map((item) => item.leftId),
    );
  const allIds = layer.transitions.map((item) => item.leftId);
  // The primary transition stays primary, so its settings stay in view.
  const selectAll = (): void =>
    onSelectBoundaries(
      boundary ? [...allIds.filter((leftId) => leftId !== boundary.leftId), boundary.leftId] : allIds,
      true,
    );
  const resetKey = [
    project.id,
    layer.id,
    ...selected.map((item) => [item.leftId, item.rightId, item.type].join(':')),
  ].join(':');
  return (
    <>
      {layer.transitions.length > 0 && (
        <InspectorSection
          id="transition"
          title="Transitions"
          icon="split"
          badge={layer.transitions.length}
          modified={layer.transitions.some((item) => item.type !== 'cut')}
          help={
            <HelpPopover label="Transition timing" guide="assemble-trim-and-cut">
              <p id={`${id}-transition-help`}>
                A transition blends one clip into the next on this track. Fades and dissolves need the two clips to
                touch, so close any gap or turn Ripple on first.
              </p>
              <p>
                Ctrl-click (Cmd-click) transitions here or on the timeline to select several: a change gives them all
                the same settings.
              </p>
              <p className="editor-help-tip">
                Tip: if a change is refused, check the neighboring fades and transitions.
              </p>
            </HelpPopover>
          }
        >
          <ol className="boundary-list" aria-label={`Transitions on ${layer.name}`}>
            {layer.transitions.map((item) => (
              <li
                key={`${item.leftId}:${item.rightId}`}
                data-selected={selected.includes(item)}
                data-primary={item === boundary}
              >
                <button
                  type="button"
                  className="boundary-choice"
                  aria-pressed={selected.includes(item)}
                  disabled={drafting}
                  title="Ctrl-click to add to the selection, Shift-click to select a range"
                  onClick={(event) => choose(event, item.leftId)}
                >
                  <span>
                    {clipName(item.leftId)} <Icon name="arrow" size={12} /> {clipName(item.rightId)}
                  </span>
                  <small>
                    {TRANSITION_LABEL[item.type]}
                    {transitionTiming(item)}
                  </small>
                </button>
                {item === boundary && (
                  <section className="boundary-inspector" aria-label="Boundary transition">
                    {several && (
                      <p className="boundary-scope">Changes apply to the {selected.length} selected transitions</p>
                    )}
                    <label className="transition-type">
                      <span>Type</span>
                      <select
                        aria-label="Transition type"
                        aria-describedby={transitionGap ? `${id}-transition-gap` : `${id}-transition-help`}
                        disabled={drafting}
                        value={mixedType ? '' : boundary.type}
                        onChange={(event) =>
                          setTransition(transitionOfType(boundary, event.target.value as Transition['type']))
                        }
                      >
                        {mixedType && (
                          <option value="" disabled>
                            Mixed
                          </option>
                        )}
                        <option value="cut">Cut</option>
                        <option value="fade-through-black" disabled={transitionGap}>
                          Fade through black
                        </option>
                        <option value="fade-black-pause" disabled={transitionGap}>
                          Fade through black with pause
                        </option>
                        <option value="cross-dissolve" disabled={transitionGap}>
                          Cross-dissolve
                        </option>
                      </select>
                    </label>
                    {layer.ripple && (
                      <label
                        className="transition-keep-cut"
                        title="A dissolve lengthens both clips by half its overlap, so the change and the later clips stay where they are."
                      >
                        <input
                          type="checkbox"
                          checked={keepCutChosen}
                          disabled={drafting}
                          onChange={(event) => setKeepCutChosen(event.target.checked)}
                        />
                        <span>Keep the cut in place</span>
                      </label>
                    )}
                    {!mixedType && boundary.type === 'fade-black-pause' && (
                      <div className="range-fields">
                        <label>
                          Fade{' '}
                          <FieldTiming
                            frames={boundary.fade}
                            mixed={selected.some((item) => item.type === boundary.type && item.fade !== boundary.fade)}
                          />
                          <NumberField
                            aria-label="Transition fade duration"
                            aria-describedby={`${id}-transition-help`}
                            min={1}
                            max={2_147_483_647}
                            integer
                            step={1}
                            disabled={drafting}
                            value={boundary.fade}
                            resetKey={resetKey}
                            validate={(fade) => transitionError({ ...boundary, fade })}
                            onCommit={(fade) => setTransition({ ...boundary, fade })}
                          />
                        </label>
                        <label>
                          Pause{' '}
                          <FieldTiming
                            frames={boundary.pause}
                            mixed={selected.some(
                              (item) => item.type === boundary.type && item.pause !== boundary.pause,
                            )}
                          />
                          <NumberField
                            aria-label="Transition pause duration"
                            aria-describedby={`${id}-transition-help`}
                            min={1}
                            max={2_147_483_647}
                            integer
                            step={1}
                            disabled={drafting}
                            value={boundary.pause}
                            resetKey={resetKey}
                            validate={(pause) => transitionError({ ...boundary, pause })}
                            onCommit={(pause) => setTransition({ ...boundary, pause })}
                          />
                        </label>
                      </div>
                    )}
                    {!mixedType && (boundary.type === 'fade-through-black' || boundary.type === 'cross-dissolve') && (
                      <div className="range-fields">
                        <label>
                          Duration{' '}
                          <FieldTiming
                            frames={boundary.duration}
                            mixed={selected.some(
                              (item) => item.type === boundary.type && item.duration !== boundary.duration,
                            )}
                          />
                          <NumberField
                            aria-label="Transition duration"
                            aria-describedby={`${id}-transition-help`}
                            min={boundary.type === 'fade-through-black' ? 2 : 1}
                            max={2_147_483_647}
                            integer
                            step={1}
                            disabled={drafting}
                            value={boundary.duration}
                            resetKey={resetKey}
                            validate={(duration) => transitionError({ ...boundary, duration })}
                            onCommit={(duration) => setTransition({ ...boundary, duration })}
                          />
                        </label>
                      </div>
                    )}
                    {transitionGap && (
                      <p className="control-hint" id={`${id}-transition-gap`}>
                        {several ? 'Some of these clips have gaps. Close them' : 'These clips have a gap. Close it'}, or
                        turn on Ripple for this track, before adding a fade or dissolve.
                      </p>
                    )}
                  </section>
                )}
              </li>
            ))}
          </ol>
          {layer.transitions.length > 1 && (
            <div className="boundary-tools">
              <button
                type="button"
                className="text-button"
                disabled={drafting || selected.length === allIds.length}
                onClick={selectAll}
              >
                Select all transitions
              </button>
            </div>
          )}
        </InspectorSection>
      )}
      <InspectorSection
        id="fades"
        title="Fades"
        icon="start"
        modified={layer.openingFade > 0 || layer.closingFade > 0}
        help={
          <HelpPopover label="Fade timing" guide="assemble-trim-and-cut">
            <p id={`${id}-fades-help`}>
              The opening fade darkens the start of this track’s first clip and the closing fade its last clip’s end, in
              timeline frames. 0 disables a fade.
            </p>
            <p className="editor-help-tip">Tip: fades darken this track only, so other tracks stay visible.</p>
          </HelpPopover>
        }
      >
        <section className="edge-fade-settings" aria-label="Sequence fades">
          <div className="range-fields">
            <label>
              Opening <small>frames · {sourceSeconds(layer.openingFade)}</small>
              <NumberField
                aria-label="Opening fade"
                aria-describedby={`${id}-fades-help`}
                min={0}
                max={Math.min(trackClips[0]?.duration ?? 0, 2_147_483_647)}
                integer
                step={1}
                value={layer.openingFade}
                disabled={drafting || !trackClips.length}
                resetKey={`${project.id}:${layer.id}`}
                validate={(opening) =>
                  commandNumberError(
                    project,
                    { type: 'fades', layerId: layer.id, opening, closing: layer.closingFade },
                    'Shorten the opening fade or adjust the first clip’s other fades/transitions.',
                  )
                }
                onCommit={(opening) =>
                  onEdit({ type: 'fades', layerId: layer.id, opening, closing: layer.closingFade })
                }
              />
            </label>
            <label>
              Closing <small>frames · {sourceSeconds(layer.closingFade)}</small>
              <NumberField
                aria-label="Closing fade"
                aria-describedby={`${id}-fades-help`}
                min={0}
                max={Math.min(trackClips.at(-1)?.duration ?? 0, 2_147_483_647)}
                integer
                step={1}
                value={layer.closingFade}
                disabled={drafting || !trackClips.length}
                resetKey={`${project.id}:${layer.id}`}
                validate={(closing) =>
                  commandNumberError(
                    project,
                    { type: 'fades', layerId: layer.id, opening: layer.openingFade, closing },
                    'Shorten the closing fade or adjust the last clip’s other fades/transitions.',
                  )
                }
                onCommit={(closing) =>
                  onEdit({ type: 'fades', layerId: layer.id, opening: layer.openingFade, closing })
                }
              />
            </label>
          </div>
        </section>
      </InspectorSection>
    </>
  );
}

function SourceRangeSection({
  project,
  clip,
  asset,
  frame,
  drafting,
  resetKey,
  id,
  onEdit,
  onPreview,
  onPause,
}: Readonly<
  Pick<Props, 'project' | 'drafting' | 'onEdit' | 'onPreview' | 'onPause' | 'frame'> & {
    clip: VideoClip;
    asset: MediaAsset;
    resetKey: string;
    id: string;
  }
>) {
  const frameCount = asset.metadata.frameCount;
  return (
    <InspectorSection
      id="source"
      title="Range"
      icon="start"
      modified={clip.sourceIn !== 0 || clip.sourceOut !== frameCount}
      help={
        <HelpPopover label="Source timing" guide="assemble-trim-and-cut">
          <p id={`${id}-source-help`}>
            The bar shows the whole recording; drag IN and OUT to keep only the part you want. Type a frame number or
            MM:SS:FF in the fields.
          </p>
          <p className="editor-help-tip">Tip: Restore full recording undoes a trim.</p>
        </HelpPopover>
      }
    >
      <ClipSourceRange
        key={resetKey}
        project={project}
        clip={clip}
        count={frameCount}
        frame={frame}
        disabled={drafting}
        resetKey={resetKey}
        id={id}
        onEdit={onEdit}
        onPreview={onPreview}
        onPause={onPause}
      />
    </InspectorSection>
  );
}

interface ColorTabProps {
  project: ProjectDocument;
  assets: MediaAsset[];
  images: readonly ImageAsset[];
  /** The selected clip, when it is placed. */
  clip: VideoClip | undefined;
  placed: PlacedClip | undefined;
  asset: MediaAsset | undefined;
  clipLabel: string;
  /** "Clip 2 of 3 · Track 1": tells apart clips of one recording. */
  clipPlace: string;
  selectedClipCount: number;
  /** The clips selected together, when several are. */
  selectedClipIds: readonly string[];
  frame: number;
  /** The source frame the selected clip shows at the playhead, or null off the clip. */
  sourceFrame: number | null;
  selectedAdjustmentIds: readonly string[];
  layout: TimelineLayout;
  drafting: boolean;
  resetKey: string;
  id: string;
  onEdit: (command: EditCommand | readonly EditCommand[]) => void;
  onPreview: (draft: DraftPreview | null, restoreFrame?: number) => void;
  onPause: () => void;
  onSeek: (frame: number) => void;
}

/** Why the Color tab edits nothing, with nothing or several clips and adjustments selected; null with one. */
function nothingToEdit(clips: number, adjustments: number): string | null {
  if (!clips && !adjustments)
    return 'Select a clip or an adjustment in the timeline to edit its grade. To grade every track over a stretch, draw an adjustment on the adjustment track.';
  if (clips + adjustments === 1) return null;
  const edit = 'select one to edit its grade. Paste grade sets the same grade on all of them.';
  if (!adjustments) return `${countOf(clips, 'clip')} are selected: ${edit}`;
  if (!clips) return `${countOf(adjustments, 'adjustment')} are selected: ${edit}`;
  return `${countOf(clips, 'clip')} and ${countOf(adjustments, 'adjustment')} are selected: ${edit}`;
}

/** A clip grade's source frame at the playhead, for keyframes, and where the image evaluates it; -1 off the clip. */
function gradeFrames(placed: PlacedClip | undefined, projectFrame: number, sourceFrame: number | null) {
  if (!placed || sourceFrame === null) return { frame: -1, valueFrame: -1 };
  return { frame: sourceFrame, valueFrame: gradeValuePosition(placed, projectFrame) };
}

/** What the selected adjustment grades: every track in its range, or nothing while it is off. */
function AdjustmentScope({ item }: Readonly<{ item: Adjustment }>) {
  if (item.enabled) return 'Every track within this range';
  return <span className="adjustment-off-note">Turned off: grades nothing until turned on</span>;
}

function AdjustmentActions({
  item,
  disabled,
  onEdit,
}: Readonly<{ item: Adjustment; disabled: boolean; onEdit: (command: EditCommand) => void }>) {
  return (
    <>
      <button
        type="button"
        className={`icon-button${item.enabled ? '' : ' adjustment-off'}`}
        disabled={disabled}
        aria-label={item.enabled ? 'Turn off adjustment' : 'Turn on adjustment'}
        title={
          item.enabled
            ? 'Turn off: it stops grading preview and export, keeping its range, Color and keyframes'
            : 'Turn on: it grades preview and export again'
        }
        onClick={() => onEdit({ type: 'adjustment-enable', adjustmentIds: [item.id], enabled: !item.enabled })}
      >
        <Icon name={item.enabled ? 'eye' : 'eye-off'} size={15} />
      </button>
      <button
        type="button"
        className="icon-button"
        disabled={disabled}
        aria-label="Delete adjustment"
        title="Delete this adjustment and its keyframes"
        onClick={() => onEdit({ type: 'adjustment-remove', adjustmentId: item.id })}
      >
        <Icon name="trash" size={15} />
      </button>
    </>
  );
}

/** Color, HSL ranges and Color curves for the selected clip's grade or the selected adjustment. */
function ColorTab(props: Readonly<ColorTabProps>) {
  const { project, clip, placed, asset, drafting, onEdit, onPreview, onPause, onSeek } = props;
  const navigation = useKeyframeNavigation();
  const items = project.adjustments.filter((candidate) => props.selectedAdjustmentIds.includes(candidate.id));
  const item = items.length === 1 ? items[0] : undefined;
  const clipNavigation = useMemo<KeyframeNavigation | null>(
    () =>
      placed
        ? {
            ...navigation,
            inspection: null,
            duration: (asset?.metadata.frameCount ?? placed.clip.sourceOut) + 1,
            frameNoun: 'source frame',
            onSeekKeyframe: (_owner, source) => onSeek(gradeSeekFrame(placed, source)),
          }
        : null,
    [navigation, placed, asset, onSeek],
  );
  const itemNavigation = useMemo<KeyframeNavigation | null>(
    () =>
      item
        ? {
            ...navigation,
            inspection: null,
            duration: item.duration,
            frameNoun: 'frame in adjustment',
            onSeekKeyframe: (_owner, offset) => onSeek(item.start + Math.min(Math.max(offset, 0), item.duration - 1)),
          }
        : null,
    [navigation, item, onSeek],
  );
  const header = (icon: 'video' | 'color', title: string, detail: ReactNode, actions?: ReactNode) => (
    <div className="selected-clip-name inspector-selection color-target">
      <Icon name={icon} size={17} />
      <strong title={title}>{title}</strong>
      <span>{detail}</span>
      {actions}
    </div>
  );
  const empty = nothingToEdit(clip ? Math.max(1, props.selectedClipCount) : 0, items.length);
  let matched: readonly string[] = [];
  if (clip && !items.length) matched = props.selectedClipIds.length ? props.selectedClipIds : [clip.id];
  const match = matched.length > 0 && (
    <ColorMatchSection
      project={project}
      layout={props.layout}
      assets={props.assets}
      images={props.images}
      playhead={props.frame}
      clipIds={matched}
      disabled={drafting}
      onEdit={onEdit}
    />
  );
  if (empty)
    return (
      <>
        {match}
        <div className="inspector-empty">{empty}</div>
      </>
    );
  const clipName = asset ? shortName(asset.name) : 'Unavailable recording';
  let owner: ColorOwner;
  let frame: number;
  let valueFrame: number;
  let ownerNavigation: KeyframeNavigation;
  let title: string;
  if (item) {
    owner = adjustmentColorOwner(item, `adjustment ${adjustmentLabel(item)}`);
    // Keyframes are captured only on the adjustment's own frames.
    frame = props.frame >= item.start && props.frame < item.start + item.duration ? props.frame - item.start : -1;
    valueFrame = frame;
    ownerNavigation = itemNavigation!;
    title = `Adjustment ${adjustmentLabel(item)}`;
  } else {
    owner = clipColorOwner(clip!, `${props.clipLabel} (${clipName})`);
    ({ frame, valueFrame } = gradeFrames(placed, props.frame, props.sourceFrame));
    ownerNavigation = clipNavigation!;
    title = clipName;
  }
  const resetKey = `${props.resetKey}:${owner.id}:${frame}`;
  return (
    <>
      {isClipOwner(owner)
        ? header('video', title, `${props.clipPlace} · this clip only`)
        : header(
            'color',
            title,
            <AdjustmentScope item={item!} />,
            <AdjustmentActions item={item!} disabled={drafting} onEdit={onEdit} />,
          )}
      {match}
      <KeyframeNavigationContext.Provider value={ownerNavigation}>
        <ColorSection
          project={project}
          layer={owner}
          frame={frame}
          duration={ownerNavigation.duration}
          layout={props.layout}
          assets={props.assets}
          resetKey={resetKey}
          disabled={drafting}
          onEdit={onEdit}
          id={props.id}
          valueFrame={valueFrame}
          playhead={props.frame}
        />
      </KeyframeNavigationContext.Provider>
      <HslRangesSection
        key={`hsl:${project.id}:${owner.id}`}
        project={project}
        layer={owner}
        frame={frame}
        disabled={drafting}
        onEdit={onEdit}
        onPause={onPause}
        onPreview={onPreview}
      />
      <ColorCurvesSection
        key={`curves:${project.id}:${owner.id}`}
        project={project}
        layer={owner}
        frame={frame}
        disabled={drafting}
        onEdit={onEdit}
        onPause={onPause}
        onPreview={onPreview}
      />
    </>
  );
}

export const Inspector = memo(InspectorPanel);

function InspectorPanel({
  project,
  assets,
  images = NO_IMAGES,
  selectedClipId,
  selectedClipIds = NO_CLIPS,
  selectedAdjustmentIds = NO_ADJUSTMENTS,
  selectedLayerId,
  boundaryIds,
  frame,
  drafting,
  section,
  onSection,
  sectionRequest,
  onSelectBoundaries,
  onBoundaryClick,
  onEdit,
  onPreview,
  onSeek,
  onPause,
  onCollapse,
  collapseDisabled,
  children,
}: Readonly<Props>) {
  const inspectorId = useId();
  const colorControlId = useId();
  const expansion = useInspectorExpansion();
  const { setOpen } = expansion;
  const layer = project.layers.find((item) => item.id === selectedLayerId);
  const clip = project.clips.find((item) => item.id === selectedClipId && item.layerId === selectedLayerId);
  const detailClips = clip
    ? project.clips.filter((item) => item.id === clip.id || selectedClipIds.includes(item.id))
    : [];
  const asset = assets.find((item) => item.id === clip?.mediaId);
  const layout = calculateLayout(project);
  const placed = layout.clips.find((item) => item.clip.id === clip?.id);
  const trackClips = layout.clips.filter((item) => item.clip.layerId === layer?.id);
  const position = project.clips.findIndex((item) => item.id === clip?.id);
  const trackPosition = trackClips.findIndex((item) => item.clip.id === clip?.id);
  useEffect(() => {
    // A timeline marker or boundary opens the section that edits it, even if it was collapsed.
    if (!sectionRequest) return;
    const { section: target } = sectionRequest;
    setOpen(target, true);
    // Bring the whole section to the top once the tab switch and expansion are laid out, which a busy page can
    // commit several frames later.
    let frameId = 0;
    let frames = 0;
    const reveal = (): void => {
      const title = globalThis.document.querySelector<HTMLElement>(
        `.inspector-panel [aria-label="${SECTION_TITLES[target]} section"]`,
      );
      if (title?.getAttribute('aria-expanded') !== 'true' || !title.checkVisibility()) {
        frames += 1;
        if (frames < 60) frameId = requestAnimationFrame(reveal);
        return;
      }
      const element = title.closest('.inspector-section');
      if (element) revealInPanel(element, element.querySelector('[data-selected="true"]:has(.boundary-inspector)'));
    };
    frameId = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frameId);
  }, [sectionRequest]);
  const sourceFrame =
    placed && frame >= placed.start && frame < placed.end ? placed.retiming.sourceAt(frame - placed.start) : null;
  const inputContext = `${project.id}:${layer?.id}:${clip?.id ?? 'row'}`;
  const startRestriction = clip ? clipStartRestriction(project, clip) : null;
  const startHint = startRestriction ?? undefined;

  return (
    <InspectorExpansionContext value={expansion}>
      <aside className="inspector-panel panel editor-inspector" aria-label="Properties">
        <InspectorTabs
          id={inspectorId}
          section={section}
          onSection={onSection}
          trailing={
            <>
              <InspectorExpansionControls
                expansion={expansion}
                tab={section}
                hidden={(section === 'clip' && !placed) || (section === 'track' && !layer)}
              />
              <PanelCollapseButton panel="inspector" disabled={collapseDisabled} onToggle={onCollapse} />
            </>
          }
        />
        <div
          role="tabpanel"
          id={`${inspectorId}-clip-panel`}
          aria-labelledby={`${inspectorId}-clip-tab`}
          hidden={section !== 'clip'}
        >
          {layer && clip && placed ? (
            <>
              <div className="selected-clip-name inspector-selection">
                <Icon name="video" size={17} />
                <strong title={asset?.name}>{asset ? shortName(asset.name) : 'Unavailable recording'}</strong>
                <span>
                  Clip {trackPosition + 1} of {trackClips.length} · {layer.name}
                </span>
              </div>
              <SpeedControls
                project={project}
                resetKey={project.id}
                helpId={`${colorControlId}-speed-help`}
                clip={clip ?? null}
                frame={frame}
                placedDuration={placed?.duration ?? null}
                disabled={drafting}
                sourceFrame={sourceFrame}
                sourceFrameCount={asset?.metadata.frameCount ?? null}
                onEdit={onEdit}
                onPreview={onPreview}
                onSeek={onSeek}
                onPause={onPause}
              />
              <DetailSection
                key={`detail:${project.id}:${clip.id}`}
                project={project}
                clip={clip}
                clips={detailClips}
                disabled={drafting}
                onEdit={onEdit}
              />
              {asset && (
                <SourceRangeSection
                  project={project}
                  clip={clip}
                  asset={asset}
                  frame={frame}
                  drafting={drafting}
                  resetKey={inputContext}
                  id={colorControlId}
                  onEdit={onEdit}
                  onPreview={onPreview}
                  onPause={onPause}
                />
              )}
              <InspectorSection
                id="layer-opacity"
                title="Placement"
                icon="layers"
                help={
                  <HelpPopover label="Placement timing" guide="assemble-trim-and-cut">
                    <p>
                      Choose the track and timeline start for this clip. With Ripple on, only the first clip's start can
                      be typed; drag the others to reorder.
                    </p>
                    <p className="editor-help-tip">Tip: Opacity is in the Track tab, with Transform.</p>
                  </HelpPopover>
                }
              >
                <section className="layer-inspector" aria-label="Clip placement">
                  {clip && placed && (
                    <>
                      <label className="speed-field">
                        <span>Video track</span>
                        <select
                          aria-label="Clip video track"
                          disabled={drafting}
                          value={clip.layerId}
                          onChange={(event) => {
                            const plan = planTimelineDrop(
                              project,
                              { kind: 'clip', clipId: clip.id, grabFrame: 0 },
                              event.target.value,
                              placed.start,
                              false,
                              0,
                              frame,
                            );
                            if (plan.command) onEdit(plan.command);
                          }}
                        >
                          {project.layers.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="speed-field" title={startHint}>
                        Timeline start frame
                        <NumberField
                          aria-label="Clip timeline start"
                          min={0}
                          max={2_147_483_647}
                          integer
                          step={1}
                          disabled={drafting || startRestriction !== null}
                          value={placed.start}
                          resetKey={inputContext}
                          validate={(start) =>
                            commandNumberError(
                              project,
                              { type: 'place', clipId: clip.id, layerId: clip.layerId, start, index: position },
                              'Adjust this placement or the conflicting clips/transitions.',
                            )
                          }
                          onCommit={(start) =>
                            onEdit({ type: 'place', clipId: clip.id, layerId: clip.layerId, start, index: position })
                          }
                        />
                      </label>
                    </>
                  )}
                </section>
              </InspectorSection>
            </>
          ) : (
            <div className="inspector-empty">
              {layer ? `Select a clip on ${layer.name} to edit it.` : 'Select a clip in the timeline.'}
            </div>
          )}
        </div>
        <div
          role="tabpanel"
          id={`${inspectorId}-color-panel`}
          aria-labelledby={`${inspectorId}-color-tab`}
          hidden={section !== 'color'}
        >
          <ColorTab
            project={project}
            assets={assets}
            images={images}
            clip={clip && placed ? clip : undefined}
            placed={placed}
            asset={asset}
            clipLabel={`clip ${trackPosition + 1}`}
            clipPlace={`Clip ${trackPosition + 1} of ${trackClips.length} · ${layer?.name ?? ''}`}
            selectedClipCount={selectedClipIds.length}
            selectedClipIds={selectedClipIds}
            frame={frame}
            sourceFrame={sourceFrame}
            selectedAdjustmentIds={selectedAdjustmentIds}
            layout={layout}
            drafting={drafting}
            resetKey={inputContext}
            id={colorControlId}
            onEdit={onEdit}
            onPreview={onPreview}
            onPause={onPause}
            onSeek={onSeek}
          />
        </div>
        <div
          role="tabpanel"
          id={`${inspectorId}-track-panel`}
          aria-labelledby={`${inspectorId}-track-tab`}
          hidden={section !== 'track'}
        >
          {layer ? (
            <>
              <div className="selected-clip-name inspector-selection">
                <Icon name="layers" size={17} />
                <strong title={layer.name}>{layer.name}</strong>
                <span>{trackScope(trackClips.length)}</span>
              </div>
              <TransformSection
                project={project}
                layer={layer}
                frame={frame}
                disabled={drafting}
                onEdit={onEdit}
                onSeek={onSeek}
              />
              <SequenceControls
                project={project}
                layer={layer}
                assets={assets}
                boundaryIds={boundaryIds}
                selectedClipId={selectedClipId}
                layout={layout}
                drafting={drafting}
                onEdit={onEdit}
                onSelectBoundaries={onSelectBoundaries}
                onBoundaryClick={onBoundaryClick}
                id={colorControlId}
              />
            </>
          ) : (
            <div className="inspector-empty">Select a video track in the timeline.</div>
          )}
        </div>
        <div
          role="tabpanel"
          id={`${inspectorId}-audio-panel`}
          aria-labelledby={`${inspectorId}-audio-tab`}
          hidden={section !== 'audio'}
        >
          <InspectorSection id="music" title="Music" icon="music" modified={project.music.length > 0}>
            {children}
          </InspectorSection>
        </div>
      </aside>
    </InspectorExpansionContext>
  );
}
