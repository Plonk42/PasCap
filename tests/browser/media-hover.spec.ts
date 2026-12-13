import { expect, test, type Page } from '@playwright/test';
import { applyCommand } from '../../src/shared/commands.js';
import { createClip, createProject, projectSchema } from '../../src/shared/model.js';
import { calculateLayout } from '../../src/shared/timeline.js';
import { expandedInspectorPreferences, serviceOperation } from './editor-helpers.js';
import { memoryProjects } from './memory-projects.js';

let ids: Record<string, string> = {};

test.beforeEach(async ({ page, request }) => {
  await expandedInspectorPreferences(page);
  const library = await serviceOperation(request, 'list_recordings', {});
  ids = Object.fromEntries(library.assets.map((asset) => [asset.name, asset.id]));
  let project = createProject('preview-lab', 'Media hover · memory-only');
  project.media.videoIds = library.assets.map((asset) => asset.id);
  project = applyCommand(project, {
    type: 'insert',
    clip: createClip('bottom', ids['pattern-a.mp4']!, 0, 60),
    index: 0,
  });
  await memoryProjects(page, project);
  await page.goto('/?project=preview-lab');
  await page.waitForFunction(() => window.pascapLab?.engine.diagnostics().status === 'paused');
});

const sourceTab = (page: Page) => page.getByRole('tab', { name: 'Source preview', exact: true });
const timelineTab = (page: Page) => page.getByRole('tab', { name: 'Timeline preview', exact: true });
const sourceFrame = async (page: Page) =>
  Number(await page.locator('.source-preview').getAttribute('data-source-frame'));
const card = (page: Page, name: string) => page.locator(`.media-item[data-media-id="${ids[name]}"]`);

async function hoverAt(page: Page, name: string, ratio: number): Promise<void> {
  const zone = page.getByRole('button', { name: `Review ${name}`, exact: true });
  const bounds = (await zone.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * ratio, bounds.y + bounds.height / 2);
  await expect.poll(() => sourceFrame(page)).toBe(Math.round(ratio * 119));
}
async function leaveMedia(page: Page): Promise<void> {
  const bounds = (await page.locator('.viewer-tabs').boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width - 20, bounds.y + bounds.height / 2);
}
async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200)))),
  );
}

