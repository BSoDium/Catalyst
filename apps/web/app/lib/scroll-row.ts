/** Pure helpers of `ScrollRow` (components/ui/scroll-row.tsx): which arrows a sideways-scrolling row shows, and how far one press goes. */

export interface ScrollMetrics {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
  /** A right-to-left row (its `scrollLeft` runs 0 to -max in the engines that follow the spec). */
  rtl?: boolean;
}

/** Sub-pixel rounding of `scrollLeft` on high-density screens: within this, the row is at its edge. */
const EDGE = 2;

/**
 * Whether there is more to see before (`start`) and after (`end`) what is shown. How far the row is from its start is clamped to the row's own range: on iOS a drag past either end (the rubber band) takes `scrollLeft` below 0 or above the maximum, and an
 * arrow must not come and go with the band (owner, 2026-12-16: the "scroll left" arrow showed on a row at its start, and the row jumped when it was let go). In a right-to-left row the spec's `scrollLeft` is 0 or negative, so the distance is its negation.
 * A row that fits has neither.
 */
export function scrollEdges({ scrollLeft, clientWidth, scrollWidth, rtl = false }: ScrollMetrics): { start: boolean; end: boolean } {
  const max = Math.max(0, scrollWidth - clientWidth);
  const x = Math.min(max, Math.max(0, rtl ? -scrollLeft : scrollLeft));
  return { start: x > EDGE, end: x < max - EDGE };
}

/** One press of an arrow moves four fifths of the visible width: the last chip seen stays in view as the anchor. */
export function scrollStep(clientWidth: number): number {
  return Math.max(1, Math.round(clientWidth * 0.8));
}
