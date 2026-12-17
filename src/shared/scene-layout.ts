import { contentBox, LINEAR_CODES, LUMA, type AnalysisFrame } from './white-balance.js';

const GRID = { columns: 16, rows: 9 };

/** The log luma of a coarse grid over the frame's picture, letterbox left out; null for a uniform frame. */
export function frameLayout(frame: AnalysisFrame): number[] | null {
  const box = contentBox(frame);
  if (!box) return null;
  const { columns, rows } = GRID;
  const sums = new Float64Array(columns * rows);
  const counts = new Float64Array(columns * rows);
  const width = box.right - box.left + 1;
  const height = box.bottom - box.top + 1;
  const pixel = [0, 0, 0];
  for (let y = box.top; y <= box.bottom; y++)
    for (let x = box.left; x <= box.right; x++) {
      const cell =
        Math.floor(((y - box.top) * rows) / height) * columns + Math.floor(((x - box.left) * columns) / width);
      const index = (y * frame.width + x) * 4;
      for (let channel = 0; channel < 3; channel++) pixel[channel] = LINEAR_CODES[frame.data[index + channel]!]!;
      sums[cell] = sums[cell]! + LUMA[0] * pixel[0]! + LUMA[1] * pixel[1]! + LUMA[2] * pixel[2]!;
      counts[cell] = counts[cell]! + 1;
    }
  return Array.from(sums, (sum, cell) => Math.log2(sum / Math.max(1, counts[cell]!) + 1e-3));
}

/** Similarity of two frames' coarse log-luma layouts, which exposure and white balance barely change. */
export function frameSimilarity(left: AnalysisFrame, right: AnalysisFrame): number {
  return layoutSimilarity(frameLayout(left), frameLayout(right));
}

/** Correlation of two precomputed frame layouts, or 0 when either is uniform. */
export function layoutSimilarity(a: readonly number[] | null, b: readonly number[] | null): number {
  if (!a || !b) return 0;
  const meanA = a.reduce((sum, value) => sum + value, 0) / a.length;
  const meanB = b.reduce((sum, value) => sum + value, 0) / b.length;
  let product = 0;
  let squaresA = 0;
  let squaresB = 0;
  a.forEach((value, index) => {
    product += (value - meanA) * (b[index]! - meanB);
    squaresA += (value - meanA) ** 2;
    squaresB += (b[index]! - meanB) ** 2;
  });
  return squaresA > 1e-9 && squaresB > 1e-9 ? product / Math.sqrt(squaresA * squaresB) : 0;
}
