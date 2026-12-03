import { test as browserTest, expect, type Locator, type Page } from '@playwright/test';
import type { PreviewDiagnostics } from '../../src/preview/engine.js';
import { createColorSettings } from '../../src/shared/color.js';
import { createAdjustment, createClipGrade } from '../../src/shared/grade.js';
import type { MediaAsset } from '../../src/shared/media.js';
import { createClip, createLayer, createProject, projectSchema, type ProjectDocument } from '../../src/shared/model.js';
import { calculateLayout, sampleTimeline } from '../../src/shared/timeline.js';
import {
  expandedInspectorPreferences,
  gradePoint,
  inspectorTab,
  isRead,
  operationPath,
  serviceOperation,
  transformPoint,
} from './editor-helpers.js';
import { memoryProjects, type MemoryProjects } from './memory-projects.js';
import { installMusicEvidence, observeMusicPlayback, observeRealtimeHeadroom } from './music-evidence.js';
import { singleClipLane } from '../music-lanes.js';

interface PixelSummary {
  checksum: number;
  bytes: number;
  rgbSum: number;
  nonblackPixels: number;
  opaque: boolean;
}

interface PlaybackObservations {
  notifications: number;
  gradedDraws: number;
  ungradedDraws: number;
  activations: {
    frame: number;
    timestamp: number;
    detail: number;
    playing: boolean;
    status: string;
    trusted: boolean;
    ungraded: boolean;
    checkpoint?: {
      state: PreviewDiagnostics;
      starts: number;
      pauses: number;
      active: boolean;
      generation: number | undefined;
    };
  }[];
  maximumAVDrift: number;
  violations: string[];
  samples: { frame: number; requestedFrame: number; sourceFrame: number; ungraded: boolean; generation: number }[];
}

declare global {
  interface Window {
    gradeComparisonPixels: Record<string, Uint8Array>;
    gradeComparisonPlayback: PlaybackObservations;
  }
}

interface ComparisonFixture {
  memory: MemoryProjects;
  single: ProjectDocument;
  layered: ProjectDocument;
  neutral: ProjectDocument;
  other: ProjectDocument;
  playback: ProjectDocument;
  guard: {
    permittedSaves: number;
    writes: number;
    allowPCM: boolean;
    proxyReads: number;
    pcmReads: number;
    blocked: string[];
  };
}

function singleProject(id: string, title: string, video: MediaAsset): ProjectDocument {
  const document = createProject(id, title);
  document.media.videoIds = [video.id];
  const clip = createClip('comparison-clip', video.id, 8, 108, document.layers[0]!.id);
  clip.grade.color = {
    ...createColorSettings(),
    temperature: 0.2,
    tint: -0.15,
    exposure: 0.7,
    brightness: 0.02,
    contrast: 1.15,
    hue: 28,
    saturation: 0.65,
    whites: -0.25,
    blacks: 0.12,
  };
  clip.grade.color.hsl.red = { hue: -12, saturation: -0.3, lightness: 0.04 };
  clip.grade.color.curves.master = [
    { x: 0, y: 0.02 },
    { x: 0.4, y: 0.53 },
    { x: 1, y: 0.98 },
  ];
  clip.grade.color.curves.blue[1]!.y = 0.8;
  document.clips = [clip];
  return projectSchema.parse(document);
}

function layeredProject(videos: readonly MediaAsset[]): ProjectDocument {
  const document = createProject('comparison-layered', 'Layered grade comparison · memory-only');
  document.media.videoIds = videos.map((video) => video.id);
  document.layers = [
    createLayer('comparison-bottom', 'Bottom dissolve'),
    createLayer('comparison-black', 'Black-fade row'),
    createLayer('comparison-top', 'Top dissolve'),
  ];
  for (const [index, layer] of document.layers.entries()) {
    const rate = [0.8, 1, 1.25][index]!;
    const sourceIn = [8, 0, 10][index]!;
    const sourceOut = [72, 72, 110][index]!;
    const duration = index === 1 ? 72 : 80;
    layer.transform.base.opacity = 0.9 - index * 0.1;
    layer.transform.keyframes = [
      transformPoint(0, { opacity: 0.8 - index * 0.1 }, 'smooth'),
      transformPoint(143, { opacity: 0.65 + index * 0.05 }),
    ];
    layer.openingFade = 12;
    layer.closingFade = 12;
    const clips = [0, 1].map((member) => {
      const clip = createClip(
        `comparison-${index}-${member}`,
        videos[(index + member) % 2]!.id,
        sourceIn,
        sourceOut,
        layer.id,
      );
      clip.start = member ? duration - (index === 1 ? 0 : 16) : 0;
      // Each row's clips share one constant rate, so every dissolve keeps its timing.
      clip.speed = { mode: 'constant', rate };
      // Both participants of each dissolve keep a static hue in their own grade,
      // alongside its keyframes, so an incomplete grade bypass would show.
      clip.grade.color = { ...createColorSettings(), hue: 15 + index * 10, exposure: 0.15, saturation: 0.8 };
      clip.grade.color.hsl.cyan = { hue: index * 5 - 8, saturation: -0.2, lightness: 0.03 };
      clip.grade.color.curves.master = [
        { x: 0, y: 0.015 },
        { x: 0.5, y: 0.6 },
        { x: 1, y: 0.95 },
      ];
      clip.grade.color.curves.red[1]!.y = 0.85;
      clip.grade.keyframes = [
        gradePoint(sourceIn, { exposure: 0.5 - index * 0.3, tint: -0.1 + index * 0.1 }, 'smooth'),
        gradePoint(sourceOut - 1, { exposure: -0.3, tint: 0.1 }),
      ];
      return clip;
    });
    document.clips.push(...clips);
    layer.transitions = [
      {
        leftId: clips[0]!.id,
        rightId: clips[1]!.id,
        type: index === 1 ? 'fade-through-black' : 'cross-dissolve',
        duration: index === 1 ? 12 : 16,
      },
    ];
  }
  // One adjustment grades every track after the clip grades; its hue stays unkeyed.
  const adjustment = createAdjustment('comparison-adjustment', 0, 144);
  adjustment.color = { ...createColorSettings(), hue: 20, exposure: 0.15, saturation: 0.8 };
  adjustment.color.hsl.blue = { hue: 6, saturation: 0.2, lightness: -0.03 };
  adjustment.color.curves.green[1]!.y = 0.55;
  adjustment.keyframes = [
    gradePoint(
      0,
      {
        temperature: 0.2,
        tint: -0.15,
        exposure: 0.7,
        brightness: 0.03,
        contrast: 1.25,
        saturation: 0.55,
        whites: -0.3,
        blacks: 0.2,
      },
      'smooth',
    ),
    gradePoint(40, { exposure: -0.4, saturation: 1.4 }),
    gradePoint(143, {
      temperature: -0.2,
      tint: 0.15,
      exposure: 0.4,
      brightness: -0.02,
      contrast: 0.8,
      saturation: 1.3,
      whites: 0.15,
      blacks: -0.1,
    }),
  ];
  document.adjustments = [adjustment];
  return projectSchema.parse(document);
}

