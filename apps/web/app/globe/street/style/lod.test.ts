import { describe, expect, it } from "vitest";
import { THIN_INK, expInterp } from "../core/art-line";
import { MAP_CONTRAST_DARK, buildRamp, coastLevel, peakLevel, roleLevel, srgbToOklab } from "../../engine/palette";
import { HANDOVER } from "../../handover/maths";
import { PATTERN } from "../core/palette";
import { radiusFitZoom } from "../../engine/framing";
import { zoomCorrection } from "../core/registration";
import { FILL_LOD, LOD, levelAt, toneLevel, visibleAt, type LodKey } from "./lod";
import { LayerSwitch, ZOOM_BAND, switchRules } from "./layer-switch";
import { decodePattern, levelOfPaint } from "./probe";
import { DEFAULT_HANDOFF, MAJOR_WIDE_FROM, ROUTE_LAYER_IDS, SPECS, SPOT_BUILDING_FLOOR, SPOT_BUILDING_PATTERNS, SPOT_BUILDING_SOURCE, SPOT_ROADS, SPOT_SOURCE, SPOT_SUFFIX, WORLD_PLACEHOLDER_BELOW, hasPlaceholder, artWidthStopsOf, buildStreetStyle, linePaint, seaFrom, spotBuildingLayer, spotBuildingRange, spotQueries, spotZoomRange, type Schema } from "./street-style";

const KEYS = Object.keys(LOD) as LodKey[];
const LEVEL_COUNTS = [3, 4, 6, 8, 10, 12];
const empty: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const TILES = { tiles: ["cat-p1://https://tiles.example/{z}/{x}/{y}.pbf"], minzoom: 0, maxzoom: 14, bounds: null };
const make = (schema: Schema) => buildStreetStyle({ schema, tiles: TILES, coastlines: empty, borders: empty, graticule: empty, routes: empty });
type L = { id: string; minzoom?: number; maxzoom?: number; layout?: { visibility?: string }; paint: Record<string, unknown> };

describe("LOD table", () => {
  it("every class has a switch zoom in a sane range, and an `off` only where it hands over to another class", () => {
    for (const k of KEYS) {
      const e = LOD[k];
      expect(e.on, k).toBeGreaterThanOrEqual(4);
      expect(e.on, k).toBeLessThanOrEqual(17.5 + 1e-9); // the street map stops at z17.5
      if (e.off !== undefined) expect(e.off, k).toBeGreaterThan(e.on);
    }
    expect(Object.entries(LOD).filter(([, e]) => e.off !== undefined).map(([k]) => k)).toEqual(["minor"]);
    expect(LOD.minor.off).toBe(LOD.minorSolid.on); // dotted residential streets hand over to solid ones at one zoom, never both, never neither
  });
  it("roads appear by rank: motorways first, then primary, secondary, tertiary, residential, service, paths", () => {
    const order: LodKey[] = ["highway", "major", "secondary", "medium", "minor", "service", "path"];
    for (let i = 1; i < order.length; i++) expect(LOD[order[i]!].on, order[i]).toBeGreaterThan(LOD[order[i - 1]!].on);
    // far-zoom calm (owner, earlier pass): nothing road-like below z6, nothing but motorways and trunks below z8.5
    expect(LOD.highway.on).toBeGreaterThanOrEqual(6);
    expect(LOD.major.on).toBeGreaterThanOrEqual(8.5);
    // city-overview calm (owner 2026-10-08, "the density is too high before the roads clear out"): primary roads from z10, secondary from z11.4,
    // links, rail and tertiary after that, residential streets near z14, service roads and paths past it
    expect(LOD.major.on).toBeGreaterThanOrEqual(9.8);
    expect(LOD.secondary.on).toBeGreaterThanOrEqual(11.2);
    for (const k of ["link", "rail"] as const) expect(LOD[k].on, k).toBeGreaterThanOrEqual(11.6);
    expect(LOD.medium.on).toBeGreaterThanOrEqual(12.4);
    // rivers: the tile data holds the big ones from z4 (probed with scripts/street/layer-probe.mjs), the line starts as the regions do
    expect(LOD.river.on).toBeGreaterThanOrEqual(5);
    // the tile data bounds how early a class can show (OpenMapTiles: tertiary from z11, residential from z12, service from z13)
    expect(LOD.medium.on).toBeGreaterThanOrEqual(10.5);
    expect(LOD.minor.on).toBeGreaterThanOrEqual(12);
    expect(LOD.service.on).toBeGreaterThanOrEqual(13);
    expect(LOD.path.on).toBeGreaterThanOrEqual(14);
    // the full network is there from z14: everything down to the residential streets (dotted) is on by then, service roads and paths are the decor of the street scale
    for (const k of ["highway", "major", "secondary", "medium", "link", "rail", "minor"] as const) expect(LOD[k].on, k).toBeLessThanOrEqual(14 - ZOOM_BAND);
    // buildings: the tiles hold them from z13; the wash is partly in at the minimum framing of a place (a view radius of 0.5 km, zoom 14.6: #622), the outlines a level after
    expect(LOD.buildingOutline.on).toBeGreaterThanOrEqual(15);
    expect(FILL_LOD.building.on).toBeGreaterThanOrEqual(14);
  });
  it("tone follows the hierarchy: major roads at least as strong as minor roads, rail and paths softer, borders stronger than washes", () => {
    for (const n of LEVEL_COUNTS) {
      const lv = (k: LodKey) => toneLevel(LOD[k], n);
      expect(lv("highway"), `n=${n}`).toBeGreaterThanOrEqual(lv("medium"));
      expect(lv("medium"), `n=${n}`).toBeGreaterThanOrEqual(lv("service"));
      // (the quiet classes are the decor: they may sit below the dashes of water, which cover 1 cell in 8, so no floor against the water role)
      expect(lv("service"), `n=${n}`).toBeGreaterThanOrEqual(1);
      expect(lv("rail"), `n=${n}`).toBeGreaterThanOrEqual(lv("minor"));
      expect(lv("river"), `n=${n}`).toBeGreaterThanOrEqual(lv("minor"));
    }
  });
  it("minor classes keep a dashed pattern whose dashes can catch a cell centre on a diagonal", () => {
    for (const k of ["minor", "link", "service", "path", "rail", "canal", "stream", "regionBorder"] as const) {
      const d = LOD[k].dash;
      expect(d, k).toBeDefined();
      expect(d![0]!, k).toBeGreaterThanOrEqual(1.42);
    }
  });
});

