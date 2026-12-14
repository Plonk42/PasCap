import { describe, expect, it } from 'vitest';
import { omittedStretches } from '../../src/web/omitted-hatching.js';

describe('omitted stretches', () => {
  it('hatches nothing when no range is kept: the whole recording is available', () => {
    expect(omittedStretches([], 120)).toEqual([]);
  });

  it('hatches the head, every gap between kept ranges and the tail', () => {
    expect(
      omittedStretches(
        [
          { sourceIn: 10, sourceOut: 30 },
          { sourceIn: 60, sourceOut: 90 },
        ],
        120,
      ),
    ).toEqual([
      { from: 0, to: 10 },
      { from: 30, to: 60 },
      { from: 90, to: 120 },
    ]);
    expect(omittedStretches([{ sourceIn: 0, sourceOut: 120 }], 120)).toEqual([]);
  });

  it('accepts a range being drawn out of order and over a kept one', () => {
    expect(
      omittedStretches(
        [
          { sourceIn: 50, sourceOut: 70 },
          { sourceIn: 0, sourceOut: 20 },
          { sourceIn: 60, sourceOut: 100 },
        ],
        120,
      ),
    ).toEqual([
      { from: 20, to: 50 },
      { from: 100, to: 120 },
    ]);
  });
});
