import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { createAdjustment } from '../../src/shared/grade.js';
import { createClip, createProject, type ProjectDocument } from '../../src/shared/model.js';
import {
  adjustmentFrom0,
  expandedInspectorPreferences,
  gradePoint,
  inspectorTab,
  isRead,
  serviceOperation,
} from './editor-helpers.js';
import { memoryProjects, type MemoryProjects } from './memory-projects.js';

let memory: MemoryProjects;
let unexpected: string[];
async function current(page: Page): Promise<ProjectDocument> {
  return page.evaluate(() => window.pascapLab!.project()!);
}
test.beforeEach(async ({ page, request }) => {
  unexpected = [];
  const { assets } = await serviceOperation(request, 'list_recordings', {});
  const asset = assets.find((item) => item.name === 'pattern-a.mp4' && item.status === 'ready');
  expect(asset?.sourcePath).toBe(path.resolve('.pascap/browser-tests/synthetic-sources/pattern-a.mp4'));
  if (!asset) throw new Error('Prepared synthetic video required.');
  await page.route('**/api/**', async (route) => {
    if (isRead(route.request())) return route.continue();
    unexpected.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    await route.abort('blockedbyclient');
  });
  const document = createProject('advanced-memory', 'Advanced color · memory only');
  document.media.videoIds = [asset.id];
  document.clips = [createClip('one', asset.id, 0, 120)];
  document.adjustments = [adjustmentFrom0(120)];
  memory = await memoryProjects(page, document);
  await expandedInspectorPreferences(page);
  await page.goto(`/?project=${document.id}`);
  await inspectorTab(page, 'Adjustment');
  await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toBeEnabled();
});
test.afterEach(() => expect(unexpected).toEqual([]));
const openSection = (page: Page, title: 'HSL ranges' | 'Color curves') =>
  page.getByRole('button', { name: `${title} section`, exact: true }).click();

