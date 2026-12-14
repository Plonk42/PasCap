import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectStore } from '../../src/server/storage.js';
import { createColorSettings } from '../../src/shared/color.js';
import { adjustmentColor } from '../../src/shared/composition.js';
import { gradeColorAt, GRADE_SETTINGS, MAX_GRADE_KEYFRAMES } from '../../src/shared/grade.js';
import { evaluateLayerSetting, uniformKeyframe, type Interpolation } from '../../src/shared/keyframes.js';
import { PROJECT_SCHEMA_VERSION, projectSchema, type ProjectDocument } from '../../src/shared/model.js';
import { evaluateSpatial, SPATIAL_CHANNELS } from '../../src/shared/spatial.js';
import { calculateLayout } from '../../src/shared/timeline.js';
import {
  missingMigrations,
  OLDEST_PROJECT_SCHEMA_VERSION,
  upgradeProject,
} from '../../src/shared/project-migrations.js';

const FIXTURES = path.join(import.meta.dirname, '../fixtures/projects');
/** Projects saved before schema 28, with track Color or British field names: rejected, never upgraded. */
const UNSUPPORTED = path.join(FIXTURES, 'unsupported');
const temporary: string[] = [];

/** A saved project's adjustments as an upgrade turns them on. */
function turnedOn(saved: ProjectDocument): ProjectDocument['adjustments'] {
  return saved.adjustments.map((item) => ({ ...item, enabled: true }));
}

/** A saved project's library as an upgrade gives it: no images. */
function withoutImages(saved: ProjectDocument): ProjectDocument['media'] {
  return { ...saved.media, imageIds: [] };
}

interface SavedKey {
  frame: number;
  values: Record<string, number | null>;
  easing: Record<string, Interpolation | null>;
  reset?: boolean;
}

/** Schema-32 keyframes as schema 33 opens them: a setting first keyed by a default keyframe holds its base just before. */
function ordinaryKeys<K extends SavedKey>(keys: readonly K[], base: object): K[] {
  const result = keys.map(({ reset: _reset, ...key }) => structuredClone(key) as K);
  const first = (setting: string) => keys.find((key) => key.values[setting] !== null);
  for (const setting of Object.keys(keys[0]?.values ?? {})) {
    const key = first(setting);
    if (!key?.reset || key.frame === 0) continue;
    let held = result.find((item) => item.frame === key.frame - 1);
    if (!held) {
      const none = Object.fromEntries(Object.keys(key.values).map((name) => [name, null]));
      held = { frame: key.frame - 1, values: { ...none }, easing: { ...none } } as K;
      result.push(held);
    }
    held.values[setting] = (base as Record<string, number>)[setting]!;
    held.easing[setting] = 'hold';
  }
  return result.sort((left, right) => left.frame - right.frame);
}

/** A grade as schema 34 opens an earlier one: Shadow tint neutral and keyed nowhere. */
function shadowTinted<G extends { color: object; keyframes: readonly SavedKey[] }>(grade: G): G {
  return {
    ...grade,
    color: { ...grade.color, shadowTint: 0 },
    keyframes: grade.keyframes.map((key) => ({
      ...key,
      values: { ...key.values, shadowTint: null },
      easing: { ...key.easing, shadowTint: null },
    })),
  };
}

/** The keyframes of a saved project as this build opens them, with a neutral Shadow tint. */
function ordinary(saved: ProjectDocument): Pick<ProjectDocument, 'clips' | 'adjustments' | 'layers'> {
  return {
    clips: saved.clips.map((clip) => ({
      ...clip,
      grade: shadowTinted({ ...clip.grade, keyframes: ordinaryKeys(clip.grade.keyframes, clip.grade.color) }),
    })),
    adjustments: saved.adjustments.map((item) =>
      shadowTinted({ ...item, keyframes: ordinaryKeys(item.keyframes, item.color) }),
    ),
    layers: saved.layers.map((layer) => ({
      ...layer,
      transform: { ...layer.transform, keyframes: ordinaryKeys(layer.transform.keyframes, layer.transform.base) },
    })),
  };
}

