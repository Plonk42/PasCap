import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { applyCommand } from '../../src/shared/commands.js';
import { colorAtIntensity, colorPreset } from '../../src/shared/color-presets.js';
import type { SavedColorLook } from '../../src/shared/color-looks.js';
import type { ColorSettings } from '../../src/shared/color.js';
import { gradeColorAt } from '../../src/shared/grade.js';
import { createClip, createProject, projectSchema, type ProjectDocument } from '../../src/shared/model.js';
import { calculateLayout } from '../../src/shared/timeline.js';
import {
  adjustmentFrom0,
  expandedInspectorPreferences,
  gradePoint,
  inspectorTab,
  serviceOperation,
} from './editor-helpers.js';
import { memoryProjects, type MemoryProjects } from './memory-projects.js';
import { mockService } from './service-mock.js';

let memory: MemoryProjects;
let unexpected: string[];
let savedLooks: SavedColorLook[];

test.beforeEach(async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { assets } = await serviceOperation(request, 'list_recordings', {});
  const asset = assets.find((item) => item.name === 'pattern-a.mp4' && item.status === 'ready' && item.prepared);
  if (!asset || asset.sourcePath !== path.resolve('.pascap/browser-tests/synthetic-sources/pattern-a.mp4'))
    throw new Error('Live preview tests require the prepared synthetic pattern; no real-media work.');
  savedLooks = [];
  unexpected = await mockService(page, {
    recordings: [asset],
    reads: { list_color_looks: () => ({ looks: savedLooks }) },
    handle: async (route, pathname) => {
      if (pathname === '/api/ops/save_color_look') {
        const input = route.request().postDataJSON() as { name: string; color: ColorSettings };
        const look = { id: `look-${savedLooks.length + 1}`, ...input };
        savedLooks = [...savedLooks, look];
        await route.fulfill({ json: { look } });
        return true;
      }
      if (pathname === '/api/ops/rename_color_look') {
        const input = route.request().postDataJSON() as { id: string; name: string };
        const look = savedLooks.find((item) => item.id === input.id);
        if (!look) return false;
        const renamed = { ...look, name: input.name };
        savedLooks = savedLooks.map((item) => (item.id === renamed.id ? renamed : item));
        await route.fulfill({ json: { look: renamed } });
        return true;
      }
      if (pathname === '/api/ops/delete_color_look') {
        const input = route.request().postDataJSON() as { id: string };
        savedLooks = savedLooks.filter((item) => item.id !== input.id);
        await route.fulfill({ json: { id: input.id } });
        return true;
      }
      return false;
    },
  });
  let document = createProject('color-live-memory', 'Color live preview · memory-only');
  document.media.videoIds = [asset.id];
  document = applyCommand(document, { type: 'insert', clip: createClip('first', asset.id, 0, 40), index: 0 });
  document = applyCommand(document, { type: 'insert', clip: createClip('second', asset.id, 40, 80), index: 1 });
  document.adjustments = [adjustmentFrom0(80)];
  memory = await memoryProjects(page, document);
  await expandedInspectorPreferences(page);
  await page.goto(`/?project=${document.id}`);
  await expect.poll(() => page.evaluate(() => window.pascapLab?.engine.diagnostics().status)).toBe('paused');
});

test.afterEach(() => {
  expect(unexpected).toEqual([]);
});

async function current(page: Page): Promise<ProjectDocument> {
  return projectSchema.parse(await page.evaluate(() => window.pascapLab!.project()));
}

async function checksum(page: Page): Promise<number> {
  return page.evaluate(() => {
    const bytes = window.pascapLab!.engine.capturePixels();
    let sum = 2_166_136_261;
    for (let index = 0; index < bytes.length; index++) sum = Math.imul(sum ^ bytes[index]!, 16_777_619) >>> 0;
    return sum;
  });
}

