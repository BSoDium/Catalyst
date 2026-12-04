/**
 * The trip carousel under a swipe (components/trip-rail.tsx): real touch gestures through CDP on a dev page that has a carousel, a CPU throttle, and a trace summed by event name, so a change to the
 * cards' per-frame work shows as main-thread milliseconds (style, layout, paint, layerize) and not as a frame interval (which only reads the display's pace).
 *
 *   node scripts/perf/carousel.mjs --base http://localhost:5173 [--throttle 4] [--swipes 6] [--label x] [--chrome PATH]
 *
 * The GPU here is software: read the main-thread columns and the number of paints, not the raster ones.
 */
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const base = arg("base", "http://localhost:5173");
const throttle = Number(arg("throttle", "4"));
const swipes = Number(arg("swipes", "6"));
const label = arg("label", "run");
const candidates = [arg("chrome", ""), "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", process.env.CHROME].filter(Boolean);
const executablePath = candidates.find((p) => existsSync(p));

const browser = await chromium.launch({ executablePath, args: ["--enable-gpu-rasterization", "--ignore-gpu-blocklist", "--use-gl=angle", "--use-angle=swiftshader"] });
const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, hasTouch: true });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.goto(`${base}/dev/trip-cards`, { waitUntil: "load" });
await page.waitForTimeout(4000);
const railIndex = Number(arg("rail", "0"));
const found = await page.evaluate((i) => {
  const el = document.querySelectorAll("[data-slot=trip-rail-scroller]")[i];
  if (!el) return null;
  el.scrollIntoView({ block: "center", inline: "start" });
  return { cards: el.querySelectorAll("li").length };
}, railIndex);
if (!found) throw new Error("no carousel on the page");
await page.waitForTimeout(1500);
const rect = await page.evaluate((i) => {
  const r = document.querySelectorAll("[data-slot=trip-rail-scroller]")[i].getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}, railIndex);
