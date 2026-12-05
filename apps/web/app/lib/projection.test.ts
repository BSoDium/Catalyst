import { describe, expect, it } from "vitest";
import { loadDemoProjection } from "@catalyst/published/dev";
import { EMPTY_PROJECTION, toPlaceSummary as schemaToPlaceSummary, type PublishedProjection } from "@catalyst/schemas";
import { CONTEXT_FRAMING, bboxFitRadiusKm } from "~/globe/engine/framing";
import { entriesOfPlace, nestedPlaces } from "./entries";
import { buildPlaceIndex, getPlaceDetail, imageSize, placeEntries, resolveRoutes, toPlaceSummary } from "./projection";

const demo = loadDemoProjection();

describe("buildPlaceIndex", () => {
  it("derives globe places and summaries", () => {
    const index = buildPlaceIndex(demo);
    expect(index.places).toHaveLength(demo.places.length);
    const lisbon = demo.places.find((p) => p.slug === "lisbon")!;
    const globeLisbon = index.globePlaces.find((p) => p.slug === "lisbon")!;
    expect(globeLisbon).toEqual({
      slug: "lisbon",
      name: "Lisbon",
      lat: 38.72,
      lon: -9.14,
      labelPriority: 60,
      viewRadiusKm: bboxFitRadiusKm(lisbon.bbox),
      groupSlug: "europe",
      countryCode: "PT",
      // the entries linked to it, for the second line of its label (the demo's project and article)
      entries: [{ kind: "project", slug: "label-collision-engine" }, { kind: "article", slug: "morocco-coast-bus" }, { kind: "photograph", slug: "sea-wall" }],
      // the demo's Lisbon has a published box: it is passed on, and the view radius frames it
      bbox: lisbon.bbox,
      // the demo's Lisbon is a stop of a route: framed wider, so the paths to it are in the picture (#457), more with places around (#572)
      framingScale: expect.any(Number),
    });
    expect(globeLisbon?.framingScale).toBeGreaterThanOrEqual(CONTEXT_FRAMING.routeScale);
    expect(globeLisbon?.framingScale).toBeLessThanOrEqual(CONTEXT_FRAMING.scale);
    // A place with nothing near it and on no route keeps its own framing: no scale.
    expect(index.globePlaces.some((p) => p.framingScale === undefined)).toBe(true);
    // Without a published radius or box the globe gets neither (Kyoto has none): its default radius applies.
    expect(index.globePlaces.find((p) => p.slug === "kyoto")).not.toHaveProperty("viewRadiusKm");
    expect(index.globePlaces.find((p) => p.slug === "kyoto")).not.toHaveProperty("bbox");
    // A published radius without a box is passed on as it is.
    expect(index.globePlaces.find((p) => p.slug === "paris")?.viewRadiusKm).toBe(14);
    // The group slug is passed on only when the place is in a group (Cape Town is in none).
    expect(index.globePlaces.find((p) => p.slug === "cape-town")).not.toHaveProperty("groupSlug");
    // The country code is passed on when published and left out when not.
    expect(index.globePlaces.every((p) => /^[A-Z]{2}$/.test(p.countryCode ?? ""))).toBe(true);
    const { countryCode: _drop, ...noCountry } = demo.places[0]!;
    expect(buildPlaceIndex({ ...demo, places: [noCountry] }).globePlaces[0]).not.toHaveProperty("countryCode");
    expect(index.groups).toEqual(demo.groups);
    expect(index.groups.length).toBeGreaterThan(0);
    // Summaries never carry body text.
    expect(index.places[0]).not.toHaveProperty("body");
  });
  it("passes a published bounding box on and frames it; without one nothing changes", () => {
    const lisbon = demo.places.find((p) => p.slug === "lisbon")!;
    // the contract's optional `bbox` [west, south, east, north]; anything invalid must be dropped, hence `unknown`
    const withBox = (bbox: unknown) => buildPlaceIndex({ ...demo, places: [{ ...lisbon, bbox } as typeof lisbon] }).globePlaces[0]!;
    const box = [-9.3, 38.69, -9.09, 38.8] as const;
    const placed = withBox(box);
    expect(placed.bbox).toEqual(box);
    // the view radius frames the box around its centre (its larger half extent), not the author's radius; the point stays the anchor
    expect(placed.viewRadiusKm).toBeCloseTo(bboxFitRadiusKm(box)!, 9);
    expect([placed.lat, placed.lon]).toEqual([lisbon.coordinates.lat, lisbon.coordinates.lon]);
    expect(placed.viewRadiusKm).not.toBe(lisbon.viewRadiusKm);
    // an invalid box is dropped and the old radius stays
    for (const bad of [undefined, [1, 2, 3], [-9.09, 38.69, -9.3, 38.8], "x", [Number.NaN, 0, 1, 1]]) {
      const g = withBox(bad);
      expect(g, JSON.stringify(bad)).not.toHaveProperty("bbox");
      expect(g.viewRadiusKm).toBe(lisbon.viewRadiusKm);
    }
  });
  it("the globe's name drops a trailing ', <own country>' (display only) and never anything else", () => {
    const paris = demo.places.find((p) => p.slug === "paris")!;
    const named = (name: string, countryCode: string | undefined) => buildPlaceIndex({ ...demo, places: [{ ...paris, name, countryCode } as typeof paris] });
    const a = named("Paris, France", "FR");
    expect(a.globePlaces[0]!.name).toBe("Paris");
    expect(a.places[0]!.name).toBe("Paris, France"); // the list and the page keep the stored name
    expect(named("Paris, Texas", "FR").globePlaces[0]!.name).toBe("Paris, Texas");
    expect(named("Paris, France", undefined).globePlaces[0]!.name).toBe("Paris, France");
    expect(named("Paris", "FR").globePlaces[0]!.name).toBe("Paris");
  });
  it("is empty for an empty projection", () => {
    expect(buildPlaceIndex(EMPTY_PROJECTION)).toEqual({ places: [], globePlaces: [], groups: [], routes: [] });
  });
});

