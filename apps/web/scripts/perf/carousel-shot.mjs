// Screenshots of the trip carousels at rest and part-way through a step, for a before / after pixel comparison:
//   node scripts/perf/carousel-shot.mjs OUTDIR [--base URL]
// (run it on the old code and on the new, then compare the two directories)
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const out = process.argv[2];
const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
const page = await context.newPage();
await page.goto(`${arg("base", "http://localhost:5173")}/dev/trip-cards`, { waitUntil: "load" });
await page.waitForTimeout(5000);
for (const rail of [0, 1, 2]) {
  for (const pos of [0, 0.5, 1.3]) {
    await page.evaluate(
      ([i, t]) => {
        const el = document.querySelectorAll("[data-slot=trip-rail-scroller]")[i];
        el.scrollIntoView({ block: "center" });
        el.style.scrollSnapType = "none";
        el.scrollLeft = t * 330;
      },
      [rail, pos],
    );
    await page.waitForTimeout(600);
    const el = (await page.$$("[data-slot=trip-rail-scroller]"))[rail];
    await el.screenshot({ path: `${out}/rail${rail}-t${pos}.png`, animations: "disabled" });
  }
}
await browser.close();