describe("a class is on or off, never half way (no tone ramp over zoom)", () => {
  for (const n of LEVEL_COUNTS) {
    it(`n=${n}: not drawn below its switch zoom, its role's level from it, and nothing in between`, () => {
      for (const k of KEYS) {
        const e = LOD[k];
        const final = toneLevel(e, n);
        for (let z = 0; z < e.on; z += 0.1) expect(levelAt(e, z, n), `${k} z${z}`).toBe(0);
        for (let z = e.on; z <= (e.off ?? 20) - 0.01; z += 0.1) expect(levelAt(e, z, n), `${k} z${z}`).toBe(final);
        expect(visibleAt(e, e.on - 0.01)).toBe(false);
        expect(visibleAt(e, e.on)).toBe(true);
      }
    });
  }
  it("a class that hands over (dotted to solid residential streets) is on in exactly one of the two at every zoom", () => {
    for (let z = 12; z <= 17.5; z += 0.01) expect(Number(visibleAt(LOD.minor, z)) + Number(visibleAt(LOD.minorSolid, z)), `z ${z.toFixed(2)}`).toBe(z >= LOD.minor.on ? 1 : 0);
  });
});

describe("style wiring of the LOD", () => {
  it("every class is ONE layer with one constant colour: no ramp layers, no tone-channel layers, no zoom `step` colour, no static minzoom (the layer switch owns it)", () => {
    for (const schema of ["protomaps", "openmaptiles"] as const) {
      const st = make(schema).layers as unknown as L[];
      expect(st.some((l) => /-ramp$/.test(l.id))).toBe(false);
      const byId = new Map(st.map((l) => [l.id, l]));
      for (const spec of SPECS.filter((s) => s.lod)) {
        const l = byId.get(spec.id)!;
        expect(l.minzoom, `${schema} ${spec.id}`).toBeUndefined();
        expect(typeof l.paint["line-color"], `${schema} ${spec.id}`).toBe("string");
        expect(levelOfPaint(l.paint["line-color"], 0), `${schema} ${spec.id}`).toBe(toneLevel(LOD[spec.lod!]));
      }
    }
  });
  it("the layers that start on follow the switch for the camera the style is built for (a style swap shows no flash)", () => {
    const sw = new LayerSwitch(switchRules(seaFrom(DEFAULT_HANDOFF.openmaptiles)));
    sw.update({ zoom: 13, unifiedZoom: 13, heightPx: 900 });
    const st = buildStreetStyle({ schema: "openmaptiles", tiles: TILES, coastlines: empty, borders: empty, graticule: empty, routes: empty, visible: sw.visibleIds() }).layers as unknown as L[];
    const vis = (id: string) => st.find((l) => l.id === id)!.layout?.visibility !== "none";
    expect(vis("road-highway-case")).toBe(true);
    expect(vis("road-medium-case")).toBe(true);
    expect(vis("road-minor-dotted")).toBe(false); // 13.9
    expect(vis("building-fill")).toBe(false); // 14.4
    expect(vis("water-fill")).toBe(true); // flat at 13
    expect(vis("graticule")).toBe(false); // so the graticule is gone
    // and without a switch state everything is on (tests, tools)
    const all = make("openmaptiles").layers as unknown as L[];
    expect(all.filter((l) => !/^world-/.test(l.id) && !l.id.endsWith(SPOT_SUFFIX)).every((l) => l.layout?.visibility !== "none")).toBe(true); // (the world lines are placeholders, hidden until tiles are loading)
  });
  it("regression (owner: from space everything but the graticule vanished, then came back layer by layer): with NOTHING switched on, only the switched layers are hidden; the coast, the country borders and every other always-on layer stay visible", () => {
    for (const schema of ["protomaps", "openmaptiles"] as const) {
      const st = buildStreetStyle({ schema, tiles: TILES, coastlines: empty, borders: empty, graticule: empty, routes: empty, visible: new Set() }).layers as unknown as L[];
      const hidden = st.filter((l) => l.layout?.visibility === "none").map((l) => l.id);
      const switchedIds = new Set([...SPECS.filter((s) => s.lod || s.fade).map((s) => s.id), "graticule"]);
      for (const id of hidden) expect(switchedIds.has(id) || /^world-/.test(id) || id === `${schema} ${id} must not be hidden by the switch`).toBe(true);
      for (const id of ["water-edge", "boundary-country", "road-major-fill", "road-medium-fill", "routes-faint-p0", "routes-focus", "routes-faint-rail", "background"]) expect(hidden.includes(id), `${schema} ${id}`).toBe(false);
      for (const id of switchedIds) expect(hidden.includes(id), `${schema} ${id}`).toBe(true);
    }
  });
  it("the spotlight copies of the road classes sit under their layer, from the spotlight source, for the zooms before their class switches on", () => {
    for (const schema of ["protomaps", "openmaptiles"] as const) {
      const st = buildStreetStyle({ schema, tiles: TILES, coastlines: empty, borders: empty, graticule: empty, routes: empty }) as unknown as { sources: Record<string, unknown>; layers: (L & { source?: string; minzoom?: number; maxzoom?: number; filter?: unknown })[] };
      expect(st.sources[SPOT_SOURCE]).toBeDefined();
      expect(st.layers.filter((l) => l.id.endsWith(SPOT_SUFFIX))).toHaveLength(SPOT_ROADS.length);
      for (const road of SPOT_ROADS) {
        const spec = SPECS.find((x) => x.lod === road.lod && x.type === "line")!;
        const i = st.layers.findIndex((l) => l.id === spec.id + SPOT_SUFFIX);
        expect(st.layers[i + 1]!.id, `${schema} ${spec.id}`).toBe(spec.id);
        const copy = st.layers[i]!;
        expect(copy.source).toBe(SPOT_SOURCE);
        expect(copy.minzoom).toBe(spotZoomRange(road).from);
        expect(copy.maxzoom).toBe(spotZoomRange(road).to);
        expect(copy.minzoom!).toBeLessThan(LOD[road.lod].on);
        expect(copy.paint["line-color"]).toEqual(st.layers[i + 1]!.paint["line-color"]);
      }
      expect(spotQueries(schema).map((q) => q.lod).sort()).toEqual(SPOT_ROADS.map((r) => r.lod).sort());
    }
  });
  it("regression (owner: street-scale London, no road hierarchy, every road the same band): built for a street zoom the style has every road class on with its own tone and a width ordered down the hierarchy, and the erasing interiors that make big roads hollow are on", () => {
    const sw = new LayerSwitch(switchRules(seaFrom(DEFAULT_HANDOFF.openmaptiles)));
    sw.update({ zoom: 17.2, unifiedZoom: 17.2 - zoomCorrection(51.5), heightPx: 900 });
    const st = buildStreetStyle({ schema: "openmaptiles", tiles: TILES, coastlines: empty, borders: empty, graticule: empty, routes: empty, visible: sw.visibleIds() }).layers as unknown as L[];
    const on = (id: string) => st.find((l) => l.id === id)!.layout?.visibility !== "none";
    const tiers = ["road-highway-case", "road-major-case", "road-secondary-case", "road-medium-case", "road-minor"];
    for (const id of [...tiers, "road-major-fill", "road-medium-fill", "road-link-dotted", "road-other-dotted", "path-dotted"]) expect(on(id), id).toBe(true);
    expect(on("road-minor-dotted")).toBe(false); // handed over to the solid one
    const tone = (id: string) => levelOfPaint(st.find((l) => l.id === id)!.paint["line-color"], 17.2);
    const tones = tiers.map(tone);
    for (let i = 1; i < tones.length; i++) expect(tones[i]!, tiers[i]).toBeLessThanOrEqual(tones[i - 1]!);
    expect(new Set(tones).size).toBeGreaterThanOrEqual(4); // distinct tones: 10, 9, 7, 5, 4
    const width = (id: string) => artWidthStopsOf(SPECS.find((s) => s.id === id)!);
    const w = (id: string) => { const v = width(id); return typeof v === "number" ? v : expInterp(v, 17.2, 1.5); };
    expect(w("road-major-case")).toBeGreaterThan(w("road-medium-case"));
    expect(w("road-medium-case")).toBeGreaterThan(w("road-minor"));
  });
  it("fills are constant patterns at their wash level", () => {
    for (const spec of SPECS.filter((s) => s.type === "fill")) {
      const st = (make("openmaptiles").layers as unknown as L[]).find((l) => l.id === spec.id)!;
      const f = spec.fade!;
      expect(st.minzoom, spec.id).toBeUndefined();
      expect(levelOfPaint(st.paint["fill-color"], 0), spec.id).toBe(roleLevel(f.role));
      expect(st.paint["fill-opacity"]).toBe(1);
    }
  });
  it("water and green areas are distinct patterns in a dimmed level (below the loudest roads, never louder than the primary tier), buildings a flat wash", () => {
    const st = make("openmaptiles").layers as unknown as L[];
    const pat = (id: string) => decodePattern(st.find((l) => l.id === id)!.paint["fill-color"] as string);
    expect(pat("water-fill")).toBe(PATTERN.water);
    expect(pat("park-fill")).toBe(PATTERN.green);
    expect(pat("building-fill")).toBe(PATTERN.flat);
    expect(PATTERN.water).not.toBe(PATTERN.green);
    for (const n of LEVEL_COUNTS) {
      // with only three or four levels the map has one or two greys and the roles collapse: never louder, strictly dimmer once there is room.
      // (The roads were lowered by about two levels on 2026-10-08, to the streets' decor tones: the dashes of water and the dots of parks,
      // `soft`, level 4 of 12, now sit between the secondary and the primary tier, below the motorways.)
      const cmp = n >= 6 ? "toBeLessThan" : "toBeLessThanOrEqual";
      expect(roleLevel(FILL_LOD.water.role, n), `n=${n}`)[cmp](toneLevel(LOD.highway, n));
      expect(roleLevel(FILL_LOD.park.role, n), `n=${n}`)[cmp](toneLevel(LOD.highway, n));
      expect(roleLevel(FILL_LOD.water.role, n), `n=${n}`).toBeLessThanOrEqual(toneLevel(LOD.major, n));
      expect(roleLevel(FILL_LOD.park.role, n), `n=${n}`).toBeLessThanOrEqual(toneLevel(LOD.major, n));
    }
  });
  it("the two schemas expose the same layers (identical look), with the same zoom ranges", () => {
    // the world-data layers, the sea outline and the tile country border follow the per-schema hand-over zoom (the one deliberate difference)
    const tiles = (st: L[]) => st.filter((l) => !/^world-|^water-edge$|^boundary-country$/.test(l.id)).map((l) => [l.id, l.minzoom, l.maxzoom]);
    expect(tiles(make("protomaps").layers as unknown as L[])).toEqual(tiles(make("openmaptiles").layers as unknown as L[]));
  });
  it("the sea texture may start 0.7 zoom after the hand-over to tile geometry in either schema (a source whose tiles only cover a place must not show their edges)", () => {
    for (const schema of ["protomaps", "openmaptiles"] as const) expect(seaFrom(DEFAULT_HANDOFF[schema])).toBeCloseTo(DEFAULT_HANDOFF[schema] + 0.7, 9);
    const rule = (h: number) => switchRules(seaFrom(h)).find((r) => r.id === "water-fill")!;
    expect(rule(DEFAULT_HANDOFF.protomaps).on).toBeGreaterThan(rule(DEFAULT_HANDOFF.openmaptiles).on);
  });
  it("lines keep the one-art-pixel floor wherever they are on", () => {
    for (const spec of SPECS.filter((s) => s.lod && s.type === "line")) {
      const w = linePaint(spec, 3).paint["line-width"];
      const at = (z: number) => (typeof w === "number" ? w : expInterp(((w as unknown[]).slice(3) as number[]).reduce<[number, number][]>((acc, v, i, arr) => (i % 2 === 0 ? [...acc, [v, arr[i + 1]!]] : acc), []), z, 1.5));
      for (let z = LOD[spec.lod!].on; z < LOD[spec.lod!].on + 3; z += 0.25) expect(at(z), `${spec.id} z${z}`).toBeGreaterThanOrEqual(3 - 1e-9);
    }
  });
  it("nothing road-like is drawn below country scale", () => {
    for (const spec of SPECS.filter((s) => /^(road|path|rail)/.test(s.id) && !/fill$/.test(s.id))) {
      const on = spec.lod ? LOD[spec.lod].on : (spec.minzoom ?? 0);
      expect(on, spec.id).toBeGreaterThanOrEqual(6);
    }
  });
  it("the sea keeps its outline at every zoom; lakes and small water switch on", () => {
    const st = make("openmaptiles").layers as unknown as L[];
    const sea = st.find((l) => l.id === "water-edge")!;
    expect(sea.maxzoom).toBeUndefined();
    expect(switchRules(1.7).find((r) => r.id === "water-edge-detail")!.on).toBe(LOD.waterDetail.on);
  });
});

