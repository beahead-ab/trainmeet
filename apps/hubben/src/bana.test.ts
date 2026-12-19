import { describe, expect, it } from "vitest";
import type { Now } from "./api";
import type { Package } from "./andringar";
import provbanan from "../../../contracts/examples/provbanan.meet.json";
import { between, drawing, gridOf, summary, trafficOf, type Leg } from "./bana";
import { ENGLISH, nextHappenings, numbers } from "./happenings";

// Banöversikten (SKARM-21, H47) on Provbanan: Norrby – Åsen – (Lövhult) – Mellanå – Sjövik.

const pkg = provbanan as unknown as Package;

const leg = (train: string, from: string, to: string, state: Leg["state"], departure: string, arrival: string, track: string | null = "1"): Leg =>
  ({ leg: `${train}-${from}`, train, train_number: train.slice(1), section: ["nby", "asn"].includes(from) && ["nby", "asn"].includes(to) ? "s-nby-asn" : "s-mla-sjv", from_place: from, to_place: to, departure, arrival, state, clearance_id: state === "requested" ? "c1" : null, track }) as Leg;

const now = (legs: Leg[], time = "07:00") => ({ clock: { time }, legs, clearances: [{ clearance_id: "c1", requested_at: "06:57", reminders: 1 }] }) as unknown as Now;