test('a hover preview returns to Timeline preview, and the Done toggle neither ends nor jumps it', async ({ page }) => {
  await expect(timelineTab(page)).toHaveAttribute('aria-selected', 'true');
  await hoverAt(page, 'pattern-b.mp4', 0.1);
  await expect(sourceTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(card(page, 'pattern-b.mp4').locator('.media-scrub-strip')).toHaveCSS('opacity', '1');

  const zone = (await page.getByRole('button', { name: 'Review pattern-b.mp4', exact: true }).boundingBox())!;
  const done = page.getByRole('button', { name: 'Range selection of pattern-b.mp4 done', exact: true });
  const toggle = (await done.boundingBox())!;
  const x = toggle.x + toggle.width / 2;
  await page.mouse.move(x, toggle.y + toggle.height / 2, { steps: 4 });
  await expect.poll(() => sourceFrame(page)).toBe(Math.round(((x - zone.x) / zone.width) * 119));
  await expect(page.locator('.source-preview')).toHaveAttribute('data-media-id', ids['pattern-b.mp4']!);
  await page.mouse.down();
  await page.mouse.up();
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  // Another card control holds the frame.
  const held = await sourceFrame(page);
  await page.getByRole('button', { name: 'Remove pattern-b.mp4 from project', exact: true }).hover();
  await nextFrames(page);
  expect(await sourceFrame(page)).toBe(held);
  await expect(sourceTab(page)).toHaveAttribute('aria-selected', 'true');

  await leaveMedia(page);
  await expect(timelineTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(sourceTab(page)).toBeDisabled();
  await expect(page.locator('canvas[data-source-decoder]')).toHaveCount(0);
});

test('a hover preview returns to the clicked recording and frame', async ({ page }) => {
  await hoverAt(page, 'pattern-a.mp4', 0.4);
  await page.mouse.down();
  await page.mouse.up();
  await hoverAt(page, 'pattern-b.mp4', 0.8);
  await expect(page.locator('.source-preview')).toHaveAttribute('data-media-id', ids['pattern-b.mp4']!);
  await leaveMedia(page);
  await expect(page.locator('.source-preview')).toHaveAttribute('data-media-id', ids['pattern-a.mp4']!);
  await expect.poll(() => sourceFrame(page)).toBe(Math.round(0.4 * 119));
  await expect(sourceTab(page)).toHaveAttribute('aria-selected', 'true');
});

test('Preview on hover turns off across reloads; grid view scrubs over the thumbnail only', async ({ page }) => {
  const toggle = page.getByRole('button', { name: 'Preview on hover', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  const zone = (await page.getByRole('button', { name: 'Review pattern-b.mp4', exact: true }).boundingBox())!;
  await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2, { steps: 4 });
  await nextFrames(page);
  await expect(page.locator('.source-preview')).toHaveCount(0);
  await expect(card(page, 'pattern-b.mp4').locator('.media-scrub-strip')).toHaveCount(0);
  await page.reload();
  await page.waitForFunction(() => window.pascapLab?.engine.diagnostics().status === 'paused');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();

  await page.getByRole('button', { name: 'Grid view', exact: true }).click();
  const name = (await card(page, 'pattern-b.mp4').locator('.media-item-info').boundingBox())!;
  // One move straight onto the name: passing over the thumbnail would start (and hold) a preview.
  await page.mouse.move(name.x + name.width / 2, name.y + name.height / 2);
  await nextFrames(page);
  await expect(page.locator('.source-preview')).toHaveCount(0);
  const thumb = (await card(page, 'pattern-b.mp4').locator('.media-thumb').boundingBox())!;
  await page.mouse.move(thumb.x + thumb.width * 0.75, thumb.y + thumb.height / 2, { steps: 4 });
  await expect.poll(() => sourceFrame(page)).toBe(Math.round(0.75 * 119));
  await expect(card(page, 'pattern-b.mp4').locator('.media-thumb .media-hover-marker')).toHaveCount(1);
});

test('a clip menu shows its recording in Source preview at its frame under the playhead', async ({ page }) => {
  const document = projectSchema.parse(await page.evaluate(() => window.pascapLab!.project()));
  document.clips[0] = { ...document.clips[0]!, reverse: true, speed: { mode: 'constant', rate: 2 } };
  await page.evaluate((project) => window.pascapLab!.setDocument(project), document);
  await page.evaluate(() => window.pascapLab!.engine.seek(10));
  await page.waitForFunction(() => window.pascapLab?.engine.diagnostics().status === 'paused');
  await page.getByRole('textbox', { name: 'Search media', exact: true }).fill('pattern-b');
  await expect(card(page, 'pattern-a.mp4')).toHaveCount(0);

  await page.locator('[data-clip-id="bottom"]').click({ button: 'right' });
  const frame = await page.evaluate(() => window.pascapLab!.engine.diagnostics().frame);
  const placed = calculateLayout(document).clips[0]!;
  expect(frame).toBeLessThan(placed.end);
  await page.getByRole('button', { name: 'Show clip recording in Source preview', exact: true }).click();
  await expect(sourceTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.source-preview')).toHaveAttribute('data-media-id', ids['pattern-a.mp4']!);
  await expect.poll(() => sourceFrame(page)).toBe(placed.retiming.sourceAt(frame - placed.start));
  await expect(page.getByRole('textbox', { name: 'Search media', exact: true })).toHaveValue('');
  await expect(card(page, 'pattern-a.mp4')).toHaveClass(/reviewing/);
  await expect(card(page, 'pattern-a.mp4')).toBeInViewport();
  // A chosen recording: leaving Media keeps it.
  await leaveMedia(page);
  await nextFrames(page);
  await expect(sourceTab(page)).toHaveAttribute('aria-selected', 'true');
});
