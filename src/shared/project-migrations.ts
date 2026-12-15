import { MAX_GRADE_KEYFRAMES } from './grade.js';
import { PROJECT_SCHEMA_VERSION } from './model.js';
import { MAX_TRANSFORM_KEYFRAMES } from './spatial.js';

/** Oldest saved project schema this build still opens: the first one used for real editing. */
export const OLDEST_PROJECT_SCHEMA_VERSION: number = 28;

type SavedProject = Record<string, unknown>;
type Migration = (document: SavedProject) => SavedProject;

/** `MIGRATIONS[v]` upgrades a document saved with schema `v` to schema `v + 1`; it never mutates its input. */
const MIGRATIONS: Readonly<Partial<Record<number, Migration>>> = {
  // Schema 29 adds the recordings whose range selection is marked done: none yet.
  28: (document) => ({ ...document, selectsDone: [] }),
  // Schema 30 records recordings at other frame rates; earlier builds only imported project-rate ones.
  29: (document) => ({ ...document, videoRates: {} }),
  // Schema 31 lets adjustments be turned off; every earlier one grades.
  30: (document) => ({
    ...document,
    adjustments: Array.isArray(document.adjustments)
      ? document.adjustments.map((item: unknown) =>
          typeof item === 'object' && item !== null ? { ...item, enabled: true } : item,
        )
      : document.adjustments,
  }),
  // Schema 32 adds still images to the project's library: none yet.
  31: (document) => ({
    ...document,
    media:
      typeof document.media === 'object' && document.media !== null
        ? { ...document.media, imageIds: [] }
        : document.media,
  }),
  // Schema 33 removes default keyframes (#298) and keeps what they showed.
  32: withoutDefaultKeyframes,
  // Schema 34 adds Shadow tint (#342): neutral in every grade, keyed nowhere.
  33: withShadowTint,
};

