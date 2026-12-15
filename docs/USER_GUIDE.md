# User guide

PasCap is a local Linux video editor: the browser edits a project, and the local
service prepares previews and exports from original files. There is no account,
upload or cloud workflow. For setup, see [DEVELOPMENT.md](DEVELOPMENT.md#run-locally);
for source paths, storage and the native toolchain, see [DEPLOYMENT.md](DEPLOYMENT.md).

## Start a project

Open **Projects**, create a named project, then import its recordings and music.
A new project has an **empty timeline and empty video/music bins**; it does not
inherit the shared media registry. Importing the same original into another project
deliberately adds it to that project's bin and reuses eligible verified proxies.
Removing a clip or music track does not remove the imported recording.

Projects use **a strict current format**. Every clip has its own **grade** (complete Color with
Temperature/Tint/Shadow tint/Vibrance/Whites/Blacks/HDR/Local contrast and static HSL/curves, plus keyframes
at source frames of its recording); the project has a required `adjustments` array of up to 1,024
**adjustments**, each a grade of every video track over a range of the timeline; every video
track has its Transform (base plus per-setting project-frame keyframes, **Opacity** included),
Ripple, transitions and opening/closing fades. Projects also require a `bookmarks` array of project frames (`[]` on new projects) and a `music` array of 0–8 independent
music tracks of clips joined by transitions, with unique required IDs (`[]` without music).
Grade keyframes have fifteen nullable channels, in control order:
`temperature`, `tint`, `shadowTint`, `exposure`, `brightness`, `contrast`, `hue`, `saturation`,
`vibrance`, `highlights`, `shadows`, `whites`, `blacks`, `hdr`, `localContrast`. Clip speed is constant or a 1–256-keyframe custom curve,
and every clip requires a boolean `reverse`.
Missing fields and saved clip color, correction or opacity are invalid, not ignored or defaulted.
Projects saved by this or a later PasCap version keep opening: an update that
changes the project format upgrades a project when it opens and, on its first save,
keeps the original file beside it (`<id>.json.schema-N.bak`). Projects and receipt snapshots
saved with track Color, which PasCap replaced with clip grades
and adjustments, are refused with that reason and left unchanged on disk, with no upgrade,
repair or deletion. A project saved by a newer PasCap version
is refused until you update. Export receipts
remain version 1 with a strict current-schema snapshot and required audio-source/instance-plan arrays.
Finished videos remain
untouched. **Delete project** requires confirmation and deletes only the saved
project document, not originals, the shared registry/proxy cache or exports/receipts.
Proxy and current PCM cache formats are unchanged; the video and music registries are
`videos.json` version 3 and `music.json` version 2, with full-content checksums, so recordings
from older registries must be imported again.

### Project files

PasCap saves projects automatically in its data directory. To keep your own copy,
for a backup or before a risky edit, open **Projects** and choose **Save file** on a
project: Chrome asks where to save it, other browsers download it as
`<title>.pascap.json`. Unsaved edits of the current project are saved first. To
return to that copy, choose **Open project file…** in Projects: it opens as a **new**
project with the same title and never replaces the project it came from. Its
recordings and music must already be imported in this PasCap service, with their
originals in place; otherwise nothing is created. A file only references recordings
by their PasCap ID: it contains no media, proxies or exports.

Keep originals readable at their registered service-side paths. Moving a file,
changing a mount or disconnecting a drive can fail even with a ready proxy.
If an original was moved, its Media card shows **Original missing**: choose
**Relink** (link icon) and pick the moved copy, or type its path under **Other
location**. Activity checks every byte against the registered original; on a match
clips, proxy and settings are kept, and a different file is refused. If a whole
folder moved, choose **Relink folder…** above the Media list (or **Search this
folder** in any Relink dialog), open the new folder and search it: every missing
recording found there or in its subfolders is relinked in one Activity job, which
lists any it did not find. Recordings
never prepared have no checksum and cannot be relinked: import them again. There is
no automatic path guessing or search; see [relinking](design/SOURCE_RELINK.md).
Keep generated data outside footage, and back up originals and saved project/export
data separately.

## Import and prepare recordings

1. Choose **Import** in the Media panel. The **Import media** dialog browses the
   service's approved locations (listed on its left), not your browser's
   operating-system file picker. Open a folder, check video and music recordings
   (Shift-click selects a range; **Video** / **Music** narrow the list) and choose
   **Import**, or double-click one recording to import just that one.
2. Browsing and selection alone start **no preparation**. Each listing reads one
   folder's metadata; it does not probe, register or write anything next to your
   recordings. Video rows show a small picture from the middle of the recording
   once they scroll into view (a crossed eye means no picture could be read; hover
   it for the reason). Folders sort first. A warning that a folder has too many
   entries means choose a narrower folder.
3. Registration references original paths without copying footage. Eligible editing
   proxies queue automatically; **Activity** shows queued/running jobs and progress.
   Only **Ready** recordings can be inserted or hover-reviewed. Preparation is serial;
   ready assets and queued/running work are reused rather than encoded twice.
4. A complete import closes the dialog. Otherwise its report lists what was not
   imported or queued, and those recordings stay selected: accepted registrations are
   kept. Check Media/Activity before repeating an uncertain request. Failed, canceled
   or interrupted preparation needs explicit **Prepare**; **Prepare selected**
   confirms a manual multi-recording batch.
5. To take a recording out of this project, use its trash button (or the trash on
   the selection header). If clips use it, PasCap asks first and removes them
   too; Undo restores everything. The original file and prepared media are kept.

**Other location**, at the bottom of the locations, imports a path you type: a video
or music recording, or a folder, which recursively imports every video recording in
it and can queue substantial work. Use it deliberately, with a narrow folder.
It may target a path outside approved locations, but does not add a location.
Startup, library reads and hovering never prepare old unprepared recordings.

Approved roots default to the service user's Videos, Music and Pictures folders. `PASCAP_MEDIA_ROOTS`
configures them; unavailable roots remain visible, symlinks are rejected and the
cache branch is excluded. Selected-path requests accept at most 5,000 recordings.
There is **no upload, browser file picker or optional copy mode**. External desktop
file/folder drops only block navigation and show Import guidance; internal dragging
of ready Media into Timeline is supported.

MP4/MOV/M4V extensions are not a guarantee of compatibility. Current source checks
require one unrotated video stream at a constant **23.976, 24, 25, 29.97, 30, 47.95, 48, 50, 59.94
or 60 fps**, unambiguous zero-start
timestamps/frame counts, 8-bit `yuv420p`, and explicit SDR BT.709 color/range tags.
HDR, untagged color, variable or other frame rates and ambiguous timing are rejected, not silently normalized.
The project stays at 29.97 fps: a recording at another rate plays in real time, showing at
each project frame the recording frame due at that moment (a 60 fps recording advances about two frames per project
frame at 1×, so 0.5× plays every one of them). Media shows such a recording's rate beside its size.
See [TIMELINE_EDITING.md](TIMELINE_EDITING.md) and [DEPLOYMENT.md](DEPLOYMENT.md).

Preparation and export run the service's FFmpeg. When it cannot run, lacks a required
encoder or filter, or is not the tested release, a banner under the header says so
when the editor opens: preparing and exporting may fail or differ, while opening and
editing projects still works. **Learn more** explains how to build the tested FFmpeg
with `npm run setup:ffmpeg`; dismiss the banner with its ×.

### Damaged recordings

A recording damaged by a bad copy or card can contain video frames no decoder can
read. Players such as VLC skip them; PasCap stops instead, because every frame
must stay at its exact position. Preparation then fails with **Damaged** on the
card and names the spoiled time, for example _00:13:00–00:13:29_: the whole
second around the unreadable frames, since the frames that depend on them decode
as garbage. Choose the card's wrench button (**Prepare … with damaged frames shown
black**) to use the rest of the recording. Those frames then show black in the
preview and in every export, and the card keeps a **Damaged** badge; hover it for
the time range. In Source preview they are hatched red on the range strip and the
camera motion lanes (hovering reads **Damaged · shown black**), and steady ranges
never include them. The original is never modified. Copying the recording again from
the camera card may give an undamaged file.

## Review a recording and add clips

Hover a ready recording to preview it in **Source preview**: in grid view the pointer's
position over the thumbnail scrubs its full source range; in list view the whole card
scrubs, with a strip along its bottom edge showing the recording and its kept ranges. The
timeline playhead never moves. Moving the
pointer off the list returns to what was shown before: the clicked recording and frame
(the outlined card), or Timeline preview. Clicking a recording keeps it in **Source preview**. Turn hover
previews off with **Preview on hover** beside the view buttons. A timeline clip's
right-click **Show in Source preview** opens its recording at the clip's frame under the
playhead and scrolls Media to it; double-clicking the clip does the same at the clicked frame.
Review opens paused, without audio, and
uses a separate decoder; it never plays or prepares an original implicitly.