async function dragSlider(page: Page, name: string, fraction: number) {
  const slider = page.getByRole('slider', { name, exact: true });
  await slider.scrollIntoViewIfNeeded();
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2, { steps: 4 });
  return slider;
}

test('a Color slider drag previews the value without a document, history or save change, and Escape restores it', async ({
  page,
}) => {
  await page.evaluate(() => window.pascapLab!.engine.seek(10));
  await inspectorTab(page, 'Adjustment');
  const before = await current(page);
  const graded = await checksum(page);
  await dragSlider(page, 'Exposure', 0.9);
  await expect.poll(() => checksum(page)).not.toBe(graded);
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => checksum(page)).toBe(graded);
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('releasing the drag commits one Undo step and the preview stays on the committed value', async ({ page }) => {
  await page.evaluate(() => window.pascapLab!.engine.seek(10));
  await inspectorTab(page, 'Adjustment');
  const before = await current(page);
  const graded = await checksum(page);
  await dragSlider(page, 'Exposure', 0.9);
  await expect.poll(() => checksum(page)).not.toBe(graded);
  const previewed = await checksum(page);
  await page.mouse.up();
  const after = await current(page);
  expect(after.adjustments[0]!.color.exposure).toBeGreaterThan(0);
  expect(after.adjustments[0]!.keyframes).toEqual(before.adjustments[0]!.keyframes);
  expect(after.clips).toEqual(before.clips);
  await expect.poll(() => checksum(page)).toBe(previewed);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await current(page)).toEqual(before);
  await expect.poll(() => checksum(page)).toBe(graded);
});

