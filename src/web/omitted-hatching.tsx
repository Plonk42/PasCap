import type { SelectRange } from '../shared/model.js';

interface Stretch {
  from: number;
  to: number;
}

/** Source frames `[from, to)` outside every kept range; none when nothing is kept (the whole recording). */
export function omittedStretches(kept: readonly SelectRange[], count: number): Stretch[] {
  if (!kept.length) return [];
  const stretches: Stretch[] = [];
  let from = 0;
  // Sorted and swept: a range being drawn may overlap the kept ones.
  for (const range of [...kept].sort((left, right) => left.sourceIn - right.sourceIn)) {
    if (range.sourceIn > from) stretches.push({ from, to: range.sourceIn });
    from = Math.max(from, range.sourceOut);
  }
  if (count > from) stretches.push({ from, to: count });
  return stretches;
}

/**
 * Hatches the footage outside every kept range. Each stretch paints the same strip-wide pattern, so the
 * stripes stay in place when the selected range changes or a stretch grows.
 */
export function OmittedHatching({
  kept,
  count,
  className,
}: Readonly<{ kept: readonly SelectRange[]; count: number; className: string }>) {
  return omittedStretches(kept, count).map(({ from, to }) => {
    const left = from / count;
    const width = (to - from) / count;
    return (
      <span
        key={from}
        className={`${className}${from === 0 ? ' before' : ''}${to === count ? ' after' : ''}`}
        style={{
          left: `${left * 100}%`,
          width: `${width * 100}%`,
          backgroundSize: `${100 / width}% 100%`,
          // A percentage aligns that fraction of the span with the image: this puts the image at the strip's left.
          backgroundPosition: `${width < 1 ? (left * 100) / (1 - width) : 0}% 0`,
        }}
        aria-hidden="true"
      />
    );
  });
}
