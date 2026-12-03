# Assistant rough cut through MCP

**Status: implemented (Phases 0–5), in `main` since 2026-10-22 (PR #262), and the contract
for the assistant's operations, MCP endpoint, sessions and Hand off.** The owner approved the
design on 2026-10-21 (see [decisions](#decisions-to-confirm)). Phase 6, the evaluation on
real flights, made two runs; the feedback of this first iteration is tracked in milestone
[v1.2 — MCP feedback based iteration](https://github.com/Plonk42/PasCap/milestone/11)
([#226](https://github.com/Plonk42/PasCap/issues/226),
[#243](https://github.com/Plonk42/PasCap/issues/243)).

## Goal

The user imports the flight's recordings, makes a first pass (removing whole recordings
from the project and keeping only the interesting parts of the others), chooses a music
recording, then **hands the project off** to an LLM. Through an MCP server the LLM:

1. picks the footage parts worth using, inside what the user kept: it may remove more,
   never add back what the user eliminated;
2. places them on one or more video tracks in a coherent order;
3. sets transitions and fades;
4. grades each track and tunes each clip's Sharpen/Clarity/Denoise, with Auto adjust or
   individual settings;
5. **aligns cuts and transitions with the music**, which needs a new music analysis in
   the service;
6. finishes with a complete project the user reviews and edits in the editor before
   exporting.

While working, the LLM checks its result through stills and contact sheets rendered by
the service from the same compositor as export, plus text summaries of the timeline.

Non-goals: the assistant never imports, relinks, prepares, exports or deletes anything;
it never touches originals; it does not drive the editor's UI; it produces no new
rendering path, schema-less data or defaults. Export, project deletion and real-media
jobs stay with the user.

## What exists today

The pieces of current code the assistant reuses.

| Area                         | Today                                                                                                                                                                                                                                                                             | Use by the assistant                                                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project document             | Strict Zod schema ([model](../../src/shared/model.ts)); one JSON per project; `save_project` with `expectedRevision`, 409 on a stale revision ([storage](../../src/server/storage.ts)); `assertProjectSources` checks registered recordings and ranges                            | The assistant writes through the same validated save; a concurrent editor tab must stop saving while it works                                                           |
| Edits                        | One pure reducer, `applyCommand(document, command)` over the `EditCommand` union ([commands](../../src/shared/commands.ts)): insert/delete/trim/split/place/transition/fades/color/speed/reverse/transform/detail/music/opacity/keyframes/tracks/bookmarks                        | Every assistant edit is an existing command; no second edit vocabulary                                                                                                  |
| Layout                       | `calculateLayout()` and `sampleTimeline(project, frame)` ([timeline](../../src/shared/timeline.ts)) give placed clips, transitions and the per-frame `PreviewLayer` list                                                                                                          | Text summaries and stills come from the authoritative layout                                                                                                            |
| Native compositor            | `composeLayerFrame()` ([layered-frame](../../src/server/layered-frame.ts)) composes one project frame from per-source RGB8 content into premultiplied RGBA16, CPU pool of ≤ 8 workers; it is the export parity reference                                                          | Stills reuse it unchanged                                                                                                                                               |
| Recordings                   | Registry v2 ([media](../../src/shared/media.ts)): metadata, verified 720p proxy (`h264-720p-bt709-gop15-v1`, closed GOP 15), five thumbnails, `damage` ranges; project bin `media.videoIds`/`audioIds`                                                                            | The assistant works only on prepared recordings in the bin                                                                                                              |
| Camera motion                | Background job `motion` writes `motion-v3.json` (per-frame `tx/ty/zoom/rotation`, DJI telemetry); `motionProfile()` and `smoothRanges()` ([motion-analysis](../../src/shared/motion-analysis.ts)); `motion_analysis_status`                                                       | Shot descriptors and steady ranges derive from it, no new decode                                                                                                        |
| Music                        | `AudioLibrary` ([audio](../../src/server/audio.ts)) prepares a PCM16 48 kHz stereo cache (`pcm16-48k-stereo-mono-unity-v3`) and a ≤ 2,048-peak waveform; a music analysis job adds tempo, beats, hits and structure (`music-v4.json`)                                             | **Music analysis job** reading that cache; `music_analysis` serves it                                                                                                   |
| Auto adjust / AWB            | Pure estimators on RGBA bytes: `analyzeAutoAdjust(frames)` ([auto-adjust](../../src/shared/auto-adjust.ts)), `frameIlluminant`/`poolWhiteBalance` ([white-balance](../../src/shared/white-balance.ts)); the editor samples frames with WebCodecs in the browser                   | The service can run the same estimators on FFmpeg-decoded proxy frames                                                                                                  |
| Detail                       | Static clip `detail`; `estimate` with kind `detail` measures noise and softness ([detail filters](DETAIL_FILTERS.md#detail-estimate))                                                                                                                                             | The measurement helper is `estimate`                                                                                                                                    |
| First-pass selection         | Whole recordings leave the project with **Remove from project**; the kept ranges are the project's `selects` (several per recording), edited in Source preview and copied into new clips                                                                                          | The service reads the kept ranges from the project document and binds assistant sessions to them                                                                        |
| Jobs                         | `JobQueue` runs one heavy task at a time, `motion` in the background after other jobs ([jobs](../../src/server/jobs.ts), [media](../../src/shared/media.ts))                                                                                                                      | Music analysis is a background kind of its own; stills are not jobs                                                                                                     |
| Service guards               | Loopback Fastify; every request needs an allowed Host/Origin and non-GET requests the `x-pascap-client` header ([app](../../src/server/app.ts)); 1 MiB body limit                                                                                                                 | The MCP endpoint `/mcp` sits behind the same loopback checks, with its own token                                                                                        |
| Request and response schemas | Every JSON call is an operation with Zod input and output schemas ([operations](../../src/shared/operations/index.ts)), validated on both sides; `EditCommand` is `z.infer` of `editCommandSchema`; binary and range reads stay plain routes in [app.ts](../../src/server/app.ts) | The operation registry generates the HTTP route, the MCP tool and the typed client from one definition; the edit vocabulary is a schema, so it is exposed automatically |
| Dependencies                 | `fastify`, `@fastify/static`, `react`, `react-dom`, `zod` 4.6 ([package.json](../../package.json)), which has `.meta()` and `z.toJSONSchema()`; locked production-license inventory                                                                                               | The MCP SDK v2 (`@modelcontextprotocol/server`, `@modelcontextprotocol/node`) was added with a license inventory update                                                 |

## Decisions to confirm

Confirmed by the owner on 2026-10-21: the operation registry, existing REST routes migrating
when touched or on demand, VS Code as the first MCP client, music analysis shipping first
(done), the MCP endpoint inside the service, the same project with a lease and checkpoints
(checkpoints serve the user on large projects too), an image budget set in the service
configuration with conservative defaults, and no brief permissions: security is not a
concern for now and the assistant may use every editing operation. Import, preparation,
export and deletion stay out of the assistant's scope for now (a scope choice, not a
permission). The work landed in `main` on 2026-10-22 (PR #262).

| Question                           | Proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How service features reach the MCP | One **operation registry** in the service: each capability is defined once (name, LLM-facing description, Zod input/output with `.meta()`, access, audience, `run`). Three surfaces are generated from it in a loop each: the HTTP route `POST /api/ops/<name>`, the MCP tool and the typed web client. Adding a feature is adding one operation file; nothing is written twice.                                                                                                                                         | The MCP must not be a second API to maintain. Zod schemas are the TypeScript equivalent of annotations: they already validate every request, and zod 4 converts them to the JSON Schema an MCP tool needs. TypeScript has no classpath scanning, so a registry array (tested for completeness) replaces decorator discovery.                                                                                                                                           |
| How the edit vocabulary is exposed | `EditCommand` becomes `editCommandSchema`, a Zod discriminated union with a description per variant and field; the type is `z.infer` of it (a type-equality test guards the migration). One `edit` operation takes a batch of commands.                                                                                                                                                                                                                                                                                  | Every command added for the editor is then available to the assistant automatically, with its description, validation and error messages, and no wrapper tools are needed.                                                                                                                                                                                                                                                                                             |
| Where the MCP server runs          | **In the service**: a Streamable HTTP endpoint at `/mcp` on the existing loopback port, registered from the same registry, calling `op.run` directly. Access needs a token the service generates at startup (`<dataDir>/mcp-token`, shown in the Hand off dialog's configuration snippet) in place of the `x-pascap-client` header; Host/loopback checks stay. No separate process, no second backend.                                                                                                                   | The service already owns the lease, the compositor pool, the job queue and the data directory, so in-process tools need no HTTP hop, token hand-over, body limit or request timeout, and can push progress later. Nothing new is published: the endpoint lives on the loopback port the editor already uses. VS Code, Claude Code and Codex connect to HTTP servers with a header; a stdio-only client uses the generic `mcp-remote` bridge, which is not PasCap code. |
| Where the user's kept ranges live  | New required project field **`selects`**: per recording in the bin, an ordered list of kept source ranges. No entry = the whole recording is available; `[]` is not allowed (remove the recording instead). Schema bump with migration (`selects: {}`) and frozen fixture per [data compatibility](../GITHUB_WORKFLOW.md#data-compatibility).                                                                                                                                                                            | The assistant cannot read `localStorage`, and the rule "never add back" needs a server-checkable source of truth. The Source preview's applied range becomes a view of the first select, so the UI change is small.                                                                                                                                                                                                                                                    |
| How the assistant edits            | The `edit` operation `{ commands, expectedRevision }`: the service applies the batch atomically with `applyCommand`, validates like a save and writes one revision. Candidates (`preview_edits`, `still` of a draft) are also `commands` relative to a saved revision, never whole documents. The editor keeps its document saves.                                                                                                                                                                                       | One validation path and one revision per logical step (the assistant's "one Undo step"); rich command errors come back verbatim; commands stay small under the 1 MiB body limit where a large project document would not; the editor can adopt it later for bulk actions.                                                                                                                                                                                              |
| Concurrency with the open editor   | A server-side **assistant session** (lease) per project: started from the editor's **Hand off** dialog after flushing autosave, with a **checkpoint** copy of the document. While it holds the lease, editor saves get 423 and the editor follows the document read-only (polling revision); `edit` requires the lease. The user can **Take over** at any time; the LLM can end the session with notes (`session_end`). By default the lease never expires (owner, 2026-10-21); a service setting can end idle sessions. | Same project, no silent divergence, nothing destructive: the checkpoint restores the pre-hand-off cut through **Open project file…** (new project) or a **Restore checkpoint** action. A `copy: true` option builds the cut in a new project instead, using the existing import path.                                                                                                                                                                                  |
| How the LLM sees pictures          | **Native stills** from the proxies through `composeLayerFrame`, encoded to JPEG by FFmpeg, served by new routes; contact sheets tile several stills with a JSON legend. No browser screenshots.                                                                                                                                                                                                                                                                                                                          | The composed picture is what matters, it matches export, and it needs no GPU or Chrome. The editor UI is for the user.                                                                                                                                                                                                                                                                                                                                                 |
| Music analysis                     | A new background job kind (`music-analysis`) on the existing PCM cache: onset envelope, tempo, beats, downbeats, loudness, sections and hits, cached as `music-v4.json`; pure TypeScript in a worker thread, no new dependency or decoder.                                                                                                                                                                                                                                                                               | The PCM is already exact 48 kHz stereo; a bounded single-thread analysis takes a few seconds per song. It also gives the editor beat ticks, **Snap to beats** and the music's structure without the assistant.                                                                                                                                                                                                                                                         |
| Export                             | Not exposed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | The user reviews first; export remains a deliberate action with its own storage checks.                                                                                                                                                                                                                                                                                                                                                                                |

## Architecture

```mermaid
flowchart LR
  L[LLM client] -- MCP Streamable HTTP\n/mcp + token --> X
  subgraph Service :4318
    O[Operation registry\nsrc/server/operations/*]
    O -- loop --> H[Fastify routes\n/api/ops/:name]
    O -- loop --> X[MCP tools and resources\n/mcp]
    O -- types --> W[Web client ops.name]
    H --> K
    X --> K[op.run]
    K --> P[(projects/*.json\nrevision, checkpoints, session)]
    K --> R[(registries, proxies,\nmotion-v3.json, PCM, music-v4.json)]
    K --> C[Native compositor\ncomposeLayerFrame]
    K --> J[JobQueue\nmusic-analysis, motion]
    K --> F[FFmpeg\nproxy frame decode, JPEG]
  end
  E[Editor tab] -- Hand off / Take over\nfollow revision --> H
```

The registry is the only place a capability is described; the HTTP routes serve the
editor, the MCP endpoint serves the LLM, and both call the same `run`. The MCP layer adds
only what the protocol needs: JSON Schema from the Zod input, image content for stills,
timecode beside frames, and the service's validation messages as tool errors.

## Data model changes

### Project `selects` (schema bump)

```ts
selects: Record<mediaId, SelectRange[]>; // SelectRange = { sourceIn, sourceOut }, OUT exclusive
```

- Keys must be in `media.videoIds`; ranges are within the registered frame count, unique,
  ascending, non-overlapping, at least one frame; no empty arrays.
- Removing a recording from the project removes its entry; a clip may use frames outside
  the selects (the user can always do what they want in the editor). Only **assistant
  sessions** are bound: every clip they insert, trim or place must lie inside one select
  of its recording, and a `selects` change they make must be a subset of the previous one
  (`narrow` only). The service enforces this in `edit` during a session.
- Migration: add `selects: {}`. Source preview's applied IN/OUT is the recording's active
  kept range; setting it writes the select (one Undo step through `select-set`), and the
  **Kept ranges** list, **New range** and **Use all N** manage several
  ([kept ranges](../TIMELINE_EDITING.md#kept-ranges)). Clips still copy the applied range
  as before.

### Assistant session and checkpoint (service files, not schema)

Implemented ([#235](https://github.com/Plonk42/PasCap/issues/235),
[sessions](../../src/server/sessions.ts)). `<dataDir>/assistant/<id>/session.json` holds the
project's latest session: `{ projectId, startedAt, startedBy, lastActivityAt, brief,
checkpointId, edits, endedAt, endedBy, notes }`; `<dataDir>/assistant/<id>/checkpoints/` holds
checkpoints `{ summary, hash, document }`, the last `PASCAP_ASSISTANT_CHECKPOINTS` (5) per project,
never removing the active session's own. `hash` is the SHA-256 of the document's canonical JSON
without `revision` (computed on read for files that predate it): a new checkpoint (manual, session
start or before a restore) of content a stored one already has returns that one instead of a
duplicate, so restoring the same checkpoint twice adds nothing. Neither is part of the project document, export
receipts or compatibility rules; a checkpoint is upgraded and validated like a project file
when restored.

`session_start` (the editor, or the assistant itself from what the user asked, decided on
2026-10-21) checks the revision the starter read (unprepared recordings in the bin do not block
it: describe_project marks them, and stills cannot show them),
checkpoints the project and takes its write lease. Beside an active session it is refused, the
assistant being told who started that session (the user's Hand off, open for it, or an
assistant), that it can edit within it, the current revision and the brief
([#280](https://github.com/Plonk42/PasCap/issues/280)). While it is active every write of the user
(editor saves, renames, deletes, imports into the bin, `edit` from the editor) is refused with
423, and the assistant's writes are allowed; without an active session the assistant cannot
write and is told why (none started, the user took the project back, or the lease expired).
A session lasts until the user takes over or the assistant calls `session_end` (owner,
2026-10-21: an idle assistant may still be thinking or waiting for the user's reply);
`PASCAP_ASSISTANT_LEASE_MINUTES` (0 by default, meaning never) can instead end a session after
that many minutes without any assistant call naming
the project. During a session `edit` and `preview_edits` also refuse, leaving the project
unchanged, any batch that widens kept ranges or inserts or changes a clip outside its
recording's kept ranges or bin; the user's own clips outside them may stay. `session_end` is
Take over from the editor, or the assistant finishing with notes; `checkpoint_restore` replaces
the project with a checkpoint in one revision after checkpointing its current state. The
checks run inside the project store's write queue, so no save interleaves with a start or a
restore.

The **brief** is what the user tells the assistant, in the chat or later in the Hand off
dialog: notes (≤ 2,000 characters), music track, or a music recording of the bin to place when no
track plays it (`musicId`), target length in seconds, the steady-range
limits of Source preview (`maxJolts`, `minMovement`, `maxMovement`, `minFlightSpeed`,
`maxFlightSpeed`), the maximum number of clips and a registered **style**
([#314](https://github.com/Plonk42/PasCap/issues/314), `list_styles`) the grade should aim at, all
optional. It carries no permissions:
the assistant may use every operation. The service applies its limits to `describe_recording` and
`compare_recordings`, `auto_edit` follows the whole brief but its notes
([AUTO_EDIT.md](AUTO_EDIT.md)), and otherwise it only stores and returns it. A session saved before the
limits were named keeps its `allowedMovement` as `maxJolts`.

### Music analysis cache

`audio-assets/<id>/pcm16-48k-stereo-mono-unity-v3/music-v4.json`, tied to the PCM cache
(stored alongside it; removed with it; ignored if the asset's `content` changed):

```ts
{
  version: 4,
  sampleRate: 48000, hop: 480,             // 10 ms feature rate
  tempo: { bpm, confidence },              // global; curve: [{ fromSample, bpm }]
  meter: { beatsPerBar: 3 | 4, confidence },
  beats: [{ sample, strength, downbeat }], // ascending samples
  hits: [{ sample, strength, band: 'low' | 'mid' | 'high', strong }], // hits that stand out
  loudness: number[],                      // dBFS per 100 ms
  tone: [low, mid, high][],                // dBFS per second: < 250 Hz, 250 Hz–4 kHz, > 4 kHz
  key: { tonic, mode, confidence } | null, // 'C'…'B', 'major' | 'minor'
  swells: [{ fromSample, toSample, kind: 'crescendo' | 'decrescendo', changeDb, sudden }],
  silences: [{ fromSample, toSample }],
  sections: [{ fromSample, toSample, kind: 'quiet' | 'build' | 'peak' | 'release', loudnessDb }]
}
```

Positions are PCM samples; the service converts to music-source frames and project frames
when asked (project frame = `start + (sourceFrame − sourceIn)`, through loops; see
`musicSourceFrame` in [audio](../../src/shared/audio.ts)). Arrays are bounded by song
length: a 10-minute song has about 1,500 beats and 6,000 loudness values.

## The operation registry

Every capability is one definition in `src/shared/operations/` (pure Zod, so the web
client can validate responses with it) and its `run` in `src/server/operations/`:

```ts
export interface OperationSpec<N, I, O> {
  name: N; // unique snake_case; the tool name and the route segment
  description: string; // written for the LLM: when to use it, what it returns
  input: I; // a Zod object whose fields carry .meta({ description })
  output: O; // a Zod schema; later also images (bytes plus a JSON legend)
  access: 'read' | 'write'; // write bumps the revision (and later needs the session lease)
  audience: readonly ('editor' | 'assistant')[]; // required, no default
}
// src/server/operations/index.ts
export const runners: { [N in OperationName]: (context, input) => Promise<output> };
```

`src/shared/operations/index.ts` exports the `operations` array; a definition that is not
in the array does not exist, and an operation without a runner fails type checking.
From that array:

- **HTTP**: one loop registers `POST /api/ops/<name>` per operation (parse `input`, call
  `run`, check and send `output`) behind the existing loopback and client guards. Every
  JSON call of the editor is an operation. Only reads that need HTTP semantics stay plain
  routes ([app](../../src/server/app.ts)): byte-range reads of proxies, originals, music
  playback caches, registered images and export outputs (`/api/media/:id/proxy` and
  `/source`, `/api/audio/:id/playback`, `/api/images/:id/file`,
  `/api/jobs/:id/export`, `/receipt` and `/reference`), JPEGs revalidated by `ETag`
  (`/api/media/:id/thumbnail/:frame`, `/api/footage/preview`), and `GET /api/health`, the
  startup probe that answers before the registry loads.
- **MCP**: one loop registers one tool per operation whose `audience` includes
  `assistant`, with `z.toJSONSchema(op.input)` and `op.description`; image outputs
  become MCP image content plus the legend as text.
- **Web client**: `callOperation(name, input)` ([operations](../../src/web/operations.ts)),
  typed from the array and validating the response with the operation's output schema,
  so the editor can use new operations (bulk actions, beats to bookmarks) without a
  wrapper in `api.ts`.
- **Docs**: `npm run operations:catalog` writes the [catalog](#operation-catalog)
  below from the array; a unit test, and so `npm run check`, fails when it drifts.

Drift gates, as unit tests over the array: unique snake_case names; non-empty
descriptions; every input and output converts to JSON Schema; every input field is
described; `audience` set explicitly; one runner per operation. A contract test runs the
operations through their HTTP routes on a disposable service; Phase 5 adds the same
fixture through an in-memory MCP client against the in-process endpoint.

What stays manual: the playbook (when to use what), noted descriptions where a
`.refine()` rule cannot appear in JSON Schema (clip `sourceOut > sourceIn`, the layout
refinement), and the `audience` decision for each operation. Decorators would add nothing:
they still need the module imported to register, and the schema would be harder to read
and test.

### `editCommandSchema`

`EditCommand` ([commands](../../src/shared/commands.ts)) is `z.infer` of
`editCommandSchema` ([command schema](../../src/shared/command-schema.ts)), a Zod
discriminated union on `type`, each variant and field with a `.meta({ description })`
written for the LLM. A compile-time equality test keeps it identical to the former
hand-written union, and `applyCommand` is unchanged. The `edit` operation's input is
`{ projectId, expectedRevision, commands: editCommandSchema.array().max(64) }`. Any command
added later for the editor is exposed to the assistant the moment it is in the union.

Writes follow one rule, the mirror of the reads that leave out neutral values: a listed setting
takes its value, `null` returns it to neutral, and a setting left out keeps its saved value
([#252](https://github.com/Plonk42/PasCap/issues/252),
[#309](https://github.com/Plonk42/PasCap/issues/309)). `color-patch` changes Color settings of
one or several clips' grades (`clipIds`) or of an adjustment (scalar settings, HSL ranges, curves,
`null` being identity for a curve); `transform-patch` changes a track's Transform base settings,
Opacity included; `detail-patch` changes the Detail filters of one or several clips; `fades`
changes a track's opening or closing fade (`null` removes it). A setting with keyframes follows
them, so a patch listing it is rejected as a whole with the keyframe count; the assistant changes
the keyframes instead. `layer-key-set` keys settings at one keyframe by the same rule (`null`
disables a setting there) and, without values, changes only an existing keyframe's Easing or
default flag, or with `reset: true` alone adds a default keyframe (every setting neutral, held,
like the editor's button); `layer-options` keeps what it leaves out. `layer-key-set`, `layer-key-move` and
`layer-key-remove` take a clip's `clipId`, an `adjustmentId` or a track's `layerId` (Transform
keyframes at project frames, at most 256), and are the assistant's only keyframe commands: the
editor's diamond and stored-value gestures (`layer-key-toggle`, `layer-key-value`) are not offered,
and the editor sets Easing and default keyframes with `layer-key-set` too.
`estimate` returns patches and keyframes as `layer-key-set` too, listing the settings it fits
except those the grade animates. The editor keeps sending whole `color` and `detail` commands; the
assistant is offered neither. Transform has no whole-value command: the editor's Transform
controls use the same patch and keyframe commands
([#312](https://github.com/Plonk42/PasCap/issues/312)).

The editor's `layer-add` and `layer-update` carry a complete track (every Transform
setting and keyframe): half of the command schema. `edit` offers the assistant
`assistantEditCommandSchema`, every command except those two, the whole-value `color` and
`detail` and the user's `select-done`, with `layer-create` (a neutral track
with an ID and a name) and `layer-options` (name, visibility or Ripple; turning Ripple on packs the
clips like the editor's toggle) in their place; the assistant then sets the track's appearance
setting by setting.

Only `edit` publishes the command schema (just under 60 KB of JSON Schema, a limit the unit tests
keep). `preview_edits`,
`still` and `timeline_sheet` take the same commands but publish them as `referencedEditCommandSchema`:
a command `type` plus its fields, validated exactly like `edit`'s. Each embedded the whole schema
before, so the tool list a client loads for every conversation was 413 KB; it is now about
74 KB ([#243](https://github.com/Plonk42/PasCap/issues/243)).

### Operation catalog

<!-- operation-catalog:start -->

<!-- Generated from src/shared/operations by `npm run operations:catalog`; edit the definitions, not this text. -->

#### `list_projects`

Read; for editor and assistant. List the saved projects, most recently saved first, with their title, revision, number of clips and duration. Use it to find the ID of the project the user means; ask when several could match. A project that cannot be opened carries the reason.

| Input | Type | Description |
| ----- | ---- | ----------- |

#### `describe_project`

Read; for editor and assistant. Summarize a saved project: its revision, duration, video tracks with their clips in timeline order (project frames and timecodes, source ranges, speed, direction, grade, non-neutral Detail), transitions, adjustments, music tracks, the recordings with the ranges the user kept and whether their selection is done, and bookmarks. Values left out are at their default (neutral, normal speed, forwards, cuts, no fades). Frames are integers at 30000/1001 fps. Read it before editing; edit returns what each batch changed.

| Input       | Type                                                                                    | Description                                                                                                                                                                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projectId` | string                                                                                  | ID of the saved project.                                                                                                                                                                                                                                        |
| `include`   | array of "videoTracks" or "adjustments" or "musicTracks" or "recordings" or "bookmarks" | Parts to return besides the id, title, revision and duration: videoTracks, adjustments, musicTracks, recordings (video and music) and bookmarks; all when omitted. Ask only for what the step needs: videoTracks for the cut, recordings when choosing footage. |
| `layerId`   | string                                                                                  | Only this video track in videoTracks.                                                                                                                                                                                                                           |

#### `describe_track`

Read; for editor and assistant. Read every appearance value of one video track: its Transform (with Opacity) and keyframes, which settings follow keyframes, what each clip grade changes (scalar settings, HSL ranges, curves and a keyframe count), each clip's non-neutral Detail (Sharpen, Clarity, Denoise) and the adjustments over it, the keyframes on request, and the values that apply at the requested project frames, including the adjustment grading every track there. Settings interact (Contrast with Shadows, Highlights, Whites and Blacks shape one tone curve), so read the grades before changing them; afterwards, include keyframes or at with the settings you changed reads far less.

| Input       | Type                                                                                                                                                                                                                                                                                                                                 | Description                                                                                                                                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `projectId` | string                                                                                                                                                                                                                                                                                                                               | ID of the saved project.                                                                                                                                                                                                                                                                                                       |
| `layerId`   | string                                                                                                                                                                                                                                                                                                                               | ID of the video track.                                                                                                                                                                                                                                                                                                         |
| `frames`    | array of integer                                                                                                                                                                                                                                                                                                                     | Up to 32 project frames at which to report the values that apply; none when omitted.                                                                                                                                                                                                                                           |
| `include`   | array of "transform" or "keyframes" or "grades" or "at"                                                                                                                                                                                                                                                                              | Parts to return besides revision and keyed: transform (its Transform base settings that are not neutral), keyframes (each Transform, clip grade and adjustment keyframe with only its keyed settings), grades (what each clip grade changes and its Detail, with the adjustments over the clip) and at (the values at frames). |
| `settings`  | array of "temperature" or "tint" or "exposure" or "brightness" or "contrast" or "hue" or "saturation" or "vibrance" or "highlights" or "shadows" or "whites" or "blacks" or "hdr" or "localContrast" or "cropLeft" or "cropRight" or "cropTop" or "cropBottom" or "scale" or "translateX" or "translateY" or "rotation" or "opacity" | Report only these Color and Transform (Opacity included) settings in at, when not neutral; all when omitted.                                                                                                                                                                                                                   |

#### `describe_recording`

Read; for editor and assistant. Map where a video recording is usable and how its camera moves, measured from its camera motion analysis and the drone's flight data, inside the ranges the user kept: its steady ranges in source order with their length, picture movement (% of the image width per second), jolts, a camera move name (static, pan, tilt, push in, pull out, rotate; a sideways flight looks like a pan), what they show (orbit, reveal, move, approach, static), their rank (1 = the best, as Source preview suggests it) and mean flight data, plus damaged frames and how much of it hovers still. It never says what the footage shows: with sheet true, it also returns a contact sheet with the middle frame of each steady range (the best-ranked ones when they do not all fit), for you to judge. To compare several recordings, compare_recordings shows them in one picture; recording_sheet shows any other frames.

| Input            | Type    | Description                                                                                                                                                                             |
| ---------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projectId`      | string  | ID of the saved project, whose kept ranges and session brief apply.                                                                                                                     |
| `mediaId`        | string  | ID of a video recording in the project, from describe_project.                                                                                                                          |
| `maxJolts`       | number  | Jolts (how fast the camera movement changes, % of the image width per s²) every frame of a steady range stays below, 0.5–6: lower is steadier; defaults to the session brief's, else 2. |
| `minMovement`    | number  | Least picture movement of every frame of a steady range, % of the image width per second, 0–10: raise it to leave out static footage; defaults to the session brief's, else 0.          |
| `maxMovement`    | number  | Most picture movement of every frame of a steady range, % of the image width per second; 10 has no limit; defaults to the session brief's, else 10.                                     |
| `minFlightSpeed` | number  | Least horizontal flight speed of every frame of a steady range, m/s, 0–20; frames without recorded speed are not judged by it; defaults to the session brief's, else 0.                 |
| `maxFlightSpeed` | number  | Most horizontal flight speed of every frame of a steady range, m/s; 20 has no limit; defaults to the session brief's, else 20.                                                          |
| `sheet`          | boolean | True adds a contact sheet of the middle frames of the steady ranges.                                                                                                                    |

#### `music_analysis`

Read; for editor and assistant. Read the music of the project's music clips at project frames (where each plays on the timeline, repeated across loops): tempo, meter, beats, downbeats, hits (rhythmic hits that stand out from their surroundings, such as a kick, a snare or a cymbal crash, each with the band that rose most and whether it is strong: the places worth cutting on), key and mode, sections (quiet, build, peak, release) with their loudness and tone (low, mid and high frequency levels), swells (crescendos and decrescendos, sudden or gradual) and silences. Use a frame window for long music. A clip whose music is not analyzed yet says so; ask the user to analyze it in Audio → Music.

| Input         | Type                | Description                                                                                                                                                         |
| ------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projectId`   | string              | ID of the saved project.                                                                                                                                            |
| `musicClipId` | string              | ID of one music clip, from describe_project; every music clip of the project when omitted.                                                                          |
| `fromFrame`   | integer             | First project frame of the window.                                                                                                                                  |
| `toFrame`     | integer             | Project frame after the window (exclusive).                                                                                                                         |
| `detail`      | "summary" or "full" | summary leaves out the beats and the light hits (their counts remain) to read the structure of long music at a glance; full lists every beat and hit in the window. |

#### `check_alignment`

Read; for editor and assistant. Measure how the cut follows the music: for every boundary of every video track (or one), the frame the viewer perceives as the change (the cut, the middle of a dissolve, the middle of a black pause), its nearest beat, downbeat and strong hit and the signed offsets in frames, and a summary. Within one frame of a beat or hit counts as on it.

| Input         | Type   | Description                                                                                |
| ------------- | ------ | ------------------------------------------------------------------------------------------ |
| `projectId`   | string | ID of the saved project.                                                                   |
| `layerId`     | string | One video track only.                                                                      |
| `musicClipId` | string | ID of one music clip, from describe_project; every music clip of the project when omitted. |

#### `snap_cuts_to_beats`

Write; for editor and assistant. Move the boundaries of one Ripple video track onto the music: left to right, trim each boundary's left clip so the change lands on the nearest beat (or downbeat, or strong hit), shortening it, or lengthening it where its recording has footage inside the kept ranges, else taking the nearest one on the other side; each clip stays at least minimumSeconds long and transitions keep their durations; later clips follow. Returns the proposed trim commands and each boundary before and after; with apply, saves them as one edit (needs the session and expectedRevision). Do the arithmetic with this rather than by hand.

| Input              | Type                                           | Description                                                                                                                        |
| ------------------ | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `projectId`        | string                                         | ID of the saved project.                                                                                                           |
| `layerId`          | string                                         | ID of a video track with Ripple on.                                                                                                |
| `prefer`           | "beat" or "downbeat" or "hit" or "beat-or-hit" | Snap to every beat, to downbeats only, to strong hits only, or to beats and strong hits.                                           |
| `minimumSeconds`   | number                                         | Shortest a clip may become; a boundary that would need a shorter clip stays where it is.                                           |
| `maxShift`         | integer                                        | Farthest a boundary may move, in frames; one whose nearest target is farther stays where it is.                                    |
| `keep`             | array of object                                | Boundaries (their left and right clip IDs) to keep on their frame: never snapped, and taken back to it when earlier trims move it. |
| `keepOnHit`        | boolean                                        | Keep every boundary already within one frame of a hit, strong or light, like the listed ones.                                      |
| `musicClipId`      | string                                         | ID of one music clip, from describe_project; every music clip of the project when omitted.                                         |
| `apply`            | boolean                                        | True saves the trims as one edit; false only proposes them.                                                                        |
| `expectedRevision` | integer                                        | Revision you last read, from describe_project; required with apply.                                                                |

#### `session_start`

Write; for editor and assistant. Take the project's write lease for an assistant session, after checkpointing it, so the editor follows your edits read-only until the user takes over or you call session_end. Required before edit, checkpoint_restore or any write. Pass the user's brief from the conversation. Refused while another session is active or when the revision is stale. The session lasts until the user takes over or you call session_end, unless the service ends idle sessions (expiresAt).

| Input              | Type    | Description                                                      |
| ------------------ | ------- | ---------------------------------------------------------------- |
| `projectId`        | string  | ID of the saved project.                                         |
| `expectedRevision` | integer | Revision you last read, from describe_project.                   |
| `brief`            | object  | The user's brief, from what they asked; every field is optional. |

#### `session_status`

Read; for editor and assistant. Read the project's latest assistant session (null if none): whether it is active, its brief, its edit log and the notes it ended with, the project's saved revision and its checkpoints, newest first.

| Input         | Type    | Description                           |
| ------------- | ------- | ------------------------------------- |
| `projectId`   | string  | ID of the saved project.              |
| `checkpoints` | boolean | False leaves out the checkpoint list. |

#### `session_end`

Write; for editor and assistant. End the active assistant session and give the project back to the user, with notes: what you built, the choices you made and anything the user should look at. From the editor it is the Take over action.

| Input       | Type           | Description              |
| ----------- | -------------- | ------------------------ |
| `projectId` | string         | ID of the saved project. |
| `notes`     | string or null | Notes for the user.      |

#### `edit`

Write; for editor and assistant. Apply up to 64 edit commands to a saved project, in order, as one step: either every command applies and the project is saved once with the next revision, or nothing changes and the first rejected command's reason is returned. A stale expectedRevision is rejected; read the project again first. Returns the new revision, the duration and what changed, as describe_project gives it, so no read is needed to follow the batch.

| Input              | Type            | Description                                                          |
| ------------------ | --------------- | -------------------------------------------------------------------- |
| `projectId`        | string          | ID of the saved project.                                             |
| `expectedRevision` | integer         | Revision the commands were written against, from describe_project.   |
| `commands`         | array of object | Commands applied in order; each sees the result of the previous one. |

#### `preview_edits`

Read; for editor and assistant. Try up to 64 edit commands against the saved project without saving: the same checks as edit, including the session rules, and the resulting duration, clip count and what would change (as edit reports it), or the first rejected command's reason.

| Input       | Type            | Description                |
| ----------- | --------------- | -------------------------- |
| `projectId` | string          | ID of the saved project.   |
| `commands`  | array of object | Commands applied in order. |

#### `checkpoint`

Write; for editor and assistant. Keep a copy of the project as it is saved now, to restore later with checkpoint_restore; only the most recent checkpoints of a project are kept. When a checkpoint with the same content (revision aside) exists, that one is returned instead of a duplicate.

| Input       | Type           | Description              |
| ----------- | -------------- | ------------------------ |
| `projectId` | string         | ID of the saved project. |
| `label`     | string or null | Short name for it.       |

#### `checkpoint_restore`

Write; for editor and assistant. Replace the project with one of its checkpoints, as one new revision; the current state is checkpointed first, so it can be restored in turn.

| Input              | Type    | Description                                    |
| ------------------ | ------- | ---------------------------------------------- |
| `projectId`        | string  | ID of the saved project.                       |
| `expectedRevision` | integer | Revision you last read, from describe_project. |
| `checkpointId`     | string  | ID from session_status.                        |

#### `checkpoint_copy`

Write; for editor. Save one of the project's checkpoints as a new project with its own ID, leaving the project unchanged; returns the new project.

| Input          | Type   | Description               |
| -------------- | ------ | ------------------------- |
| `projectId`    | string | ID of the saved project.  |
| `checkpointId` | string | ID from session_status.   |
| `title`        | string | Title of the new project. |

#### `hand_off_readiness`

Read; for editor. What an assistant can use in a project: each video recording of its bin with its proxy and camera motion analysis, each music recording with its playback cache and tempo analysis, whether an export is running (stills wait for it), and how an MCP client connects.

| Input       | Type   | Description              |
| ----------- | ------ | ------------------------ |
| `projectId` | string | ID of the saved project. |

#### `music_waveform`

Read; for editor. The level of a prepared music recording for drawing its waveform in the editor: the lowest and highest sample of either channel for every 10 ms of its playback cache, read from a saved cache or drawn from the cache once.

| Input     | Type   | Description                       |
| --------- | ------ | --------------------------------- |
| `mediaId` | string | ID of a prepared music recording. |

#### `still`

Read; for editor and assistant. Render one project frame as the export composes it (every enabled track with its Color, Detail, Transform, Opacity and transitions), from the 720p editing proxies, as a JPEG. Use crop for a 1:1 detail of the 1280 × 720 composition, for example to judge Sharpen or Denoise, and compare to judge a candidate grade beside the saved or original image in one picture. Width and crop size are limited by the service's image budget.

| Input       | Type                  | Description                                                                                                                                                                                                                                                                  |
| ----------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projectId` | string                | ID of the saved project.                                                                                                                                                                                                                                                     |
| `frame`     | integer               | Project frame to render.                                                                                                                                                                                                                                                     |
| `width`     | integer               | Picture width in pixels; defaults to, and may not exceed, the service's still width.                                                                                                                                                                                         |
| `crop`      | object                | Render this region at 1:1 instead of the scaled whole frame.                                                                                                                                                                                                                 |
| `commands`  | array of object       | Edit commands applied in memory to the saved project before rendering, to compare a candidate change without saving it.                                                                                                                                                      |
| `compare`   | "saved" or "original" | Show the frame twice side by side in one picture: on the left as saved (saved, which needs commands) or without any Color and Detail (original, the editor's Original preview), on the right with the commands, or as saved without them. Each half has the width asked for. |

#### `timeline_sheet`

Read; for editor and assistant. Render several project frames as one contact sheet, row by row, with a legend naming each cell's frame, timecode and clips. Cheaper than several stills for checking pacing, shot order or a grade across the cut. The number of frames and the cell width are limited by the service's image budget.

| Input       | Type             | Description                                                                                                             |
| ----------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `projectId` | string           | ID of the saved project.                                                                                                |
| `frames`    | array of integer | Project frames in the order to show them.                                                                               |
| `commands`  | array of object  | Edit commands applied in memory to the saved project before rendering, to compare a candidate change without saving it. |

#### `recording_sheet`

Read; for editor and assistant. Render source frames of one video recording's editing proxy as a contact sheet, without any grade or Transform, to choose footage before placing it. A single frame renders at the still width.

| Input     | Type             | Description                                               |
| --------- | ---------------- | --------------------------------------------------------- |
| `mediaId` | string           | ID of a prepared video recording.                         |
| `frames`  | array of integer | Source frames of the recording in the order to show them. |

#### `reference_still`

Read; for editor. Render one source frame of a prepared video recording alone, through a grade's Color and a clip's Detail, as the export composes them (HDR, Local contrast and Detail included), at the 1280 × 720 still size: Color → Match's reference.

| Input         | Type    | Description                                           |
| ------------- | ------- | ----------------------------------------------------- |
| `mediaId`     | string  | ID of a prepared video recording.                     |
| `sourceFrame` | integer | Source frame of the recording.                        |
| `color`       | object  | The Color to render it through; neutral when absent.  |
| `detail`      | object  | The Detail to render it through; neutral when absent. |

#### `compare_recordings`

Read; for assistant. Show candidate shots from several video recordings in one contact sheet, without any grade or Transform, to pick the best of similar takes before placing it. Each candidate takes `frames` cells in a row, spread across its range (frames 1 lays the candidates out row by row). A candidate without a range shows its recording's best steady range (rank 1) inside the kept ranges within the session's steady-range limits, as describe_recording lists them, else its first kept range or the whole recording. The number of cells is limited by the service's image budget.

| Input        | Type            | Description                                                                                                                                  |
| ------------ | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `projectId`  | string          | ID of the saved project.                                                                                                                     |
| `candidates` | array of object | Candidates in the order to show them; a recording may appear more than once with different ranges.                                           |
| `frames`     | integer         | Cells per candidate, the centers of equal parts of its range; defaults to 1, its middle. 3 shows how its movement starts, develops and ends. |

#### `estimate`

Read; for editor and assistant. Measure footage the way the editor's automatic tools do, from proxy frames, and return the values with the edit commands that apply them (pass them to edit; nothing changes until then). kind auto-adjust is Color → Auto: eleven Color settings balancing exposure, contrast, white balance and color. match is Color → Match: it sets the same eleven settings so a frame of the clip looks like a reference frame, a hero clip's as its grade shows it (referenceClipId and/or referenceFrame) or a recording's as shot (referenceMediaId, referenceSourceFrame), or a still image of the project as shot (referenceImageId), or like a registered style (style, from list_styles); the reference never changes. Frames of one scene are matched picture to picture; across scenes the clip takes the reference's light and look (likeness says which). white-balance is Auto white balance: Temperature and Tint. detail measures noise and softness and suggests the clip's Denoise and Sharpen (never Clarity, a look). Analyze a clip (clipId: the whole clip, or with frame the second around that project frame, as at the playhead; a match reads that frame, else the clip's middle frame), several clips each on its own (clipIds, up to 64), a whole track (layerId: each clip on its own for detail or applyAs shots; all its clips by duration for one compromise, values only with commands false) or a recording range (mediaId, sourceIn, sourceOut: values only, no commands). Commands write clip grades, applied before any adjustment; for a grade per shot use applyAs shots. Estimates and pictures render one at a time: a call waits its turn, up to a few minutes. Judge the result with a still.

| Input                  | Type                                                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projectId`            | string                                                  | ID of the saved project.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `kind`                 | "auto-adjust" or "white-balance" or "detail" or "match" | What to estimate.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `clipId`               | string                                                  | Analyze this clip.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `clipIds`              | array of string                                         | Analyze each of these clips on its own, whole: detail, or a Color kind with applyAs shots.                                                                                                                                                                                                                                                                                                                                                                              |
| `frame`                | integer                                                 | With clipId: analyze the project frames within 1 s of this one, inside the clip, instead of the whole clip.                                                                                                                                                                                                                                                                                                                                                             |
| `layerId`              | string                                                  | Analyze every clip of this video track instead.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `mediaId`              | string                                                  | Analyze a range of this video recording instead, with sourceIn and sourceOut.                                                                                                                                                                                                                                                                                                                                                                                           |
| `sourceIn`             | integer                                                 | First source frame of the recording range.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `sourceOut`            | integer                                                 | Source frame after the recording range (exclusive).                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `referenceClipId`      | string                                                  | match: the hero clip, measured through its grade at referenceFrame, else at its middle frame. It is never changed, and left out of layerId.                                                                                                                                                                                                                                                                                                                             |
| `referenceFrame`       | integer                                                 | match: the project frame of the hero to match; without referenceClipId, the hero is the clip playing then (give referenceClipId when several tracks play one).                                                                                                                                                                                                                                                                                                          |
| `referenceMediaId`     | string                                                  | match: a prepared video recording of the project as reference instead, its frame referenceSourceFrame as shot.                                                                                                                                                                                                                                                                                                                                                          |
| `referenceSourceFrame` | integer                                                 | match: the source frame of referenceMediaId.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `referenceImageId`     | string                                                  | match: a still image of the project (describe_project images) as reference instead, as shot.                                                                                                                                                                                                                                                                                                                                                                            |
| `style`                | string                                                  | match: aim at this registered style (list_styles), the user's own finished look, instead of a frame: Auto's balance moved towards the style, within Auto's bounds.                                                                                                                                                                                                                                                                                                      |
| `applyAs`              | "values" or "keyframe" or "shots"                       | Color kinds: values replaces the clip grade's values (clipId; leaving animated settings unchanged); keyframe keys the settings in the clip grade at the source frame shown at frame, which needs clipId and frame; shots writes each clip's own whole-clip correction (clipId, clipIds or every clip of layerId) into its clip grade. Clip grades apply before any adjustment and stay with the clip when it moves; a setting the grade animates follows its keyframes. |
| `intensity`            | number                                                  | auto-adjust: strength of the correction in %, 80 by default, the correction as fitted (100 exaggerates it by a quarter). match: how far each clip moves from its grade to the match, 100 by default.                                                                                                                                                                                                                                                                    |
| `commands`             | boolean                                                 | False returns the values only, without the edit commands (applying as values repeats the clip grade's whole Color, HSL ranges and curves included).                                                                                                                                                                                                                                                                                                                     |

#### `list_styles`

Read; for editor and assistant. List the styles the user registered from their own finished edits (reference videos or stills), with the file names of their references. estimate kind match with style moves Auto's correction towards a style's tone and color; the session brief may name the style the user wants.

| Input | Type | Description |
| ----- | ---- | ----------- |

#### `auto_edit`

Write; for assistant. Build a whole first cut without pictures of your own, in a minute or two: every steady range inside the kept ranges (camera motion analyzed), alike takes of one subject grouped so one is kept, shots ordered like the flight with an establishing shot first, cut on downbeats and strong hits with lengths following the music's sections, dissolves in quiet sections and fades, then Auto per clip and a match to the brief's style or the most representative clip. The cut goes on a new Ripple track named Auto edit above the others, which it hides, with the adjustments turned off; music named by the brief but not on the timeline is placed, and music longer than the cut ends with it. Returns a report: each clip with its recording, range, section and reasons, alike takes left out, alignment and notes. With apply (inside your session, expectedRevision) it saves the cut as one edit; without, it returns the commands, often more than edit takes at once. Then judge it with one timeline_sheet and replace the shots you disagree with; variant 1, 2… gives the next-best alternatives.

| Input              | Type                                | Description                                                                                                                                                                                          |
| ------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projectId`        | string                              | ID of the saved project.                                                                                                                                                                             |
| `brief`            | object                              | The brief: music, target length, steady-range limits, most clips and style; omitted uses your session's brief.                                                                                       |
| `pace`             | "calm" or "balanced" or "energetic" | Clip lengths on the music: calm holds shots half as long again, energetic cuts in about half the beats.                                                                                              |
| `order`            | "flight" or "energy"                | flight: shots in the order they were filmed (recording names), an establishing shot first; energy: any order, the liveliest shots on the loudest music.                                              |
| `transitions`      | "auto" or "cuts" or "soft"          | auto: cuts, with dissolves in quiet sections and between alike shots and fades through black in silences; cuts: cuts only; soft: dissolves everywhere but at peaks, fades through black in silences. |
| `grade`            | "match" or "auto" or "none"         | match: Auto per clip, then every clip matched to the brief's style, else to the clip most like the others; auto: Auto per clip; none: neutral clip grades.                                           |
| `variant`          | integer                             | Which alternative: 0 is the best cut, 1, 2… choose other shots where they score nearly as well.                                                                                                      |
| `apply`            | boolean                             | True saves the cut as one edit; false only proposes it.                                                                                                                                              |
| `expectedRevision` | integer                             | Revision you last read, from describe_project; required with apply.                                                                                                                                  |

#### `auto_edit_start`

Read; for editor. Start an auto edit job of a project: into copy saves the cut as a new project and leaves this one unchanged; into project keeps the result for the editor to apply to the project as one Undo step. Activity shows its progress; auto_edit_result reads it once done.

| Input              | Type                | Description                                                                                         |
| ------------------ | ------------------- | --------------------------------------------------------------------------------------------------- |
| `projectId`        | string              | ID of the saved project.                                                                            |
| `expectedRevision` | integer             | The saved revision the editor shows.                                                                |
| `into`             | "copy" or "project" | copy: a new project holding the cut; project: the cut kept for the editor to apply to this project. |
| `brief`            | object              | The user's brief: music, target length, steady-range limits, most clips, style.                     |
| `choices`          | object              | Pace, order, transitions, grade and variant.                                                        |

#### `auto_edit_result`

Read; for editor. The result of a finished auto edit job: the project holding the cut, its report and, into project, the cut.

| Input      | Type   | Description           |
| ---------- | ------ | --------------------- |
| `resultId` | string | The auto edit job ID. |

#### `project_summaries`

Read; for editor. Every saved project for the Projects dialog, most recently saved first, with its revision, clip count and duration in frames; one this build cannot open carries the reason.

| Input | Type | Description |
| ----- | ---- | ----------- |

#### `load_project`

Read; for editor. The whole saved project document, upgraded to the current schema in memory when it is older.

| Input       | Type   | Description              |
| ----------- | ------ | ------------------------ |
| `projectId` | string | ID of the saved project. |

#### `create_project`

Write; for editor. Saves a new empty project with a title and returns it.

| Input   | Type   | Description           |
| ------- | ------ | --------------------- |
| `title` | string | Title of the project. |

#### `save_project`

Write; for editor. Replaces a saved project with the document of the editor when its saved revision is still the expected one, and returns it with the next revision.

| Input              | Type    | Description                                        |
| ------------------ | ------- | -------------------------------------------------- |
| `document`         | object  | The whole project; its ID names the saved project. |
| `expectedRevision` | integer | The saved revision this document was edited from.  |

#### `rename_project`

Write; for editor. Changes the title of a saved project when its saved revision is still the expected one.

| Input              | Type    | Description                          |
| ------------------ | ------- | ------------------------------------ |
| `projectId`        | string  | ID of the saved project.             |
| `title`            | string  | Title of the project.                |
| `expectedRevision` | integer | The saved revision the user renamed. |

#### `delete_project`

Write; for editor. Deletes a saved project when its saved revision is still the expected one; recordings and caches stay registered.

| Input              | Type            | Description                                                                             |
| ------------------ | --------------- | --------------------------------------------------------------------------------------- |
| `projectId`        | string          | ID of the saved project.                                                                |
| `expectedRevision` | integer or null | The saved revision the user chose to delete; null for a project this build cannot open. |

#### `import_project`

Write; for editor. Saves an opened project file as a new project with a new ID, upgraded to the current schema; it must use only imported recordings, music and images.

| Input      | Type   | Description                             |
| ---------- | ------ | --------------------------------------- |
| `document` | object | The parsed content of the project file. |

#### `browse_roots`

Read; for editor. The approved folders the import and style dialogs may browse, with whether each is available on this machine.

| Input | Type | Description |
| ----- | ---- | ----------- |

#### `browse_footage`

Read; for editor. One folder of an approved root: its subfolders, video recordings and images, read in place.

| Input       | Type   | Description                                           |
| ----------- | ------ | ----------------------------------------------------- |
| `rootId`    | string | ID of an approved footage root.                       |
| `directory` | string | Folder inside that root; omitted for the root itself. |

#### `browse_music`

Read; for editor. One folder of an approved root: its subfolders and audio files, read in place.

| Input       | Type   | Description                                           |
| ----------- | ------ | ----------------------------------------------------- |
| `rootId`    | string | ID of an approved footage root.                       |
| `directory` | string | Folder inside that root; omitted for the root itself. |

#### `browse_style_references`

Read; for editor. One folder of an approved root: its subfolders, videos and stills that could become references of a new style.

| Input       | Type   | Description                                           |
| ----------- | ------ | ----------------------------------------------------- |
| `rootId`    | string | ID of an approved footage root.                       |
| `directory` | string | Folder inside that root; omitted for the root itself. |

#### `list_recordings`

Read; for editor. Every registered video recording with its metadata and preparation, and the IDs of those whose original is missing.

| Input | Type | Description |
| ----- | ---- | ----------- |

#### `register_recordings`

Write; for editor. Registers video recordings chosen in an approved root, read in place, and queues the preparation of the new ones.

| Input   | Type            | Description                                 |
| ------- | --------------- | ------------------------------------------- |
| `paths` | array of string | Recordings inside an approved footage root. |

#### `register_recording_path`

Write; for editor. Registers one typed video recording, read in place, and queues its preparation unless it was already registered.

| Input  | Type   | Description                              |
| ------ | ------ | ---------------------------------------- |
| `path` | string | Absolute recording path on this machine. |

#### `import_recording_folder`

Write; for editor. Registers every video recording found below a typed folder, read in place, and queues the preparation of the new ones.

| Input       | Type   | Description                      |
| ----------- | ------ | -------------------------------- |
| `directory` | string | Absolute folder on this machine. |

#### `prepare_recording`

Write; for editor. Queues the editing proxy, thumbnails and checks of a registered video recording.

| Input            | Type    | Description                                                           |
| ---------------- | ------- | --------------------------------------------------------------------- |
| `mediaId`        | string  | ID of a registered video recording.                                   |
| `blackOutDamage` | boolean | Prepare a recording with undecodable stretches by showing them black. |

#### `relink_recording`

Write; for editor. Queues a full-content check of a moved copy of a video recording; the recording points to it once the job confirms the same bytes.

| Input     | Type   | Description                         |
| --------- | ------ | ----------------------------------- |
| `mediaId` | string | ID of a registered video recording. |
| `path`    | string | Absolute path of the moved copy.    |

#### `relink_folder`

Write; for editor. Queues one search below a folder for every video and music recording whose original is missing, relinking the exact copies it finds.

| Input       | Type   | Description                |
| ----------- | ------ | -------------------------- |
| `directory` | string | Absolute folder to search. |

#### `motion_analysis_status`

Read; for editor. The cached camera-motion analysis of the current proxy of a recording, or null, and its queued or running job.

| Input     | Type   | Description                         |
| --------- | ------ | ----------------------------------- |
| `mediaId` | string | ID of a registered video recording. |

#### `analyze_motion`

Write; for editor. Queues the camera-motion analysis of a prepared recording that steady-range suggestions need.

| Input     | Type   | Description                         |
| --------- | ------ | ----------------------------------- |
| `mediaId` | string | ID of a registered video recording. |

#### `list_music`

Read; for editor. Every registered music recording with its metadata and preparation, and the IDs of those whose original is missing.

| Input | Type | Description |
| ----- | ---- | ----------- |

#### `register_music`

Write; for editor. Registers an audio file chosen in an approved root, read in place, and queues the preparation of its playback cache.

| Input  | Type   | Description                                 |
| ------ | ------ | ------------------------------------------- |
| `path` | string | Audio file inside an approved footage root. |

#### `register_music_path`

Write; for editor. Registers one typed audio file, read in place, and queues the preparation of its playback cache.

| Input  | Type   | Description                               |
| ------ | ------ | ----------------------------------------- |
| `path` | string | Absolute audio file path on this machine. |

#### `prepare_music`

Write; for editor. Queues the playback cache and waveform of a registered music recording.

| Input     | Type   | Description                         |
| --------- | ------ | ----------------------------------- |
| `mediaId` | string | ID of a registered music recording. |

#### `relink_music`

Write; for editor. Queues a full-content check of a moved copy of a music recording; the recording points to it once the job confirms the same bytes.

| Input     | Type   | Description                         |
| --------- | ------ | ----------------------------------- |
| `mediaId` | string | ID of a registered music recording. |
| `path`    | string | Absolute path of the moved copy.    |

#### `music_analysis_status`

Read; for editor. The cached tempo, beat, hit and section analysis of the current music cache, or null, and its queued or running job.

| Input     | Type   | Description                         |
| --------- | ------ | ----------------------------------- |
| `mediaId` | string | ID of a registered music recording. |

#### `analyze_music`

Write; for editor. Queues the tempo, beat, hit and section analysis of a prepared music recording.

| Input     | Type   | Description                         |
| --------- | ------ | ----------------------------------- |
| `mediaId` | string | ID of a registered music recording. |

#### `list_images`

Read; for editor. Every registered image that can serve as a color reference, and the IDs of those whose original is missing.

| Input | Type | Description |
| ----- | ---- | ----------- |

#### `register_images`

Write; for editor. Registers images chosen in an approved root, read in place; each refused one carries the reason.

| Input   | Type            | Description                             |
| ------- | --------------- | --------------------------------------- |
| `paths` | array of string | Images inside an approved footage root. |

#### `register_image_path`

Write; for editor. Registers one typed image, read in place; a refused one carries the reason.

| Input  | Type   | Description                          |
| ------ | ------ | ------------------------------------ |
| `path` | string | Absolute image path on this machine. |

#### `create_style`

Write; for editor. Registers a style measured on reference videos or stills chosen in an approved root, read in place; measuring them can take a while.

| Input   | Type            | Description                                                 |
| ------- | --------------- | ----------------------------------------------------------- |
| `name`  | string          | Name the user gives the style.                              |
| `paths` | array of string | Reference videos or stills inside an approved footage root. |

#### `delete_style`

Write; for editor. Removes a registered style; its reference files are never touched.

| Input     | Type   | Description                 |
| --------- | ------ | --------------------------- |
| `styleId` | string | ID of the registered style. |

#### `list_jobs`

Read; for editor. Every job of the service queue this session: preparations, analyses, relinks, reference renders and exports, with their state, progress and outputs.

| Input | Type | Description |
| ----- | ---- | ----------- |

#### `get_job`

Read; for editor. One job of the service queue, with its state, progress, error and outputs.

| Input   | Type   | Description    |
| ------- | ------ | -------------- |
| `jobId` | string | ID of the job. |

#### `cancel_job`

Write; for editor. Cancels a queued or running job; a finished job stays as it is. Returns the job as it is now.

| Input   | Type   | Description    |
| ------- | ------ | -------------- |
| `jobId` | string | ID of the job. |

#### `export_preflight`

Read; for editor. Checks a project can be exported with a profile and estimates the space the render needs against the free space of the export folder, without reading sources or queuing anything.

| Input      | Type                    | Description                                                       |
| ---------- | ----------------------- | ----------------------------------------------------------------- |
| `document` | object                  | The project as the editor shows it, with at least one video clip. |
| `profile`  | "draft720" or "final4k" | draft720 (1280 × 720) or final4k (3840 × 2160).                   |

#### `start_export`

Write; for editor. Queues the export of a project snapshot with a profile once its space check passes; the finished job links the video and its receipt.

| Input        | Type                    | Description                                                       |
| ------------ | ----------------------- | ----------------------------------------------------------------- |
| `document`   | object                  | The project as the editor shows it, with at least one video clip. |
| `profile`    | "draft720" or "final4k" | draft720 (1280 × 720) or final4k (3840 × 2160).                   |
| `outputName` | string                  | Label and download name of the video.                             |

#### `start_reference`

Write; for editor. Queues a native reference render of a project snapshot, to compare with the preview; the finished job links the video and its receipt.

| Input      | Type   | Description                         |
| ---------- | ------ | ----------------------------------- |
| `document` | object | The project as the editor shows it. |

#### Edit commands

The `commands` of `edit`; their fields are described in the JSON Schema of the tool.

| Command               | Fields                                                                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `insert`              | `clip`, `index`                                                           | Insert a new video clip into the project clip array. A Ripple track plays its clips in array order, packed from its first clip; a track without Ripple places it at clip.start, and it must not overlap another clip.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `delete`              | `clipId`                                                                  | Remove a clip. A Ripple track closes the gap; on a track without Ripple the other clips keep their starts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `reorder`             | `clipIds`                                                                 | Reorder the whole project clip array; Ripple tracks play their clips in this order. Transitions between clips that are no longer adjacent become cuts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `trim`                | `clipId`, `sourceIn`, `sourceOut`                                         | Change a clip's source range. Its start stays; a Ripple track re-sequences the clips after it. Transitions or fades that no longer fit reject the edit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `trim-place`          | `clipId`, `sourceIn`, `sourceOut`, `start`                                | Change a clip's source range and start together, like a left-edge trim. On a Ripple track only the first clip's start can change; later starts follow the sequence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `split`               | `clipId`, `sourceFrame`, `newClipId`                                      | Split a clip into two clips with independent settings, joined by a cut; the second clip on the timeline gets newClipId. A reversed clip keeps its higher source frames first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `remove-source-range` | `clipId`, `sourceIn`, `sourceOut`, `newClipId`                            | Cut source frames [sourceIn, sourceOut) out of a clip. Removing the middle leaves two clips; removing an end trims the clip; removing everything deletes it. A Ripple track closes the gap; otherwise the remaining pieces keep their timeline positions. The range must lie within the clip's own range.                                                                                                                                                                                                                                                                                                                                      |
| `duplicate`           | `clipId`, `newClipId`                                                     | Copy a clip (range, speed, direction and detail) right after it. A Ripple track inserts the copy into its sequence; otherwise it starts at the original's end and must not overlap another clip.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `color-patch`         | `clipIds`, `adjustmentId`, `settings`, `hsl`, `curves`                    | Change Color settings of clips' grades or of an adjustment: a listed setting takes its value, null returns it to neutral, and settings left out keep theirs. Rejected as a whole while a listed scalar setting has keyframes on a target: change those with layer-key-set.                                                                                                                                                                                                                                                                                                                                                                     |
| `transform-patch`     | `layerId`, `settings`                                                     | Change Transform base settings of a video track: a listed setting takes its value, null returns it to neutral, and settings left out keep theirs. Rejected as a whole while a listed setting has Transform keyframes, which it then follows.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `speed`               | `clipId`, `speed`                                                         | Set a clip's speed. Its duration changes with it: a Ripple track re-sequences the clips after it, and overlaps or transitions that no longer fit reject the edit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `reverse`             | `clipId`, `reverse`                                                       | Play a clip backwards or forwards; its duration and placement do not change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `detail-patch`        | `clipIds`, `settings`                                                     | Change the static detail filters of one or several clips: a listed filter takes its value, null returns it to neutral 0, and filters left out keep theirs. An unknown clip rejects the whole command.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `music`               | `music`                                                                   | Replace every music track of the project.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `layer-key-set`       | `clipId`, `adjustmentId`, `layerId`, `frame`, `values`, `easing`, `reset` | Create or change the keyframe at frame of a clip grade, an adjustment or a track Transform in one command: each listed setting is keyed at its value (or disabled with null), others keep theirs, and a keyframe left without settings is removed. Without values it changes only the Easing or default flag of an existing keyframe, or with reset true alone adds a default keyframe (every setting neutral, held), as the editor button does. Rejected as a whole on an out-of-bounds value, a setting the target does not have, an Easing for a setting not keyed there, or a keyframe beyond the limit (64 per grade, 256 per Transform). |
| `layer-key-move`      | `clipId`, `adjustmentId`, `layerId`, `frame`, `nextFrame`                 | Move a whole keyframe to another frame; an occupied frame rejects the edit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `layer-key-remove`    | `clipId`, `adjustmentId`, `layerId`, `frame`                              | Remove a whole keyframe.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `layer-create`        | `layerId`, `name`                                                         | Add a video track on top of the others, with a neutral Transform (Opacity 1), Ripple on and no clips; a project has at most 8.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `layer-options`       | `layerId`, `name`, `enabled`, `ripple`                                    | Rename a video track, show or hide it, or turn its Ripple on or off; omitted fields keep their value. Turning Ripple on packs its clips from the first one's start; turning it off keeps their current starts.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `layer-remove`        | `layerId`                                                                 | Delete a video track and its clips; the last track cannot be deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `layer-order`         | `layerIds`                                                                | Set the composition order of the video tracks, bottom first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `place`               | `clipId`, `layerId`, `start`, `index`                                     | Move a clip to a track and position. On a Ripple track the array position decides its place in the sequence and start must equal the resulting start, unless it is the first clip.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `move-clips`          | `clipIds`, `delta`, `layerId`                                             | Move several clips together by the same number of frames. Overlaps, a start before frame 0 or transitions that no longer fit reject the whole move.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `transition`          | `transition`, `keepCut`                                                   | Set the transition between two adjacent clips of a track. Non-cut transitions need touching clips or an existing dissolve; without Ripple a dissolve or pause moves the right clip.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fades`               | `layerId`, `opening`, `closing`                                           | Change a video track's fade from black at its first clip or to black at its last clip: a listed fade takes its length, null removes it, and a fade left out keeps its length.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `adjustment-add`      | `adjustmentId`, `start`, `duration`, `settings`                           | Add an adjustment: a grade of every video track over a range, after clip grades. No overlaps; at most 1024.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `adjustment-remove`   | `adjustmentId`                                                            | Remove an adjustment and its keyframes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `adjustment-range`    | `adjustmentId`, `start`, `duration`, `keyframes`                          | Move or resize an adjustment; no overlaps.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `adjustment-split`    | `adjustmentId`, `frame`, `newAdjustmentId`                                | Split an adjustment: both pieces keep its whole grade and the keyframes within their ranges.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `adjustment-enable`   | `adjustmentIds`, `enabled`                                                | Turn adjustments on or off, as the eye on each one does in the editor: one that is off keeps its range, Color and keyframes but grades nothing in stills, sheets and export. In the commands of still or timeline_sheet it compares a look with and without an adjustment without saving.                                                                                                                                                                                                                                                                                                                                                      |
| `bookmark-add`        | `frame`                                                                   | Add a bookmark, a snap point that is never rendered; at most 1,000.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `bookmark-move`       | `frame`, `nextFrame`                                                      | Move a bookmark; an occupied frame rejects the edit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `bookmark-remove`     | `frame`                                                                   | Remove a bookmark.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `select-set`          | `mediaId`, `ranges`                                                       | Replace a recording's kept ranges; an empty list makes the whole recording available again. Kept ranges never retime or render anything.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `select-narrow`       | `mediaId`, `ranges`                                                       | Replace a recording's kept ranges with ranges inside the existing ones; it never keeps more frames.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

<!-- operation-catalog:end -->

## Operations

The operations of the assistant and the editor, with their bounds (the generated catalog above
holds their inputs). Session and editor-only ones are listed because they share the
registry; the assistant never sees them.

| Operation            | Audience  | Purpose                                                                                                                                                                                                                                                                                                                                                                                 | Bounds                                                                                 |
| -------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `session_start`      | both      | Start an assistant session: checkpoint, brief; refuses when a session is active or the revision is stale (the editor flushes autosave first)                                                                                                                                                                                                                                            | One session per project                                                                |
| `session_status`     | both      | State, brief, edit log, notes (editor banner and LLM resource)                                                                                                                                                                                                                                                                                                                          |                                                                                        |
| `session_end`        | both      | Take over (editor) or finish with notes (assistant); the notes appear in the editor's hand-off dialog                                                                                                                                                                                                                                                                                   |                                                                                        |
| `checkpoint`         | both      | Named checkpoint of the current document; `checkpoint_restore` replaces the document in one revision after checkpointing the current state; `checkpoint_copy` (editor only) saves a checkpoint as a new project                                                                                                                                                                         | Last 5 per project                                                                     |
| `edit`               | both      | Apply a batch of commands atomically; with a session it also enforces selects and bin membership; returns the new revision, the duration and what changed, or the first failing command's message                                                                                                                                                                                       | ≤ 64 commands                                                                          |
| `preview_edits`      | both      | Dry run of a batch against the saved revision: resulting duration, clip count and what would change, or errors, no save                                                                                                                                                                                                                                                                 |                                                                                        |
| `describe_project`   | both      | Compact timeline: tracks with their Transform Opacity and keyframe count, clips with timecodes and grade summaries, transitions, adjustments with what they change, music, recordings with their kept ranges, bookmarks                                                                                                                                                                 |                                                                                        |
| `describe_track`     | both      | One video track's Transform (Opacity included) and keyframes, what each clip's grade changes with the adjustments over it, its keyed settings, the clip grade and adjustment keyframes on request and the values that apply at requested frames, with the adjustment there ([#252](https://github.com/Plonk42/PasCap/issues/252), [#288](https://github.com/Plonk42/PasCap/issues/288)) | ≤ 32 frames                                                                            |
| `describe_recording` | both      | Shot descriptors (below) inside the selects, flight data, damage, the steady-range limits applied, an opt-in sheet (`sheet: true`) of each steady range's middle frame ([#239](https://github.com/Plonk42/PasCap/issues/239))                                                                                                                                                           | Computed on request, no cache                                                          |
| `still`              | both      | One composed project frame from the proxies (`frame`, `width`, `crop?`, `commands?` for a candidate), JPEG ([#238](https://github.com/Plonk42/PasCap/issues/238))                                                                                                                                                                                                                       | Serial, two waiting; refused (409) while an export or reference job runs; image budget |
| `timeline_sheet`     | both      | Contact sheet of project frames (`frames[]`, `commands?`), JPEG plus legend                                                                                                                                                                                                                                                                                                             | Same as still                                                                          |
| `recording_sheet`    | both      | Contact sheet of a recording's proxy frames (`mediaId`, `frames[]`), ungraded, JPEG plus legend                                                                                                                                                                                                                                                                                         | Same as still                                                                          |
| `compare_recordings` | assistant | Candidate shots of several recordings in one ungraded sheet, by default each one's best steady range, 1–4 cells each, with a legend                                                                                                                                                                                                                                                     | Same as still                                                                          |
| `hand_off_readiness` | editor    | What the assistant can use in a project (proxies, motion and music analysis, a running export) and how a client connects                                                                                                                                                                                                                                                                | Pure read                                                                              |
| `music_waveform`     | editor    | The level of a music recording every 10 ms for the editor's waveform, cached as `waveform-v1.json`                                                                                                                                                                                                                                                                                      | Read from the PCM cache                                                                |
| `estimate`           | both      | Auto adjust, Auto white balance or detail measurement of a clip (whole, or 1 s around a frame), a track or a recording range, with the edit commands writing it to clip grades (below, [#240](https://github.com/Plonk42/PasCap/issues/240))                                                                                                                                            | Serial with stills; ≤ 16 proxy frames                                                  |
| `music_analyze`      | editor    | Not an operation: the editor queues the job (**Analyze music**) and the Hand off dialog's readiness list queues it; `music_analysis` (both) returns tempo, meter, beats, hits and sections at project frames, in an optional window                                                                                                                                                     | Background job kind                                                                    |
| `check_alignment`    | both      | Boundary-to-beat report (below)                                                                                                                                                                                                                                                                                                                                                         | Pure, bounded by clip/beat counts                                                      |
| `snap_cuts_to_beats` | both      | `layerId`, `prefer` (beat, downbeat, hit or beat-or-hit), `minimumSeconds`, `apply`: the alignment helper, a proposal or one `edit` batch                                                                                                                                                                                                                                               |                                                                                        |
| `beats_to_bookmarks` | both      | Not an operation: the assistant adds `bookmark-add` commands for the frames `music_analysis` lists; the editor snaps to beats directly (**Snap to beats**)                                                                                                                                                                                                                              | ≤ 1,000 bookmarks                                                                      |

There are deliberately no `add_clip`/`set_transition`-style wrappers: those are `edit`
commands, already described in `editCommandSchema`, and a wrapper would be a second place
to maintain. The brief carries no permissions: every command is available.

### Stills and contact sheets

Implemented ([stills](../../src/server/stills.ts)). Pipeline for project
frame $f$, at the 1280 × 720 draft size:

1. `sampleTimeline(document, f)` and `sampleSlots` give the active sources with their evaluated
   clip grade and adjustment, Transform, Detail, weights and Opacity.
2. Each source decodes proxy frame `sourceFrame` with FFmpeg: input `-ss` a quarter frame
   before it, so accurate seeking returns exactly that frame (a native test compares it with
   a full decode across GOP boundaries), fitted and padded like the export's decode, as
   `rgb24`. Damaged ranges follow the proxy, which is already black there.
3. Each enabled track is composed as one group with `composeLayerFrame` on the CPU
   compositor pool, then source-over the tracks below with the export's `sourceOverGroup`
   ([group composition](../LAYERS_AND_KEYFRAMES.md#group-composition)); timeslots draw
   geometry without decoding.
4. Over opaque black, the RGB is rounded to 8 bits; FFmpeg scales it (area) and encodes
   one JPEG. Sheets tile the frames row by row with a 4-pixel black gap and return a legend
   `{ cell, frame, timecode, clipIds }` instead of burnt-in text.

Operations return the JPEG base64-encoded in JSON with its size; the MCP endpoint turns
it into image content. Optional `commands` apply to the saved revision in memory before
composing, so the LLM can compare a grade or a transition without a revision; they are
validated like an `edit` and against the recordings' frames, and never written. A `crop`
renders a region of the 1280 × 720 composition at 1:1, to judge Sharpen and Denoise. A `still`
with `compare` ([#282](https://github.com/Plonk42/PasCap/issues/282)) renders the frame twice side
by side in one picture, each half at the width asked (or the crop at 1:1), 4 pixels apart: on the
left as saved (`saved`, with the candidate `commands` on the right) or without any Color and
Detail (`original`, composed like the editor's **Original** preview, keeping geometry, Opacity and
fades), its legend naming what each half `shows`. Stills
show the 720p proxy composition: the export at 4K differs in resolution only, as the preview
does ([detail filters](DETAIL_FILTERS.md#kernel)).

The image budget is service configuration with conservative defaults:
`PASCAP_ASSISTANT_STILL_WIDTH` (480; still width and largest crop side, 160–1280),
`PASCAP_ASSISTANT_SHEET_CELL_WIDTH` (240, 96–640) and `PASCAP_ASSISTANT_SHEET_CELLS` (16,
1–24). A request may ask for less, never more; a single-frame sheet renders at the still
width. At the defaults a still is about 35 KB and a 4 × 4 sheet 972 × 556.

Every picture stays in the client's conversation, and many clients limit how many it may
hold: VS Code with Claude refuses a request carrying more than 20, after which the conversation
cannot continue ([#243](https://github.com/Plonk42/PasCap/issues/243): a run that looked at
each candidate in its own sheet reached 21). That limit belongs to the client, not to PasCap,
which enforces none (owner, 2026-10-21): the guide asks the assistant to spend pictures where
they decide something (one `compare_recordings` sheet of many candidates, one `timeline_sheet`
of the cut) and, when its client has subagents, to let them look at groups of recordings in
their own conversations. `describe_recording`'s sheet is opt-in, and sheets hold 16 cells by
default.

Measured read-only on the owner's flight (one track, Shadows keyed; 16-thread host): a still
takes 0.6–0.8 s and a 9-frame sheet 6 s. Shadows, Highlights, HDR, Local contrast and Detail
use the neighborhood kernel, about 3 s per 720p frame in process and 1 s on the pool;
the GPU worker is not used.

### Shot descriptors

Implemented ([#239](https://github.com/Plonk42/PasCap/issues/239),
[recording shots](../../src/shared/recording-shots.ts)). PasCap does no pattern recognition
(owner, 2026-10-21): `describe_recording` maps where a recording is usable and how its camera
moves; the model judges what it shows from pictures. From the cached motion analysis and
flight data, without decoding:

- the steady ranges within the limits Source preview sets (`maxJolts`, `minMovement`, `maxMovement`,
  `minFlightSpeed`, `maxFlightSpeed`, each from the request, else the active session brief, else
  its default: 2, 0, 10, 0 and 20, the maxima at their top having no limit; a minimum not below its
  maximum is refused), as Source preview finds them (`smoothRanges`, damaged frames excluded), cut to the
  project's kept ranges (pieces under 2 s dropped), in source order; each with its length,
  mean and peak picture movement (% of image width per second), mean jolts, a camera move
  name and mean flight data (height, horizontal and vertical speed, distance from home);
- the camera move is arithmetic on the mean `tx`/`ty`/`zoom`/`rotation` of the range, read as
  the move that would cause it: content moving right is a pan left, down a tilt up, growing a
  push in, plus rotation; a component carrying 60 % of the movement names it alone, else the
  two largest are named; under 0.5 % of the width per second it is `static`. A sideways
  flight looks like a pan and an orbit like a pan; the names describe the picture, not the
  flight;
- each range's `kind` and `rank`, as Source preview ranks its suggestion
  ([steady ranges](../TIMELINE_EDITING.md#camera-motion-and-the-best-steady-range)): `orbit`
  (rotation carries 30 % of the movement, or sideways movement 50 % while the drone flies at
  1 m/s or more), `reveal` (a climb of 1 m/s or more, or a pull out carrying 40 %), `approach`
  (only pushing in), `static` (as above) or `move`; rank 1 is the best;
- recording facts: name, duration, damaged ranges, the share of still frames (hovering)
  and whether flight data exists;
- unless `sheet` is false, one contact sheet (`recording_sheet`) of each range's middle
  frame, the best-ranked ranges when they do not all fit the image budget, with each
  range's `cell`.

The thumbnails' picture facts first proposed (mean luma, colorfulness) were dropped: the
model sees the pictures. A recording without motion analysis returns no ranges and
`motionAnalyzed: false`; an unprepared one is refused.

Flights often hold several near-identical takes of one subject, of which the user keeps only
the best. `compare_recordings` shows candidates from several recordings in one ungraded
sheet: each candidate is a recording and a source range (by default its best steady range
inside the kept ranges within the session's steady-range limits, else its first kept range or the
whole recording), shown in 1–4 cells at the centers of equal parts of the range, one row per
candidate when there are several cells. Its legend gives each candidate's cells, range, length
and frames. Like the other sheets it is limited by the image budget's cells per sheet
(16 by default: sixteen candidates, or four with four cells each).

### Server-side Auto adjust, white balance and detail measurement

Implemented ([#240](https://github.com/Plonk42/PasCap/issues/240),
[estimate](../../src/server/operations/estimate.ts)). `estimate` analyzes one target and returns
values plus the `edit` commands that apply them; it edits nothing itself:

- **clipId**: the whole clip, the frames **Auto**'s Clip source reads (`autoAdjustFrames`);
  with `frame`, the project frames within 1 s of it in the clip, mapped through retiming, as the
  Playhead source and **Auto white balance** read them (white balance weighs each project frame,
  Auto adjust each source frame once, as in the editor);
- **layerId**: every clip of the track by duration (`trackSamples`), one compromise, values only
  (`commands: false`): there is no track grade to write;
- **mediaId** with `sourceIn`/`sourceOut`: a recording range, values only;
- **clipIds** (up to 64), or **layerId** for `detail` or `applyAs: shots`: each clip on its own,
  whole, one call returning a `clips` list of results in timeline order
  ([#274](https://github.com/Plonk42/PasCap/issues/274)).

`kind: auto-adjust` runs `analyzeAutoAdjust` and scales the correction by `intensity` (80 %
is the fitted correction); `white-balance` runs `frameIlluminant` and `poolWhiteBalance`;
`match` ([#315](https://github.com/Plonk42/PasCap/issues/315),
[#314](https://github.com/Plonk42/PasCap/issues/314)) is Color → Match
([Color match](COLOR_MATCH.md)): it reads one frame of each target (`frame` with `clipId`, else
the clip's middle frame) and matches it with `matchFrame` to one reference frame, the hero's
(`referenceClipId` at its middle frame, the clip playing at `referenceFrame`, or both: that frame
of that clip) as its grade shows it, or a recording's frame as shot (`referenceMediaId` with
`referenceSourceFrame`), reported in `reference` with `likeness` (0 different scenes, 1 the same
scene); or, with `style`, moves Auto's correction towards a registered style with `matchStyle`,
reported in `style`. `intensity` moves the grade towards the match, 100 % by default. The hero
is left out of `layerId` and refused in `clipIds`, and a clip is refused at the reference frame
itself; `list_styles` (both) lists the styles with their references' file names and looks. Their
commands are the editor's and write clip grades only, never adjustments: with `clipId`, the
clip grade's values as one `color` edit leaving animated settings unchanged
(listed in `unchanged`), or with `applyAs: keyframe` the settings captured at the source frame
shown at `frame`, like their
diamonds ([shared helpers](../../src/shared/auto-color.ts)). `applyAs: shots`
([#272](https://github.com/Plonk42/PasCap/issues/272), clip grades since
[#273](https://github.com/Plonk42/PasCap/issues/273)) writes each analyzed clip's own correction
into its clip grade, one `color` command per clip keeping the grade's other settings and keyframes;
the grade applies before any adjustment and stays with the clip when it moves, and a
cross-dissolve blends the two clips' grades. The frames are decoded on the
still renderer's serial queue from the proxy with FFmpeg, at the editor's analysis size
(`analysisSize`, 320 × 180 for a 720p proxy) in RGBA, area-scaled with full chroma
interpolation. That is the exact BT.709 conversion (checked at patch centers within one code);
the browser's canvas readback is not bit-identical: Chrome's unscaled path (libyuv) uses 2.0
for BT.709's blue coefficient 2.112. On a synthetic flat proxy the fitted settings agree with
the page's within 0.07 (Whites and Temperature differ most; most within 0.02), checked by a
browser test at 320 × 180 and 1280 × 720. A request takes about 2 s for 16 frames of a
720p proxy.

`kind: detail` measures proxy luma at the proxy's own size, the 720-line scale whose units the
detail filters use ([detail estimate](DETAIL_FILTERS.md#detail-estimate)), on up to 8 frames,
and suggests Denoise and Sharpen with a `detail` command for a clip. The proxy is a clean
H.264 encode downscaled from the original, so it shows little of the original's noise: on the
owner's DJI recordings it measures almost none. The suggestions are starting values to judge on
a 1:1 `still` crop; Clarity is a look and is never suggested. Compression blockiness, first
proposed, is not measured: the proxy's blocks are its own encode's, not the original's.

## Music analysis

Implemented ahead of the registry (owner, 2026-10-20): the job and cache are served by
`analyze_music` and `music_analysis_status` operations for the editor, described in
[speed and audio](../SPEED_AND_AUDIO.md#music-analysis). The assistant reads it through
`music_analysis` ([#241](https://github.com/Plonk42/PasCap/issues/241)): for each music clip of
the project, tempo, meter, beats with downbeats and strength, hits with their band and
strength, and sections mapped to
project frames through the clip's placement, source range and loops (`musicBeatFrames`,
`musicHitFrames`, `musicSampleRanges` in [beat alignment](../../src/shared/beat-alignment.ts)),
in an optional frame window, at most 2,000 beats and 2,000 hits per clip. `detail: summary`
([#275](https://github.com/Plonk42/PasCap/issues/275)) leaves out the beats and the light hits,
keeping their counts: on the owner's 3:37 song without a steady beat it reads 9 KB instead of
17 KB. `describe_project` likewise takes `include` (videoTracks, musicTracks, recordings,
bookmarks) and `layerId`, and `describe_track` takes `include` (its Transform base, its keyframes
with only their keyed settings, its clips' grades, the values at frames) and `settings`: on the owner's graded
rough cut (39 keyframes), the values of three settings at eight frames read 1 KB instead of the
27 KB the whole saved track took. `estimate` with `commands: false` returns the values only. Grades are
reported by what they change ([#288](https://github.com/Plonk42/PasCap/issues/288)): the scalar
settings that differ from neutral, the HSL ranges and curves that are not neutral, and a keyframe
count, for each adjustment in `describe_project` and each clip in `describe_track` (with the IDs
of the adjustments over it); `describe_track`'s `keyframes` part lists the clip grade and
adjustment keyframes. Both reads also give each clip's Detail (Sharpen, Clarity, Denoise) that is
not neutral ([#309](https://github.com/Plonk42/PasCap/issues/309)). Reads leave out every value
at its default: neutral settings (also in `describe_track`'s values at frames), normal speed,
forwards, cuts, no fades, shown and Ripple video tracks, kept whole and still-to-review
recordings, ready ones. Writes
keep what they leave out: `color-patch` changes several Color settings of
several clips or of an adjustment, with `null` returning a setting to neutral, so copying a look
lists only what differs. On a synthetic project shaped like the owner's rough cut (29 graded clips
on two tracks, 6 adjustments), `describe_track` with six frames reads 9.5 KB instead of 24 KB
(its clip grades 4.6 KB instead of 19 KB), and `describe_project` 13.3 KB. The method
as built, with its constants and measured agreement, is in
[speed and audio](../SPEED_AND_AUDIO.md#music-analysis) (it also covers key, swells, silences
and per-second tone); in outline:

Runs in a worker thread (as `motion-pool` does), streaming the PCM cache in 1 MiB blocks,
mono downmix in float; no new dependency (a small radix-2 FFT in TypeScript).

| Stage          | Method                                                                                                                                                                                                                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Features       | 2,048-sample Hann window, hop 480 (100 Hz); 40 mel bands 30 Hz–16 kHz                                                                                                                                                                                                                                                 |
| Onset envelope | Spectral flux of the band levels, normalized; pitch-class profiles for downbeats, sections and key                                                                                                                                                                                                                    |
| Tempo          | Autocorrelation of the envelope, candidates 50–220 BPM, the fastest strong periodicity with a mild prior around 120 BPM; one tempo for the song, an 8 s window taking its own only at a real tempo change; no steady beat (no tempo, meter or beats) when the confidence is below 0.3 or the pulse clarity below 0.25 |
| Beats          | Dynamic-programming beat tracking on the envelope at the song's tempo, refined to the strongest onset within ±20 ms, then moved onto the straightest line through its neighbors so the grid is even; `strength` from the envelope                                                                                     |
| Downbeats      | Dynamic programming over each beat's kick-band and chord-change salience gives it a bar position; 3 beats per bar only when it scores 1.2 times better than 4; `meter` with a confidence; a heuristic the LLM may ignore                                                                                              |
| Loudness       | RMS per 100 ms in dBFS                                                                                                                                                                                                                                                                                                |
| Sections       | Novelty from a checkerboard kernel over the self-similarity of 1 s band-energy and chroma averages; boundaries at prominent peaks moved to the nearest downbeat within 2 s, sections ≥ 8 s; kinds from relative loudness and slope (`quiet`, `build`, `peak`, `release`)                                              |
| Hits           | Envelope peaks standing out locally and waveform teeth, at least 50 ms apart, with band and strong flag ([details](../SPEED_AND_AUDIO.md#music-analysis)): places worth cutting on                                                                                                                                    |

Bounds: features for a 10-minute song are 60,000 × 40 floats (about 10 MB) and the PCM is
never held whole; one analysis at a time, in the background after other jobs, cancellable,
tied to the PCM cache's identity like `motion-v3.json` is to the proxy's `verifiedAt`.
Missing analysis for an older cache shows an explicit **Analyze music** action; nothing is
rewritten silently.

Validation uses synthetic signals only: click tracks and amplitude-modulated noise at
60–200 BPM with offsets, swing, a tempo change and added noise; beats within ±35 ms
(about one project frame) at F-measure ≥ 0.95, tempo within 2 % (or its double/half
flagged), downbeats ≥ 0.8 on accented bars, sections at synthetic loudness steps;
deterministic results; a loop-placed music track maps beats to project frames across the
wrap. Real songs are evaluated by the owner, not by CI.

Editor value independent of the assistant: beat ticks (downbeats stronger) and hit marks on
each music lane from its analysis, with its sections, swells, silences and tone, and **Snap to
beats** beside **Snap** in the timeline toolbar (beats, downbeats only, strong hits or beats and
strong hits, following each music clip's placement), after which every snapping gesture lands
on the music without writing anything to the project ([snap to beats](../TIMELINE_EDITING.md#snap-to-beats)).

### Alignment helpers

Implemented ([#241](https://github.com/Plonk42/PasCap/issues/241),
[beat alignment](../../src/shared/beat-alignment.ts)); beats are those of every analyzed music
clip on the timeline (or one), merged by frame, and hits its strong hits.

- `check_alignment`: for every boundary of every video track (or one), the moment the viewer
  perceives (the cut; the middle of a dissolve's overlap; the middle of a black pause's slot;
  a fade through black's boundary), the nearest beat, downbeat and strong hit with signed
  offsets in frames (positive: the change comes after it), and a summary: boundaries within
  one frame of a beat, downbeat or strong hit and the mean absolute offset from the beat.
- `snap_cuts_to_beats`: on one Ripple track, left to right, trims each boundary's left clip
  (its OUT as displayed, so source IN for a reversed clip) so the perceived moment lands on
  the nearest beat, downbeat or strong hit (`prefer`: `beat`, `downbeat`, `hit` or
  `beat-or-hit`), before or after it. Moving it earlier shortens the clip, like
  the editor's **Trim end**; moving it later lengthens the clip, when its recording has the
  footage inside its kept ranges. When the nearest beat cannot be reached, the nearest on the
  other side is tried. Each clip stays at least `minimumSeconds` long; transitions keep their
  durations and later clips follow, so a cut keeps about its length instead of drifting
  earlier at every boundary. A boundary that reaches neither beat stays put with the reason.
  Returns the `trim` commands and each boundary before and after as a proposal, or with
  `apply` and `expectedRevision` saves them as one `edit` (the session rules apply). With slow
  motion a boundary can land a frame from the beat; `after` says where, and `target` whether the
  frame reached is a beat, a downbeat or a hit
  ([#276](https://github.com/Plonk42/PasCap/issues/276)). `maxShift` (frames) leaves a boundary
  whose nearest target is farther where it is; boundaries listed in `keep`, or with `keepOnHit`
  already within one frame of any hit, are not snapped and, when earlier trims move them, their
  left clip takes them back to their first frame; each reports why.
- No `beats_to_bookmarks` operation: bookmarks are `bookmark-add` commands at the frames
  `music_analysis` lists. Not done: the first/last video frame against the music's first and
  last beat.

## MCP server

Implemented ([#242](https://github.com/Plonk42/PasCap/issues/242),
[mcp.ts](../../src/server/mcp.ts)) with the official MCP TypeScript SDK v2
(`@modelcontextprotocol/server` and `@modelcontextprotocol/node`): `/mcp` on the service's
loopback port is its `createMcpHandler`, mounted on Fastify with `toNodeHandler` after the
token check (`reply.hijack()`). It serves the 2026-07-28 protocol revision and, for
2025-era clients, stateless Streamable HTTP; each request gets a fresh `McpServer` from one
factory, so both eras offer the same tools. The SDK handles negotiation, `tools/list`,
`tools/call`, notifications, JSON-RPC errors and the 405 for session `GET`/`DELETE`. The
tools are registered in a loop from the operations whose `audience` includes `assistant`:
name, description, the zod input schema (published as JSON Schema with its nested
descriptions, and validated on every call) and a read-only hint from `access`. A call runs
the same `runOperation` as the HTTP route; pictures become image content beside a JSON text
legend, other outputs JSON text, and a rejected call is a tool error carrying the service's
reason, so the model can correct it. An unknown tool is a protocol error.

The owner preferred the standard SDK to a hand-written endpoint (2026-10-21): it follows the
protocol as it evolves, and resources, prompts, progress or subscriptions come with it. v2 is
the SDK's stable line (v1, `@modelcontextprotocol/sdk`, only receives fixes); its server needs
zod 4, which PasCap already uses, and adds five production installations (the SDK's three
Apache-2.0 packages, Hono and its Node adapter) ([licensing](../LICENSING.md)).

Authentication is a bearer token generated at the first startup and kept in
`<dataDir>/mcp-token` (owner-only, like the rest of the data directory); `/mcp` is exempt
from the `x-pascap-client` rule and keeps the Host/loopback and Origin checks. The VS Code
configuration is in [development](../DEVELOPMENT.md#mcp-endpoint); the Hand off dialog shows it (**How to connect**). Clients that only launch stdio servers use `npx mcp-remote
http://127.0.0.1:4318/mcp --header "Authorization: Bearer …"`; PasCap ships no process of
its own.

Conventions, by the operations rather than the endpoint: frames are authoritative and
outputs also carry `MM:SS:FF` timecode (30 fps NDF, as the editor shows); every write returns
the new revision; validation failures are tool errors with the service's message (for
example an overlap or an invalid fade), never exceptions. `edit` also returns what the batch
changed in `describe_project`'s shape, and `preview_edits` what it would change: tracks,
adjustments and music tracks added or changed, every clip added or changed (those a Ripple
track moved included) with its track, the IDs of what it removed, recordings whose kept ranges
changed and the bookmarks when they changed, so the model follows its batches without reading
the project again. Where the description only summarizes a value (a clip's or adjustment's
grade, a track's Transform), the saved value decides whether the item changed; the model reads
the values themselves with `describe_track`.

Each tool carries its operation's `title` (shown by clients, for example in approval prompts)
and annotations: reads are `readOnlyHint`; writes are `destructiveHint` unless the operation is
`additive` (`checkpoint`, `session_start`, `session_end`), and `idempotentHint` only for
`checkpoint`, which returns an existing identical checkpoint.

### Resources and prompt

Implemented: one resource, `pascap://guide` (Markdown), holding the playbook below
([assistant-guide.ts](../../src/server/assistant-guide.ts) is its text), and one prompt,
`rough_cut { request? }`, which hands the playbook to the model with the user's request. The
server instructions point to both. Clients differ: VS Code shows the prompt as
`/mcp.pascap.rough_cut` and lets the user attach the resource, but its model cannot read a
resource on its own, so the instructions carry the playbook's seven steps in short, naming the
key tools ([#281](https://github.com/Plonk42/PasCap/issues/281)). The picture tools'
descriptions (`still`, `timeline_sheet`, `recording_sheet`, `compare_recordings` and
`describe_recording`'s sheet) end with this service's image budget, generated from its
configuration, so a client learns the limits before a call is refused.

The other resources first proposed are not built: each duplicated an operation the model calls
anyway (`session_status`, `describe_project`, `describe_recording`, `music_analysis`), and
resources need the client's cooperation to reach the model.

| URI              | Content                                                                   |
| ---------------- | ------------------------------------------------------------------------- |
| `pascap://guide` | The assistant playbook below, so the client needs no custom system prompt |

### Tools

The tools are exactly the operations with `assistant` in their audience; the generated
catalog in this guide is their reference. Everything that changes the project goes
through `edit`, whose command vocabulary is `editCommandSchema`: inserting, trimming,
placing and removing clips, transitions, fades, music, Color (including an Auto adjust
result applied through `color`), Detail, speed, Reverse, Transform, tracks, bookmarks,
keyframes and the new `select-narrow`. The playbook, not the tool list, says when to use
which command (for example static grades unless the brief wants animation).

### Guards

- No assistant operation takes a filesystem path, imports, prepares, relinks, exports,
  deletes a project or removes a recording from the project; `audience` is a required
  field, so an operation cannot reach the assistant by omission.
- Session required for every write; the lease belongs to the project's session in the
  service, so no token ever reaches the LLM. A take-over or expiry ends the session: later
  writes fail with "The user took the project back."
- Selects and bin membership are enforced in the service's `edit`, not
  in the MCP layer.
- Image responses are at most 1 MB each; stills and estimates render one at a time, with up to
  16 calls rendering or waiting their turn, each waiting at most 5 minutes before it starts
  (then refused with that reason), and are refused during exports; each render has a 120 s limit.
- Every batch is validated like a save (`projectSchema`, layout, `assertProjectSources`).
- Every operation that reads a saved project returns the `revision` it read
  ([#278](https://github.com/Plonk42/PasCap/issues/278)), so a result read before or during an
  edit can be recognized; reads take no lock and keep their order.

## Hand-off in the editor

Follow mode, Take over, restore and the Hand off dialog are implemented
([#236](https://github.com/Plonk42/PasCap/issues/236), [AssistantSession.tsx](../../src/web/AssistantSession.tsx)):

- While the page is visible the editor polls `session_status` (without checkpoints) every
  1.5 s. During an active session it shows a banner, **An assistant is editing this project**,
  with the edit count, the last command and **Take over**. Edits and Undo/Redo are refused
  with a message; whenever the editor is idle (no draft, gesture or pending save) it adopts
  each newer saved revision, replacing its history like a project switch. A draft the user
  had before the session stays in the editor, its saves refused (423) until the session ends.
- The preview follows the assistant: each `edit` records in the session's edit log the
  earliest project frame it changed (`editedFrame` in [edited-frame.ts](../../src/shared/edited-frame.ts):
  clips and their placement and grades, transitions, fades, keyframes, adjustments, bookmarks and
  music clips), and
  adopting a revision seeks to the latest such frame, unless the preview is playing. Changes
  without a particular frame (a track's Transform base, an adjustment's Color values, kept
  ranges, the title) leave the playhead where it is.
- **Take over** calls `session_end`. When a session the editor saw ends (Take over, the
  assistant's `session_end` with notes, or expiry), the editor adopts the latest revision once
  and shows who ended it, the edit count and the notes, with **Restore project before
  session**: `checkpoint_restore` of the session's start checkpoint, after checkpointing the
  current state, in one revision; the editor reloads it with a fresh history. **Open as new
  project** (`checkpoint_copy`, editor only) saves that checkpoint as a new project titled
  "… (before assistant)" and opens it, leaving the assistant's version as it is. An **Edit
  log** disclosure lists the session's batches, each with a timecode button seeking to the frame
  it changed. The summary is dismissed with ×.
- **Checkpoints** (header, [Checkpoints.tsx](../../src/web/Checkpoints.tsx)) lets the user use
  the same operations without a session: `checkpoint` with an optional name, `session_status`
  for the list, `checkpoint_restore` and `checkpoint_copy` per row ([#253](https://github.com/Plonk42/PasCap/issues/253)).
  The editor saves pending changes first. `checkpoint_restore` checks the write lease before it
  checkpoints the current state, so a restore refused during a session (423) leaves the list as it
  was.
- **Hand off** (header, beside Export; [HandOff.tsx](../../src/web/HandOff.tsx)) opens a
  dialog with the brief's fields (notes, a placed music track or Any, target length, most clips,
  and **Steady ranges as in Source preview**, which sends the limits set there that differ from
  their defaults) and **What the assistant can use**, from `hand_off_readiness`
  (editor only): bin recordings prepared, their camera motion analyzed, music prepared and
  analyzed, a running export. Missing jobs are queued from the dialog (**Prepare N**,
  **Analyze N**) and the list refreshes every 2 s while they run; none of it blocks the
  hand-off (decided 2026-10-21: the assistant works with what is ready). Confirm flushes
  autosave and calls `session_start` with the brief.

- **Assistant connection**, below the readiness list, says whether an MCP client has called
  PasCap with the token since the service started (`hand_off_readiness.connection`: the last
  call's time and the name the client gave, from `initialize` or the 2026 revision's
  `io.modelcontextprotocol/clientInfo` meta), refreshed every 5 s. **How to connect** gives the
  endpoint, the token file and a VS Code `mcp.json` entry that prompts for the token, with
  **Copy configuration**, and says to restart the server in the client after updating PasCap:
  clients keep the tool list they loaded (VS Code: **MCP: List Servers** → **Restart Server**),
  and the stateless endpoint cannot notify them. The token itself never reaches the editor.

The dialog places no music (owner, 2026-10-21): placing is an edit, not part of a brief. The
**Music track** field names a placed track; with none placed, the assistant finds the project's
music recordings in `describe_project` and places one with the `music` command, or the user
places it on the timeline first.

## Assistant playbook (the `pascap://guide` resource)

The LLM is told what good looks like and what PasCap can do; the tools do the arithmetic.

1. **Read** the session brief, the project and the recordings. Note the music's tempo,
   sections and length; decide the target duration (music length unless the brief says
   otherwise; the music fades out if the cut is shorter).
2. **Select**: for each recording, read its shots inside the selects; look at a contact
   sheet of each candidate steady range; keep the strongest ranges (composition, light,
   movement that completes within the range) and narrow selects for the rest. Prefer
   whole camera movements over fragments; avoid damaged and hovering stretches.
3. **Structure**: order shots to tell the flight (chronological or by place, wide
   establishing shots at section starts, the most dramatic movement on the music's peak,
   calm shots in quiet sections); plan clip lengths from the sections and the beat grid
   (longer clips on slow music, cuts on downbeats at peaks). Use a second track only for
   deliberate overlays the brief allows.
4. **Build** on one Ripple track with `edit` (`insert` commands) in order, then
   `snap_cuts_to_beats`;
   check `check_alignment` and a `timeline_sheet` around each boundary. Set transitions:
   cuts on beats, short dissolves (8–15 frames) between related shots, fade through black
   between sections, opening and closing fades matching the music's fade.
5. **Grade**: `estimate auto-adjust` on a representative clip, or with `applyAs: shots` for a
   correction per shot, applied at 80 % to clip grades; an adjustment only for a look shared by
   every shot of a stretch. To make shots alike, `estimate match` with a hero clip, then one
   adjustment for the shared look. Compare `still`s of two or three frames per clip before and after; adjust
   Temperature/Tint or Exposure in a clip's grade when shots differ. Set Detail per clip from `estimate detail`, verified
   on a 1:1 crop (no halos, no waxy denoise).
6. **Verify**: a full `timeline_sheet`, the alignment report, the duration against the
   target, every clip inside its selects, music fades; then `session_end` with notes
   naming the structure, the choices and anything the user should look at.

The served text ([assistant-guide.ts](../../src/server/assistant-guide.ts)) follows these
steps with the tools that exist: footage from `describe_recording`, `compare_recordings` and
`recording_sheet`, the
music from `music_analysis`, `preview_edits` before a batch, and grading from `estimate` and
`describe_track` with candidate `still`s.

## Delivery plan

Each phase is one or more issues; routes follow [the workflow](../GITHUB_WORKFLOW.md).
Persisted formats, service routes and the new dependency are risky (PR with
auto-merge); editor UI and docs are routine.

| Phase | Work                                                                                                                                                                                                                                                                                           | Route                                                             | Validation                                                                                                                                                                                              |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | **Implemented:** Foundations, no behavior change: `editCommandSchema` with descriptions (type-equality test), the operation registry with its HTTP loop, typed web client and catalog script, first operations `describe_project` and `edit`                                                   | #228 routine (refactor); #229 PR (new route family, check script) | Unit: registry drift gates, HTTP contract test, `applyCommand` suite unchanged; `npm run check` catalog check                                                                                           |
| 1     | **Implemented:** Project `selects` (schema bump, migration, fixture, `select-set`/`select-narrow` commands), Source preview applies to selects, **Keep this range too**                                                                                                                        | Risky (schema)                                                    | Unit: schema/migration/commands; browser: source range round trip; fixture compatibility                                                                                                                |
| 2     | **Implemented:** music analysis job, cache, REST routes `/api/audio/:id/analysis`, beat ticks on music lanes, **Snap to beats** ([#256](https://github.com/Plonk42/PasCap/issues/256)); `music_analysis` came with the registry; there is no `music_analyze` or `beats_to_bookmarks` operation | Risky (format)                                                    | Unit: synthetic beat/tempo/section gates, worker bounds, cancellation; browser: ticks and beat snapping; `test:media` for the PCM reader                                                                |
| 3     | **Implemented:** Session operations (lease, checkpoint, brief, 423/409 paths, selects and bin membership enforcement in `edit`), editor **Hand off**/follow mode/**Take over**/**Restore checkpoint**                                                                                          | Risky (routes)                                                    | Unit: lease, atomic batch, enforcement; browser: hand-off dialog, follow mode, take-over, restore                                                                                                       |
| 4     | **Implemented:** `still`, `timeline_sheet`, `recording_sheet`, `compare_recordings`, `describe_recording`, `estimate` (Auto adjust/AWB/detail), `check_alignment`, `snap_cuts_to_beats`                                                                                                        | Risky (native)                                                    | Unit: still equals the layered-export frame for the same project (same compositor), sheet legend, estimator tolerance against the browser path, snap-cuts arithmetic                                    |
| 5     | **Implemented:** MCP endpoint: SDK dependency and license inventory, registry-to-tools loop, resources and guide, `/mcp` transport and token, docs (USER_GUIDE, DEVELOPMENT, DEPLOYMENT, this guide becomes the contract)                                                                      | Risky (deps)                                                      | Unit: in-memory MCP client runs a scripted session end to end against a memory service through the registry; the contract test covers every assistant operation over both surfaces; no real model in CI |
| 6     | **Two runs done; feedback tracked in milestone v1.2:** Owner evaluation on real flights (consent): playbook and heuristic tuning, image budgets, timings; decide progress notifications and Phase 2 of Auto adjust                                                                             | —                                                                 | Evidence in the issue, not CI                                                                                                                                                                           |

Phase 0 is a refactor that pays for itself in the editor (typed operations, bulk actions)
and removes the MCP's maintenance cost before it exists. Phases 2 and 4 are useful without
the MCP; Phase 1 unblocks the "never add back" rule. Phase 5 cannot start before 3 and 4,
and is small once the registry exists.

Docs to update when each phase lands: [TIMELINE_EDITING](../TIMELINE_EDITING.md)
(selects, beats as bookmarks), [SPEED_AND_AUDIO](../SPEED_AND_AUDIO.md) (music analysis
and cache), [WORKSPACE_AND_RECOVERY](../WORKSPACE_AND_RECOVERY.md) (hand-off, follow
mode, checkpoints), [DEVELOPMENT](../DEVELOPMENT.md) (operations, `/mcp`, resource
bounds), [USER_GUIDE](../USER_GUIDE.md), [DEPLOYMENT](../DEPLOYMENT.md) (the `/mcp`
endpoint, token and loopback), [EDITOR_CONTROLS](EDITOR_CONTROLS.md) (new controls) and the
[README index](../README.md).

## Open questions for the owner

1. Same project with a lease and checkpoint (proposed) or always a copy? **Answered: same
   project with a lease and checkpoints, which the user can use on large projects too.**
2. Should the assistant be allowed to create tracks, use Transform overlays and speed
   changes by default, or only when the brief allows (proposed: brief flags, all off
   except several tracks)? **Answered: no permissions; it may use every operation.**
3. Which LLM client first (VS Code, Claude Code, Codex, Claude Desktop through
   `mcp-remote`)? The dialog's configuration snippet targets the first one.
   **Answered: VS Code.**
4. Do the user's first-pass ranges also need **exclusions** (ranges to avoid inside a
   kept range), or are several kept ranges enough (proposed)?
5. Should beat ticks and beat snapping ship before anything assistant-related
   (proposed: yes, Phase 1 is user-facing on its own)? **Answered: yes; shipped.**
6. Image budget: default 640 × 360 and 12-cell sheets, or smaller to save tokens?
   **Answered: service configuration, conservative defaults.**
7. Should the editor's existing REST routes migrate to operations when touched (proposed),
   or stay as they are indefinitely? **Answered: when touched, or on demand.**

## Risks and limits

- Beat tracking is weakest on ambient or rubato music; low confidence is reported and the
  playbook falls back to sections and loudness. Downbeats and sections are heuristics.
- The LLM's cost is dominated by images; the text summaries, sheets and the alignment
  helper exist to keep iterations cheap. Long sessions should checkpoint.
- Server-side Auto adjust agrees with the editor's within a tolerance, not exactly, because
  the browser and FFmpeg scale differently.
- Stills are proxy-resolution compositions; fine detail at 4K is judged at export, as in
  the preview today.
- The MCP SDK is a production dependency of the service, mounted on Fastify through a raw
  request hijack; upgrading it follows the risky route. A `tsx watch` restart during
  development drops in-flight tool calls, as it ends an export.
- Automatic exposure is not automatic guidance: a new command appears in `edit` by itself,
  but the playbook may need a sentence, and `.refine()` rules are invisible in JSON Schema
  until the model reads the error message.
- The registry covers new work; the editor's existing routes migrate only when touched,
  so two route styles coexist for a while.
- Follow mode polls; a long assistant session keeps the tab's preview decoding on each
  revision. The interval and the "jump to last edit" behavior need live checks.
- Nothing here changes rendering, export routing, resource budgets or the proxy/PCM
  formats; the schema bump adds one field with an empty migration default.
