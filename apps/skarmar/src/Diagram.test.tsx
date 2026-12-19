import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Package as HubPackage } from "@trainmeet/hubben";
import type { Package, ScreenPicture } from "./api";
import { DiagramView, mainLine } from "./Diagram";
import { nameRows } from "./Platsnamn";
import plan from "../../../contracts/examples/provbanan.meet.json";

function diagram(seconds: number, days: string[], state: string, from = "06:00", via = "06:08", to = "06:18", elapsed = 0) {
  const calls = [
    { id: "n", place: "nby", departure: from },
    { id: "a", place: "asn", arrival: via, departure: via },
    { id: "m", place: "mla", arrival: to },
  ];
  const train = { id: "test", number: "815", days, calls };
  const display = { graph_pages: [{ id: "main", name: "Huvudlinjen", places: calls.map((c) => c.place) }] };
  const pkg = { ...plan, trains: [train], display } as unknown as Package;
  const legs = [{ leg: "n", train: train.id, state }, { leg: "a", train: train.id, state: "requested" }];
  const picture = { view: "graph", clock: { seconds, running: elapsed > 0, speed: 4 }, now: { traffic_day: "mon", legs } } as unknown as ScreenPicture;
  return renderToStaticMarkup(<DiagramView picture={picture} pkg={pkg} fetchedAt={0} now={elapsed} />);
}

