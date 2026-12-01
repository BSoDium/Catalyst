import { describe, expect, it } from "vitest";
import { bandedBuildings, clipLine, clipRing, growRect, isSiteRect, placeRect, rectSizeKm, sameRect, spotFollow, spotLevel, spotRect } from "./spot";

const GREYS = 12;
const tune = { lift: 1, liftLow: 0.05, dim: 0.45, fill: 0.12 };

describe("spotLevel", () => {
  it("lifts the lines inside, never past the peak, and keeps their order", () => {
    const lifted = [1, 3, 6, 8, 9].map((l) => spotLevel(l, true, true, tune, GREYS));
    for (const v of lifted) expect(v).toBeLessThanOrEqual(GREYS - 2);
    expect([...lifted].sort((a, b) => a - b)).toEqual(lifted);
    expect(spotLevel(9, true, true, tune, GREYS)).toBe(10);
  });
  it("lifts the main roads much more than the small streets, so the hierarchy stays readable", () => {
    const small = spotLevel(2, true, true, tune, GREYS);
    const main = spotLevel(8, true, true, tune, GREYS);
    expect(main - small).toBeGreaterThanOrEqual(4);
    expect(main).toBeGreaterThanOrEqual(GREYS - 3);
    expect(small).toBeLessThan(GREYS - 5);
  });
  it("never lowers a line that is already at the peak or the ink", () => {
    expect(spotLevel(10, true, true, tune, GREYS)).toBe(10);
    expect(spotLevel(11, true, true, tune, GREYS)).toBe(11);
  });
  it("lifts a fill inside by much less than a line", () => {
    const line = spotLevel(7, true, true, tune, GREYS) - 7;
    const fill = spotLevel(7, false, true, tune, GREYS) - 7;
    expect(fill).toBeGreaterThanOrEqual(0);
    expect(fill).toBeLessThan(line);
  });
  it("dims the lines outside (never to nothing) and leaves the fills alone", () => {
    expect(spotLevel(8, true, false, tune, GREYS)).toBeLessThan(8);
    expect(spotLevel(1, true, false, tune, GREYS)).toBe(1);
    expect(spotLevel(8, false, false, tune, GREYS)).toBe(8);
  });
  it("never touches the page colour, the path trails, or an off spotlight", () => {
    expect(spotLevel(0, true, true, tune, GREYS)).toBe(0);
    expect(spotLevel(GREYS + 3, true, true, tune, GREYS)).toBe(GREYS + 3);
    expect(spotLevel(GREYS + 3, true, false, tune, GREYS)).toBe(GREYS + 3);
    expect(spotLevel(6, true, true, { lift: 0, liftLow: 0, dim: 0, fill: 0 }, GREYS)).toBe(6);
  });
  it("scales with the fade: half the strength lifts no more, and less somewhere", () => {
    const halfTune = { lift: tune.lift / 2, liftLow: tune.liftLow / 2, dim: 0, fill: 0 };
    const levels = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    for (const l of levels) {
      const half = spotLevel(l, true, true, halfTune, GREYS);
      expect(half).toBeGreaterThanOrEqual(l);
      expect(half).toBeLessThanOrEqual(spotLevel(l, true, true, tune, GREYS));
    }
    expect(levels.some((l) => spotLevel(l, true, true, halfTune, GREYS) < spotLevel(l, true, true, tune, GREYS))).toBe(true);
  });
});

describe("spotRect", () => {
  it("is the drawn box in art cells", () => {
    expect(spotRect({ x0: 40, y0: 20, x1: 200, y1: 100 }, 4)).toEqual({ c0: 10, r0: 5, c1: 50, r1: 25 });
  });
  it("sameRect compares all four sides", () => {
    const r = { c0: 1, r0: 2, c1: 3, r1: 4 };
    expect(sameRect(r, { ...r })).toBe(true);
    expect(sameRect(r, { ...r, r1: 5 })).toBe(false);
    expect(sameRect(null, r)).toBe(false);
  });
});

describe("spotFollow", () => {
  const a = { c0: 10, r0: 10, c1: 20, r1: 20 };
  const b = { c0: 50, r0: 60, c1: 70, r1: 80 };
  it("is on the selected rectangle when it is drawn", () => {
    expect(spotFollow(a, b, true)).toEqual({ box: a, target: 1 });
    expect(spotFollow(a, null, false)).toEqual({ box: a, target: 1 });
  });
  it("stays on the previous node, as the camera has it now, while it fades out", () => {
    expect(spotFollow(null, b, true)).toEqual({ box: b, target: 0 });
  });
  it("has no light with nothing to follow, or once it has faded out", () => {
    expect(spotFollow(null, null, true)).toEqual({ box: null, target: 0 });
    expect(spotFollow(null, b, false)).toEqual({ box: null, target: 0 });
  });
});

