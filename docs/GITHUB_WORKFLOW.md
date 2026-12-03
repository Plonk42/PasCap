# GitHub workflow

PasCap is a solo, pre-release project. The workflow favors fast iteration: small
commits straight to `main`, CI as an asynchronous backstop, pull requests only for
risky changes and GitHub issues only for work worth tracking. Saved projects must
keep working across changes ([data compatibility](#data-compatibility)).

## Delivering changes

| Change                                                                                                                                                             | Route                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| **Routine:** UI/editor behavior, docs, tests, small fixes, refactors                                                                                               | Fast local gate, commit, push to `main`          |
| **Risky:** playback/A-V clock, decoder/compositor, native export/FFmpeg, project schema or persisted formats, source-media safety, CI/scripts, dependency upgrades | Short-lived branch and PR with squash auto-merge |

When unsure, treat the change as risky.

For either route, check SonarQube for IDE diagnostics on affected code files and
fix relevant new findings without suppressing them
([details](DEVELOPMENT.md#validation)).

### Routine changes

1. `git pull --ff-only` on `main`. Leave unrelated uncommitted edits untouched and
   unstaged.
2. Edit, running the affected unit tests and the dev server while working. UI
   changes also need [live visual inspection](DEVELOPMENT.md#live-ui-inspection).
3. Run the fast gate: `npm run format`, then `npm run check` plus the affected
   Playwright specs for UI changes ([commands](DEVELOPMENT.md#fast-local-validation)),
   found by search rather than memory. Docs-only changes need only `npm run format`.
4. Commit each coherent step with its tests and doc updates, then
   `git push origin main`. GitHub reports the push as bypassing the PR rule; that
   is expected for routine changes.
5. CI runs on `main`. If it fails, fixing it is the next task: fix forward rather
   than revert unless the breakage blocks other work.

### Risky changes

1. Branch from current `main`, commit coherent steps, push and open a PR using the
   [template](../.github/pull_request_template.md).
2. Enable squash auto-merge with `gh pr merge --auto --squash`. GitHub merges when
   the **Delivery gate** passes; don't wait for CI in the session.
3. If CI fails, the PR stays open: fix it on the same branch. If `main` moved and
   the PR conflicts, merge `main` into the branch. Rebase and force-push with
   `--force-with-lease` only when explicitly asked, or to drop an already
   squash-merged base from your own unmerged branch.
4. Don't stack dependent PRs that change persisted formats or shared playback/
   compositor code: land each one before branching the next from `main`. One CI
   problem in a stack blocks every PR above it.

### Long-lived development branches

When the owner asks for a dev branch that collects several issues and merges as a
whole after evaluation (no auto-merge):

- Split each issue into steps that keep the tests passing: add the new behavior
  beside the old, then remove the old in its own step.
- Delete specs of removed behavior rather than porting them; add focused specs for
  the new behavior.
- Per step, run `npm run check` plus the specs you edited. At the end of each issue,
  run the full suites on CI with `gh workflow run ci.yml --ref <branch>` instead of
  locally: CI shards the Chrome suite across four runners.
- Do the [live UI inspection](DEVELOPMENT.md#live-ui-inspection) once per issue, on
  its final UI.
- Stop and report at each step boundary and before any bulk test migration, so the
  owner can redirect the work; never one multi-hour turn.

### CI failures

A failure only on hosted runners is a real-condition signal, not flakiness. Group
recent failures with `npm run ci:failures`, reproduce with the CI-like browser run
and fix the cause ([steps](DEVELOPMENT.md#ci-only-failures-and-time-limits)). The
same failing signature twice warrants a bug issue and takes priority over new
feature work. Time limits may be raised for legitimately heavy work; runner speed
is never a correctness or performance gate.

### Commits, closing issues and approvals

- Use an imperative summary such as `Improve timeline scrolling (#18)`. Reference
  related issues with `(#N)`; put `Closes #N` in the commit message (direct push)
  or PR description when the work completes the issue. GitHub then closes it and
  the Project moves it to Done.
- Never force-push `main`, weaken or skip tests to get green, or commit private
  paths, media, credentials, caches or generated reports.
- Releases, milestone closure, real-media jobs and cleanup of legacy tracking
  ([#15](https://github.com/Plonk42/PasCap/issues/15) and the `iteration` labels)
  need explicit owner approval.

## CI and branch protection

The [CI workflow](../.github/workflows/ci.yml) runs on pull requests, pushes to
`main` and manual dispatch, with read-only permissions. A newer push to the same
branch cancels the older run.

| Job                                      | Runs                                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Checks / Node 22 (and Node 24 on `main`) | `npm run check` as separate format, unit test and build steps; `npm audit` on `main`                       |
| Native media / FFmpeg 9.0.2              | Synthetic native suite (`npm run test:media`)                                                              |
| Chrome browser 1/4 to 4/4                | Full Chrome suite sharded by spec file, fresh fixtures per shard                                           |
| Firefox music and playback               | Scoped Firefox regressions ([details](DEVELOPMENT.md#firefox-music-regression-and-optional-investigation)) |
| Delivery gate                            | Succeeds only if every job above succeeded                                                                 |

The separate [real-time stress workflow](../.github/workflows/realtime-stress.yml)
repeats the Chrome music/playback regressions nightly and on manual dispatch. It
is disabled on GitHub since the 1.0 release (`gh workflow enable realtime-stress.yml`).
It is not a required check. Job summaries list tests near their time limits and
real-time headroom readings.

`main` protection: pull requests for non-admin pushes, **Delivery gate** as the
only required check (branches need not be up to date), linear history, resolved
conversations, no force push or deletion. Administrator enforcement is off so the
owner can push routine changes directly. Squash merging, auto-merge and automatic
head-branch deletion are enabled.

## Issues and planning

- Open an issue for bugs, features, investigations and multi-step work worth
  tracking; search first. Routine changes need no issue. Logging an issue does
  not approve implementation.
- Triage with one category, one priority, relevant areas and an outcome
  [milestone](https://github.com/Plonk42/PasCap/milestones). Record real
  prerequisites as native blocked-by links.
- `status:*` labels and Project Status are optional planning aids. Don't update
  them for every commit, and don't clean them up after closure.
- Comment only when it adds information worth keeping: a reproduction, a decision
  or a failing CI run. No per-step checkpoints.
- [ROADMAP.md](ROADMAP.md) indexes outcomes; issues hold mutable progress. Guides
  describe current behavior; history belongs in Git and issues.

| Category      | Meaning                                                |
| ------------- | ------------------------------------------------------ |
| `bug`         | Reproducible incorrect behavior                        |
| `enhancement` | Product feature or improvement                         |
| `task`        | Engineering, verification, documentation or operations |

| Priority      | Meaning                                                |
| ------------- | ------------------------------------------------------ |
| `priority:p0` | Data loss, security incident or unusable core workflow |
| `priority:p1` | Correctness, source safety or a milestone gate         |
| `priority:p2` | Normal planned work (default)                          |
| `priority:p3` | Optional improvement                                   |

Areas: `area:editor`, `area:media`, `area:export`, `area:preview`, `area:audio`,
`area:ci`, `area:licensing` and `area:workflow`.
`documentation` and `accessibility` are modifiers.

The private [planning Project](https://github.com/users/Plonk42/projects/1) shows
the same issues on a Status board (sign-in required). Its **Item closed** workflow
sets closed issues to Done; a board move never closes an issue. There are no sprint
issues or agreed iteration cadence.

Use `/github-issue <short request>` in Copilot Chat to log and triage an issue
through the [issue skill](../.github/skills/github-issue/SKILL.md), or the
[bug](../.github/ISSUE_TEMPLATE/bug_report.yml),
[feature](../.github/ISSUE_TEMPLATE/feature_request.yml) and
[task](../.github/ISSUE_TEMPLATE/work_item.yml) forms.

Use `/work-on-issue <X>` to pick the X most relevant open issues and deliver them
one by one with the routing above, through the
[work prompt](../.github/prompts/work-on-issue.prompt.md). Invoking it approves
implementing the selected issues, not owner decisions they leave open.

## Data compatibility

Since 2026-10-18 the owner edits real projects with PasCap, so saved data must keep
working after every change unless the owner explicitly waives compatibility for that
change. Earlier schemas, from before real editing began, stay unsupported.

- **Projects**, including the project snapshots in export receipts: projects saved
  with any schema from `OLDEST_PROJECT_SCHEMA_VERSION` onwards must open with the
  same meaning. Prefer additive changes that need no version bump. An incompatible
  change bumps `PROJECT_SCHEMA_VERSION` and, in the same PR:
  - adds the upgrade step from the previous version in
    [project migrations](../src/shared/project-migrations.ts): a pure function on
    the saved JSON that never drops or reinterprets a value;
  - adds `tests/fixtures/projects/schema-N.json` for the new version, generated from
    the current model with representative settings. Never edit an existing fixture:
    the compatibility tests open every one and fail when a step is missing.

  Upgrades run in memory on load. The first save rewrites the file in the current
  schema and keeps its original bytes beside it (`<id>.json.schema-N.bak`).

- **Video/music registries and export receipts** have their own format versions.
  Bump one only with an upgrade from the previous version and a test that reads
  the old format.
- **Regenerable caches** (proxies, PCM, thumbnails, motion analysis) may change
  format; old ones must then be ignored or reported, with an explicit way to prepare
  them again, never silently deleted.
- Data a build cannot open (too old, newer or invalid) is rejected with a clear
  reason and left unchanged; never silently rewrite or delete it.
- Mention any compatibility impact in the PR's **Data impact** line. Persisted-format
  changes always take the risky route.