test('an adjustment preset previews and cancels without saving, then applies at its intensity in one Undo step', async ({
  page,
}) => {
  await page.evaluate(() => window.pascapLab!.engine.seek(10));
  await inspectorTab(page, 'Adjustment');
  const before = await current(page);
  const graded = await checksum(page);
  const open = page.locator('summary[aria-label="Color looks"]');

  await open.click();
  await page.getByRole('radio', { name: 'Bright alpine', exact: true }).check();
  await expect.poll(() => checksum(page)).not.toBe(graded);
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect.poll(() => checksum(page)).toBe(graded);
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(0);

  await open.click();
  await page.getByRole('radio', { name: 'Bright alpine', exact: true }).check();
  const intensity = await dragSlider(page, 'Look intensity', 0.42);
  await page.mouse.up();
  const percent = Number(await intensity.inputValue());
  expect(percent).toBeGreaterThan(0);
  expect(percent).toBeLessThan(100);
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(0);
  await page.getByRole('button', { name: 'Apply', exact: true }).click();

  const after = await current(page);
  expect(after.adjustments[0]!.color).toEqual(colorAtIntensity(colorPreset('bright-alpine').color, percent / 100));
  expect(after.adjustments[0]!.keyframes).toEqual(before.adjustments[0]!.keyframes);
  expect(after.clips).toEqual(before.clips);
  await expect.poll(() => memory.saves).toBe(1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await current(page)).toEqual(before);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('a saved look applies to a clip grade at intensity and preserves its keyframes', async ({ page }) => {
  const document = await current(page);
  document.clips[0]!.grade.keyframes = [gradePoint(10, { exposure: 0.25 })];
  memory.seed(document);
  savedLooks = [{ id: 'look-saved', name: 'Mountain light', color: colorPreset('bright-alpine').color }];
  await page.reload();
  await expect.poll(() => page.evaluate(() => window.pascapLab?.engine.diagnostics().status)).toBe('paused');
  await page.evaluate(() => window.pascapLab!.engine.seek(10));
  await inspectorTab(page, 'Clip grade');
  const before = await current(page);
  const open = page.locator('summary[aria-label="Color looks"]');
  await open.click();
  await page.getByRole('radio', { name: 'Mountain light', exact: true }).check();
  const intensity = await dragSlider(page, 'Look intensity', 0.42);
  await page.mouse.up();
  const percent = Number(await intensity.inputValue());
  expect(percent).toBeGreaterThan(0);
  expect(percent).toBeLessThan(100);
  expect(await current(page)).toEqual(before);
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  const after = await current(page);
  expect(after.clips[0]!.grade.color).toEqual(colorAtIntensity(savedLooks[0]!.color, percent / 100));
  expect(after.clips[0]!.grade.keyframes).toEqual(before.clips[0]!.grade.keyframes);
  await expect.poll(() => memory.saves).toBe(1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await current(page)).toEqual(before);
});

test('saving, renaming and deleting a look only changes the local look registry', async ({ page }) => {
  const document = await current(page);
  document.clips[0]!.grade.keyframes = [gradePoint(10, { exposure: 0.4 })];
  memory.seed(document);
  await page.reload();
  await expect.poll(() => page.evaluate(() => window.pascapLab?.engine.diagnostics().status)).toBe('paused');
  await page.evaluate(() => window.pascapLab!.engine.seek(10));
  await inspectorTab(page, 'Clip grade');
  const before = await current(page);
  await page.locator('summary[aria-label="Color looks"]').click();
  await page.getByLabel('Save current Color as a look').fill('Mountain light');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect(savedLooks).toHaveLength(1);
  expect(savedLooks[0]!.color).toEqual(gradeColorAt(before.clips[0]!.grade, 10));
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(0);

  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByLabel('Look name').fill('Evening mountain');
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  expect(savedLooks[0]!.name).toBe('Evening mountain');
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  expect(savedLooks).toEqual([]);
  expect(await current(page)).toEqual(before);
  expect(memory.saves).toBe(0);
});

test('a locked animated slider neither previews nor creates a keyframe', async ({ page }) => {
  const document = await current(page);
  document.adjustments[0]!.keyframes = [gradePoint(30, { exposure: 0 })];
  memory.seed(document);
  await page.reload();
  await expect.poll(() => page.evaluate(() => window.pascapLab?.engine.diagnostics().status)).toBe('paused');
  await page.evaluate(() => window.pascapLab!.engine.seek(10));
  await inspectorTab(page, 'Adjustment');
  const graded = await checksum(page);
  const slider = page.getByRole('slider', { name: 'Exposure', exact: true });
  await expect(slider).toBeDisabled();
  // Below the Color group: without scrolling, the click would land on the timeline underneath the Properties panel.
  await slider.scrollIntoViewIfNeeded();
  const box = (await slider.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
  expect(await checksum(page)).toBe(graded);
  expect(await current(page)).toEqual(document);
  expect(memory.saves).toBe(0);
});

test('Color has no scope hint; the clip menu moves a clip to its own track in one Undo step', async ({ page }) => {
  await inspectorTab(page, 'Track');
  const before = await current(page);
  await expect(page.getByText('Grades all', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Move clip to its own track', exact: true })).toHaveCount(0);

  await page.locator('[data-clip-id="first"]').click({ button: 'right' });
  await page.getByRole('button', { name: 'Move selected clip to a new track', exact: true }).click();
  const moved = await current(page);
  expect(moved.layers).toHaveLength(2);
  const layout = calculateLayout(moved);
  const first = layout.clips.find((item) => item.clip.id === 'first')!;
  expect(first.clip.layerId).toBe(moved.layers[1]!.id);
  expect(first.start).toBe(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await current(page)).toEqual(before);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();

  await page.locator('[data-clip-id="second"]').click({ button: 'right' });
  const item = page.getByRole('button', { name: 'Move selected clip to a new track', exact: true });
  await expect(item).toBeVisible();
  await item.click();
  const again = await current(page);
  expect(again.layers).toHaveLength(2);
  expect(again.clips.find((clip) => clip.id === 'second')!.layerId).toBe(again.layers[1]!.id);
  expect(memory.saves).toBeLessThanOrEqual(2);
});
