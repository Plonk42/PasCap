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
  const bounds = (await card(page, name).boundingBox())!;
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

test('a list card scrubs across its whole width, controls included, and returns to Timeline preview', async ({
  page,
}) => {
  await expect(timelineTab(page)).toHaveAttribute('aria-selected', 'true');
  await hoverAt(page, 'pattern-b.mp4', 0.1);
  await expect(sourceTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(card(page, 'pattern-b.mp4').locator('.media-scrub-strip')).toHaveCSS('opacity', '1');
  // Hovering previews without marking the card as the chosen recording.
  await expect(page.locator('.media-item.reviewing')).toHaveCount(0);

  const zone = (await card(page, 'pattern-b.mp4').boundingBox())!;
  const at = (x: number) => Math.round(((x - zone.x) / zone.width) * 119);
  const done = page.getByRole('button', { name: 'Range selection of pattern-b.mp4 done', exact: true });
  const toggle = (await done.boundingBox())!;
  const x = toggle.x + toggle.width / 2;
  await page.mouse.move(x, toggle.y + toggle.height / 2, { steps: 4 });
  await expect.poll(() => sourceFrame(page)).toBe(at(x));
  await expect(page.locator('.source-preview')).toHaveAttribute('data-media-id', ids['pattern-b.mp4']!);
  await page.mouse.down();
  await page.mouse.up();
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  const remove = page.getByRole('button', { name: 'Remove pattern-b.mp4 from project', exact: true });
  const button = (await remove.boundingBox())!;
  const right = button.x + button.width / 2;
  await page.mouse.move(right, button.y + button.height / 2, { steps: 4 });
  await expect.poll(() => sourceFrame(page)).toBe(at(right));
  await expect(sourceTab(page)).toHaveAttribute('aria-selected', 'true');

  await leaveMedia(page);
  await expect(timelineTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(sourceTab(page)).toBeDisabled();
  await expect(page.locator('canvas[data-source-decoder]')).toHaveCount(0);
});

test('moving from card to card keeps the hover preview without returning to Timeline preview', async ({ page }) => {
  await hoverAt(page, 'pattern-a.mp4', 0.3);
  await page.evaluate(() => {
    const tab = globalThis.document.querySelector('#timeline-view-tab')!;
    new MutationObserver(() => {
      if (tab.getAttribute('aria-selected') === 'true') tab.setAttribute('data-shown-during-hover', 'true');
    }).observe(tab, { attributes: true, attributeFilter: ['aria-selected'] });
  });
  const from = (await card(page, 'pattern-a.mp4').boundingBox())!;
  const to = (await card(page, 'recording-03.mp4').boundingBox())!;
  await page.mouse.move(from.x + from.width * 0.3, to.y + to.height / 2, { steps: 12 });
  await expect(page.locator('.source-preview')).toHaveAttribute('data-media-id', ids['recording-03.mp4']!);
  await nextFrames(page);
  await expect(timelineTab(page)).not.toHaveAttribute('data-shown-during-hover');
  await expect(sourceTab(page)).toHaveAttribute('aria-selected', 'true');
});

test('a hover preview returns to the clicked recording and frame, which alone keeps the card border', async ({
  page,
}) => {
  await hoverAt(page, 'pattern-a.mp4', 0.4);
  await page.mouse.down();
  await page.mouse.up();
  await expect(card(page, 'pattern-a.mp4')).toHaveClass(/reviewing/);
  await hoverAt(page, 'pattern-b.mp4', 0.8);
  await expect(page.locator('.source-preview')).toHaveAttribute('data-media-id', ids['pattern-b.mp4']!);
  await expect(card(page, 'pattern-a.mp4')).toHaveClass(/reviewing/);
  await expect(card(page, 'pattern-b.mp4')).not.toHaveClass(/reviewing/);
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

test('double-clicking a clip shows its recording in Source preview at the clicked frame', async ({ page }) => {
  const document = projectSchema.parse(await page.evaluate(() => window.pascapLab!.project()));
  document.clips[0] = { ...document.clips[0]!, reverse: true };
  await page.evaluate((project) => window.pascapLab!.setDocument(project), document);
  const placed = calculateLayout(document).clips[0]!;
  const body = page.locator('[data-clip-id="bottom"] .timeline-clip-body');
  const bounds = (await body.boundingBox())!;
  await body.dblclick({ position: { x: bounds.width * 0.75, y: bounds.height / 2 } });

  await expect(sourceTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.source-preview')).toHaveAttribute('data-media-id', ids['pattern-a.mp4']!);
  await page.waitForFunction(() => window.pascapLab?.engine.diagnostics().status === 'paused');
  const frame = await page.evaluate(() => window.pascapLab!.engine.diagnostics().frame);
  expect(frame).toBeGreaterThan(placed.start + 30);
  await expect.poll(() => sourceFrame(page)).toBe(placed.retiming.sourceAt(frame - placed.start));
  await expect(card(page, 'pattern-a.mp4')).toHaveClass(/reviewing/);
});

/** Each hatched stretch, and where its stripe pattern starts, in strip pixels. */
async function hatching(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((spans) =>
    spans.map((span) => {
      const strip = span.parentElement!.getBoundingClientRect();
      const bounds = span.getBoundingClientRect();
      const style = getComputedStyle(span);
      const size = (parseFloat(style.backgroundSize) / 100) * bounds.width;
      const position = (parseFloat(style.backgroundPositionX) / 100) * (bounds.width - size);
      return {
        left: Math.round(bounds.left - strip.left),
        width: Math.round(bounds.width),
        origin: Math.round(bounds.left - strip.left + position) || 0,
        size: Math.round(size),
        strip: Math.round(strip.width),
      };
    }),
  );
}

test('every stretch outside the kept ranges is hatched with stripes that stay put when the selected range changes', async ({
  page,
}) => {
  const document = projectSchema.parse(await page.evaluate(() => window.pascapLab!.project()));
  const kept = [
    { sourceIn: 12, sourceOut: 36 },
    { sourceIn: 60, sourceOut: 96 },
  ];
  document.selects = { [ids['pattern-a.mp4']!]: kept };
  await page.evaluate((project) => window.pascapLab!.setDocument(project), document);

  const thumb = await hatching(page, `.media-item[data-media-id="${ids['pattern-a.mp4']}"] .media-thumb-omitted`);
  expect(thumb).toHaveLength(3);
  for (const [index, [from, to]] of (
    [
      [0, 12],
      [36, 60],
      [96, 120],
    ] as const
  ).entries()) {
    const span = thumb[index]!;
    expect(Math.abs(span.left - (span.strip * from) / 120)).toBeLessThanOrEqual(1);
    expect(Math.abs(span.width - (span.strip * (to - from)) / 120)).toBeLessThanOrEqual(1);
    expect(span).toMatchObject({ origin: 0, size: span.strip });
  }

  await page.getByRole('button', { name: 'Review pattern-a.mp4', exact: true }).click();
  const strip = page.locator('.source-range-strip');
  await expect(strip).toHaveAttribute('data-source-in', '12');
  const first = await hatching(page, '.source-range-strip > .source-range-omitted');
  expect(first).toHaveLength(3);
  expect(first.every((span) => span.origin === 0 && span.size === span.strip)).toBe(true);
  const bounds = (await strip.boundingBox())!;
  await page.mouse.click(bounds.x + (bounds.width * 78) / 120, bounds.y + bounds.height / 2);
  await expect(strip).toHaveAttribute('data-source-in', '60');
  expect(await hatching(page, '.source-range-strip > .source-range-omitted')).toEqual(first);
});
