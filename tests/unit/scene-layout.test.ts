import { describe, expect, it } from 'vitest';
import { frameLayout, layoutSimilarity } from '../../src/shared/scene-layout.js';
import type { AnalysisFrame } from '../../src/shared/white-balance.js';
import { flat, frame, scene } from './analysis-fixtures.js';

const similarity = (left: AnalysisFrame, right: AnalysisFrame) =>
  layoutSimilarity(frameLayout(left), frameLayout(right));

describe('scene layout', () => {
  it('sees one scene through exposure, white balance and contrast, and tells scenes apart', () => {
    const base = frame(scene(3));
    expect(similarity(base, frame(scene(3, { gain: 0.4, light: [1.3, 1, 0.7] })))).toBeGreaterThan(0.95);
    expect(similarity(base, frame(flat(scene(3))))).toBeGreaterThan(0.9);
    for (const seed of [4, 9, 30]) expect(similarity(base, frame(scene(seed)))).toBeLessThan(0.4);
    expect(
      similarity(
        base,
        frame(() => [0.2, 0.2, 0.2]),
      ),
    ).toBe(0);
  });
});