describe("regression: the coast is never dashed (owner report: coasts dotted around zoom 5 at northern latitudes)", () => {
  // Cause: a dashed [2,2] "band" layer between the world coastline and the tile coast, which the cut to the street map
  // exposes at latitudes where map zoom = globe zoom + log2(cos lat) falls in the band. It is gone: the world coastline
  // runs solid up to the tile coast's first zoom, and nothing dashes a coast or a country border.
  for (const schema of ["protomaps", "openmaptiles"] as const) {
    it(`${schema}: world coast, sea outline and borders are solid coast-tone lines, and the coast has no gap or band`, () => {
      const st = make(schema).layers as unknown as L[];
      for (const id of ["world-coast", "water-edge", "world-borders", "boundary-country"]) {
        const l = st.find((x) => x.id === id)!;
        expect(l, id).toBeDefined();
        expect(l.paint["line-dasharray"], id).toBeUndefined();
        expect(levelOfPaint(l.paint["line-color"], 0), id).toBe(roleLevel("coast"));
      }
      expect(st.some((l) => /band/.test(l.id))).toBe(false);
      const world = st.find((l) => l.id === "world-coast")!;
      const edge = st.find((l) => l.id === "water-edge")!;
      // never both at once: the world coast is either handed over at the tile coast's first zoom or a placeholder the engine shows only while tiles load
      expect(world.maxzoom).toBe(hasPlaceholder(DEFAULT_HANDOFF[schema], true) ? WORLD_PLACEHOLDER_BELOW : edge.minzoom);
    });
  }
  it("the only dashed world layer is the graticule", () => {
    const st = make("openmaptiles").layers as unknown as L[];
    const dashed = st.filter((l) => /^(world-|graticule|routes-)/.test(l.id) && l.paint["line-dasharray"]).map((l) => l.id);
    expect(dashed.sort()).toEqual(["graticule", ...ROUTE_LAYER_IDS.filter((id) => !/^routes-(faint-p\d|focus|focus-rail|head.*)$/.test(id)).sort()]);
  });
});