describe("placeEntries: the entries linked to each place, for the second line of its label", () => {
  const place = demo.places[0]!;
  const other = demo.places[1]!;
  const item = (slug: string, placeSlugs: string[]) => ({ slug, title: slug, placeSlugs });
  const base = { ...demo, places: [{ ...place, related: [] }, { ...other, related: [] }], projects: [], articles: [], artworks: [], poems: [], photographs: [] };
  it("a place with nothing linked is absent, nothing is invented", () => {
    expect(placeEntries(base).size).toBe(0);
    expect(buildPlaceIndex(base).globePlaces.every((p) => !("entries" in p))).toBe(true);
  });
  it("counts the items' placeSlugs per kind, each item once per place", () => {
    const p = placeEntries({ ...base, articles: [item("a1", [place.slug, place.slug]), item("a2", [place.slug, other.slug])], artworks: [item("w1", [other.slug])], projects: [item("p1", [place.slug])] });
    expect(p.get(place.slug)).toEqual([{ kind: "project", slug: "p1" }, { kind: "article", slug: "a1" }, { kind: "article", slug: "a2" }]);
    expect(p.get(other.slug)).toEqual([{ kind: "article", slug: "a2" }, { kind: "artwork", slug: "w1" }]);
  });
  it("the place's own `related` links count too, and an entry linked from both sides counts once", () => {
    const p = placeEntries({
      ...base,
      places: [{ ...place, related: [{ kind: "article", slug: "a1" }, { kind: "artwork", slug: "w1" }] }, { ...other, related: [] }],
      articles: [item("a1", [place.slug])],
      artworks: [item("w1", [])],
    });
    expect(p.get(place.slug)).toEqual([{ kind: "article", slug: "a1" }, { kind: "artwork", slug: "w1" }]);
  });
  describe("nesting: a place with a bbox carries the entries of the places inside it", () => {
    const city = { ...place, related: [], coordinates: { lat: 10, lon: 10 }, bbox: [9, 9, 11, 11] as [number, number, number, number] };
    const site = { ...other, related: [], coordinates: { lat: 10.1, lon: 10.1 }, bbox: undefined };
    const nested = { ...base, places: [city, site], photographs: [item("ph1", [site.slug])], articles: [item("a1", [city.slug])] };
    it("the city lists the site's entries, the site does not list the city's", () => {
      const p = placeEntries(nested);
      expect(p.get(city.slug)).toEqual([{ kind: "article", slug: "a1" }, { kind: "photograph", slug: "ph1" }]);
      expect(p.get(site.slug)).toEqual([{ kind: "photograph", slug: "ph1" }]);
    });
    it("the panel agrees with the label, each entry once even when it names both places", () => {
      const both = { ...nested, photographs: [item("ph1", [site.slug, city.slug])] };
      expect(entriesOfPlace(both, city.slug).flatMap((g) => g.entries).map((e) => e.slug).sort()).toEqual(["a1", "ph1"]);
      expect(entriesOfPlace(both, site.slug).flatMap((g) => g.entries).map((e) => e.slug)).toEqual(["ph1"]);
    });
    it("places with the same box, or a point outside the box, do not nest", () => {
      expect(nestedPlaces([city, { ...site, bbox: city.bbox, slug: "twin" }]).size).toBe(0);
      expect(nestedPlaces([city, { ...site, coordinates: { lat: 20, lon: 20 } }]).size).toBe(0);
    });
  });
  it("a reference to an entry that does not exist is dropped", () => {
    const p = placeEntries({ ...base, places: [{ ...place, related: [{ kind: "article", slug: "ghost" }] }, { ...other, related: [] }] });
    expect(p.size).toBe(0);
  });
  it("is what the globe gets: `entries` on the place, only when it has some", () => {
    const index = buildPlaceIndex({ ...base, projects: [item("p1", [place.slug])] });
    expect(index.globePlaces[0]!.entries).toEqual([{ kind: "project", slug: "p1" }]);
    expect(index.globePlaces[1]).not.toHaveProperty("entries");
  });
});

