import { DEFAULT_VIEW_RADIUS_KM } from "../../engine/framing";
/**
 * The spotlight on the selected node's rectangle (#569): the CPU twin of the rule in the present pass (gl/pixel-pass.ts, FRAG_PRESENT) and of the
 * rectangle the engine hands it. A pure function of the cell, so the tests pin the rule the shader implements.
 *
 * Inside the rectangle the map's LINES are lifted by `liftLow` (the faintest) to `lift` (the strongest) of the way to the peak (the box at rest, one level under the ink: the ink is the selection's
 * colour and the top step of the ramp is the biggest, so a line that was near the top must not land on it), the fills (the background: water, green,
 * the satellite's stipple) by the smaller `fill`. Outside, the lines lose `dim` of their tone (never below the faintest level) and the fills are left alone.
 * Levels of the path trails (from `greys`) and the page colour (0) are never touched, nor is a line already at the ink or the peak (never lowered).
 */
export interface SpotTune {
  /** Share of the way to the peak that the strongest lines are lifted; the faintest are lifted by `liftLow`, in between by level (the hierarchy of the roads stays). */
  lift: number;
  liftLow: number;
  dim: number;
  fill: number;
}

/** A rectangle in whole art cells, c1 / r1 exclusive. */
export interface CellRect {
  c0: number;
  r0: number;
  c1: number;
  r1: number;
}

/**
 * How the lift grows with a line's level: a smoothstep of the level's place on the ramp (0 the faintest .. 1 the peak) between these two edges, so the small streets
 * (under the first) are barely lifted, the main roads (over the second) reach the peak, and the tiers between climb apart (the dark ramp is washed out: the road
 * tiers are 51 to 91 of 255 as drawn, 54 / 68 / 106 / 144 once lifted). Twin: the shader.
 */
export const SPOT_EDGE0 = 0.1;
export const SPOT_EDGE1 = 0.8;
const smooth = (t: number): number => {
  const x = Math.min(1, Math.max(0, (t - SPOT_EDGE0) / (SPOT_EDGE1 - SPOT_EDGE0)));
  return x * x * (3 - 2 * x);
};

/** The palette level a cell is presented at under the spotlight (`greys` = the number of grey levels: the ink is `greys - 1`). */
export function spotLevel(level: number, isLine: boolean, inside: boolean, tune: SpotTune, greys: number): number {
  if (level <= 0 || level >= greys || (tune.lift <= 0 && tune.liftLow <= 0 && tune.dim <= 0 && tune.fill <= 0)) return level;
  if (inside) {
    const peak = greys - 2;
    if (level >= peak) return level;
    const t = smooth(peak > 1 ? (level - 1) / (peak - 1) : 1);
    return level + Math.floor((peak - level) * (isLine ? tune.liftLow + (tune.lift - tune.liftLow) * t : tune.fill) + 0.5);
  }
  return isLine ? Math.max(1, Math.floor(level * (1 - tune.dim) + 0.5)) : level;
}

/** The rectangle `[west, south, east, north]` (degrees) of a place's box: its `bbox`, else `radiusKm` around its point (as the lod tree draws it). */
export function placeRect(p: { lat: number; lon: number; bbox?: readonly [number, number, number, number] | undefined; viewRadiusKm?: number | undefined }): [number, number, number, number] {
  if (p.bbox && p.bbox[0] < p.bbox[2] && p.bbox[1] < p.bbox[3]) return [p.bbox[0], p.bbox[1], p.bbox[2], p.bbox[3]];
  const r = p.viewRadiusKm && p.viewRadiusKm > 0 ? p.viewRadiusKm : DEFAULT_VIEW_RADIUS_KM;
  const dLat = r / 111.32;
  const dLon = r / (111.32 * Math.max(0.05, Math.cos((p.lat * Math.PI) / 180)));
  return [p.lon - dLon, p.lat - dLat, p.lon + dLon, p.lat + dLat];
}

/** The rectangle of a node's drawn box (CSS px, whole cells of `cell` px) in art cells. */
export function spotRect(box: { x0: number; y0: number; x1: number; y1: number }, cell: number): CellRect {
  return { c0: Math.round(box.x0 / cell), r0: Math.round(box.y0 / cell), c1: Math.round(box.x1 / cell), r1: Math.round(box.y1 / cell) };
}

export const sameRect = (a: CellRect | null, b: CellRect): boolean => !!a && a.c0 === b.c0 && a.r0 === b.r0 && a.c1 === b.c1 && a.r1 === b.r1;

/**
 * Where the light is this frame: on the selected node's rectangle (`now`) when it is drawn; otherwise it stays on the node it was on (`prev`, its rectangle
 * for the camera as it is) while it fades out, so it follows that node instead of staying where the camera left it; with nothing to follow (or once it has
 * faded out, `lit` false) there is no light.
 */
