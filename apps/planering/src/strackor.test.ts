import { describe, expect, it } from "vitest";
import provbanan from "../../../contracts/examples/provbanan.meet.json";
import type { AddSections, Draft } from "./api";
import type { Package } from "./data";
import { matchingRoute, reviewPath } from "./strackor";

const pkg = provbanan as unknown as Package;
const path = ["nby", "asn", "lvh", "mla", "sjv"];
const tracks: AddSections["tracks"] = ["single", "double", "single"];
const empty = { ...pkg, sections: [] };
const before: Draft = {
  format: "trainmeet.planning/1", meet: pkg.meet, revision: 3, package: empty,
  imported_week: null, report: null, assembly: null, source_layout: null,
};

describe("En gemensam sparning i Bana (H84)", () => {
  const { legs } = reviewPath(empty, path);
  const after = () => ({
    ...before, revision: 4, added_sections: structuredClone(pkg.sections!), package: structuredClone(pkg),
  });
  const read = (draft: Draft) => matchingRoute(before, draft, legs, tracks);

  it("delar vid Åsen och Mellanå, men låter Lövhult ligga kvar på dubbelspåret", () => {
    expect(legs.map(leg => leg.map(p => p.id))).toEqual([
      ["nby", "asn"], ["asn", "lvh", "mla"], ["mla", "sjv"],
    ]);
    expect(read(after())?.map(s => s.id)).toEqual(["s-nby-asn", "s-asn-mla", "s-mla-sjv"]);
  });

  it("räknar bara sträckorna som tillkom vid denna sparning", () => {
    const first = pkg.sections!.slice(0, 1);
    const previous = { ...before, added_sections: first, package: { ...pkg, sections: first } };
    expect(matchingRoute(previous, after(), legs.slice(1), tracks.slice(1))?.length).toBe(2);
    expect(matchingRoute(previous, after(), legs, tracks)).toBeNull();
    const swapped = after();
    swapped.added_sections[0]!.id = "ersatt";
    expect(matchingRoute(previous, swapped, legs.slice(1), tracks.slice(1))).toBeNull();
    expect(read({ ...after(), revision: 5 })).toBeNull();
    expect(read({ ...after(), revision: 3 })).toBeNull();
    expect(read({ ...after(), meet: { ...pkg.meet, id: "annan" } })).toBeNull();
  });

  it("kontrollerar spår och varje delsträcka både i svaret och på kartan", () => {
    for (const onMap of [false, true]) {
      const result = after();
      const sections = onMap ? result.package.sections! : result.added_sections;
      const through = sections[1]!;
      through.tracks = "single";
      expect(read(result)).toBeNull();
      through.tracks = "double";
      through.parts![1]!.from_place = "asn";
      expect(read(result)).toBeNull();
      through.parts![1]!.from_place = "lvh";
      expect(read(result)).toHaveLength(3);
      sections.pop();
      expect(read(result)).toBeNull();
    }
  });

  it("betraktar inte återanvända platsid:n som samma väg", () => {
    const result = after();
    result.package.places.find(p => p.id === "lvh")!.kind = "unmanned";
    expect(read(result)).toBeNull();
  });
});
