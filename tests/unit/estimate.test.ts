import { describe, expect, it } from 'vitest';
import { analyzeAutoAdjust, autoAdjustFrames, scaleCorrection } from '../../src/shared/auto-adjust.js';
import { applyCommand } from '../../src/shared/commands.js';
import { detailFrames, measureDetail, suggestDetail } from '../../src/shared/detail-estimate.js';
import { createClip, createProject, projectSchema, type ProjectDocument } from '../../src/shared/model.js';
import { operationNamed } from '../../src/shared/operations/index.js';
import { calculateLayout } from '../../src/shared/timeline.js';
import {
  frameIlluminant,
  poolWhiteBalance,
  whiteBalanceWindow,
  type AnalysisFrame,
} from '../../src/shared/white-balance.js';
import { runOperation, runners } from '../../src/server/operations/index.js';

type Context = Parameters<typeof runners.estimate>[0];

/** A deterministic pseudo-random number in [0, 1). */
function hash(value: number): number {
  const x = Math.sin(value * 12.9898) * 43_758.5453;
  return x - Math.floor(x);
}

/** Colored patches under a blue cast, darker and flatter as `seed` grows a little. */
function patches(seed: number, width = 64, height = 36): AnalysisFrame {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const patch = Math.floor(x / 8) * 7 + Math.floor(y / 6) * 3;
      const level = 70 + 90 * hash(patch) - seed;
      const offset = (y * width + x) * 4;
      data[offset] = Math.round(level * (0.7 + 0.5 * hash(patch + 1)));
      data[offset + 1] = Math.round(level * (0.8 + 0.4 * hash(patch + 2)));
      data[offset + 2] = Math.min(255, Math.round(level * (1 + 0.5 * hash(patch + 3))));
      data[offset + 3] = 255;
    }
  return { width, height, data };
}

function fixture() {
  const base = createProject('estimate', 'Estimate');
  const project: ProjectDocument = projectSchema.parse({
    ...base,
    media: { videoIds: ['rec-1', 'rec-2'], audioIds: [], imageIds: [] },
    clips: [createClip('a', 'rec-1', 0, 300), { ...createClip('b', 'rec-2', 100, 200), start: 300 }],
    layers: [{ ...base.layers[0]!, transitions: [{ leftId: 'a', rightId: 'b', type: 'cut', duration: 0 }] }],
  });
  const reads: { mediaId: string; frames: number[] }[] = [];
  const lumaReads: number[][] = [];
  const context = {
    projects: { load: async () => project },
    library: { get: (id: string) => ({ id, name: `${id}.MP4`, metadata: { frameCount: 600 } }) },
    stills: {
      analysisFrames: async (mediaId: string, frames: number[]) => {
        reads.push({ mediaId, frames });
        return new Map(frames.map((frame) => [frame, patches(frame / 30)]));
      },
      lumaFrames: async (_: string, frames: number[]) => {
        lumaReads.push(frames);
        return frames.map(() => ({ width: 2, height: 2, data: new Uint8Array([0, 20, 40, 60]) }));
      },
    },
  } as unknown as Context;
  return { project, context, reads, lumaReads };
}

describe('estimate operation', () => {
  it('fits Auto adjust to the clip frames and returns the edit that applies it', async () => {
    const { project, context, reads } = fixture();
    const result = await runners.estimate(context, {
      projectId: project.id,
      kind: 'auto-adjust',
      clipId: 'a',
      applyAs: 'values',
      intensity: 80,
      commands: true,
    });
    const sourceFrames = autoAdjustFrames(0, 300);
    expect(reads).toEqual([{ mediaId: 'rec-1', frames: sourceFrames }]);
    const expected = scaleCorrection(analyzeAutoAdjust(sourceFrames.map((frame) => patches(frame / 30)))!, 0.8);
    expect(result.correction).toEqual(expected);
    expect(result.analyzed).toEqual({ description: 'the whole clip a', frames: 16 });
    expect(result.commands).toEqual([{ type: 'color-patch', clipIds: ['a'], settings: expected }]);
    expect(applyCommand(project, result.commands[0]!).clips[0]!.grade.color).toMatchObject(expected);
  });

  it('estimates white balance using the same project-frame window as the editor', async () => {
    const { project, context, reads } = fixture();
    const clip = calculateLayout(project).clips[0]!;
    const frame = 10;
    const result = await runners.estimate(context, {
      projectId: project.id,
      kind: 'white-balance',
      clipId: 'a',
      frame,
      applyAs: 'values',
      commands: true,
    });
    const expectedFrames = whiteBalanceWindow(clip, frame).map((position) =>
      clip.retiming.sourceAt(position - clip.start),
    );
    expect(reads).toEqual([{ mediaId: 'rec-1', frames: expectedFrames }]);
    expect(result.whiteBalance).toEqual(
      poolWhiteBalance(expectedFrames.map((source) => frameIlluminant(patches(source / 30)))),
    );
    expect(result.commands).toHaveLength(1);
  });

  it('writes separate whole-clip corrections when asked for one per shot', async () => {
    const { project, context } = fixture();
    const result = await runners.estimate(context, {
      projectId: project.id,
      kind: 'auto-adjust',
      clipIds: ['a', 'b'],
      applyAs: 'shots',
      commands: true,
    });
    expect(result.clips?.map(({ clipId, frames }) => [clipId, frames])).toEqual([
      ['a', 16],
      ['b', 16],
    ]);
    expect(result.commands).toHaveLength(2);
    expect(result.commands.map((command) => (command.type === 'color-patch' ? command.clipIds : null))).toEqual([
      ['a'],
      ['b'],
    ]);
  });

  it('estimates detail from proxy luma and suggests the clip detail settings', async () => {
    const { project, context, lumaReads } = fixture();
    const result = await runners.estimate(context, {
      projectId: project.id,
      kind: 'detail',
      clipId: 'a',
      applyAs: 'values',
      commands: true,
    });
    expect(lumaReads).toEqual([detailFrames(0, 300)]);
    expect(result.detail?.suggested).toEqual(
      suggestDetail(
        measureDetail(lumaReads[0]!.map(() => ({ width: 2, height: 2, data: new Uint8Array([0, 20, 40, 60]) }))),
      ),
    );
    expect(result.commands).toEqual([{ type: 'detail-patch', clipIds: ['a'], settings: result.detail!.suggested }]);
  });

  it('clearly rejects requests for the retired Match estimate kind', async () => {
    const { project, context } = fixture();
    await expect(
      runOperation(operationNamed('estimate'), context, {
        projectId: project.id,
        kind: 'match',
        clipId: 'a',
      }),
    ).rejects.toMatchObject({
      statusCode: 410,
      message: 'Color Match was removed; use kind auto-adjust to estimate Color corrections.',
    });
  });
});
