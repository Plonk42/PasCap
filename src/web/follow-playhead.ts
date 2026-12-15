import { adjustmentAt } from '../shared/grade.js';
import type { ProjectDocument } from '../shared/model.js';
import { calculateLayout } from '../shared/timeline.js';

/** The one selected clip (on its track) or adjustment that follows the playhead; `id` is null once a gap cleared it. */
export type FollowedItem =
  { kind: 'clip'; id: string | null; layerId: string } | { kind: 'adjustment'; id: string | null };

export interface TimelineSelection {
  clip: string | null;
  clipGroup: readonly string[];
  adjustments: readonly string[];
  transitions: readonly string[];
}

/** What follows the playhead: one selected clip or adjustment, else the item a gap cleared while nothing is selected. */
export function followedItem(
  document: ProjectDocument,
  selection: TimelineSelection,
  cleared: FollowedItem | null,
): FollowedItem | null {
  const { clip, clipGroup, adjustments, transitions } = selection;
  if (clipGroup.length || transitions.length) return null;
  if (clip !== null) {
    const layerId = document.clips.find((item) => item.id === clip)?.layerId;
    return layerId && !adjustments.length ? { kind: 'clip', id: clip, layerId } : null;
  }
  if (adjustments.length === 1) return { kind: 'adjustment', id: adjustments[0]! };
  return adjustments.length ? null : cleared;
}

/** The item of the same kind, and track for a clip, at `frame`; null in a gap. The followed one wins an overlap. */
export function followedItemAt(document: ProjectDocument, item: FollowedItem, frame: number): string | null {
  if (item.kind === 'adjustment') return adjustmentAt(document.adjustments, frame)?.id ?? null;
  const covering = calculateLayout(document).clips.filter(
    ({ clip, start, end }) => clip.layerId === item.layerId && start <= frame && frame < end,
  );
  return (covering.find(({ clip }) => clip.id === item.id) ?? covering[0])?.clip.id ?? null;
}
