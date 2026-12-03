import { expect, test, type Page } from '@playwright/test';
import type { AudioAsset } from '../../src/shared/audio.js';
import { applyCommand } from '../../src/shared/commands.js';
import { estimateExportSpace } from '../../src/shared/export-space.js';
import type { ExportProfile } from '../../src/shared/export.js';
import type { MediaAsset } from '../../src/shared/media.js';
import {
  createClip,
  createLayer,
  createProject,
  PROJECT_SCHEMA_VERSION,
  projectSchema,
  type ProjectDocument,
} from '../../src/shared/model.js';
import { calculateLayout, sampleTimeline } from '../../src/shared/timeline.js';
import {
  closeOptions,
  collapsePanel,
  expandedInspectorPreferences,
  expandPanel,
  inspectorTab,
  isRead,
  openOptions,
  operationPath,
  serviceOperation,
  transformPoint,
} from './editor-helpers.js';
import { memoryProjects, type MemoryProjects } from './memory-projects.js';
import { LANE_HEIGHT, TIMELINE_PINNED_HEIGHT } from '../../src/web/timeline-rows.js';
import { singleClipLane } from '../music-lanes.js';

const PROJECT_ID = 'track-parity-memory';
let assets: MediaAsset[];
let music: AudioAsset;
let memory: MemoryProjects;
let unexpected: string[];

test.beforeEach(async ({ page, request }) => {
  unexpected = [];
  const library = await serviceOperation(request, 'list_recordings', {});
  assets = ['pattern-a.mp4', 'pattern-b.mp4'].map((name) => {
    const asset = library.assets.find(
      (item) => item.name === name && item.status === 'ready' && item.prepared !== null,
    );
    if (!asset || !asset.sourcePath.endsWith(`/synthetic-sources/${name}`))
      throw new Error('Track parity requires existing prepared synthetic fixtures; no preparation is attempted.');
    expect(asset.metadata.frameCount).toBe(120);
    return asset;
  });
  const audio = await serviceOperation(request, 'list_music', {});
  const track = audio.assets.find((item) => item.name === 'test-music.wav' && item.status === 'ready');
  if (!track || !track.sourcePath.endsWith('/synthetic-sources/test-music.wav'))
    throw new Error('Track parity uses only the existing synthetic music fixture.');
  music = track;

  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const reads: Record<string, unknown> = {
      '/api/health': {
        name: 'PasCap',
        milestone: 'editing-and-export',
        frameRate: '30000/1001',
        workerConcurrency: 1,
        toolchain: null,
      },
      [operationPath('list_recordings')]: { assets, missing: [] },
      [operationPath('list_music')]: { assets: [music], missing: [] },
      [operationPath('list_jobs')]: { jobs: [] },
    };
    if (isRead(route.request()) && reads[pathname] !== undefined) {
      await route.fulfill({ json: reads[pathname] });
      return;
    }
    if (pathname === operationPath('export_preflight')) {
      const body = route.request().postDataJSON() as { document: unknown; profile: ExportProfile };
      await route.fulfill({
        json: {
          space: {
            directory: '/disposable/track-parity/renders',
            availableBytes: 64 * 1024 ** 3,
            estimate: estimateExportSpace(projectSchema.parse(body.document), body.profile),
            status: 'available',
            checkedAt: '2026-10-05T10:00:00Z',
          },
        },
      });
      return;
    }
    const video = /^\/api\/media\/([^/]+)\/(?:proxy|thumbnail\/\d+)$/.exec(pathname);
    const audioPlayback = /^\/api\/audio\/([^/]+)\/playback$/.exec(pathname);
    if (
      method === 'GET' &&
      ((video && assets.some((asset) => asset.id === video[1])) || (audioPlayback && audioPlayback[1] === music.id))
    ) {
      await route.continue();
      return;
    }
    if (method === 'HEAD' && audioPlayback && audioPlayback[1] === music.id) {
      await route.continue();
      return;
    }
    if (
      pathname === operationPath('music_analysis_status') &&
      (route.request().postDataJSON() as { mediaId: string }).mediaId === music.id
    ) {
      await route.continue();
      return;
    }
    if (pathname === operationPath('music_waveform')) {
      await route.continue();
      return;
    }
    unexpected.push(`${method} ${pathname}`);
    await route.abort('blockedbyclient');
  });
  const document = twoTracks();
  memory = await memoryProjects(page, document);
  await expandedInspectorPreferences(page);
  await page.addInitScript('globalThis.__name = (fn) => fn;');
  await page.goto(`/?project=${PROJECT_ID}`);
  await ready(page, document);
});

test.afterEach(() =>
  expect(
    unexpected,
    'Only synthetic proxy reads, memory project CRUD and mocked storage preflight are allowed; never import, prepare or render',
  ).toEqual([]),
);

function twoTracks(): ProjectDocument {
  const document = createProject(PROJECT_ID, 'Uniform video tracks · memory-only');
  document.media.videoIds = assets.map((asset) => asset.id);
  document.layers.push(createLayer('upper', 'Track 2'));
  document.clips = [
    createClip('bottom', assets[0]!.id, 0, 120),
    createClip('upper-clip', assets[1]!.id, 0, 120, 'upper'),
  ];
  return projectSchema.parse(document);
}

