import { expect, test, type Page } from '@playwright/test';
import type { MediaAsset } from '../../src/shared/media.js';
import { createClip, createProject, projectSchema, type ProjectDocument } from '../../src/shared/model.js';
import { isRead, operationPath, serviceOperation } from './editor-helpers.js';
import { memoryProjects, type MemoryProjects, type MemorySession } from './memory-projects.js';

const PROJECT_ID = 'browser-assistant';
let assets: MediaAsset[];
let memory: MemoryProjects;
let unexpectedApi: string[];

test.beforeEach(async ({ page, request }) => {
  unexpectedApi = [];
  const library = await serviceOperation(request, 'list_recordings', {});
  assets = ['pattern-a.mp4', 'pattern-b.mp4'].map((name) => {
    const asset = library.assets.find((item) => item.name === name);
    if (asset?.status !== 'ready') throw new Error(`Assistant session regressions require the ready fixture ${name}.`);
    return asset;
  });
  const reads: Record<string, unknown> = {
    '/api/health': {
      name: 'PasCap',
      milestone: 'editing-and-export',
      frameRate: '30000/1001',
      workerConcurrency: 1,
      toolchain: null,
    },
    [operationPath('list_recordings')]: { assets, missing: [] },
    [operationPath('list_music')]: { assets: [], missing: [] },
    [operationPath('list_jobs')]: { jobs: [] },
  };
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (isRead(route.request()) && reads[pathname] !== undefined) {
      await route.fulfill({ json: reads[pathname] });
      return;
    }
    const media = /^\/api\/media\/([^/]+)\/(?:proxy|thumbnail\/\d+)$/.exec(pathname);
    if (method === 'GET' && media && assets.some((asset) => asset.id === media[1])) {
      await route.continue();
      return;
    }
    unexpectedApi.push(`${method} ${pathname}`);
    await route.abort('blockedbyclient');
  });
  memory = await memoryProjects(page, project([], 1));
});

test.afterEach(() => {
  expect(unexpectedApi, 'No import, preparation, export or unowned API requests').toEqual([]);
});

function project(bookmarks: number[], revision: number): ProjectDocument {
  const document = createProject(PROJECT_ID, 'Assistant · memory-only');
  document.media.videoIds = assets.map((asset) => asset.id);
  document.clips = [createClip('a', assets[0]!.id, 15, 105), { ...createClip('b', assets[1]!.id, 30, 90), start: 90 }];
  document.layers[0]!.transitions = [{ leftId: 'a', rightId: 'b', type: 'cut', duration: 0 }];
  return projectSchema.parse({ ...document, bookmarks, revision });
}

function session(edits: number): MemorySession {
  return {
    checkpoint: project([], 1),
    view: {
      projectId: PROJECT_ID,
      startedAt: '2026-10-21T10:00:00.000Z',
      startedBy: 'assistant',
      lastActivityAt: '2026-10-21T10:01:00.000Z',
      brief: {
        notes: 'A calm cut',
        musicTrackId: null,
        musicId: null,
        targetSeconds: null,
        maxJolts: null,
        minMovement: null,
        maxMovement: null,
        minFlightSpeed: null,
        maxFlightSpeed: null,
        maxClips: null,
        style: null,
      },
      checkpointId: '2026-10-21T10-00-00-000Z-abcdef',
      edits: Array.from({ length: edits }, (_, index) => ({
        revision: index + 2,
        at: '2026-10-21T10:01:00.000Z',
        commands: 1,
        summary: 'bookmark-add',
        frame: 30,
      })),
      endedAt: null,
      endedBy: null,
      notes: null,
      active: true,
      expiresAt: '2026-10-21T10:11:00.000Z',
    },
  };
}

async function ready(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.pascapLab?.engine.diagnostics().status)).toBe('paused');
}

async function bookmarks(page: Page): Promise<number[]> {
  return projectSchema.parse(await page.evaluate(() => window.pascapLab!.project())).bookmarks;
}

