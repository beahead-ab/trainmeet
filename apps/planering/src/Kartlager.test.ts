import { describe, expect, it } from "vitest";
import type { Draft, TrackPicture } from "./api";
import type { Package } from "./data";
import { layers } from "./Kartlager";

const a = { x: 20, y: 4 }, b = { x: 42, y: 0 };
const pkg = {
  places: [{ id: "one", code: "A" }, { id: "two", code: "B" }],
  display: { reference_layout: { one: { x: 60, y: 70 }, two: { x: 100, y: 110 } } },
} as unknown as Package;
const picture: TrackPicture = { page: 2, source: "pdf", points: { A: a, B: b }, links: [], photo: null };
const draft = {
  sources: [{ id: "pdf", kind: "track_picture", filename: "Bana.pdf" }],
  cad_places: { one: "left", two: "right" },
  source_layout: { one: a, two: b },
  assembly: {
    source: "cad", name: "Banan", places: [
      { id: "left", name: "A", at: { x: 350, y: -70 } },
      { id: "right", name: "B", at: { x: 350, y: 930 } },
    ],
    links: [{ a: "left", b: "right", tracks: 2 }],
  },
} as unknown as Draft;

describe("Underlag i Bana (#420)", () => {
  it("keeps the two coordinate systems separate, including an approved match by name", () => {
    const [cad, page] = layers(draft, pkg, true, { ...picture, points: { X: a, B: b } });
    expect(cad?.positions).toEqual({ one: { x: 0, y: 0 }, two: { x: 0, y: 220 } });
    expect(cad?.picture?.links).toEqual([{ a: "left", b: "right", double: true }]);
    expect(page?.positions).toEqual({ one: a, two: b });
    expect(page?.title).toBe("Bana.pdf · sida 2");
    expect(pkg.display?.reference_layout?.one?.x).toBe(60);
  });

  it("uses a legacy CAD map only on CAD, and only accepts a unique code for a separate JSON plan", () => {
    const json = { ...draft, sources: [{ kind: "planning_json" }], cad_places: undefined } as Draft;
    const [cad, page] = layers(json, pkg, true, { ...picture, points: { a, A: a, b } });
    expect(cad?.positions).toEqual(pkg.display?.reference_layout);
    expect(page?.positions).toEqual({ two: b });
    const twice = { ...pkg, places: [...pkg.places, { ...pkg.places[1]!, id: "third", code: "b" }] };
    expect(layers(json, twice, true, picture)[1]?.positions).toEqual({ one: a });
  });

  it("never fills missing CAD points with positions from the picture", () => {
    const partial = { ...draft, cad_places: { one: "missing", two: "right" } };
    const [cad, page] = layers(partial, pkg, false, picture);
    expect(cad?.positions).toEqual({ two: { x: 0, y: 220 } });
    expect(page?.positions).toEqual(pkg.display?.reference_layout);
    expect(layers({} as Draft, pkg, false, null)).toEqual([]);
    expect(layers({} as Draft, pkg, false, { ...picture, points: {} })).toEqual([]);
  });
});
