/**
 * The street map engine: MapLibre (globe -> Web Mercator) drawing plain channels, the pixel-pass compositor on a
 * separate overlay context, an HTML overlay of markers and labels, the tile source manager. (The credits are the host's
 * "Credits" link, components/attribution-button.tsx.)
 * Imperative and framework-free; `street-map-canvas.tsx` is the React lifecycle around it. This module (and
 * everything it imports) is the lazy street chunk: it never loads on the server or with the globe.
 *
 * Lifecycle (docs/street-architecture.md has the long version):
 *  1. create: DOM, tile-less style (world lines draw at once), compositor, HUD, listeners; start the source manager;
 *  2. the manager probes the primary (TileJSON); on success the style gets the tile source; every later transition
 *     (fallback, capped, recovery) swaps the style under a held overlay frame;
 *  3. frames are on demand: the overlay redraws on the map's `render` event or while a reveal / dissolve animates;
 *  4. dispose: unregister protocols, observers, timers; remove the map (frees its context), dispose the compositor
 *     (frees the overlay context), remove all DOM. Safe to call twice.
 */
import { LngLat, Map as MLMap, setWorkerUrl, type StyleSpecification } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { readTheme, type GlobeTheme } from "../engine/colors";
import { applyDebugLevels } from "../engine/palette";
import { attachWheelInput } from "../engine/wheel-input";
import { watchDevicePixelRatio } from "../engine/dpr";
import { placeFraming } from "../engine/framing";
import { INSET_EASE } from "../engine/tuning";
import { LodTree, buildLodNodes, newLodCamera, setLodCamera } from "../engine/lod-tree";
import { registerMapToGlobe, zoomCorrection } from "./core/registration";
import { perfEnd, perfStart } from "../engine/perf";
import { clampInset, fadeMask, insetShiftBuf } from "../engine/inset";
import { INK_THRESHOLD, SOLID_FROM } from "./core/art-line";
import { cellCssFor, cellDevicePx, EasedValue, revealRadiusDevice } from "./core/pixel";
import { isPmtilesUrl, type SourceDescriptor } from "./core/source-descriptor";
import { TileSourceManager, type SourceId, type TileStatus } from "./core/tile-source-manager";
import { legFeatures, legHeads, legKeysAt } from "./core/routes";
import { LEG_MODES } from "../paths/modes";
import { Compositor, type OutputSize } from "./gl/compositor";
import type { WarpCamera } from "./core/warp";
import { buildPalette } from "./core/palette";
import { snapCenter } from "./core/snap";
import type { PassParams } from "./gl/pixel-pass";
import { createTileNetwork } from "./net/tile-protocols";
import { SATELLITE_TILES } from "./core/satellite";
import { probeSource, type ProbeConfig, type ProbeOutcome } from "./net/probe";
import { HudLayer } from "./overlay/hud-layer";
import { LayerSwitch, switchRules, type SwitchView } from "./style/layer-switch";
import { TrailDotsLayer, dotLegs } from "../paths/trail-dots-layer";
import { capReach, viewCap } from "./core/view-cap";
import { fadeStraight, thinLegs, thinZoomOf, type ThinLeg } from "../paths/thin";
import { DEFAULT_HANDOFF, PLACEHOLDER_LAYERS, PLACEHOLDER_REPLACES, PLACEHOLDER_OVERLAP_MS, PLACEHOLDER_SETTLE_MS, ROUTE_LAYER_IDS, applyCell, applyDashScale, applyKeptLegs, buildStreetStyle, placeholderWanted, dashStepOf, focusFilter, graticule, headFocusFilter, ROUTE_HEAD_FOCUS_ID, hasPlaceholder, routeLayerId, seaFrom, SPOT_SOURCE, SPOT_BUILDING_SOURCE, spotBuildingLayer, spotBuildingRange, spotQueries, type StyleTiles } from "./style/street-style";
import { onSchemeChange } from "../engine/scheme";
import { waveGeometry, waveTotalMs } from "./core/wave";
import { STREET_TUNING } from "./tuning";
import { bandedBuildings, clipLine, isSiteRect, placeRect, sameRect, spotFollow, spotRect, type CellRect } from "./core/spot";
import type { AnimateOptions, FlyOptions, RevealOptions, StreetDebug, StreetMap, StreetMapOptions, StreetView } from "./types";

export class StreetUnavailableError extends Error {
  constructor(message = "WebGL2 is not available") {
    super(message);
    // Same name as the globe's error, so one check in the React wrapper covers both.
    this.name = "WebGLUnavailableError";
  }
}

let webgl2: boolean | undefined;
/** Whether a WebGL2 context can be created at all (probed once per page, released at once). */
function isWebGL2Available(): boolean {
  if (webgl2 !== undefined) return webgl2;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    webgl2 = gl !== null;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    webgl2 = false;
  }
  return webgl2;
}

let instances = 0;
let workerReady = false;

const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const lineFc = (polylines: readonly (readonly (readonly [number, number])[])[]): GeoJSON.FeatureCollection => ({
  type: "FeatureCollection",
  features: [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: polylines.map((l) => l.map((p) => [p[0], p[1]])) } }],
});

