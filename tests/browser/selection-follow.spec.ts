import { expect, test, type Locator, type Page } from '@playwright/test';
import { createAdjustment } from '../../src/shared/grade.js';
import { createClip, createLayer, createProject } from '../../src/shared/model.js';
import { serviceOperation } from './editor-helpers.js';
import { memoryProjects } from './memory-projects.js';

const clip = (page: Page, id: string): Locator => page.locator(`[data-clip-id="${id}"] .timeline-clip-body`);
const adjustment = (page: Page, id: string): Locator =>
  page.locator(`.adjustment-item[data-adjustment-id="${id}"] .adjustment-body`);

/** The clips and adjustments shown as selected, sorted. */
const selected = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('.timeline-clip-body[aria-pressed="true"], .adjustment-body[aria-pressed="true"]')]
      .map((body) => {
        const item = body.closest<HTMLElement>('[data-clip-id], [data-adjustment-id]')!;
        return item.dataset.clipId ?? item.dataset.adjustmentId!;
      })
      .sort(),
  );

const frame = (page: Page): Promise<number> => page.evaluate(() => window.pascapLab!.engine.diagnostics().frame);

/** Moves the playhead without the editor, so the selection stays where a test put it. */
async function enginePlayhead(page: Page, position: number): Promise<void> {
  await page.evaluate((target) => window.pascapLab!.engine.seek(target), position);
  await expect.poll(() => frame(page)).toBe(position);
}

async function rulerX(page: Page, position: number): Promise<{ x: number; y: number }> {
  const surface = page.locator('.timeline-surface');
  const box = (await page.locator('.timeline-ruler').boundingBox())!;
  const scale = Number(await surface.getAttribute('data-pixels-per-frame'));
  const leading = Number(await surface.getAttribute('data-leading'));
  return { x: box.x + leading + position * scale, y: box.y + box.height - 6 };
}

/** Clicks the time ruler at a frame; Alt keeps it off the snap points. */
async function clickRuler(page: Page, position: number): Promise<void> {
  const { x, y } = await rulerX(page, position);
  await page.keyboard.down('Alt');
  await page.mouse.click(x, y);
  await page.keyboard.up('Alt');
  await expect.poll(() => frame(page)).toBe(position);
}

/** Track 1 holds a (0–30) and b (50–80), Track 2 holds c (10–25); adjustments x (5–15) and y (55–70). */
test.beforeEach(async ({ page, request }) => {
  const { assets } = await serviceOperation(request, 'list_recordings', {});
  const [first, second] = ['pattern-a.mp4', 'pattern-b.mp4'].map(
    (name) => assets.find((asset) => asset.name === name && asset.status === 'ready')!.id,
  );
  const document = createProject('selection-follow', 'Selection follows the playhead · memory only');
  document.media.videoIds = [first!, second!];
  document.layers[0]!.ripple = false;
  document.layers.push(createLayer('upper', 'Track 2', false));
  document.clips = [
    createClip('a', first!, 0, 30),
    { ...createClip('b', first!, 30, 60), start: 50 },
    { ...createClip('c', second!, 0, 15, 'upper'), start: 10 },
  ];
  document.layers[0]!.transitions = [{ leftId: 'a', rightId: 'b', type: 'cut', duration: 0 }];
  document.adjustments = [createAdjustment('x', 5, 10), createAdjustment('y', 55, 15)];
  await memoryProjects(page, document);
  await page.goto(`/?project=${document.id}`);
  await page.waitForFunction(() => window.pascapLab?.engine.diagnostics().status === 'paused');
  await page.getByRole('slider', { name: 'Timeline zoom' }).fill('180');
});

test('one selected clip follows a settled playhead on its own track; a gap clears it until a clip returns', async ({
  page,
}) => {
  await clip(page, 'a').press('Enter');
  expect(await selected(page)).toEqual(['a']);

  await clickRuler(page, 60);
  await expect.poll(() => selected(page)).toEqual(['b']);
  await page.locator('.timeline-panel').focus();
  await page.keyboard.press('Home');
  await expect.poll(() => selected(page)).toEqual(['a']);
  // Frame 20 is also inside c on Track 2: a playhead move never changes track.
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => frame(page)).toBe(10);
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => frame(page)).toBe(20);
  expect(await selected(page)).toEqual(['a']);

  await clickRuler(page, 40);
  await expect.poll(() => selected(page)).toEqual([]);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => frame(page)).toBe(41);
  expect(await selected(page)).toEqual([]);
  await clickRuler(page, 52);
  await expect.poll(() => selected(page)).toEqual(['b']);
});

test('scrubbing changes nothing until the pointer is released, even held still', async ({ page }) => {
  await clip(page, 'a').press('Enter');
  const handle = (await page.getByRole('button', { name: 'Drag playhead', exact: true }).boundingBox())!;
  const target = await rulerX(page, 60);
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x, handle.y + handle.height / 2, { steps: 6 });
  // Held still, the preview settles on the exact frame.
  await expect
    .poll(() => page.evaluate(() => window.pascapLab!.engine.diagnostics()))
    .toMatchObject({ status: 'paused', frame: 60 });
  expect(await selected(page)).toEqual(['a']);
  await page.mouse.up();
  await expect.poll(() => selected(page)).toEqual(['b']);
});

test('pausing or reaching the end settles the playhead', async ({ page }) => {
  await clip(page, 'a').press('Enter');
  await enginePlayhead(page, 70);
  await page.locator('.timeline-panel').focus();
  await page.keyboard.press('Space');
  await expect.poll(() => frame(page)).toBe(79);
  await expect.poll(() => selected(page)).toEqual(['b']);

  await clip(page, 'a').press('Enter');
  await enginePlayhead(page, 52);
  await page.locator('.timeline-panel').focus();
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => window.pascapLab!.engine.diagnostics().playing)).toBe(true);
  await page.keyboard.press('Space');
  await expect.poll(() => selected(page)).toEqual(['b']);
});

test('one selected adjustment follows too; several selected items stay as they are', async ({ page }) => {
  await adjustment(page, 'x').press('Enter');
  expect(await selected(page)).toEqual(['x']);
  await clickRuler(page, 60);
  await expect.poll(() => selected(page)).toEqual(['y']);
  await clickRuler(page, 40);
  await expect.poll(() => selected(page)).toEqual([]);
  await clickRuler(page, 8);
  await expect.poll(() => selected(page)).toEqual(['x']);

  await clip(page, 'a').press('Enter');
  await clip(page, 'c').click({ modifiers: ['Control'] });
  await expect.poll(() => selected(page)).toEqual(['a', 'c']);
  await clickRuler(page, 60);
  expect(await selected(page)).toEqual(['a', 'c']);
});
