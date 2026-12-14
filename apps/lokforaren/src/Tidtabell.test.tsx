import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { offer, paperService } from "./testdata";
import { Tidtabell, timetable } from "./Tidtabell";
import { topologyOf } from "./Topologi";
import { serviceTrainIds } from "./OmTjansten";
import { TEXT } from "./text";
import type { DayPlan } from "./tjanst";

const pkg = {
  trafficDay: "sat",
  places: ["Särö", "Gårdsjö", "Charlottendal", "Träkvista"].map((name, i) => ({ id: String(i), name, kind: "manned" })),
  sections: [{ place_a: "1", place_b: "2" }],
  trains: [
    { id: "a", number: "2231", days: ["sat"], calls: [
      { id: "a0", place: "3", departure: "22:00" },
      { id: "a1", place: "0", departure: "23:55" },
      { id: "a2", place: "1", arrival: "00:06", day_offset: 1 },
    ] },
    { id: "b", number: "2231", days: ["sun"], calls: [
      { id: "b1", place: "0", departure: "04:00" }, { id: "b2", place: "1", arrival: "04:11" },
    ] },
    { id: "c", number: "2236", days: ["sat"], calls: [
      { id: "c1", place: "2", departure: "01:25", day_offset: 1 },
      { id: "c2", place: "3", arrival: "01:48", day_offset: 1 },
    ] },
  ],
  duties: [
    { id: "d1", legs: [
      { train: "a", from_call: "a1", to_call: "a2" },
      { train: "b", from_call: "b1", to_call: "b2" },
      { train: "c", from_call: "c1", to_call: "c2" },
    ] },
    { id: "d2", legs: [
      { train: "a", from_call: "a2", to_call: "a0" },
      { train: "c", from_call: "missing", to_call: "c2" },
    ] },
  ],
} as unknown as DayPlan;

describe("Tidtabell i Hela tjänsten", () => {
  it("uses only the driver's legs and marks times after midnight", () => {
    const duty = offer("1");
    const html = renderToStaticMarkup(<Tidtabell pkg={pkg} offer={duty} text={TEXT.sv} />);
    expect(html.match(/<time>[^<]+/g)).toEqual(["<time>23:55", "<time>00:06", "<time>01:25", "<time>01:48"]);
    expect(html.match(/<small>\+1/g)).toHaveLength(3);
    expect(serviceTrainIds(pkg, duty)).toEqual(["a", "c"]);
    const map = topologyOf(pkg, duty);
    expect(map?.way.map(p => p.name)).toEqual(["Särö", "Gårdsjö", "Charlottendal", "Träkvista"]);
    expect(map?.links.filter(link => link.onWay)).toHaveLength(2);
    expect(map?.links.find(link => link.a === "1" && link.b === "2")?.onWay).toBe(false);
  });

  it("marks the departure day separately and keeps the day from before the duty", () => {
    const night = structuredClone(pkg);
    const train = night.trains![0]!;
    train.calls[1] = { ...train.calls[1]!, arrival: "23:55", departure: "00:02" };
    train.calls[2] = { ...train.calls[2]!, day_offset: 0 };
    const print = () => renderToStaticMarkup(<Tidtabell pkg={night} offer={offer("1")} text={TEXT.sv} />);
    const html = print();
    expect(html).not.toContain("23:55</time><small>");
    expect(html).toContain("00:02</time><small>+1</small>");
    expect(html).toContain("00:06</time><small>+1</small>");
    night.duties![0]!.legs![0]!.from_call = "a2";
    expect(print()).toContain("00:06</time><small>+1</small>");
    expect(print()).not.toContain("23:55");
  });

  it("distinguishes trains with identical numbers and never expands missing or reversed legs", () => {
    const sunday = { ...pkg, trafficDay: "sun" } as const;
    expect(timetable(sunday, offer("1"))[0]?.calls[0]?.departure).toBe("04:00");
    expect(timetable(pkg, offer("2231", { service: { kind: "train", id: "b" } }))).toEqual([]);
    expect(timetable(pkg, offer("2"))).toEqual([]);
    expect(serviceTrainIds(pkg, offer("2"))).toEqual([]);
    expect(timetable({ ...pkg, trafficDay: undefined }, offer("1"))).toEqual([]);
    expect(timetable(null, offer("1"))).toEqual([]);
  });

  it("uses the matching paper only and leaves unreadable times flagged", () => {
    const paper = paperService({ train_number: "2231" });
    const duty = offer("24", { service: paper.service, trains: ["2231"] });
    expect(timetable(pkg, duty)).toEqual([]);
    expect(timetable(pkg, duty, { ...paper, service: { kind: "paper", id: "other" } })).toEqual([]);
    const html = renderToStaticMarkup(<Tidtabell pkg={null} offer={duty} paper={paper} text={TEXT.sv} />);
    expect(html).toContain(TEXT.sv.unreadableTime);
    expect(html).toContain("Koppla loket.");
    expect(html).not.toContain("23:55");
  });

  it("reserves the measured width for long names even on the first and last column", () => {
    const plan = { ...pkg, trains: pkg.trains?.slice(0, 1), sections: [] };
    const drawn = topologyOf(plan, offer("1"), new Map([["3", 180], ["0", 164], ["1", 152]]));
    const row = drawn!.places.slice().sort((a,b) => a.x - b.x);
    expect(row[0]!.x).toBeGreaterThanOrEqual(76);
    expect(drawn!.width - row.at(-1)!.x).toBeGreaterThanOrEqual(76);
    expect(row[1]!.x - row[0]!.x).toBeGreaterThanOrEqual(158);
  });
});