export function spotFollow(now: CellRect | null, prev: CellRect | null, lit: boolean): { box: CellRect | null; target: 0 | 1 } {
  if (now) return { box: now, target: 1 };
  return { box: lit ? prev : null, target: 0 };
}

/** The parts of a polyline (`[lon, lat]` points) that lie inside the rectangle `[west, south, east, north]`: each segment is clipped (Liang-Barsky), the runs that stay connected are kept as one part. */
export function clipLine(line: readonly (readonly number[])[], rect: readonly [number, number, number, number]): number[][][] {
  const [w, s, e, n] = rect;
  const parts: number[][][] = [];
  let cur: number[][] | null = null;
  for (let i = 1; i < line.length; i++) {
    const [x0, y0] = line[i - 1]!;
    const [x1, y1] = line[i]!;
    const dx = x1! - x0!;
    const dy = y1! - y0!;
    let t0 = 0;
    let t1 = 1;
    let inside = true;
    for (const [p, q] of [[-dx, x0! - w], [dx, e - x0!], [-dy, y0! - s], [dy, n - y0!]] as const) {
      if (p === 0) {
        if (q < 0) inside = false;
      } else {
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r);
        else t1 = Math.min(t1, r);
      }
    }
    if (!inside || t0 > t1) {
      cur = null;
      continue;
    }
    const a = [x0! + t0 * dx, y0! + t0 * dy];
    const b = [x0! + t1 * dx, y0! + t1 * dy];
    if (cur && t0 === 0) cur.push(b);
    else {
      cur = [a, b];
      parts.push(cur);
    }
    if (t1 < 1) cur = null;
  }
  return parts;
}

// ---- The raised buildings (the selected site's box lifts its buildings out of the ground) --------------------------------------------------------------------------
//
// A place with a small box (a campus, a station, a hall: a SITE) is framed from far enough that the map's own building classes are not drawn yet (the surfaces
// from zoom 14.4, the outlines from 15.4, `style/lod.ts`): the box then sits on bare ground (owner, 2026-12-01, Alpen-Adria-Universität at 13.9, Station F at 14.6 with no outline).
// So the buildings the tiles hold are drawn for the selected site from a floor zoom, whatever their own switch: full inside the box (surface and outline), and OUTSIDE it
// dissolving into a dither with the distance, a few concentric rings of fewer and fewer lit cells (the patterns of `core/palette.ts`), so the box reads as raising its buildings
// from the ground and the map does not get buildings everywhere, only around the selection. Nothing of this is drawn without a site selected, or far out.

type RectLike = readonly [number, number, number, number];

/** The rectangle `[west, south, east, north]` grown by `km` on every side (measured at its own latitude). */
export function growRect(rect: RectLike, km: number): [number, number, number, number] {
  const [w, s, e, n] = rect;
  const dLat = km / 111.32;
  const dLon = km / (111.32 * Math.max(0.05, Math.cos((((s + n) / 2) * Math.PI) / 180)));
  return [w - dLon, s - dLat, e + dLon, n + dLat];
}

/** The width and height of a rectangle in km (at its own latitude). */
export function rectSizeKm(rect: RectLike): { w: number; h: number } {
  const [w, s, e, n] = rect;
  return { w: (e - w) * 111.32 * Math.cos((((s + n) / 2) * Math.PI) / 180), h: (n - s) * 111.32 };
}

/** The longest side, in km, of a box that is still a SITE (a building, a campus): a bigger box is a district or a city, whose buildings are the map's own business. */
export const SPOT_BUILDING_MAX_SIDE_KM = 1.6;
/** Rings of the dissolve around the box: band 0 is the box itself, bands 1 to `SPOT_BUILDING_BANDS - 1` the rings, each one `spotBuildingStepKm` wide and sparser than the one inside. */
export const SPOT_BUILDING_BANDS = 5;
/** Width of one ring (km): a third of the box's shorter side, so the dissolve scales with the site, from 40 m to 250 m. */
export function spotBuildingStepKm(rect: RectLike): number {
  const { w, h } = rectSizeKm(rect);
  return Math.min(0.25, Math.max(0.04, Math.min(w, h) * 0.3));
}

/** Whether a box is the box of a site (small enough for its buildings to be raised). */
export function isSiteRect(rect: RectLike): boolean {
  const { w, h } = rectSizeKm(rect);
  return Math.max(w, h) <= SPOT_BUILDING_MAX_SIDE_KM;
}

