import { expect, test, type Page } from '@playwright/test';
import { createAdjustment } from '../../src/shared/grade.js';
import { createClip, createProject, type ProjectDocument } from '../../src/shared/model.js';
import { formatTimecode } from '../../src/shared/timing.js';
import { serviceOperation } from './editor-helpers.js';
import { memoryProjects } from './memory-projects.js';

let document: ProjectDocument;

const fullResolution = (page: Page) => page.getByRole('button', { name: 'Preview in full resolution', exact: true });
const original = (page: Page) =>
  page.locator('.preview-heading').getByRole('button', { name: 'Show original preview', exact: true });
const bar = (page: Page) => page.locator('.full-frame-bar');
const view = (page: Page) => page.getByLabel(/^Full-resolution frame at /);

/** The canvas pixel at the center of the stage. */
function center(page: Page): Promise<number[]> {
  return view(page).evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const pixel = canvas.getContext('2d')!.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
    return [pixel[0]!, pixel[1]!, pixel[2]!];
  });
}

/** Holds Original with `modifier` and returns the pixel shown meanwhile. */
async function heldOriginal(page: Page, modifier?: 'Shift' | 'Alt'): Promise<number[]> {
  const graded = await center(page);
  if (modifier) await page.keyboard.down(modifier);
  await original(page).hover();
  await page.mouse.down();
  await expect.poll(() => center(page)).not.toEqual(graded);
  const shown = await center(page);
  await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
  await expect.poll(() => center(page)).toEqual(graded);
  return shown;
}

test.beforeEach(async ({ page, request }) => {
  const { assets } = await serviceOperation(request, 'list_recordings', {});
  const asset = assets.find((item) => item.name === 'pattern-a.mp4' && item.status === 'ready');
  if (!asset) throw new Error('Prepared synthetic video required.');
  document = createProject('full-frame-memory', 'Full resolution · memory only');
  document.media.videoIds = [asset.id];
  const clip = createClip('one', asset.id, 0, 40);
  clip.grade.color.exposure = 0.8;
  const adjustment = createAdjustment('warm', 0, 40);
  adjustment.color.temperature = 1.5;
  document.clips = [clip];
  document.adjustments = [adjustment];
  await memoryProjects(page, document);
  await page.goto(`/?project=${document.id}`);
  await expect(fullResolution(page)).toBeEnabled();
});

test('renders the playhead frame at 4K, and holding Original switches the same area to each ungraded image', async ({
  page,
}) => {
  await fullResolution(page).click();
  await expect(fullResolution(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(bar(page)).toContainText(`3840 × 2160 · ${formatTimecode(0)}`, { timeout: 60_000 });
  await expect(bar(page).getByRole('button', { name: 'Fit', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await bar(page).getByRole('button', { name: '100%', exact: true }).click();
  await expect(bar(page).getByRole('button', { name: '100%', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(bar(page)).toContainText('100%');

  const graded = await center(page);
  const all = await heldOriginal(page);
  const withoutClipGrades = await heldOriginal(page, 'Shift');
  const withoutAdjustments = await heldOriginal(page, 'Alt');
  // Exposure brightens and Temperature warms: each bypass removes only its own grade.
  expect(new Set([graded, all, withoutClipGrades, withoutAdjustments].map(String)).size).toBe(4);
  expect(withoutClipGrades[0]! - withoutClipGrades[2]!).toBeGreaterThan(all[0]! - all[2]!);
  expect(withoutAdjustments.reduce((sum, value) => sum + value)).toBeGreaterThan(
    all.reduce((sum, value) => sum + value),
  );
});

test('the view tells when it is out of date, renders again in place, and closes on Escape or playback', async ({
  page,
}) => {
  // Three 4K renders: about 16 s on two cores with software rendering.
  test.setTimeout(60_000);
  await fullResolution(page).click();
  await expect(bar(page)).toContainText(formatTimecode(0), { timeout: 60_000 });
  await page.getByRole('button', { name: 'Next frame', exact: true }).click();
  await expect(bar(page)).toContainText('Out of date');
  await bar(page).getByRole('button', { name: 'Render again', exact: true }).click();
  await expect(bar(page)).toContainText(formatTimecode(1), { timeout: 60_000 });
  await expect(bar(page)).not.toContainText('Out of date');

  await view(page).press('Escape');
  await expect(view(page)).toHaveCount(0);
  await expect(fullResolution(page)).toHaveAttribute('aria-pressed', 'false');

  await fullResolution(page).click();
  await expect(view(page)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Play preview', exact: true }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(fullResolution(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Pause preview', exact: true }).click();
  await expect(fullResolution(page)).toBeEnabled();
});
