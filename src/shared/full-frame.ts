import { z } from 'zod';

/** The graded frame, then each Original preview: without Color and Detail, clip grades or adjustments. */
export const FULL_FRAME_VARIANTS = ['graded', 'all', 'clip', 'adjustment'] as const;
export const fullFrameVariantSchema = z.enum(FULL_FRAME_VARIANTS);
export type FullFrameVariant = z.infer<typeof fullFrameVariantSchema>;

/** Without a GPU, heavy local tone takes about 15 s per 4K variant. */
export const FULL_FRAME_RENDER_TIMEOUT_MS = 5 * 60_000;

/** Where the editor reads one image of a full-resolution render. */
export function fullFrameUrl(key: string, variant: FullFrameVariant): string {
  return `/api/full-frame/${encodeURIComponent(key)}/${variant}`;
}