describe("Banöversikten (SKARM-21, H47)", () => {
  it("lays the places that clear out along the line, with the halts left to the sections", () => {
    const drawn = drawing(pkg);
    const order = [...drawn.boxes.values()].sort((a, b) => a.x - b.x).map((box) => box.place.id);
    expect(order).toEqual(["nby", "asn", "mla", "sjv"]);
    expect(new Set([...drawn.boxes.values()].map((box) => box.y)).size).toBe(1);
    expect(drawn.links.map((link) => link.section?.id)).toEqual(["s-nby-asn", "s-asn-mla", "s-mla-sjv"]);
    expect(drawn.boxes.get("asn")?.tracks).toEqual(["1", "2", "3"]);
  });

  it("hangs a branch below where it leaves", () => {
    const grid = gridOf(["a", "b", "c", "d"], [
      { a: "a", b: "b", section: null },
      { a: "b", b: "c", section: null },
      { a: "b", b: "d", section: null },
    ]);
    expect(grid.get("a")?.[1]).toBe(0);
    expect(grid.get("b")?.[1]).toBe(0);
    expect(new Set([grid.get("c")?.[1], grid.get("d")?.[1]])).toEqual(new Set([0, 1]));
  });

  it("fits each number and halt only where needed, also in reverse and after a line break", () => {
    const [first, middle, last] = pkg.sections!;
    const three = { ...middle!, place_a: "mla", place_b: "asn",
      parts: ["mla", "lvh", "extra"].map((from_place, i) => ({
        id: "p" + i, from_place, to_place: ["lvh", "extra", "asn"][i]!,
      })) };
    const longer = { ...pkg, sections: [first!, three, last!] };
    const gaps = (line: Package) => {
      const { boxes } = drawing(line);
      return [["nby", "asn"], ["asn", "mla"], ["mla", "sjv"]].map(([a, b]) =>
        boxes.get(b!)!.x - boxes.get(a!)!.x - boxes.get(a!)!.w);
    };
    expect(gaps(pkg)).toEqual([120, 196, 120]);
    expect(gaps(longer)).toEqual([120, 294, 120]);
    const folded = drawing(longer, 2).boxes;
    expect(folded.get("mla")!.x).toEqual(folded.get("nby")!.x);
    expect(folded.get("sjv")!.x).toEqual(folded.get("asn")!.x);
  });

  it("makes room for three fields down a branch without moving a custom map", () => {
    const [first, middle, last] = pkg.sections!;
    const branch = { ...middle!, place_a: "asn", place_b: "end",
      parts: ["asn", "lvh", "extra"].map((from_place, i) => ({
        id: "g" + i, from_place, to_place: ["lvh", "extra", "end"][i]!,
      })) };
    const plan = { ...pkg, places: [...pkg.places, { ...pkg.places[0]!, id: "end" }],
      sections: [first!, { ...middle!, parts: [], id: "direct" }, last!, branch] };
    const { boxes } = drawing(plan);
    const parent = boxes.get("asn")!;
    const child = boxes.get("end")!;
    expect(child.x).toEqual(parent.x);
    expect(child.y - parent.y - parent.h).toBeGreaterThanOrEqual(114);
    const manual = drawing({ ...plan, display: { reference_layout: {
      nby: { x: 0, y: 0 }, asn: { x: 290, y: 0 }, mla: { x: 580, y: 0 },
      sjv: { x: 870, y: 0 }, end: { x: 290, y: 230 },
    } } } as Package);
    expect(manual.boxes.get("end")).toMatchObject({ x: 290, y: 230 });
  });

  it("fits a branch under its own station beside a taller neighbour on a folded line", () => {
    const model = pkg.places.find(p => p.id === "asn")!;
    const station = (id: string, count: number) => ({
      ...model, id, tracks: Array.from({ length: count }, (_, i) => ({ ...model.tracks![0]!, name: String(i + 1) })),
    });
    const places = ["a", "b", "side", "c", "d", "e", "f", "g", "h"].map(id => station(id, id === "c" ? 10 : 2));
    const sections = ["ab", "bc", "cd", "de", "ef", "fg", "gh", "bside"].map(id => ({
      ...pkg.sections![0]!, id, place_a: id[0]!, place_b: id.slice(1), parts: [],
    }));
    const plan = { ...pkg, places, trains: [], sections };
    const { boxes, gaps } = drawing(plan, 2);
    expect([...boxes.keys()]).toEqual(places.map(p => p.id));
    const branch = boxes.get("side")!;
    const parent = boxes.get("b")!;
    const neighbour = boxes.get("c")!;
    expect(branch.x).toBe(parent.x);
    expect(branch.y - parent.y - parent.h).toBeGreaterThanOrEqual(76);
    expect(branch.y + branch.h).toBeLessThan(neighbour.y + neighbour.h);
    expect(gaps[0]).toBeGreaterThan(neighbour.y + neighbour.h);
    expect(boxes.get("e")!.y).toBeGreaterThan(gaps[0]!);
  });

  describe("A gap before the last reported arrival (H41, H47)", () => {
    const first = leg("t108", "sjv", "mla", "arrived", "09:05", "09:13", "2");
    const gap = leg("t108", "mla", "asn", "planned", "09:15", "09:24", "2");
    const last = leg("t108", "asn", "nby", "arrived", "09:26", "09:34", "2");
    const end = { ...last, terminus: { arrived_at: "15:16", set_aside: false, stabling_at: "15:21" } };
    const inside = (seen: Now) => trafficOf(pkg, seen).tracks.get("nby")?.get("2");

    it("does not draw a return arrow for an earlier leg still marked planned", () => {
      const read = (time: string) => inside(now([first, gap, last], time));
      expect(read("09:34")).toMatchObject([{ number: "108", state: "ends", toward: null }]);
      expect(read("15:18")).toBeUndefined();
    });

    it("uses the actual final report even if the departure times are out of visit order", () => {
      const seen = now([end, first, gap], "15:18");
      expect(inside(seen)).toMatchObject([{ number: "108", state: "ends", at: "15:16" }]);
      expect(trafficOf(pkg, seen).tracks.has("mla")).toBe(false);
      const gone = { ...end, terminus: { ...end.terminus, set_aside: true, stabling_at: null } };
      expect(trafficOf(pkg, now([first, gap, gone], "15:18")).tracks.size).toBe(0);
    });

    it("does not offer a skipped departure after a clock change or affect another train with the same number", () => {
      const other = { ...gap, train: "extra", leg: "extra-mla" };
      const seen = now([first, gap, last, other], "09:10");
      expect(nextHappenings(seen, new Map()).map(item => item.leg.train)).toEqual(["extra"]);
      const shuffled = now([last, first, gap, other], "09:10");
      expect(nextHappenings(shuffled, new Map(), 4, ENGLISH, pkg).map(item => item.leg.train)).toEqual(["extra"]);
      expect(shuffled.legs).toEqual([last, first, gap, other]);
    });

    it("keeps an open clearance and the train on the line, even with conflicting reports", () => {
      const requested = { ...gap, state: "requested" as const };
      const active = now([first, requested, end], "09:15");
      expect(trafficOf(pkg, active).requested).toEqual([requested]);
      expect(nextHappenings(active, new Map(), 4, ENGLISH, pkg).map(item => item.leg)).toContain(requested);
      const moving = { ...gap, state: "on_the_way" as const };
      expect(trafficOf(pkg, now([first, moving, end])).online).toEqual([moving]);
    });

    it("keeps the real next departure when the missing report was earlier in the run", () => {
      const from = { ...first, state: "planned" as const };
      const atAsen = { ...gap, state: "arrived" as const };
      const future = { ...last, state: "planned" as const };
      const seen = now([from, atAsen, future], "09:24");
      expect(trafficOf(pkg, seen).tracks.get("asn")?.get("2")).toMatchObject([{ number: "108", toward: "nby" }]);
    });
  });

  it("puts each train where the buttons say: start track, section, destination track", () => {
    const traffic = trafficOf(
      pkg,
      now([
        leg("t101", "nby", "asn", "on_the_way", "06:56", "07:04", "2"),
        leg("t102", "sjv", "mla", "requested", "07:01", "07:09"),
        leg("t103", "nby", "asn", "cleared", "07:00", "07:08"),
        leg("t104", "asn", "nby", "arrived", "06:50", "06:58", "2"),
        leg("t105", "nby", "asn", "planned", "07:10", "07:18"),
        leg("t106", "sjv", "mla", "planned", "08:05", "08:13"),
      ]),
    );
    expect(traffic.online.map((l) => l.train)).toEqual(["t101"]);
    expect(traffic.sections.get("s-nby-asn")?.map((s) => [s.train, s.state])).toEqual([
      ["t101", "occupied"],
      ["t103", "cleared"],
    ]);
    expect(traffic.sections.get("s-nby-asn")?.[0]?.progress).toBe(0.5);
    expect(traffic.tracks.get("asn")?.get("2")?.map((t) => [t.number, t.state])).toEqual([["101", "coming"]]);
    expect(traffic.tracks.get("sjv")?.get("2")?.map((t) => t.state)).toEqual(["requested"]);
    expect(traffic.ends.map((l) => l.train)).toEqual(["t104"]);
    expect(traffic.tracks.get("nby")?.get("2")?.map((t) => t.state)).toEqual(["ends"]);
    const atNorrby = [...(traffic.tracks.get("nby")?.values() ?? [])].flat().map((t) => `${t.number}:${t.state}`);
    expect(atNorrby).toEqual(expect.arrayContaining(["103:cleared", "105:here", "104:ends"]));
    expect(atNorrby).not.toContain("106:here");
    expect(summary(traffic)).toBe("1 tåg på linjen · 1 klart, inte avgått · 1 väntar på svar · 1 slutar här");
  });

  it("counts an entry in a fiddle yard with the other stations only while the train is inside (#70, #649)", () => {
    const plan: Package = {
      ...pkg, places: pkg.places.map(p => p.id === "sjv" ? { ...p, kind: "shadow_yard" } : p),
    };
    const count = (state: Leg["state"], time = "07:00") => {
      const traffic = trafficOf(plan, now([leg("t101", "mla", "sjv", state, "06:54", "07:00")], time));
      return [traffic.yards.get("sjv") ?? 0, ...numbers(traffic).map(([n]) => n)];
    };
    // Sjövik, on the line, inside at any station, requested, cleared.
    expect(count("requested")).toEqual([0, 0, 1, 1, 0]);
    expect(count("cleared")).toEqual([0, 0, 1, 0, 1]);
    expect(count("on_the_way", "07:02")).toEqual([0, 1, 0, 0, 0]);
    expect(count("arrived")).toEqual([1, 0, 1, 0, 0]);
    expect(count("arrived", "07:10")).toEqual([1, 0, 1, 0, 0]);
    expect(count("arrived", "07:11")).toEqual([0, 0, 0, 0, 0]);
    const mixed = trafficOf(plan, now([
      leg("t101", "mla", "sjv", "on_the_way", "06:54", "07:00"),
      leg("t102", "sjv", "mla", "cleared", "06:59", "07:05"),
      leg("t103", "sjv", "mla", "planned", "07:15", "07:30"),
      leg("t104", "asn", "nby", "arrived", "06:50", "06:58"),
      leg("t105", "sjv", "mla", "planned", "07:16", "07:31"),
    ]));
    expect(mixed.yards.get("sjv")).toBe(2);
    expect(numbers(mixed).map(([n]) => n)).toEqual([1, 3, 0, 1]);
  });

  it("shows an early or late arrival until the station puts the train away (H41)", () => {
    for (const planned of ["06:30", "07:12"]) {
      const end: Leg = {
        ...leg("t101", "mla", "sjv", "arrived", "06:10", planned, "2"),
        terminus: { arrived_at: "06:55", stabling_at: "07:00", set_aside: false },
      };
      const standing = trafficOf(pkg, now([end]));
      expect(standing.ends).toEqual([end]);
      expect(standing.tracks.get("sjv")?.get("2")?.[0]?.at).toBe("06:55");
      expect(nextHappenings(now([end]), new Map([["sjv", "Sjövik"]]))).toMatchObject([
        { minute: 420, text: "ställs undan i Sjövik, spår 2 släpps", number: "101", note: "nu" },
      ]);
      const gone = now([{ ...end, terminus: { arrived_at: "06:55", stabling_at: null, set_aside: true } }]);
      expect(trafficOf(pkg, gone).ends).toEqual([]);
      expect(trafficOf(pkg, gone).tracks.has("sjv")).toBe(false);
      expect(nextHappenings(gone, new Map())).toEqual([]);
    }
  });

  it.each([1, 0])("keeps 101's departures on their own day (offset %s)", (offset) => {
    const trip = structuredClone(pkg);
    const train = trip.trains!.find(t => t.id === "t101")!;
    const [nby, asn, lvh, mla] = train.calls;
    train.calls = [
      { ...nby!, departure: "23:55" },
      { ...asn!, arrival: "00:03", departure: "00:05", day_offset: offset },
      { ...lvh!, arrival: "00:09", departure: "00:10", day_offset: offset },
      { ...mla!, arrival: "00:14", departure: null, day_offset: offset },
    ];
    const first = leg("t101", "nby", "asn", "planned", "23:55", "00:03");
    const second = leg("t101", "asn", "mla", "planned", "00:05", "00:14");
    const at = (legs: Leg[], time: string, seconds: number) => {
      const seen = now(legs, time);
      seen.clock.seconds = seconds;
      return nextHappenings(seen, new Map(), 4, ENGLISH, trip);
    };
    // The same 00:01 occurs twice before Starta ny dag.
    expect(at([first, second], "00:01", 60)).toEqual([]);
    expect(at([first, second], "23:55", 86100).map(item => item.minute)).toEqual([1435, 5]);
    const out: Leg = { ...first, state: "on_the_way" };
    expect(at([out, second], "00:01", 86460).map(item => item.note)).toEqual(["in 2 min", "in 4 min"]);
    expect(at([out], "00:01", 60)).toEqual([]);
    expect(at([{ ...second, state: "on_the_way" }], "00:01", 60)).toEqual([]);
    // Drift's newer departure overrides a package which no longer matches.
    expect(at([{ ...second, departure: "00:09" }], "00:01", 60)).toMatchObject([{ minute: 9 }]);
  });

  it("does not list the first morning's train again 24 hours later", () => {
    const first = leg("t101", "nby", "asn", "planned", "06:00", "06:08");
    const seen = now([first], "05:55");
    seen.clock.seconds = 86400 + 5 * 3600 + 55 * 60;
    expect(nextHappenings(seen, new Map(), 4, ENGLISH, pkg)).toEqual([]);
    // Also keep working with an older snapshot that only carries TT:MM.
    expect(nextHappenings(now([first], "05:55"), new Map(), 4, ENGLISH, pkg)).toMatchObject([{ minute: 360 }]);
  });

  it("only sets 102 on its start track in the fifteen minutes of its own day", () => {
    const route = structuredClone(pkg);
    const train = route.trains!.find(t => t.id === "t102")!;
    const [sjv, mla] = train.calls;
    train.calls = [
      { ...sjv!, departure: "00:35", day_offset: 1 },
      { ...mla!, arrival: "00:43", departure: null, day_offset: 1 },
    ];
    const first = leg("t102", "sjv", "mla", "planned", "00:35", "00:43");
    const start = (day: number, minute: number, journey = first) => {
      const seen = now([journey], "00:" + minute);
      seen.clock.seconds = day * 86400 + minute * 60;
      return trafficOf(route, seen).tracks.get("sjv")?.get("2");
    };
    expect(start(0, 20)).toBeUndefined();
    expect(start(0, 35)).toBeUndefined();
    expect(start(1, 19)).toBeUndefined();
    expect(start(1, 20)).toMatchObject([{ number: "102", state: "here" }]);
    expect(start(1, 35)).toMatchObject([{ number: "102", state: "here" }]);
    expect(start(1, 36)).toBeUndefined();
    expect(start(2, 20)).toBeUndefined();
    // A real request and a changed departure in Drift still have precedence.
    expect(start(0, 20, { ...first, state: "requested" })).toMatchObject([{ state: "requested" }]);
    expect(start(0, 20, { ...first, departure: "00:30" })).toMatchObject([{ state: "here" }]);
  });

  it("distinguishes a passed stabling time from the current minute after a jump", () => {
    const end: Leg = {
      ...leg("t125", "mla", "sjv", "arrived", "07:43", "07:52"),
      terminus: { arrived_at: "07:52", set_aside: false, stabling_at: "07:57" },
    };
    const at = (time: string) => nextHappenings(now([end], time), new Map());
    expect(at("07:56")).toMatchObject([{ note: "om 1 min" }]);
    expect(at("07:57")).toMatchObject([{ note: "nu" }]);
    expect(at("08:03")).toMatchObject([{ note: "tid passerad" }]);
    expect(at("08:07")).toMatchObject([{ note: "tid passerad" }]);
    expect(at("08:08")).toEqual([]);
  });

  it("shows a past arrival across midnight without displacing a clearance or waiting reply", () => {
    const seen = now([
      leg("t101", "mla", "sjv", "on_the_way", "23:48", "23:57"),
      leg("t102", "nby", "asn", "requested", "23:58", "00:05"),
      leg("t103", "asn", "nby", "cleared", "23:59", "00:06"),
      leg("t104", "sjv", "mla", "planned", "00:01", "00:08"),
    ], "00:03");
    expect(nextHappenings(seen, new Map(), 4, ENGLISH).map(item => item.note))
      .toEqual(["past due", "waiting for an answer", "cleared"]);
  });

  it("respects the station across midnight and keeps the ten minute display window", () => {
    const names = new Map([["nby", "Norrby"]]);
    const end: Leg = {
      ...leg("t102", "asn", "nby", "arrived", "23:43", "23:52", null),
      terminus: { arrived_at: "23:58", set_aside: false, stabling_at: "00:03" },
    };
    expect(nextHappenings(now([end], "23:59"), names, 4, ENGLISH)).toMatchObject([
      { minute: 3, text: "stabled at Norrby", number: "102", note: "in 4 min" },
    ]);
    const manual = { ...end, terminus: { arrived_at: "23:58", set_aside: false, stabling_at: null } };
    expect(nextHappenings(now([manual], "23:59"), names)).toEqual([]);
    expect(trafficOf(pkg, now([manual], "00:08")).ends).toEqual([manual]);
    expect(trafficOf(pkg, now([manual], "00:09")).ends).toEqual([]);
  });

  it("counts minutes the short way round midnight", () => {
    expect(between(23 * 60 + 58, 3)).toBe(5);
    expect(between(5, 23 * 60 + 58)).toBe(-7);
  });
});