describe("a city reads as a city at the zoom the app frames it at (owner: streets appear too late after a click on a city)", () => {
  // The camera of a click: engine/framing.ts (a circle of viewRadiusKm in the free viewport, 25 % margin), converted to the map zoom by the
  // latitude correction. Public geography: Lisbon, Paris, Bucharest, Ho Chi Minh City.
  const CITIES = { lisbon: 38.7, paris: 48.9, bucharest: 44.4, hcmc: 10.8 };
  const framing = (km: number, lat: number, w: number, h: number, inset: number) => radiusFitZoom(km, w, h, inset) + zoomCorrection(lat);
  /** On, as the layer switch settles when the camera arrives from below (it zooms in to a city): the hysteresis band counts against. */
  const on = (e: { on: number; off?: number }, z: number) => z >= e.on + ZOOM_BAND && (e.off === undefined || z < e.off);

  it("the framing zoom table is what the style is tuned to: 10.0 to 11.4 on a 1440x900 desktop for 10 to 18 km", () => {
    const zs = Object.values(CITIES).flatMap((lat) => [10, 12, 14, 18].map((km) => framing(km, lat, 1440, 900, 0)));
    expect(Math.min(...zs)).toBeGreaterThan(9.95);
    expect(Math.max(...zs)).toBeLessThan(11.5);
    expect(framing(12, CITIES.paris, 1440, 900, 0)).toBeCloseTo(10.59, 1);
    expect(framing(12, CITIES.hcmc, 1440, 900, 0)).toBeCloseTo(11.17, 1);
  });
  it("desktop, default 12 km radius, panel closed or open: motorways, primary roads, rivers, lakes and parks are on, and nothing finer (owner 2026-10-08: the city overview is calm)", () => {
    for (const lat of Object.values(CITIES)) for (const inset of [0, 720]) {
      const z = framing(12, lat, 1440, 900, inset);
      for (const k of ["highway", "major", "river", "lake"] as const) expect(on(LOD[k], z), `${k} lat ${lat} inset ${inset} z${z.toFixed(2)}`).toBe(true);
      expect(on(FILL_LOD.park, z), `park lat ${lat}`).toBe(true);
      for (const k of ["secondary", "medium", "link", "rail", "minor", "minorSolid", "service", "path"] as const) expect(on(LOD[k], z), `${k} lat ${lat} inset ${inset} z${z.toFixed(2)}`).toBe(false);
    }
  });
  it("every framing a person can get (10 to 18 km, desktop with or without the panel, a phone): motorways are on, and primary roads on a desktop at 10 to 12 km (the phone framings are 8.8 to 10.2, the primary roads wait for the region scale there)", () => {
    for (const lat of Object.values(CITIES)) for (const km of [10, 12, 14, 18]) for (const [w, h, inset] of [[1440, 900, 0], [1440, 900, 720], [390, 844, 0]] as const) {
      const z = framing(km, lat, w, h, inset);
      expect(on(LOD.highway, z), `${km} km ${w}x${h} inset ${inset} lat ${lat} z${z.toFixed(2)}`).toBe(true);
    }
    for (const lat of Object.values(CITIES)) for (const km of [10, 12]) for (const inset of [0, 720]) {
      const z = framing(km, lat, 1440, 900, inset);
      expect(on(LOD.major, z), `${km} km inset ${inset} lat ${lat} z${z.toFixed(2)}`).toBe(true);
    }
  });
  it("tertiary roads wait for the neighbourhood scale (their tiles exist from OpenMapTiles z11, but the city overview would be a mesh), residential streets follow dotted near z14", () => {
    expect(LOD.medium.on).toBeGreaterThan(11.5);
    expect(on(LOD.medium, framing(12, CITIES.hcmc, 1440, 900, 0))).toBe(false); // 11.17: the closest typical framing
    expect(LOD.minor.on).toBeLessThanOrEqual(14);
    expect(LOD.minor.dash).toBeDefined();
  });
  it("the city overview (map zoom 8 to 11.3) draws the major network only: motorways and trunks, primary roads from z10, all at one art pixel", () => {
    for (let z = 8; z <= 11.3; z += 0.05) {
      const drawn = (["highway", "major", "secondary", "medium", "minor", "minorSolid", "link", "service", "path", "rail"] as const).filter((k) => visibleAt(LOD[k], z));
      expect(drawn, `z${z.toFixed(2)}`).toEqual(z >= LOD.major.on ? ["highway", "major"] : ["highway"]);
    }
  });
  it("far zoom is as calm as before: of the roads only motorways and trunks below z9.8, none below z6 (rivers and region borders started earlier on purpose)", () => {
    for (let z = 0; z <= 9.7; z += 0.1) for (const k of ["major", "secondary", "medium", "minor", "link", "service", "path", "rail", "canal", "stream", "waterDetail"] as const) expect(levelAt(LOD[k], z), `${k} z${z.toFixed(1)}`).toBe(0);
    for (let z = 0; z <= 6; z += 0.1) expect(levelAt(LOD.highway, z)).toBe(0);
  });
  it("the tone hierarchy at the framing: arterials louder than links and rail", () => {
    for (const z of [9, 9.5, 10, 10.5, 11, 11.5]) {
      expect(levelAt(LOD.major, z)).toBeGreaterThanOrEqual(levelAt(LOD.link, z));
      expect(levelAt(LOD.secondary, z)).toBeGreaterThanOrEqual(levelAt(LOD.rail, z));
    }
  });
});

