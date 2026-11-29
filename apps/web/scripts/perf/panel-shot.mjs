// Screenshots of the place panel (top and scrolled to the end) at a tablet size, to compare a change of CSS before and after: node scripts/perf/panel-shot.mjs OUTDIR [/locations/slug ...]
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
const [out, ...paths] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
const page = await (await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, reducedMotion: "reduce" })).newPage();
await page.route("**/va.vercel-scripts.com/**", (r) => r.abort());
for (const path of paths.length ? paths : ["/locations/atar"]) {
  await page.goto(`${process.env.BASE ?? "http://localhost:5173"}${path}`, { waitUntil: "load" });
  await page.waitForTimeout(9000);
  const name = path.replace(/\W+/g, "_");
  await page.screenshot({ path: `${out}/${name}-top.png`, animations: "disabled", clip: { x: 590, y: 0, width: 590, height: 820 } });
  await page.evaluate(() => { const s = document.querySelector(".panel-scroll, [data-panel] > div:last-child"); if (s) s.scrollTop = 1e6; });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/${name}-end.png`, animations: "disabled", clip: { x: 590, y: 0, width: 590, height: 820 } });
}
await browser.close();