/** A closed ring clipped to a rectangle (Sutherland-Hodgman against the four sides): the closed ring that remains, or null when fewer than three points do. */
export function clipRing(ring: readonly (readonly number[])[], rect: RectLike): number[][] | null {
  const [w, s, e, n] = rect;
  let pts: number[][] = ring.map((p) => [p[0]!, p[1]!]);
  if (pts.length > 1 && pts[0]![0] === pts[pts.length - 1]![0] && pts[0]![1] === pts[pts.length - 1]![1]) pts.pop();
  const sides: { inside: (p: number[]) => boolean; cut: (a: number[], b: number[]) => number[] }[] = [
    { inside: (p) => p[0]! >= w, cut: (a, b) => [w, a[1]! + ((b[1]! - a[1]!) * (w - a[0]!)) / (b[0]! - a[0]!)] },
    { inside: (p) => p[0]! <= e, cut: (a, b) => [e, a[1]! + ((b[1]! - a[1]!) * (e - a[0]!)) / (b[0]! - a[0]!)] },
    { inside: (p) => p[1]! >= s, cut: (a, b) => [a[0]! + ((b[0]! - a[0]!) * (s - a[1]!)) / (b[1]! - a[1]!), s] },
    { inside: (p) => p[1]! <= n, cut: (a, b) => [a[0]! + ((b[0]! - a[0]!) * (n - a[1]!)) / (b[1]! - a[1]!), n] },
  ];
  for (const side of sides) {
    if (pts.length === 0) return null;
    const next: number[][] = [];
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i]!;
      const prev = pts[(i + pts.length - 1) % pts.length]!;
      const curIn = side.inside(cur);
      const prevIn = side.inside(prev);
      if (curIn) {
        if (!prevIn) next.push(side.cut(prev, cur));
        next.push(cur);
      } else if (prevIn) next.push(side.cut(prev, cur));
    }
    pts = next;
  }
  if (pts.length < 3) return null;
  return [...pts, pts[0]!];
}

/** A GeoJSON-like polygon feature: rings of `[lon, lat]`. */
export interface BuildingGeometry {
  type: string;
  coordinates: unknown;
}

/** The polygons (each one a list of rings) of a Polygon or MultiPolygon geometry; anything else has none. */
export function polygonsOf(g: BuildingGeometry): number[][][][] {
  if (g.type === "Polygon") return [g.coordinates as number[][][]];
  if (g.type === "MultiPolygon") return g.coordinates as number[][][][];
  return [];
}

/**
 * The buildings of the selected site as the features of the `spot-buildings` source: every polygon clipped to the box grown by 0 to `SPOT_BUILDING_BANDS - 1` rings, one
 * feature per band it reaches, tagged `band`. The layers draw them from the outermost band in (each one opaque, a sparser pattern the further out), so a building that
 * straddles the box is whole inside it and dissolving outside. At most `limit` polygons are taken (a dense centre at a low zoom): the ones nearest the box come first.
 */
export function bandedBuildings(geometries: readonly BuildingGeometry[], rect: RectLike, limit = 4000): { type: "Feature"; properties: { band: number }; geometry: { type: "Polygon"; coordinates: number[][][] } }[] {
  const step = spotBuildingStepKm(rect);
  const rects = Array.from({ length: SPOT_BUILDING_BANDS }, (_, k) => growRect(rect, k * step));
  const outer = rects[SPOT_BUILDING_BANDS - 1]!;
  const cx = (rect[0] + rect[2]) / 2;
  const cy = (rect[1] + rect[3]) / 2;
  const near: { rings: number[][][]; d: number }[] = [];
  for (const g of geometries) {
    for (const rings of polygonsOf(g)) {
      const ring = rings[0];
      if (!ring || ring.length < 4) continue;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of ring) {
        if (p[0]! < x0) x0 = p[0]!;
        if (p[0]! > x1) x1 = p[0]!;
        if (p[1]! < y0) y0 = p[1]!;
        if (p[1]! > y1) y1 = p[1]!;
      }
      if (x1 < outer[0] || x0 > outer[2] || y1 < outer[1] || y0 > outer[3]) continue;
      near.push({ rings, d: Math.hypot((x0 + x1) / 2 - cx, (y0 + y1) / 2 - cy) });
    }
  }
  near.sort((a, b) => a.d - b.d);
  const out: { type: "Feature"; properties: { band: number }; geometry: { type: "Polygon"; coordinates: number[][][] } }[] = [];
  for (const { rings } of near.slice(0, limit)) {
    for (let band = SPOT_BUILDING_BANDS - 1; band >= 0; band--) {
      const shell = clipRing(rings[0]!, rects[band]!);
      if (!shell) continue;
      const holes = rings.slice(1).map((r) => clipRing(r, rects[band]!)).filter((r): r is number[][] => r !== null);
      out.push({ type: "Feature", properties: { band }, geometry: { type: "Polygon", coordinates: [shell, ...holes] } });
    }
  }
  return out;
}
