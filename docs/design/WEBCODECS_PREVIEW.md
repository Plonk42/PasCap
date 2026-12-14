# WebCodecs preview decoding

Current contract for [#148](https://github.com/Plonk42/PasCap/issues/148): timeline
preview and source review decode prepared editing proxies with WebCodecs
`VideoDecoder`, not `<video>` elements. Each decoded image is identified by its
exact source frame from the moment it is decoded, so the preview never infers
identity from media-element time, video-frame callbacks or seeking heuristics.
This describes the implementation contract, not intended-GPU or long-flight
qualification ([#6](https://github.com/Plonk42/PasCap/issues/6),
[#7](https://github.com/Plonk42/PasCap/issues/7),
[#8](https://github.com/Plonk42/PasCap/issues/8)).

Implementation authorities: [proxy index](../../src/preview/proxy-index.ts),
[reader](../../src/preview/video-source.ts), [worker entry](../../src/preview/video-reader.ts),
[protocol](../../src/preview/video-protocol.ts), [page client](../../src/preview/video-streams.ts),
[engine](../../src/preview/engine.ts), [compositor](../../src/preview/compositor.ts)
and [source playback](../../src/web/source-transport.ts).

## Editing proxy contract

Preview reads only the verified editing proxy, never an original, through the
existing guarded byte-range route. Proxies are already prepared as faststart
H.264 MP4 with a 15-frame closed GOP, no B-frames and the recording's own frame timestamps (timescale 30000,
or the rate's numerator for 24000/1001, 48000/1001 and 60000/1001); the
proxy format is unchanged for 30000/1001 recordings. The reader reads the first 64 KiB, locates `moov`
(reading the rest of it when larger) and builds a sample index: byte offset,
size and keyframe flag for every frame. It requires:

- `moov` before `mdat` (faststart);
- exactly one H.264 (`avc1`/`avc3`) video track with an `avcC` description;
- no edit offset (edit-list media time 0) and no composition offsets
  (no reordered frames);
- one uniform frame duration of an accepted recording rate (`SOURCE_FRAME_RATES`) and strictly increasing
  sample offsets;
- a keyframe as the first sample.

A violation is an explicit error naming the problem and asking to prepare the
recording again; there is no fallback decoder. Source frame _n_ of a recording is
proxy sample _n_. Each worker caches the indexes of at most 16 proxies.

## Reader worker

Each viewer owns one dedicated module worker (`pascap-video-reader`), which owns
the range reads, the indexes and one `VideoDecoder` per **decoder lane**. The
page sends `start`, `extend`, `credit` and `stop` commands; the worker posts
`frame` reports, transferring each `VideoFrame` with its exact source frame and
the lane's stream generation, or a `failed` report.

- A stream is an ascending list of wanted source frames (descending for a
  [reversed lane](#reversed-lanes)). The worker decodes from
  the keyframe at or before each wanted frame, never earlier than its current
  position, so it skips whole GOPs between distant wanted frames. Frames that are
  decoded but not wanted are closed in the worker immediately.
- Reads are bounded ranges of at most 32 frames that never cross the next
  keyframe; the decoder queue holds at most eight chunks.
- **Credits** bound memory: a lane may have at most six frames decoded but not
  yet returned (queued in the page or in flight). The page returns one credit for
  each frame it presents, passes or supersedes, together with the source frame the
  clock needs (`needed`), so a late lane skips frames the clock has already passed
  instead of decoding them.
- `stop` (or a new `start`) increments the generation: stale reports are closed
  on arrival, never shown. A completed stream flushes its decoder.
- A failed range read, a range request answered with the whole file, a frame
  beyond the proxy, an unsupported codec configuration or a decoder error is a
  `failed` report for that lane, surfaced as a preview error.

### Reversed lanes

A stream started with `reverse` lists its wanted frames **descending**, for a
[reversed clip](../SPEED_AND_AUDIO.md#reverse). H.264 decodes only forward, so the
worker takes the GOP of the highest wanted frame, decodes it from its keyframe up to
that frame, keeps at most **six** (`REVERSE_GROUP_FRAMES`) of its highest wanted
frames, flushes the decoder and posts them highest first under the same credits.
Wanted frames below those six are decoded again from the same keyframe on a later
pass, so a 15-frame GOP played backwards at 1× costs 27 decodes for 15 frames. The
next pass starts only once the held frames are posted, bounding a reversed lane to
**12** decoded frames: six held in the worker plus six outstanding. The credit’s
`needed` frame skips frames the clock has passed, which are above it when reversed;
whole passed GOPs are never decoded.

## Timeline engine

The engine allocates **two decoder lanes per video track, up to 16 for eight
tracks**, each with one compositor texture. A lane is assigned to a clip, not to a
fixed A/B role: each scheduling pass keeps lanes on the clips active at the
current frame, then gives free lanes to each enabled track's next clip so a cut
or dissolve can start from prefilled frames.

- Each lane's stream requests the clip's exact source frames for the next 60
  output frames, extended when fewer than 30 remain. Slow motion's repeated
  source frames are requested once; a held image is reused.
- Paused seeks start a one-frame stream per active clip, wait for that exact
  frame, upload it and stop. A lane already showing the exact recording and
  source frame keeps its texture without decoding again. The previous image stays
  meanwhile; the seeking overlay appears only after 250 ms without a new image,
  and the buffering overlay after 250 ms of continuous waiting, so scrubbing does
  not blink.
- Play prefills up to three frames per active clip, starts music when present
  and anchors the clock at the requested frame.
- Every animation frame, the clock frame is sampled. Frames the clock has passed
  are closed and credited; the exact required frame of each active clip is
  uploaded. The surface is redrawn only when sources or evaluated composition
  values change, as before.
- While Source preview hides the Timeline preview, the engine keeps its clock,
  music, decoders and uploads but draws nothing: a canvas that is not displayed
  never throttles its draws, so a software renderer would queue unbounded work
  that stalls the whole browser. Showing it again draws the current frame from the
  uploaded textures, without decoding. Pixel capture still draws.
- **Buffering** means a required decoded frame is not yet available. The
  previous image remains on screen. Without music, the wall clock holds at that
  frame and resumes from it once every frame is present. With music, the audio
  clock continues and late frames are dropped through credit minimums; video
  rejoins at the current audio frame. Music restarts only when its own clock
  synchronization fails.
- If a required frame has not arrived after five seconds of buffering, playback
  stops with **Video decoder _N_ did not deliver source frame _S_ within 5
  seconds.** A reader failure stops playback with its own message.
- **Playing** promises an image within one frame of the clock. When a draw itself
  outlasts a frame on a slow renderer, the status is **Catching up with the clock**
  instead, without counting a decoder stall; the next frame is drawn at the clock.
  While playing, status snapshots are published only by the display tick right
  after it draws, so holding Original or a new subscriber never receives an image
  drawn before the clock moved on.
- **Shader programs** link in the background when the browser supports parallel
  shader compilation (`KHR_parallel_shader_compile`), so a link never freezes the
  page. A draw whose program is still linking draws nothing and the previous image
  stays: a paused seek or edit shows its frame once the link finishes, Play starts
  its clock only after its first frames' programs have linked, and during playback
  the status is **Preparing the preview** while the clock continues. The variants a
  document can use (its detail, HSL/curves, two-source transitions and clip grades
  under adjustments) link one at a time after one second of paused idle, never
  while seeks or playback need the GPU. Without the extension, they link
  synchronously when an edit first needs them. Pixel capture waits for its links.
- Pause, seek, timing edits, project changes and disposal stop the affected
  streams; their in-flight frames are discarded by generation.

Diagnostics report decoded, queued and dropped frames, stalls (mid-clip and at clip
boundaries) and total stall time. WebGL context loss stops playback and releases
every lane.

### Timeline scrubbing

Editor seeks (the playhead handle, ruler clicks and range drags, keyboard steps and
navigation) are paused seeks with a latest-wins rule ([#224](https://github.com/Plonk42/PasCap/issues/224)).
Every drawn image is the exact composed frame of some project frame, drawn in request
order:

- While the frames of one seek decode, a newer request waits instead of canceling
  them: they are drawn, then the latest request. Requests in between are skipped.
- While requests keep arriving (one within the last 100 ms), the next image may be
  an intermediate frame: in the half of the way to the latest request nearest to it,
  at most one GOP before it, the frame whose sources need the fewest decodes from
  their keyframes (the proxy's closed 15-frame GOPs), when it needs at most half the
  request's decodes. One track then shows a keyframe; several tracks a frame where
  their sources are close to keyframes.
- Once no request has arrived for 100 ms, an intermediate frame still decoding gives
  way and the latest request is decoded exactly; the image then settles on it.
- When presenting a frame blocks the editor for more than 100 ms (software
  rendering), the next frame is chosen after that presentation, from the requests
  that arrived meanwhile.
- The seeking overlay appears only after 250 ms without a new image.

Playback, exact programmatic seeks, timing edits and project changes take over a
scrub as they do a seek. Decoder lanes, credits and the reader worker are unchanged.

## Source review

Source preview uses its own reader worker with one lane, drawing into a canvas
(`data-source-decoder`). Hover scrubbing and range handles request one exact
frame each. The frame being decoded is never canceled: it is drawn, then the
latest request, skipping the ones in between, so images always appear in request
order and a fast scrub keeps updating. A request that arrives while another frame
decodes, for a frame in another GOP, first shows a keyframe between the displayed
frame and it (a single decode): its GOP's keyframe when scrubbing forwards, the next
GOP's keyframe when scrubbing backwards, so images never jump against the scrub. It
then shows the exact frame unless a newer request has arrived; once the pointer
rests, the image is always the exact frame under it. Hover steps reach the source
preview directly, without re-rendering the editor. The previous image stays while
a frame decodes; only after 250 ms without a new image is it hidden behind
**Seeking frame _N_…**, so fast scrubbing does not blink. **Play** streams from the observed
frame, or IN, on a wall clock that holds while a frame is missing, stops on the
last included frame (OUT − 1) and never loops or plays audio. A frame missing for
five seconds fails with **Source playback did not deliver a frame within 5
seconds.** Closing, hiding or changing recording or project terminates the worker.

## Requirements and resources

The editor requires WebCodecs `VideoDecoder` with H.264 support, module workers,
WebGL2 and AudioWorklet. A missing capability is a preview error, not a fallback.

| Resource            | Bound                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------- |
| Timeline decoders   | Two per video track, at most 16, in one worker                                                                |
| Decoded frames      | At most six outstanding per decoder (page queue plus worker); reversed lanes also hold at most six of one GOP |
| Decoder input       | At most eight queued chunks per decoder; reads of at most 32 frames per GOP                                   |
| Proxy indexes       | At most 16 cached per worker                                                                                  |
| Source review       | One worker, one decoder, one 2D canvas                                                                        |
| Compositor textures | One per timeline decoder, reused across clips                                                                 |

Music, proxy preparation and the proxy format are unchanged.