test('follows an assistant session read-only, then takes over and restores the project before it', async ({ page }) => {
  memory.session = session(0);
  await page.goto(`/?project=${PROJECT_ID}`);
  await ready(page);
  const banner = page.locator('.assistant-banner.editing');
  await expect(banner).toContainText('An assistant is editing this project');
  await expect(banner).toContainText('0 edits so far · no edits yet');

  // The editor is read-only: an edit is refused with the reason and nothing is saved.
  await page.getByRole('region', { name: 'Video timeline', exact: true }).focus();
  await page.keyboard.press('m');
  await expect(page.locator('.error-banner')).toContainText(
    'An assistant is editing this project: take over to edit it.',
  );
  expect(await bookmarks(page)).toEqual([]);

  // The assistant saves a revision: the editor adopts it without an Undo step or a save, and the preview
  // moves to the frame it changed.
  memory.seed(project([30], 2));
  memory.session = session(1);
  await expect.poll(() => bookmarks(page), { timeout: 10_000 }).toEqual([30]);
  await expect.poll(() => page.evaluate(() => window.pascapLab!.engine.diagnostics().frame)).toBe(30);
  await expect(banner).toContainText('1 edit so far · last: bookmark added');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  expect(memory.saves).toBe(0);

  await banner.getByRole('button', { name: 'Take over' }).click();
  const ended = page.locator('.assistant-banner.ended');
  await expect(ended).toContainText('You took the project back · 1 edit');
  await expect(banner).toHaveCount(0);

  // Editing works again and saves.
  await page.evaluate(() => window.pascapLab!.engine.seek(60));
  await page.getByRole('region', { name: 'Video timeline', exact: true }).focus();
  await page.keyboard.press('m');
  await expect.poll(() => bookmarks(page)).toEqual([30, 60]);
  await expect.poll(() => memory.saves).toBe(1);

  await ended.getByRole('button', { name: 'Restore project before session' }).click();
  await expect.poll(() => bookmarks(page)).toEqual([]);
  expect(memory.snapshot().revision).toBe(4);
  await expect(ended).toHaveCount(0);
});

test('follows a session that started and ended between two polls, but not one from before the editor opened', async ({
  page,
}) => {
  const ended = (startedAt: string): MemorySession => {
    const done = session(1);
    return {
      ...done,
      view: { ...done.view!, startedAt, active: false, endedAt: startedAt, endedBy: 'assistant', expiresAt: null },
    };
  };
  memory.session = ended('2026-10-21T09:00:00.000Z');
  await page.goto(`/?project=${PROJECT_ID}`);
  await ready(page);
  await page.waitForResponse((response) => response.url().endsWith('/api/ops/session_status'));
  await expect(page.locator('.assistant-banner')).toHaveCount(0);

  memory.seed(project([30], 2));
  memory.session = ended('2026-10-21T10:00:00.000Z');
  await expect(page.getByRole('region', { name: 'Assistant session summary' })).toContainText(
    'The assistant finished · 1 edit',
  );
  await expect.poll(() => bookmarks(page)).toEqual([30]);
  await expect.poll(() => page.evaluate(() => window.pascapLab!.engine.diagnostics().frame)).toBe(30);
});

test('keeps unsaved editor changes when a session starts, for the user to download or discard', async ({ page }) => {
  await page.goto(`/?project=${PROJECT_ID}`);
  await ready(page);
  await expect(page.locator('.assistant-banner')).toHaveCount(0);
  // Saves are refused once the assistant holds the lease, as the service does.
  await page.route('**/api/ops/save_project', async (route) => {
    if ((route.request().postDataJSON() as { document: { id: string } }).document.id !== PROJECT_ID)
      return route.fallback();
    await route.fulfill({
      status: 423,
      json: {
        error: 'An assistant is editing this project. Take over in the editor to edit it again; nothing was saved.',
      },
    });
  });
  await page.evaluate(() => window.pascapLab!.engine.seek(45));
  await page.getByRole('region', { name: 'Video timeline', exact: true }).focus();
  await page.keyboard.press('m');
  memory.session = session(0);
  await expect(page.locator('.save-recovery-banner')).toContainText('An assistant is editing this project');
  await expect(page.locator('.assistant-banner.editing')).toBeVisible();
  memory.seed(project([90], 2));
  // The draft stays: a newer saved revision never replaces unsaved changes, whatever the polls report.
  for (let poll = 0; poll < 2; poll++)
    await page.waitForResponse((response) => response.url().endsWith('/api/ops/session_status'));
  expect(await bookmarks(page)).toEqual([45]);
  await expect(page.getByRole('button', { name: 'Download unsaved project' })).toBeVisible();
});

