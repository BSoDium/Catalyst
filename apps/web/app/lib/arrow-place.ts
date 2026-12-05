/**
 * Where a carousel's arrow goes, up and down (components/trip-rail.tsx): a round button that sits over the cards must not cover what they say (owner, 2026-12-05: on a phone the
 * arrows of the trip cards landed on the trip's word, its title or its figures). The arrow keeps its column at the side of the row; only its height is chosen: the free place in that
 * column nearest to where it would like to be (the middle of the picture), first inside the picture, then anywhere in the card, and when the column has no free place at all, the
 * place where it covers the least. Pure: the obstacles are the boxes of what is written in the column (text, labels, links), measured by the caller, in px from the row's top.
 */

export interface Span {
  top: number;
  bottom: number;
}

export interface ArrowPlaceInput {
  /** What must stay visible in the arrow's column (px from the row's top). */
  obstacles: readonly Span[];
  /** The arrow's height (px). */
  size: number;
  /** Room kept between the arrow and anything it must not cover, and between it and the row's top and bottom edges (px). */
  pad: number;
  /** The row's height: the arrow stays inside it (px). */
  height: number;
  /** The band it prefers to be in (the picture of the card), and where in it it would like its centre (px). */
  band: Span;
  prefer: number;
}

/** The free stretches of `[lo, hi]` for a box of `size`: where its top may go, as closed intervals of tops. */
function freeTops(blocked: readonly Span[], lo: number, hi: number, size: number): Span[] {
  const sorted = [...blocked].sort((a, b) => a.top - b.top);
  const out: Span[] = [];
  let cursor = lo;
  for (const b of sorted) {
    if (b.bottom <= cursor) continue;
    if (b.top >= hi) break;
    if (b.top - cursor >= size) out.push({ top: cursor, bottom: b.top - size });
    cursor = Math.max(cursor, b.bottom);
  }
  if (hi - cursor >= size) out.push({ top: cursor, bottom: hi - size });
  return out;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The top (px from the row's top) of the arrow. */
export function arrowTop({ obstacles, size, pad, height, band, prefer }: ArrowPlaceInput): number {
  // (the arrow keeps `pad` from the row's edges too, when the row is tall enough for it: a button stuck to the top of a card reads as a mistake)
  const edge = height >= size + 2 * pad ? pad : 0;
  const minTop = edge;
  const maxTop = Math.max(minTop, height - size - edge);
  const want = clamp(prefer - size / 2, minTop, maxTop);
  const blocked = obstacles.filter((o) => o.bottom > o.top).map((o) => ({ top: o.top - pad, bottom: o.bottom + pad }));
  const nearest = (spans: Span[]): number | null => {
    let best: number | null = null;
    for (const s of spans) {
      const t = clamp(want, s.top, s.bottom);
      if (best === null || Math.abs(t - want) < Math.abs(best - want)) best = t;
    }
    return best;
  };
  // 1. in the picture, 2. anywhere in the row
  const inBand = nearest(freeTops(blocked, clamp(band.top, minTop, maxTop + size), clamp(band.bottom, minTop, maxTop + size), size));
  if (inBand !== null) return Math.round(inBand);
  const anywhere = nearest(freeTops(blocked, minTop, maxTop + size, size));
  if (anywhere !== null) return Math.round(anywhere);
  // 3. nowhere free: the least covered place, nearest to where it would like to be on a tie (in steps of 2 px)
  let bestTop = want;
  let bestCover = Infinity;
  for (let t = minTop; t <= maxTop; t += 2) {
    let cover = 0;
    for (const o of obstacles) cover += Math.max(0, Math.min(t + size, o.bottom) - Math.max(t, o.top));
    if (cover < bestCover - 1e-6 || (Math.abs(cover - bestCover) <= 1e-6 && Math.abs(t - want) < Math.abs(bestTop - want))) {
      bestCover = cover;
      bestTop = t;
    }
  }
  return Math.round(bestTop);
}