describe("road hierarchy: the class is told by tone and by width (owner: everything was the same colour)", () => {
  // The tiers, loudest first, as palette levels of the 12-level palette (peak = 10, ink = 11). Lowered by about two levels on 2026-10-08
  // (was 10, 8, 6, 4, 3, 2, 2, 2), then primary and secondary raised a level on the same day (7, 6, 5, 3, 2, 1, 1, 1) when the ramp above level 3 was washed out, to keep the tiers apart: the streets are decor, the boxes and labels (peak and ink) must dominate them.
  const TIERS: [string, LodKey, number][] = [
    ["motorway, trunk", "highway", 7],
    ["primary", "major", 6],
    ["secondary", "secondary", 5],
    ["tertiary", "medium", 3],
    ["links, solid residential", "minorSolid", 2],
    ["residential", "minor", 1],
    ["service", "service", 1],
    ["paths", "path", 1],
  ];
  const lightTheme = { background: [0.984, 0.984, 0.984] as const, ink: [0.039, 0.039, 0.039] as const };
  const darkTheme = { background: [0.039, 0.039, 0.039] as const, ink: [0.96, 0.96, 0.96] as const };
  const lightness = (rgb: readonly [number, number, number]) => srgbToOklab(rgb)[0];

  it("the tone table by class (final level, 12 levels)", () => {
    for (const [name, key, level] of TIERS) expect(toneLevel(LOD[key]), name).toBe(level);
    // links are the second faintest tier (the decor), rail the tertiary's tone, rivers and lakes the strong role (water is not a road), the region borders the mid one
    expect(toneLevel(LOD.link)).toBe(2);
    expect(toneLevel(LOD.rail)).toBe(toneLevel(LOD.medium));
    expect(toneLevel(LOD.river)).toBe(roleLevel("strong"));
  });
  it("tone only goes down the hierarchy: motorway >= primary > secondary > tertiary > residential, service and paths softest", () => {
    for (let i = 1; i < TIERS.length; i++) expect(TIERS[i]![2], TIERS[i]![0]).toBeLessThanOrEqual(TIERS[i - 1]![2]);
    // every tier is louder than the next (the bottom of the 12-level ramp is coarse, so the tiers are a level or two apart, and the width tells
    // the two-pixel primary roads from the one-pixel secondary ones): that is what lets a main road stand out of a mesh
    for (const [a, b] of [["highway", "major"], ["major", "secondary"], ["secondary", "medium"], ["medium", "minorSolid"], ["minorSolid", "minor"]] as const) expect(toneLevel(LOD[a]) - toneLevel(LOD[b]), `${a} over ${b}`).toBeGreaterThanOrEqual(1);
    for (const n of LEVEL_COUNTS.filter((x) => x >= 6)) {
      const lvl = (k: LodKey) => toneLevel(LOD[k], n);
      expect(lvl("highway"), `n=${n}`).toBeGreaterThanOrEqual(lvl("major"));
      // (strict with the 12 levels of the app; with fewer, two tiers may share a level)
      if (n >= 12) expect(lvl("major"), `n=${n}`).toBeGreaterThan(lvl("secondary"));
      else expect(lvl("major"), `n=${n}`).toBeGreaterThanOrEqual(lvl("secondary"));
      expect(lvl("secondary"), `n=${n}`).toBeGreaterThanOrEqual(lvl("medium"));
      expect(lvl("medium"), `n=${n}`).toBeGreaterThanOrEqual(lvl("minor"));
      expect(lvl("minor"), `n=${n}`).toBeGreaterThanOrEqual(lvl("path"));
    }
  });
  it("the streets are the quietest element of the map (owner: they are only decor): every minor class strictly dimmer than tertiary, no louder than the dashes of water, and 1 art px wide at every zoom", () => {
    const minors = ["minor", "minorSolid", "link", "service", "path"] as const;
    for (const n of LEVEL_COUNTS.filter((x) => x >= 6)) for (const k of minors) {
      // (strictly below the tertiary tier with the 12 levels of the app; with fewer levels two tiers may share one)
      if (n >= 12) expect(toneLevel(LOD[k], n), `${k} n=${n}`).toBeLessThan(toneLevel(LOD.medium, n));
      else expect(toneLevel(LOD[k], n), `${k} n=${n}`).toBeLessThanOrEqual(toneLevel(LOD.medium, n));
      expect(toneLevel(LOD[k], n), `${k} n=${n}`).toBeLessThanOrEqual(roleLevel(FILL_LOD.park.role, n));
      expect(toneLevel(LOD[k], n), `${k} n=${n}`).toBeLessThanOrEqual(toneLevel(LOD.secondary, n));
    }
    // the dotted residential streets, service roads and paths are the very faintest and never louder than the rail or the links
    for (const k of ["minor", "service", "path"] as const) expect(toneLevel(LOD[k]), k).toBeLessThanOrEqual(toneLevel(LOD.link));
    // they enter after the tertiary roads (links excepted) and are not drawn wider than one art pixel at any zoom (floor, centre sampling, stair removal)
    for (const id of ["road-minor-dotted", "road-minor", "road-link-dotted", "road-other-dotted", "path-dotted"]) expect(artWidthStopsOf(SPECS.find((s) => s.id === id)!), id).toBe(1);
    for (const k of ["minor", "minorSolid", "service", "path"] as const) expect(LOD[k].on, k).toBeGreaterThan(LOD.medium.on); // (the links come with the city framing, in the faint tier)
  });
  it("the strongest road tier stays well below the ink AND below the coast and the peak (owner 2026-10-08: the box, at rest the peak level, must dominate the streets; the coast level is the map's loudest, for coastlines and borders)", () => {
    for (const n of LEVEL_COUNTS) {
      const ink = n - 1;
      for (const [name, key] of TIERS) expect(toneLevel(LOD[key], n), `${name} n=${n}`).toBeLessThan(ink);
      // (with 3 or 4 levels the map has one or two greys and the motorway shares the peak)
      if (n >= 6) expect(toneLevel(LOD.highway, n), `n=${n}`).toBeLessThan(peakLevel(n));
      else expect(toneLevel(LOD.highway, n), `n=${n}`).toBeLessThanOrEqual(peakLevel(n));
    }
    for (const n of LEVEL_COUNTS.filter((x) => x >= 8)) expect(toneLevel(LOD.highway, n), `n=${n}`).toBeLessThan(coastLevel(n));
    // 12 levels: three levels below the box's peak and two below the coast, so a box is plainly louder than the loudest road (ratio of lightness steps, both themes)
    expect(peakLevel(12) - toneLevel(LOD.highway, 12)).toBeGreaterThanOrEqual(3);
    expect(coastLevel(12) - toneLevel(LOD.highway, 12)).toBeGreaterThanOrEqual(2);
    for (const t of [lightTheme, darkTheme]) {
      const ramp = buildRamp(t.background as never, t.ink as never, 12);
      const top = lightness(ramp[toneLevel(LOD.highway)]!);
      const inkL = lightness(ramp[11]!);
      const bgL = lightness(ramp[0]!);
      // the loudest road covers at most MAP_CONTRAST(_DARK) of the way from the page to the ink
      expect(Math.abs(top - bgL) / Math.abs(inkL - bgL)).toBeLessThanOrEqual(MAP_CONTRAST_DARK + 1e-6);
    }
  });
  it("tone separation: adjacent tiers differ by at least 0.02 of OKLab lightness (light and dark) from the primary up to the secondary, 0.03 between secondary and tertiary, 0.035 below it (RELAXED on 2026-10-08, the map wash: they were 0.045 / 0.045 / 0.04; the faint end of the ramp is fixed and the tiers above it now rise to a coast at 3.1:1 instead of 5.2:1, so the steps shrank; the widths and the dashes carry the rest)", () => {
    for (const t of [lightTheme, darkTheme]) {
      const ramp = buildRamp(t.background as never, t.ink as never, 12);
      const L = (k: LodKey) => lightness(ramp[toneLevel(LOD[k])]!);
      const dist = (a: LodKey, b: LodKey) => Math.abs(L(a) - L(b));
      // (the 12-level ramp has steps of 0.040 to 0.053 of lightness up to level 3 in light, 0.048 in dark, and 0.024 to 0.04 from level 3 to the coast
      // since the wash of 2026-10-08; the road tiers are one or two levels apart)
      expect(dist("major", "secondary")).toBeGreaterThan(0.02);
      expect(dist("secondary", "medium")).toBeGreaterThan(0.03);
      expect(dist("medium", "minorSolid")).toBeGreaterThan(0.04);
      expect(dist("minorSolid", "minor")).toBeGreaterThan(0.035);
      expect(dist("highway", "major")).toBeGreaterThan(0.015);
      // the road tiers against the page: every class is there (the paths too), at the lowest map level in the case of the dotted ones
      const bg = lightness(ramp[0]!);
      expect(Math.abs(L("path") - bg)).toBeGreaterThan(0.03);
      // and the whole hierarchy spans a clear range
      expect(dist("highway", "path")).toBeGreaterThan(0.18);
    }
  });
  it("widths: motorway, trunk and primary are 1 art px at the city overview and framings (up to 11.4 on a desktop) and 2 from MAJOR_WIDE_FROM, every other class 1 px", () => {
    const widthAt = (id: string, z: number) => {
      const w = artWidthStopsOf(SPECS.find((s) => s.id === id)!);
      return typeof w === "number" ? w : expInterp(w, z, 1.5);
    };
    for (const z of [8, 9, 9.5, 10, 10.6, 11.4, 12, MAJOR_WIDE_FROM - 0.02]) {
      expect(widthAt("road-highway-case", z), `highway z${z}`).toBe(1);
      expect(widthAt("road-major-case", z), `primary z${z}`).toBe(1);
      expect(widthAt("road-secondary-case", z), `secondary z${z}`).toBe(1);
      expect(widthAt("road-medium-case", z), `tertiary z${z}`).toBe(1);
    }
    for (const z of [MAJOR_WIDE_FROM + 0.05, 13.5, 14.5]) {
      expect(widthAt("road-highway-case", z), `highway z${z}`).toBe(2);
      expect(widthAt("road-major-case", z), `primary z${z}`).toBe(2);
      expect(widthAt("road-secondary-case", z), `secondary z${z}`).toBe(1);
      expect(widthAt("road-medium-case", z), `tertiary z${z}`).toBe(1);
      expect(widthAt("road-minor", z), `residential z${z}`).toBeLessThanOrEqual(1.0001);
    }
    // below the step they are one pixel, and the step is abrupt (no width between 1.25 and 1.6 where a line is one or two cells wide by offset)
    expect(widthAt("road-highway-case", MAJOR_WIDE_FROM - 0.2)).toBe(1);
    expect(widthAt("road-highway-case", MAJOR_WIDE_FROM + 0.01)).toBe(2);
    const w = (z: number) => widthAt("road-major-case", z);
    for (let z = MAJOR_WIDE_FROM - 0.2; z < MAJOR_WIDE_FROM + 0.2; z += 0.001) expect([1, 2].some((v) => Math.abs(w(z) - v) < 0.2) || z > MAJOR_WIDE_FROM - 1e-9 && z < MAJOR_WIDE_FROM + 0.011).toBe(true);
    // the framings the app uses (10.0 to 11.4 on a desktop, 8.8 to 10.2 on a phone) and the zooms between them and the region: one art pixel (owner
    // 2026-10-08: two-pixel roads made the city overview a mesh); the step is after the tertiary roads' own tiles (z11) and before the street scale
    expect(MAJOR_WIDE_FROM).toBeGreaterThanOrEqual(12);
    expect(MAJOR_WIDE_FROM).toBeLessThanOrEqual(13);
  });
  it("the two-pixel roads are a wide ink class (never thinned) from the step on, a thin one below it", () => {
    const spec = SPECS.find((s) => s.id === "road-major-case")!;
    const op = linePaint(spec, 3).paint["line-opacity"] as unknown[];
    const at = (z: number) => {
      let v = op[4] as number; // ["interpolate", ["linear"], ["zoom"], z0, v0, z1, v1, ...]
      for (let i = 3; i + 1 < op.length; i += 2) if ((op[i] as number) <= z + 1e-9) v = op[i + 1] as number;
      return v;
    };
    expect(at(8.5)).toBeCloseTo(THIN_INK, 6);
    expect(at(11)).toBeCloseTo(THIN_INK, 6);
    expect(at(MAJOR_WIDE_FROM + 0.02)).toBe(1);
    expect(at(13.5)).toBe(1);
  });
});