async function current(page: Page): Promise<ProjectDocument> {
  return projectSchema.parse(await page.evaluate(() => window.pascapLab!.project()));
}
async function ready(page: Page, document: ProjectDocument): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.pascapLab?.engine.diagnostics();
        return { status: state?.status, duration: state?.duration, playing: state?.playing };
      }),
    )
    .toEqual({
      status: document.clips.length ? 'paused' : 'empty',
      duration: calculateLayout(document).duration,
      playing: false,
    });
}
async function fixture(page: Page, document: ProjectDocument): Promise<void> {
  await page.evaluate(() => window.pascapLab!.flush());
  memory.seed(document);
  await page.reload();
  await ready(page, document);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
}
async function undoOnce(page: Page, before: ProjectDocument): Promise<void> {
  await closeOptions(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await current(page)).toEqual(before);
  await ready(page, before);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
}
function trackGeometry(document: ProjectDocument, layerId: string) {
  return calculateLayout(document)
    .clips.filter((placed) => placed.clip.layerId === layerId)
    .map((placed) => [placed.clip.id, placed.start, placed.end]);
}
async function selectClip(page: Page, id: string): Promise<void> {
  const button = page.locator(`[data-clip-id="${id}"] .timeline-clip-body`);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await ready(page, await current(page));
}
async function commitNumber(page: Page, name: string, value: number): Promise<void> {
  const field = page.getByRole('spinbutton', { name, exact: true });
  await field.fill(String(value));
  await field.press('Enter');
  await field.press('Tab');
}
async function captureAt(page: Page, frame: number) {
  const captured = await page.evaluate(async (position) => {
    const engine = window.pascapLab!.engine;
    await engine.seek(position);
    const pixels = engine.capturePixels();
    let sum = 0;
    for (let index = 0; index < pixels.length; index += 4)
      sum += pixels[index]! + pixels[index + 1]! + pixels[index + 2]!;
    return { state: engine.diagnostics(), sum, sample: Array.from(pixels.slice(100_000, 100_512)) };
  }, frame);
  expect(captured.state.status, captured.state.message).toBe('paused');
  expect(captured.state.frame).toBe(frame);
  expect(captured.state.playing).toBe(false);
  return captured;
}

