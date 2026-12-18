import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { COLOR_LOOK_REGISTRY } from '../../src/server/color-looks.js';
import { createConfig } from '../../src/server/config.js';
import { colorLooksFileSchema, MAX_SAVED_COLOR_LOOKS, type SavedColorLook } from '../../src/shared/color-looks.js';
import { colorAtIntensity, colorPreset } from '../../src/shared/color-presets.js';
import { createColorSettings } from '../../src/shared/color.js';
import { projectSchema, type ProjectDocument } from '../../src/shared/model.js';
import type { OperationName } from '../../src/shared/operations/index.js';

const headers = { host: '127.0.0.1:4318', 'x-pascap-client': 'preview-lab' };
const roots: string[] = [];
const services: Awaited<ReturnType<typeof createApp>>[] = [];

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pascap-color-looks-'));
  roots.push(root);
  const dataDir = path.join(root, 'cache');
  const config = createConfig({
    dataDir,
    webDir: path.join(root, 'absent-web'),
    port: 4318,
    allowedHosts: new Set(['127.0.0.1:4318']),
    allowedOrigins: new Set(['http://127.0.0.1:4318']),
    mediaRoots: [],
  });
  return { root, dataDir, config };
}

function op(name: OperationName, payload: object) {
  return { method: 'POST' as const, url: `/api/ops/${name}`, headers, payload };
}

async function open(config: ReturnType<typeof createConfig>) {
  const service = await createApp(config);
  services.push(service);
  return service;
}