describe("earlier detail (owner: a country fills the screen before the region lines appear)", () => {
  // France, Germany, Spain and Colombia filling a 1440x900 viewport: a circle whose diameter is the viewport height (no margin), at the
  // country's centre latitude: the zoom at which the country is the whole picture
  const COUNTRIES: [string, number, number][] = [
    ["France", 500, 46.5],
    ["Germany", 430, 51],
    ["Spain", 500, 40],
    ["Colombia", 700, 4.5],
    ["Italy", 600, 42],
  ];
  const fillZoom = (km: number, lat: number) => radiusFitZoom(km, 1440, 900, 0, 0) + zoomCorrection(lat);

  it("the region lines are on when a country fills the screen", () => {
    for (const [name, km, lat] of COUNTRIES) {
      const z = fillZoom(km, lat);
      expect(z, `${name} z${z.toFixed(2)}`).toBeGreaterThanOrEqual(LOD.regionBorder.on + ZOOM_BAND);
    }
  });
  it("the switch zooms are earlier than the ramps they replace were at their middle, and not before the data exists", () => {
    // before (HEAD aae202e): region 4.5..6.5, lake 7.5..10, river 8.6..10.4, park 8.4..10.6, sea 5.2..10 (rail, 10.2..12.2, is a road class: it left
    // this list when the city overview was calmed, 2026-10-08)
    const BEFORE = { regionBorder: [4.5, 6.5], lake: [7.5, 10], river: [8.6, 10.4] } as const;
    for (const k of Object.keys(BEFORE) as (keyof typeof BEFORE)[]) expect(LOD[k].on, k).toBeLessThanOrEqual((BEFORE[k][0] + BEFORE[k][1]) / 2 - 0.5);
    expect(FILL_LOD.park.on).toBeLessThanOrEqual((8.4 + 10.6) / 2 - 0.5);
    // none of them starts before the data exists (OpenMapTiles): lakes z3, rivers z4, parks z5 (rail, z8: it only adds clutter, it enters with the links)
    expect(LOD.lake.on).toBeGreaterThanOrEqual(3);
    expect(LOD.river.on).toBeGreaterThanOrEqual(4);
    expect(FILL_LOD.park.on).toBeGreaterThanOrEqual(5);
  });
  it("the region lines start just after the cut at the equator (and later further north, where the cut is at a lower map zoom): the globe never gets them", () => {
    expect(LOD.regionBorder.on).toBeGreaterThanOrEqual(toMapZoomAtCut(0) - 0.01);
  });
  it("far zoom stays calm: roads have not moved", () => {
    expect(LOD.highway.on).toBeGreaterThanOrEqual(6);
    expect(LOD.major.on).toBeGreaterThanOrEqual(8.5);
  });
});

