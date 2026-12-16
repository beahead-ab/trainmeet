import { describe, expect, it } from "vitest";
import { lineStrip } from "./Banoversikt";
import type { Package } from "./andringar";
import plan from "../../../contracts/examples/provbanan.meet.json";
import { neighbours } from "./grannar";

const pkg = plan as unknown as Package;
const strip = lineStrip(pkg);
const names = (x: number, width: number, line = strip) => {
  const { left, right } = neighbours(line, x, width);
  return [left.map(p => p.name), right.map(p => p.name)];
};

describe("Deltagarna visar grannen utanför utsnittet (H49)", () => {
  it("keeps a sliver of the next column from reserving a whole branch on a phone", () => {
    const width = 344;
    const phone = lineStrip(pkg, undefined, width);
    expect(phone.drawn).toEqual(strip.drawn);
    expect(phone.drawn.boxes.get("asn")!.x + phone.margin).toBeGreaterThan(width);
    expect(names(0, width, phone)).toEqual([[], ["Åsen"]]);
    expect(names(phone.width - width, width, phone)).toEqual([["Mellanå"], []]);
    expect(lineStrip(pkg, undefined, strip.width)).toEqual(strip);
  });
  it("shows each end and skips the halt without a station box", () => {
    expect(names(0, 320)).toEqual([[], ["Åsen"]]);
    expect(names(strip.width - 320, 320)).toEqual([["Mellanå"], []]);
    expect(names(0, strip.width)).toEqual([[], []]);
    expect(names(0, 0)).toEqual([[], []]);
  });
  it("keeps both directions in the gap between two stations", () => {
    expect(names(220, 80)).toEqual([["Norrby"], ["Åsen"]]);
    expect(names(260, 304)).toEqual([["Norrby"], ["Mellanå"]]);
  });
  it("offers both neighbours when the main line and branch leave through the same edge", () => {
    const branch = lineStrip({
      ...pkg,
      trains: [],
      sections: [...pkg.sections!, { ...pkg.sections![0]!, id: "gren", place_a: "asn", place_b: "sjv" }],
      display: { reference_layout: {
        nby: { x: 0, y: 0 }, asn: { x: 300, y: 0 }, mla: { x: 600, y: 0 }, sjv: { x: 600, y: 300 },
      } },
    } as Package);
    expect(names(260, 310, branch)).toEqual([["Norrby"], ["Mellanå", "Sjövik"]]);
  });
});
