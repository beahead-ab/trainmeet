import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Package, ScreenPicture } from "./api";
import { DiagramView } from "./Diagram";
import plan from "../../../contracts/examples/provbanan.meet.json";

function diagram(seconds: number, days: string[], state: string, from = "06:00", via = "06:08", to = "06:18") {
  const calls = [
    { id: "n", place: "nby", departure: from },
    { id: "a", place: "asn", arrival: via, departure: via },
    { id: "m", place: "mla", arrival: to },
  ];
  const train = { id: "test", number: "815", days, calls };
  const display = { graph_pages: [{ id: "main", name: "Huvudlinjen", places: calls.map((c) => c.place) }] };
  const pkg = { ...plan, trains: [train], display } as unknown as Package;
  const legs = [{ leg: "n", train: train.id, state }, { leg: "a", train: train.id, state: "requested" }];
  const picture = { view: "graph", clock: { seconds, running: false }, now: { traffic_day: "mon", legs } } as unknown as ScreenPicture;
  return renderToStaticMarkup(<DiagramView picture={picture} pkg={pkg} fetchedAt={0} now={0} />);
}

describe("the screen's moving timetable", () => {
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

  it("includes the previous day and draws a train crossing midnight just once", () => {
    const previous = (days: string[]) => diagram(300, days, "planned", "23:40", "23:45", "23:50");
    expect(previous(["mon"])).not.toContain('class="tagnr"');
    expect(previous(["sun"])).toContain('class="tagnr">815<');
    const before = diagram(86300, ["mon"], "on_the_way", "23:50", "00:00", "00:10");
    const after = diagram(300, ["sun"], "planned", "23:50", "00:00", "00:10");
    for (const html of [before, after]) expect(html.match(/class="tag planerat"/g)).toHaveLength(1);
  });
});