Set source **IN/OUT** by dragging the handles, with focused source **I/O**, or with
the paired numeric fields, which apply together on Enter or when you leave both;
Escape restores an unapplied draft. OUT is exclusive; **O** includes
the displayed frame. Drag a handle back to an edge (or press **Home**/**End** on it)
to restore that edge, or use the reset icon after **OUT** to restore the full recording.
The applied range is a **kept range** of the recording, saved with the project (so it follows
the project file, one Undo step each). A recording can keep several: the **Kept ranges** button beside
the time readout lists them with their timecodes and lengths. Click a row (or a lighter block on the
strip) to edit that range, use the trash to remove it, **New range** to keep another (from the displayed
frame when it is free, else in the largest free stretch) and **Add N clips to timeline** to add one clip per
kept range.
**Shift-drag** on the strip draws a new kept range. Handles stop next to the other kept ranges, and the
reset icon returns to the whole recording, removing every kept range; the trash after it deletes only the
selected kept range.
Ranges cannot overlap or touch. Clips can still use any frame of the recording.
When you have finished choosing a recording's ranges, click the small round check on its Media
thumbnail, or **Selection done** in Source preview's heading: it stays filled to mark the recording
done (click again to undo the mark). The Media
filter's **Selection not done** then lists the recordings still to review, and the row under the
filters counts **N/M done**. The mark is saved with the project and changes nothing else.
Details: [kept ranges](TIMELINE_EDITING.md#kept-ranges).

The source range strip under the image shows snapshots across the whole recording, like
a timeline clip. Its **IN / OUT** handles restore omitted footage as well as trim;
hatched parts are outside every kept range, and clicking elsewhere on the strip
scrubs. Dragging previews the boundary frame; release applies, while Escape/capture
loss/cancellation/window blur restores the prior choice. The round **Play / Pause**
button left of the strip reviews the applied range, without audio, from the current frame or IN.
It stops at the last included frame (OUT − 1), without looping; a one-frame range
just displays that frame. Unapplied numeric drafts are not played or inserted.
To review the footage outside the kept ranges, switch the small **Range** toggle under Play to
**Whole**: Play and Space then play the whole recording from the current frame to its last
frame; the choice is remembered.
Scrubbing or changing the range pauses first. Closing, switching sources/projects
or leaving the Source tab cancels playback. Source playback does not move the
timeline or music and does not create Undo steps or saves. Failures expose Retry.

Choose **Add clip** (it shows the applied range length, for example **Add clip 3.00 s**),
mark another range, then add again: each addition creates an independent clip and
keeps the same source open at the same frame/range. **Clip added · mark another range**
confirms a successful addition.
The **Show N clips** button beside the recording name lists existing ranges; **Show** selects,
seeks and reveals one on the timeline. Reuse badges count clips, not copied files.
In Media, hatching on a recording's thumbnail shows the footage outside its kept
ranges, like a miniature timeline.
Media **+**, double-click and drag/drop (dragging a selected recording carries the
whole selection) also copy the applied range
(or the full recording without a choice). Later source choices never alter existing
clips. Plus/double-click target the selected video track; a drop targets the track under the pointer.

### Find the best steady range

![Source preview range strip with a kept range, jolts, movement and flight speed lanes, and the Camera motion limits](images/guide-source.jpg)

After a drone recording is prepared, a background job measures its camera motion
(Activity shows it after the other jobs, so every proxy of an import comes first). Lanes directly under the
source range strip share its playhead and hatching: the first shows jolts (amber area:
how abruptly the camera itself changes speed or direction), picture movement (white line: how far the picture moves, near
and far ground sliding past each other included) and their dashed limits, set by the sliders below;
the green bands mark steady ranges, the suggested one strongest.
Stretches where the camera does not move at all, such as a hover, are left out.
Each lane writes its value at the playhead, also while playing; hover to read the values at another
moment; click or drag to scrub. Below the IN/OUT
fields, **Camera motion** gives the **Best steady range**, what it shows, its length and IN–OUT, and **Use best**
sets IN and OUT to it. The best one favors an orbit (the picture turns, or slides sideways while the
drone flies) or a reveal (a climb or a pull out), then other camera moves, then an approach (only
pushing in) and nearly still footage, each counting its length up to 10 s.
**Use all N** keeps every steady range instead, in recording order and in one
Undo step; neither adds clips: use the **Kept ranges** list for that.
To sort a batch, select the recordings in Media and choose **Use best** in the selection bar:
each keeps only its best steady range, in one Undo step. It first asks before replacing kept
ranges you already set, and names the recordings it skipped, such as those not analyzed yet.
Move **Maximum jolts** left for only very steady footage, right to accept more abrupt
changes. The **Movement** minimum (initially 0.5) leaves out static footage (a slow pan moves about 1–3 %
of the picture's width per second); lower it to 0 to keep it, or lower the maximum to leave out whip pans. **Flight speed**
keeps only footage flown between its two speeds (initially from 1 m/s; at 20 m/s the maximum has no limit), for example
only fast passes. **Hand off** gives the assistant these limits too. **Flight data** adds or removes lanes: flight and
vertical speed, height, distance from home, ISO, shutter speed, exposure bias and digital
zoom, for example to spot a climb or an exposure jump. The chevron hides the lanes and
controls, keeping the suggestion. Recordings prepared earlier offer **Analyze camera
motion** to measure them once. Straight-ahead speed changes barely move the picture: the
flight speed lane shows them, so check the start of forward flights yourself.

## Assemble, trim and cut

![Timeline toolbar and a video track: clips with trim handles, cuts between them and a selected clip](images/guide-timeline.jpg)

Use up to **eight uniform video tracks**. Each starts with **Ripple on**; find the
checkbox in **Track options**. Enabling it packs clips and closes gaps in **one
Undo step**, preserving the first clip's current start and valid existing dissolves.
While on, insert/reorder/delete/trim/speed edits continuously sequence that track
from its first anchor. Turning it off keeps actual placements for independent
edits; it does not restore old gaps. Other tracks, music, Transform keyframes and adjustments
stay fixed.
With Ripple off, edits never move unrelated clips and conflicts reject the edit.
Same-track overlap is allowed only for an exact adjacent cross-dissolve; use different
tracks for independent simultaneous footage.

Video tracks follow **bottom-to-top composition order**: track 1 renders below track 2, track 3
above track 2, and so on. There is no primary/overlay role or special first-track ID.
Raise/Lower change composition priority; any track can be reordered or deleted
except the last remaining video track. Scroll over the tracks or track headers to
reach all video and music tracks. The time ruler and its playhead handle remain
visible while scrolling; its ticks follow horizontal scroll. Clicking it seeks,
dragging it selects a range to cut and dragging the playhead handle scrubs, without
editing a track. Track options explains unavailable actions at
stack endpoints or on the last remaining track. It contains only rename, Ripple,
Raise/Lower and Delete; visibility stays in the sidebar and Opacity in **Track → Transform**.

Select a clip and drag a timeline edge inward to shorten it or outward to restore
omitted footage up to the original bounds. The dashed extent shows available source.
Left-edge autoscroll can recover a long omitted beginning. With Ripple on, a timeline
left handle/keyboard trim keeps the sequence start; with it off, it changes the
start to retain timeline OUT. Invalid overlap or fade edits are rejected.
Originals and full proxies are never cut or regenerated by trimming.

**Clip → Range** has one full-original bar with hatched omitted footage and
draggable **IN / OUT** handles. Exact **Source IN / OUT** text fields below its
ends show **MM:SS:FF** (30 fps NDF); enter a whole original-frame number or
timecode and press Enter or leave the field to apply. OUT is exclusive. Invalid
drafts stay editable with an error; Escape restores. There are no duplicate
duration, original-length, source-frame or recoverable head/tail labels.
**Restore full recording** restores both endpoints.

These fields and bar handles keep clip placement fixed in both Ripple modes,
re-sequencing the Ripple suffix normally rather than retaining timeline OUT.
Dragging previews the complete validated document; final valid release is one
Undo step. An invalid final release, Escape, cancellation, lost capture or blur
restores without applying an earlier valid draft. Focused handle arrows move one
original frame (Shift ten); Home on IN restores zero and End on OUT restores the
original exclusive OUT. Source review keeps its independent numeric IN/OUT pair (Enter/blur applies, Escape restores).

- **Split / S** splits at the playhead and selects the new right piece.
- **Trim start / Q** removes the head before the displayed frame; **Trim end / W**
  removes the tail after it. Both keep that frame; handles can recover omitted footage.
- To remove a middle section, **drag on the time ruler** across the unwanted frames
  (the preview shows the edge you drag) and select the clip. The hatched part of
  the selected clip is removed by **Delete** (the orange trash) or Shift+Delete, in **one Undo step**;
  without a clip, or with a range outside the clip, its tooltip says why.
  A click on the ruler or Escape clears the range; changing a transition or fade keeps
  it. While a range is selected, Play
  replays only that range, stopping on its last frame; the start/end buttons and
  **Home/End** go to the range's first and last frame.
  Ripple-on cuts close the gap on that track; off keeps the removed gap and fixed neighbors.
- **Duplicate** (right-click the clip) or **Ctrl+D** makes an independent clip. Timeline
  Delete removes a clip, not its original or project-bin membership.

Placement ghosts show the actual video track/start with the clip's own duration,
which never depends on its track or start.
Red invalid ghosts never commit. **Snap** uses nearby boundaries; **Alt** bypasses
magnets, but cannot turn a Ripple-on track into free placement. Trim and keyframe drags
preview transiently, commit once on valid release, and cancel with Escape.
**Timeline start frame** works on independently positioned clips
or the **first Ripple anchor only**. Later Ripple clips expose a tooltip reason:
drag to reorder, or turn Ripple off in Track options to set an independent start.

To move several clips together, **Ctrl-click** (Cmd-click) them, or use a track header's
**Select all clips** icon to add a whole track; Ctrl-click a selected clip to remove it. The
last one clicked is the clip **Clip** properties edit (solid outline). Drag any selected clip:
clips from one track follow the pointer to another track, clips from several tracks only move
in time. On a Ripple-on track they slot into the sequence instead of keeping their gaps. Every
clip shows a ghost, and if any of them cannot go there all ghosts turn red and nothing moves.
**Delete** removes all the selected clips and **Alt+←/→** nudges them, each in one Undo step;
**Clip → Detail** edits all of them too.
A plain click selects one clip again. Details: [timeline editing](TIMELINE_EDITING.md#insertion-reordering-and-history).

**Bookmarks** mark times of interest, such as a beat, so edits snap to them. Press
**M** or choose **Bookmark** in the timeline toolbar to add one at the playhead; on
an existing bookmark the button deletes it instead. With a time range selected, the
button turns orange and adds a bookmark at each end of the range. Bookmarks are small lilac outlines
of the playhead in
the lower half of the time ruler: click one to go there, drag it or use ←/→
(Shift: ten frames) to move it, and press Delete to remove it. The arrows beside
**Bookmark**, or **Shift+↑ / Shift+↓**, jump to the previous / next bookmark. Trims, moves, music
placement, keyframe drags and ruler scrubbing snap to bookmarks like they snap to
clip edges; **Alt** bypasses. Each add, move or delete is one Undo step. Bookmarks
are saved with the project but never rendered or exported. Details:
[bookmarks](TIMELINE_EDITING.md#bookmarks).

To cut on the music, turn on **Snap to beats** (metronome icon beside **Snap**): every
snapping gesture then also lands on the analyzed beats of the music clips, wherever they
are placed, and the ruler shows those beats as ticks. Its arrow chooses **Beats**,
**Downbeats only**, **Hits** (the strong hits: a kick, a snare or a crash that stands out,
also in music without a steady beat) or **Beats and hits**. Analyzed music clips also show
their hits as marks colored by band (low, mid, high; strong ones taller), sections (quiet,
build, peak, release), swells, silences and a low/mid/high tone strip; hover one for a
readout, or use the **Section**, **Downbeat** and **Strong hit** arrows in **Audio** to move the
playhead to the previous or next one of the selected clip.
Details: [snap to beats](TIMELINE_EDITING.md#snap-to-beats) and
[music analysis](SPEED_AND_AUDIO.md#music-analysis).

The waveform on every music clip shows the music's level every 10 ms, one column per pixel of
the clip, so a short hit or a silence sits where it plays; zoom in for more detail. It follows
trims and loops. Details: [music waveform](SPEED_AND_AUDIO.md#music-waveform).

Boundary **Cut / Fade / Pause / Dissolve** and **Fades** belong to the selected
track in **Track**; clicking a boundary button opens that tab and scrolls to the
boundary, expanded.
To give several transitions of one track the same settings, **Ctrl-click** (Cmd-click) their
boundary buttons or their rows in Track → Transitions, or use **Select all transitions**: the
expanded transition then sets the type and length of all of them in one Undo step, and a
length they do not share reads **Mixed**.
Clips and transitions share one selection: a plain click selects only that clip or transition,
Ctrl-click adds or removes one without losing the others, and **Shift-click** selects every clip
and transition from the last one clicked to this one, on the same track only (on another track it
selects just the item clicked).
With one clip or one adjustment selected, the selection follows the playhead: once you click the
ruler, release a drag of it or of the playhead, step frames, jump to a keyframe or bookmark, pause or
reach the end, the clip of the same track (or the adjustment) under the playhead becomes the
selection, so what you edit is what you see. Over a gap nothing is selected until the playhead
reaches that track's next clip. Select a clip on another track by clicking it; several selected
items never change this way.
Gapped pairs are Cut only: explicitly close the gap or enable Ripple before adding
a fade/dissolve. A cross-dissolve explicitly adjusts the right clip to its overlap;
with Ripple off, no other clip moves and conflicts reject it. With Ripple on, check
**Keep the cut in place** first to lengthen both clips by half the overlap instead,
so the change stays where you cut (on the music, say) and later clips do not move.
**Fade through black with pause** fades out over **Fade** frames, holds black for
**Pause** frames, then fades in over the same **Fade** frames. The pause adds time
between the clips instead of hiding footage, so the right clip moves later by the
pause, the same way a dissolve moves it earlier.
Black fades darken only that video track's RGB, preserving coverage rather than revealing
lower footage. Opening/closing fades use actual first/last placements and remain
stored but dormant on empty tracks. A closing fade ends at its last video clip's
OUT, not a later music OUT; after all video ends the picture is black, never a
frozen last image. Details: [TIMELINE_EDITING.md](TIMELINE_EDITING.md).

## Color, speed and keyframes

Each clip has independent constant or custom-curve speed; speed
is clip-only, never a track setting.
Color is graded twice: by the clip's own **grade**, then by the **adjustment** covering that
moment of the film, if any, which grades every video track there (see
[Grade a clip or a stretch of the film](#grade-a-clip-or-a-stretch-of-the-film)). Video tracks have
no Color: Transform, including **Opacity**, belongs to the video track
([Crop, scale, translate and rotate a track](#crop-scale-translate-and-rotate-a-track)).
The **Color** tab groups its sliders
under small headings, each with a **Reset** icon that resets the group's editable settings in
one Undo step: **Color** (Temperature, Tint, Shadow tint, Hue, Saturation, Vibrance); **Light**
(Exposure, Brightness, Contrast, Highlights, Shadows, Whites, Blacks); **Effects** (HDR, Local contrast).
**Vibrance** saturates muted colors more than strong ones: raise it to bring out a hazy
sky or dull foliage without making faces or bright colors garish; lower it to mute the
weakest colors first.
**Shadows** and **Highlights** work on areas, like Lightroom's: raise Shadows to open up
a shaded slope or a backlit subject, lower Highlights to bring back a bright sky. Each
area is brightened or darkened as a whole according to its overall brightness, so dark
texture in a sunlit field and the contrast inside the lifted area are kept, and mid-gray
never moves. They choose tones after Exposure. Nonzero or keyed Shadows or Highlights
make export use the slower composited path. Details:
[local Shadows and Highlights](design/DETAIL_FILTERS.md#local-shadows-and-highlights).
**Whites** moves the brightest tones: lower it to bring back a blown-out sky, raise it
to make whites brighter. **Blacks** moves the darkest tones: lower it to deepen hazy or
flat blacks, raise it for a faded, matte look.
The clip's right-click menu offers **Move to new track** (one Undo step, keeping the clip's
start); the clip keeps its grade.
**Clip → Placement** contains placement only. Sliders never create implicit keyframes;
an animated setting that is not enabled at the playhead is read-only until
its hollow diamond captures a keyframe there. It is shown dimmed with a lock cue
(**Add a keyframe ◇ to edit**), and dragging or typing in it changes nothing.
Speed accepts **0.1×–8×**. The main **Speed ×** rate and each custom-curve keyframe
rate pair a native slider with an exact numeric field, alongside modes, presets
and the curve graph. Slow motion repeats frames and acceleration drops them;
there is no optical-flow synthesis.
Speed changes only that clip's output duration, never because of its track or start:
Ripple-on tracks re-sequence, off keeps independent starts,
and incompatible fades/transitions/overlaps reject the edit rather than being shrunk.

### Grade a clip or a stretch of the film

The **Color** Properties tab edits the grade of what you select on the timeline. Its pinned
header names it.

- A selected **clip**: its own **grade**. The header names the clip and its place, such as
  **Clip 2 of 3 · Track 1 · this clip only**. A small palette icon (the Color tab's) before a clip's
  name on the timeline shows that it has a grade of its own.
- A selected **adjustment**: one grade of every video track over a stretch of the film, after
  each clip's own grade. The header names it by its range, such as **Adjustment 01:12:05 –
  01:20:00**, and says **Every track within this range**; its trash deletes it with its
  keyframes. Click an adjustment on the adjustment track to select it; to grade a stretch that
  has none, draw one there first.
- Nothing selected, or several clips or adjustments: the tab edits nothing and says why.

A clip grade stays with the clip's footage: trimming, moving
it (to another track too), Ripple, splitting, duplicating and Reverse keep it, and split or
duplicated pieces each get a copy. Its keyframes are frames of the recording: a diamond keys the
image shown at the playhead (move the playhead onto the clip first), slow motion eases between
keyframes, and they appear as amber ◆ markers inside the clip on the timeline, which you can
click, drag or move with the arrow keys and delete with Delete. The **Clip keyframes** list
counts in source frames. The sliders show the grade of the image, which eases between source frames in slow motion; a setting keyed on the source frame at the playhead shows that keyframe's value, which you edit, while the image may already be slightly past it.
Only a clip grade has **Auto** and **Auto white balance**.

An adjustment stays at its place in the film: trimming, moving, rippling or deleting clips never
moves it, and it never makes the project longer. Its keyframes count from its start (the
**Adjustment keyframes** list shows **Frame in adjustment**). Adjustments sit on the adjustment
track, pinned under the time ruler: drag across an empty stretch to draw one, or use **+** in its
header to cover the selected ruler range or clip (adjustments never overlap, and at most 1,024 exist;
otherwise **+** is unavailable and says why); click one to edit it in the Color tab, drag it
to move it with its keyframes (amber ◆ markers inside it), drag its edges to trim it, press **S** to
split it at the playhead and Delete to remove it. When a clip is selected, the adjustment grading it
at the playhead has a dashed ring. Ctrl-click (Cmd-click) selects clips and adjustments together, to
drag or delete them at once. Use it for a look over several shots or tracks, such as a warmer sunset section; give one
shot its own look with its clip grade.

To judge what an adjustment adds, turn it off with the eye at its top right (or **Turn off** in
its right-click menu, or the eye in the Color tab header); the eye in the adjustment track header
turns them all off, or all back on, and is half lit when only some are off. Each switch is one
Undo step. An adjustment that is off is dashed and dimmed and grades nothing in the preview or the
export (the Export dialog warns about it), but keeps its range, Color and keyframes, and you can
still edit, move, split or delete it.

To give several clips or adjustments the same look, right-click one whose grade has no keyframes
and choose **Copy grade**, then right-click another and choose **Paste grade**: it replaces that
grade and removes its keyframes, in one Undo step. Paste on a selected clip or adjustment applies to
everything selected.

### Animation controls

Color, Speed and Transform always show their capture diamonds while the section is expanded, Color and Transform with adjacent per-setting **Previous/Next** buttons; there is no Animate toggle and no stored preference. Each expanded section has one keyframe line with the **number of keyframes**, one **Previous/Next** pair over the same set and **Reset**. The line is hidden while the section is collapsed; the title row and its help stay reachable. Rendering, retained keyframes and read-only constraints never depend on what is shown.

Color and Transform capture buttons have adjacent per-setting **Previous/Next** buttons
because not every setting is enabled at every keyframe; Speed has a single setting, so its
keyframe line's pair is enough. Each section's keyframe line counts the keyframes its single **Previous/Next** pair visits. Color visits any scalar
color, HDR or Local contrast keyframe of the clip grade or adjustment it edits. Speed visits **all retained custom
speed source keyframes of the selected clip**, including off-trim keyframes and the
original exclusive OUT, previewing the nearest mapped image.
Speed keeps a clip-local stored-source selection, so several stored keyframes can be visited
even when they preview the same first/last image. Transform visits all the track's Transform keyframes,
including those after the duration, with its own track-local selection. Enabled setting chips
in stored Color keyframe rows retain their per-channel arrows too. All main and stored
per-channel arrows visit only strictly earlier/later keyframes where that setting is nonnull,
including zero: the main arrows from the playhead, a chip's from its own row. Main capture always
uses the real displayed project/source frame, not a stored keyframe's time.

Clip keyframe, adjustment keyframe, Transform and custom clip-speed selectors all visibly read
**Easing**. Their contextual accessible names (such as **Clip keyframe easing N**)
and interpolation remain unchanged.

### Temperature and Tint

In the **Color** tab, **Temperature** and **Tint** open the Color group, for a clip grade or an
adjustment alike. They use
normalized **−2…2** and **−1…1**, neutral **0**, not Kelvin.
Positive Temperature warms, negative cools; positive Tint adds magenta, negative
adds green. Nonzero settings intentionally color grays. The common gain formula
runs in linear RGB before Exposure; it preserves neutral-white linear luminance
before clipping only, not final brightness or arbitrary colored pixels.

**Auto white balance**, under Tint in a clip's grade, removes a color cast at the playhead: it
measures the light in sixteen frames around it (up to a second each side, within the clip) and
keyframes the grade's Temperature and Tint at the image shown there, exactly as their diamonds
would, in one Undo step. Where the light changes during a flight, run it again further
on: Temperature and Tint then ease from one keyframe to the next. It removes cool casts
more than warm ones, so a sunset stays warm, and large uniform areas such as sky or sea
barely count. Rerun at a keyframe, it replaces only these two values. It needs the playhead on
the clip and its recording prepared; Escape cancels it.

**Shadow tint**, after Auto white balance, removes or adds a green/magenta cast in the dark
tones only, such as violet shadows lit by a blue sky on reddish rock and earth: lower it to green
them, raise it to add magenta. Like Tint it runs **−1…1**, neutral **0**, with the same
green → magenta slider, but it fades out towards brighter tones, so the sky and sunlit areas keep
their color. It can be keyframed like the other Color settings. Exact math:
[Shadow tint](design/TEMPERATURE_AND_TINT.md#shadow-tint).

Sliders, exact fields and the **Reset** icon beside each setting's name (or double-click the name) reset it to 0 and use the same main/stored
control rules as other scalar Color settings. Main diamonds come with adjacent per-setting Previous/Next buttons; the keyframe line visits
every Color keyframe, while main and stored-setting chip arrows visit individual
channels. Without keyframes, the sliders edit the grade's own values. With
keyframes, capture explicitly at the playhead before editing a setting that is not enabled there.
Removing the final keyed setting reveals the unchanged saved value. Slider
movement stays local until release; valid edits make one Undo step, invalid or
canceled edits apply nothing. Numeric entry retains its precision.

The **HSL ranges** and **Color curves** sections, below Color in the Color tab, belong to the
same clip grade or adjustment, but remain
static, with no animation diamonds. Pick a range or curve channel with its colored
square; Color curves shows all four curves together, editing only the selected one.
Color curves pass smoothly through their control
nodes without overshooting them. They follow scalar grading, so HSL's gray
protection does not undo Temperature/Tint coloring. The Original preview bypasses
all these Color stages, retaining Opacity and geometry. Exact processing:
[Temperature/Tint](design/TEMPERATURE_AND_TINT.md) and
[HSL/curves](design/HSL_AND_CURVES.md).

### Auto adjust

**Auto**, at the end of the Color keyframe line of a clip's grade, suggests a balanced
correction for the clip: it balances white, exposure, contrast, black and white points and
color, restoring footage shot flat, and opens dark shadow areas with Shadows. It raises
color with Saturation and Vibrance, which lifts muted colors more than strong ones; where
strong colors such as a blue sky fill much of the frame, it relies on Vibrance so they stay
close to how they were. It lowers only very colorful footage, with Saturation. Where shadows lit
by the sky turn violet, it greens them with Shadow tint, never making them more magenta.
First choose its **Source**, what it analyzes: **Playhead** (the second around it, with the
playhead on the clip), **This clip** (16 frames spread over the whole clip) or **Every clip on** the track (each clip
analyzed on its own, so each gets its own correction; Apply then reads **Apply to N clips**).
Keyframes always go to the selected clip only, at the playhead. Then choose how to **Apply as**:

- **Grade values** sets Temperature, Tint, Shadow tint, Saturation, Vibrance, Exposure, Brightness,
  Contrast, Highlights, Shadows, Whites and Blacks of the clip's grade (with Track, of each
  clip's grade). Settings a grade animates are left unchanged, and the popover lists them.
- **Keyframe** keys those twelve settings at the image shown at the playhead, from the
  Playhead source only. Run it again at other moments of a clip whose light changes: the
  keyframes follow the light between them. Once the grade animates any of the twelve, Auto
  starts with Playhead and Keyframe. After you change Source or Apply as, Auto keeps your choice
  from clip to clip, so you can grade clips one after another the same way.

The popover previews the result in the image. **Intensity** starts at 80%, the suggested
correction: lower it for a lighter touch, or raise it towards 100% for a stronger,
exaggerated look. Then **Apply** makes the change in one Undo step, even for every clip of a
track. **Cancel**, Escape or a click elsewhere leaves the grades as they were. Reopening Auto on
the same frames skips the analysis and starts at the intensity you last applied, so you can
change it later. The correction belongs to the clip, so it follows the shot when you trim, move
or reorder clips. Adjustments have no Auto: set their sliders yourself. See
[Auto adjust](design/AUTO_ADJUST.md).

### Match colors to a reference

**Match**, the first section of the **Color** tab for a clip, grades clips so they look like a
**reference**:

- a **timeline frame**, as its grade shows it: put the playhead on it and choose **Use playhead
  frame**, or right-click a clip and choose **Use as color reference** (its frame at the
  playhead, or its middle frame when the playhead is elsewhere);
- a **recording frame**, as shot: in **Source preview**, choose **Use as reference** at the
  frame shown;
- an **image**, as shot: import JPEG stills with **Import** (the **Images** filter of the
  Import dialog), then choose one in the **Images** section of the Media library to see it in
  **Source preview** and choose **Use as reference** there, or choose it under
  **Styles**. Images stay where they are, are never copied or changed, and never go on the
  timeline; **Remove from project** takes one out of the library;
- one of your **styles**, the look of your own finished edits: open **Styles**, choose one, or
  **Manage styles…** to register a style from up to 8 of your finished videos or JPEG stills in
  the footage folders (read where they are, never copied or changed) or delete one.

The section shows the reference with its image and remembers it for the project in this
browser, while you select other clips. Hold the image to see the reference in the preview at
full size, as the export renders it, and release to see your clip again. Then select the clip to
match, put the playhead on the
frame that should look like the reference, and choose **Match**. With several clips selected
(Ctrl-click), **Match N clips** matches each one, at the playhead when it is over the clip,
otherwise at its middle frame. A clip is never matched at the reference frame itself.

Match compares the two frames. When they show the same scene, such as two moments of one flight
over the same ridge, it matches them picture to picture. When the scenes differ, it gives the
clip the reference's light and look instead: copying the statistics of a sky onto a forest
would darken or wash it out. A line under the result says which it did.

The result is previewed in the image. **Intensity** moves each clip from its grade (0%) to the
match (100%). **Apply** sets the twelve settings Auto sets in each clip's grade in one Undo step,
or with **Keyframe at playhead** keys them there for one clip, so you can match a clip at
several frames whose light changes. Animated settings are left unchanged and listed. A clip
whose HSL, curves, HDR or Local contrast you never changed also takes the reference's (HSL
without its hue shifts), plus red,
green and blue curves for what the settings cannot match, such as cool shadows under warm
highlights; the line **Also sets …** names them. What you set yourself is never changed, and
keyframes never set them. A clip taking HDR or Local contrast exports on the slower composited
path, like the reference.
Matching the shots of a sequence to one hero, then giving their shared look to one adjustment
over them, keeps later changes to the look in one place. See
[Color match](design/COLOR_MATCH.md).

### HDR

**HDR**, in the Effects group of the **Color** tab, opens shadows and recovers highlights
over large areas, like a tone-mapped look, while keeping local detail as it is; **0** is off
and **1** is the strongest.
It is an SDR effect, not HDR output, and can be keyframed like the other Color
settings. Nonzero or keyed HDR makes export use the slower composited path.
The Original preview bypasses it. Details: [detail filters](design/DETAIL_FILTERS.md#hdr-look).

**Local contrast**, just below HDR, raises or lowers the contrast between neighboring
areas and their surroundings, without changing their overall brightness; flat areas never
move. Together with HDR it gives the classic tone-mapped look. **0** is off, **+1** the strongest and
**−1** flattens each area towards its surroundings. It can be keyframed like the other
Color settings; nonzero or keyed Local contrast makes export use the slower composited
path, and the Original preview bypasses it. Details:
[local contrast](design/DETAIL_FILTERS.md#local-contrast).

### Show the original image

The **Timeline preview** heading has a native **Original** button, accessible as
**Show original preview**. The preview shows the image without Color and Detail
(with an **Original** badge) only while you hold it: press and hold the pointer, or
hold Enter/Space on the focused button, while paused or playing. Hold **Shift** as you
press it to bypass only clip grades (and Detail), or **Alt** for only adjustments;
the badge names what is bypassed. Releasing the
pointer (anywhere), the key, moving focus away or leaving the window restores the
graded preview. There is no global shortcut. **Source preview** is unchanged.

Original means the **composed timeline preview without grading**, not the untouched
recording, an original-resolution view or an isolated selected clip. It neutralizes all evaluated
color settings across enabled video tracks, including clip grades, adjustments
and both dissolve sources, and every clip's Sharpen, Clarity and Denoise. Exact observed source frames, retiming, track Opacity,
spatial geometry/coverage (Transform), visibility, black fades, stacking and music remain unchanged.

To judge one setting, hold the small **eye** after its Reset icon (Color, HSL, Detail and Transform settings, and
beside **Reset <channel>** for the shown curve): while you hold the pointer on it, the preview shows the image
without only that setting, animated or not, with a **Without <setting>** badge. Releasing restores it; nothing
is saved or added to Undo.

This is editor-only: holding never seeks, saves, enters Undo history, changes
exports, schema, proxies or originals, or adds decoders. Same-project seeks,
appearance edits and timing reloads keep the engine's mode while it is held; changing project or reloading
the editor with a fresh preview engine resets to normal graded preview.

### See a frame at full resolution

The preview shows the 720p editing proxies. To judge grading and detail (Sharpen, Clarity,
Denoise, Local contrast, HDR) as the 4K export will show them, pause and press **Full resolution**
in the **Timeline preview** heading (accessible as **Preview in full resolution**). PasCap renders
the playhead frame from the original recordings at 3840 × 2160, exactly as the 4K export composes
it; this takes a few seconds, or up to about a minute without a GPU, and **Cancel** stops it.

The frame then replaces the preview: **Fit** shows all of it, **100%** one frame pixel per screen
pixel; drag (or use the arrow keys) to move, scroll to zoom around the pointer, and double-click
to switch between Fit and 100%. Hold **Original** (with **Shift** or **Alt** as usual) to see the
same area without grading, then release to return to the graded frame; the switch is instant
because every version is rendered with it.

When the playhead moves or an edit changes that frame, the view shows **Out of date**: **Render
again** renders the playhead frame in place, keeping the zoom and position. **Close**, Escape,
pressing Full resolution again or playing closes it. Nothing is saved; exports, proxies and
originals are unchanged.

### Precise clip speed curves

![Clip Speed section with presets, a custom curve slowing from 1× to 0.4× and the selected keyframe's fields](images/guide-speed.jpg)

Select the clip and open **Clip → Speed**. Its keyframe line shows **N keyframes**,
one **Previous/Next** pair and **Reset** (constant 1×, removing the keyframes).
**Speed mode** offers **Constant speed** (with 0.25×–4× presets) or **Custom curve**.
In the **Speed ×** row, double-click the name to reset the editable rate to 1×.
Speed keyframes belong only to the selected clip, not to every clip in its video track.

- The **Keyframe Speed** circle (○/●) captures the rate at the displayed source
  frame with Linear easing, turning a constant clip into a one-keyframe curve, or
  removes the keyframe there. A capture retimes the clip, so preview follows the new
  keyframe. Removing the last keyframe keeps its rate as constant speed.
- In constant mode the **Speed ×** slider/field edits the rate. In curve mode it is
  read-only (dimmed, **Add a keyframe ◇ to edit**) unless a keyframe exists at the
  displayed source frame; it then edits that keyframe's rate. Sliders never create keyframes.
- Curve presets **Flat / Ramp up / Ramp down / Accelerate / Decelerate / Slow center /
  Fast center** replace this clip's keyframes. Ramp up and Ramp down place two
  keyframes at source IN and OUT: 0.5×→2× and 2×→0.5×.
- Drag graph keyframes horizontally for original source time and vertically for speed. The graph
  has a logarithmic 0.1×–8× axis; the vertical line is the displayed source frame.
- For precise edits, choose a keyframe in **Selected clip speed keyframe** and enter
  **Source frame**, **Speed ×** and **Easing**. Source frames use exact integer fields; Speed × pairs
  a slider with a field retaining the decimal precision you enter. Enter/blur applies,
  Escape restores. The trash beside the selector deletes the selected keyframe.
- Click the graph background or a keyframe to seek. The keyframe line's Previous/Next
  pair and the selector reach all retained clip source keyframes, including off-trim
  and original-exclusive-OUT keyframes. Each previews the
  nearest mapped image, with a separate stored-source selection that can advance
  even when the image stays the same. The original-OUT keyframe previews the last
  available image, never a frame beyond the recording.
- Graph-keyframe drag drafts preview live without saving, unlike value sliders.
  Valid release is one Undo; Escape, pointer cancellation/capture loss or window blur
  restores the prior edit.
  Red collisions or timing conflicts never merge, overwrite or shrink transitions.
- Focus a keyframe: arrows move one source frame or 0.01×; Shift moves ten frames
  or 0.1×. Enter seeks; Delete removes it (the last one leaves constant speed).
- Keyframes retain original source positions through trims, moves to other tracks,
  splits and marked cuts; duplicated/split clips have independent curves. A clip's
  duration depends only on its own speed and source range. No generated slow-motion
  frames or optical flow are added.

Details: [SPEED_AND_AUDIO.md](SPEED_AND_AUDIO.md#precise-clip-curve-editor).

### Play a clip backwards

Tick **Reverse** in **Clip → Speed** to play the clip from its last frame back to
its first; untick it to restore forward playback. Each toggle is one Undo step and the
clip keeps its length, place and speed keyframes: a slow-motion moment stays on the
same footage. The clip label reads **reverse** and the Speed badge shows ◂.

Timeline edits act on what you see: the left handle and **Trim start** (Q) remove the
end of the recording, the right handle and **Trim end** (W) its beginning. Split and
**Cut range** keep every piece reversed; Duplicate copies the setting. **Clip → Range**
and the speed graph still show the recording in its original order.

Details: [SPEED_AND_AUDIO.md](SPEED_AND_AUDIO.md#reverse).

### Crop, scale, translate and rotate a track

Select a video track (or one of its clips) and open **Track → Transform** (collapsed
initially, the first Track section). Transform belongs to the whole track, applies to every
clip on it (both sources of a dissolve too) and works on an empty track; its controls work like
the Color section's. Its nine
controls are **Crop left / Crop right / Crop top / Crop bottom / Scale / Translate X /
Translate Y / Rotation ° / Opacity**, each with a native slider and exact number field.
Scale preserves aspect and accepts **0.1–8**. Translation accepts **−2–2** as
fractions of the whole output width/height, not source pixels. Rotation is
clockwise, **−180°–180°**, around each image's center. Crop fractions each
stay within 0–1; a crop of 1, or opposite crops that meet or cross, display nothing. Cropping never refits or
recenters the retained image. Uncovered pixels from nonneutral transforms reveal
lower tracks; exact neutral geometry retains the old opaque black letterbox, whatever the
Opacity. **Opacity** reads **0–100%**, neutral **100%** (saved as 0–1), and its slider runs
from a checkerboard to solid: lower it to reveal the tracks below. It is coverage, not part of
any grade, and black fades never reduce it.

- Without keyframes, values edit the track's saved base. Click a setting's own blue triangle (for example **Keyframe Scale** or **Keyframe Opacity**) to capture that
  setting's evaluated value at the playhead; other settings
  stay unkeyed, or join the same keyframe with their own triangle. A keyed setting
  is read-only at a frame without its keyframe until captured; sliders
  never add keyframes, and unkeyed settings stay editable. Each setting also has
  **Previous/Next** buttons that visit only its own keyframes. Dragging a slider
  previews the result live; release commits one Undo step.
- Each setting interpolates between its own keyframes, using its own **Easing** at the
  keyframe on its left; a keyed setting overrides its base, holding before the first/after
  the last keyframe. Rotation interpolates
  numerically, not by shortest arc: +170° to −170° passes through 0°.
- At the end of the section, below the nine settings, a **Keyframes** list shows one row per
  Transform keyframe, exactly like Color's list: click anywhere on a row (or its timecode) to
  seek the nearest available frame; an **Outside duration** badge where it
  applies, a trash and its enabled settings, each with Previous/Next arrows. The keyframe
  line's **Previous/Next** pair and the rows reach all keyframes, including those after the
  duration; the current row is marked, and a keyframe after the duration is described above
  the list, with **Follow playhead**. A row's **Edit** (closed initially) holds **Timeline frame**, **Easing** and a
  slider/field per enabled setting, which edit that keyframe; time and
  value edits do not seek automatically.
  **Easing** sets every setting of the keyframe at once; when they should differ, choose
  **Per setting** and pick each one. Differing settings read **Mixed** and keep their
  per-setting choices visible. A setting added to a keyframe takes the Easing its other
  settings share, or Linear. The same applies to clip grade and adjustment keyframes in Color's
  keyframe list.
- Numeric Enter/blur applies exact values; Escape restores. Collisions,
  fractional frames and out-of-bounds values stay
  editable with errors, never silently clamp or overwrite. Escape, cancellation,
  capture loss or window blur cancels a slider drag without saving; keyboard adjustments
  are individual validated edits.
- A row's trash removes that whole keyframe. Removing a setting's last
  keyframe reveals its unchanged base. **Reset transform** works like Color's Reset:
  without keyframes it restores the neutral base (Opacity 100%); with keyframes it resets the
  enabled settings of the keyframe at the playhead, in one Undo step.

Up to **256** Transform keyframes belong to each video track, at absolute timeline frames.
Trims, moves, splits, cuts, duplicates
and Ripple never copy or shift them; a clip moved to another track adopts that track's
Transform and Opacity. Transform edits do not change timing,
grades, music, originals or proxies. Native Export supports these transforms through the
composited path; the diagnostic two-clip reference does not.
Details: [spatial transforms](design/SPATIAL_TRANSFORMS.md).

### Sharpen, clarity and denoise a clip

Select a clip and open **Clip → Detail** (collapsed initially, after Speed).
**Sharpen** (0–2) crisps fine edges without bright or dark outlines, **Clarity** (−1–1) adds midtone local contrast without halos along strong edges
or, below zero, softens it, and **Denoise** (0–1) smooths grain, and color blotches more
strongly, while keeping strong
edges. Each has a native slider and an exact field; 0 leaves the clip untouched.
Dragging a slider previews the result live in the image; releasing commits one Undo
step, and Escape cancels. Double-click a setting's name to reset it, or use
**Reset detail** for all three. Settings belong to this clip only, are not animated,
follow it to another track and are copied by Split, Cut range and Duplicate.

With several clips selected (Ctrl-click), **Clip → Detail** edits all of them: the controls show
the outlined clip's values, **Mixed** marks a setting the selected clips differ on, and a change
sets that setting on every selected clip in one Undo step, leaving their other settings as they were.

The filters work on the recording before the clip's grade, scaled to the image
height, so the 720p preview shows what both export profiles produce: a 4K export sharpens
what the preview sharpens, not grain finer than the preview can show. **Original**
hides them together with Color. To see them at 4K before exporting, use
[Full resolution](#see-a-frame-at-full-resolution). Any detail setting renders through the composited
exporter and makes it slower, especially in 4K. Details:
[detail filters](design/DETAIL_FILTERS.md).

### Seek keyframes from the timeline

Inside each clip rectangle, a clip grade's keyframes are amber **◆** markers on the footage the
clip shows (keyframes on trimmed-off footage stay in the Color list only). Click or focus one and
press Enter/Space to select its clip, seek that image and open the **Color** tab on **Clip**.
Drag it, or press ←/→ on it (Shift for ten), to move the keyframe with all its settings to
another source frame; a valid release is one Undo step, Escape or an occupied frame restores it,
and Delete removes it.

A boxed salmon **●** lane shows custom-speed source keyframes.
Positions follow authoritative retiming. Off-trim keyframes are omitted. An
exclusive-OUT boundary marker seeks the final available frame. Click or focus a
marker and press Enter/Space to select its clip, seek the nearest mapped image and open Clip → Speed.
Drag a marker, or press ←/→ on it (Shift for ten), to move that key to another original source frame; its easing stays, a valid release is one Undo step, and Escape or an occupied frame restores it. Moving a speed key retimes its clip, so the clip's duration can change; timing conflicts reject the move. Clicking edits nothing, and keyboard
events do not also run timeline shortcuts. Unlike the markers, stored Speed
navigation reaches all retained off-trim/original-OUT keyframes,
separately from the real frame used for capture.

Track Transform keyframes are boxed blue **▼** markers at the top of their track row,
at their project frames. Click or Enter
selects the track, seeks and opens **Track → Transform**; drag or ←/→ (Shift for ten) moves them
one project frame, one Undo step per release. Adjustments sit on the pinned adjustment track
under the ruler, with their keyframes as amber markers inside them.

### Animate Color with keyframes

![Color section of an animated clip grade: keyframe line, capture diamonds and per-setting Previous/Next buttons](images/guide-color.jpg)

The stored **Keyframes** list at the end of the **Color** section belongs to the clip grade or
adjustment the tab edits: **Clip keyframes** count in source frames of the recording,
**Adjustment keyframes** from the adjustment's start. It shows one row per keyframe with its
enabled-setting chips; Color's keyframe line counts and visits the same keyframes. **Animation
help** beside its heading combines animation and keyframe-timing guidance. Fifteen settings can
be keyed independently: the thirteen scalar color controls, including
Temperature, Tint, Shadow tint, Vibrance, Whites and Blacks, HDR (`hdr`) and Local contrast (`localContrast`).
HSL/curves remain static, Speed is clip-only and Opacity is keyed in **Track → Transform**. At
most 64 keyframes are allowed per clip grade or adjustment.

- Each main setting has a **hollow ◇ / filled ◆ diamond**
  with adjacent per-setting **Previous/Next** buttons.
  Hollow means inactive but
  clickable. Click at the **playhead** to capture/join that setting; click filled
  to disable only that keyed setting. Enabling the first setting creates the keyframe; removing
  the last enabled setting deletes it. Sliders never create implicit keyframes.
- With no keyframes, the sliders edit the grade's own values. Once a channel is animated, its
  value is read-only where it is not enabled, shown dimmed with a lock cue: click the hollow
  diamond first. Removing its final keyed setting reveals its existing unkeyed value, not a
  new default or the removed keyframe's value.
- Each enabled setting has its own Easing at a keyframe, and every channel interpolates to its **own next
  keyframe with that setting enabled**, skipping unrelated settings; its endpoints hold outside
  that interval. A single keyframe therefore overrides that channel across the whole clip or
  adjustment.
- To keep an earlier look up to a change, key the setting one frame before the change with
  **Hold** Easing. To return to a neutral look over a stretch of time, use an adjustment or
  **Reset**.
- The per-channel native **Previous/Next** arrows beside main diamonds and on enabled setting chips in stored Color keyframe rows visit only that
  channel's strictly earlier/later keyframes where it is nonnull, including zero-valued
  ones. They are disabled without a neighbor/project or during a document draft.
  Navigation keeps the chosen Properties tab and the activated button's focus; it
  does not save or create Undo history.

### Move and edit keyframes

A clip grade keyframe moves with its clip; drag its amber marker, or use the **Edit** disclosure
on its row of Color's keyframe list, to change its source frame. An adjustment keyframe moves
with its adjustment; its row's **Frame in adjustment** field changes its place, counted from the
adjustment's start. Transform keyframes move by dragging their blue markers: all enabled
settings, values and easing move together, and a valid release is one Undo step. With Snap on,
pointer movement snaps within eight pixels at the captured zoom to captured
clip/music/transition boundaries, bookmarks and the playhead; **Alt** bypasses it. Focused
marker **←/→** moves one frame, **Shift+←/→** ten, without snapping or also stepping the
playhead/nudging a clip. Each row's **Edit** disclosure provides exact time/value editing with
Enter/blur to apply and Escape to restore.

The keyframe lists have no outer disclosure or list expansion preference.
Nested keyframe details remain collapsible; drafts and input identity survive keyframe
reordering and Undo.

Stored keyed settings use the same sliders and individual
resets as the main controls, with one precise numeric field to the right of each
slider as the sole numeric value display (Transform Opacity uses 0–100%, neutral 100%, in
both contexts; saved values remain 0–1). These controls edit only an existing keyed setting at that
stored keyframe; they never implicitly enable a setting. Each accepted value/reset is
one Undo step and leaves the keyframe's time, every Easing, other enabled settings and
saved values unchanged. Invalid or out-of-bounds numeric drafts remain editable
with errors.

Occupied frames never merge or overwrite keyframes. A red collision
rejects the entire final move, not just one setting or an earlier
valid draft. Escape, pointer cancellation, lost capture or window blur restores the
document/preview/scroll; pointer previews never enter autosave or history.

Keyframes on trimmed-off footage, outside an adjustment's range or after the project end stay
stored and list-editable. Going to one shows the nearest image of its clip or adjustment, or,
for a Transform keyframe after the end, the last frame, with **Follow playhead** to return; main
setting values, diamonds and capture always use the **playhead**. Transform keyframes after the
last clip keep their timeline markers at their own time; the timeline scrolls far enough to
reach them, but keyframes alone do not extend playback beyond project duration (the maximum
video/music OUT), and moving one never retimes a clip.
Trim, cut, move, split, duplicate and ripple **never copy or shift Transform keyframes or
adjustments**; clip grade keyframes stay on their footage.

Current animation semantics: [LAYERS_AND_KEYFRAMES.md](LAYERS_AND_KEYFRAMES.md).
Grading equations: [COLOR_AND_TIMING.md](COLOR_AND_TIMING.md#color).
Retiming: [SPEED_AND_AUDIO.md](SPEED_AND_AUDIO.md).

## Add music and export

![A music clip under the video track with its sections, beats and hits, and cuts placed on them](images/guide-music.jpg)

Source-video audio is not used. Import music like video: **Import** in the Media
panel, or **Import music** in **Audio → Music**, which opens the same dialog showing
only music. Wait for preparation,
then choose **Add music track** and pick the file, or drag it from **Media → Music**
onto the music lanes. Importing alone never places music. The trash on the file in
**Media → Music** removes that recording (and, after confirmation, its music
clips) from this project. No soundtrack is
supplied; use music you own or have permission to use and keep private paths private.

**Listen before placing.** Click a music file in **Media → Music** to open it in **Source preview** (it replaces a
recording shown there; hovering a recording does not interrupt it). The large view shows 20 s
around the play position, its beats, hits and sections drawn large enough to read (**−**/**+**
change it from 5 to 80 s); the strip below shows the whole file like a music clip on the
timeline, framing the zoomed part. Under the strip, a line tells what plays at the play
position, and **Section**, **Downbeat** and **Strong hit** arrows jump to the previous or next
one. **Play / Pause** (or Space) plays it from the play position; click or drag on either view
to move that position, which pauses. Like for recordings, **Range** plays from IN to OUT
and **Whole** the whole file; playback stops at the end, without looping. Set **IN/OUT** with
the handles or **I**/**O** at the play position (marking does not pause); the reset icon
restores the whole file. This range is not saved: it only chooses what **Add music clip**
adds, as a new clip after the last clip of the selected music clip's track (else the first
track, else a new track at the start), one Undo step. Listening never edits, saves or
creates history. Music in Source preview and the timeline never play at once: starting
one pauses the other, and leaving the Source tab pauses the music. A file not prepared yet,
still preparing, failed or with its original missing says why it cannot play. Escape or
the × closes Source preview.

If music was moved, **Relink** its **Original missing** file in Media → Music to keep
its music clips and cache (see above). Importing the new location instead creates a
separate entry that prepares its own cache and leaves the old entry and projects
untouched. Reimporting the same unchanged path reuses its entry.

Use up to **eight independent music tracks**, each holding up to **eight clips**, including
several from the same recording. Click a music clip on the timeline, or choose its track in
**Music track** and the clip in **Clip**, to edit it; **Add music track** adds a track
from a ready music file, **+ Clip** adds a clip after the track's last one, and
**Recording** changes the selected clip's file. Dragging a ready file onto a music track
adds a clip there. The trash actions **Delete selected music clip** and **Delete selected
music track** remove only that clip or track; Undo restores it. Selection creates no
save/history entry, and editing/removing one clip or track leaves all others unchanged.
A music track has its own native **gain dB** slider with an exact numeric field, fade in
and out at its start and end, and **Ripple**, which plays its clips one after another
like a video track. Each clip has its own waveform placement/edge trims, source IN/OUT,
start/duration and **Loop selected source range**. Without looping, duration must fit its
source range; looping repeats only it. Between clips, **Transitions** choose a **Cut**, a
**Crossfade** (the clips overlap, one fading out while the other fades in), a **Fade through silence** or a **Fade through silence with pause** (a **Fade** length, then a silent **Pause** before the next clip starts), with its length; the boundary button on the timeline opens it.
Independent drafts never apply to another clip or track.
Each accepted edit or completed gesture is one Undo step; invalid/canceled edits
are atomic and never silently clamp timing, save a draft or change other tracks.

Overlapping music sums linearly after each clip's gain/fades, with **one hard
clamp to −1–1 after the complete sum**, not per track. There is no loudness
normalization, ducking, effect or video-speed retiming of music. Preview uses one
AudioContext/worklet/output clock and one bounded mixed PCM queue, not full-file
buffers or per-track clocks/queues. Selected-range loops continue without a
music restart; genuine video buffering or audio read/processor failures stay explicit.
If an older prepared recording lacks the current PCM cache, **Audio → Music →
Retry recording name** explicitly prepares it. No startup/library read starts that
job, and older caches/originals remain untouched. This cache needs about 11.52 MB
per minute; video-proxy/PCM cache formats are unchanged.

**Music can extend the project.** Duration is the maximum of every retimed video
clip OUT and every music clip start + duration. Video closing fades remain at their
clip OUTs, then the picture is black while music continues and fades at each
music clip's own end. Native export uses the composited path for this black tail and
pads/trims mixed AAC to full project duration, never freezing the last image.
Music-only preview is black; export requires at least one retained video clip.

Choose **Export** for a **1280×720 draft** or **3840×2160 final**, H.264 SDR BT.709
from originals, with optional 48 kHz AAC music. The quality cards show the selected
preset and one line shows free space on the export drive; the advisory planning
allowance and its meter are in **Storage details**. Actual
compression/disk use can differ: this is not a guarantee or fixed-GB bound.
Use **Storage details** for the output location and assumptions, **Refresh storage
check** after freeing space, or **Retry storage check** after a mount/check error.
A tight-space warning is advisory; below the minimum start reserve, export is
disabled. Low-space failure preserves originals, edits and completed exports.
Submission captures an immutable
snapshot: later edits cannot change that render. The **Output name** field defaults
to the project title plus quality (for example `Flight · 720p`) until edited; it
labels the job and names the downloaded `.mp4` (1–100 characters, no slashes or
control characters). It never chooses a folder or overwrites a file: each export
keeps its own output directory. Activity exposes progress, a rough
time remaining for a running export ("about 5 min left", shown once enough progress has
been observed, never a guarantee), cancellation and verified MP4/receipt links.
**Canceling…** is pending until
confirmed; a failed status read keeps known jobs and never resubmits the export.
Successful outputs survive later failures/restarts; interrupted exports are not
resumed or published as finished. Long 4K/composited renders can need substantial
scratch disk and CPU time; short tests do not qualify long-flight throughput.
See [SPEED_AND_AUDIO.md](SPEED_AND_AUDIO.md) and
[Properties panel and resource limits](LAYERS_AND_KEYFRAMES.md#properties-panel-and-resource-limits).
The [multiple-music contract](design/MULTIPLE_MUSIC.md) specifies schema, mixing,
resources and pending acceptance; this guide does not claim those tests passed.

## Auto edit (experimental)

![Auto edit report: the cut's summary and why each clip was chosen](images/guide-auto-edit.jpg)

**Auto edit** builds a first cut for you in a minute or two, without an AI model. Open **Hand off**
in the header: its music, target length, number of clips, look and steady-range limits apply to
Auto edit too. In its **Auto edit** section choose:

- **Pace**: **Calm**, **Balanced** or **Energetic** clip lengths.
- **Order**: **As filmed** (recordings in the order of their names, an establishing shot first) or
  **By energy** (the liveliest shots on the loudest music).
- **Transitions**: **Mixed** (cuts, dissolves in quiet sections and between takes of one subject,
  fades through black in silences), **Cuts only**, or **Soft** (dissolves everywhere but at peaks).
- **Grade**: **Auto + match** (Auto on each clip, then every clip matched to the chosen **Look**,
  else to the clip most like the others), **Auto only**, or **None**.

Then choose **Auto edit**. It uses prepared recordings whose camera motion is analyzed and, to cut
on the music, analyzed music: **What PasCap can use** prepares and analyzes what is missing.

Auto edit never changes your project. It makes a copy, “<title> · Auto edit”, with one Ripple
track **Auto edit** and the music it follows (a music recording that is not on the timeline is
placed from its start). It takes the steady stretches inside the ranges you kept, looks at three
frames of each, groups takes of one subject so only the best is used, and fills the music: its
sections, downbeats and strong hits set where the cuts fall, with clips of about 6 seconds on quiet
music and 3 to 4 at a peak at **Balanced** pace. When your footage cannot fill the music, clips
get a little longer, weaker shots fill in, and at last the cut ends sooner, with the music fading
out with it.

When it finishes, **Open the auto edit** (or **Open** in Activity) opens the copy with its report:
each clip with its recording, music section and why it was chosen, the takes left out as
duplicates, and notes such as a weaker shot to replace. **Show clip N** selects a clip on the
timeline. **Try again** replaces the cut with the next-best alternative (other shots, or other parts
of them); **Undo** brings the previous cut back. **Report** in the header shows the report again
later in this browser. Auto edit cannot see what a shot shows: replace the shots you disagree with
like any clip, or hand the copy to an assistant, which starts from an auto edit too.

## Edit with an assistant (experimental)

An AI assistant in an MCP client such as VS Code can read a project, look at it through
stills and contact sheets, and edit it with the same commands as the editor. Connect the
client to `http://127.0.0.1:4318/mcp` with the token in `.pascap/mcp-token`
([setup](DEVELOPMENT.md#mcp-endpoint)). In VS Code chat, `/mcp.pascap.rough_cut` followed by
what you want starts the assistant on PasCap's step-by-step guide to a first cut. It never
imports, prepares, exports or deletes
anything. Before editing, the assistant starts a session on the project: PasCap keeps a
checkpoint of the project as it was, and only the assistant can save it until it finishes or
you take the project back. You can also start it yourself with **Hand off** in the header:
write what you want, optionally pick the music track, length, allowed camera movement and
number of clips, and check what PasCap can use (prepare or analyze missing
recordings there). Meanwhile a banner says **An assistant is editing this project** and
the editor follows its changes without letting you edit, moving the preview to what it just
changed; **Take over** ends the session and
gives the project back to you. When the session ends, the banner shows the assistant's notes,
and **Restore project before session** returns the project to how it was when the session
started (the assistant's version is kept as a checkpoint too); **Open as new project** opens
that earlier state as a separate project instead. Clips the
assistant adds stay inside the ranges you kept in Source preview.

**Checkpoints** (header) keeps a copy of the project as it is saved, without an assistant: give it an
optional name and choose **Checkpoint**. Each saved checkpoint offers **Restore**, which replaces
the project in one step after checkpointing its current state (so you can come back to it), and
**Open as new project**, which opens it as a separate project and leaves this one unchanged.
PasCap keeps the most recent checkpoints of a project (five unless the service sets another count),
including those it takes before an assistant session and before a restore. It never keeps the same
content twice: if the project is unchanged since a checkpoint, that one is reused (restoring the same
checkpoint again adds nothing). Restore is unavailable
while an assistant is editing: take the project back first.

## Workspace and keyboard

Use **Clip** for the selected clip's **Speed**, **Detail**, **Range** and **Placement**;
**Color** for the grade of the selected clip or adjustment (Color, HSL ranges,
Color curves and their keyframes); **Track** for what the whole video track owns (Transform
with Opacity, transitions and fades); and **Audio** for music. Each tab names its scope at the top.
Selecting a clip or a populated/empty video track preserves the chosen tab and updates
its context safely. Switching tabs hides rather than unmounts content, retaining
drafts within the same editing context; changing the edited track, clip or adjustment refreshes its
fields rather than applying a previous context's draft to the new selection.
Explicit boundary buttons open Track with that boundary expanded.

Viewer and Properties tabs share one native-button appearance and retain their
arrow/Home/End navigation.
Trash icons delete; × closes or dismisses. Icon-only actions keep accessible names
and tooltips. See the [editor control catalog](design/EDITOR_CONTROLS.md#vocabulary) for
control conventions and vocabulary.

**Expand all / Collapse all** is an icon button on the Properties panel tab bar for the
visible tab: Clip's **Speed**, **Detail**, **Range** and **Placement**; Color's
**Color**, **HSL ranges** and **Color curves**; Track's **Transform**, **Transitions** and
**Fades**; Audio's **Music**. Other
tabs, nested disclosures and help remain unchanged.

The header directly exposes keyboard help. **Workspace options** holds Reset layout
and Diagnostics. Media and the Properties panel collapse to the side with the panel icon at
the right of their heading (**Collapse Media panel** / **Collapse Properties panel**),
leaving a slim labeled strip that expands them again.
Panels are bordered tiles separated by 6 px gutters, including below the header and above the Activity bar, that are also the resize dividers.
Drag panel dividers or use focused arrows; double-click/Home resets a divider and
Escape cancels its drag. PasCap is designed for browser windows of at least
1280 × 720; narrower windows use one side drawer at a time.
Layout/section preferences do not change rendering. Numbers/titles apply on
Enter/blur, Escape restores, and invalid text remains editable. Numeric values retain
full entered precision, independent of slider steps, without clamping or rounding.
Color, Opacity/Transform, playback rates and gain use a native slider with one adjacent exact
numeric field in both main and stored controls, not read-only outputs or number-only
layouts. Dragging a Color, Opacity, HSL or Transform slider (main or stored) previews the draft value in the image, coalesced to the display rate, without any document, history, autosave or Properties change, and without restarting music. Release commits one validated edit and one Undo step. Escape, pointer cancellation, lost capture, window blur or an invalid value restores the control and the preview. Other sliders (speed, gain) keep their release-only image update. Each keyboard slider
adjustment is an individual validated edit. **Clip → Range** uses the full-original
bar and exact timecode text fields described above. Other integer source/timeline
frames, durations and fades retain exact native numeric steppers and timecode
feedback, not arbitrary timing sliders. Source-review paired IN/OUT applies as
a pair on Enter or when focus leaves both fields; Escape restores unapplied drafts.

Clip shows the selected clip/video track first; section readouts and dots
indicate adjusted settings without expanding everything. Animated channels use
an amber curve/diamond: dashed between keyframes, filled when the setting is enabled
at the playhead. **Animation help** beside Color's **Keyframes** heading explains scope,
capture and keyframe timing; there is no separate Keyframe timing help button.
All fifteen grade settings and the nine Transform settings retain their unkeyed values, explicit
capture and stored-keyframe editing.
Search/filter clear actions,
mixed select-all and always-visible media Add simplify the library. The Media heading shows
the number of recordings (video icon) and, joined to it, their total duration (clock icon;
minutes keep counting past
an hour); it covers every recording in the project's bin, whatever the search or filter,
and is absent while the bin is empty. Once any recording has kept ranges, the duration they keep
comes first, in accent color: `kept/total`, where a recording without kept ranges counts in full.
A narrow Media panel drops the tenths of that pair; its tooltip keeps them.

Inline help is a small **? button**, not an expandable text section. Find it
beside the relevant title—**Speed**, **Range**, **Placement**,
**Color**, **Transitions**, **Fades**
or **Range & placement**—even when that section is collapsed. Help and expansion
are separate buttons; no scrolling to the end of a section is needed. Startup
details are next to **Preview needs attention**.

Each help is two short sentences plus a tip: what the setting does and what to try.
Exact behavior lives in this guide, reached from the **Learn more** link that ends
every help except startup details.

Hover or focus to preview it; click, Enter or Space to keep it open while moving away.
You can move the pointer into the help to read it, or press Down arrow to focus
and scroll its text. Escape or a click elsewhere closes it; Escape closes help
before canceling an input draft. Hovering help never applies a field or edits
the project. A deliberate click away from a number still applies a valid draft
once, as usual. Settings, each keyframe's nested **Edit**, music placement and
storage/render breakdowns remain their existing expandable controls, not help buttons.

| Context                                     | Shortcut                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Timeline play/seek                          | Space; ←/→ one frame; Shift+←/→ ten; Home/End; F to fit                                       |
| Split / quick trim                          | S / Q / W                                                                                     |
| Unwanted timeline range                     | Drag on the ruler; Delete cuts; Escape clears the range                                       |
| Bookmarks                                   | M adds at the playhead; Shift+↑/↓ previous/next; focused: arrows move, Delete removes         |
| Clip actions                                | Ctrl+D duplicate (or right-click the clip); Delete/Backspace remove                           |
| Several clips                               | Ctrl-click adds/removes a clip; drag one to move all; Delete and Alt+←/→ act on all           |
| Several transitions                         | Ctrl-click boundary buttons or Track → Transitions rows; a change sets all of them            |
| Range on one track                          | Shift-click a clip or transition: selects the clips and transitions from the last one clicked |
| Session history                             | Ctrl+Z; Ctrl+Shift+Z or Ctrl+Y redo                                                           |
| Positioned clip / first Ripple anchor nudge | Alt+←/→ one frame; Alt+Shift+←/→ ten; later Ripple starts require Ripple off                  |
| Focused trim handle                         | Arrows one source frame; Shift ten; left Home/right End restore                               |
| Focused keyframe marker                     | Arrows one frame (clip grade: source frame); Shift ten; Enter selects/seeks; Delete removes   |
| Focused source review                       | I/O marks the source range, not the timeline range                                            |
| Shortcut guide                              | ? outside form/modal/source controls                                                          |

Keyboard actions respect text and number fields, source controls, dialogs and a control
reached with Tab. After a click on a button, tab, checkbox or slider, Space still
plays or pauses. On the **Source preview** tab, Space plays or pauses the source preview
(the recording, or the music file shown there) instead of the timeline. Click the preview timecode for an exact frame or **MM:SS:FF** at 30 fps
NDF; this display is not wall-clock duration at 30000/1001 fps. Undo/Redo is session
history, not a persistent project revision browser.

## Save and recover

Serial autosave writes committed edits locally with revision checks; valid pointer
release commits once, not every movement. Project switching waits for saving;
switching/export is blocked while autosave remains dirty or failed.

If **Save error** appears, keep the editor open: the unsaved document/history stays
in memory and automatic write retries stop. **Retry save** is offered only for
recoverable transport/server errors. On a revision conflict, **Review latest save**
offers keeping the draft, **Download unsaved project**, or explicitly discarding
local changes and reloading. It never silently overwrites or rebases another save.
Download before discarding; the JSON snapshot can be opened later with **Open project
file…** in Projects, as a new project. Unapplied input/pointer drafts are
not committed project edits.

`beforeunload` can warn about unsaved changes and dirty controls, but cannot protect
against forced browser/laptop shutdown. Wait for **Saved locally** or download the
unsaved snapshot; there is no crash-proof draft database. Do not run two services
against the same data directory. **Retry connecting**, **Retry preview** and Activity
**Refresh** recover reads without submitting hidden writes or duplicate jobs.
If deferred preview/Properties code fails to load, **Reload editor** saves pending
committed edits before reloading; a save error blocks it. **Download project**
keeps a strict snapshot available for recovery. Unapplied control drafts remain
separate from committed project edits.
Full recovery contract: [WORKSPACE_AND_RECOVERY.md](WORKSPACE_AND_RECOVERY.md).