test('hands off with a brief after showing what the assistant can use, then opens the project before it as a copy', async ({
  page,
}) => {
  memory.readiness = {
    recordings: [
      { id: assets[0]!.id, name: 'pattern-a.mp4', preparation: 'ready', cameraMotion: 'analyzed' },
      { id: assets[1]!.id, name: 'pattern-b.mp4', preparation: 'ready', cameraMotion: 'missing' },
    ],
    music: [],
    exportRunning: true,
    connection: {
      url: 'http://127.0.0.1:4318/mcp',
      tokenFile: '/data/mcp-token',
      lastCall: new Date().toISOString(),
      client: 'Visual Studio Code',
    },
  };
  const analyzed: string[] = [];
  await page.route('**/api/ops/analyze_motion', async (route) => {
    const id = (route.request().postDataJSON() as { mediaId: string }).mediaId;
    analyzed.push(id);
    memory.readiness = {
      ...memory.readiness,
      recordings: memory.readiness.recordings.map((item) =>
        item.id === id ? { ...item, cameraMotion: 'analyzing' } : item,
      ),
    };
    await route.fulfill({
      json: {
        job: {
          id: 'motion-job',
          kind: 'motion',
          label: 'pattern-b.mp4',
          state: 'queued',
          progress: 0,
          message: 'Queued',
          createdAt: '2026-10-21T10:00:00.000Z',
          finishedAt: null,
          outputUrl: null,
          receiptUrl: null,
        },
      },
    });
  });
  await page.addInitScript(() =>
    localStorage.setItem(
      'pascap-steady-range-limits',
      JSON.stringify({ maxJolts: 3, movement: [1, 10], flightSpeed: [0, 20] }),
    ),
  );
  await page.goto(`/?project=${PROJECT_ID}`);
  await ready(page);
  await page.getByRole('button', { name: 'Hand off to an assistant' }).click();
  const dialog = page.getByRole('dialog', { name: 'Hand off' });
  const readiness = dialog.getByRole('region', { name: 'What PasCap can use' });
  await expect(readiness).toContainText('2 video recordings prepared');
  await expect(readiness).toContainText('Camera motion not analyzed for 1 recording');
  await expect(readiness).toContainText('No music in this project');
  await expect(readiness).toContainText('An export is running');
  await readiness.getByRole('button', { name: 'Analyze 1' }).click();
  await expect(readiness).toContainText('1 analyzing');
  expect(analyzed).toEqual([assets[1]!.id]);
  const connection = dialog.getByRole('region', { name: 'Assistant connection' });
  await expect(connection).toContainText('Visual Studio Code called PasCap just now');
  await connection.getByText('How to connect').click();
  await expect(connection).toContainText('Point an MCP client at http://127.0.0.1:4318/mcp');
  await expect(connection.getByLabel('VS Code MCP configuration')).toContainText(
    '"Authorization": "Bearer ${input:pascap-token}"',
  );
  await expect(connection).toContainText('after updating PasCap, restart its server in your client');

  await dialog.getByLabel('What should it make?').fill('A calm cut of the lake');
  await dialog.getByLabel('Target length (s)').fill('30');
  await dialog.getByLabel('Most clips').fill('0.5');
  await expect(dialog.getByText('Enter a whole number from 1 to 1000.')).toBeVisible();
  const confirm = dialog.getByRole('button', { name: 'Hand off', exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Most clips').fill('');
  // Source preview's steady-range limits go with the brief, those left at their default as null.
  const limits = dialog.getByRole('checkbox', { name: 'Steady ranges as in Source preview' });
  await expect(limits).toBeChecked();
  await expect(dialog.getByText('Jolts below 3 · movement from 1 %/s · any flight speed')).toBeVisible();
  // Unchecked, the summary shows the defaults the assistant would use instead.
  await limits.uncheck();
  await expect(dialog.getByText('Jolts below 2 · any movement · any flight speed')).toBeVisible();
  await limits.check();
  await expect(dialog.getByText('Jolts below 3 · movement from 1 %/s · any flight speed')).toBeVisible();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.assistant-banner.editing')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hand off to an assistant' })).toBeDisabled();
  expect(memory.session?.view?.brief).toEqual({
    notes: 'A calm cut of the lake',
    musicTrackId: null,
    musicId: null,
    targetSeconds: 30,
    maxJolts: 3,
    minMovement: 1,
    maxMovement: null,
    minFlightSpeed: null,
    maxFlightSpeed: null,
    maxClips: null,
    // No style is registered: the brief aims at Auto's generic balance.
    style: null,
  });

  // The assistant edits, then finishes with notes.
  memory.seed(project([30], 2));
  memory.session = {
    ...memory.session!,
    view: {
      ...memory.session!.view!,
      edits: [{ revision: 2, at: '2026-10-21T10:02:00.000Z', commands: 1, summary: 'bookmark-add', frame: 30 }],
      active: false,
      endedAt: '2026-10-21T10:03:00.000Z',
      endedBy: 'assistant',
      notes: 'Marked the first cut.',
      expiresAt: null,
    },
  };
  const ended = page.getByRole('region', { name: 'Assistant session summary' });
  await expect(ended).toContainText('The assistant finished · 1 edit');
  await expect(ended).toContainText('Marked the first cut.');
  await expect.poll(() => bookmarks(page)).toEqual([30]);
  await ended.getByText('Edit log').click();
  await expect(ended.getByRole('listitem')).toContainText(['bookmark added']);
  await page.evaluate(() => window.pascapLab!.engine.seek(0));
  await ended.getByRole('button', { name: 'Go to the edit at 00:01:00' }).click();
  await expect.poll(() => page.evaluate(() => window.pascapLab!.engine.diagnostics().frame)).toBe(30);

  await ended.getByRole('button', { name: 'Open as new project' }).click();
  await expect(page).toHaveURL(/project=browser-project-1/);
  await expect(page.locator('.assistant-banner')).toHaveCount(0);
  expect(await bookmarks(page)).toEqual([]);
  expect(memory.snapshot('browser-project-1').title).toBe('Assistant · memory-only (before assistant)');
  expect(memory.snapshot().bookmarks).toEqual([30]);
});

