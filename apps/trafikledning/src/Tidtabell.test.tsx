import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Leg, Now, Package } from "@trainmeet/hubben";
import example from "../../../contracts/examples/provbanan.meet.json";
import { dayTrains, selectTrains, Tidtabell } from "./Tidtabell";

const pkg = example as unknown as Package;
const [first, second] = pkg.trains!;
const night = {
  ...first!, id: "night", number: "116", operator: "SJ", train_type: "X",
  calls: [
    { id: "a", place: "nby", departure: "23:45" },
    { id: "b", place: "asn", arrival: "23:58", departure: "00:03" },
    { id: "c", place: "lvh", arrival: "00:07", stops: false },
    { id: "d", place: "mla", arrival: "00:10", day_offset: 1 },
  ],
};
const extra = {
  ...second!, number: "116", operator: "DSB", train_type: "IC", manual: true,
  calls: [{ id: "e", place: "sjv" }],
};
const plan = { ...pkg, trains: [night, extra, { ...first!, days: ["tue"] }] } as Package;
const legs = [
  { leg: "b", train: "night", train_number: "116", from_place: "asn", to_place: "mla", state: "on_the_way" },
  { leg: "a", train: "night", train_number: "116", from_place: "nby", to_place: "asn", state: "arrived" },
] as Leg[];
const now = { traffic_day: "mon", legs, clock: { seconds: 86700 } } as Now;

describe("Deltagarnas tidtabell (DELT-15, DELT-16)", () => {
  it("uses Drift's weekday and finds the halt between two stations", () => {
    const rows = dayTrains(plan, "mon");
    expect(rows.map(row => row.number)).toEqual(["116", "116"]);
    expect(dayTrains(plan, "tue").map(row => row.number)).toEqual(["101"]);
    expect(dayTrains(plan, "wed")).toEqual([]);
    const name = plan.places.find(place => place.id === "lvh")!.name;
    const found = selectTrains(rows, now, "  " + name.toUpperCase() + "  ", false);
    expect(found.shown.map(row => row.id)).toEqual(["night"]);
    expect(selectTrains(rows, now, "Åsen", false).shown.map(row => row.id)).toEqual(["night"]);
    expect(selectTrains(rows, now, "116", false).shown).toHaveLength(2);
    expect(selectTrains(rows, now, "sjöv", false).shown.map(row => row.id)).toEqual([extra.id]);
    expect(selectTrains(rows, now, "17", false).shown).toEqual([]);
  });

  it("keeps the two trains separate, preserves the day change and never invents a time", () => {
    const { shown } = selectTrains(dayTrains(plan, "mon"), now, "", false);
    expect(shown[0]?.state).toBe("on_the_way");
    expect(shown[0]?.visits.map(v => [v.arrival, v.departure])).toEqual([
      [null, 1425], [1438, 1443], [1447, null], [1450, null],
    ]);
    expect(shown[1]?.state).toBeNull();
    expect(shown[1]?.visits[0]?.arrival).toBeNull();
    expect(shown[1]?.visits[0]?.departure).toBeNull();
  });

  it("sorts the results by time at the station, including visits after midnight", () => {
    const later = { ...night, id: "slow", number: "4", calls: [
      { id: "f", place: "nby", departure: "20:05" },
      { id: "g", place: "asn", arrival: "00:01" },
    ] };
    const rows = dayTrains({ ...plan, trains: [...plan.trains!, later] } as Package, "mon");
    expect(rows.map(row => row.number)).toEqual(["4", "116", "116"]);
    expect(selectTrains(rows, now, "åsen", false).shown.map(row => row.number)).toEqual(["116", "4"]);
  });

  it("shows the nearest four, the last four after the day ends, and all when searching", () => {
    const rows = dayTrains(pkg, "mon");
    const get = (time: number, query = "", all = false) =>
      selectTrains(rows, { ...now, legs: [], clock: { ...now.clock, seconds: time * 60 } }, query, all).shown.map(row => row.number);
    expect(get(360)).toEqual(["101", "102", "4501", "103"]);
    expect(get(395)).toEqual(["4501", "103", "104", "4502"]);
    expect(get(932)).toEqual(["105", "106", "107", "108"]);
    expect(get(932, "1")).toHaveLength(9);
    expect(get(932, "", true)).toHaveLength(10);
  });

  it("keeps a late train visible and skips a confirmed early arrival in the short list", () => {
    const rows = dayTrains(pkg, "mon");
    const updates = [
      { train: "t101", leg: "t101-mla", state: "on_the_way", to_place: "sjv" },
      { train: "t4501", leg: "t4501-mla", state: "arrived", to_place: "sjv" },
    ] as Leg[];
    const found = selectTrains(rows, { ...now, legs: updates, clock: { ...now.clock, seconds: 6.75 * 3600 } }, "", false);
    expect(found.shown.map(row => row.number)).toEqual(["101", "103", "104", "4502"]);
  });

  it("separates observed state from planned times and hides state on loss of contact", () => {
    const view = (stale: boolean) => renderToStaticMarkup(<Tidtabell pkg={plan} now={now} language="en" stale={stale} />);
    expect(view(false)).toContain("On the line");
    expect(view(true)).not.toContain("On the line");
    expect(view(true)).toContain("Planned times");
    expect(view(false)).toContain("SJ X");
    expect(view(false)).toContain("DSB IC");
    expect(view(false)).not.toContain("00:00");
  });
});
