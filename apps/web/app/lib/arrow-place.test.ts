import { describe, expect, it } from "vitest";
import { arrowTop } from "./arrow-place";

const base = { size: 40, pad: 8, height: 600, band: { top: 0, bottom: 320 }, prefer: 160 };

describe("arrowTop: where a carousel arrow sits so that it covers nothing written", () => {
  it("stays in the middle of the picture when nothing is written there", () => {
    expect(arrowTop({ ...base, obstacles: [{ top: 336, bottom: 443 }] })).toBe(140);
  });

  it("moves off the trip's word to the nearest free place in the picture (the phone's case: a word across the bottom of the poster)", () => {
    // the word from 250 to 305, the kicker over it at 236 to 246, a stop label at 150 to 162
    const top = arrowTop({ ...base, prefer: 280, obstacles: [{ top: 150, bottom: 162 }, { top: 236, bottom: 246 }, { top: 250, bottom: 305 }] });
    expect(top).toBe(228 - 40); // just above the kicker's padded box
    expect(top + 40).toBeLessThanOrEqual(236 - 8);
    expect(top).toBeGreaterThanOrEqual(162 + 8);
  });

  it("never covers an obstacle when the picture has room", () => {
    const obstacles = [{ top: 10, bottom: 30 }, { top: 90, bottom: 110 }, { top: 170, bottom: 190 }, { top: 260, bottom: 300 }];
    const top = arrowTop({ ...base, obstacles });
    for (const o of obstacles) expect(top + 40 <= o.top - 8 || top >= o.bottom + 8, JSON.stringify(o)).toBe(true);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + 40).toBeLessThanOrEqual(320);
  });

  it("leaves the picture for the rest of the card when the picture's column is full", () => {
    const top = arrowTop({ ...base, obstacles: [{ top: 0, bottom: 320 }, { top: 336, bottom: 371 }, { top: 413, bottom: 443 }] });
    expect(top).toBeGreaterThanOrEqual(443 + 8);
    expect(top + 40).toBeLessThanOrEqual(600);
  });

  it("takes the least covered place when there is no free place at all", () => {
    const top = arrowTop({ ...base, height: 100, band: { top: 0, bottom: 100 }, prefer: 50, obstacles: [{ top: 0, bottom: 45 }, { top: 55, bottom: 100 }] });
    // a 40 px arrow over a 10 px gap: covers 30 px wherever it is between 15 and 45, and the nearest to the middle is 30
    expect(top).toBe(30);
  });

  it("stays inside the row, off its top and bottom edges when there is room", () => {
    expect(arrowTop({ ...base, height: 30, band: { top: 0, bottom: 30 }, prefer: 15, obstacles: [] })).toBe(0);
    expect(arrowTop({ ...base, prefer: 10_000, obstacles: [] })).toBe(320 - 40);
    expect(arrowTop({ ...base, prefer: 0, obstacles: [] })).toBe(8);
    // (the only free place in the picture is at its very top, between the edge's room and the text's: as low as it can be there)
    expect(arrowTop({ ...base, obstacles: [{ top: 60, bottom: 320 }] })).toBe(60 - 8 - 40);
  });
});