/** `cubic-bezier(x1, y1, x2, y2)` easing, solved with Newton / bisection (the app's standard curve for the inset). */
function bezier([x1, y1, x2, y2]: readonly [number, number, number, number]): (t: number) => number {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sy = (t: number) => ((ay * t + by) * t + cy) * t;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0, hi = 1, t = x;
    for (let i = 0; i < 24; i++) {
      const v = sx(t);
      if (Math.abs(v - x) < 1e-6) break;
      if (v < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return sy(t);
  };
}
const insetEase = bezier(INSET_EASE);

/** Map zoom change (levels) below which a pan counts as steady: the scale error stays under a fifth of a cell at the screen edge. */
const STEADY_ZOOM = 3e-4;

export function createStreetMap(container: HTMLElement, opts: StreetMapOptions): StreetMap {
  if (!isWebGL2Available()) throw new StreetUnavailableError();
  applyDebugLevels();
  const tAll = perfStart();
  const instance = ++instances;
  if (!workerReady) {
    setWorkerUrl(workerUrl);
    workerReady = true;
  }

  // ---- DOM -----------------------------------------------------------------------------------------------------
  const root = document.createElement("div");
  root.dataset.streetRoot = "";
  Object.assign(root.style, {
    position: "absolute",
    inset: "0",
    overflow: "hidden",
    background: opts.embedded ? "transparent" : "var(--background)",
    pointerEvents: opts.embedded ? "none" : "",
  } satisfies Partial<CSSStyleDeclaration>);
  const mapEl = document.createElement("div");
  mapEl.setAttribute("aria-hidden", "true");
  Object.assign(mapEl.style, { position: "absolute", left: "0", top: "0" } satisfies Partial<CSSStyleDeclaration>);
  const hudRoot = document.createElement("div");
  hudRoot.dataset.streetOverlay = "";
  hudRoot.setAttribute("aria-hidden", "true");
  root.append(mapEl);
  container.append(root);

  // ---- state ---------------------------------------------------------------------------------------------------
  let disposed = false;
  let reduced = opts.reducedMotion;
  let theme: GlobeTheme = readTheme(root);
  let inset = 0;
  let mapLost = false;
  let renders = 0;
  let heldZoom: number | null = null;
  /** false: the host shows something else; the map renders (tiles load) but no overlay work and no pass happen. */
  let active = true;
  let selected = opts.selectedSlug;
  let focused = opts.focusedSlug;
  const places = new Map(opts.places.map((p) => [p.slug, p]));
  const primaryIsPmtiles = isPmtilesUrl(opts.tiles.primaryUrl);
  const hasFallback = opts.tiles.fallbackPmtilesUrl !== null;
  const dprNow = () => window.devicePixelRatio || 1;
  const cellNow = () => cellCssFor(root.clientWidth, root.clientHeight, dprNow());
  let cellCss = cellNow();
  /**
   * Native art-resolution mode (default): MapLibre renders ONE PIXEL PER ART CELL (pixelRatio = 1 / cell) and the pass runs
   * on that grid; the overlay canvas is `cols x rows` and the browser scales it up with nearest-neighbour. `highResolution`
   * keeps the device-resolution render the sharp reveal and the sharp dissolve need.
   */
  const native = !opts.highResolution;
  /**
   * The art grid: `cols x rows` cells covering the root (a partial cell at the right/bottom edge is clipped by the root).
   * MapLibre reads an INTEGER container size, so the map box is `cssW x cssH` css px (the grid rounded up to whole css px)
   * and its pixel ratio is `cols / cssW`: one canvas pixel per cell, an exact 1:1 between the map, the pass and the screen.
   * The box is a little larger than the root; padding `gridPadR` / `gridPadB` keeps the projection centre on the root's centre.
   */
  interface Grid { cols: number; rows: number; cssW: number; cssH: number; cell: number; pr: number }
  /** Map pixels per art cell per axis (native mode). 2 keeps short dashes alive; 1 is the cheapest. */
  const clampScale = (n: number) => (native ? Math.max(1, Math.min(3, Math.round(n))) : 1);
  const scale = clampScale(opts.renderScale ?? STREET_TUNING.renderScale);
  const gridNow = (): Grid => {
    const w = Math.max(1, root.clientWidth);
    const h = Math.max(1, root.clientHeight);
    if (!native) return { cols: w, rows: h, cssW: w, cssH: h, cell: 1, pr: Math.min(dprNow(), 2) };
    const cell = cellNow();
    const cols = Math.max(1, Math.ceil(w / cell - 1e-6));
    const rows = Math.max(1, Math.ceil(h / cell - 1e-6));
    const cssW = Math.max(w, Math.ceil(cols * cell - 1e-6));
    const cssH = Math.max(h, Math.ceil(rows * cell - 1e-6));
    return { cols, rows, cssW, cssH, cell, pr: (scale * cols + 1e-6) / cssW };
  };
  let artGrid = gridNow();
  let gridPadR = native ? artGrid.cssW - root.clientWidth : 0;
  let gridPadB = native ? artGrid.cssH - root.clientHeight : 0;
  /** CSS px of one art cell as the MAP sees it (style widths are authored against it). */
  const mapCell = () => (native ? artGrid.cssW / artGrid.cols : cellCss);

  let world: { coastlines: GeoJSON.FeatureCollection; borders: GeoJSON.FeatureCollection } = opts.world ?? { coastlines: EMPTY_FC, borders: EMPTY_FC };
  const grid = graticule(15, 3);
  // Every leg of every route is one source, built once; the selected place's legs are the keys the focus layers filter on (`setFilter`).
  const legs = legFeatures(opts.routes);
  const heads = legHeads(opts.routes);
  let trailDotsRef: TrailDotsLayer | null = null;
  const placeBySlug = (slug: string | null) => (slug ? opts.places.find((p) => p.slug === slug) : undefined);
  let focusKeys = legKeysAt(opts.routes, placeBySlug(opts.selectedSlug));
  let pathsOn = opts.paths !== false;
  const applyFocus = () => {
    for (const mode of LEG_MODES) {
      for (const id of [routeLayerId("routes-focus", mode)]) {
        if (map.getLayer(id)) map.setFilter(id, focusFilter(mode, focusKeys));
      }
    }
    if (map.getLayer(ROUTE_HEAD_FOCUS_ID)) map.setFilter(ROUTE_HEAD_FOCUS_ID, headFocusFilter(focusKeys));
    trailDotsRef?.setFocus(focusKeys);
  };
  const applyPathsVisible = () => {
    trailDotsRef?.setVisible(pathsOn);
    for (const id of ROUTE_LAYER_IDS) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", pathsOn ? "visible" : "none");
  };
  // The places at the far ends of the lit legs are drawn at any zoom (a lit leg would otherwise run between missing markers).
  let lodRef: LodTree;
  const syncRouteStops = (slug: string | null) => {
    const place = placeBySlug(slug);
    const forced: number[] = [];
    if (place) {
      for (const route of opts.routes) {
        route.points.forEach((p, i) => {
          if (p.lat !== place.lat || p.lon !== place.lon) return;
          for (const q of [route.points[i - 1], route.points[i + 1]]) {
            const other = q && opts.places.find((x) => x.lat === q.lat && x.lon === q.lon);
            if (other) forced.push(lodRef.indexOf(other.slug));
          }
        });
      }
    }
    lodRef.setExtraForced(forced);
  };
  const descriptors: Partial<Record<SourceId, SourceDescriptor>> = {};

  // ---- tile network + source manager ----------------------------------------------------------------------------
  const requestTimeoutMs = opts.requestTimeoutMs ?? opts.thresholds?.requestTimeoutMs ?? 10_000;
  const probeTimeoutMs = opts.probeTimeoutMs ?? 3000;
  const probeConfig = (role: SourceId): ProbeConfig | null => {
    if (role === "primary") return { role, kind: primaryIsPmtiles ? "pmtiles" : "tilejson", url: opts.tiles.primaryUrl, maxZoomCap: null, timeoutMs: probeTimeoutMs };
    const url = opts.tiles.fallbackPmtilesUrl;
    return url ? { role, kind: "pmtiles", url, maxZoomCap: opts.tiles.maxFallbackZoom, timeoutMs: probeTimeoutMs } : null;
  };
  const manager: TileSourceManager = new TileSourceManager({
    hasFallback,
    cappedMaxZoom: STREET_TUNING.cappedMaxZoom,
    fullMaxZoom: opts.maxZoom ?? STREET_TUNING.maxZoom,
    force: opts.forceSource ?? null,
    timings: opts.timings,
    thresholds: { ...opts.thresholds, requestTimeoutMs },
    io: {
      now: () => performance.now(),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (h) => window.clearTimeout(h as number),
      probe: async (role) => {
        const cfg = probeConfig(role);
        if (!cfg) return { ok: false, ms: 0, reason: "invalid" as const };
        const r: ProbeOutcome = await probeSource(cfg);
        if (r.ok && r.descriptor) descriptors[role] = r.descriptor;
        return { ok: r.ok, ms: r.ms, reason: r.reason };
      },
    },
    onStatus: (status, previous) => applyStatus(status, previous),
  });
  const net = createTileNetwork({ instance, manager, requestTimeoutMs });

  const styleTiles = (d: SourceDescriptor | undefined): StyleTiles | null =>
    d ? { tiles: net.styleTiles(d), minzoom: d.minzoom, maxzoom: d.maxzoom, bounds: d.bounds } : null;
  /** The active style keeps the world lines as a hidden placeholder (street/style/street-style.ts WORLD_PLACEHOLDER_BELOW). */
  let placeholderStyle = false;
  let placeholderOn = false;
  /** The tile level the placeholder last looked at, and whether the tiles lag a CHANGE of it (not a pan at the same level: #503). */
  let placeholderLevel = Number.NaN;
  let placeholderZoomLag = false;
  let placeholderSwappedAt = -Infinity;
  let placeholderRetry: number | undefined;
  let placeholderHide: number | undefined;
  // The binary switches of the style (style/layer-switch.ts): road classes, fills, the graticule and the sea texture are on or off, decided
  // from the camera with a hysteresis; the compositor's temporal ease does the fading, by time.
  let layerSwitch = new LayerSwitch([]);
  let mapRef: MLMap | null = null;
  const switchView = (zoom: number, lat: number): SwitchView => ({ zoom, unifiedZoom: zoom - zoomCorrection(lat), heightPx: Math.max(1, root.clientHeight) });
  const buildStyle = (d: SourceDescriptor | undefined): StyleSpecification => {
    const schema = d?.schema ?? "openmaptiles";
    placeholderStyle = hasPlaceholder(DEFAULT_HANDOFF[schema], d !== undefined);
    placeholderOn = false;
    placeholderLevel = Number.NaN;
    const at = mapRef ? mapRef.getCenter() : { lat: opts.view.lat };
    layerSwitch = new LayerSwitch(switchRules(seaFrom(DEFAULT_HANDOFF[schema])));
    layerSwitch.update(switchView(mapRef ? mapRef.getZoom() : opts.view.zoom, at.lat));
    return buildStreetStyle({
      schema: d?.schema ?? "openmaptiles",
      tiles: styleTiles(d),
      // (no satellite ground where the browser has no OffscreenCanvas, which reads the tiles: the map is as it was)
      satellite: typeof OffscreenCanvas === "undefined" ? undefined : net.satelliteTiles(SATELLITE_TILES),
      coastlines: world.coastlines,
      borders: world.borders,
      graticule: grid,
      routes: legs,
      heads,
      focusKeys,
      pathsVisible: pathsOn,
      overlayDots: true,
      projection: opts.projection ?? "globe",
      cellCss: mapCell(),
      visible: layerSwitch.visibleIds(),
    });
  };

  // ---- map -----------------------------------------------------------------------------------------------------
  const sizeMapBox = () => {
    mapEl.style.width = `${artGrid.cssW}px`;
    mapEl.style.height = `${artGrid.cssH}px`;
  };
  sizeMapBox();
  perfEnd("street.create.setup", tAll);
  const tMap = perfStart();
  const map = new MLMap({
    container: mapEl,
    style: buildStyle(undefined),
    center: [opts.view.lon, opts.view.lat],
    zoom: opts.view.zoom,
    pixelRatio: artGrid.pr,
    minZoom: opts.minZoom ?? STREET_TUNING.minZoom,
    maxZoom: opts.maxZoom ?? STREET_TUNING.maxZoom,
    attributionControl: false,
    renderWorldCopies: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    keyboard: false,
    fadeDuration: 0,
    canvasContextAttributes: { antialias: false, preserveDrawingBuffer: false },
  });
  mapRef = map;
  perfEnd("street.create.maplibre", tMap);
  map.touchZoomRotate.disableRotation();
  // MapLibre's stylesheet is not used, so what it would give the canvas container is set here.
  const canvasBox = map.getCanvasContainer();
  Object.assign(canvasBox.style, { position: "absolute", inset: "0", touchAction: "none", cursor: "grab" } satisfies Partial<CSSStyleDeclaration>);
  // The standalone map takes the wheel the way the globe does (engine/wheel.ts): a pinch and a mouse wheel zoom about the pointer, a two-finger swipe pans. MapLibre's
  // own wheel zoom is off (it zooms on any wheel); a touch screen's pinch stays MapLibre's, which already zooms about the midpoint of the fingers. Embedded, the host owns input.
  let detachWheel: (() => void) | null = null;
  if (!opts.embedded) {
    map.scrollZoom.disable();
    canvasBox.style.overscrollBehavior = "none";
    detachWheel = attachWheelInput(canvasBox, {
      begin: () => map.stop(),
      zoom(dLog2, clientX, clientY) {
        const r = canvasBox.getBoundingClientRect();
        const at: [number, number] = [clientX - r.left, clientY - r.top];
        const zoom = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), map.getZoom() + dLog2));
        if (zoom === map.getZoom()) return;
        map.easeTo({ zoom, around: map.unproject(at), duration: 0, essential: true });
      },
      // The content follows the fingers: panBy moves the CENTRE, the other way.
      pan: (dx, dy) => void map.panBy([-dx, -dy], { duration: 0 }),
    });
  }
  const mapCanvas = map.getCanvas();
  Object.assign(mapCanvas.style, { position: "absolute", left: "0", top: "0" } satisfies Partial<CSSStyleDeclaration>);
  // The canvas is decoration: no tab stop, no accessible name (the places list is the accessible path).
  mapCanvas.tabIndex = -1;
  mapCanvas.removeAttribute("aria-label");
  mapCanvas.removeAttribute("role");
  // Kept from creation: `getExtension` returns null once the context is lost (test hook).
  const mapLoseExt = (mapCanvas.getContext("webgl2") as WebGL2RenderingContext | null)?.getExtension("WEBGL_lose_context") ?? null;

  // ---- compositor capabilities -------------------------------------------------------------------------------------
  const revealV = new EasedValue(STREET_TUNING.revealMs, reduced);
  const sharpV = new EasedValue(STREET_TUNING.dissolveMs, reduced, opts.initialSharp ?? 0);
  const blendV = new EasedValue(STREET_TUNING.dissolveMs, reduced, opts.initialBlend ?? 1);
  // The street map comes in (and goes out) as a wave of tiles from the middle of the screen (#589, core/wave.ts): off under reduced motion, where it is a cut anyway. Two clocks: the dissolve's own
  // (`blendV`, driven by the zoom or a time) and the map's FIRST appearance: hidden until its first tiles are in (`idle`), then a wave on a clock of its own, also when the map opens straight (a reload with a place selected).
  const waveOn = !reduced;
  // (a map made for a zoom has no entrance: it is shown, not "hidden until its first tiles are in" and then drawn on by a wave, which on a device that makes the map only when it is needed, one that does not premount it, was the map vanishing at the end of a zoom and coming back in squares)
  const entrance = opts.entrance !== false && !reduced;
  let loadState: "pending" | "running" | "done" = entrance ? "pending" : "done";
  let loadStart = 0;
  let lastWaveTotal = 0;
  // (development only: `__streetWaveMs = 700` freezes the wave at 700 ms to look at one frame of it, `__streetWaveReplay()` runs the first appearance again)
  const debugMs = (): number | null => (import.meta.env?.DEV ? ((globalThis as { __streetWaveMs?: number }).__streetWaveMs ?? null) : null);
  if (import.meta.env?.DEV && typeof window !== "undefined") {
    (window as unknown as { __streetWaveReplay?: () => void }).__streetWaveReplay = () => {
      loadState = "running";
      loadStart = performance.now();
      kick();
    };
  }
  const loadMsNow = (total: number): number => debugMs() ?? (loadState === "pending" ? 0 : loadState === "done" ? total : Math.min(total, performance.now() - loadStart));
  const waveParams = (outW: number, outH: number, cell: number) => {
    // the wave starts from where the visitor is looking: the selected place when there is one (a reload with a city selected), else the middle of the part of the canvas the panel beside the map leaves free
    const place = selected ? places.get(selected) : undefined;
    const box = map.getContainer();
    const pad = map.getPadding();
    const c = place
      ? map.project([place.lon, place.lat])
      : { x: (pad.left ?? 0) + (box.clientWidth - (pad.left ?? 0) - (pad.right ?? 0)) / 2, y: (pad.top ?? 0) + (box.clientHeight - (pad.top ?? 0) - (pad.bottom ?? 0)) / 2 };
    const k = native ? 1 / cellCss : dprNow();
    const cx = Math.min(outW, Math.max(0, c.x * k));
    const cy = Math.min(outH, Math.max(0, c.y * k));
    const { tile, rings } = waveGeometry(outW, outH, cell, cx, cy);
    const total = waveTotalMs(rings);
    lastWaveTotal = total;
    // the dissolve at `blend` is the wave at that share of its length; the first appearance is on its own clock; the later of the two holds the map back
    const ms = Math.min(blendV.eased * total, loadMsNow(total));
    return ms >= total ? undefined : { x: cx, y: cy, tile, rings, ms };
  };
  // The spotlight: the selected node's rectangle in art cells (null when it is not drawn), faded in by `spotV`.
  const spotV = new EasedValue(STREET_TUNING.spot.ms, reduced);
  let spotBox: CellRect | null = null;
  let revealCenter: "selected" | { lon: number; lat: number } = "selected";
  let reportedLost = false;
  const waiters: { value: EasedValue; resolve(): void }[] = [];

  /** The camera of a frame for the ease's warp. The projection centre moves with the padding (the host's inset, the grid's overhang): the same maths as MapLibre's edge insets. */
  const warpCameraAt = (v: StreetView, pd: { left?: number; right?: number; top?: number; bottom?: number }): WarpCamera => ({
    lon: v.lon,
    lat: v.lat,
    zoom: v.zoom,
    cx: (artGrid.cssW + (pd.left ?? 0) - (pd.right ?? 0)) / 2,
    cy: (artGrid.cssH + (pd.top ?? 0) - (pd.bottom ?? 0)) / 2,
    cell: mapCell(),
  });
  const compositorOptions = { native, scale };
  const tComp = perfStart();
  const compositor = new Compositor(
    map,
    root,
    {
      size(): OutputSize {
        if (native) return { w: artGrid.cols, h: artGrid.rows, cssW: artGrid.cssW, cssH: artGrid.cssH };
        const dpr = dprNow();
        const w = Math.max(1, Math.round(root.clientWidth * dpr));
        const h = Math.max(1, Math.round(root.clientHeight * dpr));
        return { w, h, cssW: w / dpr, cssH: h / dpr };
      },
      camera: (): WarpCamera => {
        const c = map.getCenter();
        return warpCameraAt({ lon: c.lng, lat: c.lat, zoom: map.getZoom() }, map.getPadding());
      },
      params(outW: number, outH: number): PassParams {
        const dpr = native ? 1 : dprNow();
        const palette = buildPalette(theme);
        let focus = { x: 0, y: 0, radius: 0, feather: 1 };
        if (!native && revealV.value > 0) {
          const c = revealCenter === "selected" ? (selected ? places.get(selected) : undefined) : revealCenter;
          if (c) {
            const p = map.project([c.lon, c.lat]);
            const r = revealRadiusDevice(outW, outH, dpr) * revealV.eased;
            focus = { x: p.x * dpr, y: p.y * dpr, radius: r, feather: Math.max(1, r * 0.4) };
          }
        }
        return {
          levels: palette.rgb,
          limbLevel: palette.limbLevel,
          cellOut: native ? 1 : cellDevicePx(cellCss, dpr),
          inkThreshold: INK_THRESHOLD,
          solidThreshold: SOLID_FROM,
          sharp: native ? 0 : sharpV.eased,
          focus,
          blend: blendV.eased,
          ...((): { wave?: NonNullable<PassParams["wave"]> } => {
            // (in the native render the output IS the art grid: a cell is one output px)
            const wave = waveOn ? waveParams(outW, outH, native ? 1 : cellDevicePx(cellCss, dpr)) : undefined;
            return wave ? { wave } : {};
          })(),
          anchor: [0, 0],
          spot: spotBox && spotV.eased > 0 ? { ...spotBox, lift: STREET_TUNING.spot.lift * spotV.eased, liftLow: STREET_TUNING.spot.liftLow * spotV.eased, dim: STREET_TUNING.spot.dim * spotV.eased, fill: STREET_TUNING.spot.fill * spotV.eased } : undefined,
        };
      },
      onContextChange: () => reportContext(),
    },
    compositorOptions,
  );
  perfEnd("street.create.compositor", tComp);
  compositor.canvas.setAttribute("aria-hidden", "true");
  compositor.setFade(!reduced && opts.tileFade !== false);
  root.append(hudRoot);

  const tHud = perfStart();
  // The semantic-zoom hierarchy: the globe's (shared with it, so the set drawn is the same on both sides of the handover)
  // when embedded, else one of our own (places only, unless `groups` are given).
  const lod = opts.lod ?? new LodTree(buildLodNodes(opts.places, opts.groups ?? []));
  lodRef = lod;
  syncRouteStops(selected);
  const lodCam = newLodCamera();
  const applyTones = (t: GlobeTheme) => lod.setTones(t.ramp.length);
  applyTones(theme);
  const hud = new HudLayer(hudRoot, lod, reduced, opts.embedded ? "globe" : "hud");
  hud.setTheme(theme);
  const trailDots = new TrailDotsLayer(hudRoot);
  trailDotsRef = trailDots;
  trailDots.setLegs(dotLegs(legs));
  trailDots.setTrail(theme.trail);
  trailDots.setPage(theme.background);
  trailDots.setFocus(focusKeys);
  trailDots.setVisible(pathsOn);
  perfEnd("street.create.hud", tHud);
  const tRest = perfStart();
  hud.driveGlides(true); // a label's glide is a DOM transform: it must not repaint the map
  hud.setCell(cellCss);
  hud.setSelected(selected);
  hud.setFocused(focused);

  const reportContext = () => {
    const lost = mapLost || compositor.isLost;
    if (lost !== reportedLost) {
      reportedLost = lost;
      opts.onContextChange?.(lost);
    }
  };

  // ---- animation loop for the capabilities (the only rAF this module owns) ---------------------------------------
  let raf = 0;
  let lastTs = 0;
  const animating = () => revealV.animating || sharpV.animating || blendV.animating || spotV.animating || loadState === "running";
  const settle = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (!waiters[i]!.value.animating) {
        waiters[i]!.resolve();
        waiters.splice(i, 1);
      }
    }
  };
  const tick = (ts: number) => {
    raf = 0;
    if (disposed) return;
    const dt = lastTs ? ts - lastTs : 16;
    lastTs = ts;
    revealV.step(dt);
    sharpV.step(dt);
    blendV.step(dt);
    spotV.step(dt);
    if (loadState === "running" && !loadActive()) loadState = "done";
    if (!compositor.redraw()) map.triggerRepaint();
    settle();
    if (animating() && !document.hidden) raf = requestAnimationFrame(tick);
    else lastTs = 0;
  };
  const kick = () => {
    if (!raf && !document.hidden && !disposed) raf = requestAnimationFrame(tick);
  };
  const driven = (value: EasedValue, target: number, o: AnimateOptions | undefined): Promise<void> => {
    value.reducedMotion = reduced;
    const instant = o?.animate === false;
    value.set(target, instant ? 0 : o?.durationMs);
    if (!value.animating) {
      if (!compositor.redraw()) map.triggerRepaint();
      return Promise.resolve();
    }
    kick();
    return new Promise<void>((resolve) => waiters.push({ value, resolve }));
  };

  // ---- tile source transitions ---------------------------------------------------------------------------------
  let holdTimer = 0;
  const holdOverlay = () => {
    compositor.hold(true);
    window.clearTimeout(holdTimer);
    const release = () => {
      window.clearTimeout(holdTimer);
      map.off("idle", release);
      if (!disposed) compositor.hold(false);
    };
    map.once("idle", release);
    holdTimer = window.setTimeout(release, 2500);
  };

  // the first appearance: when the first tiles are in, or after a few seconds whatever the network does
  if (entrance) {
    const startLoad = () => {
      window.clearTimeout(loadTimer);
      map.off("idle", startLoad);
      if (disposed || loadState !== "pending") return;
      loadState = "running";
      loadStart = performance.now();
      kick();
    };
    const loadTimer = window.setTimeout(startLoad, 3500);
    map.once("idle", startLoad);
  }
  /** Whether the first wave is still under way (it is over once its clock passes the wave's length for the screen). */
  const loadActive = (): boolean => performance.now() - loadStart < (lastWaveTotal || 4000);

  let capTimer: (() => void) | null = null;
  const applyZoomCap = (max: number) => {
    if (capTimer) {
      map.off("moveend", capTimer);
      capTimer = null;
    }
    if (map.getZoom() <= max + 1e-6) {
      map.setMaxZoom(max);
      return;
    }
    // Deeper than the cap: ease back to it (a jump under reduced motion), then lock the maximum.
    capTimer = () => {
      capTimer = null;
      map.setMaxZoom(max);
    };
    map.once("moveend", capTimer);
    map.easeTo({ zoom: max, duration: reduced ? 0 : 900, essential: true });
  };

  function applyStatus(status: TileStatus, previous: TileStatus | null) {
    if (disposed) return;
    if (status.state !== "connecting") {
      const d = status.source ? descriptors[status.source] : undefined;
      // A swap blanks the tile layers for a few frames: keep the last overlay frame until the new tiles land.
      holdOverlay();
      map.setStyle(buildStyle(d), { diff: false });
      if (!opts.embedded) applyZoomCap(status.maxZoom);
    }
    if (previous?.state !== status.state || previous?.source !== status.source) canvasBox.dataset.tileState = status.state;
    opts.onTileStatus?.(status);
  }

  // ---- events ---------------------------------------------------------------------------------------------------
  const mapListeners: [string, (e: never) => void][] = [];
  const onMap = <K extends string>(type: K, fn: (e: never) => void) => {
    map.on(type as never, fn as never);
    mapListeners.push([type, fn]);
  };

  let lastView: StreetView | null = null;
  const viewNow = (): StreetView => {
    const c = map.getCenter();
    return { lon: c.lng, lat: c.lat, zoom: map.getZoom() };
  };
  /** Right padding that comes from the inset (the grid's own overhang excluded). */
  const pad = () => Math.max(0, (map.getPadding().right ?? 0) - gridPadR);
  const padObj = (insetPad: number) => ({ top: 0, bottom: gridPadB, left: 0, right: insetPad + gridPadR });
  const syncOverlay = () => {
    const t0 = perfStart();
    syncOverlayInner();
    perfEnd("street.overlay", t0);
  };
  // The spotlight follows the selected node's drawn rectangle (whole art cells, as the box is drawn). When the selection is not drawn (the camera is flying to
  // it, or it was deselected) the light stays on the node it was on, following it while it fades out: a rectangle left where it was would ghost over the
  // map as the camera moves. A node that is not drawn either has nothing to follow: the light is gone at once.
  // The road classes that are drawn inside the selected place's box before their own zoom (street-style.ts `SPOT_ROADS`): the roads the tiles hold for these
  // classes, clipped to the box (the place's rectangle on the map, not on the screen), drawn from the `SPOT_SOURCE` source. Refreshed when the selection
  // changes and when the map has settled or loaded tiles, nothing is drawn while no place is selected or the zoom is out of every class's range.
  let spotRoadsSig = "";
  let spotRoadsTimer = 0;
  const refreshSpotRoads = () => {
    const src = map.getSource(SPOT_SOURCE) as { setData?(d: unknown): void } | undefined;
    if (!src?.setData) return;
    const place = placeBySlug(selected ?? null);
    const rect = place ? placeRect(place) : null;
    const z = map.getZoom();
    const features: unknown[] = [];
    if (rect) {
      const schema = (manager.status.source ? descriptors[manager.status.source]?.schema : undefined) ?? "openmaptiles";
      for (const q of spotQueries(schema)) {
        if (z < q.from || z >= q.to) continue;
        const found = map.querySourceFeatures("tiles", { sourceLayer: q.layer, ...(q.filter ? { filter: q.filter as never } : {}) });
        for (const f of found) {
          const g = f.geometry;
          const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
          for (const line of lines) for (const part of clipLine(line, rect)) features.push({ type: "Feature", properties: { cls: q.lod }, geometry: { type: "LineString", coordinates: part } });
        }
      }
    }
    const sig = `${selected ?? ""}|${features.length}|${features.reduce<number>((n, f) => n + (f as { geometry: { coordinates: unknown[] } }).geometry.coordinates.length, 0)}`;
    if (sig === spotRoadsSig) return;
    spotRoadsSig = sig;
    src.setData({ type: "FeatureCollection", features });
  };
  // The buildings of the selected SITE (a place with a small box), raised out of the ground whatever the zoom of the building classes (style/street-style.ts `SPOT_BUILDING_FLOOR`): the tiles'
  // building polygons, from the source that loads the tiles one level deeper, cut into the dissolve's bands (core/spot.ts `bandedBuildings`) and handed to the `spot-buildings` source. Nothing is
  // read without a selected site, or once the map's own building classes are on, or too far out.
  let spotBuildingsSig = "";
  const refreshSpotBuildings = () => {
    const src = map.getSource(SPOT_BUILDING_SOURCE) as { setData?(d: unknown): void } | undefined;
    if (!src?.setData) return;
    const place = placeBySlug(selected ?? null);
    const rect = place ? placeRect(place) : null;
    const site = !!rect && isSiteRect(rect);
    const z = map.getZoom();
    const { from } = spotBuildingRange("fill");
    const features: unknown[] = [];
    // (no upper bound: the layers' own zoom range decides what is drawn, and the data has to be READY when the camera comes down into it. Computed only below the top of the range, it was empty
    // while the visitor zoomed out from above it, the map's own outlines faded out, and the selected site's buildings were gone until the map settled and the data came: a flicker, reported 2026-12-02)
    if (rect && site && z >= from && map.getSource("tiles")) {
      const schema = (manager.status.source ? descriptors[manager.status.source]?.schema : undefined) ?? "openmaptiles";
      const found = map.querySourceFeatures("tiles", { sourceLayer: spotBuildingLayer(schema) });
      features.push(...bandedBuildings(found.map((f) => f.geometry as { type: string; coordinates: unknown }), rect));
    }
    const sig = `${selected ?? ""}|${features.length}|${features.reduce<number>((n, f) => n + (f as { geometry: { coordinates: number[][][] } }).geometry.coordinates[0]!.length, 0)}`;
    if (sig === spotBuildingsSig) return;
    spotBuildingsSig = sig;
    src.setData({ type: "FeatureCollection", features });
  };
  const syncSpotRoads = () => {
    window.clearTimeout(spotRoadsTimer);
    spotRoadsTimer = window.setTimeout(() => {
      if (disposed) return;
      refreshSpotRoads();
      refreshSpotBuildings();
    }, 120);
  };
  let spotSlug: string | null = null;
  const syncSpot = () => {
    const sc = hud.screen;
    const boxOf = (slug: string | null): CellRect | null => {
      const i = slug ? lod.indexOf(slug) : -1;
      if (i < 0) return null;
      if (sc.shown[i]) return spotRect({ x0: sc.bx0[i]!, y0: sc.by0[i]!, x1: sc.bx1[i]!, y1: sc.by1[i]! }, mapCell());
      // the box is gone for being bigger than the screen (you are inside it, #622): the light keeps to the place's real rectangle, which moves with the map, and is not left where the outline was last drawn
      const big = lod.bigRect(i);
      return big ? spotRect(big, mapCell()) : null;
    };
    const now = boxOf(selected);
    if (now) spotSlug = selected;
    const { box, target } = spotFollow(now, boxOf(spotSlug), spotV.value > 0);
    if (!box) {
      spotSlug = null;
      const lit = spotV.value > 0;
      spotV.value = 0;
      spotV.set(0);
      spotBox = null;
      if (lit) compositor.redraw();
      return;
    }
    const moved = !sameRect(spotBox, box);
    spotBox = box;
    if (spotV.target !== target) {
      spotV.set(target);
      kick();
    } else if (moved) compositor.redraw();
  };
  const syncOverlayInner = () => {
    const w = root.clientWidth;
    const h = root.clientHeight;
    if (w <= 0 || h <= 0) return; // a container that is not laid out (a route change hid it): nothing to place, and a zero-size image throws
    const v = viewNow();
    // The declutter clusters read the unified camera (the globe's own zoom), registered from the map's, projected in the
    // container's own space with the projection centre the map uses; the free area is the box minus the inset the host passed.
    setLodCamera(lodCam, registerMapToGlobe(v), { width: w, height: h, centreX: (w - pad()) / 2 }, w - clampInset(inset, w), cellCss);
    hud.update({ width: w, height: h, cellCss, cam: lodCam });
    syncSpot();
    // The camera's signature includes where the centre lands on screen: closing the panel changes the map's padding (the inset), which moves every
    // projected point without changing the centre's lon, lat or zoom.
    const mapViewCap = (cw: number, ch: number) => {
      // (the unproject of a corner of a globe at a low zoom may fall off the planet: not a number, and `viewCap` says no cap then)
      const pts = [[0, 0], [cw / 2, 0], [cw, 0], [0, ch / 2], [cw, ch / 2], [0, ch], [cw / 2, ch], [cw, ch]].map(([x, y]) => {
        const l = map.unproject([x!, y!]);
        return [l.lng, l.lat] as const;
      });
      const c = map.getCenter();
      return viewCap([c.lng, c.lat], pts);
    };
    const at = map.project(map.getCenter());
    // (the transform is not in the map's public typings; its `Marker` reads it the same way)
    const camera = (map as unknown as { _camera?: { transform?: { isLocationOccluded?(l: LngLat): boolean } } })._camera?.transform;
    const occluded = (l: LngLat): boolean => camera?.isLocationOccluded?.(l) ?? false;
    // `project` answers for the far side of the planet too (a point behind it lands somewhere on the screen): a flight that wraps round the planet drew
    // through it. The map's own occlusion test (what its markers use) takes those points out, and the layer splits the line there.
    // The legs that cannot be on the canvas are not projected, point by point (a Pixel 7: a third of the main thread over a flight through the levels): the view's cap from its corners and the middle of its sides.
    const view = trailDots.wantsDraw(`${v.lon.toFixed(6)},${v.lat.toFixed(6)},${v.zoom.toFixed(5)},${at.x.toFixed(2)},${at.y.toFixed(2)}`, w, h, cellCss) ? mapViewCap(w, h) : null;
    trailDots.draw((p) => (occluded(new LngLat(p[0], p[1])) ? null : map.project(p)), w, h, cellCss, map.getZoom(), `${v.lon.toFixed(6)},${v.lat.toFixed(6)},${v.zoom.toFixed(5)},${at.x.toFixed(2)},${at.y.toFixed(2)}`, 0, undefined, view ? (cap) => capReach(view, cap) : undefined);
    // The boxes fade by time, not by camera: the map keeps repainting (and so this runs again) until the last transition has ended. The labels'
    // glides are not in this: they are DOM transforms the labels' own frames run (hud.driveGlides), the map has nothing to redraw for them.
    if (hud.boxesAnimating) map.triggerRepaint();
    // The map dissolves into the page under the covered strip (same mask as the globe's).
    const mask = fadeMask(w, pad());
    if (mask !== lastMask) {
      lastMask = mask;
      for (const el of [compositor.canvas, hudRoot]) {
        el.style.maskImage = mask ?? "";
        el.style.setProperty("-webkit-mask-image", mask ?? "");
      }
    }
    if (!lastView || lastView.lon !== v.lon || lastView.lat !== v.lat || lastView.zoom !== v.zoom) {
      lastView = v;
      opts.onViewChange?.(v);
    }
  };
  let lastMask: string | null = null;

  /**
   * The world coastline stands in for the tile coast while the tiles lag the zoom (`placeholderWanted`): the ease cross-fades one to the other as they arrive. (The world borders are always on below the tile boundary's zoom.)
   * Switching a tile layer makes MapLibre reload the source's tiles, and the source reads "not loaded" until they are back: the swap must not take that as the tiles lagging (it would switch itself back and forth, a few times a
   * second, for as long as the map is open), so a swap is held for `PLACEHOLDER_SETTLE_MS` before the next one.
   */
  const updatePlaceholder = () => {
    if (!placeholderStyle) return;
    // (the street tiles' own source: the satellite ground's tiles come later and never mean the lines are late, or both would be drawn)
    const zoom = map.getZoom();
    const loaded = map.isSourceLoaded("tiles");
    // The tiles lag the ZOOM from the moment the tile level changes (a whole level of tiles is to load) until they are all in. A pan at the same level is not that: its edge tiles are on their way and the rest
    // are drawn; and panning north or south moves MapLibre's zoom a little (the latitude's correction, engine/geo `zoomCorrection`) without changing the level: the whole coast must not swap for the coarser world line then (#503).
    const level = Math.floor(zoom);
    if (level !== placeholderLevel) {
      placeholderLevel = level;
      placeholderZoomLag = true;
    }
    if (loaded) placeholderZoomLag = false;
    const want = placeholderWanted(zoom, loaded, placeholderZoomLag);
    if (want === placeholderOn) return;
    const wait = placeholderSwappedAt + PLACEHOLDER_SETTLE_MS - performance.now();
    if (wait > 0) {
      // (a still map renders nothing more: ask for the frame that decides)
      if (!placeholderRetry) placeholderRetry = window.setTimeout(() => { placeholderRetry = undefined; if (!disposed) map.triggerRepaint(); }, wait);
      return;
    }
    placeholderOn = want;
    placeholderSwappedAt = performance.now();
    // the line that comes is drawn at once, the one that goes a moment later: the ease fades the new one in over a few frames, and the old one gone first would leave the map without a coast for as long
    const [comes, goes] = want ? [PLACEHOLDER_LAYERS, PLACEHOLDER_REPLACES] : [PLACEHOLDER_REPLACES, PLACEHOLDER_LAYERS];
    for (const id of comes) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "visible");
    window.clearTimeout(placeholderHide);
    placeholderHide = window.setTimeout(() => {
      if (!disposed) for (const id of goes) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
    }, PLACEHOLDER_OVERLAP_MS);
  };
  /** Apply the layers the camera switched on or off (a few `visibility` changes at a threshold, nothing otherwise). */
  const updateLayers = () => {
    const c = map.getCenter();
    for (const ch of layerSwitch.update(switchView(map.getZoom(), c.lat))) if (map.getLayer(ch.id)) map.setLayoutProperty(ch.id, "visibility", ch.visible ? "visible" : "none");
  };
  // The dash arrays follow the zoom (street-style.ts `applyDashScale`): a style that was just set starts unscaled, so its step is forgotten.
  let dashStep = -1;
  const updateDashes = () => {
    const step = dashStepOf(map.getZoom());
    if (step === dashStep) return;
    dashStep = step;
    applyDashScale(map, step);
  };
  onMap("style.load", () => {
    dashStep = -1;
  });
  // The legs that stay at this zoom (`paths/thin.ts`), worked out when the zoom steps by a quarter or the selected place changes.
  const thinList: ThinLeg[] = legs.features.map((f) => ({ key: String(f.properties?.key), parts: f.geometry.coordinates as unknown as ThinLeg["parts"], straight: !!f.properties?.arc || f.properties?.mode === "flight" }));
  let thinSig = "";
  const updateThinning = () => {
    const z = thinZoomOf(map.getZoom());
    const view = Math.max(root.clientWidth, root.clientHeight);
    const sig = `${z}|${cellCss}|${view}|${focusKeys.join(",")}`;
    if (sig === thinSig) return;
    thinSig = sig;
    const lit = new Set(focusKeys);
    const list = thinList.map((l) => (lit.has(l.key) ? { ...l, lit: true } : l));
    const kept = thinLegs(list, z, cellCss);
    applyKeptLegs(map, kept);
    trailDots.setKept(kept);
    // the straight lines quieten with the share of the screen they take (the shared rule, `paths/thin.ts`)
    trailDots.setQuiet(fadeStraight(list, z, view));
  };
  onMap("style.load", () => {
    spotRoadsSig = "";
    spotBuildingsSig = "";
    syncSpotRoads();
    thinSig = "";
  });
  onMap("idle", syncSpotRoads);
  onMap("zoomend", syncSpotRoads);
  onMap("sourcedata", (e: { sourceId?: string; isSourceLoaded?: boolean }) => {
    if (e.sourceId === "tiles" && e.isSourceLoaded) syncSpotRoads();
  });
  onMap("render", () => {
    renders++;
    updateThinning();
    updateDashes();
    updatePlaceholder();
    updateLayers();
    if (active) syncOverlay();
  });
  /** A place opens its page, and so does a group drawn as one place; any other group (its square or its label) is the host's to frame. */
  const selectNode = (slug: string) => {
    const place = lod.placeOf(slug);
    if (place) opts.onSelect(place);
    else opts.onSelectGroup?.(slug);
  };
  onMap("click", (e: { point: { x: number; y: number }; originalEvent?: Event }) => {
    const touch = (e.originalEvent as PointerEvent | undefined)?.pointerType === "touch";
    const hit = hud.hit(e.point.x, e.point.y, touch ? "touch" : "mouse");
    if (hit) selectNode(hit);
  });
  onMap("mousemove", (e: { point: { x: number; y: number }; originalEvent?: MouseEvent }) => {
    if (e.originalEvent && e.originalEvent.buttons) return;
    canvasBox.style.cursor = hud.hit(e.point.x, e.point.y, "mouse") ? "pointer" : "grab";
  });
  let errorsSeen = 0;
  onMap("error", (e: { error?: Error; sourceId?: string; tile?: unknown }) => {
    const err = e.error;
    if (!err || err.name === "AbortError") return;
    // Tile failures are scored by the request layer; here only what the layer cannot see matters.
    if (e.tile !== undefined) return;
    // A style swap removes the tile source while a request for it is in flight: MapLibre then reports a missing manager, which is not a fault.
    if (/no tile manager with id/i.test(err.message)) return;
    if (e.sourceId === "tiles" && manager.status.source) {
      manager.reportStyleError(manager.status.source, err.message);
      return;
    }
    if (errorsSeen++ < 3) console.warn("[street] map error:", err.message);
  });
  onMap("webglcontextlost", () => {
    mapLost = true;
    reportContext();
  });
  onMap("webglcontextrestored", () => {
    mapLost = false;
    reportContext();
  });

  /** The root or the device pixel ratio changed: new cell, new grid, new map box and pixel ratio, widths re-applied. */
  const refreshGrid = () => {
    if (disposed) return;
    const c = cellNow();
    const g = gridNow();
    const changed = Math.abs(c - cellCss) > 1e-6 || g.cols !== artGrid.cols || g.rows !== artGrid.rows || g.cssW !== artGrid.cssW || g.cssH !== artGrid.cssH || Math.abs(g.pr - artGrid.pr) > 1e-9;
    if (!changed) return;
    const keepInsetPad = pad();
    cellCss = c;
    artGrid = g;
    gridPadR = native ? artGrid.cssW - root.clientWidth : 0;
    gridPadB = native ? artGrid.cssH - root.clientHeight : 0;
    sizeMapBox();
    map.setPixelRatio(artGrid.pr);
    map.resize();
    map.setPadding(padObj(keepInsetPad));
    applyCell(map, mapCell());
    hud.setCell(cellCss);
    map.triggerRepaint();
  };
  const ro = new ResizeObserver(() => {
    if (disposed) return;
    refreshGrid();
    // The inset's art-pixel rounding depends on the cell and its fraction on the width.
    if (inset > 0) setPadding(inset, false);
  });
  ro.observe(root);

  const stopDpr = watchDevicePixelRatio(refreshGrid);

  const onScheme = () => {
    theme = readTheme(root);
    applyTones(theme);
    hud.setTheme(theme);
    trailDots.setTrail(theme.trail);
    trailDots.setPage(theme.background);
    if (!compositor.repool()) map.triggerRepaint();
  };
  const offScheme = onSchemeChange(onScheme);

  let hiddenAt = 0;
  const onVisibility = () => {
    if (document.hidden) {
      hiddenAt = performance.now();
      cancelAnimationFrame(raf);
      raf = 0;
      lastTs = 0;
    } else {
      if (hiddenAt) manager.pausedFor(performance.now() - hiddenAt);
      hiddenAt = 0;
      map.triggerRepaint();
      if (animating()) kick();
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  void document.fonts?.ready.then(() => {
    if (disposed) return;
    hud.remeasure();
    map.triggerRepaint();
  });

  // ---- world data (separate chunk, shared with the globe) ---------------------------------------------------------------
  if (!opts.world) {
    void (async () => {
      try {
        const geo = await import("@catalyst/geodata");
        const [coast, borders] = await Promise.all([geo.loadCoastlines(), geo.loadBorders()]);
        if (disposed) return;
        world = { coastlines: lineFc(geo.polylinesToMultiLineString(coast)), borders: lineFc(geo.polylinesToMultiLineString(borders)) };
        const set = (id: string, fc: GeoJSON.FeatureCollection) => (map.getSource(id) as { setData?(d: unknown): void } | undefined)?.setData?.(fc);
        set("coast", world.coastlines);
        set("borders", world.borders);
        map.triggerRepaint();
      } catch {
        // No world lines: the tiles still draw. Nothing to report.
      }
    })();
  }

  // ---- camera --------------------------------------------------------------------------------------------------------
  const flightMs = (to: StreetView): number => {
    if (reduced) return 0;
    const c = map.getCenter();
    const dist = Math.hypot(c.lng - to.lon, c.lat - to.lat);
    return Math.min(STREET_TUNING.flightMaxMs, Math.max(STREET_TUNING.flightMinMs, 1800 + dist * 90 + Math.abs(map.getZoom() - to.zoom) * 260));
  };
  const merge = (v: Partial<StreetView>): StreetView => ({ ...viewNow(), ...v });
  /** Padding that moves the projection centre left by half the inset, rounded to whole art pixels (the globe's rule). */
  const setPadding = (px: number, animate: boolean) => {
    const w = root.clientWidth;
    const target = 2 * insetShiftBuf(clampInset(px, w), cellCss) * cellCss;
    if (Math.abs(pad() - target) < 1e-6) return;
    if (!animate || reduced) {
      map.setPadding(padObj(target));
      return;
    }
    map.easeTo({ padding: padObj(target), duration: STREET_TUNING.insetMs, easing: insetEase, essential: true });
  };

  // The initial inset is read at creation (a direct load with the panel open starts centred).
  inset = clampInset(opts.insetRight, root.clientWidth || 1);
  map.setPadding(padObj(inset > 0 ? 2 * insetShiftBuf(inset, cellCss) * cellCss : 0));

  // ---- go ------------------------------------------------------------------------------------------------------------
  void (async () => {
    if (opts.forceSource) {
      // A pinned source needs its descriptor before the manager enters it.
      const role = opts.forceSource;
      const cfg = probeConfig(role);
      if (cfg) {
        const r = await probeSource(cfg);
        if (r.descriptor) descriptors[role] = r.descriptor;
      }
    }
    if (!disposed) manager.start();
  })();

  const map_: StreetMap = {
    overlay: hudRoot,
    canvas: compositor.canvas,
    jumpTo(v) {
      const t = merge(v);
      map.jumpTo({ center: [t.lon, t.lat], zoom: t.zoom });
    },
    flyTo(v, o?: FlyOptions) {
      const t = merge(v);
      const duration = o?.durationMs ?? flightMs(t);
      map.flyTo({ center: [t.lon, t.lat], zoom: t.zoom, duration: reduced ? 0 : duration, essential: true, curve: 1.5 });
    },
    setCamera(v, o) {
      if (o?.inset !== undefined) {
        inset = clampInset(o.inset, root.clientWidth || 1);
      }
      const right = 2 * insetShiftBuf(inset, cellCss) * cellCss;
      // Steady zoom: the centre moves by whole art cells (core/snap.ts), so the picture translates rigidly. The map zoom
      // follows the latitude a little (the unified zoom is constant), which would make the grid drift under the snap:
      // within STEADY_ZOOM the zoom of the last unsnapped frame is held. A real zoom change (and the frame it starts
      // on) cannot be snapped to a common translation: it is applied as is and the zoom is held again once it rests.
      let { lon, lat } = v;
      let zoom = v.zoom;
      const snapOk = !!o?.snap && opts.snapPan !== false && STREET_TUNING.snapPanFromZoom > 0 && v.zoom >= STREET_TUNING.snapPanFromZoom;
      if (snapOk && heldZoom !== null && Math.abs(v.zoom - heldZoom) < STEADY_ZOOM) {
        zoom = heldZoom;
        ({ lon, lat } = snapCenter(lon, lat, zoom, mapCell()));
      } else heldZoom = snapOk ? v.zoom : null;
      map.jumpTo({ center: [lon, lat], zoom, padding: padObj(right) });
      if (o?.sync) map.redraw();
    },
    hit: (x, y, kind) => hud.hit(x, y, kind),
    covers(lon, lat) {
      const st = manager.status;
      if (!st.source) return false;
      const b = descriptors[st.source]?.bounds;
      return !b || (lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]);
    },
    setSelected(slug, o) {
      selected = slug;
      syncSpotRoads();
      hud.setSelected(slug);
      focusKeys = legKeysAt(opts.routes, placeBySlug(slug));
      syncRouteStops(slug);
      applyFocus();
      const place = slug ? places.get(slug) : undefined;
      if (place && o?.fly) map_.flyTo({ lon: placeFraming(place).lon, lat: placeFraming(place).lat, zoom: o.zoom ?? Math.max(map.getZoom(), 14.5) });
      else map.triggerRepaint();
    },
    setPaths(on) {
      pathsOn = on;
      applyPathsVisible();
      map.triggerRepaint();
    },
    setFocused(slug) {
      focused = slug;
      hud.setFocused(slug);
      map.triggerRepaint();
    },
    setHovered(slug) {
      hud.setHovered(slug);
    },
    setReducedMotion(on) {
      reduced = on;
      revealV.reducedMotion = on;
      sharpV.reducedMotion = on;
      blendV.reducedMotion = on;
      hud.setReducedMotion(on);
      compositor.setFade(!on && opts.tileFade !== false);
      if (on) {
        for (const v of [revealV, sharpV, blendV]) v.set(v.target);
        settle();
        if (!compositor.redraw()) map.triggerRepaint();
      }
    },
    setInset(px) {
      const was = inset;
      inset = clampInset(px, root.clientWidth || 1);
      // 0 <-> positive eases like the panel's slide; any other change (a viewport resize) applies at once.
      setPadding(inset, (was === 0) !== (inset === 0) && !opts.embedded);
    },
    getView: viewNow,
    setReveal(on, o?: RevealOptions) {
      if (native) return Promise.resolve(); // needs the device-resolution render (StreetMapOptions.highResolution)
      if (o?.center) revealCenter = o.center;
      return driven(revealV, on ? 1 : 0, o);
    },
    setSharp: (value, o) => (native ? Promise.resolve() : driven(sharpV, value, o)),
    setBlend: (value, o) => driven(blendV, value, o),
    setActive(on) {
      if (on === active) return;
      active = on;
      compositor.suspend(!on);
      if (on) map.triggerRepaint();
    },
    seedFrom(canvas, g, drawn) {
      const camera = drawn && warpCameraAt(drawn, padObj(2 * insetShiftBuf(clampInset(drawn.inset ?? inset, root.clientWidth || 1), cellCss) * cellCss));
      return compositor.seed(canvas, g, camera);
    },
    crossfadeTo: (canvas, g) => compositor.crossfadeTo(canvas, g),
    getTileStatus: () => manager.status,
    getMaxZoom: () => manager.status.maxZoom,
    resize() {
      refreshGrid();
      map.resize();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(holdTimer);
      window.clearTimeout(placeholderRetry);
      window.clearTimeout(placeholderHide);
      window.clearTimeout(spotRoadsTimer);
      for (const w of waiters.splice(0)) w.resolve();
      manager.dispose();
      ro.disconnect();
      stopDpr();
      offScheme();
      document.removeEventListener("visibilitychange", onVisibility);
      for (const [type, fn] of mapListeners) map.off(type as never, fn as never);
      detachWheel?.();
      hud.dispose();
      compositor.dispose();
      map.remove();
      // After the map: tile requests still queued in its workers must find their protocol until the map is gone.
      net.dispose();
      root.remove();
    },
    debug(): StreetDebug {
      return {
        renders: () => renders,
        passes: () => compositor.stats.passes,
        isAnimating: () => animating() || map.isMoving() || compositor.easing > 0 || hud.animating,
        cellCss: () => cellCss,
        project(slug) {
          const at = hud.markerAt(slug);
          if (!at) return null;
          const r = root.getBoundingClientRect();
          return { x: r.left + at.x, y: r.top + at.y };
        },
        shown: () => hud.shown(),
        lod: () => hud.snapshot(),
        layers: () => ({ on: [...layerSwitch.visibleIds()].sort(), flat: layerSwitch.flat }),
        readCodes: () => compositor.readCodes(),
        readPresentedLevels: () => compositor.readPresentedLevels(),
        easing: () => compositor.easing,
        staleCells: () => compositor.staleCells(),
        hold: (on) => compositor.hold(on),
        easeStats: () => ({ eases: compositor.stats.eases, warp: { ...compositor.stats.lastWarp }, meshMs: compositor.stats.lastMeshMs }),
        gpuSync: () => compositor.sync(),
        profile: (on) => compositor.profile(on),
        passTimings: () => compositor.timings(),
        lastPassMs: () => compositor.stats.lastPassMs,
        loseContext(which, lose) {
          if (which === "overlay") compositor.loseContext(lose);
          else {
            if (lose) mapLoseExt?.loseContext();
            else mapLoseExt?.restoreContext();
          }
        },
        contexts: () => ({
          mapLost,
          overlayLost: compositor.isLost,
          overlayLosses: compositor.stats.contextLosses,
          overlayRestores: compositor.stats.contextRestores,
        }),
        tile: () => manager.debug() as ReturnType<StreetDebug["tile"]>,
        map: () => map,
        renderNow() {
          map.redraw();
        },
      };
    },
  };
  perfEnd("street.create.rest", tRest);
  perfEnd("street.create.total", tAll);
  return map_;
}
