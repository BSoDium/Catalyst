// Which compositor layers are rasterized again during one swipe of the second trip carousel of /dev/trip-cards, and how often (a layer drawn again at every step of `--g` is what a tablet pays for):
//   node scripts/perf/raster-layers.mjs   (dev server on :5173; CSS="..." injects a stylesheet first, e.g. `.trip-slide{--g:1!important}` to freeze the steps)
import { chromium } from "playwright-core";
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
const ctx = await b.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, hasTouch: true });
const page = await ctx.newPage();
await page.goto("http://localhost:5173/dev/trip-cards", { waitUntil: "load" }); await page.waitForTimeout(4000);
await page.evaluate(() => document.querySelectorAll("[data-slot=trip-rail-scroller]")[1].scrollIntoView({ block: "center" }));
await page.waitForTimeout(1500);
if (process.env.CSS) await page.addStyleTag({ content: process.env.CSS });
const cdp = await ctx.newCDPSession(page);
await cdp.send("DOM.enable"); await cdp.send("DOM.getDocument", { depth: -1 }); await cdp.send("LayerTree.enable");
let layers = [];
cdp.on("LayerTree.layerTreeDidChange", (e) => { if (e.layers) layers = e.layers; });
const events = [];
cdp.on("Tracing.dataCollected", (d) => events.push(...d.value));
await cdp.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline", transferMode: "ReportEvents" });
await page.evaluate(() => new Promise((res) => { const el = document.querySelectorAll("[data-slot=trip-rail-scroller]")[1]; el.style.scrollSnapType = "none"; const from = el.scrollLeft, to = from + el.clientWidth * 1.5; const t0 = performance.now(); const st = (t) => { const k = Math.min(1, (t - t0) / 900); el.scrollLeft = from + (to - from) * k; k < 1 ? requestAnimationFrame(st) : res(); }; requestAnimationFrame(st); }));
await page.waitForTimeout(500);
const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r)); await cdp.send("Tracing.end"); await done;
const paints = {}; const ms = {};
for (const e of events) if (e.name === "Paint" && e.ph === "X") { const d = e.args?.data ?? {}; const k = String(d.nodeId ?? "?") + "|" + (d.clip ? Math.round(Math.abs(d.clip[2]-d.clip[0])) + "x" + Math.round(Math.abs(d.clip[5]-d.clip[1])) : ""); paints[k] = (paints[k] ?? 0) + 1; ms[k] = (ms[k] ?? 0) + e.dur / 1000; }
const out = [];
const rt = events.filter((e) => e.name === "RasterTask" && e.ph === "X"); console.log("raster tasks", rt.length, JSON.stringify(rt[0]?.args).slice(0, 400));
const byLayer = {}; const lms = {};
for (const e of rt) { const id = e.args?.tileData?.layerId ?? "?"; byLayer[id] = (byLayer[id] ?? 0) + 1; lms[id] = (lms[id] ?? 0) + e.dur / 1000; }
for (const [id, n] of Object.entries(byLayer).sort((a, b) => lms[b[0]] - lms[a[0]]).slice(0, 15)) { const l = layers.find((x) => String(x.layerId) === String(id)); let name = "?"; if (l?.backendNodeId) { try { const { node } = await cdp.send("DOM.describeNode", { backendNodeId: l.backendNodeId }); const a = node.attributes ?? []; name = `<${node.nodeName} ${a.includes("data-slot") ? a[a.indexOf("data-slot") + 1] : ""} ${a.includes("class") ? a[a.indexOf("class") + 1].slice(0, 30) : ""}>`; } catch {} } console.log(`raster layer ${id}: ${n}x ${lms[id].toFixed(1)}ms ${l ? Math.round(l.width) + "x" + Math.round(l.height) : ""} ${name}`); }
process.exit(0);
for (const [k, n] of Object.entries(paints).sort((a, b) => ms[b[0]] - ms[a[0]]).slice(0, 25)) {
  const [id, size] = k.split("|"); const l = { width: 0, height: 0 };
  let name = "?";
  if (id !== "?") { try { const { node } = await cdp.send("DOM.describeNode", { backendNodeId: Number(id) }); const attrs = node.attributes ?? []; const slot = attrs[attrs.indexOf("data-slot") + 1]; const cls = attrs[attrs.indexOf("class") + 1]; name = `<${node.nodeName}${attrs.includes("data-slot") ? ` ${slot}` : ""}${attrs.includes("class") ? ` .${(cls||"").slice(0, 40)}` : ""}>`; } catch {} }
  out.push(`${n}x ${ms[k].toFixed(1)}ms clip ${size} ${name}`);
}
console.log(out.join("\n"));
await b.close();