test('static HSL exact entry, invalid drafts, keyboard, range reset and Undo', async ({ page }) => {
  await expect(page.getByRole('radiogroup', { name: 'HSL range' })).toBeHidden();
  await expect(page.getByRole('slider', { name: 'Exposure', exact: true })).toBeVisible();
  await openSection(page, 'HSL ranges');
  // Each HSL slider track follows the selected range's own hue (cyan's center is 180°).
  const track = (name: string) =>
    page
      .getByRole('slider', { name, exact: true })
      .locator('..')
      .evaluate((element) => (element as HTMLElement).style.getPropertyValue('--value-track'));
  expect(await track('HSL hue')).toContain('hsl(-30 ');
  const ranges = page.getByRole('radiogroup', { name: 'HSL range' });
  await expect(ranges.getByRole('radio')).toHaveCount(8);
  await expect(ranges.getByRole('radio', { name: 'red', exact: true })).toBeChecked();
  await ranges.getByRole('radio', { name: 'green', exact: true }).click();
  await ranges.getByRole('radio', { name: 'green', exact: true }).press('ArrowRight');
  const cyan = ranges.getByRole('radio', { name: 'cyan', exact: true });
  await expect(cyan).toBeChecked();
  await expect(cyan).toBeFocused();
  await expect(cyan).toHaveAttribute('title', 'Cyan range');
  await expect(ranges.getByRole('radio', { name: 'green', exact: true })).not.toBeChecked();
  expect(await track('HSL hue')).toContain('hsl(150 ');
  expect(await track('HSL saturation')).toContain('hsl(180 90% 50%)');
  expect(await track('HSL lightness')).toContain('hsl(180 70% 88%)');
  const field = page.getByRole('spinbutton', { name: 'HSL hue', exact: true });
  await field.fill('12.3456789');
  await field.press('Enter');
  await expect.poll(async () => (await current(page)).adjustments[0]!.color.hsl.cyan.hue).toBe(12.3456789);
  await field.fill('31');
  await field.press('Enter');
  await expect(field).toHaveValue('31');
  expect((await current(page)).adjustments[0]!.color.hsl.cyan.hue).toBe(12.3456789);
  await field.press('Escape');
  await expect(field).toHaveValue('12.3456789');
  await page.getByRole('button', { name: 'Reset cyan HSL range', exact: true }).click();
  await expect.poll(async () => (await current(page)).adjustments[0]!.color.hsl.cyan.hue).toBe(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(field).toHaveValue('12.3456789');
  await page.getByRole('slider', { name: 'HSL saturation', exact: true }).press('ArrowRight');
  await expect.poll(async () => (await current(page)).adjustments[0]!.color.hsl.cyan.saturation).toBe(0.01);
});

test('curve endpoints, exact collisions, nonmonotonic values, maximum points and reset', async ({ page }) => {
  await openSection(page, 'Color curves');
  const input = page.getByRole('spinbutton', { name: 'Color curve input', exact: true });
  const output = page.getByRole('spinbutton', { name: 'Color curve output', exact: true });
  await expect(input).toBeDisabled();
  await output.fill('0.8');
  await output.press('Enter');
  await page.getByRole('button', { name: 'Add color curve control node', exact: true }).click();
  await expect(input).toHaveValue('0.25');
  await output.fill('0.123456789');
  await output.press('Enter');
  await input.fill('1');
  await input.press('Enter');
  await expect(input).toHaveValue('1');
  expect((await current(page)).adjustments[0]!.color.curves.master[1]!.x).toBe(0.25);
  await input.press('Escape');
  for (let i = 4; i < 16; i++)
    await page.getByRole('button', { name: 'Add color curve control node', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add color curve control node', exact: true })).toBeDisabled();
  expect((await current(page)).adjustments[0]!.color.curves.master).toHaveLength(16);
  await page.getByRole('button', { name: 'Reset master curve', exact: true }).click();
  await expect
    .poll(async () => (await current(page)).adjustments[0]!.color.curves.master)
    .toEqual([
      { x: 0, y: 0 },
      { x: 0.5, y: 0.5 },
      { x: 1, y: 1 },
    ]);
});

test('all four curves share one graph and the channel swatches choose the editable curve', async ({ page }) => {
  await openSection(page, 'Color curves');
  const channels = page.getByRole('radiogroup', { name: 'Color curve channel' });
  const plot = page.locator('.color-curve-plot');
  const timecode = await page.getByRole('button', { name: 'Go to timecode' }).textContent();
  await expect(channels.getByRole('radio', { name: 'master', exact: true })).toBeChecked();
  await expect(plot.locator('path.color-curve-other')).toHaveCount(3);
  await channels.getByRole('radio', { name: 'red', exact: true }).click();
  await expect(plot.locator('path.color-curve-selected')).toHaveAttribute('data-channel', 'red');
  await expect(plot.locator('path.color-curve-other[data-channel="master"]')).toHaveCount(1);
  const output = page.getByRole('spinbutton', { name: 'Color curve output', exact: true });
  await output.fill('0.2');
  await output.press('Enter');
  await expect.poll(async () => (await current(page)).adjustments[0]!.color.curves.red[0]!.y).toBe(0.2);
  expect((await current(page)).adjustments[0]!.color.curves.master[0]!.y).toBe(0);
  const red = await plot.locator('path.color-curve-selected').getAttribute('d');
  await channels.getByRole('radio', { name: 'red', exact: true }).press('ArrowRight');
  const green = channels.getByRole('radio', { name: 'green', exact: true });
  await expect(green).toBeChecked();
  await expect(green).toBeFocused();
  // The edited red curve stays drawn, without nodes, while green is editable.
  await expect(plot.locator('path.color-curve-other[data-channel="red"]')).toHaveAttribute('d', red!);
  await expect(plot.getByRole('button', { name: /^Color curve control node/ })).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Reset green curve', exact: true })).toBeVisible();
  await green.press('End');
  await expect(channels.getByRole('radio', { name: 'blue', exact: true })).toBeChecked();
  await channels.getByRole('radio', { name: 'blue', exact: true }).press('ArrowRight');
  await expect(channels.getByRole('radio', { name: 'master', exact: true })).toBeFocused();
  // Swatch arrows never step the playhead.
  await expect(page.getByRole('button', { name: 'Go to timecode' })).toHaveText(timecode!);
});

test('releasing a curve drag far outside the plot commits a node clamped between its neighbors', async ({ page }) => {
  await openSection(page, 'Color curves');
  await page.getByRole('button', { name: 'Add color curve control node', exact: true }).click();
  await expect.poll(() => memory.saves).toBe(1);
  const box = (await page.getByRole('button', { name: 'Color curve control node 2', exact: true }).boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 600, y + 600, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => memory.saves).toBe(2);
  const [, node] = (await current(page)).adjustments[0]!.color.curves.master;
  expect(node!.x).toBeGreaterThan(0.49);
  expect(node!.x).toBeLessThan(0.5);
  expect(node!.y).toBe(0);
});

test('captured curve drafts cancel, stay inside the plot between neighbors and commit once with Undo', async ({
  page,
}) => {
  await openSection(page, 'Color curves');
  await page.getByRole('button', { name: 'Add color curve control node', exact: true }).click();
  await expect.poll(() => memory.saves).toBe(1);
  const original = (await current(page)).adjustments[0]!.color.curves.master;
  const point = page.getByRole('button', { name: 'Color curve control node 2', exact: true });
  const box = await point.boundingBox();
  if (!box) throw new Error('Curve point not visible.');
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 15, y - 15);
  expect(memory.saves).toBe(1);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect((await current(page)).adjustments[0]!.color.curves.master).toEqual(original);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y - 10);
  await page.mouse.move(x + 400, y - 400);
  const plot = (await page.locator('.color-curve-plot').boundingBox())!;
  const dragged = (await point.boundingBox())!;
  expect(dragged.x + dragged.width / 2).toBeLessThanOrEqual(plot.x + plot.width + 0.5);
  expect(dragged.y + dragged.height / 2).toBeGreaterThanOrEqual(plot.y - 0.5);
  await expect(page.locator('.color-curve-plot')).not.toHaveClass(/invalid/);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect((await current(page)).adjustments[0]!.color.curves.master).toEqual(original);
  expect(memory.saves).toBe(1);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 15, y - 15);
  await page.mouse.up();
  await expect.poll(() => memory.saves).toBe(2);
  expect((await current(page)).adjustments[0]!.color.curves.master).not.toEqual(original);
  await point.focus();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await current(page)).adjustments[0]!.color.curves.master).toEqual(original);
  await expect(point).toBeFocused();
});

