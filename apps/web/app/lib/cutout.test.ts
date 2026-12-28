import { existsSync, globSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cutoutOf, rawCutoutOf, subjectPlace } from "./cutout";
import manifest from "./cutouts.generated.json";

const PUBLIC = join(import.meta.dirname, "../../public");

const layer = { w: 400, run: 470 };
const image = { w: 800, h: 1000 };

describe("subjectPlace", () => {
  it("always covers the layer", () => {
    for (const cx of [0, 0.3, 0.5, 1]) {
      for (const cy of [0, 0.5, 0.9, 1]) {
        const p = subjectPlace({ cx, top: cy }, image, layer, { x: 120, y: 390 });
        expect(p.left).toBeLessThanOrEqual(0);
        expect(p.top).toBeLessThanOrEqual(0);
        expect(p.left + p.width).toBeGreaterThanOrEqual(layer.w - 1e-6);
        expect(p.top + p.height).toBeGreaterThanOrEqual(layer.run - 1e-6);
      }
    }
  });

  it("brings the subject to the target when the picture has room", () => {
    const p = subjectPlace({ cx: 0.5, top: 0.5 }, { w: 400, h: 1500 }, layer, { x: 120, y: 390 });
    // (the edge's height is the point: exact; across, near the target is enough)
    expect(p.top + 0.5 * p.height).toBeCloseTo(390, 3);
    expect(Math.abs(p.left + 0.5 * p.width - 120)).toBeLessThanOrEqual(80);
  });

  it("moves continuously as the layer is resized", () => {
    let last = subjectPlace({ cx: 0.4, top: 0.6 }, image, { w: 240, run: 288 }, { x: 80, y: 138 });
    for (let w = 241; w <= 960; w++) {
      const run = Math.min(470, w * 1.2);
      const next = subjectPlace({ cx: 0.4, top: 0.6 }, image, { w, run }, { x: w / 3, y: run - 150 });
      expect(Math.abs(next.height - last.height)).toBeLessThan(12);
      expect(Math.abs(next.top - last.top)).toBeLessThan(12);
      last = next;
    }
  });

  it("gets as close as it can when it has no room, without leaving the layer uncovered", () => {
    const p = subjectPlace({ cx: 0.95, top: 0.05 }, { w: 400, h: 470 }, layer, { x: 120, y: 390 });
    expect(p.left).toBeLessThanOrEqual(0);
    expect(p.left + p.width).toBeGreaterThanOrEqual(layer.w - 1e-6);
  });
});

describe("cutoutOf", () => {
  it("knows nothing of a picture that has no cutout", () => {
    expect(rawCutoutOf("/media/none.webp")).toBeUndefined();
    expect(cutoutOf("/media/none.webp")).toBeUndefined();
  });
});

/** A publication that re-encodes a picture gives it a new hash: its cutout must be renamed with it (or cut again, if the picture itself changed), or the card silently loses its subject. */
describe("the manifest", () => {
  it.each(Object.keys(manifest))("%s is a published picture, with its cutout next to it", (src) => {
    expect(existsSync(join(PUBLIC, src)), "the picture").toBe(true);
    expect(existsSync(join(PUBLIC, src.replace(/\.webp$/, ".cutout.webp"))), "its cutout").toBe(true);
  });

  it("leaves no cutout of a picture that is no longer published", () => {
    const orphans = globSync("media/**/*.cutout.webp", { cwd: PUBLIC }).filter((f) => !existsSync(join(PUBLIC, f.replace(/\.cutout\.webp$/, ".webp"))));
    expect(orphans).toEqual([]);
  });
});