console.log("rail rect", JSON.stringify(rect));
if (process.env.CSS) await page.addStyleTag({ content: process.env.CSS });
const cdp = await ctx.newCDPSession(page);
await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
await page.evaluate(() => {
  window.__frames = [];
  let last = performance.now();
  const tick = (t) => {
    window.__frames.push(t - last);
    last = t;
    window.__raf = requestAnimationFrame(tick);
  };
  window.__raf = requestAnimationFrame(tick);
});
const events = [];
cdp.on("Tracing.dataCollected", (d) => events.push(...d.value));
await cdp.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline,cc,gpu,blink" + (process.env.INVAL ? ",disabled-by-default-devtools.timeline.invalidationTracking,disabled-by-default-devtools.timeline.paintInvalidationTracking" : ""), transferMode: "ReportEvents" });
const t0 = Date.now();
for (let i = 0; i < swipes; i++) {
  // (a swipe: the scroller's own scrollLeft eased over 450 ms, one position per frame, as a finger and its fling would move it; every step fires the scroll event the carousel places its cards on)
  await page.evaluate(
    ([idx, dir]) =>
      new Promise((resolve) => {
        const el = document.querySelectorAll("[data-slot=trip-rail-scroller]")[idx];
        el.style.scrollSnapType = "none";
        const from = el.scrollLeft;
        const span = Math.min(el.clientWidth * 0.6, el.scrollWidth - el.clientWidth);
        const to = dir > 0 ? Math.min(from + span, el.scrollWidth - el.clientWidth) : Math.max(from - span, 0);
        const t0 = performance.now();
        const step = (t) => {
          const k = Math.min(1, (t - t0) / 450);
          el.scrollLeft = from + (to - from) * (1 - (1 - k) ** 3);
          if (k < 1) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      }),
    [railIndex, i % 2 === 0 ? 1 : -1],
  );
  await page.waitForTimeout(250);
}
const elapsed = Date.now() - t0;
const done = new Promise((res) => cdp.once("Tracing.tracingComplete", res));
await cdp.send("Tracing.end");
await done;
const frames = await page.evaluate(() => window.__frames.slice(1));
const moved = await page.evaluate(() => [...document.querySelectorAll("[data-slot=trip-rail-scroller]")].map((e) => e.scrollLeft));
console.log("scrollLeft after:", moved.join(","));
await browser.close();

const sum = {};
const count = {};
for (const e of events) {
  if (e.ph !== "X" || !e.dur) continue;
  if (!/^(UpdateLayoutTree|Layout|PrePaint|Paint|Layerize|Commit|UpdateLayer|RunTask|FireAnimationFrame|EventDispatch|FunctionCall|CompositeLayers|RasterTask|ImageDecodeTask|ResourceChangePriority|HitTest|IntersectionObserverController::computeIntersections|ScheduleStyleRecalculation)$/.test(e.name)) continue;
  sum[e.name] = (sum[e.name] ?? 0) + e.dur / 1000;
  count[e.name] = (count[e.name] ?? 0) + 1;
}
if (process.env.TOP) {
  const all = {};
  for (const e of events) if (e.ph === "X" && e.dur) all[e.name] = (all[e.name] ?? 0) + e.dur / 1000;
  console.log(Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([n, v]) => `${n}: ${v.toFixed(0)}`).join("\n"));
}
// The main thread's work for a frame (script, style, layout, paint prep: `ProxyMain::BeginMainFrame`), the number that decides whether the frame is made: its p50 / p95 and how many are over a 60 Hz and a 30 Hz budget.
const main = events.filter((e) => e.ph === "X" && e.name === "ProxyMain::BeginMainFrame" && e.dur).map((e) => e.dur / 1000).sort((a, b) => a - b);
const mq = (p) => main[Math.min(main.length - 1, Math.floor(main.length * p))] ?? 0;
console.log(`main frame work (throttled ${throttle}x): n=${main.length} mean=${(main.reduce((a, b) => a + b, 0) / Math.max(1, main.length)).toFixed(1)} p50=${mq(0.5).toFixed(1)} p95=${mq(0.95).toFixed(1)} max=${(main.at(-1) ?? 0).toFixed(1)} over16=${main.filter((m) => m > 16.7).length} over33=${main.filter((m) => m > 33.3).length}  (unthrottled equivalent p50=${(mq(0.5) / throttle).toFixed(1)} p95=${(mq(0.95) / throttle).toFixed(1)})`);
if (process.env.WORST) {
  // what the longest main frames are made of: the slices that lie inside them, by name
  const big = events.filter((e) => e.ph === "X" && e.name === "ProxyMain::BeginMainFrame" && e.dur > 100000).sort((a, b) => b.dur - a.dur).slice(0, Number(process.env.WORST));
  for (const f of big) {
    const inside = events.filter((e) => e.ph === "X" && e.pid === f.pid && e.tid === f.tid && e.ts >= f.ts && e.ts + e.dur <= f.ts + f.dur && e !== f && e.dur > f.dur * 0.05);
    console.log(`\nframe ${(f.dur / 1000).toFixed(0)} ms:`, inside.sort((a, b) => b.dur - a.dur).slice(0, 14).map((e) => `${e.name} ${(e.dur / 1000).toFixed(0)}`).join(" | "));
  }
}
if (process.env.INVAL) {
  const ult = events.filter((e) => e.name === "UpdateLayoutTree" && e.ph === "X").sort((a, b) => b.dur - a.dur).slice(0, 6);
  const buckets = {};
  for (const e of events) if (e.name === "UpdateLayoutTree" && e.ph === "X") { const n = e.args?.elementCount ?? 0; const k = n > 5000 ? ">5000" : n > 1000 ? "1000-5000" : n > 200 ? "200-1000" : "<=200"; buckets[k] = buckets[k] ?? { n: 0, ms: 0 }; buckets[k].n++; buckets[k].ms += e.dur / 1000; }
  console.log("UpdateLayoutTree by element count:", JSON.stringify(Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, `${v.n}x ${v.ms.toFixed(0)}ms`]))));
  console.log("biggest UpdateLayoutTree:", ult.map((e) => `${(e.dur / 1000).toFixed(0)}ms elements=${e.args?.elementCount}`).join(" | "));
  const inv = {};
  for (const e of events) if (e.name === "StyleRecalcInvalidationTracking") { const k = `${e.args?.data?.reason} ${e.args?.data?.extraData ?? ""} <${e.args?.data?.nodeName}>`; inv[k] = (inv[k] ?? 0) + 1; }
  console.log(Object.entries(inv).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${v}x ${k}`).join("\n"));
  // what is drawn again, and why: the paint invalidations by element and reason (a repaint of a card's poster is what a tablet pays most for)
  const pinv = {};
  for (const e of events) if (e.name === "PaintInvalidationTracking") { const d = e.args?.data ?? {}; const k = `${d.reason ?? "?"} <${(d.nodeName ?? "?").slice(0, 70)}>`; pinv[k] = (pinv[k] ?? 0) + 1; }
  console.log("\npaint invalidations:\n" + Object.entries(pinv).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${v}x ${k}`).join("\n"));
}
const sorted = [...frames].sort((a, b) => a - b);
const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
const row = (n) => `${n.padEnd(24)} ${(sum[n] ?? 0).toFixed(0).padStart(7)} ms  x${String(count[n] ?? 0).padStart(5)}`;
console.log(`\n== ${label}: ${found.cards} cards, ${swipes} swipes in ${elapsed} ms, throttle ${throttle}x ==`);
console.log(`rAF intervals: n=${frames.length} p50=${q(0.5).toFixed(1)} p95=${q(0.95).toFixed(1)} max=${(sorted.at(-1) ?? 0).toFixed(1)} over 20ms=${frames.filter((f) => f > 20).length} over 33ms=${frames.filter((f) => f > 33).length}`);
console.log(`paint+raster: Paint ${(sum.Paint ?? 0).toFixed(0)} ms, RasterTask ${(sum.RasterTask ?? 0).toFixed(0)} ms x${count.RasterTask ?? 0}`);
for (const n of ["RunTask", "FireAnimationFrame", "UpdateLayoutTree", "Layout", "PrePaint", "Paint", "Layerize", "Commit", "RasterTask", "ImageDecodeTask"]) console.log(row(n));
