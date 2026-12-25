import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Draft } from "./api";
import { DataPage } from "./Data.tsx";
import { Facts } from "./data";
import { agreedByMany, gave, raises, Underlagsniva } from "./Niva";

// Importrapporten i Data › Underlag (IMPORT-01, I1): the meet's level, what each source gave, what
// more than one source says and what would raise the level.

const source = (id: string, kind: string, level: number, filename = id) =>
  ({ id, kind, level, filename, size: 2048, added: "2026-11-14T08:00:00Z" });
const fact = (ref: string, certainty: string, ...from: string[]) =>
  ({ ref, certainty, origins: from.map((id) => ({ source: id, at: "x" })), note: null });
const base = {
  meet: { id: "varnamo", name: "Värnamo Moduldagar", clearance_mode: "requested" },
  package: {
    places: [
      { id: "nby", code: "Nby", name: "Norrby", kind: "manned", tracks: [] },
      { id: "sjv", code: "Sjv", name: "Sjövik", kind: "halt", tracks: [] },
    ],
    sections: [{ id: "s1", place_a: "nby", place_b: "sjv", tracks: "single", parts: [] }],
    trains: [{ id: "t1", number: "101", train_type: "P", days: ["mon"], calls: [{ id: "c1", place: "nby", departure: "06:00", stops: true }] }],
    duties: [], turns: [], shunting: [],
  },
  facts: [
    fact("place:nby", "likely", "listor", "utsida"), fact("place:nby.kind", "unsure", "listor"),
    fact("place:sjv", "likely", "listor"), fact("place:sjv.kind", "unsure", "listor"),
    fact("section:s1", "unsure", "listor"),
    fact("train:t1", "likely", "listor"), fact("call:c1.track", "likely", "listor", "planner"),
  ],
  sources: [source("listor", "station_lists", 1, "Stationslistor.zip"), source("utsida", "station_outside", 4, "Norrby.json")],
  questions: [],
  rulebook: { train_types: [] },
  report: { source: "utsida", level: 1, places: {}, sections: 0, parts: 0, trains: 0, calls: 0, duties: 0, turns: 0, shunting: 0, notes: [], left_out: [] },
} as unknown as Draft;
const facts = (draft: Draft) => new Facts(draft.facts ?? [], draft.package);

describe("The import's report (IMPORT-01)", () => {
  it("says what each source gave, counted on the rows it stands behind", () => {
    expect(gave(base, facts(base), "listor")).toBe("2 driftplatser, 1 sträcka, 1 tåg och 1 tågbesök");
    expect(gave(base, facts(base), "utsida")).toBe("1 driftplats");
    expect(gave(base, facts(base), "okänd")).toBeNull();
  });

  it("counts what more than one source says, and never Planering's own changes", () => {
    expect(agreedByMany(base, facts(base))).toBe("1 driftplats");
    const alone: Draft = { ...base, facts: base.facts!.slice(1) };
    expect(agreedByMany(alone, facts(alone))).toBeNull();
  });

  it("says what would raise the level, with what still is derived", () => {
    expect(raises(base, 1)).toBe(
      "Lägg till banbilden: den visar sträckorna och platserna emellan. Härlett och inte bekräftat än: 1 sträcka och 2 platstyper.");
    expect(raises({ ...base, facts: [] }, 2)).toBe(
      "Lägg till grafen: den ger stationernas följd på varje linje, kilometer och gångtider.");
    expect(raises({ ...base, facts: [] }, 3)).toBe(
      "Lägg till planeringsfilen: den är facit och ger också köruppdrag, omlopp och växling.");
    expect(raises(base, 4)).toBeNull();
  });

  it("shows the meet's level by its plan's sources: a station's outside does not raise it", () => {
    const html = renderToStaticMarkup(<Underlagsniva draft={base} facts={facts(base)} />);
    expect(html).toContain("Underlagsnivå 1 av 4");
    expect(html.match(/class="fylld"/g)).toHaveLength(1);
    expect(html).toContain("Lägg till banbilden");
    expect(html).toContain("Sägs av flera underlag: 1 driftplats.");
    const full = { ...base, sources: [source("json", "planning_json", 4)], facts: [] } as unknown as Draft;
    const best = renderToStaticMarkup(<Underlagsniva draft={full} facts={facts(full)} />);
    expect(best).toContain("Underlagsnivå 4 av 4");
    expect(best).toContain("Planeringsfilen är facit. Högre nivå finns inte.");
    expect(renderToStaticMarkup(<Underlagsniva draft={{ ...base, sources: [] }} facts={facts(base)} />)).toBe("");
  });

  it("stands over the sources in Data", () => {
    const html = renderToStaticMarkup(<DataPage admin meet="varnamo" draft={base} findings={[]} versions={[]} initialBlocks={["sources"]} />);
    expect(html.indexOf("Underlagsnivå 1 av 4")).toBeGreaterThan(html.indexOf('id="block-sources"'));
  });
});
