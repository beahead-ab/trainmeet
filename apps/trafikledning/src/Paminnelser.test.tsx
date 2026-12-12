import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import provbanan from "../../../contracts/examples/provbanan.meet.json";
import type { Now, Package } from "./api";
import { NuPage } from "./Nu";

const request = {
  clearance_id: "one", train_number: "41", from_place: "nby", to_place: "asn",
  section: "s-nby-asn", status: "waiting", requested_at: "14:20", reminders: 1,
};
const other = { ...request, clearance_id: "two", train_number: "42", section: "other", from_place: "asn", to_place: "mla", reminders: 2 };

function show(clearances: (typeof request)[], admin = true) {
  const pkg = { ...provbanan, sections: provbanan.sections.map((s) => ({ ...s, source_ids: { planning_json: "B" } })) } as unknown as Package;
  const now = {
    meet_id: "provbanan", version: 1, name: "Provbanan", traffic_day: "sat", game_day: 2,
    clock: { time: "14:32", seconds: 52320, speed: 4, running: true },
    places: pkg.places.map((p) => ({ place: p.id, name: p.name, code: p.code })),
    clearances,
    legs: clearances.map((c) => ({ ...c, train: c.train_number, leg: c.clearance_id, state: "requested" })),
  } as unknown as Now;
  return renderToStaticMarkup(<NuPage admin={admin} now={now} pkg={pkg} clients={[]} choices={[]} asked={null} automation={null} />);
}

describe("Påminnelser i Nu (H39, DRIFT-33)", () => {
  it("uses real reminder intervals, not twelve model minutes at 4×", () => {
    const html = show([request, other]);
    expect(html).toContain("minst 3 min");
    expect(html).toContain("minst 6 min");
    expect(html).toContain("≥3 min");
    expect(html).not.toContain("12 min");
    expect(html).toContain('aria-label="Visa sträcka B för tåg 41"');
    expect(html).toContain('id="nu-section-s-nby-asn"');
    expect(html).toContain('id="nu-case-two"');
    expect(html.indexOf("Påminnelser")).toBeLessThan(html.indexOf("Banan just nu"));
  });

  it("keeps a read-only target without exposing the map and drops answered requests", () => {
    const html = show([request, { ...other, status: "approved" }], false);
    expect(html.match(/class="paminnelse"/g)).toHaveLength(1);
    expect(html).toContain('id="nu-case-one"');
    expect(html).not.toContain("Visa sträcka B");
    expect(html).not.toContain("Banan just nu");
    expect(show([{ ...request, reminders: 0 }])).not.toContain("Påminnelser");
    expect(show([])).not.toContain("Påminnelser");
  });
});