test('scalar keys do not disable static HSL or curves and Reset keys preserves their adjustment base', async ({
  page,
}) => {
  const document = memory.snapshot();
  document.adjustments[0]!.keyframes = [gradePoint(0, { exposure: 0.4 })];
  document.adjustments[0]!.color.hsl.red.hue = 7;
  document.adjustments[0]!.color.curves.master[0]!.y = 0.05;
  memory.seed(document);
  await page.reload();
  await inspectorTab(page, 'Adjustment');
  await openSection(page, 'HSL ranges');
  await expect(page.getByRole('slider', { name: 'HSL hue', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Reset color', exact: true }).click();
  await expect.poll(async () => (await current(page)).adjustments[0]!.keyframes[0]!.values.exposure).toBe(0);
  expect((await current(page)).adjustments[0]!.color.hsl.red.hue).toBe(7);
  expect((await current(page)).adjustments[0]!.color.curves.master[0]!.y).toBe(0.05);
});

test('curve drags preview and restore the playhead of a trimmed later clip and of a later adjustment', async ({
  page,
}) => {
  const document = memory.snapshot();
  const [clip] = document.clips;
  document.clips = [clip!, { ...createClip('two', clip!.mediaId, 30, 90), start: 120 }];
  document.layers[0]!.transitions = [{ leftId: 'one', rightId: 'two', type: 'cut', duration: 0 }];
  document.adjustments = [adjustmentFrom0(120), createAdjustment('later', 120, 60)];
  memory.seed(document);
  await page.reload();
  await page.waitForFunction(() => window.pascapLab?.engine.diagnostics().status === 'paused');
  await page.locator('[data-clip-id="two"] .timeline-clip-body').press('Enter');
  await expect(page.locator('[data-clip-id="two"]')).toHaveClass(/\bselected\b/);
  // Clip two shows source frame 60 at project frame 150, 30 frames into the later adjustment.
  await page.evaluate(() => window.pascapLab!.engine.seek(150));
  const diagnostics = () => page.evaluate(() => window.pascapLab!.engine.diagnostics());
  await expect.poll(diagnostics).toMatchObject({ status: 'paused', frame: 150 });
  const drag = async (commit: boolean): Promise<void> => {
    const node = page.getByRole('button', { name: 'Color curve control node 2', exact: true });
    await node.scrollIntoViewIfNeeded();
    const box = (await node.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 20, { steps: 3 });
    await expect(page.locator('.color-curve-editor')).toHaveAttribute('data-dirty', 'true');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await diagnostics()).toMatchObject({ frame: 150, requestedFrame: 150 });
    if (!commit) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect.poll(diagnostics).toMatchObject({ status: 'paused', frame: 150, requestedFrame: 150 });
  };
  await inspectorTab(page, 'Clip grade');
  await expect(page.locator('[data-clip-id="two"]')).toHaveClass(/\bselected\b/);
  await openSection(page, 'Color curves');
  const saves = memory.saves;
  await drag(false);
  expect(memory.saves).toBe(saves);
  await drag(true);
  await expect.poll(async () => (await current(page)).clips[1]!.grade.color.curves.master[1]!.y).toBeGreaterThan(0.5);
  await inspectorTab(page, 'Adjustment');
  await expect(page.locator('[data-adjustment-id="later"]')).toHaveClass(/\bselected\b/);
  await drag(true);
  await expect.poll(async () => (await current(page)).adjustments[1]!.color.curves.master[1]!.y).toBeGreaterThan(0.5);
  expect((await current(page)).adjustments[0]!.color.curves.master[1]!.y).toBe(0.5);
});

for (const cancellation of ['pointercancel', 'lostcapture', 'windowblur'] as const) {
  test(`curve ${cancellation} restores captured points without a draft save`, async ({ page }) => {
    await openSection(page, 'Color curves');
    await page.getByRole('button', { name: 'Add color curve control node', exact: true }).click();
    await expect.poll(() => memory.saves).toBe(1);
    const original = (await current(page)).adjustments[0]!.color.curves.master;
    const point = page.getByRole('button', { name: 'Color curve control node 2', exact: true });
    const box = await point.boundingBox();
    if (!box) throw new Error('Visible point required.');
    await point.evaluate((element) =>
      element.addEventListener(
        'pointerdown',
        (event) => {
          element.setAttribute('data-test-pointer', String((event as PointerEvent).pointerId));
        },
        { once: true },
      ),
    );
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 - 15);
    if (cancellation === 'windowblur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else if (cancellation === 'lostcapture')
      await point.evaluate((element) =>
        element.releasePointerCapture(Number(element.getAttribute('data-test-pointer'))),
      );
    else await point.dispatchEvent('pointercancel');
    await page.mouse.up();
    expect((await current(page)).adjustments[0]!.color.curves.master).toEqual(original);
    expect(memory.saves).toBe(1);
    await expect(page.getByRole('button', { name: 'Add color curve control node', exact: true })).toBeEnabled();
  });
}

test('advanced adjustment settings stay with the adjustment; selecting a clip shows its grade without an old invalid draft', async ({
  page,
}) => {
  const document = memory.snapshot();
  const second = { ...createClip('two', document.clips[0]!.mediaId, 0, 120), start: 120 };
  document.clips.push(second);
  document.layers[0]!.transitions = [{ leftId: 'one', rightId: 'two', type: 'cut', duration: 0 }];
  document.adjustments = [adjustmentFrom0(240)];
  memory.seed(document);
  await page.reload();
  await inspectorTab(page, 'Adjustment');
  await openSection(page, 'HSL ranges');
  await openSection(page, 'Color curves');
  const ranges = page.getByRole('radiogroup', { name: 'HSL range' });
  const channels = page.getByRole('radiogroup', { name: 'Color curve channel' });
  await ranges.getByRole('radio', { name: 'blue', exact: true }).click();
  await channels.getByRole('radio', { name: 'green', exact: true }).click();
  const field = page.getByRole('spinbutton', { name: 'HSL hue', exact: true });
  await field.fill('7.123456789');
  await field.press('Enter');
  await field.fill('31');
  await field.press('Enter');
  await page.locator('[data-clip-id="two"] .timeline-clip-body').click();
  await expect(page.locator('#inspector-pane .color-target > span')).toHaveText(/ · this clip only$/);
  // Grading clip after clip keeps the chosen range and curve channel.
  await expect(ranges.getByRole('radio', { name: 'blue', exact: true })).toBeChecked();
  await expect(channels.getByRole('radio', { name: 'green', exact: true })).toBeChecked();
  await expect(field).toHaveValue('0');
  await expect(field).toBeEnabled();
  await field.fill('-4.23456789');
  await field.press('Enter');
  const changed = await current(page);
  expect(changed.adjustments[0]!.color.hsl.blue.hue).toBe(7.123456789);
  expect(changed.clips[1]!.grade.color.hsl.blue.hue).toBe(-4.23456789);
  expect(changed.clips[0]).toEqual(document.clips[0]);
});