test('the initial track and every newly added track default to Ripple on with independent strict current-schema fields', async ({
  page,
}) => {
  const before = await current(page);
  for (const layer of before.layers) {
    expect(layer).toMatchObject({ ripple: true, transitions: [], openingFade: 0, closingFade: 0 });
    expect(layer.transform.base.opacity).toBe(1);
    await openOptions(page, `Track options ${layer.name}`);
    await expect(page.getByRole('checkbox', { name: `Ripple on track ${layer.name}`, exact: true })).toBeChecked();
    await expect(page.getByRole('textbox', { name: `Rename track ${layer.name}`, exact: true })).toBeEnabled();
    await expect(page.getByRole('slider', { name: `Opacity of track ${layer.name}`, exact: true })).toHaveCount(0);
    expect(before.clips.filter((clip) => clip.layerId === layer.id).every((clip) => !('opacity' in clip))).toBe(true);
    await closeOptions(page);
  }
  await page.getByRole('button', { name: 'Add video track', exact: true }).click();
  const added = await current(page);
  await ready(page, added);
  expect(added.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
  for (const field of ['transitions', 'openingFade', 'closingFade']) expect(added).not.toHaveProperty(field);
  expect(added.layers.slice(0, 2)).toEqual(before.layers);
  expect(added.clips).toEqual(before.clips);
  expect(added.layers[2]).toEqual(createLayer(added.layers[2]!.id, 'Track 3'));
  await openOptions(page, 'Track options Track 3');
  await expect(page.getByRole('checkbox', { name: 'Ripple on track Track 3', exact: true })).toBeChecked();
  await expect(page.locator('.layer-control.selected')).toHaveAttribute('data-layer-id', added.layers[2]!.id);
  await undoOnce(page, before);
});

for (const row of [0, 1]) {
  test(`enabling Ripple on row ${row + 1} packs only that track from its nonzero anchor and preserves its dissolve in one Undo`, async ({
    page,
  }) => {
    const document = twoTracks();
    document.clips = [];
    for (const [index, layer] of document.layers.entries()) {
      layer.ripple = false;
      layer.openingFade = 2;
      layer.closingFade = 3;
      layer.transform.keyframes = [transformPoint(15, { opacity: 0.9 }), transformPoint(500, { opacity: 0.8 }, 'hold')];
      const anchor = index === 0 ? 40 : 200;
      document.clips.push(
        { ...createClip(`a-${index}`, assets[0]!.id, 0, 30, layer.id), start: anchor },
        { ...createClip(`b-${index}`, assets[1]!.id, 30, 60, layer.id), start: anchor + 60 },
        { ...createClip(`c-${index}`, assets[0]!.id, 60, 90, layer.id), start: anchor + 80 },
      );
      layer.transitions = [
        { leftId: `a-${index}`, rightId: `b-${index}`, type: 'cut', duration: 0 },
        { leftId: `b-${index}`, rightId: `c-${index}`, type: 'cross-dissolve', duration: 10 },
      ];
    }
    document.media.audioIds = [music.id];
    document.music = [
      singleClipLane({
        id: 'parity-music',
        mediaId: music.id,
        sourceIn: 0,
        sourceOut: 60,
        start: 17,
        duration: 90,
        gainDb: -9,
        fadeIn: 4,
        fadeOut: 5,
        loop: true,
      }),
    ];
    await fixture(page, document);
    const before = await current(page);
    const saves = memory.saves;
    const layer = before.layers[row]!;
    const anchor = row === 0 ? 40 : 200;
    await openOptions(page, `Track options ${layer.name}`);
    await page.getByRole('checkbox', { name: `Ripple on track ${layer.name}`, exact: true }).check();
    const packed = await current(page);
    await ready(page, packed);
    expect(trackGeometry(packed, layer.id)).toEqual([
      [`a-${row}`, anchor, anchor + 30],
      [`b-${row}`, anchor + 30, anchor + 60],
      [`c-${row}`, anchor + 50, anchor + 80],
    ]);
    expect(packed.layers).toEqual(
      before.layers.map((item) => (item.id === layer.id ? { ...item, ripple: true } : item)),
    );
    expect(packed.clips).toEqual(
      before.clips.map((clip) =>
        clip.layerId === layer.id
          ? { ...clip, start: { [`a-${row}`]: anchor, [`b-${row}`]: anchor + 30, [`c-${row}`]: anchor + 50 }[clip.id]! }
          : clip,
      ),
    );
    expect(trackGeometry(packed, before.layers[1 - row]!.id)).toEqual(
      trackGeometry(before, before.layers[1 - row]!.id),
    );
    expect(packed.music).toEqual(before.music);
    expect(packed.media).toEqual(before.media);
    await page.evaluate(() => window.pascapLab!.flush());
    expect(memory.saves).toBe(saves + 1);
    expect(memory.snapshot().layers).toEqual(packed.layers);
    expect(memory.snapshot().clips).toEqual(packed.clips);
    await undoOnce(page, before);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    expect(await current(page)).toEqual(packed);
    await page.evaluate(() => window.pascapLab!.flush());
    await page.reload();
    await ready(page, packed);
    const reopened = await current(page);
    expect(reopened.layers).toEqual(packed.layers);
    expect(reopened.clips).toEqual(packed.clips);
    expect(reopened.music).toEqual(before.music);
  });

  test(`row ${row + 1} allows the first Ripple anchor but disables later starts/nudges only until Ripple is turned off`, async ({
    page,
  }) => {
    const document = twoTracks();
    document.clips = [];
    for (const [index, layer] of document.layers.entries()) {
      document.clips.push(
        { ...createClip(`first-${index}`, assets[0]!.id, 0, 40, layer.id), start: 7 },
        { ...createClip(`later-${index}`, assets[1]!.id, 40, 80, layer.id), start: 47 },
      );
      layer.transitions = [{ leftId: `first-${index}`, rightId: `later-${index}`, type: 'cut', duration: 0 }];
    }
    await fixture(page, document);
    const before = await current(page);
    const layer = before.layers[row]!;
    await selectClip(page, `first-${row}`);
    const start = page.getByRole('spinbutton', { name: 'Clip timeline start', exact: true });
    await expect(start).toBeEnabled();
    await expect(start).toHaveValue('7');
    await commitNumber(page, 'Clip timeline start', 13);
    const anchored = await current(page);
    expect(trackGeometry(anchored, layer.id)).toEqual([
      [`first-${row}`, 13, 53],
      [`later-${row}`, 53, 93],
    ]);
    expect(anchored.clips).toEqual(
      before.clips.map((clip) =>
        clip.layerId === layer.id ? { ...clip, start: clip.id === `first-${row}` ? 13 : 53 } : clip,
      ),
    );
    expect(anchored.layers).toEqual(before.layers);
    await undoOnce(page, before);
    await selectClip(page, `later-${row}`);
    await expect(start).toBeDisabled();
    await expect(page.getByTitle(/Later clips follow the first one while Ripple is on/)).toBeVisible();
    await openOptions(page, `Track options ${layer.name}`);
    await page.getByRole('checkbox', { name: `Ripple on track ${layer.name}`, exact: true }).uncheck();
    const positioned = await current(page);
    expect(positioned.clips).toEqual(before.clips);
    expect(positioned.layers).toEqual(
      before.layers.map((item) => (item.id === layer.id ? { ...item, ripple: false } : item)),
    );
    await closeOptions(page);
    await ready(page, positioned);
    await expect(start).toBeEnabled();
    await commitNumber(page, 'Clip timeline start', 72);
    const moved = await current(page);
    expect(moved.clips).toEqual(
      positioned.clips.map((clip) => (clip.id === `later-${row}` ? { ...clip, start: 72 } : clip)),
    );
    expect(moved.layers).toEqual(positioned.layers);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await current(page)).toEqual(positioned);
    await undoOnce(page, before);
  });
}

function boundaries(): ProjectDocument {
  const document = twoTracks();
  document.clips = [];
  for (const [index, layer] of document.layers.entries()) {
    layer.ripple = false;
    layer.openingFade = 2 + index * 4;
    layer.closingFade = 4 + index * 4;
    document.clips.push(
      { ...createClip(`left-${index}`, assets[0]!.id, 0, 60, layer.id), start: index * 20 },
      { ...createClip(`right-${index}`, assets[1]!.id, 0, 60, layer.id), start: index * 20 + 60 },
    );
    layer.transitions = [{ leftId: `left-${index}`, rightId: `right-${index}`, type: 'cut', duration: 0 }];
  }
  return projectSchema.parse(document);
}