describe("placeRect", () => {
  it("is the bbox when it is valid", () => {
    expect(placeRect({ lat: 48, lon: 2, bbox: [2.2, 48.8, 2.5, 48.9] })).toEqual([2.2, 48.8, 2.5, 48.9]);
  });
  it("is a square of the view radius around the point otherwise", () => {
    const [w, s, e, n] = placeRect({ lat: 48, lon: 2, viewRadiusKm: 10 });
    expect((n - s) * 111.32).toBeCloseTo(20, 1);
    expect(w).toBeLessThan(2);
    expect(e).toBeGreaterThan(2);
    expect(placeRect({ lat: 0, lon: 0, bbox: [1, 1, 1, 2] })[2]).toBeGreaterThan(0);
  });
});

describe("clipLine", () => {
  const rect = [0, 0, 10, 10] as const;
  it("keeps a line that is inside, whole", () => {
    expect(clipLine([[1, 1], [5, 2], [9, 9]], rect)).toEqual([[[1, 1], [5, 2], [9, 9]]]);
  });
  it("cuts a line at the edges", () => {
    expect(clipLine([[-5, 5], [15, 5]], rect)).toEqual([[[0, 5], [10, 5]]]);
  });
  it("splits a line that leaves and comes back, and drops one that is outside", () => {
    expect(clipLine([[2, 2], [12, 2], [12, 8], [2, 8]], rect)).toEqual([[[2, 2], [10, 2]], [[10, 8], [2, 8]]]);
    expect(clipLine([[20, 20], [30, 25]], rect)).toEqual([]);
  });
});

describe("the raised buildings of a selected site", () => {
  const box: [number, number, number, number] = [14.26, 46.615, 14.268, 46.618];
  const square = (x: number, y: number, s: number) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]];

  it("grows a box by km on every side, and tells a site from a district", () => {
    const g = growRect(box, 1);
    expect(g[0]).toBeLessThan(box[0]);
    expect(g[3]).toBeGreaterThan(box[3]);
    expect(rectSizeKm(box).h).toBeCloseTo(0.334, 2);
    expect(isSiteRect(box)).toBe(true);
    expect(isSiteRect([14.2, 46.55, 14.4, 46.7])).toBe(false);
  });

  it("clips a ring to a rectangle: whole inside, cut across an edge, gone outside", () => {
    const rect: [number, number, number, number] = [0, 0, 10, 10];
    expect(clipRing(square(2, 2, 3), rect)).toHaveLength(5);
    const cut = clipRing(square(8, 2, 5), rect)!;
    expect(Math.max(...cut.map((p) => p[0]!))).toBe(10);
    expect(cut[0]).toEqual(cut[cut.length - 1]);
    expect(clipRing(square(20, 20, 3), rect)).toBeNull();
  });

  it("gives a building one feature per band it reaches, the inside band only for a building in the box", () => {
    const inside = { type: "Polygon", coordinates: [square(14.263, 46.616, 0.0004)] };
    const beside = { type: "Polygon", coordinates: [square(14.2685, 46.616, 0.0004)] };
    const far = { type: "Polygon", coordinates: [square(14.4, 46.7, 0.0004)] };
    const bands = (g: { type: string; coordinates: unknown }) => bandedBuildings([g], box).map((f) => f.properties.band).sort();
    expect(bands(inside)).toEqual([0, 1, 2, 3, 4]);
    expect(bands(beside)).toEqual([1, 2, 3, 4]);
    expect(bands(far)).toEqual([]);
  });

  it("keeps the holes of a courtyard and the buildings nearest the box when it has to cut", () => {
    const hole = square(14.2631, 46.6162, 0.0001);
    const ring = square(14.263, 46.616, 0.0004);
    const withHole = bandedBuildings([{ type: "Polygon", coordinates: [ring, hole] }], box).find((f) => f.properties.band === 0)!;
    expect(withHole.geometry.coordinates).toHaveLength(2);
    const many = Array.from({ length: 10 }, (_, i) => ({ type: "Polygon", coordinates: [square(14.26 + i * 0.0008, 46.616, 0.0003)] }));
    expect(bandedBuildings(many, box, 3).filter((f) => f.properties.band === 0)).toHaveLength(3);
  });
});
