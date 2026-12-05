import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { haversineKm } from "./polyline";
import { parsePublishedProjection, toPlaceSummary } from "./published";

/**
 * Cross-repo conformance (issue #236): `fixtures/content-export.golden.json` is a byte-identical copy of the content repo's
 * `fixtures/contract-golden/projection.json`, which is what the content repo's real export writes for its SYNTHETIC example vault
 * (invented places and entries, no real data; a test there fails when the export drifts from it). This schema must accept it, and
 * it must follow the bbox / viewRadiusKm rules of docs/api-contract.md. To refresh it, see that fixture's README in the content repo.
 */
const golden: unknown = JSON.parse(readFileSync(new URL("../fixtures/content-export.golden.json", import.meta.url), "utf8"));

/** The documented rule, restated from the contract: half the box's diagonal, rounded up to 0.1 km, clamped to 0.5 to 500. */
function derivedRadiusKm([w, s, e, n]: readonly number[]): number {
  const c: [number, number] = [(s! + n!) / 2, (w! + e!) / 2];
  const far = Math.max(...([[s!, w!], [s!, e!], [n!, w!], [n!, e!]] as [number, number][]).map((p) => haversineKm(c, p)));
  return Math.min(500, Math.max(0.5, Math.ceil(far * 10 - 1e-9) / 10));
}

describe("the content repo's export conforms to the published schema (golden projection, #236)", () => {
  it("parses with the zod schema, keeping every field it was given (it only fills defaults, such as an empty collection)", () => {
    expect(parsePublishedProjection(golden)).toMatchObject(golden as object);
  });

  it("holds entries of several kinds, groups and a data version, so the parse covers more than places", () => {
    const p = parsePublishedProjection(golden);
    expect(p.places.length).toBeGreaterThanOrEqual(2);
    expect(p.groups.length).toBeGreaterThanOrEqual(1);
    expect(p.dataVersion).toBeDefined();
    expect(p.projects.length + p.articles.length + p.artworks.length + p.poems.length).toBeGreaterThanOrEqual(3);
  });

  it("follows the bbox / viewRadiusKm contract: a boxed place's radius is derived from its box; a boxless place has no box", () => {
    const p = parsePublishedProjection(golden);
    const boxed = p.places.filter((x) => x.bbox);
    const boxless = p.places.filter((x) => !x.bbox);
    expect(boxed.length).toBeGreaterThan(0);
    expect(boxless.length).toBeGreaterThan(0);
    for (const place of boxed) expect(place.viewRadiusKm, place.slug).toBe(derivedRadiusKm(place.bbox!));
  });

  it("gives summaries that carry the box and the radius through", () => {
    for (const place of parsePublishedProjection(golden).places) {
      const s = toPlaceSummary(place);
      expect(s.bbox).toEqual(place.bbox);
      expect(s.viewRadiusKm).toEqual(place.viewRadiusKm);
    }
  });
});