/** A setting as schema 32 evaluated it: before a leading default keyframe it kept its unkeyed value. */
function savedValue(keys: readonly SavedKey[], setting: string, frame: number, base: number): number {
  const first = keys.find((key) => key.values[setting] !== null);
  if (first?.reset && frame < first.frame) return base;
  return evaluateLayerSetting({ keyframes: keys }, setting, frame, base);
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('project compatibility', () => {
  it('upgrades every supported schema version step by step to the current one', () => {
    expect(OLDEST_PROJECT_SCHEMA_VERSION).toBeLessThanOrEqual(PROJECT_SCHEMA_VERSION);
    expect(missingMigrations()).toEqual([]);
  });

  it('keeps a frozen project file for every supported schema version', async () => {
    const names = (await readdir(FIXTURES)).filter((name) => name.endsWith('.json')).sort();
    expect(names).toEqual(
      Array.from(
        { length: PROJECT_SCHEMA_VERSION - OLDEST_PROJECT_SCHEMA_VERSION + 1 },
        (_, index) => `schema-${OLDEST_PROJECT_SCHEMA_VERSION + index}.json`,
      ).sort(),
    );
  });

  it('opens every frozen project file with this build without rewriting it', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pascap-compatibility-'));
    temporary.push(dataDir);
    await mkdir(path.join(dataDir, 'projects'));
    const store = new ProjectStore(dataDir);
    for (const name of (await readdir(FIXTURES)).filter((entry) => entry.endsWith('.json'))) {
      const bytes = await readFile(path.join(FIXTURES, name), 'utf8');
      const saved = JSON.parse(bytes) as { id: string; schemaVersion: number };
      const filename = path.join(dataDir, 'projects', `${saved.id}.json`);
      await writeFile(filename, bytes);
      const loaded = await store.load(saved.id);
      expect(loaded.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
      expect(loaded.clips.length).toBeGreaterThan(0);
      expect(await readFile(filename, 'utf8')).toBe(bytes);
      await rm(filename);
    }
  });

  it('keeps the adjustments, clip grades and Transform Opacity of a schema-28 project through the load', async () => {
    const saved = JSON.parse(await readFile(path.join(FIXTURES, 'schema-28.json'), 'utf8')) as ProjectDocument;
    const loaded = projectSchema.parse(upgradeProject(saved));
    expect(loaded).toEqual({
      ...saved,
      ...ordinary(saved),
      schemaVersion: PROJECT_SCHEMA_VERSION,
      media: withoutImages(saved),
      selectsDone: [],
      videoRates: {},
      adjustments: turnedOn({ ...saved, ...ordinary(saved) }),
    });
    expect(loaded.adjustments.length).toBeGreaterThan(1);
    expect(loaded.adjustments[0]!.keyframes.length).toBeGreaterThan(0);
    expect(loaded.layers[0]!.transform.base.opacity).toBeLessThan(1);
    expect(loaded.clips.some((clip) => clip.grade.keyframes.length > 0)).toBe(true);
  });

  it('opens schema-28 projects with every recording still to review, and keeps schema-29 done marks', async () => {
    const saved = JSON.parse(await readFile(path.join(FIXTURES, 'schema-28.json'), 'utf8')) as Record<string, unknown>;
    const before = structuredClone(saved);
    expect(projectSchema.parse(upgradeProject(saved)).selectsDone).toEqual([]);
    expect(saved).toEqual(before);
    const marked = JSON.parse(await readFile(path.join(FIXTURES, 'schema-29.json'), 'utf8')) as ProjectDocument;
    expect(marked.selectsDone.length).toBeGreaterThan(0);
    expect(projectSchema.parse(upgradeProject(marked))).toEqual({
      ...marked,
      ...ordinary(marked),
      schemaVersion: PROJECT_SCHEMA_VERSION,
      media: withoutImages(marked),
      videoRates: {},
      adjustments: turnedOn({ ...marked, ...ordinary(marked) }),
    });
  });

  it('plays schema-29 recordings at the project rate, and keeps the frame rates of schema-30 recordings', async () => {
    const older = projectSchema.parse(
      upgradeProject(JSON.parse(await readFile(path.join(FIXTURES, 'schema-29.json'), 'utf8'))),
    );
    const saved = JSON.parse(await readFile(path.join(FIXTURES, 'schema-30.json'), 'utf8')) as ProjectDocument;
    const [mediaId, rate] = Object.entries(saved.videoRates)[0]!;
    expect(rate).toEqual({ numerator: 60, denominator: 1 });
    expect(projectSchema.parse(upgradeProject(saved))).toEqual({
      ...saved,
      ...ordinary(saved),
      schemaVersion: PROJECT_SCHEMA_VERSION,
      media: withoutImages(saved),
      adjustments: turnedOn({ ...saved, ...ordinary(saved) }),
    });
    const duration = (project: ProjectDocument) =>
      calculateLayout(project).clips.find((placed) => placed.clip.mediaId === mediaId)!.duration;
    // 60 fps footage plays in real time: about two recording frames per project frame.
    expect(duration(saved)).toBe(Math.round(duration(older) / (60 / (30000 / 1001))));
    expect(duration({ ...saved, videoRates: {} })).toBe(duration(older));
  });

  it('opens schema-30 adjustments turned on, and keeps schema-31 adjustments turned off with their grade', async () => {
    const older = JSON.parse(await readFile(path.join(FIXTURES, 'schema-30.json'), 'utf8')) as ProjectDocument;
    const upgraded = projectSchema.parse(upgradeProject(older));
    expect(upgraded.adjustments.every((item) => item.enabled)).toBe(true);
    const saved = JSON.parse(await readFile(path.join(FIXTURES, 'schema-31.json'), 'utf8')) as ProjectDocument;
    const loaded = projectSchema.parse(upgradeProject(saved));
    expect(loaded).toEqual({
      ...saved,
      ...ordinary(saved),
      schemaVersion: PROJECT_SCHEMA_VERSION,
      media: withoutImages(saved),
    });
    const off = loaded.adjustments.find((item) => !item.enabled)!;
    expect(off).toEqual({ ...upgraded.adjustments.find((item) => item.id === off.id)!, enabled: false });
    expect(adjustmentColor(upgraded, off.start)).not.toEqual(createColorSettings());
    expect(adjustmentColor(loaded, off.start)).toEqual(createColorSettings());
  });

  it('opens schema-31 projects without images, and keeps the images of schema-32 projects', async () => {
    const older = JSON.parse(await readFile(path.join(FIXTURES, 'schema-31.json'), 'utf8')) as Record<string, unknown>;
    const before = structuredClone(older);
    expect(projectSchema.parse(upgradeProject(older)).media.imageIds).toEqual([]);
    expect(older).toEqual(before);
    const saved = JSON.parse(await readFile(path.join(FIXTURES, 'schema-32.json'), 'utf8')) as ProjectDocument;
    expect(saved.media.imageIds.length).toBeGreaterThan(0);
    expect(projectSchema.parse(upgradeProject(saved))).toEqual({
      ...saved,
      ...ordinary(saved),
      schemaVersion: PROJECT_SCHEMA_VERSION,
    });
  });

  it('opens schema-32 default keyframes as ordinary keyframes that show every frame the same', async () => {
    const saved = JSON.parse(await readFile(path.join(FIXTURES, 'schema-32.json'), 'utf8')) as ProjectDocument;
    const loaded = projectSchema.parse(upgradeProject(saved));
    const savedLook = saved.adjustments.find((item) => item.keyframes.some((key) => (key as SavedKey).reset))!;
    const look = loaded.adjustments.find((item) => item.id === savedLook.id)!;
    // Exposure was keyed before the default keyframe at 48; every other setting is now held one frame earlier.
    expect(look.keyframes.map((key) => key.frame)).toEqual([2, 47, 48]);
    expect(look.keyframes[1]!.values.exposure).toBeNull();
    expect(new Set(Object.values(look.keyframes[1]!.easing).filter(Boolean))).toEqual(new Set(['hold']));
    // Shadow tint came with schema 34: neutral before.
    for (let frame = 0; frame < look.duration; frame += 0.25)
      for (const setting of GRADE_SETTINGS)
        expect(gradeColorAt(look, frame)[setting]).toBe(
          setting in savedLook.color ? savedValue(savedLook.keyframes, setting, frame, savedLook.color[setting]) : 0,
        );
    expect(JSON.stringify(loaded)).not.toContain('"reset"');
    const frozen = JSON.parse(await readFile(path.join(FIXTURES, 'schema-33.json'), 'utf8')) as ProjectDocument;
    expect(projectSchema.parse(upgradeProject(frozen))).toEqual(loaded);
  });

  it('turns default keyframes of clip grades and Transform into ordinary ones, refusing a grade over its limit', async () => {
    const saved = JSON.parse(await readFile(path.join(FIXTURES, 'schema-32.json'), 'utf8')) as ProjectDocument;
    const NONE = Object.fromEntries(SPATIAL_CHANNELS.map((channel) => [channel, null]));
    const transformKey = (frame: number, values: Record<string, number>, reset: boolean) => ({
      ...uniformKeyframe(frame, { ...NONE, ...values }, 'hold'),
      reset,
    });
    const layer = saved.layers[0]!;
    layer.transform.base = { ...layer.transform.base, scale: 1.5, rotation: 20 };
    // Rotation is keyed at 29 already: Scale joins that keyframe; the default keyframe at 0 needs nothing.
    layer.transform.keyframes = [
      transformKey(0, { opacity: 0.5 }, true),
      transformKey(29, { rotation: 10 }, false),
      transformKey(30, { scale: 1, rotation: 0 }, true),
    ] as never;
    const clip = saved.clips[0]!;
    const gradeNone = Object.fromEntries(GRADE_SETTINGS.map((setting) => [setting, null]));
    clip.grade.color = { ...clip.grade.color, tint: 0.3 };
    clip.grade.keyframes = [{ ...uniformKeyframe(12, { ...gradeNone, tint: 0 }, 'hold'), reset: true }] as never;
    const loaded = projectSchema.parse(upgradeProject(saved));
    expect(loaded.layers[0]!.transform.keyframes).toEqual([
      uniformKeyframe(0, { ...NONE, opacity: 0.5 }, 'hold'),
      uniformKeyframe(29, { ...NONE, rotation: 10, scale: 1.5 }, 'hold'),
      uniformKeyframe(30, { ...NONE, scale: 1, rotation: 0 }, 'hold'),
    ]);
    for (let frame = 0; frame < 40; frame++) {
      const pose = evaluateSpatial(loaded.layers[0]!.transform, frame);
      for (const channel of SPATIAL_CHANNELS)
        expect(pose[channel]).toBe(
          savedValue(layer.transform.keyframes, channel, frame, layer.transform.base[channel]),
        );
    }
    expect(loaded.clips[0]!.grade.keyframes).toEqual([
      uniformKeyframe(11, { ...gradeNone, tint: 0.3 }, 'hold'),
      uniformKeyframe(12, { ...gradeNone, tint: 0 }, 'hold'),
    ]);
    clip.grade.keyframes = Array.from({ length: MAX_GRADE_KEYFRAMES }, (_, index) => ({
      ...uniformKeyframe(
        index * 2 + 2,
        { ...gradeNone, tint: index === 0 ? 0 : 0.1, exposure: index ? 0.2 : null },
        'linear',
      ),
      reset: index === 0,
    })) as never;
    expect(() => upgradeProject(saved)).toThrow(
      `Clip ${clip.id} would need 65 keyframes, more than 64, to keep its default keyframes as ordinary ones.`,
    );
  });

  it('opens schema-33 grades with a neutral Shadow tint, and keeps the Shadow tint of schema-34 grades', async () => {
    const older = JSON.parse(await readFile(path.join(FIXTURES, 'schema-33.json'), 'utf8')) as ProjectDocument;
    const before = structuredClone(older);
    const upgraded = projectSchema.parse(upgradeProject(older));
    expect(upgraded).toEqual({ ...older, ...ordinary(older), schemaVersion: PROJECT_SCHEMA_VERSION });
    expect(older).toEqual(before);
    for (const clip of upgraded.clips) expect(gradeColorAt(clip.grade, 0).shadowTint).toBe(0);
    const saved = JSON.parse(await readFile(path.join(FIXTURES, 'schema-34.json'), 'utf8')) as ProjectDocument;
    const tinted = saved.clips.find((clip) => clip.grade.color.shadowTint !== 0)!;
    expect(tinted.grade.keyframes.some((key) => key.values.shadowTint !== null)).toBe(true);
    expect(projectSchema.parse(upgradeProject(saved))).toEqual(saved);
  });

  it('rejects projects saved with track Color or British field names, with the reason, and leaves their files unchanged', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pascap-compatibility-'));
    temporary.push(dataDir);
    await mkdir(path.join(dataDir, 'projects'));
    const store = new ProjectStore(dataDir);
    const names = (await readdir(UNSUPPORTED)).filter((entry) => entry.endsWith('.json'));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const bytes = await readFile(path.join(UNSUPPORTED, name), 'utf8');
      const saved = JSON.parse(bytes) as { id: string; schemaVersion: number };
      expect(saved.schemaVersion).toBeLessThan(OLDEST_PROJECT_SCHEMA_VERSION);
      const filename = path.join(dataDir, 'projects', `${saved.id}.json`);
      await writeFile(filename, bytes);
      await expect(store.load(saved.id)).rejects.toThrow(
        saved.schemaVersion < 27 ? 'track Color, which PasCap replaced' : 'renamed to American English',
      );
      expect(await readFile(filename, 'utf8')).toBe(bytes);
      expect(await readdir(path.join(dataDir, 'projects'))).toEqual([`${saved.id}.json`]);
      await rm(filename);
    }
  });

  it('rejects versions outside the supported range with the reason', () => {
    expect(() => upgradeProject({ schemaVersion: OLDEST_PROJECT_SCHEMA_VERSION - 1 })).toThrow('cannot be upgraded');
    expect(() => upgradeProject({ schemaVersion: PROJECT_SCHEMA_VERSION + 1 })).toThrow(
      'saved by a newer PasCap version',
    );
    expect(() => upgradeProject({ schemaVersion: '27' })).toThrow('Unsupported project schema version 27');
    expect(() => upgradeProject(null)).toThrow('Unsupported project schema version missing or invalid');
    expect(() => upgradeProject({ schemaVersion: 1 }, 'export snapshot')).toThrow(
      'Unsupported export snapshot schema version 1',
    );
  });
});
