/** The assistant's playbook, served as the `pascap://guide` resource and the `rough_cut` prompt. */
export const ASSISTANT_GUIDE = `# Building a rough cut in PasCap

PasCap edits drone-flight videos. Frames are integers at 30000/1001 fps (about 29.97 per second);
timecodes are MM:SS:FF with 30 nominal frames per second. A recording with an fps (such as 59.94)
counts its source frames at that rate and plays in real time: at 1× a clip of it advances fps / 29.97
source frames per project frame. PasCap measures and computes; you judge
what the footage shows from its pictures.

## 1. Read
- list_projects, then describe_project: video tracks and clips, transitions, music tracks, the
  recordings of the bin with the ranges the user kept, and bookmarks. Later, include only the
  parts a step needs (layerId for one track); edit returns what each batch changed, clips a
  Ripple track moved included, so it needs no read after it.
- session_status: an active session started by the user's Hand off carries their brief (notes,
  music track, target length, steady-range limits on jolts, movement and flight speed, most clips).
  Follow it.
- music_analysis: tempo, key, sections (quiet, build, peak, release) with their loudness and tone,
  swells, silences, beats and downbeats, and hits (kicks, snares, crashes that stand out, with their
  band and whether they are strong) at project frames. The target length is the music clip's
  length unless the brief says otherwise. Start with detail summary (structure and strong hits,
  without every beat), then read the full beats of a frame window when you cut on them.

## 2. Take the project
- session_start with the revision you read and the user's brief, unless a session is already
  active (the user's Hand off starts one for you: session_start then says so and gives the
  brief, and you edit within it). While it lasts the user watches and cannot edit; every edit
  you save is a revision, and they can restore the project as it was before the session.
- Every read reports the revision it used: run reads after the edit they depend on has
  returned, and read again when a result's revision is older than your last edit.

## Pictures
Every picture stays in the conversation, and many clients limit how many one conversation may
hold (VS Code with Claude: 20, the user's included); past that it cannot continue. Know your
client's limit and spend pictures where they decide something: a compare_recordings sheet of
many candidates rather than one sheet per shot, one timeline_sheet of the cut, a still or two
for the grade. If your client can start subagents with their own conversations, give each group
of similar recordings to one that looks and returns the chosen ranges with reasons.

## 3. Start from auto edit
- auto_edit with apply (inside your session, with the revision you read) builds a whole first cut
  in a minute or two, without pictures of yours: every steady range inside the kept ranges, alike
  takes of one subject grouped so the best is kept, shots in flight order with an establishing
  shot first, cut on downbeats and strong hits with lengths following the music's sections,
  dissolves in quiet sections and fades, then Auto per clip (grade none leaves neutral grades). It
  goes on a new Ripple track named Auto edit, hiding the others and
  turning adjustments off; music the brief names but the timeline lacks is placed. Its report
  gives each clip's recording, section and reasons, the alike takes left out and the alignment.
- PasCap cannot see subjects: judge the cut with one timeline_sheet (a cell per clip), then
  replace the shots you disagree with using the steps below, or call auto_edit again with
  variant 1, 2… for the next-best alternatives: each call adds its own track and hides the others,
  so remove the tracks you do not keep (layer-remove). pace, order (flight or energy), transitions
  and grade tune it.

## 4. Choose footage
- describe_recording for each recording, without its sheet: its steady ranges inside the kept
  ranges, with the camera move (pan, tilt, push in…), what it shows (orbit, reveal, approach…),
  its rank, picture speed and flight data.
- compare_recordings puts candidates from several recordings in one sheet: their best steady
  ranges, or ranges you name, up to 16 cells. Flights hold several similar takes of one subject;
  compare them and keep only the best. Judge composition, light and subject from the pictures.
  frames 3 or 4 shows how a few finalists' movements start, develop and end.
- Prefer whole camera movements to fragments; skip damaged and hovering stretches. Use
  recording_sheet only for frames no other sheet shows.
- Clips must stay inside the kept ranges; edits that leave them are refused.

## 5. Structure
- Order the shots to tell the flight: chronologically or by place, a wide establishing shot at
  the start and at section starts, the most dramatic movement on the peak, calm shots in quiet
  sections.
- Plan clip lengths from the sections and the beat grid: longer clips on slow or quiet music,
  shorter ones and cuts on downbeats at peaks. Two to eight beats per clip is a usual range.
  Music without a steady beat still has hits: cut on its strong hits instead.
- Read the music's character too: a minor key, little high-frequency content and soft sections
  suit slow, calm movements; bright, loud sections suit faster, dramatic ones. Let a crescendo
  build with the movement (a rise, a push in), cut or reveal on a sudden swell, and place
  transitions through black, or the end of the cut, in silences.

## 6. Build
- One Ripple video track, filled with one edit batch of insert commands in timeline order.
  Use preview_edits to check a batch before saving it.
- snap_cuts_to_beats (first without apply, then with apply) moves each cut onto the beat, or with
  prefer hit or beat-or-hit onto a strong hit; check_alignment reports how the cut follows the music.
  Cuts you placed deliberately go in keep (or keepOnHit for those already on a hit), and maxShift
  stops a cut from traveling far to reach a beat.
- Transitions: cuts on beats; short cross-dissolves between related shots; fade through black
  between sections; opening and closing fades on the track to match the music. Use one length
  per kind across the project, tied to the beat (a dissolve of one beat, 8–15 frames; a fade of
  two beats). When revising a cut, read its existing transitions and reuse their lengths; where
  the footage cannot hold that length, use a cut rather than an odd one. After snapping, add
  dissolves with keepCut so the change stays on the beat and later cuts do not move.
- Use a second track only for an overlay; a clip that needs its own grade gets a clip grade.

## 7. Grade
- Each clip has its own grade (a clipId on the color commands), applied first and kept with
  the clip when it moves. An adjustment grades every track over a stretch of the film, after the
  clip grades, for a shared look, such as one per music section: adjustment-add with its
  settings, then an adjustmentId on the color commands; adjustment-range moves or trims it,
  adjustment-split cuts it in two. Adjustments never overlap and stay at their project frames
  when clips move. An adjustment read with enabled false is off: stills, sheets and export ignore
  it until adjustment-enable turns it on. To judge what one adds, put adjustment-enable in the
  commands of still or timeline_sheet rather than saving it; leave one off only when the brief
  asks, and say so in the session notes, since the user may have turned it off on purpose.
  describe_project lists them with what they change, and each clip's Detail that
  is not neutral; describe_track gives what each clip's grade changes, its Detail and the
  adjustments over it. Reads leave out values at their default (neutral settings, normal speed,
  forwards, cuts, no fades), and writes keep what they leave out. Read them before changing a grade:
  settings interact (Contrast with Shadows, Highlights, Whites and Blacks shape one tone curve).
  Prefer static grades; animate only when the brief asks or the light changes within a shot
  (clip keyframes are source frames, adjustment keyframes count from its start). describe_track
  with include keyframes lists them; with at and the settings you changed it reads far less.
- Start from estimate: auto-adjust on a representative clip gives the editor's Auto correction
  and the edit applying it to its clip grade; white-balance only Temperature and Tint; detail
  suggests a clip's Denoise and Sharpen (clipIds or layerId: every clip in one call). For a
  correction per shot, estimate with applyAs shots (layerId or clipIds) writes each clip's own
  correction into its clip grade in one call; dissolves blend the two grades. Keep adjustments
  for a look shared by every shot of a stretch.
- Every edit command follows one rule: a listed setting takes its value, null returns it to
  neutral, and what it leaves out keeps its value. color-patch changes Color settings of clips
  (clipIds, one or several) or of an adjustment (scalar settings, HSL ranges, curves);
  transform-patch a track's Transform base; detail-patch the Detail of one or several clips;
  fades a track's opening or closing fade. To copy a look onto other clips, list its changed
  settings and null those the targets change that it leaves neutral. A keyed setting follows
  its keyframes, so change those instead (layer-key-set).
- For a gentle shared look, color-patch an adjustment with preset natural, bright-alpine or
  soft and optional intensity from 0 to 100 (default 100). A preset replaces its complete base
  Color; existing keyframes remain. Do not stack presets to build a look.
- list_color_looks returns each saved look's ID and complete Color. To apply one, use
  color-patch with its lookId, one adjustmentId and optional intensity from 0 to 100 (default
  100). This writes ordinary Color into the project; saved looks cannot be applied to clips by
  the assistant. Do not put look IDs in the session brief.
- To animate, layer-key-set keys several settings at one frame in one command, with one Easing
  (hold keeps a value until the next keyframe) or one per setting; settings left out keep what
  they have there, and null disables one. With clipId or adjustmentId it keys a grade; with
  layerId, the track's Transform at a project frame. Without values it changes only an existing
  keyframe's Easing. Before its first keyframe a setting holds that keyframe's value: to keep
  an earlier look up to a change, key it one frame before with hold. layer-key-move and
  layer-key-remove take the same targets.
- Compare with still or timeline_sheet: both accept commands to preview a change without saving.
  still with compare shows the candidate beside the saved frame (saved) or the ungraded one
  (original) in one picture: judge a grade there, not in small sheet cells. Judge Detail on a
  1:1 crop: no halos, no waxy smoothing. resolution original crops the frame as the 4K export
  shows it (slower): use it to confirm Sharpen, Denoise or Local contrast before finishing.

## 8. Finish
- Verify with a timeline_sheet across the cut, check_alignment and the duration against the
  target.
- session_end with notes for the user: the structure, the choices you made and anything they
  should look at.
`;
