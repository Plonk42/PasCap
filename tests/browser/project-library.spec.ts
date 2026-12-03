import { expect, test, type Page } from '@playwright/test';
import type { AudioAsset } from '../../src/shared/audio.js';
import type { MediaAsset, MediaJob } from '../../src/shared/media.js';
import { createProject, PROJECT_SCHEMA_VERSION } from '../../src/shared/model.js';
import { EARLIER_SCHEMA_VERSIONS } from '../unit/project-fixtures.js';
import { serviceOperation } from './editor-helpers.js';
import { memoryProjects, type MemoryProjects } from './memory-projects.js';

let memory: MemoryProjects;
let video: MediaAsset;
let reused: MediaAsset;
let music: AudioAsset;
const initialId = 'project-bin-first';
const initialTitle = 'First flight · memory-only';

test.beforeEach(async ({ page, request }) => {
  const library = await serviceOperation(request, 'list_recordings', {});
  const audio = await serviceOperation(request, 'list_music', {});
  video = library.assets.find((asset) => asset.name === 'pattern-a.mp4')!;
  reused = library.assets.find((asset) => asset.name === 'pattern-b.mp4')!;
  music = audio.assets[0]!;
  const project = {
    ...createProject(initialId, initialTitle),
    revision: 1,
    media: { videoIds: [video.id], audioIds: [music.id], imageIds: [] },
  };
  memory = await memoryProjects(page, project);
  await page.goto(`/?project=${initialId}`);
  await expect(page.getByRole('textbox', { name: 'Project title', exact: true })).toHaveValue(initialTitle);
  await expect(page.locator('.media-item')).toHaveCount(1);
});

async function create(page: Page, title = 'New empty flight'): Promise<string> {
  await page.getByRole('button', { name: 'Open projects', exact: true }).click();
  await page.getByRole('textbox', { name: 'New project title', exact: true }).fill(title);
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Projects', exact: true })).toHaveCount(0);
  return page.evaluate(() => window.pascapLab!.project()!.id);
}

