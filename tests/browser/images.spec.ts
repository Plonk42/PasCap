import { expect, test, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { imageFileUrl, type ImageAsset } from '../../src/shared/images.js';
import type { MediaAsset } from '../../src/shared/media.js';
import { createProject } from '../../src/shared/model.js';
import { expandedInspectorPreferences, serviceOperation } from './editor-helpers.js';
import { memoryProjects, type MemoryProjects } from './memory-projects.js';
import { mockService } from './service-mock.js';

let memory: MemoryProjects;
let unexpected: string[];
let bytes: Buffer;
let assets: MediaAsset[];

const IMAGE: ImageAsset = {
  id: 'legacy-image',
  name: 'legacy.jpg',
  sourcePath: '/approved/legacy.jpg',
  format: 'jpeg',
  width: 320,
  height: 180,
  fingerprint: {
    algorithm: 'sampled-sha256-v1',
    digest: 'a'.repeat(64),
    size: 20_000,
    mtimeMs: 1,
    device: 1,
    inode: 1,
  },
  registeredAt: '2026-11-17T00:00:00.000Z',
};
const IMAGE_PATH = new URL(imageFileUrl(IMAGE), 'http://localhost').pathname;

async function jpeg(width: number, height: number): Promise<Buffer> {
  const { stdout } = await promisify(execFile)(
    process.env['PASCAP_FFMPEG'] ?? 'ffmpeg',
    [
      ...['-hide_banner', '-loglevel', 'error', '-nostdin'],
      ...['-f', 'lavfi', '-i', `color=c=black:size=${width}x${height}`, '-frames:v', '1'],
      '-vf',
      "format=rgb24,geq=r='70+150*X/W':g='40+110*Y/H':b='25+50*mod(X+Y\\,48)/48'",
      ...['-c:v', 'mjpeg', '-q:v', '2', '-pix_fmt', 'yuvj444p', '-f', 'mjpeg', 'pipe:1'],
    ],
    { encoding: 'buffer' },
  );
  return stdout;
}

async function open(page: Page, imageIds: string[]): Promise<void> {
  const library = await serviceOperation(page.request, 'list_recordings', {});
  assets = ['pattern-a.mp4', 'pattern-b.mp4'].map((name) => {
    const asset = library.assets.find(
      (item) => item.name === name && item.status === 'ready' && item.prepared !== null,
    );
    if (!asset || asset.sourcePath !== path.resolve('.pascap/browser-tests/synthetic-sources', name))
      throw new Error('Image tests require existing prepared synthetic videos; no import or preparation.');
    return asset;
  });
  unexpected = await mockService(page, {
    recordings: assets,
    reads: {
      browse_roots: { roots: [] },
      list_images: { images: imageIds.includes(IMAGE.id) ? [IMAGE] : [], missing: [] },
    },
    analyses: true,
    handle: async (route, pathname) => {
      const method = route.request().method();
      if (method === 'GET' && pathname === IMAGE_PATH) {
        await route.fulfill({ body: bytes, contentType: 'image/jpeg' });
        return true;
      }
      if (method === 'GET' && pathname === '/api/footage/preview') {
        await route.fulfill({ status: 404, json: { error: 'No preview in this mocked folder.' } }).catch(() => {});
        return true;
      }
      return false;
    },
  });
  const document = createProject('image-library-memory', 'Existing images · memory-only');
  document.media.videoIds = assets.map((asset) => asset.id);
  document.media.imageIds = imageIds;
  memory = await memoryProjects(page, document);
  await expandedInspectorPreferences(page);
  await page.goto(`/?project=${document.id}`);
  await expect.poll(() => page.evaluate(() => window.pascapLab?.engine.diagnostics().status)).toBe('empty');
}

test.beforeAll(async () => {
  bytes = await jpeg(IMAGE.width, IMAGE.height);
});

test.afterEach(() => {
  expect(unexpected, 'No real-store writes, imports, preparation, exports or unowned media requests').toEqual([]);
});

const images = (page: Page) => page.getByRole('region', { name: 'Images', exact: true });
const showImage = (page: Page) => images(page).getByRole('button', { name: `Show ${IMAGE.name} in Source preview` });

test('keeps an existing project image reviewable and removable without changing the original', async ({ page }) => {
  await open(page, [IMAGE.id]);
  await expect(images(page)).toContainText(IMAGE.name);
  await showImage(page).click();
  await expect(showImage(page)).toHaveAttribute('aria-pressed', 'true');
  const review = page.getByRole('region', { name: 'Image review', exact: true });
  const picture = review.getByRole('img', { name: IMAGE.name, exact: true });
  await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320);

  await images(page)
    .getByRole('button', { name: `Remove ${IMAGE.name} from project`, exact: true })
    .click();
  await expect(images(page)).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await expect.poll(() => memory.snapshot().media.imageIds).toEqual([]);
});

test('does not offer image registration in the import dialog', async ({ page }) => {
  await open(page, []);
  const trigger = page.getByRole('button', { name: 'Import media', exact: true }).first();
  await expect(trigger).toHaveAttribute('title', 'Import video and music recordings; originals stay in place');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Import media' });
  await expect(dialog.getByRole('button', { name: 'Images', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Video', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Music', exact: true })).toBeVisible();
});