test('each row has its own boundary button and Sequence edits target only the selected track fades and transition', async ({
  page,
}) => {
  await fixture(page, boundaries());
  const before = await current(page);
  const buttons = page.locator('.boundary-button');
  await expect(buttons).toHaveCount(2);
  for (const [index, layer] of before.layers.entries()) {
    const boundary = page.locator(`.boundary-button[data-transition-layer="${layer.id}"]`);
    await expect(boundary).toHaveCount(1);
    await expect(boundary).toHaveText('Cut');
    const buttonTop = await boundary.evaluate((element) => Number.parseFloat((element as HTMLElement).style.top));
    const laneTop = await page
      .locator(`[data-layer-lane="${layer.id}"]`)
      .evaluate((element) => Number.parseFloat((element as HTMLElement).style.top));
    expect(buttonTop - laneTop).toBe(9);
    await boundary.click();
    // Boundary controls sit above the seam, but the trim handle's center
    // must still be a real pointer target rather than covered by the button.
    for (const [clipId, edge] of [
      [`left-${index}`, 'out'],
      [`right-${index}`, 'in'],
    ] as const) {
      const handle = page.locator(`[data-clip-id="${clipId}"] [data-trim-handle="${edge}"]`);
      await handle.scrollIntoViewIfNeeded();
      expect(
        await handle.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return (
            globalThis.document
              .elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
              ?.closest('[data-trim-handle]') === element
          );
        }),
      ).toBe(true);
    }
    await expect(page.getByRole('tab', { name: 'Track', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.layer-control.selected')).toHaveAttribute('data-layer-id', layer.id);
    await expect(page.getByRole('spinbutton', { name: 'Opening fade', exact: true })).toHaveValue(
      String(layer.openingFade),
    );
    await expect(page.getByRole('spinbutton', { name: 'Closing fade', exact: true })).toHaveValue(
      String(layer.closingFade),
    );
    await commitNumber(page, 'Opening fade', 12);
    const faded = await current(page);
    expect(faded.layers).toEqual(
      before.layers.map((item) => (item.id === layer.id ? { ...item, openingFade: 12 } : item)),
    );
    expect(faded.clips).toEqual(before.clips);
    await undoOnce(page, before);
    await boundary.click();
    await commitNumber(page, 'Closing fade', 14);
    const closed = await current(page);
    expect(closed.layers).toEqual(
      before.layers.map((item) => (item.id === layer.id ? { ...item, closingFade: 14 } : item)),
    );
    expect(closed.clips).toEqual(before.clips);
    await undoOnce(page, before);
    await boundary.click();
    await page.getByRole('combobox', { name: 'Transition type', exact: true }).selectOption('cross-dissolve');
    const dissolved = await current(page);
    expect(dissolved.layers).toEqual(
      before.layers.map((item) =>
        item.id === layer.id
          ? {
              ...item,
              transitions: [
                { leftId: `left-${index}`, rightId: `right-${index}`, type: 'cross-dissolve', duration: 30 },
              ],
            }
          : item,
      ),
    );
    expect(dissolved.clips).toEqual(
      before.clips.map((clip) => (clip.id === `right-${index}` ? { ...clip, start: index * 20 + 30 } : clip)),
    );
    expect(trackGeometry(dissolved, before.layers[1 - index]!.id)).toEqual(
      trackGeometry(before, before.layers[1 - index]!.id),
    );
    await expect(boundary).toHaveText('Dissolve');
    await undoOnce(page, before);
    await boundary.click();
    await page.getByRole('combobox', { name: 'Transition type', exact: true }).selectOption('fade-through-black');
    const blackFade = await current(page);
    expect(blackFade.layers).toEqual(
      before.layers.map((item) =>
        item.id === layer.id
          ? {
              ...item,
              transitions: [
                { leftId: `left-${index}`, rightId: `right-${index}`, type: 'fade-through-black', duration: 30 },
              ],
            }
          : item,
      ),
    );
    expect(blackFade.clips).toEqual(before.clips);
    await expect(boundary).toHaveText('Fade');
    await undoOnce(page, before);
    await boundary.click();
    await page.getByRole('combobox', { name: 'Transition type', exact: true }).selectOption('fade-black-pause');
    const paused = await current(page);
    const pause = { leftId: `left-${index}`, rightId: `right-${index}`, type: 'fade-black-pause', fade: 15, pause: 15 };
    expect(paused.layers).toEqual(
      before.layers.map((item) => (item.id === layer.id ? { ...item, transitions: [pause] } : item)),
    );
    expect(paused.clips).toEqual(
      before.clips.map((clip) => (clip.id === `right-${index}` ? { ...clip, start: index * 20 + 75 } : clip)),
    );
    await expect(boundary).toHaveText('Pause');
    await expect(page.locator('.timeline-transition-slot')).toHaveCount(1);
    await commitNumber(page, 'Transition pause duration', 20);
    const longer = await current(page);
    expect(longer.layers.find((item) => item.id === layer.id)!.transitions).toEqual([{ ...pause, pause: 20 }]);
    expect(trackGeometry(longer, layer.id)).toEqual([
      [`left-${index}`, index * 20, index * 20 + 60],
      [`right-${index}`, index * 20 + 80, index * 20 + 140],
    ]);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await current(page)).toEqual(paused);
    await undoOnce(page, before);
  }
});