describe("the screen's moving timetable", () => {
  it("counts traffic via an omitted halt but not trains that took another branch", () => {
    // Both trains visit Norrby and Sjövik, but neither takes the direct link.
    const shortcut = { id: "direct", name: "Genvägen", places: ["nby", "sjv"] };
    const route = { id: "via", name: "Via Lövhult", places: ["asn", "mla"] };
    const sections = [...plan.sections, {
      id: "gen", place_a: "nby", place_b: "sjv", parts: [{ from_place: "nby", to_place: "sjv" }],
    }];
    const picture = { view: "graph", clock: { seconds: 22320, running: false }, now: { traffic_day: "mon", legs: [] } } as unknown as ScreenPicture;
    for (const graph_pages of [[shortcut, route], [route, shortcut]]) {
      const pkg = { ...plan, trains: plan.trains.slice(0, 2), sections, display: { graph_pages } } as unknown as Package;
      const html = renderToStaticMarkup(<DiagramView picture={picture} pkg={pkg} fetchedAt={0} now={0} />);
      expect(html).toContain("Tågdiagram · Via Lövhult");
      expect(html).toContain("Dubbelspår Åsen–Mellanå");
      expect(html.match(/class="tag planerat"/g)).toHaveLength(2);
    }
  });

  it("does not let an untimed call break a tie between two sheets", () => {
    const graph_pages = [
      { id: "n", name: "Norrby", places: ["nby", "asn"] },
      { id: "s", name: "Sjövik", places: ["mla", "sjv"] },
    ];
    const manual = { id: "tmp", number: "55", days: ["mon"], manual: true, calls: [
      { id: "n", place: "nby" }, { id: "a", place: "asn", arrival: "06:18" },
    ] };
    const trains = [manual, plan.trains[0]];
    const pkg = { ...plan, trains, display: { graph_pages } } as unknown as HubPackage;
    // Each line has one timed run. Keep the first sheet for a tie.
    expect(mainLine(pkg)?.id).toBe("n");
    graph_pages.reverse();
    expect(mainLine(pkg)?.id).toBe("s");
  });

  it("separates crowded station names while their train paths keep the distances in the plan", () => {
    const places = ["nby", "asn", "lvh", "mla", "sjv"];
    const display = { graph_pages: [{ id: "trangt", name: "Linjen", places, distances: [0, 8, 8.5, 9, 37.5] }] };
    const pkg = { ...plan, display, places: plan.places.map(p =>
      p.id === "asn" ? { ...p, name: "Värnamo godsbangård" } : p) } as unknown as Package;
    const picture = { view: "graph", clock: { seconds: 22320, running: false }, now: { traffic_day: "mon", legs: [] } } as unknown as ScreenPicture;
    const html = renderToStaticMarkup(<DiagramView picture={picture} pkg={pkg} fetchedAt={0} now={0} />);
    expect(html).toContain("Värnamo godsbangård, Lövhult, Mellanå");
    const plotted = [...html.matchAll(/class="platslinje"[^>]*><line [^>]*y1="([^"]+)"/g)];
    expect(plotted.map(m => Math.round(Number(m[1])))).toEqual([50, 210, 220, 230, 800]);
    const labels = [...html.matchAll(/<text [^>]* y="([^"]+)" text-anchor="end"/g)].map(m => Number(m[1]));
    expect(labels).toHaveLength(places.length);
    expect(labels[2]! - labels[1]!).toBeGreaterThanOrEqual(36);
    expect(labels[3]! - labels[2]!).toBeGreaterThanOrEqual(24);
    expect(html).toContain(">Värnamo</tspan>");
    expect(html).toContain(">godsbangård</tspan>");
    expect(html).toContain('class="namnledare"');
    expect(html).toContain('class="hallplatsnamn" aria-label="Lövhult"');
    expect(html).toContain('data-hallplats="true"');
  });

  it("keeps dense rows inside the margin, including at the ends and at equal distances", () => {
    for (const count of [2, 9, 22, 34]) {
      const places = Array.from({ length: count }, (_, i) => ({
        place: String(i), name: i % 2 ? "Östby" : "Västerby industriområde", y: i < count / 2 ? 50 : 800,
      }));
      const labels = [...nameRows(places, 860).values()];
      let end = 0;
      for (const [i, { place, y, step, at, words }] of labels.entries()) {
        expect(place).toBe(places[i]!.place);
        expect(y).toBe(places[i]!.y);
        expect(words.join(" ")).toBe(places[i]!.name);
        expect(at - step * words.length / 2).toBeGreaterThan(end);
        end = at + step * words.length / 2;
      }
      expect(end).toBeLessThan(860);
    }
    const separate = [{ place: "a", name: "Syd", y: 50 }, { place: "b", name: "Nord", y: 800 }];
    expect([...nameRows(separate, 860).values()].map(r => r.at)).toEqual([50, 800]);
  });

  it("distinguishes trains on this line from those that only share a station", () => {
    const current = (places: string[], section: string, otherState = "on_the_way") => {
      const display = { graph_pages: [{ id: "p", name: "Banan", places }] };
      const pkg = { ...plan, display } as unknown as Package;
      const legs = [
        { leg: "a", train: "101", state: "on_the_way", section },
        { leg: "b", train: "102", state: otherState, section: "s-mla-sjv" },
        { leg: "c", train: "115", state: "arrived", section: "s-mla-sjv" },
      ];
      const picture = { view: "graph", clock: { seconds: 21900, running: false }, now: { traffic_day: "mon", legs } } as unknown as ScreenPicture;
      return renderToStaticMarkup(<DiagramView picture={picture} pkg={pkg} fetchedAt={0} now={0} />);
    };
    const line = ["nby", "asn", "lvh", "mla"];
    expect(current(line, "s-asn-mla")).toContain("1 tåg på visad linje · 1 på övriga sträckor");
    expect(current(["mla", "asn"], "s-nby-asn")).toContain("0 tåg på visad linje · 2 på övriga sträckor");
    expect(current(["mla", "lvh"], "s-asn-mla")).toContain("1 tåg på visad linje · 1 på övriga sträckor");
    expect(current([...line, "sjv"], "s-nby-asn")).toContain("2 tåg på linjen ·");
    for (const waiting of ["planned", "requested", "cleared", "arrived"]) {
      expect(current(line, "s-asn-mla", waiting)).toContain("1 tåg på linjen ·");
    }
  });

  it.each([["asn", "mla"], ["mla", "asn"]])("keeps 101 on the sheet %s–%s without a row for Lövhult", (from, to) => {
    const display = { graph_pages: [{ id: "p", name: "Banan", places: [from, to] }] };
    const pkg = { ...plan, display, trains: plan.trains.slice(0, 2) } as unknown as Package;
    const legs = [{ train: "t101", leg: "t101-asn", section: "s-asn-mla", state: "on_the_way" }];
    const picture = { view: "graph", clock: { seconds: 22320, running: false }, now: { traffic_day: "mon", legs } } as unknown as ScreenPicture;
    const html = renderToStaticMarkup(<DiagramView picture={picture} pkg={pkg} fetchedAt={0} now={0} />);
    expect(html).toContain('class="tag kort"');
    expect(html.match(/class="tag planerat"/g)).toHaveLength(2);
    expect(html).toContain('class="tagnr kort">101<');
    expect(html).toContain('class="tagnr">102<');
    expect(html).toContain("1 tåg på linjen · 1 planerat inom tre timmar");
    expect(html).not.toContain("Lövhult");
  });

  it("shades both halves of a double track through a halt, also in reverse", () => {
    const render = (places: string[], sections = plan.sections) => {
      const display = { graph_pages: [{ id: "p", name: "Banan", places, distances: places.map((_, i) => i) }] };
      const pkg = { ...plan, sections, display } as unknown as Package;
      const picture = { view: "graph", clock: { seconds: 21600, running: false }, now: { traffic_day: "mon", legs: [] } } as unknown as ScreenPicture;
      return renderToStaticMarkup(<DiagramView picture={picture} pkg={pkg} fetchedAt={0} now={0} />);
    };
    const line = ["nby", "asn", "lvh", "mla", "sjv"];
    const out = render(line);
    expect(out).toContain("Dubbelspår Åsen–Mellanå");
    expect(out.match(/class="dubbel-bana"/g)).toHaveLength(1);
    expect(out).toContain('y="237.5" width="1700" height="375"');
    expect(render([...line].reverse())).toContain("Dubbelspår Mellanå–Åsen");
    expect(render(["asn", "mla"])).toContain("Dubbelspår Åsen–Mellanå");
    expect(render(["nby", "asn", "lvh"])).toContain("Dubbelspår Åsen–Lövhult");
    expect(render(["nby", "asn", "sjv", "mla"])).not.toContain("dubbel-bana");
    expect(render(line, plan.sections.filter(s => s.tracks !== "double"))).not.toContain("dubbelspår");
  });

  it.each(["requested", "cleared", "planned"])("keeps %s grey even after scheduled departure", (state) => {
    const html = diagram(6 * 3600 + 720, ["mon"], state);
    expect(html).toContain('class="tagnr">815<');
    expect(html).not.toContain('class="tag kort"');
  });

  it("only marks the completed leg when the next is still waiting", () => {
    const html = diagram(6 * 3600 + 720, ["mon"], "arrived");
    expect(html).toContain('class="tagnr kort">815<');
    expect(html.match(/class="tag kort"/g)).toHaveLength(1);
  });

  it("does not round the clock up or copy today's morning trains into tomorrow", () => {
    const end = 24 * 3600 - 1;
    const early = (days: string[]) => diagram(end, days, "planned", "00:05", "00:10", "00:15");
    expect(early(["mon"])).toContain('class="nu-text">23:59<');
    expect(early(["mon"])).not.toContain('class="tagnr"');
    expect(early(["tue"])).toContain('class="tagnr">815<');
    expect(diagram(0, ["mon"], "planned")).toContain('class="nu-text">00:00<');
    expect(diagram(30, ["mon"], "planned")).toContain('class="nu-text">00:00<');
    expect(diagram(60, ["mon"], "planned")).toContain('class="nu-text">00:01<');
  });

  it("keeps Monday's night train blue after midnight until the game day changes", () => {
    const at = (seconds: number) => diagram(seconds, ["mon"], "on_the_way", "23:50", "00:10", "00:30");
    for (const seconds of [86399, 86400, 86401, 86700]) {
      const text = at(seconds);
      expect(text.match(/class="tag planerat"/g)).toHaveLength(1);
      expect(text.match(/class="tag kort"/g)).toHaveLength(1);
      expect(text).toContain('class="tagnr kort">815<');
    }
    expect(at(86700)).toContain('class="nu-text">00:05<');
  });

  it("shows Tuesday's morning plan after 24:00 without applying Monday's departure to it", () => {
    const at = (days: string[]) => diagram(86700, days, "arrived", "00:01", "00:20", "00:30");
    expect(at(["mon"])).not.toContain('class="tag planerat"');
    expect(at(["tue"])).toContain('class="tagnr">815<');
    expect(at(["mon", "tue"])).not.toContain('class="tag kort"');
  });

  it("crosses midnight between pictures and clears the blue trace only on a new day", () => {
    const at = (elapsed: number) => diagram(86399, ["mon"], "on_the_way", "23:55", "00:03", "00:14", elapsed);
    expect(at(249)).toContain('class="nu-text">23:59<');
    expect(at(250)).toContain('class="nu-text">00:00<');
    expect(at(250)).toContain('class="tagnr kort">815<');
    // After Starta ny dag, the previous day's run is timetable information.
    const yesterday = diagram(60, ["sun", "mon"], "on_the_way", "23:55", "00:03", "00:14");
    expect(yesterday).toContain('class="tagnr">815<');
    expect(yesterday).not.toContain('class="tag kort"');
  });

  it("includes the previous day and draws a train crossing midnight just once", () => {
    const previous = (days: string[]) => diagram(300, days, "planned", "23:40", "23:45", "23:50");
    expect(previous(["mon"])).not.toContain('class="tagnr"');
    expect(previous(["sun"])).toContain('class="tagnr">815<');
    const before = diagram(86300, ["mon"], "on_the_way", "23:50", "00:00", "00:10");
    const after = diagram(300, ["sun"], "planned", "23:50", "00:00", "00:10");
    for (const html of [before, after]) expect(html.match(/class="tag planerat"/g)).toHaveLength(1);
  });
});