/** Change color alone: neutral clip grades and no adjustment; every Transform key, easing and source map stays. */
function neutralProject(document: ProjectDocument, id: string, title: string): ProjectDocument {
  const neutral = projectSchema.parse({ ...document, id, title });
  for (const clip of neutral.clips) clip.grade = createClipGrade();
  neutral.adjustments = [];
  return projectSchema.parse(neutral);
}

/** Structural oracle independent of pixels, with no hard-coded schema version. */
function nonColorContract(document: ProjectDocument) {
  const { id: _id, title: _title, clips, adjustments: _adjustments, ...rest } = document;
  return { ...rest, clips: clips.map(({ grade: _grade, ...clip }) => clip) };
}

const test = browserTest.extend<{ comparison: ComparisonFixture }>({
  comparison: async ({ page, request }, use) => {
    // Metadata reads only. Never reset fixtures, import, prepare or touch the
    // service's real project store. Only these existing synthetic proxies/PCM
    // may subsequently reach the service through the page's deny-by-default API.
    const library = await serviceOperation(request, 'list_recordings', {});
    const videos = ['pattern-a.mp4', 'pattern-b.mp4'].map((name) => {
      const asset = library.assets.find((candidate) => candidate.name === name && candidate.status === 'ready');
      expect(asset, `Existing prepared synthetic ${name} is required.`).toBeDefined();
      expect(asset!.prepared).not.toBeNull();
      expect(asset!.metadata.frameCount).toBe(120);
      return asset!;
    });
    const audio = await serviceOperation(request, 'list_music', {});
    const song = audio.assets.find((asset) => asset.name === 'test-music.wav' && asset.status === 'ready');
    expect(song, 'Existing prepared synthetic test-music.wav is required.').toBeDefined();

    const single = singleProject('comparison-single', 'Static grade comparison · memory-only', videos[0]!);
    const layered = layeredProject(videos);
    const neutral = neutralProject(layered, 'comparison-neutral', 'Neutral color reference · memory-only');
    const other = singleProject('comparison-other', 'Other grade comparison · memory-only', videos[1]!);
    const playback = createProject('comparison-music', 'Music grade comparison · memory-only');
    playback.media = { videoIds: [videos[0]!.id], audioIds: [song!.id], imageIds: [] };
    playback.clips = [
      {
        ...createClip('music-comparison-clip', videos[0]!.id, 0, 120, playback.layers[0]!.id),
        // Forty seconds: four native activations took ~17 s on hosted software rendering (#126).
        speed: { mode: 'constant', rate: 0.1 },
        grade: { color: structuredClone(single.clips[0]!.grade.color), keyframes: [] },
      },
    ];
    playback.music = [
      singleClipLane({
        id: 'comparison-music-track',
        mediaId: song!.id,
        sourceIn: 0,
        sourceOut: 120,
        start: 0,
        duration: 1200,
        gainDb: -12,
        fadeIn: 0,
        fadeOut: 0,
        loop: true,
      }),
    ];
    projectSchema.parse(playback);

    const guard = {
      permittedSaves: 0,
      writes: 0,
      allowPCM: false,
      proxyReads: 0,
      pcmReads: 0,
      blocked: [] as string[],
    };
    await page.route('**/api/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      if (isRead(request) && path === operationPath('list_recordings')) {
        await route.fulfill({ json: { assets: videos, missing: [] } });
        return;
      }
      if (isRead(request) && path === operationPath('list_music')) {
        await route.fulfill({ json: { assets: [song!], missing: [] } });
        return;
      }
      if (isRead(request) && path === operationPath('list_jobs')) {
        await route.fulfill({ json: { jobs: [] } });
        return;
      }
      if (method === 'GET' && path === '/api/health') {
        await route.continue();
        return;
      }
      const video = videos.find(
        (asset) =>
          path === `/api/media/${asset.id}/proxy` ||
          asset.prepared!.thumbnailFrames.some((frame) => path === `/api/media/${asset.id}/thumbnail/${frame}`),
      );
      if (video && (method === 'GET' || method === 'HEAD')) {
        if (path.endsWith('/proxy')) guard.proxyReads++;
        await route.continue();
        return;
      }
      if (
        song &&
        path === operationPath('music_analysis_status') &&
        (request.postDataJSON() as { mediaId?: unknown }).mediaId === song.id
      ) {
        await route.continue();
        return;
      }
      if (method === 'POST' && path === '/api/ops/music_waveform') {
        await route.continue();
        return;
      }
      if (guard.allowPCM && path === `/api/audio/${song!.id}/playback` && (method === 'GET' || method === 'HEAD')) {
        if (method === 'GET') {
          const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers()['range'] ?? '');
          expect(range, 'PCM reads must retain their actual bounded byte ranges.').not.toBeNull();
          const length = Number(range![2]) - Number(range![1]) + 1;
          expect(length).toBeGreaterThan(0);
          expect(length).toBeLessThanOrEqual(65_536);
          guard.pcmReads++;
        }
        await route.continue();
        return;
      }
      guard.blocked.push(`${method} ${path}`);
      await route.abort('blockedbyclient');
    });
    // These later routes take precedence over the catch-all. The extra wrapper
    // authorizes only the individual save/Undo explicitly exercised below.
    const memory = await memoryProjects(page, single);
    const documents = [single, layered, neutral, other, playback];
    for (const document of documents) memory.seed(document);
    await page.route(
      /\/api\/ops\/(project_summaries|create_project|load_project|save_project|delete_project|import_project)$/,
      async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const body = request.postDataJSON() as { projectId?: string; document?: { id?: unknown } };
        const known =
          path === operationPath('project_summaries') ||
          (path === operationPath('load_project') && documents.some((document) => body.projectId === document.id));
        if (known) {
          await route.fallback();
          return;
        }
        if (path === operationPath('save_project') && body.document?.id === single.id && guard.permittedSaves > 0) {
          guard.permittedSaves--;
          guard.writes++;
          await route.fallback();
          return;
        }
        guard.blocked.push(`${request.method()} ${path}`);
        await route.abort('blockedbyclient');
      },
    );
    await expandedInspectorPreferences(page);
    await page.addInitScript(() => {
      Reflect.set(globalThis, '__name', (fn: unknown) => fn);
      window.gradeComparisonPixels = {};
    });
    await use({ memory, single, layered, neutral, other, playback, guard });
    expect(guard.blocked, 'No import, preparation, source, export, reference or unexpected write is allowed.').toEqual(
      [],
    );
    expect(guard.proxyReads).toBeGreaterThan(0);
    expect(memory.saves).toBe(guard.writes);
  },
});