test('each boundary button reveals its expanded transition in Track → Transitions from any Properties state, without editing', async ({
  page,
}) => {
  let document = boundaries();
  for (const [index, layer] of document.layers.entries()) {
    document.clips.push({ ...createClip(`third-${index}`, assets[0]!.id, 0, 60, layer.id), start: index * 20 + 120 });
    document.layers[index]!.transitions.push({
      leftId: `right-${index}`,
      rightId: `third-${index}`,
      type: 'cut',
      duration: 0,
    });
  }
  for (const transition of [
    { leftId: 'left-0', rightId: 'right-0', type: 'fade-through-black', duration: 30 },
    { leftId: 'right-0', rightId: 'third-0', type: 'fade-black-pause', fade: 10, pause: 10 },
    { leftId: 'left-1', rightId: 'right-1', type: 'cross-dissolve', duration: 30 },
  ] as const)
    document = applyCommand(document, { type: 'transition', transition });
  await fixture(page, projectSchema.parse(document));
  const before = await current(page);
  const saves = memory.saves;
  const section = page.getByRole('button', { name: 'Transitions section', exact: true });
  const panel = page.locator('.inspector-panel');
  const cases = [
    { layer: before.layers[0]!, nth: 0, label: 'Fade', type: 'fade-through-black' },
    { layer: before.layers[0]!, nth: 1, label: 'Pause', type: 'fade-black-pause' },
    { layer: before.layers[1]!, nth: 0, label: 'Dissolve', type: 'cross-dissolve' },
    { layer: before.layers[1]!, nth: 1, label: 'Cut', type: 'cut' },
  ];
  for (const [index, { layer, nth, label, type }] of cases.entries()) {
    await inspectorTab(page, 'Track');
    if (index % 2 === 0) {
      // Clip tab, collapsed section and collapsed Properties panel.
      if ((await section.getAttribute('aria-expanded')) === 'true') await section.click();
      await inspectorTab(page, 'Clip');
      await collapsePanel(page, 'Properties').click();
      await expect(expandPanel(page, 'Properties')).toBeVisible();
    } else {
      // Track tab scrolled to its top, far above Transitions.
      if ((await section.getAttribute('aria-expanded')) !== 'true') await section.click();
      await panel.evaluate((element) => element.scrollTo({ top: 0 }));
    }
    const button = page.locator(`.boundary-button[data-transition-layer="${layer.id}"]`).nth(nth);
    await expect(button).toHaveText(label);
    await button.click();
    await expect(page.getByRole('tab', { name: 'Track', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(section).toHaveAttribute('aria-expanded', 'true');
    const choices = page.getByRole('list', { name: `Transitions on ${layer.name}`, exact: true }).getByRole('button');
    await expect(choices.nth(nth)).toHaveAttribute('aria-pressed', 'true');
    const select = page.getByRole('combobox', { name: 'Transition type', exact: true });
    await expect(select).toHaveValue(type);
    await expect(select).toBeInViewport({ ratio: 1 });
    // Only the Properties panel scrolls; the workspace around it stays put.
    expect((await page.getByRole('banner').boundingBox())!.y).toBe(0);
    expect(await current(page)).toEqual(before);
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  }
  // Clicking the already selected boundary again reopens a section collapsed by hand.
  await section.click();
  await expect(section).toHaveAttribute('aria-expanded', 'false');
  await page.locator(`.boundary-button[data-transition-layer="${before.layers[1]!.id}"]`).nth(1).click();
  await expect(section).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('combobox', { name: 'Transition type', exact: true })).toBeInViewport({ ratio: 1 });
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(saves);
});

test('a black pause timeslot covers lower tracks in the preview where a plain gap reveals them', async ({ page }) => {
  const document = boundaries();
  document.clips.find((clip) => clip.id === 'right-1')!.start = 90;
  await fixture(page, document);
  expect((await captureAt(page, 85)).sum).toBeGreaterThan(0);
  document.layers[1]!.transitions = [
    { leftId: 'left-1', rightId: 'right-1', type: 'fade-black-pause', fade: 5, pause: 10 },
  ];
  await fixture(page, projectSchema.parse(document));
  expect(calculateLayout(document).transitions.find((item) => item.layerId === 'upper')!.slot).toEqual({
    start: 80,
    end: 90,
  });
  expect((await captureAt(page, 85)).sum).toBe(0);
});

test('Track transitions list every boundary and follow the selection instead of a sticky earlier boundary', async ({
  page,
}) => {
  const document = boundaries();
  const layer = document.layers[0]!;
  document.clips.push({ ...createClip('third-0', assets[0]!.id, 0, 60, layer.id), start: 120 });
  layer.transitions.push({ leftId: 'right-0', rightId: 'third-0', type: 'cut', duration: 0 });
  await fixture(page, projectSchema.parse(document));
  const before = await current(page);
  const list = page.getByRole('list', { name: `Transitions on ${layer.name}`, exact: true });
  const choices = list.getByRole('button');
  await page.locator(`.boundary-button[data-transition-layer="${layer.id}"]`).first().click();
  await expect(choices).toHaveCount(2);
  await expect(choices.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('combobox', { name: 'Transition type', exact: true })).toHaveCount(1);
  await page.locator('[data-clip-id="third-0"] .timeline-clip-body').click();
  await expect(choices.nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(choices.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-clip-id="left-0"] .timeline-clip-body').click();
  await expect(choices.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await choices.nth(1).click();
  await expect(choices.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('combobox', { name: 'Transition type', exact: true }).selectOption('fade-through-black');
  const edited = await current(page);
  expect(edited.layers[0]!.transitions).toEqual([
    before.layers[0]!.transitions[0],
    { leftId: 'right-0', rightId: 'third-0', type: 'fade-through-black', duration: 30 },
  ]);
  await expect(choices.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(choices.nth(1)).toContainText('Fade through black');
  await undoOnce(page, before);
});

test('Ctrl-clicked transitions on one track all get the same settings in one Undo step', async ({ page }) => {
  const document = boundaries();
  const layer = document.layers[0]!;
  document.clips.push(
    { ...createClip('third-0', assets[0]!.id, 0, 60, layer.id), start: 120 },
    { ...createClip('fourth-0', assets[1]!.id, 0, 60, layer.id), start: 180 },
  );
  layer.transitions.push(
    { leftId: 'right-0', rightId: 'third-0', type: 'cut', duration: 0 },
    { leftId: 'third-0', rightId: 'fourth-0', type: 'cut', duration: 0 },
  );
  await fixture(page, projectSchema.parse(document));
  const before = await current(page);
  const list = page.getByRole('list', { name: `Transitions on ${layer.name}`, exact: true });
  const choices = list.getByRole('button');
  const buttons = page.locator(`.boundary-button[data-transition-layer="${layer.id}"]`);
  const type = page.getByRole('combobox', { name: 'Transition type', exact: true });
  const scope = page.locator('.boundary-scope');
  const pressed = async (): Promise<string[]> =>
    choices.evaluateAll((items) => items.map((item) => item.getAttribute('aria-pressed') ?? ''));
  const transitions = async () => (await current(page)).layers[0]!.transitions;

  await buttons.nth(0).click();
  await buttons.nth(2).click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(pressed).toEqual(['true', 'false', 'true']);
  await expect(buttons.nth(0)).toHaveClass(/selected/);
  await expect(buttons.nth(1)).not.toHaveClass(/selected/);
  await expect(buttons.nth(2)).toHaveClass(/selected/);
  await expect(scope).toHaveText('Changes apply to the 2 selected transitions');
  await expect(type).toHaveCount(1);
  await choices.nth(1).click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(pressed).toEqual(['true', 'true', 'true']);
  await expect(page.getByRole('button', { name: 'Select all transitions', exact: true })).toBeDisabled();

  await type.selectOption('fade-through-black');
  const faded = ['left-0', 'right-0', 'third-0'].map((leftId, index) => ({
    leftId,
    rightId: ['right-0', 'third-0', 'fourth-0'][index]!,
    type: 'fade-through-black',
    duration: 30,
  }));
  expect(await transitions()).toEqual(faded);
  expect((await current(page)).clips).toEqual(before.clips);
  await undoOnce(page, before);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  expect(await transitions()).toEqual(faded);

  await commitNumber(page, 'Transition duration', 20);
  expect(await transitions()).toEqual(faded.map((item) => ({ ...item, duration: 20 })));
  await choices.nth(2).click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(pressed).toEqual(['true', 'true', 'false']);
  await commitNumber(page, 'Transition duration', 12);
  expect((await transitions()).map((item) => ('duration' in item ? item.duration : null))).toEqual([12, 12, 20]);
  await page.getByRole('button', { name: 'Select all transitions', exact: true }).click();
  await expect.poll(pressed).toEqual(['true', 'true', 'true']);
  await expect(scope).toHaveText('Changes apply to the 3 selected transitions');
  await expect(page.locator('.boundary-mixed')).toHaveText('frames · Mixed');

  await choices.nth(0).click();
  await expect.poll(pressed).toEqual(['true', 'false', 'false']);
  await expect(scope).toHaveCount(0);
  await type.selectOption('cut');
  await page.getByRole('button', { name: 'Select all transitions', exact: true }).click();
  await expect(type).toHaveValue('');
  await expect(page.getByRole('spinbutton', { name: 'Transition duration', exact: true })).toHaveCount(0);
  await type.selectOption('fade-through-black');
  expect(await transitions()).toEqual(faded);
});

test('Shift-click selects the clips and transitions between two items of one track, in one selection', async ({
  page,
}) => {
  const document = boundaries();
  const layer = document.layers[0]!;
  document.clips.push(
    { ...createClip('third-0', assets[0]!.id, 0, 60, layer.id), start: 120 },
    { ...createClip('fourth-0', assets[1]!.id, 0, 60, layer.id), start: 180 },
  );
  layer.transitions.push(
    { leftId: 'right-0', rightId: 'third-0', type: 'cut', duration: 0 },
    { leftId: 'third-0', rightId: 'fourth-0', type: 'cut', duration: 0 },
  );
  await fixture(page, projectSchema.parse(document));
  const clipIds = ['left-0', 'right-0', 'third-0', 'fourth-0', 'left-1', 'right-1'];
  const clip = (id: string) => page.locator(`[data-clip-id="${id}"] .timeline-clip-body`);
  const clips = async (): Promise<string[]> => {
    const states = await Promise.all(clipIds.map((id) => clip(id).getAttribute('aria-pressed')));
    return clipIds.filter((_, index) => states[index] === 'true');
  };
  const buttons = page.locator(`.boundary-button[data-transition-layer="${layer.id}"]`);
  const transitions = async (): Promise<boolean[]> =>
    buttons.evaluateAll((items) => items.map((item) => item.classList.contains('selected')));
  const choices = page.getByRole('list', { name: `Transitions on ${layer.name}`, exact: true }).getByRole('button');
  const pressed = async (): Promise<string[]> =>
    choices.evaluateAll((items) => items.map((item) => item.getAttribute('aria-pressed') ?? ''));

  await clip('left-0').click();
  await clip('third-0').click({ modifiers: ['Shift'] });
  await expect.poll(clips).toEqual(['left-0', 'right-0', 'third-0']);
  await expect.poll(transitions).toEqual([true, true, false]);
  // The primary items are solid, the others dashed (`grouped`).
  await expect(buttons.nth(0)).toHaveClass(/grouped/);
  await expect(buttons.nth(1)).not.toHaveClass(/grouped/);
  await expect(page.locator('[data-clip-id="right-0"]')).toHaveClass(/grouped/);
  await expect(page.locator('[data-clip-id="third-0"]')).toHaveClass(/selected/);
  await page.getByRole('tab', { name: 'Track', exact: true }).click();
  await expect.poll(pressed).toEqual(['true', 'true', 'false']);
  const rows = page.locator('.boundary-list > li');
  await expect(rows.nth(0)).toHaveAttribute('data-primary', 'false');
  await expect(rows.nth(1)).toHaveAttribute('data-primary', 'true');
  await page.getByRole('combobox', { name: 'Transition type', exact: true }).selectOption('fade-through-black');
  expect((await current(page)).layers[0]!.transitions.map((item) => item.type)).toEqual([
    'fade-through-black',
    'fade-through-black',
    'cut',
  ]);

  // Another track's clip starts a new selection instead of a range.
  await clip('right-1').click({ modifiers: ['Shift'] });
  await expect.poll(clips).toEqual(['right-1']);
  await expect.poll(transitions).toEqual([false, false, false]);

  // A plain click on a transition selects it alone; a range from it reaches back to a clip.
  await buttons.nth(2).click();
  await expect.poll(clips).toEqual([]);
  await expect.poll(transitions).toEqual([false, false, true]);
  await clip('left-0').click({ modifiers: ['Shift'] });
  await expect.poll(clips).toEqual(['left-0', 'right-0', 'third-0']);
  await expect.poll(transitions).toEqual([true, true, true]);
  await clip('fourth-0').click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(clips).toEqual(['left-0', 'right-0', 'third-0', 'fourth-0']);
  await expect.poll(transitions).toEqual([true, true, true]);

  // Transitions list rows select ranges too.
  await page.getByRole('tab', { name: 'Track', exact: true }).click();
  await choices.nth(0).click();
  await expect.poll(clips).toEqual([]);
  await choices.nth(2).click({ modifiers: ['Shift'] });
  await expect.poll(pressed).toEqual(['true', 'true', 'true']);
  await expect.poll(clips).toEqual(['right-0', 'third-0']);
});

test('a positioned gap disables non-cut boundary choices until explicit Ripple packing closes that track only', async ({
  page,
}) => {
  const document = boundaries();
  document.clips.find((clip) => clip.id === 'right-1')!.start = 100;
  await fixture(page, document);
  const before = await current(page);
  const boundary = page.locator('.boundary-button[data-transition-layer="upper"]');
  await boundary.click();
  const type = page.getByRole('combobox', { name: 'Transition type', exact: true });
  for (const value of ['fade-through-black', 'cross-dissolve'])
    await expect(type.locator(`option[value="${value}"]`)).toHaveJSProperty('disabled', true);
  await expect(
    page.getByText(
      'These clips have a gap. Close it, or turn on Ripple for this track, before adding a fade or dissolve.',
      { exact: true },
    ),
  ).toBeVisible();
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(0);
  await openOptions(page, 'Track options Track 2');
  await page.getByRole('checkbox', { name: 'Ripple on track Track 2', exact: true }).check();
  await closeOptions(page);
  await boundary.click();
  for (const value of ['fade-through-black', 'cross-dissolve'])
    await expect(type.locator(`option[value="${value}"]`)).toHaveJSProperty('disabled', false);
  const packed = await current(page);
  expect(trackGeometry(packed, 'upper')).toEqual([
    ['left-1', 20, 80],
    ['right-1', 80, 140],
  ]);
  expect(packed.layers).toEqual(
    before.layers.map((layer) => (layer.id === 'upper' ? { ...layer, ripple: true } : layer)),
  );
  expect(packed.clips).toEqual(before.clips.map((clip) => (clip.id === 'right-1' ? { ...clip, start: 80 } : clip)));
  await undoOnce(page, before);
});

test('a top-track opening black fade keeps opaque coverage instead of fading or revealing the lower track', async ({
  page,
}) => {
  const document = twoTracks();
  document.layers[1]!.openingFade = 4;
  document.clips[1]!.start = 20;
  await fixture(page, document);
  const before = await current(page);
  const sampled = sampleTimeline(before, 20);
  expect(sampled.map((source) => [source.layerId, source.brightness, source.opacity])).toEqual([
    ['video-1', 1, 1],
    ['upper', 0, 1],
  ]);
  expect((await captureAt(page, 20)).sum).toBe(0);
  await page.getByRole('button', { name: 'Hide track Track 2', exact: true }).click();
  expect((await captureAt(page, 20)).sum).toBeGreaterThan(0);
  const hidden = await current(page);
  expect(hidden.layers).toEqual(
    before.layers.map((layer) => (layer.id === 'upper' ? { ...layer, enabled: false } : layer)),
  );
  expect(hidden.clips).toEqual(before.clips);
  await undoOnce(page, before);
  expect((await captureAt(page, 20)).sum).toBe(0);
});

test('Raise and Lower cross the old initial-layer boundary and display the new bottom-to-top order without changing track data', async ({
  page,
}) => {
  const before = await current(page);
  const originalPixels = (await captureAt(page, 20)).sample;
  for (const [action, name] of [
    ['Lower', 'Track 2'],
    ['Raise', 'Track 1'],
  ] as const) {
    await openOptions(page, `Track options ${name}`);
    await page.getByRole('button', { name: `${action} track ${name}`, exact: true }).click();
    const after = await current(page);
    await ready(page, after);
    expect(after.layers).toEqual([before.layers[1], before.layers[0]]);
    expect(after.clips).toEqual(before.clips);
    expect(
      await page.locator('[data-layer-id]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-layer-id'))),
    ).toEqual(['upper', 'video-1']);
    const laneTops = await page
      .locator('[data-layer-lane]')
      .evaluateAll((rows) => rows.map((row) => Number.parseFloat((row as HTMLElement).style.top)));
    expect(laneTops).toEqual([TIMELINE_PINNED_HEIGHT, TIMELINE_PINNED_HEIGHT + LANE_HEIGHT]);
    expect((await captureAt(page, 20)).sample).not.toEqual(originalPixels);
    await undoOnce(page, before);
    expect((await captureAt(page, 20)).sample).toEqual(originalPixels);
  }
});

test('the ordinary initial track can be removed; only deleting the last remaining track is forbidden and one Undo restores everything', async ({
  page,
}) => {
  const before = await current(page);
  await openOptions(page, 'Track options Track 1');
  await page.getByRole('button', { name: 'Delete track Track 1', exact: true }).click();
  const after = await current(page);
  await ready(page, after);
  expect(after.layers).toEqual([before.layers[1]]);
  expect(after.clips).toEqual([before.clips[1]]);
  expect(after.media).toEqual(before.media);
  expect(after.music).toEqual(before.music);
  await expect(page.locator('[data-layer-id]')).toHaveCount(1);
  await expect(page.locator('[data-layer-lane="video-1"]')).toHaveCount(0);
  await openOptions(page, 'Track options Track 2');
  const remove = page.getByRole('button', { name: 'Delete track Track 2', exact: true });
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAccessibleDescription('Keep at least one video track. Delete its clips instead.');
  await expect(page.getByRole('checkbox', { name: 'Ripple on track Track 2', exact: true })).toBeEnabled();
  await undoOnce(page, before);
});

test('eight concurrent track dissolves use exactly sixteen decoders and releasing a track shrinks the budget', async ({
  page,
}) => {
  const document = twoTracks();
  document.layers = [createLayer('video-1', 'Track 1')];
  document.clips = [];
  for (let index = 0; index < 8; index++) {
    const layer = index === 0 ? document.layers[0]! : createLayer(`row-${index + 1}`, `Track ${index + 1}`);
    if (index > 0) document.layers.push(layer);
    document.clips.push(createClip(`left-${index}`, assets[0]!.id, 0, 60, layer.id), {
      ...createClip(`right-${index}`, assets[1]!.id, 0, 60, layer.id),
      start: 40,
    });
    layer.transitions = [{ leftId: `left-${index}`, rightId: `right-${index}`, type: 'cross-dissolve', duration: 20 }];
  }
  await fixture(page, document);
  const before = await current(page);
  const expected = sampleTimeline(before, 50);
  expect(expected).toHaveLength(16);
  await captureAt(page, 50);
  const state = await page.evaluate(() => window.pascapLab!.engine.diagnostics());
  expect(state.status, state.message).toBe('paused');
  expect(state.frame).toBe(50);
  expect(state.decoderCount).toBe(16);
  expect(state.assignedClipIds.filter((id) => id !== null).sort()).toEqual(
    expected.map((source) => source.clipId).sort(),
  );
  for (const source of expected)
    expect(state.decodedSourceFrames[state.assignedClipIds.indexOf(source.clipId)]).toBe(source.sourceFrame);
  const decoders = (): Promise<number> => page.evaluate(() => window.pascapLab!.engine.diagnostics().decoderCount);
  await openOptions(page, 'Track options Track 8');
  await page.getByRole('button', { name: 'Delete track Track 8', exact: true }).click();
  const after = await current(page);
  await ready(page, after);
  expect(after.layers).toEqual(before.layers.slice(0, 7));
  expect(after.clips).toEqual(before.clips.filter((clip) => clip.layerId !== 'row-8'));
  await expect.poll(decoders).toBe(14);
  await undoOnce(page, before);
  await expect.poll(decoders).toBe(16);
});

test('export discloses three timeline representations and four 22-byte-per-pixel raw buffers without starting a render', async ({
  page,
}) => {
  const before = await current(page);
  const saves = memory.saves;
  await inspectorTab(page, 'Clip');
  await page.getByRole('button', { name: 'Export video', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export video', exact: true });
  await dialog.getByText('Rendering details', { exact: true }).click();
  const resources = dialog.locator('.activity-export-warning');
  await expect(resources).toContainText('Up to 2 lossless clips and 3 full-timeline representations.');
  await expect(resources).toContainText('4 reusable raw buffers use 20.3 MB at 1280 × 720; up to 2 LUTs add 6.6 MB.');
  await expect(resources).toContainText(
    'Per-pass maxima: 1 original decoder, 2 intermediate readers, 1 encoder, and 3 video child processes in total. These maxima do not all occur together.',
  );
  await dialog.getByRole('radio', { name: '4K final', exact: true }).check();
  await expect(resources).toContainText('4 reusable raw buffers use 182.5 MB at 3840 × 2160; up to 2 LUTs add 6.6 MB.');
  await expect(dialog.locator('.activity-export-snapshot')).toContainText(
    'clip speed and grades, adjustments that are on, each video track’s Transform and Opacity, Ripple, transitions and fades, enabled video tracks, bottom-to-top composition order',
  );
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(saves);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});
