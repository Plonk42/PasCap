# Speed and audio contract

Color belongs to clip grades and adjustments, never to video tracks. Thirteen scalar Color
settings include Temperature/Tint (−2…2 and −1…1, neutral 0),
whose normalized linear gains precede Exposure, and Shadow tint, Tint for the dark tones only.
Positive Temperature warms; positive Tint adds magenta; nonzero settings intentionally color
grays. They
can be keyed independently, which is appearance-only and
never changes timing. See [Temperature and Tint](design/TEMPERATURE_AND_TINT.md).
Static HSL and master/RGB color curves follow scalar grading in each grade and precede
black fades/coverage. They remain active with scalar keyframes, add no animation
channels and are unrelated to speed curves. The Original preview bypasses all Color
without changing retiming, geometry, Opacity or music. Required data/resources:
[HSL_AND_CURVES.md](design/HSL_AND_CURVES.md). The keyable HDR look and Local contrast are
likewise appearance-only; see [detail filters](design/DETAIL_FILTERS.md#hdr-look).

## Clip speed

Speed belongs only to the clip and is positive, **0.1×–8×**. The project
requires each clip's `speed` to be `{ mode: 'constant', rate }` or
`{ mode: 'curve', keyframes }`; there is no track Speed setting, ramp mode or
project-wide speed field. A clip's duration and sampled frames depend only on its
own speed, source range and recording rate, never on its track, start, Ripple position or other
clips: moving it to another track or time never changes its duration.

### Recording frame rates

Recordings are accepted at a constant `SOURCE_FRAME_RATES` rate: 24000/1001, 24, 25, 30000/1001, 30,
48000/1001, 48, 50, 60000/1001 or 60 fps (`src/shared/timing.ts`); the probe rejects others, and variable
rates, naming the rate found. Source frame $n$ is presented at $n / R_s$, verified packet by packet like
the project rate. The project stays at $R_p$ = 30000/1001 and stores the rate of each recording in its bin
that differs from it in `videoRates` (no entry: $R_p$), checked against the registry on every save.

Speed is relative to real time: at rate $r$ a clip advances $r \cdot k$ recording frames per project frame,
with $k = R_s / R_p$ (`sourceFramesPerProjectFrame`, exactly 1 at $R_p$). Every formula below divides by
$k$ once more, so a constant clip lasts $\max(1,\operatorname{round}(\text{sourceFrames}/(\text{rate}\cdot k)))$
and a curve $\max(1,\operatorname{round}(T/k))$; positions stay normalized to that duration. At 1× a
30 fps recording skips one frame in about 1001, a 60 fps one shows every other frame (0.5× shows them all)
and a 23.976 fps one repeats one frame in four. Kept ranges, clip ranges, speed and grade keyframes, damage
and motion analysis stay in recording frames. Proxies keep the recording's timestamps (MP4 timescale
30000 for whole rates, the numerator otherwise), and every decode seeks originals and proxies at $R_s$.
Source preview timecodes count the recording's nominal frames per second.

### Constant speed

A constant-rate clip has duration
$\max(1,\operatorname{round}(\text{sourceFrames}/\text{rate}))$. Its effective
playback rate uses `sourceFrames / outputFrames` to distribute duration rounding.

### Custom curve: source-frame keyframes

A curve requires **1–256** keyframes `{ frame, rate, interpolation }`: unique ascending
integer original-source frames, rates **0.1–8**, and hold/linear/ease-in/ease-out/smooth
easing toward the next keyframe. First/last rates hold outside their interval, so a
single keyframe holds its rate across the whole clip. A keyframe
at the original's exclusive OUT is a valid boundary anchor, but none may exceed
the registered original; keyframes outside the current trim remain stored.

Timing integrates $dt=ds/r(s)$ on intervals split at **every keyframe**, including
one-source-frame holds in long recordings. Hold/constant intervals and linear
rate ramps have closed-form integrals/inverses. Eased intervals use bounded
16-point Gauss–Legendre quadrature with dimensionless tolerance $10^{-12}$ and
maximum subdivision depth 14; inverse queries use bounded binary search. Storage
is proportional to keyframes, not source or output duration.

Only the final output duration is rounded, once, to at least one integer frame;
its clock is normalized once to that duration, and mapped source positions are
floored within source IN/OUT (OUT exclusive). Slow motion repeats recorded frames
and fast motion drops them; no optical-flow frames are generated. Native decode
still checks every selected original frame, even when output sampling skips it.

Clip curves belong to **one clip**. Trims, moves (including to another track),
splits and marked cuts retain original-source anchors, including off-trim and
original exclusive-OUT keyframes; split/cut/duplicate pieces receive independent
deep copies. Every retained piece compiles/rounds its own duration once, so a split
can change the total by one frame. There is no optional fallback or data migration;
a mode/preset change is a deliberate editing command, not a conversion on load.

Presets **Flat, Ramp up, Ramp down, Accelerate, Decelerate, Slow center and Fast
center** deliberately replace the clip's keyframes with Smooth-eased keyframes spread
evenly across the selected source range. Ramp up and Ramp down place two keyframes
at source IN and OUT: 0.5×→2× and 2×→0.5×. Choosing **Custom curve** for a constant
clip creates a flat curve at its rate; choosing **Constant speed** returns to
constant 1×. Removing the last keyframe keeps its rate as constant speed. Keyframes
remain ordinary editable data, not hidden saved preset IDs.

### Reverse