function compareButton(page: Page): Locator {
  return page.locator('.preview-heading').getByRole('button', { name: 'Show original preview', exact: true });
}

/** Native pointer press on the button; the image stays original until `releasePointer`. */
async function pressPointer(page: Page): Promise<void> {
  await compareButton(page).hover();
  await page.mouse.down();
}

async function releasePointer(page: Page): Promise<void> {
  await page.mouse.up();
}

/** Engine-level bypass for tests about what persists while the image is original, not the gesture. */
async function setBypass(page: Page, ungraded: boolean): Promise<void> {
  await page.evaluate((ungraded) => window.pascapLab!.engine.setUngraded(ungraded), ungraded);
}

async function expectMode(page: Page, ungraded: boolean): Promise<void> {
  const button = compareButton(page);
  await expect(button).toHaveAttribute('aria-pressed', String(ungraded));
  await expect(button).toHaveText('Original');
  expect(await button.evaluate((element) => element.tagName)).toBe('BUTTON');
  const badge = page.locator('.canvas-stage').getByText('Original · Color and Detail bypassed', { exact: true });
  if (ungraded) await expect(badge).toBeVisible();
  else await expect(badge).toBeHidden();
  expect(await page.evaluate(() => window.pascapLab!.engine.diagnostics().ungraded)).toBe(ungraded);
}

async function openFixture(page: Page, document: ProjectDocument): Promise<void> {
  await page.goto(`/?project=${document.id}`);
  await page.waitForFunction(
    (id) => window.pascapLab?.project()?.id === id && window.pascapLab.engine.diagnostics().status === 'paused',
    document.id,
  );
  await expect(compareButton(page)).toBeEnabled();
  await expectMode(page, false);
}

