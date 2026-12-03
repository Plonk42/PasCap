# Roadmap

## 1.0

PasCap 1.0 is the first release: a local, single-user editor for drone flights on Linux. It
covers no-copy import and verified proxies, kept ranges and steady-range suggestions, up to
eight video tracks with Ripple, transitions and fades, clip speed curves and Reverse, clip
grades and adjustments with keyframes, HSL and curves, Auto adjust, Auto white balance and
Match, track Transform and Opacity, clip Detail, HDR and Local contrast, up to eight analyzed
music tracks with snapping to beats, Auto edit, the MCP assistant and verified 720p/4K native
export. The [README](../README.md) lists the features and requirements; the
[user guide](USER_GUIDE.md) and the [documentation index](README.md) hold the contracts.
Projects keep opening across versions through upgrade steps
([data compatibility](GITHUB_WORKFLOW.md#data-compatibility)).

## Known limitations

- **Real workloads.** CI runs synthetic media on software rendering. The owner's GPU preview and
  a complete flight edit with 720p and 4K exports were checked
  ([#6](https://github.com/Plonk42/PasCap/issues/6), [#7](https://github.com/Plonk42/PasCap/issues/7));
  long-run A/V drift and resource use were not measured
  ([#8](https://github.com/Plonk42/PasCap/issues/8)), so there is no performance claim.
- **Strict footage.** Constant 23.976–60 fps, landscape, 8-bit `yuv420p` SDR with explicit BT.709
  tags; anything else is rejected rather than converted
  ([#209](https://github.com/Plonk42/PasCap/issues/209)). No source-video audio.
- **Export** is H.264 SDR at 720p or 4K, encoded on the CPU; originals are decoded on the CPU
  during export ([#283](https://github.com/Plonk42/PasCap/issues/283),
  [#214](https://github.com/Plonk42/PasCap/issues/214)).
- **Automatic Color tools.** Auto adjust can darken or over-process footage the camera already
  finished, such as snowy high-key scenes ([#313](https://github.com/Plonk42/PasCap/issues/313)).
  The editor and the assistant analyze with different decoders, so their results differ slightly
  ([#328](https://github.com/Plonk42/PasCap/issues/328)). Match references are JPEG only
  ([#335](https://github.com/Plonk42/PasCap/issues/335)).
- **Assistant** (MCP) is experimental and never imports, prepares, exports or deletes.
- **Browsers.** Automated tests use Google Chrome; Firefox is covered for music and playback only.
- **Old projects.** Projects saved before clip grades and adjustments replaced track Color are
  rejected and left unchanged.

## After 1.0

The open [issues](https://github.com/Plonk42/PasCap/issues) and
[milestones](https://github.com/Plonk42/PasCap/milestones) are the backlog for resuming work;
[the GitHub workflow](GITHUB_WORKFLOW.md) still applies. The nightly real-time stress workflow is
disabled on GitHub until then.

## Deployment

PasCap runs natively ([local deployment](DEPLOYMENT.md)). The v0.3 Docker/Podman
milestone was dropped on 2026-10-28 and #9–#11 closed as not planned: without a
published image each user would build it, and footage access and GPU export/decoding
are simpler natively. [#290](https://github.com/Plonk42/PasCap/issues/290) checks
the native FFmpeg toolchain at startup and scripts its local install.

## Scope boundaries

- Original recordings are never uploaded, copied or automatically deleted.
- Strict local data remains explicit; projects saved before the current schema, with track
  Color or British spelling, are rejected and left unchanged, without fallback fields.
- The application is local/single-user, not GitHub Pages, LAN hosting or remote SaaS.
- No new rendering effect is scheduled from an inspection checklist alone.
- [The implementation plan](history/EDITOR_IMPLEMENTATION_PLAN.md) is retained as design
  history, not an approved implementation backlog.
- Titles, general-purpose masks, optical flow, HDR output or HDR footage (the
  HDR look is an SDR effect), cloud/mobile/collaboration and native
  GPU encoding remain outside the current delivery milestones.

Proposals should explain a user problem, scope, observable acceptance and
dependencies. Do not attach private source files, licenses, credentials, complete
project snapshots or filesystem paths to public reports.