Reverse is a playback **direction**, not a negative rate
([#171](https://github.com/Plonk42/PasCap/issues/171)). Every clip requires a boolean
`reverse`; new clips are `false`. A reversed clip plays its selected range from its
last included frame (source OUT − 1) back to source IN, with exactly the same
duration as the forward clip. The retiming map mirrors the forward map in output
time: with forward continuous position $P(t)$, the reversed position at output frame
$f$ is $P(d-f)$ and it shows source frame $\lceil P(d-f)\rceil-1$, clamped to IN/OUT.
Speed keyframes therefore stay anchored to the same original footage: a 0.25× moment
lasts as long reversed, just earlier or later in the clip. At constant speed this is
the exact source mirror $\text{IN}+\text{OUT}-1-\text{forward}(f)$. Presets and the
curve graph keep their source-frame order; Clip → Range keeps editing source IN/OUT.

Timeline edits act on the clip as displayed. The left trim handle and **Trim start**
(Q) trim source OUT, the right handle and **Trim end** (W) trim source IN; Ripple-off
left trims still keep the timeline OUT, recovering footage after source OUT. Split
keeps the frame at the playhead as the first image of the right piece; split and cut
pieces are all reversed, the left piece holding the higher source frames. Duplicate
and Move to new track copy the flag. Toggling Reverse never moves or resizes the clip
and is one Undo step. The clip grade keeps its keyframes on their source frames, so they play
backwards with the footage; adjustments, Transform (Opacity included) and their keyframes stay in
project time. Music has no reverse and source-video audio stays disabled.

Preview decodes reversed clips GOP by GOP ([decoding](design/WEBCODECS_PREVIEW.md#reversed-lanes)).
Native export decodes the original in serial chunks from OUT down to IN: each chunk
decoder seeks exactly (originals have verified PTS $n/\text{fps}$ from 0), trims its
frames and reverses them with FFmpeg's `reverse` filter, which holds at most
`floor(256 MiB / output RGB frame)` frames (10 at UHD, 97 at 720p). Node keeps its
single raw frame; one original decoder runs at a time, so the reader/encoder/child
bounds, lossless intermediates and scratch are unchanged. Decoding cost grows with
the original's GOP length, since each chunk decodes from its preceding keyframe.

### Placement, preview and native parity

`calculateLayout()` places each clip with its own compiled **`PlacedClip.retiming`**,
the single authoritative map for layout, UI, preview seeking, decoder rates, inverse
queries, native original retiming/span checks and storage planning, in static and
composited export alike. Native output requires a monotonic (descending when reversed),
integer, in-range `sourceAt` result and exact frame counts; a malformed supplied
map is rejected rather than falling back to a clip's stored speed.

Transform, Opacity included, is video track-owned: its pose evaluates at absolute project
time and applies to every source on the track, independently of clip speed, while
`sourceAt` identifies the integer recorded image. A held slow-motion image can
therefore move with an animated pose without optical flow. Trim/move/split/cut/
duplicate never copy or shift Transform; a clip moved to another track adopts that
track's Transform. Transform edits are appearance-only and do not change speed,
placement or duration. See [track Transform](design/SPATIAL_TRANSFORMS.md).

Adjustment and Transform parameters, Opacity included, are sampled at **absolute project
time**, not at the retimed source frame: a held source image can receive a different
adjustment or pose on the next project frame. A clip grade is sampled at the clip's continuous
source position through its retiming (one frame lower when reversed, so a keyframe applies fully
as its image appears): in slow motion it eases between keyframes even on a held image. Native
LUT generation and preview redraw both follow these rules. Every source uses its track's
Transform `opacity` in 0–1, initially 1 on new tracks, unless Transform keyframes key Opacity;
both dissolve sources use it, and there is no saved `clip.opacity`.
With graded RGB $G_i$, black-fade brightness $b_i$, evaluated Opacity $o_i$ and
dissolve weight $w_i$ and spatial pixel coverage $m_i$, each track forms one group
with $C = \sum_i G_i b_i o_i w_i m_i$ and $A = \sum_i o_i w_i m_i$. Source-over is
$\mathrm{result} = C + \mathrm{lower}(1 - A)$, with no track multiplier; black fades
change RGB without reducing coverage. Any adjustment, keyed or advanced clip grade or
Shadows/Highlights/HDR/Local contrast requires the composited export path; so do Opacity
below 1, any nonneutral track Transform base or Transform
keyframe (even neutral keyframes) and any clip [detail filter](design/DETAIL_FILTERS.md). Exact
neutral geometry retains opaque black letterboxing after grading, whatever the Opacity;
nonneutral uncovered pixels reveal lower footage. The static chunk
plan cannot silently omit these edits.
Opacity is composition coverage, not part of the SDR RGB grade.
Its native slider/exact `NumberField` is the ninth setting of **Track → Transform**, after
Rotation, with its own blue triangle (**Keyframe Opacity**) and per-setting Previous/Next
buttons. Main and stored sliders/exact fields use **0–100%**,
neutral **100%**; the Transform base and keyframe values stay **0–1**.
Without Opacity keyframes it edits the Transform base, even on
an empty track. With keyframes, a setting not keyed at the real playhead is read-only
until captured with its triangle; sliders never create keyframes. **Placement** contains placement only; Track options
contains rename, Ripple, ordering and deletion, with visibility separate.

Each track's **Ripple** setting governs placement. While on (the new-track default),
clips continuously sequence from the first anchor, subtracting dissolve overlaps;
a speed edit that changes a clip's duration re-sequences its suffix, and commands
persist these actual starts. Enabling Ripple closes gaps in one Undo step while retaining the
first current start; turning it off captures actual placements. While off, starts
stay independent and duration edits never move unrelated clips. Other tracks,
music, Transform keyframes and adjustments stay put. Transition/fade durations remain **output**
frames on their own track. Invalid fade/transition regions, arbitrary same-track
overlap or triple overlap reject the entire edit, including a rate, keyframe-frame or
easing change, and never shorten transitions to make it fit. Grade and Transform keyframes
are appearance-only: moving or editing them never retimes a clip.

Moving ghosts and commits use the clip's own duration, which its destination never
changes. Left handle/keyboard trims with Ripple off retain timeline OUT; restoring IN
is limited so the start never precedes project frame 0. **Clip → Range**
text fields, bar handles and **Restore full recording** use ordinary source-range trim:
retain the start in either mode and re-sequence the Ripple suffix normally, not
the timeline left handle's retained-OUT rule. Ripple-on timeline left trims keep their sequence
start and recompile the suffix. Only the first anchor supports numeric start/nudge
while on; later clips expose the reason to turn Ripple off or drag to reorder.
Trim/move/split/duplicate keep each clip grade's keyframes on their source frames and never shift
Transform keyframes or adjustments; each
split piece rounds its own duration, so exact total duration is
not guaranteed. Originals and full proxies remain unchanged.

### Editing speed

Playback rates use the shared native slider plus an adjacent exact `NumberField`,
bounded to **0.1×–8×**: the main **Speed ×** row and a selected curve keyframe's rate.
Modes, presets and the curve graph remain
separate controls. Pointer sliding changes only a transient local value draft (only Color, HSL and Transform sliders, Opacity included, also preview it in the image); release applies one validated document edit and updates the image. Escape, pointer cancellation, lost capture or window blur restores the starting value without save/history. Each keyboard slider adjustment is an individual validated edit.
Numeric entry retains full precision, applies on Enter/blur and restores on Escape;
invalid drafts remain editable without clamping or rounding.

**Clip → Speed** follows the Color/Transform pattern, with no Animate toggle or
stored preference. While expanded, its keyframe line shows **N keyframes**, one
native **Previous/Next** pair and **Reset** (constant 1×, removing the keyframes);
the line is hidden while collapsed. Below it come the source → output duration
overview, the **Speed mode** select (**Constant speed / Custom curve**), the native
**Reverse** checkbox (one Undo step; the section badge then shows ◂), the
constant **0.25×–4×** presets (constant mode only) and the main **Speed ×** row; in
curve mode that row sits between the curve presets and the graph, whose axis notes
**◂ backwards** for a reversed clip. Reset leaves the direction unchanged.

Previous/Next visits **all retained clip speed keyframes** in timeline order (higher
source frames first when reversed), including off-trim
keyframes and the original exclusive OUT, previewing the nearest mapped image
through authoritative `PlacedClip.retiming`: off-trim keyframes use the first/last
available output image, and original OUT never requests an out-of-range image.
A clip-local stored-source cursor, independent of the Transform cursor, advances through
successive keyframes even
when several preview the same image. Stored source time stays distinct from the
actual displayed source frame. Navigation is editor-only, preserving the Properties panel
tab/focus without an edit, history or save. Speed has a single setting, so this
pair is its only keyframe navigation: unlike Color and Transform, whose settings
share keyframes, there are no second per-setting arrows beside its diamond.

In the **Speed ×** row, double-clicking the name resets the editable rate to 1×.
The capture circle **Keyframe Speed** (○ hollow / ● filled, `aria-pressed`, salmon like
the timeline speed markers)
captures the rate at the **actually displayed source frame** with Linear easing
(a constant clip becomes a one-keyframe curve), or removes the keyframe there;
removing the last keyframe keeps its rate as constant speed. A capture retimes the
clip, so preview then seeks to the new keyframe's mapped image. Capture never uses
an inspected stored time. The slider/exact field (**Clip speed rate**) edits the
constant rate in constant mode. In curve mode it is read-only, dimmed with the lock
cue **Add a keyframe ○ to edit**, unless a keyframe exists at the displayed source
frame; it then edits that keyframe's rate and preview follows the keyframe.
Sliders never create keyframes. Each accepted edit is one Undo step; timing
conflicts remain inline errors.

Clip grade and adjustment keyframes contain only Color settings, and track
Transform keyframes only pose settings and Opacity; none affects speed or duration. Storing or
moving one outside the footage or the duration does not extend the
sequence; actual clip retiming or a music clip's OUT can change project duration.
Details: [LAYERS_AND_KEYFRAMES.md](LAYERS_AND_KEYFRAMES.md).

### Precise clip-curve editor

With a clip selected, open **Clip → Speed** and choose **Custom curve**, or capture a
keyframe with the diamond. The curve editor shows the presets above, then the
**Speed ×** row and the graph:
source time horizontally and a logarithmic **0.1×–8×** speed axis
vertically. A vertical line identifies the actually displayed source frame. Click
the background or a keyframe to preview. The original exclusive-OUT keyframe previews the last
output frame, never an invented source frame. Source navigation compares the
two adjacent mapped outputs, showing the exact source image when available or
the closest rendered image when fast playback skips it; the stored keyframe stays
at its requested source frame. The keyframe line's navigation and the native
**Selected clip speed keyframe** selector reach all retained clip source keyframes,
including off-trim and original-OUT keyframes, through the independent stored-source
cursor above, not the clamped preview frame as a substitute for stored source time.
The trash beside the selector, **Delete clip speed keyframe**, removes the selected
keyframe; deleting the last one returns the clip to constant speed at its rate.

**Source frame / Speed × / Easing** provide exact editing: source frame
uses a native integer `NumberField`; Speed × pairs a slider with an exact field.
Numeric fields retain full entered decimal precision and commit on Enter/blur; invalid collisions,
out-of-original positions and timing conflicts retain the draft with inline
errors. They do not automatically seek. Escape restores the field. Easing belongs
to the left keyframe; the last rate holds without a next interval.
Custom clip-speed, Color and Transform keyframe selectors all visibly read
**Easing**, retaining contextual accessible names such as **Clip keyframe easing N**.
Clip-speed and Color keyframe selectors retain
the same compact selected-shape graph and accessible description. It illustrates
the existing progress function, not a new rate or interpolation rule.
Selection remains native and commits once, with one Undo step.

Graph-keyframe dragging is separate from the release-only value slider. Drag a keyframe
horizontally to change its integer source frame and vertically to change its speed,
quantized to **0.001×** for pointer movement only. Capture-relative
geometry does not drift as duration changes. Valid drafts preview the complete
new layout while retaining the displayed original source position, but do not
enter committed history/autosave. Valid release is **one Undo**. Red collision/
fade/overlap feedback rejects the entire release, not just the last invalid
movement; no merge, transition shortening or last-valid commit occurs.
Escape, pointer cancellation, lost capture and window blur restore the original
preview/document. Other edit/navigation gestures are disabled during capture.

Focused keyframe Left/Right changes one source frame (Shift ten), Up/Down changes
0.01× (Shift 0.1×) while retaining the entered decimal precision, Enter previews it,
and Delete removes it; removing the last keyframe keeps its rate as constant speed.
These controls isolate timeline shortcuts; the source frame field
remains reachable if a keyframe moves outside the visible trim. New keyframes select
themselves. The keyframe line's Reset returns this clip to constant 1× without
changing its grade, Transform keyframes or other clips.

### Timeline clip-speed markers

Inside each clip rectangle, custom-speed source keyframes appear as boxed salmon
**●** markers, in one lane with the clip grade's boxed amber **◆** markers and distinct from the
boxed blue **▼** track Transform markers at the top of
the track row; each title lists the keyframe's rate. Positions follow authoritative retiming: each marker
sits on the output frame showing its source image, where a click puts the playhead. Off-trim keyframes are
omitted. Exclusive OUT has a boundary marker that seeks the final available frame.
A reversed clip mirrors these positions: OUT is its left boundary, seeking its first
frame, and source IN sits on its last frame.
Click, Enter or Space selects the clip, seeks its nearest mapped image and opens
Clip → Speed; a click edits nothing.

Speed keyframes slide like the other timeline keyframe markers, through the shared
`useKeyframeSlide`/`KeyframeMarkers`. Drag horizontally: after a 3-pixel threshold,
capture-relative output-frame travel maps through the captured placed retiming to
an original source frame, snapping to boundaries and the playhead (Alt bypasses;
snapping to the clip end lands on exclusive OUT for a forward clip). Or press ←/→ for one source frame
(Shift ten), along the timeline: on a reversed clip → moves to a lower source frame. Drafts preview without history/save, the preview following the dragged
keyframe. A valid release is one `speed` command and one Undo step. Moving a speed
keyframe retimes the clip, so its duration and Ripple suffix can change;
overlap/fade/transition conflicts reject the release. Escape, pointer cancellation,
lost capture, window blur, an occupied frame or a frame outside the original
restores. Keyboard handling is isolated from timeline shortcuts. These markers are
distinct from project-time Transform markers and from the editable source-speed
graph. Stored navigation still reaches all retained off-trim/original-OUT keyframes
through the clip-local cursor; neither navigation nor inspection supplies a fake
frame for main capture.

## Music

Projects require `music`, an array of **0–8 independent music tracks**; `[]` means no
music. Like a video track, a music track owns its gain, Ripple, opening/closing fades and
**1–8 clips** joined by transitions (Cut, Crossfade, Fade through silence or Fade through silence with pause). Each clip
requires `mediaId`, `sourceIn`, `sourceOut`, `start`, `duration` and `loop`; track and clip
IDs are unique together. Several clips can use the same registered recording without
sharing edits. A missing array/ID, null/singular music, unknown fields or duplicate IDs
are errors, never defaulted. Projects saved before music tracks held clips open with each
music track as a track of one clip that plays the same. Detailed bounds and pending
acceptance are in [MULTIPLE_MUSIC.md](design/MULTIPLE_MUSIC.md).

Music is imported like video, through the shared **Import media** dialog: **Import** in
the Media panel, or **Import music** beside **Add music track** in **Audio → Music**,
which opens it showing only music. Check one or more recordings inside a configured
`PASCAP_MEDIA_ROOTS` location (or double-click one), then **Import**; **Other location**
imports a typed path outside those locations. Location/folder navigation, filter,
Refresh and Cancel are metadata-only; they never import or alter the project. Both
media kinds share the service user's Videos default; `[]` disables browsing, not
deliberate typed paths. Each music recording is registered on its own, serially.
WAV, MP3, M4A, AAC, FLAC, OGG, OPUS, AIFF, AIF and WMA extensions are discovery
candidates, not proof of supported contents. The existing probe is authoritative.
An accepted import adds only the importing project's audio-bin membership and returns
its preparation job; choosing/placing music is still a separate action. Failed or
uncertain registration keeps the dialog open with the failed selection and error intact
and no automatic retry; check Activity/project state before repeating it. Originals are
never uploaded or copied.

Reimporting an unchanged source at the same absolute path reuses its music entry.
Importing a different location creates a **new music entry**, even when a move or
hard link retains the original filesystem identity. The selected file is verified
at its own path; an older entry's missing path does not block that new import.
Existing entries and project references are not reassociated or removed. Add the
new entry with **Add music track** for deliberate placement; it prepares its own PCM
cache, and originals and old caches remain untouched. To move music without losing
its music tracks or cache, use **Relink** on the **Original missing** file instead: it
requires a full-content match ([relinking](design/SOURCE_RELINK.md)).

Standalone music import requires exactly one audio stream and no video footage.
Embedded cover artwork explicitly marked as an attached picture is accepted and
ignored during audio-only playback preparation; video soundtracks remain rejected.
Original files are referenced in place and are never stripped or rewritten.

**Music track** selects a track. **Add music track** lists this project's ready music
files and creates an independent music track holding one clip of the chosen one, up to
eight. **+ Clip** (**Add music clip**) appends a clip of a ready file after the selected
track's last clip, up to eight; **Clip** selects one, and **Delete selected music clip**
removes it (a track keeps at least one clip). Dragging a ready file from Media's
**Music** list onto a music track adds a clip there at the drop frame, or starts a track
when dropped on the empty music area. **Recording** only changes the selected clip's
source. The trash beside **Music track** (**Delete selected music track**) removes that
track and its clips. Import never implicitly places music. Selection is editor-only;
edits, recording changes and removal leave other music tracks, video tracks, keyframes,
adjustments and bin membership untouched. Each music track and clip retains independent
drafts; selection never applies one's text to another. Each accepted add/edit/remove or
completed gesture is one Undo step; invalid or canceled gestures restore atomically
without a committed edit/history/save.

Every clip has explicit source IN/OUT, timeline start/duration and loop flag; its track
has gain dB, Ripple and fade in/out. A non-looping duration cannot exceed its selected
source range; looping repeats **only that range**. Source OUT must fit the registered
original and exceed IN; the fades a clip receives must fit its duration. Timeline OUT
must fit 0–2,147,483,647; overflow rejects the edit rather than shortening it.

A track's **Transitions** list one boundary per pair of adjacent clips, also reached
from the boundary button on the timeline: **Cut** (the next clip starts at or after the
previous OUT; a gap is allowed without Ripple), **Crossfade** (the clips overlap by its
duration, one fading out while the other fades in, both linearly) or **Fade through
silence** (the clips touch; the first fades out, then the second fades in) or **Fade through silence with pause** (a **Fade** length for each clip with a silent **Pause** between them: the second clip starts that many frames after the first one's OUT). With
**Ripple** on, clips play one after another from the first clip's start and later clips'
starts are not editable; with it off each clip keeps its start, and choosing or lengthening a crossfade or pause moves only the clip after it. A
transition that does not fit is refused, never shortened.

Project duration is **max(all retimed video clip OUTs, every music clip start + duration)**,
including hidden video placements. Music can extend it. Each video closing fade
ends inside its last clip at that clip's OUT, then no active video means **opaque
black**, never a held last image. Music continues and fades at each music clip's
own OUT. Music-only preview is naturally black; export requires at least one video
clip. A music tail uses composited export through full project duration.

Gain dB pairs a bounded native slider with an exact `NumberField`, using the same
local-draft/release-only gesture and full-precision numeric entry as playback rates.
Source IN/OUT, timeline start, duration and fades retain exact native numeric fields
with their existing units and timecode feedback, not arbitrary timing sliders.
Loop stays a checkbox.

Each music clip's linear amplitude envelope is its track's `10^(gainDb/20)` multiplied by
`offset/fadeIn` within its fade in and `(duration-offset)/fadeOut` within its fade out:
the track's fades on its first and last clips, a transition's fades between clips. A
zero fade is absent. Outside its placement the clip contributes
silence. Sum all active sources linearly **after per-clip gain/fades**, then
hard-clamp to **[−1, 1] once after the complete sum**, separately for each channel.
Never clamp a source or intermediate sum: opposite-polarity contributions must
remain able to cancel. No normalization, ducking, effects or hidden gain compensation.
Source-video audio stays disabled; clip speed, grades, adjustments and Opacity are unchanged.

The preview streams **PCM16 48 kHz stereo** in exact bounded HTTP byte ranges into
one mixed stereo queue and **one AudioContext/AudioWorklet**, not per-track
queues/worklets, a media-element clock or whole-file buffers. Read and accumulate
sources serially into one output block, then clamp once and transfer that mixed
block. One dedicated reader worker performs these range reads, conversion and
mixing: the worklet returns credits to it and receives refill blocks directly, so
long preview-rendering tasks on the editor thread cannot delay refills. The editor
thread keeps epoch start/stop, startup prefill handoff and receipt validation.
The rendering thread owns consecutive mixed samples and their context-frame
receipts. Its first real rendered mixed sample supplies the clock origin; video starts
only once the output device reaches that origin. Project time follows the audio
output timestamp, not graph processing ahead of the speakers.
Elapsed rendering before acknowledgment is retained.
Consumption receipts independently check the unchanged one-project-frame drift
bound. Actual processor failures, range errors and empty-queue underruns remain
explicit; a source underrun freezes consumption instead of inventing successful
silence. Pause, seek, cancellation and disposal invalidate their complete epoch,
pending reads and late receipts; an obsolete completion cannot resume playback.
Video uses integer project frames and exact decoded source frames
([WebCodecs preview decoding](design/WEBCODECS_PREVIEW.md)). Music does not wait
for video: a late decoder holds the previous image while the audio clock continues,
and skips frames the clock has passed. Only a failed music synchronization restarts
music, after the required decoded frames are ready again.
A music file shown in **Source preview** plays through its own instance of this same
streaming output (its own AudioContext, worklet and reader worker, created on first play),
as a single source of the played range at its own source frames with neutral gain and no
fades; its position is that output's clock, and an underrun restarts it there. It never
plays together with the timeline: starting either pauses the other. It changes nothing in
the project, the mix or export ([music in Source preview](WORKSPACE_AND_RECOVERY.md#music-in-source-preview)).
Placement, source IN/OUT, duration and loop boundaries use independently rounded
integer 48 kHz sample positions, matching native audio placement. Selected-range
wraps are filled into consecutive mixed blocks without a music restart; valid placement
silence is distinct from an underrun. Gain/fades are applied to each source's streamed
samples before mixing. **Four** 16,384-sample stereo Float32 queue/transfer blocks
retain at most **512 KiB total**, not per track, plus shared bounded **64 KiB**
range/short-selection scratch, one **128 KiB conversion workspace** and one
**128 KiB mixed-output workspace**. Receipts have one unacknowledged message and
reads are serial/credit-controlled. There are no duration-sized silence buffers
or per-track queues. Audio-buffer bounds do not scale with song/project duration
or track count; music metadata is bounded by eight tracks of eight clips.
Missing active-source data is an explicit failure, never an omitted clip or
successful silence. Pause/seek/edit/cancellation invalidate the whole mix epoch.
Target-browser long-run A/V/audio behavior still needs
qualification; synthetic music regressions are not full Firefox qualification.
Short loop selections are reused only within one block; each refill still performs
a fresh guarded range read, rather than reading originals again for every wrap.
Startup/prefill has a ten-second operation deadline; a blocked module, missing
output acknowledgment or failed range cannot remain busy indefinitely.

Preparation uses the existing one-heavy-job worker and writes only the versioned
`pcm16-48k-stereo-mono-unity-v3` cache (about 11.52 MB per minute). Earlier AAC
preview caches remain unchanged but are not current playback input. Missing current
PCM caches appear as an explicit **Prepare** action on the file in Media → Music;
startup/library reads never prepare, rewrite or delete them. Prepare deliberately
to create the current cache, retaining originals and older generated files. Project
documents follow the current schema; the music registry is version 2 and the video registry version 3 (`music.json`,
`videos.json`, with full-content checksums), while video-proxy and PCM cache formats
are unchanged. Native export
still reads original audio, not the preview transport.

Native mixing decodes **one original at a time** to exact selected **48 kHz stereo
s16 PCM**, then serially places/loops/envelopes it and pairwise-sums with the previous
**Float64 stereo accumulator**. The next full-project accumulator preserves amplitudes
outside −1–1: no intermediate clipping/normalization. At most **two intermediate
audio inputs**, **one native audio child per pass** and **three audio scratch files**
(selected PCM + old/new accumulators) coexist; consumed inputs are deleted before
the next music clip. One final mixed input is hard-clamped once before **48 kHz AAC**.
Audio silence/padding/sample count follows **full project duration**, including
black music tails, not the last video OUT. Existing video buffer/child/LUT bounds
remain unchanged.

Advisory audio disk planning is **maximum selected s16 PCM size + two full-project
Float64 stereo timelines**, not the sum of all originals or loop repetitions.
It is duration-dependent, not a fixed-GB guarantee; see
[export storage](UX_HARDENING.md#issue-3-export-storage-and-recovery). Failure or
cancellation cleans only owned scratch/partials and preserves completed outputs.

### Music analysis

Once music is ready, a **Music analysis** background job (after every other queued job,
like camera motion analysis) finds its tempo, beats, downbeats, hits, loudness, tone,
key, swells, silences and sections. It runs on one worker thread, streaming the PCM cache in 1 MiB blocks as a
mono float mix (never the whole file): 2,048-sample Hann windows every 480 samples
(10 ms), 40 mel bands from 30 Hz to 16 kHz, a spectral-flux onset envelope, tempo from
its autocorrelation (50–220 BPM; the fastest strong periodicity, with a mild prior around
120 BPM), dynamic-programming beat tracking refined to the strongest onset within ±20 ms,
downbeats, loudness per 100 ms, sections at least 8 s long from the novelty of 1 s
band-level and pitch-class averages (**quiet**, **build**, **peak**, **release** from their
loudness and its change), and hits (below).

Beats and hits answer different questions. The **beats** are the pulse a listener taps along
to: a regular grid inferred from how the onsets repeat, continuing through passages where
nothing sounds on the beat; cutting on them keeps the edit in time, and clip lengths are
counted in beats or bars. The **hits** are the sounds that stand out, on the beat or off it,
in music with or without a pulse: places for a single cut or reveal.

- **Tempo.** The song's tempo holds throughout. An 8 s window (every 2 s) takes its own
  tempo only where the song's tempo scores below half its own strongest periodicity, a
  real tempo change; otherwise soft passages followed their arpeggios or noise and the beats
  drifted by up to half a beat.
- **No steady beat.** Fewer than four tracked beats, a tempo confidence below 0.3 (the
  autocorrelation peak barely above its median) or a pulse clarity below 0.25 (the
  autocorrelation at the beat over the envelope's energy: scattered hits repeat little)
  report no tempo, meter or beats.
- **Even grid.** Each tracked beat sits on the strongest onset within ±20 ms, so a note played
  slightly early or late moved its beat with it (gaps of 444–497 ms, 10th to 90th percentile,
  on a steady 128 BPM song). Each beat then moves onto the straightest line, against the beat
  number, through itself and its 8 neighbors before it, around it or after it, whichever
  fits best, so the grid is even (457–481 ms there, as regular as madmom's) while a tempo
  change keeps its corner.
- **Downbeats.** Each beat's salience is the standard score of its kick-band level plus that
  of its chord change (pitch-class profiles over the four beats before and after it).
  Dynamic programming over the beats gives each a bar position: the bar advances by one
  beat, or restarts anywhere at a cost of 8, so an added or missing beat or a short bar
  does not shift every later downbeat. 3 beats per bar is chosen only when it scores 1.2
  times better than 4. The meter confidence is the downbeats' mean salience above the other
  beats', in standard deviations, divided by 1.5.
- **Sections.** Each boundary moves to the nearest downbeat within 2 s, so a cut there
  lands on the bar.
- **Tone.** Per second, the level in dBFS below 250 Hz (bass, kick), from 250 Hz to 4 kHz
  (most instruments and voice) and above 4 kHz (cymbals, air), from the FFT power.
- **Key.** The song's pitch-class power from 250 Hz to 2 kHz (finer bins than a semitone),
  per bin of each class, correlated with the Krumhansl–Kessler major and minor profiles;
  none below a correlation of 0.5, the confidence being the margin over the next key
  divided by 0.15. A relative major and minor (C major, A minor) can be confused.
- **Silences.** At least 0.3 s below −50 dBFS and 35 dB under the song's 95th
  percentile of loudness.
- **Swells.** Loudness averaged over 3 s that rises or falls by at least 6 dB between
  turning points is a crescendo or decrescendo, timed from 10% to 90% of its change on
  loudness averaged over 0.5 s; under 1 s it is sudden. A step of at least 9 dB between
  the 2 s before and after a moment, inside a longer swell, is a sudden swell of its own.
- **Hits.** The rhythmic hits that stand out, the waveform's teeth: places worth cutting on,
  on the beat or between beats, in music with or without a steady beat. Two kinds of
  candidate:
  - an onset: a peak of the onset envelope, the highest within ±30 ms, at least 2.5 of the
    envelope's song-wide standard deviations and 2 local standard deviations above its local
    mean over ±1 s, so a steady or quiet passage gets none. It must also raise the spectral
    flux by 4 over its mean over ±0.5 s or the waveform's peak level by 1.5 dB over the
    270 ms before: steady noise has rare large fluctuations in its few low-frequency bins;
  - a tooth: the highest sample of each 10 ms, in dB, 6 dB above its mean over ±0.5 s and
    the highest within ±50 ms, above the silence level.

  Candidates closer than 50 ms keep the most salient. Each hit has the band whose flux rose
  most, each band in units of its own spread over the song: **low** (below 250 Hz: kick,
  bass), **mid** (snare, most instruments) or **high** (from 4 kHz: hi-hat, cymbals). A hit
  is **strong** when it stands out clearly (an onset 3 song-wide and 4 local standard
  deviations up, or a tooth) and its peak level is within 6 dB of the loudest hit within
  ±2 s; the others are light. Hits in the last 21 ms, where the analysis window runs past
  the end, are left out.

Every constant is in `MUSIC_ANALYSIS` ([analysis](../src/server/music-analysis.ts)); a
10-minute song takes about 5 s and under 10 MB.

The result is cached as `music-v4.json` beside `playback.pcm`, positions in PCM samples,
tied to the original's content checksum and the cache file's size and modification time:
re-preparing the cache makes it stale (ignored, never rewritten silently). Results of
earlier analyses (`music-v1.json` to `music-v3.json`, which had accents instead of hits) are
ignored, never deleted. Music analyzed before this
version, or whose analysis is stale, failed or was canceled, shows
**Tempo and beats not analyzed** with **Analyze music** under **Recording** in
**Audio → Music**; otherwise that line shows the tempo, meter and beat count, or the job's
progress. The `music_analysis_status` operation returns `{ analysis, job }`;
`analyze_music` queues the job. A canceled or failed analysis leaves the
PCM cache and playback untouched. Beats and hits map to project frames through each music
clip's placement, source range and loops (`musicBeatFrames`, `musicHitFrames`). Unit tests use
synthetic click tracks, modulated noise, swing, a tempo change, a soft passage under an
arpeggio, hits played up to 25 ms off the pulse, chord changes, a short bar, scattered hits,
irregular and closely spaced hits, low, mid and high hits, steady noise and loudness steps;
no real song is in the repository.

On three of the owner's songs, compared with madmom's RNN beat and downbeat trackers (an
independent reference, used only for evaluation, at whichever level of the beat it chose
in each 15 s):

| Song           | Beats agreeing, before → now | Downbeats agreeing, before → now | Now                                          |
| -------------- | ---------------------------- | -------------------------------- | -------------------------------------------- |
| 148 s, 128 BPM | 82% → 95%                    | 59% → 95%                        | Sections: 3, boundaries on downbeats         |
| 278 s, 142 BPM | 94% → 96%                    | 0% (half a bar off) → 86%        | One 155 s section the novelty does not split |
| 218 s, no beat | 55% (madmom itself unsure)   | 17%                              | No steady beat: no tempo, beats or bookmarks |

Limits: the downbeat cues are weak on real songs (meter confidence about 0.15–0.2 even when
they agree), so downbeats can still land on the third beat; the tempo confidence and
clarity thresholds are set from these three songs; sections remain coarse where the timbre
barely changes. Beats sit about 9 ms after madmom's, below what is audible. The even grid
leaves this agreement unchanged. On the 142 BPM song madmom keeps half the tempo in places,
so its bars there span two of ours. No one has yet listened to these beats against the music
([#254](https://github.com/Plonk42/PasCap/issues/254)): the agreement is with madmom.

The key agrees with librosa's constant-Q chroma and the same profiles (an independent
reference) on two of the three songs (C minor, G♯ major); on the third it reports the
relative major (C major for A minor). On those songs the swells follow the loudness: a
99 s crescendo of 25 dB, a sudden 20 dB cut-off before the end. Instruments, voice and
lyrics are not analyzed ([#257](https://github.com/Plonk42/PasCap/issues/257)).

Hits on the same songs, compared with madmom's CNN onset detector (an independent reference,
used only for evaluation, onsets with an activation of at least 0.5), agreeing within 50 ms;
accents were the hits' predecessor, peaks above the song's 90th percentile 150 ms apart:

| Song           | Accents: count, agreeing              | Hits: count (strong), agreeing          |
| -------------- | ------------------------------------- | --------------------------------------- |
| 148 s, 128 BPM | 372, 51% of them, 96% of madmom's 198 | 127 (44), 90% of them, 58% of madmom's  |
| 278 s, 142 BPM | 657, 94% of them, 84% of madmom's 736 | 347 (216), 93% of them, 44% of madmom's |
| 218 s, no beat | 518, 24% of them, 88% of madmom's 142 | 182 (78), 51% of them, 65% of madmom's  |

Accents marked 2.4 places per second everywhere, quiet passages included. Hits keep fewer and
follow the waveform's visible teeth; most of madmom's onsets they leave out are regular
onsets already on the beat ticks (on the 142 BPM song) or soft notes. Their band agrees with
librosa's onsets in the same band (an independent reference) for 78–95% of low, 84–98% of mid
and 63–100% of high hits. Limits: soft onsets without a level jump, such as a new chord on a
pad, are not hits; a click in a loud mix counts only when the waveform's peak rises; strong
means strong within its passage, so a quiet song still has strong hits.

Each analyzed music clip shows its beats as ticks and its hits as marks, and **Snap to beats**
in the timeline toolbar snaps every snapping gesture to its beats, downbeats or strong hits
([snap to beats](TIMELINE_EDITING.md#snap-to-beats)).

The editor also shows the rest of the analysis, display only (nothing is saved). Music
lanes are 80 pixels tall. On each analyzed music clip, at the positions they play after
its placement, source range and loops:

- **Sections** tint the clip behind its waveform, with a colored top edge: **quiet**
  blue-gray, **build** amber, **peak** pink, **release** teal, labeled at their top
  right when at least 40 pixels wide;
- **Swells** are hairpins along the top: a crescendo opens to the right, a decrescendo
  closes; a sudden one is a filled wedge, drawn at least 6 pixels wide, while gradual
  ones narrower than 6 pixels are left out;
- **Silences** are hatched dark;
- **Tone** is a strip along the bottom, three rows: low (below 250 Hz, orange), mid
  (green) and high (from 4 kHz, blue), each brighter where that band is louder, over the
  40 dB below its loudest second, in six steps, sampled every 3 pixels (at most 600
  columns per clip);
- **Hits** are short marks standing on the tone strip, in the color of their band: strong
  hits 12 pixels tall and opaque, light ones 6 pixels and paler. When hits are closer than
  4 pixels on average only the strong ones are drawn, then none, like beat ticks.

Hovering a music clip shows a readout at the pointer: the timecode, any beat (**beat** or
**downbeat**) and hit (**strong low hit**) within 4 pixels, section, loudness (or silence),
any swell with its change (**sudden decrescendo −9 dB**) and the three tone levels
there. Under **Recording**, the analysis line adds the key and the hit count (**128 BPM ·
4/4 · C minor · 290 beats · 120 hits**, or **No steady beat found · C minor · 80 hits**),
and Previous/Next **Section**, **Downbeat** and **Strong hit** buttons move the playhead to
the selected clip's section starts, downbeats and strong hits where they play (disabled
when there is none before or after the playhead); below them, while the playhead is inside
the clip, one line reads the music there like the hover readout, without the timecode (beat
or hit within one frame). Unanalyzed music shows only the analysis line.

### Music waveform

The waveform on each music clip draws the level of the music at the clip's own pixel
resolution, so a hit, a drop or a silence sits where it plays. Display only: nothing is saved
in the project, and playback, the PCM cache and mixing are unchanged.

- **Data.** The `music_waveform` operation returns, for every 480 samples (10 ms) of the PCM
  cache, the lowest and highest sample of either channel as signed bytes (−127…127 for full
  scale, rounded away from zero so a barely audible sample still shows): 200 bytes per second
  of music, about 120 kB for 10 minutes, whatever the zoom. The service reads the PCM once, in
  120 KiB blocks and serially, the first time the editor asks, and saves it as
  `waveform-v1.json` beside `playback.pcm`, tied to the same content checksum, size and
  modification time as the analysis. A missing, stale or unreadable file is only a cache miss: it
  is drawn again, never deleted or migrated, and re-preparing the music makes the old one stale.
  A 10-minute synthetic cache took 0.13 s on the development machine.
- **Drawing.** A clip draws one column per pixel, never more than the buckets it spans or 8,192
  columns; each column covers every bucket it spans, so a short hit stays visible however far
  the clip is zoomed out. Columns follow the clip's source range, trims and loops (a column
  that crosses a loop wrap reads both sides). Zooming in adds columns up to the 10 ms
  buckets (1.8 pixels at the highest zoom). The outline is one SVG shape per clip; with more
  than 8,192 pixels a column is wider than a pixel.
- **Meanwhile.** Until the detail arrives, or when it cannot be read, the recording's
  up-to-2,048 stored peaks are drawn the same way, symmetrically.

The tone strip, sections, swells, silences, beat ticks and hit marks are drawn as before; the waveform
remains an image named **Waveform for music track…**.

## Versioning

The current project schema requires explicit `media.videoIds` and `media.audioIds` arrays,
unique and limited to 10,000 IDs each, a `videoRates` record of bin recordings not at the project rate,
plus a complete `grade` on every clip (Color with
Temperature/Tint/Shadow tint/Vibrance/Whites/Blacks/HDR/Local contrast and static HSL/curves, and 0–64
source-frame keyframes with all fifteen nullable value fields), the `adjustments` array, clip
constant or 1–256-keyframe custom-curve
speed and a boolean `reverse`, required video track `transform: { base, keyframes }` with a
nine-value base (Opacity included) and
0–256 project-frame keyframes with required per-setting easing, placement and music
source OUT. `music` is a required 0–8 array of music tracks with unique required track
and clip IDs, each with gain, Ripple, opening/closing fades, 1–8 clips and one transition
per adjacent pair; `[]` is the sole no-music representation, not null
or a compatibility default. Every video track also requires `ripple`, `transitions`, `openingFade` and
`closingFade`, and has no `color`, `opacity` or `keyframes`. Its Transform `opacity` starts at
1 on a new track; that is not a default for missing saved fields. Transitions/fades are track-local, with
no special first-track identity. Video tracks display and composite in their saved bottom-to-top array order.
Opacity keyframes override the Transform base on every clip of the track,
including both dissolve sources. The fifteen nullable grade keyframe channels are the thirteen
scalar color settings (including `temperature`, `tint`, `shadowTint`, `vibrance`, `whites` and `blacks`),
`hdr` and `localContrast`. Missing saved bases/channels are invalid, not defaulted.
Saved `clip.opacity` is rejected, not defaulted.
New projects have empty video/music bins. Standalone audio imports belong
to the open project's bin; every music track's references also count as membership.
Global registered music/proxies are reusable on deliberate import, never automatically
inherited by a new project. Projects and export receipt snapshots saved before the current
schema, with track Color or British spelling, are rejected with the reason and left unchanged. There is no
compatibility reader, null fallback, default-field
injection or automatic deletion; recreate such projects and import their media to reuse
registered assets/verified ready proxies. Confirmed project deletion affects only
its saved document, not originals,
the shared content-deduplicated registry/cache or finished exports/receipts.
Video-proxy/current PCM formats, source guards and native video budgets are unchanged;
native composition uses the Transform Opacity contract without a track multiplier.
Preview uses the current explicitly prepared PCM cache described above.

Export receipts remain **version 1** with a strict current-schema snapshot, required
`musicSources` captured unique-original array and `settings.audio` identified
instance-plan array (`[]` for each without music), one plan per music clip. Plans preserve
independent timing, the track's gain and the clip's effective fades (track fades at the
ends, transition fades between clips) and loop; several may refer to the same captured original. The plan
field `videoSamples` represents **full project duration**, including music tails.
Invalid arrays/older snapshots are rejected and their receipt/finished MP4 remains
untouched; no singular/null reader or automatic conversion is permitted.

Stored-keyframe inspection remains editor-only, never a persisted field or migration.
Synthetic correctness checks do not qualify intended-GPU preview,
long-flight throughput or long-run audio behavior. Those acceptance requirements
are tracked in [#6](https://github.com/Plonk42/PasCap/issues/6),
[#7](https://github.com/Plonk42/PasCap/issues/7) and
[#8](https://github.com/Plonk42/PasCap/issues/8); real preparation/rendering needs
explicit owner consent. Consult
[GitHub Actions](https://github.com/Plonk42/PasCap/actions) for actual-commit CI,
not a cumulative historical test total.