async function open(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Open projects', exact: true }).click();
  await page.getByRole('button', { name: `Open ${title}`, exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Projects', exact: true })).toHaveCount(0);
}

test('new projects have empty video/audio bins and no stale source review, search or import dialog', async ({
  page,
}) => {
  await page.getByRole('button', { name: `Review ${video.name}`, exact: true }).click();
  await expect(page.locator('.source-preview')).toBeVisible();
  await page.getByRole('textbox', { name: 'Search media', exact: true }).fill('pattern-a');
  const id = await create(page);
  expect(memory.snapshot(id).media).toEqual({ videoIds: [], audioIds: [], imageIds: [] });
  await expect(page.locator('.media-item')).toHaveCount(0);
  await expect(page.locator('.source-preview')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Search media', exact: true })).toHaveValue('');
  await expect(page.locator('[data-music-media-id]')).toHaveCount(0);
  await expect(page.getByText('Your media library is empty', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('.media-item')).toHaveCount(0);
  await open(page, initialTitle);
  await expect(page.locator('.media-item')).toHaveCount(1);
  await expect(page.locator('[data-music-media-id]')).toHaveCount(1);
});

test('reimporting prepared media associates it only with the current project and survives reload without timeline clips', async ({
  page,
}) => {
  let imports = 0;
  let preparations = 0;
  page.on('request', (request) => {
    if (/^\/api\/ops\/prepare_(recording|music)$/.test(new URL(request.url()).pathname)) preparations++;
  });
  await page.route('**/api/ops/import_recording_folder', async (route) => {
    imports++;
    await route.fulfill({
      json: { assets: [reused], errors: [], ignored: 0, added: 0, existing: 1, jobs: [], queueErrors: [] },
    });
  });
  const id = await create(page);
  await page.locator('button[aria-label="Import media"]').first().click();
  await page.getByText('Other location', { exact: true }).click();
  await page.getByRole('textbox', { name: 'File or folder path' }).fill('/memory-only/already-prepared');
  await page.getByRole('button', { name: 'Import path', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Import media', exact: true })).toHaveCount(0);
  await page.evaluate(() => window.pascapLab!.flush());
  expect(memory.snapshot(id).media.videoIds).toEqual([reused.id]);
  expect(memory.snapshot(id).clips).toEqual([]);
  await page.reload();
  await expect(page.getByRole('button', { name: `Review ${reused.name}`, exact: true })).toBeVisible();
  await expect(page.locator('.media-item')).toHaveCount(1);
  await page.getByRole('button', { name: `Add ${reused.name} to timeline`, exact: true }).click();
  await page.getByRole('button', { name: 'Delete selected clip', exact: true }).click();
  await expect(page.locator('.media-item')).toHaveCount(1);
  await open(page, initialTitle);
  await expect(page.getByRole('button', { name: `Review ${video.name}`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Review ${reused.name}`, exact: true })).toHaveCount(0);
  expect(imports).toBe(1);
  expect(preparations).toBe(0);
});

test('audio imports persist in the new project bin without assigning a music track', async ({ page }) => {
  const job: MediaJob = {
    id: 'memory-reused-audio',
    kind: 'audio',
    label: music.name,
    state: 'completed',
    progress: 1,
    message: 'Already prepared',
    createdAt: '2026-10-03T10:00:00Z',
    finishedAt: '2026-10-03T10:00:00Z',
    outputUrl: null,
    receiptUrl: null,
  };
  await page.route('**/api/ops/register_music_path', (route) => route.fulfill({ json: { asset: music, job } }));
  const id = await create(page);
  await page.getByRole('tab', { name: 'Audio', exact: true }).click();
  const trigger = page.getByRole('button', { name: 'Import music', exact: true });
  if (!(await trigger.isVisible())) await page.getByRole('button', { name: 'Music section', exact: true }).click();
  await trigger.click();
  await page.getByText('Other location', { exact: true }).click();
  await page.getByRole('textbox', { name: 'File or folder path', exact: true }).fill('/memory-only/music.wav');
  await page.getByRole('button', { name: 'Import path', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Import media', exact: true })).toHaveCount(0);
  await expect(page.locator(`[data-music-media-id="${music.id}"]`)).toHaveCount(1);
  await page.evaluate(() => window.pascapLab!.flush());
  expect(memory.snapshot(id).media.audioIds).toEqual([music.id]);
  expect(memory.snapshot(id).music).toEqual([]);
  await page.reload();
  await expect(page.locator(`[data-music-media-id="${music.id}"]`)).toHaveCount(1);
});

test('deleting another project requires confirmation, supports cancel, and leaves the current editor intact', async ({
  page,
  request,
}) => {
  const other = { ...createProject('other-bin', 'Other project'), revision: 1 };
  memory.seed(other);
  await page.getByRole('button', { name: 'Open projects', exact: true }).click();
  const trigger = page.getByRole('button', { name: 'Delete Other project', exact: true });
  await trigger.click();
  await expect(page.getByRole('dialog', { name: 'Delete project?', exact: true })).toContainText(
    'Original recordings, prepared media and exported videos are kept',
  );
  await page
    .getByRole('dialog', { name: 'Delete project?', exact: true })
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  await expect(trigger).toBeFocused();
  expect(memory.snapshot(other.id)).toEqual(other);
  await trigger.click();
  await page.getByRole('button', { name: 'Delete project', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Delete project?', exact: true })).toHaveCount(0);
  await expect(trigger).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: 'Search projects' })).toBeFocused();
  expect(() => memory.snapshot(other.id)).toThrow('Unknown memory-only project');
  expect(await page.evaluate(() => window.pascapLab!.project()!.id)).toBe(initialId);
  const remaining = await serviceOperation(request, 'list_recordings', {});
  expect(remaining.assets.some((asset) => asset.id === video.id)).toBe(true);
});

test('deleting the current dirty project closes it, clears preview/history/preferences and does not recreate it', async ({
  page,
}) => {
  const title = page.getByRole('textbox', { name: 'Project title', exact: true });
  await title.fill('Renamed before deletion');
  await title.press('Enter');
  await page.getByRole('button', { name: 'Open projects', exact: true }).click();
  await page.getByRole('button', { name: `Delete ${initialTitle}`, exact: true }).click();
  await page.getByRole('button', { name: 'Delete project', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Delete project?', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.pascapLab!.project())).toBeNull();
  await expect(page).not.toHaveURL(/project=/);
  await expect(page.locator('.media-item')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.pascapLab!.engine.diagnostics().decoderCount)).toBe(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('pascap-project'))).toBeNull();
  expect(() => memory.snapshot(initialId)).toThrow('Unknown memory-only project');
  await page
    .getByRole('dialog', { name: 'Projects', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await page
    .getByRole('region', { name: 'Preview', exact: true })
    .getByRole('button', { name: 'Import media', exact: true })
    .click();
  await expect(page.getByRole('dialog', { name: 'Projects', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Import media', exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'New project title', exact: true }).fill('After deletion');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(title).toHaveValue('After deletion');
  expect(memory.saves).toBe(1);
});

test('a failed or stale deletion keeps the confirmation and current project with an explicit error', async ({
  page,
}) => {
  let deletes = 0;
  await page.getByRole('button', { name: 'Open projects', exact: true }).click();
  await page.route('**/api/ops/delete_project', async (route) => {
    if ((route.request().postDataJSON() as { projectId: string }).projectId !== initialId) {
      await route.fallback();
      return;
    }
    deletes++;
    await route.fulfill({
      status: 409,
      json: { error: 'This project changed in another tab. Refresh Projects before deleting it.' },
    });
  });
  await page.getByRole('button', { name: `Delete ${initialTitle}`, exact: true }).click();
  await page.getByRole('button', { name: 'Delete project', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Delete project?', exact: true });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByRole('alert')).toContainText('changed in another tab');
  expect(await page.evaluate(() => window.pascapLab!.project()!.id)).toBe(initialId);
  expect(deletes).toBe(1);
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: `Delete ${initialTitle}`, exact: true })).toBeFocused();
});

for (const oldVersion of EARLIER_SCHEMA_VERSIONS)
  test(`unavailable schema-${oldVersion} projects can be explicitly deleted without being opened or migrated to schema ${PROJECT_SCHEMA_VERSION}`, async ({
    page,
  }) => {
    let deleted = false;
    let reads = 0;
    await page.route('**/api/ops/project_summaries', async (route) => {
      await route.fulfill({
        json: {
          projects: deleted
            ? []
            : [
                {
                  id: 'old-v6',
                  title: 'Old dual-opacity project',
                  revision: 0,
                  clipCount: 0,
                  duration: 0,
                  updatedAt: '2026-10-03T10:00:00Z',
                  compatible: false,
                  error: `Unsupported project schema version ${oldVersion}; this build requires version ${PROJECT_SCHEMA_VERSION}.`,
                },
              ],
        },
      });
    });
    await page.route(/\/api\/ops\/(load_project|save_project)$/, async (route) => {
      const body = route.request().postDataJSON() as { projectId?: string; document?: { id?: string } };
      if ((body.projectId ?? body.document?.id) !== 'old-v6') {
        await route.fallback();
        return;
      }
      reads++;
      await route.abort('blockedbyclient');
    });
    await page.route('**/api/ops/delete_project', async (route) => {
      const body = route.request().postDataJSON() as { projectId: string };
      if (body.projectId !== 'old-v6') {
        await route.fallback();
        return;
      }
      expect(body).toEqual({ projectId: 'old-v6', expectedRevision: null });
      deleted = true;
      await route.fulfill({ json: { deleted: true } });
    });
    await page.getByRole('button', { name: 'Open projects', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open Old dual-opacity project', exact: true })).toBeDisabled();
    await expect(
      page.getByText(
        `Unsupported project schema version ${oldVersion}; this build requires version ${PROJECT_SCHEMA_VERSION}.`,
        { exact: true },
      ),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Delete Old dual-opacity project', exact: true }).click();
    await page.getByRole('button', { name: 'Delete project', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Delete Old dual-opacity project', exact: true })).toHaveCount(0);
    expect(deleted).toBe(true);
    expect(reads).toBe(0);
    expect(await page.evaluate(() => window.pascapLab!.project()!.id)).toBe(initialId);
  });

test('Save file writes the saved project to a chosen file and Open project file opens it as a new copy', async ({
  page,
}) => {
  await page.evaluate(() => {
    const saved: { name: string; text: string }[] = [];
    Object.assign(globalThis, { savedProjectFiles: saved });
    Object.defineProperty(globalThis, 'showSaveFilePicker', {
      configurable: true,
      value: async (options: { suggestedName: string }) => ({
        createWritable: async () => ({
          write: async (text: string) => {
            saved.push({ name: options.suggestedName, text });
          },
          close: async () => {},
        }),
      }),
    });
  });
  await page.getByRole('button', { name: 'Open projects', exact: true }).click();
  await page.getByRole('button', { name: `Save ${initialTitle} to a file`, exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (globalThis as unknown as { savedProjectFiles: unknown[] }).savedProjectFiles))
    .toHaveLength(1);
  const [file] = await page.evaluate(
    () => (globalThis as unknown as { savedProjectFiles: { name: string; text: string }[] }).savedProjectFiles,
  );
  expect(file!.name).toBe('First flight · memory-only.pascap.json');
  expect(JSON.parse(file!.text)).toEqual(memory.snapshot(initialId));

  // Browsers without a save dialog download the same file.
  await page.evaluate(() => Object.defineProperty(globalThis, 'showSaveFilePicker', { value: undefined }));
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: `Save ${initialTitle} to a file`, exact: true }).click();
  expect((await download).suggestedFilename()).toBe('First flight · memory-only.pascap.json');

  const input = page.getByLabel('Project file to open', { exact: true });
  await input.setInputFiles({ name: 'broken.pascap.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(page.getByRole('dialog', { name: 'Projects', exact: true }).getByRole('alert')).toContainText(
    'it does not contain JSON',
  );
  await input.setInputFiles({ name: file!.name, mimeType: 'application/json', buffer: Buffer.from(file!.text) });
  await expect(page.getByRole('dialog', { name: 'Projects', exact: true })).toHaveCount(0);
  const copyId = await page.evaluate(() => window.pascapLab!.project()!.id);
  expect(copyId).not.toBe(initialId);
  expect({ ...memory.snapshot(copyId), id: initialId }).toEqual(memory.snapshot(initialId));
  await expect(page.getByRole('textbox', { name: 'Project title', exact: true })).toHaveValue(initialTitle);
});