const toMapZoomAtCut = (lat: number) => HANDOVER.cutBackZoom + zoomCorrection(lat);

describe("the buildings a selected site raises (core/spot.ts bandedBuildings)", () => {
  type LB = L & { source?: string; "source-layer"?: string; filter?: unknown };
  const layers = (schema: Schema) => make(schema).layers as unknown as LB[];

  it("are drawn from a floor well under the building classes, and hand over to them: the surfaces to 14.4, the outlines to 15.4, a hair of overlap", () => {
    const fill = spotBuildingRange("fill");
    const outline = spotBuildingRange("outline");
    expect(fill.from).toBe(SPOT_BUILDING_FLOOR);
    expect(SPOT_BUILDING_FLOOR).toBeGreaterThanOrEqual(13); // the tiles hold buildings from z13 and MapLibre draws the tiles of zoom floor(zoom): lower is nothing to draw
    expect(SPOT_BUILDING_FLOOR).toBeLessThan(LOD.buildingOutline.on - 1); // and a city overview, a continent, the globe have none
    expect(fill.to).toBeGreaterThanOrEqual(FILL_LOD.building.on);
    expect(fill.to).toBeLessThan(FILL_LOD.building.on + 0.2);
    expect(outline.to).toBeGreaterThanOrEqual(LOD.buildingOutline.on);
    expect(outline.to).toBeLessThan(LOD.buildingOutline.on + 0.2);
  });

  it("have a layer per band, the outermost first, sparser the further out, all UNDER the map's own building surface; the outline only inside the box, under the map's own outline", () => {
    for (const schema of ["protomaps", "openmaptiles"] as const) {
      const ls = layers(schema);
      const ids = ls.map((l) => l.id);
      const bands = ids.filter((id) => id.startsWith("spot-building-fill-"));
      expect(bands, schema).toEqual(["spot-building-fill-4", "spot-building-fill-3", "spot-building-fill-2", "spot-building-fill-1", "spot-building-fill-0"]);
      for (const id of bands) expect(ids.indexOf(id), `${schema} ${id}`).toBeLessThan(ids.indexOf("building-fill"));
      expect(ids.indexOf("spot-building-outline"), schema).toBeLessThan(ids.indexOf("building-outline"));
      const patternOf = (id: string) => decodePattern(ls.find((l) => l.id === id)!.paint["fill-color"] as string);
      expect(bands.map((id) => patternOf(id)), schema).toEqual([4, 3, 2, 1, 0].map((band) => PATTERN[SPOT_BUILDING_PATTERNS[band]!]));
      expect(ls.find((l) => l.id === "spot-building-outline")!.filter, schema).toEqual(["==", ["get", "band"], 0]);
      for (const id of [...bands, "spot-building-outline"]) {
        const l = ls.find((x) => x.id === id)!;
        expect(l.source, id).toBe(SPOT_BUILDING_SOURCE);
        expect(l.minzoom, id).toBe(SPOT_BUILDING_FLOOR);
      }
    }
  });

  it("reads the buildings from the map's own tile source: no source of its own, no hidden layer", () => {
    for (const schema of ["protomaps", "openmaptiles"] as const) {
      const style = make(schema);
      expect(Object.keys(style.sources).filter((k) => (style.sources[k] as { type: string }).type === "vector"), schema).toEqual(["tiles"]);
      expect(Object.keys(style.sources), schema).toContain(SPOT_BUILDING_SOURCE);
      expect((style.sources[SPOT_BUILDING_SOURCE] as { type: string }).type, schema).toBe("geojson");
      expect(spotBuildingLayer(schema)).toBe(schema === "protomaps" ? "buildings" : "building");
      expect(SPECS.find((x) => x.id === "building-fill")![schema === "protomaps" ? "pm" : "omt"]!.layer).toBe(spotBuildingLayer(schema));
    }
  });

  it("have a dither that thins out ring by ring: the lit share of every pattern is lower than the one inside it", () => {
    const share = (name: (typeof SPOT_BUILDING_PATTERNS)[number]) => {
      const lit = (x: number, y: number): boolean => {
        switch (PATTERN[name]) {
          case PATTERN.flat: return true;
          case PATTERN.most: return !((x & 1) === 1 && (y & 1) === 1);
          case PATTERN.checker: return ((x + y) & 1) === 0;
          case PATTERN.quarter: return (x & 1) === 0 && (y & 1) === 0;
          default: return (x & 3) === 0 && (y & 3) === 0 ? true : (x & 3) === 2 && (y & 3) === 2;
        }
      };
      let n = 0;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (lit(x, y)) n++;
      return n / 64;
    };
    const shares = SPOT_BUILDING_PATTERNS.map(share);
    expect(shares).toEqual([1, 0.75, 0.5, 0.25, 0.125]);
  });
});