async function openFromPicker(page: Page, document: ProjectDocument): Promise<void> {
  await page.getByRole('button', { name: 'Open projects', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Projects', exact: true })
    .getByRole('button', { name: `Open ${document.title}`, exact: true })
    .click();
  await expect(page.getByRole('dialog', { name: 'Projects', exact: true })).toHaveCount(0);
  await page.waitForFunction(
    (id) => window.pascapLab?.project()?.id === id && window.pascapLab.engine.diagnostics().status === 'paused',
    document.id,
  );
  await expect(page.getByRole('textbox', { name: 'Project title', exact: true })).toHaveValue(document.title);
}

async function seek(page: Page, document: ProjectDocument, frame: number): Promise<PreviewDiagnostics> {
  const state = await page.evaluate(async (frame) => {
    const engine = window.pascapLab!.engine;
    await engine.seek(frame);
    return engine.diagnostics();
  }, frame);
  expect(state.status, state.message).toBe('paused');
  expect(state.frame).toBe(frame);
  expect(state.requestedFrame).toBe(frame);
  for (const sample of sampleTimeline(document, frame)) {
    const slot = state.assignedClipIds.indexOf(sample.clipId);
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(state.decodedSourceFrames[slot]).toBe(sample.sourceFrame);
  }
  return state;
}

/** Read-only with respect to the project/history/save: never update a document
 * to obtain pixels. Temporary reference bypass restores the prior editor mode. */
async function capture(page: Page, name: string, ungraded?: boolean): Promise<PixelSummary> {
  return page.evaluate(
    ({ name, ungraded }) => {
      const engine = window.pascapLab!.engine;
      const previous = engine.diagnostics().ungraded;
      try {
        if (ungraded !== undefined) engine.setUngraded(ungraded);
        const pixels = new Uint8Array(engine.capturePixels());
        window.gradeComparisonPixels[name] = pixels;
        let checksum = 2_166_136_261;
        let rgbSum = 0;
        let nonblackPixels = 0;
        let opaque = true;
        for (let index = 0; index < pixels.length; index++) {
          checksum = Math.imul(checksum ^ pixels[index]!, 16_777_619) >>> 0;
          if (index % 4 === 3) opaque &&= pixels[index] === 255;
          else rgbSum += pixels[index]!;
          if (index % 4 === 0 && pixels[index]! + pixels[index + 1]! + pixels[index + 2]! > 0) nonblackPixels++;
        }
        return { checksum, bytes: pixels.length, rgbSum, nonblackPixels, opaque };
      } finally {
        if (ungraded !== undefined) engine.setUngraded(previous);
      }
    },
    { name, ungraded },
  );
}

async function pixelDifference(page: Page, left: string, right: string) {
  return page.evaluate(
    ({ left, right }) => {
      const before = window.gradeComparisonPixels[left]!;
      const after = window.gradeComparisonPixels[right]!;
      if (!before || !after || before.length !== after.length)
        throw new Error('Missing or incompatible real captures.');
      let maximum = 0;
      let changed = 0;
      let alphaChanges = 0;
      for (let index = 0; index < before.length; index++) {
        const difference = Math.abs(before[index]! - after[index]!);
        maximum = Math.max(maximum, difference);
        if (difference) {
          changed++;
          if (index % 4 === 3) alphaChanges++;
        }
      }
      return { maximum, changed, alphaChanges };
    },
    { left, right },
  );
}

async function renderingBarrier(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function pausedIdentity(page: Page) {
  await renderingBarrier(page);
  return page.evaluate(() => {
    const state = window.pascapLab!.engine.diagnostics();
    return {
      status: state.status,
      playing: state.playing,
      frame: state.frame,
      requestedFrame: state.requestedFrame,
      decodedSourceFrames: state.decodedSourceFrames,
      queuedFrames: state.queuedFrames,
      decodedFrames: state.decodedFrames,
      activeDecoders: state.activeDecoders,
      assignedClipIds: state.assignedClipIds,
      decoderCount: state.decoderCount,
      seekSamples: state.seekSamples,
    };
  });
}

async function expectPristine(page: Page, fixture: ComparisonFixture, document: ProjectDocument): Promise<void> {
  await page.evaluate(() => window.pascapLab!.flush());
  expect(await page.evaluate(() => window.pascapLab!.project())).toEqual(document);
  expect(fixture.memory.snapshot(document.id)).toEqual(document);
  expect(fixture.memory.saves).toBe(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
}

test('holding the pointer, Space or Enter shows the exact paused frame without seeking, saving or adding history', async ({
  page,
  comparison,
}) => {
  await openFixture(page, comparison.single);
  await seek(page, comparison.single, 30);
  const original = await pausedIdentity(page);
  const graded = await capture(page, 'graded');
  expect(graded.bytes).toBe(1280 * 720 * 4);
  expect(graded.nonblackPixels).toBeGreaterThan(10_000);
  expect(graded.opaque).toBe(true);
  const reference = await capture(page, 'read-only-bypass', true);
  await expectMode(page, false);
  expect(await pausedIdentity(page)).toEqual(original);

  const button = compareButton(page);
  await pressPointer(page);
  await expectMode(page, true);
  await expect(button).toBeFocused();
  const ungraded = await capture(page, 'ungraded');
  expect(ungraded).toEqual(reference);
  expect((await pixelDifference(page, 'read-only-bypass', 'ungraded')).maximum).toBe(0);
  expect(ungraded.checksum).not.toBe(graded.checksum);
  expect((await pixelDifference(page, 'graded', 'ungraded')).changed).toBeGreaterThan(1000);
  await renderingBarrier(page);
  expect(await pausedIdentity(page)).toEqual(original);
  await expectPristine(page, comparison, comparison.single);

  await releasePointer(page);
  await expectMode(page, false);
  expect(await capture(page, 'pointer-restored')).toEqual(graded);
  expect(await pixelDifference(page, 'graded', 'pointer-restored')).toEqual({
    maximum: 0,
    changed: 0,
    alphaChanges: 0,
  });

  // The pointer is captured, so releasing outside the button still restores the grade.
  await pressPointer(page);
  await expectMode(page, true);
  await page.mouse.move(5, 5);
  await expectMode(page, true);
  await releasePointer(page);
  await expectMode(page, false);

  // Window blur ends the hold, so a missed pointerup cannot leave the image original.
  await pressPointer(page);
  await expectMode(page, true);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expectMode(page, false);
  await releasePointer(page);

  for (const key of ['Space', 'Enter']) {
    await button.focus();
    await page.keyboard.down(key);
    await expectMode(page, true);
    expect(await capture(page, `${key}-bypass`)).toEqual(ungraded);
    await page.keyboard.up(key);
    await expectMode(page, false);
    expect(await capture(page, `${key}-restored`)).toEqual(graded);
  }
  await expect(button).toBeFocused();

  // Losing focus while a key is held also restores the grade.
  await page.keyboard.down('Space');
  await expectMode(page, true);
  await button.blur();
  await expectMode(page, false);
  await page.keyboard.up('Space');
  await expectMode(page, false);

  // Comparison has no global C/U binding; native Space on its button must not
  // leak into the editor's global playback shortcut either.
  await page.getByRole('region', { name: 'Video timeline', exact: true }).focus();
  await page.keyboard.press('c');
  await page.keyboard.press('u');
  await expectMode(page, false);
  await renderingBarrier(page);
  expect(await pausedIdentity(page)).toEqual(original);
  await expectPristine(page, comparison, comparison.single);
});

test('bypasses clip grades and adjustments across dissolves, retaining coverage, black fades and speed', async ({
  page,
  comparison,
}) => {
  // Sixteen full software-rendered readbacks of two grades per source (about 60 s CI-like); hosted runner speed is not a correctness bound.
  test.setTimeout(180_000);
  const { layered, neutral } = comparison;
  expect(nonColorContract(neutral)).toEqual(nonColorContract(layered));
  expect(neutral.clips.map(({ grade: _grade, ...clip }) => clip)).toEqual(
    layered.clips.map(({ grade: _grade, ...clip }) => clip),
  );
  expect(neutral.clips.every((clip) => JSON.stringify(clip.grade) === JSON.stringify(createClipGrade()))).toBe(true);
  expect(layered.clips.every((clip) => clip.grade.keyframes.length === 2)).toBe(true);
  expect(neutral.adjustments).toEqual([]);
  expect(layered.adjustments.map((item) => item.keyframes.map((point) => point.frame))).toEqual([[0, 40, 143]]);
  expect(neutral.layers.map((layer) => layer.transform.keyframes.map((point) => point.frame))).toEqual([
    [0, 143],
    [0, 143],
    [0, 143],
  ]);
  expect(neutral.clips.map((clip) => clip.speed)).toEqual(
    [0.8, 0.8, 1, 1, 1.25, 1.25].map((rate) => ({ mode: 'constant', rate })),
  );
  const layout = calculateLayout(layered);
  const referenceLayout = calculateLayout(neutral);
  expect(layout.duration).toBe(144);
  expect(referenceLayout.duration).toBe(layout.duration);
  expect(referenceLayout.transitions).toEqual(layout.transitions);
  expect(layout.transitions.map((region) => region.transition.type)).toEqual([
    'cross-dissolve',
    'fade-through-black',
    'cross-dissolve',
  ]);
  for (const [index, placed] of layout.clips.entries()) {
    const reference = referenceLayout.clips[index]!;
    expect({ start: reference.start, end: reference.end, duration: reference.duration }).toEqual({
      start: placed.start,
      end: placed.end,
      duration: placed.duration,
    });
    for (let frame = 0; frame < placed.duration; frame++)
      expect(reference.retiming.sourceAt(frame)).toBe(placed.retiming.sourceAt(frame));
  }
  const frames = [4, 70, 72, 138];
  expect(sampleTimeline(layered, 70)).toHaveLength(5);
  expect(sampleTimeline(layered, 70).filter((sample) => sample.blendWeight > 0 && sample.blendWeight < 1)).toHaveLength(
    4,
  );
  // Both dissolve pairs keep their static clip-grade hues alongside their own and the adjustment's keyframes.
  expect(
    sampleTimeline(layered, 70)
      .filter((sample) => sample.layerId === 'comparison-bottom')
      .map((sample) => sample.grade.hue),
  ).toEqual([15, 15]);
  expect(
    sampleTimeline(layered, 70)
      .filter((sample) => sample.layerId === 'comparison-top')
      .map((sample) => sample.grade.hue),
  ).toEqual([35, 35]);
  expect(sampleTimeline(layered, 70).map((sample) => sample.color.hue)).toEqual([20, 20, 20, 20, 20]);
  expect(sampleTimeline(layered, 72).find((sample) => sample.layerId === 'comparison-black')!.brightness).toBe(0);
  const evidence: {
    frame: number;
    graded: PixelSummary;
    bypass: PixelSummary;
    reference?: PixelSummary;
    maximum?: number;
  }[] = [];
  await openFixture(page, layered);
  for (const frame of frames) {
    const samples = sampleTimeline(layered, frame);
    const withoutColor = ({ color: _color, grade: _grade, ...sample }: ReturnType<typeof sampleTimeline>[number]) =>
      sample;
    expect(samples.map(withoutColor)).toEqual(sampleTimeline(neutral, frame).map(withoutColor));
    expect(samples.some((sample) => sample.brightness < 1)).toBe(true);
    await seek(page, layered, frame);
    const graded = await capture(page, `graded-${frame}`);
    await pressPointer(page);
    await expectMode(page, true);
    const bypass = await capture(page, `bypass-${frame}`);
    expect(bypass.rgbSum).toBeGreaterThan(0);
    expect(bypass.opaque).toBe(true);
    expect(bypass.checksum).not.toBe(graded.checksum);
    expect((await pixelDifference(page, `graded-${frame}`, `bypass-${frame}`)).changed).toBeGreaterThan(1000);
    await releasePointer(page);
    await expectMode(page, false);
    await capture(page, `restored-${frame}`);
    expect((await pixelDifference(page, `graded-${frame}`, `restored-${frame}`)).maximum).toBe(0);
    evidence.push({ frame, graded, bypass });
  }
  await expectPristine(page, comparison, layered);
  // Real picker/load/seek yields a separately uploaded neutral reference;
  // Uint8Arrays stay in this page, avoiding serialization or screenshot loss.
  await openFromPicker(page, neutral);
  await expectMode(page, false);
  for (const item of evidence) {
    await seek(page, neutral, item.frame);
    item.reference = await capture(page, `reference-${item.frame}`, false);
    const difference = await pixelDifference(page, `bypass-${item.frame}`, `reference-${item.frame}`);
    item.maximum = difference.maximum;
    expect(difference.alphaChanges).toBe(0);
    // Existing one-byte tolerance for independently uploaded video textures;
    // return-to-grade captures above require exact equality on the same texture.
    expect(difference.maximum).toBeLessThanOrEqual(1);
  }
  await expectPristine(page, comparison, neutral);
  expect(comparison.memory.snapshot(layered.id)).toEqual(layered);
  await test.info().attach('grade-comparison-pixels', {
    body: JSON.stringify(
      { duration: layout.duration, layers: layered.layers.length, clips: layered.clips.length, frames: evidence },
      null,
      2,
    ),
    contentType: 'application/json',
  });
});

test('holding a setting eye previews the image without that setting only, animated or not, without editing', async ({
  page,
  comparison,
}) => {
  // Exposure is animated in the clip grade; Opacity is a static Transform setting.
  const animated = structuredClone(comparison.single);
  animated.clips[0]!.grade.keyframes = [
    gradePoint(20, { exposure: 1.2 }, 'smooth'),
    gradePoint(80, { exposure: -0.5, saturation: 1.3 }),
  ];
  animated.layers[0]!.transform.base.opacity = 0.6;
  const withoutExposure = structuredClone(animated);
  withoutExposure.clips[0]!.grade.color.exposure = 0;
  withoutExposure.clips[0]!.grade.keyframes = [gradePoint(80, { saturation: 1.3 })];
  const withoutOpacity = structuredClone(animated);
  withoutOpacity.layers[0]!.transform.base.opacity = 1;
  const reference = async (document: ProjectDocument, name: string): Promise<PixelSummary> => {
    comparison.memory.seed(projectSchema.parse(document));
    await openFixture(page, document);
    await seek(page, document, 30);
    return capture(page, name);
  };
  const exposureReference = await reference(withoutExposure, 'without-exposure');
  const opacityReference = await reference(withoutOpacity, 'without-opacity');
  const full = await reference(animated, 'full');
  expect(full).not.toEqual(exposureReference);
  expect(full).not.toEqual(opacityReference);

  const badge = page.locator('.canvas-stage .preview-comparison-overlay');
  const hold = async (eye: Locator): Promise<void> => {
    await eye.hover();
    await page.mouse.down();
    await expect(eye).toHaveAttribute('aria-pressed', 'true');
  };
  await inspectorTab(page, 'Clip grade');
  const exposure = page.getByRole('button', { name: 'Hold to compare without Exposure', exact: true });
  await hold(exposure);
  await expect(badge).toHaveText('Without Exposure');
  await expect.poll(() => capture(page, 'held-exposure')).toEqual(exposureReference);
  await page.mouse.up();
  await expect(exposure).toHaveAttribute('aria-pressed', 'false');
  await expect(badge).toBeHidden();
  await expect.poll(() => capture(page, 'released-exposure')).toEqual(full);

  // Window blur ends the hold too.
  await hold(exposure);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(exposure).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => capture(page, 'blurred-exposure')).toEqual(full);
  await page.mouse.up();

  // A neutral setting has nothing to compare.
  await expect(page.getByRole('button', { name: 'Hold to compare without Hue', exact: true })).toHaveAttribute(
    'aria-disabled',
    'false',
  );
  await expect(page.getByRole('button', { name: 'Hold to compare without Vibrance', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );

  await inspectorTab(page, 'Track');
  const opacity = page.getByRole('button', { name: 'Hold to compare without Opacity', exact: true });
  await hold(opacity);
  await expect(badge).toHaveText('Without Opacity');
  await expect.poll(() => capture(page, 'held-opacity')).toEqual(opacityReference);
  await page.mouse.up();
  await expect.poll(() => capture(page, 'released-opacity')).toEqual(full);

  // The Original button shares the eye icon.
  const icon = (button: Locator) => button.locator('svg').evaluate((svg) => svg.innerHTML);
  expect(await icon(compareButton(page))).toBe(await icon(opacity));
  await expectPristine(page, comparison, projectSchema.parse(animated));
});

test('a color edit while original saves once, returns the new grade and has a separate Undo', async ({
  page,
  comparison,
}) => {
  await openFixture(page, comparison.single);
  await seek(page, comparison.single, 30);
  const graded = await capture(page, 'before-edit');
  await setBypass(page, true);
  const bypass = await capture(page, 'bypass-before-edit');
  const identity = await pausedIdentity(page);
  comparison.guard.permittedSaves = 1;
  await inspectorTab(page, 'Clip grade');
  await page.getByRole('slider', { name: 'Exposure', exact: true }).fill('1.2');
  await page.evaluate(() => window.pascapLab!.flush());
  await expect(page.getByRole('status', { name: 'Saved on this device', exact: true })).toContainText('Saved locally');
  expect(comparison.memory.saves).toBe(1);
  const saved = comparison.memory.snapshot(comparison.single.id);
  expect(saved).toEqual({
    ...comparison.single,
    revision: comparison.single.revision + 1,
    clips: comparison.single.clips.map((clip) => ({
      ...clip,
      grade: { ...clip.grade, color: { ...clip.grade.color, exposure: 1.2 } },
    })),
  });
  await expectMode(page, true);
  expect(await capture(page, 'bypass-after-edit')).toEqual(bypass);
  expect((await pixelDifference(page, 'bypass-before-edit', 'bypass-after-edit')).maximum).toBe(0);
  await renderingBarrier(page);
  expect(await pausedIdentity(page)).toEqual(identity);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();

  await setBypass(page, false);
  await expectMode(page, false);
  const newGrade = await capture(page, 'after-edit');
  expect(newGrade.checksum).not.toBe(graded.checksum);
  expect((await pixelDifference(page, 'before-edit', 'after-edit')).changed).toBeGreaterThan(1000);
  await setBypass(page, true);
  await expectMode(page, true);
  comparison.guard.permittedSaves = 1;
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.evaluate(() => window.pascapLab!.flush());
  expect(comparison.memory.saves).toBe(2);
  expect(comparison.memory.snapshot(comparison.single.id)).toEqual({
    ...comparison.single,
    revision: saved.revision + 1,
  });
  await expectMode(page, true);
  expect(await capture(page, 'bypass-after-undo')).toEqual(bypass);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
  await setBypass(page, false);
  await expectMode(page, false);
  await capture(page, 'grade-after-undo');
  expect((await pixelDifference(page, 'before-edit', 'grade-after-undo')).maximum).toBe(0);
  expect(comparison.memory.saves).toBe(2);
});

test('original survives seek and timing reload, but clears on project switches and browser reload', async ({
  page,
  comparison,
}) => {
  await openFixture(page, comparison.single);
  await setBypass(page, true);
  await expectMode(page, true);
  await page.getByRole('button', { name: 'Next frame', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.pascapLab!.engine.diagnostics().frame)).toBe(1);
  await expectMode(page, true);
  await seek(page, comparison.single, 30);
  await expectMode(page, true);
  comparison.guard.permittedSaves = 1;
  const out = page.getByRole('textbox', { name: 'Source OUT frame', exact: true });
  await out.fill('96');
  await out.press('Enter');
  await page.waitForFunction(() => {
    const state = window.pascapLab!.engine.diagnostics();
    return state.status === 'paused' && state.duration === 88;
  });
  await page.evaluate(() => window.pascapLab!.flush());
  expect(comparison.memory.saves).toBe(1);
  const trimmed = comparison.memory.snapshot(comparison.single.id);
  expect(trimmed.clips[0]!.sourceOut).toBe(96);
  const state = await page.evaluate(() => window.pascapLab!.engine.diagnostics());
  // Source OUT edits deliberately preview the retained final frame. Comparison
  // persists through that normal editor timing reload, not a fictitious seek.
  expect(state.frame).toBe(calculateLayout(trimmed).clips[0]!.end - 1);
  expect(state.ungraded).toBe(true);
  const sample = sampleTimeline(trimmed, state.frame)[0]!;
  const slot = state.assignedClipIds.indexOf(sample.clipId);
  expect(state.decodedSourceFrames[slot]).toBe(sample.sourceFrame);
  await expectMode(page, true);
  expect(await capture(page, 'after-timing-reload')).toMatchObject({ opaque: true });
  await seek(page, trimmed, 30);
  await expectMode(page, true);

  await openFromPicker(page, comparison.other);
  await expectMode(page, false);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
  await openFromPicker(page, trimmed);
  await expectMode(page, false);
  expect(await page.evaluate(() => window.pascapLab!.project())).toEqual(trimmed);
  await setBypass(page, true);
  await expectMode(page, true);
  await page.reload();
  await page.waitForFunction(() => window.pascapLab?.engine.diagnostics().status === 'paused');
  await expectMode(page, false);
  expect(await page.evaluate(() => window.pascapLab!.project())).toEqual(trimmed);
  expect(comparison.memory.saves).toBe(1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
});

for (const { width, height } of [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
]) {
  test(`comparison fits ${width}×${height} / 270px inspector with a visible native 28px target`, async ({
    page,
    comparison,
  }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() =>
      localStorage.setItem(
        'pascap-workspace-layout',
        JSON.stringify({
          mediaWidth: 300,
          inspectorWidth: 270,
          timelineHeight: 290,
          mediaOpen: false,
          inspectorOpen: true,
        }),
      ),
    );
    await openFixture(page, comparison.single);
    const inspector = page.getByRole('complementary', { name: 'Properties', exact: true });
    await expect(inspector).toBeVisible();
    const divider = page.getByRole('slider', { name: 'Resize Properties panel', exact: true });
    await expect(divider).toHaveAttribute('aria-valuenow', '270');
    const button = compareButton(page);
    await expect(button).toBeInViewport({ ratio: 1 });
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(28);
    expect(box.height).toBeGreaterThanOrEqual(28);
    expect(
      await button.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return hit !== null && element.contains(hit);
      }),
    ).toBe(true);
    await pressPointer(page);
    await expectMode(page, true);
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(
      page.locator('.canvas-stage').getByText('Original · Color and Detail bypassed', { exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const heading = document.querySelector('.preview-heading')!;
          const inspector = document.querySelector('[aria-label="Properties"]')!;
          return (
            document.documentElement.scrollWidth <= innerWidth &&
            heading.scrollWidth <= heading.clientWidth &&
            inspector.scrollWidth <= inspector.clientWidth
          );
        }),
      )
      .toBe(true);
    await releasePointer(page);
    await expectMode(page, false);
    await expectPristine(page, comparison, comparison.single);
  });
}

test('comparison during music playback preserves the real worklet epoch and strict source readiness', async ({
  page,
  comparison,
}) => {
  // Forty seconds of real-time playback plus setup; keep ~3x for uncontrolled hosted runners.
  test.setTimeout(150_000);
  comparison.guard.allowPCM = true;
  await installMusicEvidence(page);
  await observeRealtimeHeadroom(page, test.info());
  await openFixture(page, comparison.playback);
  await observeMusicPlayback(page);
  const duration = calculateLayout(comparison.playback).duration;
  const sourceFrames = Array.from(
    { length: duration },
    (_, frame) => sampleTimeline(comparison.playback, frame)[0]!.sourceFrame,
  );
  await page.evaluate((sourceFrames) => {
    const engine = window.pascapLab!.engine;
    // Observe actual texture uploads: each decoded VideoFrame's timestamp is its
    // source frame. Pass all native GL calls through unchanged.
    engine.capturePixels();
    const initial = engine.diagnostics();
    let uploaded = initial.decodedSourceFrames[initial.assignedClipIds.indexOf('music-comparison-clip')];
    const gl = engine.canvas.getContext('webgl2')!;
    const texImage2D = gl.texImage2D;
    Reflect.set(gl, 'texImage2D', function (this: WebGL2RenderingContext, ...args: unknown[]) {
      const source = args.at(-1);
      if (source instanceof VideoFrame) uploaded = source.timestamp;
      return Reflect.apply(texImage2D, this, args);
    });
    const evidence: PlaybackObservations = {
      notifications: 0,
      gradedDraws: 0,
      ungradedDraws: 0,
      activations: [],
      maximumAVDrift: 0,
      violations: [],
      samples: [],
    };
    window.gradeComparisonPlayback = evidence;
    const button = document.querySelector<HTMLButtonElement>('.preview-comparison-toggle')!;
    // Record each trusted press (original) and release (graded) before the editor handles it.
    const record = (event: Event, ungraded: boolean) => {
      const state = engine.diagnostics();
      evidence.activations.push({
        frame: state.frame,
        timestamp: event.timeStamp,
        detail: 0,
        playing: state.playing,
        status: state.status,
        trusted: event.isTrusted,
        ungraded,
      });
    };
    for (const type of ['pointerdown', 'pointerup', 'keydown', 'keyup'])
      button.addEventListener(
        type,
        (event) => {
          if (event instanceof KeyboardEvent && (event.repeat || (event.key !== ' ' && event.key !== 'Enter'))) return;
          record(event, type.endsWith('down'));
        },
        { capture: true },
      );
    let rendered = window.pascapLab!.engine.diagnostics().renderedFrames;
    window.pascapLab!.engine.subscribe((state) => {
      if (state.status === 'error' && evidence.violations.length < 10) evidence.violations.push(state.message);
      if (state.status === 'playing' && state.playing) {
        evidence.notifications++;
        const music = window.musicStreamEvidence;
        const receipt = music.receipt;
        const output = music.context?.getOutputTimestamp();
        // Independent consumed-sample/output-device clock, never guessed video
        // identities or the engine's own musicDriftFrames alone.
        const samples = receipt && output ? receipt.samples + output.contextTime! * 48_000 - receipt.contextFrame : NaN;
        const audioFrame = Math.floor((receipt?.startFrame ?? NaN) + samples / ((48_000 * 1001) / 30_000) + 1e-7);
        const drift = Math.abs(audioFrame - state.frame);
        evidence.maximumAVDrift = Math.max(evidence.maximumAVDrift, drift);
        if (
          (!Number.isFinite(drift) || drift > 1 || !state.audioClock || Math.abs(state.musicDriftFrames) > 1) &&
          evidence.violations.length < 10
        )
          evidence.violations.push(`Invalid Playing A/V bound at ${state.frame}: ${drift}`);
        const slot = state.assignedClipIds.indexOf('music-comparison-clip');
        // Use the authoritative map, including held slow-motion images.
        if (
          (slot < 0 || uploaded !== sourceFrames[state.frame] || state.decoderCount !== 2) &&
          evidence.violations.length < 10
        )
          evidence.violations.push(`Invalid accepted source at ${state.frame}: ${uploaded}`);
        if (state.renderedFrames > rendered) {
          if (state.ungraded) evidence.ungradedDraws++;
          else evidence.gradedDraws++;
          const activation = evidence.activations.at(-1);
          if (
            activation &&
            !activation.checkpoint &&
            state.ungraded === activation.ungraded &&
            state.frame >= activation.frame + 2
          ) {
            // Retain the actual Playing draw in this task. CI protocol/DOM
            // checks can take several seconds while real output audio advances;
            // a later diagnostics read may correctly observe completion instead.
            activation.checkpoint = {
              state,
              starts: music.starts,
              pauses: music.pauses,
              active: music.active,
              generation: receipt?.generation,
            };
          }
          if (evidence.samples.length < 24)
            evidence.samples.push({
              frame: state.frame,
              requestedFrame: state.requestedFrame,
              sourceFrame: uploaded ?? -1,
              ungraded: state.ungraded,
              generation: receipt?.generation ?? -1,
            });
        }
      }
      rendered = state.renderedFrames;
    });
  }, sourceFrames);
  await page.getByRole('button', { name: 'Play preview', exact: true }).click();
  await page.waitForFunction(() => {
    const state = window.pascapLab!.engine.diagnostics();
    return (
      state.status === 'error' || (state.status === 'playing' && state.frame >= 4 && window.musicStreamEvidence.active)
    );
  });
  const initial = await page.evaluate(() => ({
    state: window.pascapLab!.engine.diagnostics(),
    starts: window.musicStreamEvidence.starts,
    pauses: window.musicStreamEvidence.pauses,
    generation: window.musicStreamEvidence.receipt?.generation,
  }));
  expect(initial.state.playing).toBe(true);
  expect(['playing', 'buffering']).toContain(initial.state.status);
  expect(initial.starts).toBe(1);
  expect(initial.generation).toBeDefined();
  try {
    // Three press/release gestures (six mode changes) fit the 40 s fixture on software rendering.
    for (const gesture of ['pointer', 'Space', 'Enter'] as const) {
      for (const ungraded of [true, false]) {
        if (gesture === 'pointer') {
          if (ungraded) await pressPointer(page);
          else await releasePointer(page);
        } else {
          if (ungraded) await compareButton(page).focus();
          await page.keyboard[ungraded ? 'down' : 'up'](gesture);
        }
        const ready = await page.waitForFunction(
          ({ ungraded, duration }) => {
            const state = window.pascapLab!.engine.diagnostics();
            const activation = window.gradeComparisonPlayback.activations.at(-1);
            const button = document.querySelector<HTMLButtonElement>('.preview-comparison-toggle')!;
            const badge = document.querySelector('.preview-comparison-overlay');
            const modeReady =
              button.getAttribute('aria-pressed') === String(ungraded) &&
              button.textContent === 'Original' &&
              button.tagName === 'BUTTON' &&
              Boolean(badge) === ungraded &&
              state.ungraded === ungraded;
            if (activation?.checkpoint && modeReady) return activation;
            // Completion is only an explicit failure escape, never a substitute
            // for a trusted activation followed by a real Playing draw.
            return state.status === 'error' || (!state.playing && state.frame === duration - 1)
              ? { ...activation, checkpoint: null }
              : null;
          },
          { ungraded, duration },
        );
        const observed = (await ready.jsonValue())!;
        await ready.dispose();
        expect(observed.trusted).toBe(true);
        expect(observed.playing).toBe(true);
        // Native input and the preceding Playing observation are different tasks.
        // Decoder buffering may begin between them; the retained post-activation
        // Playing draw below must still satisfy every source/audio/epoch bound.
        expect(['playing', 'buffering']).toContain(observed.status);
        expect(observed.ungraded).toBe(ungraded);
        expect(observed.frame).toBeLessThan(duration - 1);
        expect(
          observed.checkpoint,
          'Each native activation must produce a Playing draw before completion.',
        ).toBeTruthy();
        const checkpoint = observed.checkpoint!;
        expect(checkpoint.state.status, checkpoint.state.message).toBe('playing');
        expect(checkpoint.state.playing).toBe(true);
        expect(checkpoint.state.frame).toBeGreaterThanOrEqual(observed.frame! + 2);
        expect(checkpoint.state.frame).toBeLessThan(duration - 1);
        expect(checkpoint.state.ungraded).toBe(ungraded);
        expect(checkpoint.starts).toBe(initial.starts);
        expect(checkpoint.pauses).toBe(initial.pauses);
        expect(checkpoint.active).toBe(true);
        expect(checkpoint.generation).toBe(initial.generation);
      }
    }
    // Buffering itself is permitted: software-renderer stall counts are not a
    // correctness gate. Actual accepted source frames and the audio epoch are.
    await page.waitForFunction(
      (duration) => {
        const state = window.pascapLab!.engine.diagnostics();
        return (
          state.status === 'error' || (!state.playing && state.status === 'paused' && state.frame === duration - 1)
        );
      },
      duration,
      { timeout: 90_000 },
    );
    const result = await page.evaluate(() => ({
      state: window.pascapLab!.engine.diagnostics(),
      observations: window.gradeComparisonPlayback,
      starts: window.musicStreamEvidence.starts,
      underruns: window.musicStreamEvidence.underruns,
      largestRange: window.musicStreamEvidence.largestRange,
    }));
    expect(result.state.status, result.state.message).toBe('paused');
    expect(result.state.frame).toBe(duration - 1);
    expect(result.state.decodedSourceFrames[result.state.assignedClipIds.indexOf('music-comparison-clip')]).toBe(
      sourceFrames[duration - 1],
    );
    expect(result.observations.violations).toEqual([]);
    expect(result.observations.activations).toHaveLength(6);
    expect(result.observations.notifications).toBeGreaterThan(2);
    expect(result.observations.gradedDraws).toBeGreaterThan(0);
    expect(result.observations.ungradedDraws).toBeGreaterThan(0);
    expect(result.observations.maximumAVDrift).toBeLessThanOrEqual(1);
    expect(result.starts).toBe(1);
    expect(result.underruns).toBe(0);
    expect(result.largestRange).toBeLessThanOrEqual(65_536);
    expect(comparison.guard.pcmReads).toBeGreaterThan(0);
    await expectMode(page, false);
    await expectPristine(page, comparison, comparison.playback);
  } finally {
    await test.info().attach('grade-comparison-music', {
      body: JSON.stringify(
        await page.evaluate(() => ({
          state: window.pascapLab!.engine.diagnostics(),
          observations: window.gradeComparisonPlayback,
          starts: window.musicStreamEvidence.starts,
          pauses: window.musicStreamEvidence.pauses,
          underruns: window.musicStreamEvidence.underruns,
          receipt: window.musicStreamEvidence.receipt,
          receipts: window.musicStreamEvidence.samples,
          playback: window.musicStreamEvidence.playback,
          queueEvents: window.musicStreamEvidence.queueEvents,
          rangeTimings: window.musicStreamEvidence.rangeTimings,
          largestRange: window.musicStreamEvidence.largestRange,
        })),
        null,
        2,
      ),
      contentType: 'application/json',
    });
  }
});
