import { describe, expect, it } from 'vitest';
import { createAdjustment } from '../../src/shared/grade.js';
import { createClip, createLayer, createProject, projectSchema, type ProjectDocument } from '../../src/shared/model.js';
import { followedItem, followedItemAt, type TimelineSelection } from '../../src/web/follow-playhead.js';

/** Track 1 holds a (0–30) and b (50–80), Track 2 holds c (10–25); adjustments x (5–15) and y (55–70). */
function project(): ProjectDocument {
  const document = createProject('follow', 'Follow');
  document.media.videoIds = ['recording'];
  document.layers[0]!.ripple = false;
  document.layers.push(createLayer('upper', 'Track 2', false));
  document.clips = [
    createClip('a', 'recording', 0, 30),
    { ...createClip('b', 'recording', 0, 30), start: 50 },
    { ...createClip('c', 'recording', 0, 15, 'upper'), start: 10 },
  ];
  document.layers[0]!.transitions = [{ leftId: 'a', rightId: 'b', type: 'cut', duration: 0 }];
  document.adjustments = [createAdjustment('x', 5, 10), createAdjustment('y', 55, 15)];
  return projectSchema.parse(document);
}

const none: TimelineSelection = { clip: null, clipGroup: [], adjustments: [], transitions: [] };
const base = project().layers[0]!.id;

describe('the selection that follows the playhead', () => {
  it('is one clip on its track, or one adjustment', () => {
    const document = project();
    expect(followedItem(document, { ...none, clip: 'c' }, null)).toEqual({ kind: 'clip', id: 'c', layerId: 'upper' });
    expect(followedItem(document, { ...none, adjustments: ['y'] }, null)).toEqual({ kind: 'adjustment', id: 'y' });
  });

  it('is nothing when several items or a transition are selected', () => {
    const document = project();
    expect(followedItem(document, { ...none, clip: 'a', clipGroup: ['a', 'c'] }, null)).toBeNull();
    expect(followedItem(document, { ...none, clip: 'a', adjustments: ['x'] }, null)).toBeNull();
    expect(followedItem(document, { ...none, adjustments: ['x', 'y'] }, null)).toBeNull();
    expect(followedItem(document, { ...none, clip: 'a', transitions: ['a'] }, null)).toBeNull();
  });

  it('is what a gap cleared only while nothing is selected', () => {
    const document = project();
    const cleared = { kind: 'clip' as const, id: null, layerId: base };
    expect(followedItem(document, none, cleared)).toBe(cleared);
    expect(followedItem(document, { ...none, adjustments: ['x'] }, cleared)).toEqual({ kind: 'adjustment', id: 'x' });
    expect(followedItem(document, none, null)).toBeNull();
  });
});

describe('the item at a settled playhead', () => {
  it('is the clip of the same track, never another track, and null in a gap', () => {
    const document = project();
    const a = { kind: 'clip' as const, id: 'a', layerId: base };
    expect(followedItemAt(document, a, 20)).toBe('a');
    expect(followedItemAt(document, a, 60)).toBe('b');
    expect(followedItemAt(document, a, 40)).toBeNull();
    expect(followedItemAt(document, { kind: 'clip', id: 'c', layerId: 'upper' }, 60)).toBeNull();
  });

  it('is the adjustment at that frame, or null', () => {
    const document = project();
    const x = { kind: 'adjustment' as const, id: 'x' };
    expect(followedItemAt(document, x, 60)).toBe('y');
    expect(followedItemAt(document, x, 30)).toBeNull();
  });
});