describe("resolveRoutes", () => {
  it("resolves stops to ordered points", () => {
    const [route] = resolveRoutes(demo);
    expect(route?.id).toBe("demo-route-vietnam");
    expect(route?.points).toEqual([
      { lat: 21.03, lon: 105.85 },
      { lat: 16.46, lon: 107.59 },
      { lat: 10.82, lon: 106.63 },
    ]);
  });
  it("carries the box of each stop (a plain one only), which every leg is cropped to", () => {
    const box = [-9.25, 38.664, -9.07, 38.776] as const;
    const withBox = {
      ...demo,
      places: demo.places.map((p) => (p.slug === "lisbon" ? { ...p, bbox: [...box] as [number, number, number, number] } : p.slug === "paris" ? { ...p, bbox: [2, 49, 1, 48] as [number, number, number, number] } : p)),
      routes: [{ id: "r", title: "r", stops: ["lisbon", "paris", "kyoto"] }],
    } as PublishedProjection;
    const [route] = resolveRoutes(withBox);
    expect(route?.boxes?.[0]).toEqual(box);
    expect(route?.boxes?.[1]).toBeUndefined(); // west >= east: not a box
  });
  it("skips unresolvable stops and drops routes with fewer than two points", () => {
    const broken = {
      ...demo,
      routes: [
        { id: "ok", title: "ok", stops: ["paris", "ghost", "kyoto"] },
        { id: "short", title: "short", stops: ["paris", "ghost"] },
      ],
    } as PublishedProjection;
    const routes = resolveRoutes(broken);
    expect(routes.map((r) => r.id)).toEqual(["ok"]);
    expect(routes[0]?.points).toHaveLength(2);
  });
});