async function createProjectWithAdjustment(app: Awaited<ReturnType<typeof createApp>>['app']) {
  const created = await app.inject(op('create_project', { title: 'Color look test' }));
  const project = projectSchema.parse(created.json<{ document: ProjectDocument }>().document);
  const edited = await app.inject(
    op('edit', {
      projectId: project.id,
      expectedRevision: project.revision,
      commands: [
        { type: 'adjustment-add', adjustmentId: 'adjustment-1', start: 0, duration: 30 },
        {
          type: 'layer-key-set',
          adjustmentId: 'adjustment-1',
          frame: 4,
          values: { exposure: 0.25 },
        },
      ],
    }),
  );
  expect(edited.statusCode, edited.body).toBe(200);
  return project.id;
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.app.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('saved Color looks', () => {
  it('persist independently, apply at intensity without changing keyframes, and survive rename and delete', async () => {
    const { dataDir, config } = await fixture();
    const styles = Buffer.from('legacy styles are not read or rewritten\n');
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, 'styles.json'), styles);
    const first = await open(config);
    const { app } = first;
    const projectId = await createProjectWithAdjustment(app);
    const before = (await app.inject(op('load_project', { projectId }))).json<{ document: ProjectDocument }>().document;
    const original = colorPreset('bright-alpine').color;
    const saved = await app.inject(op('save_color_look', { name: 'Alpine', color: original }));
    expect(saved.statusCode, saved.body).toBe(200);
    const { look } = saved.json<{ look: SavedColorLook }>();
    expect(look).toMatchObject({ name: 'Alpine', color: original });
    expect(look.id).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect((await stat(path.join(dataDir, COLOR_LOOK_REGISTRY))).mode & 0o777).toBe(0o600);

    const list = await app.inject(op('list_color_looks', {}));
    expect(list.json<{ looks: SavedColorLook[] }>().looks).toEqual([look]);
    const edit = await app.inject(
      op('edit', {
        projectId,
        expectedRevision: 2,
        commands: [{ type: 'color-patch', adjustmentId: 'adjustment-1', lookId: look.id, intensity: 42 }],
      }),
    );
    expect(edit.statusCode, edit.body).toBe(200);
    const loaded = await app.inject(op('load_project', { projectId }));
    const after = loaded.json<{ document: ProjectDocument }>().document;
    expect(after.adjustments[0]!.color).toEqual(colorAtIntensity(original, 0.42));
    expect(after.adjustments[0]!.keyframes).toEqual(before.adjustments[0]!.keyframes);
    expect(after.revision).toBe(3);

    await first.app.close();
    services.splice(services.indexOf(first), 1);
    const restarted = await open(config);
    expect((await restarted.app.inject(op('list_color_looks', {}))).json()).toEqual({ looks: [look] });
    const renamed = await restarted.app.inject(op('rename_color_look', { id: look.id, name: 'Alpine late light' }));
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json()).toMatchObject({ look: { id: look.id, name: 'Alpine late light', color: original } });
    const deleted = await restarted.app.inject(op('delete_color_look', { id: look.id }));
    expect(deleted.statusCode, deleted.body).toBe(200);
    expect(deleted.json()).toEqual({ id: look.id });
    expect((await restarted.app.inject(op('list_color_looks', {}))).json()).toEqual({ looks: [] });

    const rejected = await restarted.app.inject(
      op('edit', {
        projectId,
        expectedRevision: 3,
        commands: [{ type: 'color-patch', adjustmentId: 'adjustment-1', lookId: look.id }],
      }),
    );
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json<{ error: string }>().error).toContain(`No saved Color look ${look.id} is registered.`);
    expect(
      (await restarted.app.inject(op('load_project', { projectId }))).json<{ document: ProjectDocument }>().document,
    ).toEqual(after);
    expect(await readFile(path.join(dataDir, 'styles.json'))).toEqual(styles);
    const registry = JSON.parse(await readFile(path.join(dataDir, COLOR_LOOK_REGISTRY), 'utf8'));
    expect(registry).toEqual({ version: 1, looks: [] });
  });

  it('rejects duplicate names, unknown IDs, and look commands that target clips or combine fields', async () => {
    const { config } = await fixture();
    const { app } = await open(config);
    const projectId = await createProjectWithAdjustment(app);
    const saved = await app.inject(op('save_color_look', { name: 'Natural', color: createColorSettings() }));
    const { look } = saved.json<{ look: SavedColorLook }>();
    const duplicate = await app.inject(op('save_color_look', { name: 'natural', color: createColorSettings() }));
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json<{ error: string }>().error).toContain('already exists');
    const duplicateRename = await app.inject(op('rename_color_look', { id: look.id, name: 'NATURAL' }));
    expect(duplicateRename.statusCode).toBe(200);
    const unknownDelete = await app.inject(op('delete_color_look', { id: 'missing' }));
    expect(unknownDelete.statusCode).toBe(404);

    for (const command of [
      { type: 'color-patch', adjustmentId: 'adjustment-1', lookId: 'missing' },
      { type: 'color-patch', clipIds: ['clip-1'], lookId: look.id },
      { type: 'color-patch', adjustmentId: 'adjustment-1', lookId: look.id, settings: { exposure: 1 } },
    ]) {
      const rejected = await app.inject(op('edit', { projectId, expectedRevision: 2, commands: [command] }));
      expect(rejected.statusCode).toBe(422);
    }
    expect(
      (await app.inject(op('load_project', { projectId }))).json<{ document: ProjectDocument }>().document.revision,
    ).toBe(2);
  });

  it('serializes concurrent registry writes without losing looks', async () => {
    const { dataDir, config } = await fixture();
    const { app } = await open(config);
    const writes = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        app.inject(op('save_color_look', { name: `Look ${index}`, color: createColorSettings() })),
      ),
    );
    expect(writes.map((reply) => reply.statusCode)).toEqual(Array(8).fill(200));
    const listed = await app.inject(op('list_color_looks', {}));
    expect(listed.json<{ looks: SavedColorLook[] }>().looks.map((look) => look.name)).toEqual(
      Array.from({ length: 8 }, (_, index) => `Look ${index}`),
    );
    expect((await stat(path.join(dataDir, COLOR_LOOK_REGISTRY))).mode & 0o777).toBe(0o600);
  });

  it('preserves unsupported registries and enforces the 256-look limit', async () => {
    const { dataDir, config } = await fixture();
    const file = path.join(dataDir, COLOR_LOOK_REGISTRY);
    const unsupported = Buffer.from('{"version":2,"looks":[]}\n');
    await mkdir(dataDir, { recursive: true });
    await writeFile(file, unsupported);
    await expect(createApp(config)).rejects.toThrow('cannot be read by this version; it is left unchanged');
    expect(await readFile(file)).toEqual(unsupported);

    const looks = Array.from({ length: MAX_SAVED_COLOR_LOOKS }, (_, index) => ({
      id: `look-${index}`,
      name: `Look ${index}`,
      color: createColorSettings(),
    }));
    expect(colorLooksFileSchema.safeParse({ version: 1, looks }).success).toBe(true);
    await writeFile(file, `${JSON.stringify({ version: 1, looks })}\n`);
    const service = await open(config);
    const full = await service.app.inject(op('list_color_looks', {}));
    expect(full.json<{ looks: SavedColorLook[] }>().looks).toHaveLength(MAX_SAVED_COLOR_LOOKS);
    const unchanged = await readFile(file);
    const extra = await service.app.inject(
      op('save_color_look', { name: 'One too many', color: createColorSettings() }),
    );
    expect(extra.statusCode).toBe(409);
    expect(extra.json<{ error: string }>().error).toContain('limit of 256');
    expect(await readFile(file)).toEqual(unchanged);
  });
});