type SavedKeyframe = {
  frame: number;
  values: Record<string, number | null>;
  easing: Record<string, string | null>;
  reset?: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const named = (value: unknown): string => (typeof value === 'string' ? value : '(unnamed)');
const isSavedKeyframe = (value: unknown): value is SavedKeyframe =>
  isRecord(value) && typeof value.frame === 'number' && isRecord(value.values) && isRecord(value.easing);

/**
 * Turns default keyframes into ordinary ones. A setting whose first keyframe was a default one kept its
 * unkeyed value before it, so it is keyed at that value with Hold one frame earlier: every frame looks the same.
 */
function ordinaryKeyframes(keys: unknown, base: unknown, limit: number, owner: string): unknown {
  if (!Array.isArray(keys) || !isRecord(base) || !keys.every(isSavedKeyframe)) return keys;
  const saved = keys as SavedKeyframe[];
  const next = saved.map(({ reset: _reset, ...key }) => ({
    ...key,
    values: { ...key.values },
    easing: { ...key.easing },
  }));
  for (const setting of new Set(saved.flatMap((key) => Object.keys(key.values)))) {
    const first = saved.find((key) => key.values[setting] !== null && key.values[setting] !== undefined);
    if (first?.reset !== true || first.frame === 0) continue;
    let before = next.find((key) => key.frame === first.frame - 1);
    if (!before) {
      const none = Object.fromEntries(Object.keys(first.values).map((name) => [name, null]));
      before = { frame: first.frame - 1, values: { ...none }, easing: { ...none } };
      next.push(before);
    }
    before.values[setting] = base[setting] as number;
    before.easing[setting] = 'hold';
  }
  if (next.length > limit)
    throw new Error(
      `${owner} would need ${next.length} keyframes, more than ${limit}, to keep its default keyframes as ordinary ones. Open it with the previous PasCap version and remove some keyframes.`,
    );
  return next.sort((left, right) => left.frame - right.frame);
}

function withoutDefaultKeyframes(document: SavedProject): SavedProject {
  const clips = Array.isArray(document.clips)
    ? document.clips.map((clip: unknown) =>
        isRecord(clip) && isRecord(clip.grade)
          ? {
              ...clip,
              grade: {
                ...clip.grade,
                keyframes: ordinaryKeyframes(
                  clip.grade.keyframes,
                  clip.grade.color,
                  MAX_GRADE_KEYFRAMES,
                  `Clip ${named(clip.id)}`,
                ),
              },
            }
          : clip,
      )
    : document.clips;
  const adjustments = Array.isArray(document.adjustments)
    ? document.adjustments.map((item: unknown) =>
        isRecord(item)
          ? {
              ...item,
              keyframes: ordinaryKeyframes(
                item.keyframes,
                item.color,
                MAX_GRADE_KEYFRAMES,
                `Adjustment ${named(item.id)}`,
              ),
            }
          : item,
      )
    : document.adjustments;
  const layers = Array.isArray(document.layers)
    ? document.layers.map((layer: unknown) =>
        isRecord(layer) && isRecord(layer.transform)
          ? {
              ...layer,
              transform: {
                ...layer.transform,
                keyframes: ordinaryKeyframes(
                  layer.transform.keyframes,
                  layer.transform.base,
                  MAX_TRANSFORM_KEYFRAMES,
                  `The Transform of track ${named(layer.name ?? layer.id)}`,
                ),
              },
            }
          : layer,
      )
    : document.layers;
  return { ...document, clips, adjustments, layers };
}

function gradeWithShadowTint<T extends Record<string, unknown>>(owner: T): T {
  const keyframes = Array.isArray(owner.keyframes)
    ? owner.keyframes.map((key: unknown) =>
        isSavedKeyframe(key)
          ? { ...key, values: { ...key.values, shadowTint: null }, easing: { ...key.easing, shadowTint: null } }
          : key,
      )
    : owner.keyframes;
  return { ...owner, ...(isRecord(owner.color) && { color: { ...owner.color, shadowTint: 0 } }), keyframes };
}

function withShadowTint(document: SavedProject): SavedProject {
  const clips = Array.isArray(document.clips)
    ? document.clips.map((clip: unknown) =>
        isRecord(clip) && isRecord(clip.grade) ? { ...clip, grade: gradeWithShadowTint(clip.grade) } : clip,
      )
    : document.clips;
  const adjustments = Array.isArray(document.adjustments)
    ? document.adjustments.map((item: unknown) => (isRecord(item) ? gradeWithShadowTint(item) : item))
    : document.adjustments;
  return { ...document, clips, adjustments };
}

/**
 * Schema 27 replaced track Color, Opacity and keyframes with clip grades, adjustments and Transform
 * Opacity, without an upgrade (owner decision, #286): earlier projects are rejected and left unchanged.
 */
const TRACK_COLOR_REMOVED = 27;
/** Schema 28 renamed saved fields to American English (`colour` to `color`), without an upgrade (owner decision, #292). */
const AMERICAN_SPELLING = 28;

export function supportedProjectVersions(): string {
  return OLDEST_PROJECT_SCHEMA_VERSION === PROJECT_SCHEMA_VERSION
    ? `version ${PROJECT_SCHEMA_VERSION}`
    : `versions ${OLDEST_PROJECT_SCHEMA_VERSION}–${PROJECT_SCHEMA_VERSION}`;
}

/** Every schema version without an upgrade step to the next one; empty when the chain is complete. */
export function missingMigrations(): number[] {
  return Array.from(
    { length: PROJECT_SCHEMA_VERSION - OLDEST_PROJECT_SCHEMA_VERSION },
    (_, index) => OLDEST_PROJECT_SCHEMA_VERSION + index,
  ).filter((version) => !MIGRATIONS[version]);
}

/**
 * Upgrades a saved project document to the current schema in memory, without validating it.
 * Throws for versions this build cannot open; the caller validates the result with `projectSchema`.
 */
export function upgradeProject(value: unknown, subject = 'project'): unknown {
  const rawVersion =
    typeof value === 'object' && value !== null && 'schemaVersion' in value ? value.schemaVersion : undefined;
  if (
    typeof rawVersion !== 'number' ||
    !Number.isInteger(rawVersion) ||
    rawVersion < OLDEST_PROJECT_SCHEMA_VERSION ||
    rawVersion > PROJECT_SCHEMA_VERSION
  ) {
    const version =
      typeof rawVersion === 'string' || typeof rawVersion === 'number' ? String(rawVersion) : 'missing or invalid';
    let reason = `Projects older than version ${OLDEST_PROJECT_SCHEMA_VERSION} cannot be upgraded.`;
    if (typeof rawVersion === 'number' && rawVersion > PROJECT_SCHEMA_VERSION)
      reason = 'It was saved by a newer PasCap version; update PasCap to open it.';
    else if (typeof rawVersion === 'number' && rawVersion < TRACK_COLOR_REMOVED)
      reason =
        'It grades with track Color, which PasCap replaced with clip grades and adjustments; it cannot be upgraded and is left unchanged.';
    else if (typeof rawVersion === 'number' && rawVersion < AMERICAN_SPELLING)
      reason =
        'It uses British field names such as "colour", which PasCap renamed to American English ("color"); it cannot be upgraded and is left unchanged.';
    throw new Error(
      `Unsupported ${subject} schema version ${version}; this build requires ${supportedProjectVersions()}. ${reason}`,
    );
  }
  let document = value as SavedProject;
  for (let version = rawVersion; version < PROJECT_SCHEMA_VERSION; version += 1) {
    const migrate = MIGRATIONS[version];
    if (!migrate) throw new Error(`No upgrade from project schema version ${version} to ${version + 1}.`);
    document = { ...migrate(document), schemaVersion: version + 1 };
  }
  return document;
}