describe("getPlaceDetail", () => {
  it("returns null for unknown slugs", () => {
    expect(getPlaceDetail(demo, "nope")).toBeNull();
  });
  it("lists the linked entries grouped by kind, as summaries without a body", () => {
    const place = getPlaceDetail(demo, "lisbon");
    expect(place?.entries.map((g) => [g.kind, g.entries.map((e) => e.slug)])).toEqual([
      ["article", ["morocco-coast-bus"]],
      ["project", ["label-collision-engine"]],
      ["photograph", ["sea-wall"]],
    ]);
    expect(place?.entries[0]?.entries[0]).toMatchObject({ href: "/articles/morocco-coast-bus", index: 3, title: "Eleven hours of Atlantic coast, by bus" });
    expect(place?.entries[0]?.entries[0]).not.toHaveProperty("body");
    expect(place?.dates).toEqual({ text: "Spring 2024", dateTime: "2024-03" });
    expect(place?.coordinates).toEqual(demo.places.find((p) => p.slug === "lisbon")!.coordinates);
  });
  it("includes entries linked from only one side, whichever it is", () => {
    // Huế: the short note and the poem name it in `related`, the long train article and the artwork only list it in their `placeSlugs`
    expect(getPlaceDetail(demo, "hue")?.entries.map((g) => [g.kind, g.entries.map((e) => e.slug)])).toEqual([
      ["article", ["rain-at-the-citadel-gate", "vietnam-by-rail"]],
      ["artwork", ["monsoon-index"]],
      ["poem", ["citadel-rain"]],
      ["photograph", ["rain-at-the-gate"]],
    ]);
    // Vancouver: the poem lists no place there, the place names the poem
    expect(getPlaceDetail(demo, "vancouver")?.entries.map((g) => [g.kind, g.entries.map((e) => e.slug)])).toEqual([["poem", ["demo-poem"]]]);
  });
  it("derives the country's name from the country code (and writes a name without its own country)", () => {
    expect(getPlaceDetail(demo, "lisbon")?.country).toBe("Portugal");
    const withCountryInName = { ...demo, places: demo.places.map((p) => (p.slug === "lisbon" ? { ...p, name: "Lisbon, Portugal" } : p)) };
    expect(getPlaceDetail(withCountryInName, "lisbon")?.name).toBe("Lisbon");
    const noCode = { ...demo, places: demo.places.map((p) => (p.slug === "lisbon" ? { ...p, countryCode: undefined } : p)) };
    expect(getPlaceDetail(noCode, "lisbon")).not.toHaveProperty("country");
  });
  it("leaves optional sections empty rather than inventing them", () => {
    const place = getPlaceDetail(demo, "reykjavik");
    expect(place).toMatchObject({ dates: null, body: [], images: [] });
    expect(place).not.toHaveProperty("summary");
  });
});

describe("helpers", () => {
  it("only reports image size when both dimensions are authored", () => {
    expect(imageSize({ src: "/media/a.svg", alt: "a", width: 10, height: 5 })).toEqual({ width: 10, height: 5 });
    expect(imageSize({ src: "/media/a.svg", alt: "a", width: 10 })).toBeNull();
  });
});

describe("toPlaceSummary", () => {
  it("is the contract's own pick (the browser bundle carries this copy, not the schema library)", () => {
    for (const place of loadDemoProjection().places) expect(toPlaceSummary(place)).toEqual(schemaToPlaceSummary(place));
  });
});

describe("framing of the content repo's golden export (cross-repo conformance, #236)", () => {
  // The content repo's real export of its synthetic example vault (see packages/schemas/src/content-export.golden.test.ts).
  const golden = async () => {
    const { readFileSync } = await import("node:fs");
    const { parsePublishedProjection } = await import("@catalyst/schemas");
    return parsePublishedProjection(JSON.parse(readFileSync(new URL("../../../../packages/schemas/fixtures/content-export.golden.json", import.meta.url), "utf8")));
  };

  it("frames a boxed place from its box, not from the exported radius (the box is authoritative)", async () => {
    const p = await golden();
    const index = buildPlaceIndex(p);
    for (const place of p.places.filter((x) => x.bbox)) {
      const g = index.globePlaces.find((x) => x.slug === place.slug)!;
      expect(g.bbox).toEqual(place.bbox);
      expect(g.viewRadiusKm, place.slug).toBe(bboxFitRadiusKm(place.bbox));
      expect(g.viewRadiusKm, place.slug).not.toBe(place.viewRadiusKm);
    }
  });

  it("passes a boxless place's own radius through, or none (the client default applies)", async () => {
    const p = await golden();
    const index = buildPlaceIndex(p);
    for (const place of p.places.filter((x) => !x.bbox)) {
      const g = index.globePlaces.find((x) => x.slug === place.slug)!;
      expect(g.bbox).toBeUndefined();
      expect(g.viewRadiusKm).toBe(place.viewRadiusKm);
    }
  });
});