test('takes, restores and opens checkpoints from the editor, and refuses a restore during an assistant session', async ({
  page,
}) => {
  await page.goto(`/?project=${PROJECT_ID}`);
  await ready(page);
  const dialog = page.getByRole('dialog', { name: 'Checkpoints' });
  const open = async (): Promise<void> => {
    await page.getByRole('button', { name: 'Checkpoints', exact: true }).click();
    await expect(dialog).toBeVisible();
  };

  await open();
  await expect(dialog).toContainText('No checkpoint yet.');
  await dialog.getByLabel('Name (optional)').fill('Before bookmarks');
  await dialog.getByRole('button', { name: 'Checkpoint', exact: true }).click();
  await expect(dialog.getByRole('list', { name: 'Checkpoints' }).getByRole('listitem')).toHaveCount(1);
  await expect(dialog).toContainText('Before bookmarks');
  await expect(dialog.getByLabel('Name (optional)')).toHaveValue('');
  await dialog.getByRole('button', { name: 'Close' }).click();

  await page.evaluate(() => window.pascapLab!.engine.seek(30));
  await page.getByRole('region', { name: 'Video timeline', exact: true }).focus();
  await page.keyboard.press('m');
  await expect.poll(() => bookmarks(page)).toEqual([30]);

  // Restore replaces the project in one new revision, after checkpointing the current state.
  await open();
  await dialog.getByRole('button', { name: /^Restore the checkpoint of / }).click();
  await expect.poll(() => bookmarks(page)).toEqual([]);
  await expect(dialog.getByRole('list', { name: 'Checkpoints' }).getByRole('listitem')).toHaveCount(2);
  await expect(dialog).toContainText('Before restoring');
  expect(memory.snapshot().revision).toBe(3);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();

  // Content that is already kept is not kept again, although a restore bumped the revision.
  const items = dialog.getByRole('list', { name: 'Checkpoints' }).getByRole('listitem');
  await dialog.getByRole('button', { name: 'Checkpoint', exact: true }).click();
  await expect(dialog).toContainText('Nothing changed since \u201cBefore bookmarks\u201d');
  await expect(items).toHaveCount(2);
  await items
    .filter({ hasText: 'Before bookmarks' })
    .getByRole('button', { name: /^Restore the checkpoint of / })
    .click();
  await expect.poll(() => memory.snapshot().revision).toBe(4);
  await expect(items).toHaveCount(2);

  // Opening a checkpoint leaves this project alone and opens a copy.
  await dialog
    .getByRole('listitem')
    .filter({ hasText: 'Before bookmarks' })
    .getByRole('button', { name: /^Open the checkpoint of / })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Project title' })).toHaveValue(
    /^Assistant · memory-only \(Before bookmarks\)$/,
  );
  expect(memory.snapshot().revision).toBe(4);

  // An assistant session refuses a restore with its reason.
  await page.goto(`/?project=${PROJECT_ID}`);
  await ready(page);
  memory.session = session(0);
  await expect(page.locator('.assistant-banner.editing')).toBeVisible();
  await open();
  const restore = dialog.getByRole('button', { name: /^Restore the checkpoint of / }).first();
  await expect(restore).toHaveAttribute('aria-disabled', 'true');
  await expect(restore).toHaveAttribute('title', /take over before restoring/);
  await restore.click({ force: true });
  expect(memory.snapshot().revision).toBe(4);
});
