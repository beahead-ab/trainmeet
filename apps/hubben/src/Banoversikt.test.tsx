import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import provbanan from "../../../contracts/examples/provbanan.meet.json";
import type { Package } from "./andringar";
import type { Now } from "./api";
import { Banoversikt, lineStrip } from "./Banoversikt";
import { drawing, type Leg } from "./bana";

const pkg = provbanan as unknown as Package;
const vertical = { ...pkg, display: { reference_layout: {
  nby: { x: 0, y: 0 }, asn: { x: 0, y: 300 }, mla: { x: 400, y: 300 }, sjv: { x: 750, y: 300 },
} } } as Package;

const labels = (plan: Package, from: string, to: string, state: Leg["state"], fold = false) => {
  const section = plan.sections!.find(s => [s.place_a, s.place_b].includes(from) && [s.place_a, s.place_b].includes(to))!;
  const now = { clock: { time: "14:32" }, clearances: [],
    legs: [{ train: "test", train_number: "7120", state, section: section.id, from_place: from,
      to_place: to, track: "1", departure: state === "planned" ? "14:40" : "14:30", arrival: state === "arrived" ? "14:31" : "14:40" }],
  } as unknown as Now;
  const strip = lineStrip(plan);
  if (fold) strip.drawn = drawing(plan, 2);
  const picture = renderToStaticMarkup(<Banoversikt pkg={plan} now={now} strip={strip} />);
  return Array.from(picture.matchAll(/class="tagnummer"[^>]*>([^<]*)</g), m => m[1]);
};

describe("Banöversiktens färdriktning (H47)", () => {
  it("points along the vertical line at the station and on the line, in both directions", () => {
    expect(labels(vertical, "asn", "nby", "planned")).toEqual(["7120 ▲"]);
    expect(labels(vertical, "nby", "asn", "cleared")).toEqual(["7120 ▼"]);
    expect(labels(vertical, "asn", "nby", "on_the_way")).toEqual(["7120 ▲", "7120"]);
    expect(labels(vertical, "nby", "asn", "on_the_way")).toEqual(["7120 ▼", "7120"]);
    expect(labels(vertical, "nby", "asn", "arrived")).toEqual(["7120"]);
  });

  it("leaves to the right before following the return line left between two rows", () => {
    expect(labels(pkg, "asn", "mla", "planned", true)).toEqual(["7120 ▶"]);
    expect(labels(pkg, "mla", "asn", "planned", true)).toEqual(["◀ 7120"]);
    expect(labels(pkg, "asn", "mla", "on_the_way", true)).toEqual(["◀ 7120", "7120"]);
    expect(labels(pkg, "mla", "asn", "on_the_way", true)).toEqual(["7120 ▶", "7120"]);
  });
});
