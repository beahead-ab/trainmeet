import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Draft } from "./api";
import { DataPage } from "./Data.tsx";
import { Facts } from "./data";
import { byCause, causeText, FragaKort, questionFacts, questionPlaces, Varifran } from "./Fragor";

// Frågorna i Data › Kontroll (IMPORT-02): grouped by their cause, with where each alternative
// comes from: the file, and the page and row in it, with the file to open.

const draft = {
  meet: { id: "varnamo", name: "Värnamo Moduldagar", clearance_mode: "requested" },
  package: {
    places: [
      { id: "nby", code: "Nby", name: "Norrby", kind: "manned", tracks: [] },
      { id: "sjv", code: "Sjv", name: "Sjövik", kind: "manned", tracks: [] },
    ],
    sections: [{ id: "s1", place_a: "nby", place_b: "sjv", tracks: "single", parts: [] }],
    trains: [], duties: [], turns: [], shunting: [],
  },
  facts: [
    { ref: "train_type:RX", certainty: "unsure", origins: [{ source: "listor", at: "Nby.pdf, sida 2, rad 7" }], note: null },
    { ref: "place:nby.station", certainty: "sure", origins: [{ source: "utsida", at: "Stationen" }], note: null },
  ],
  sources: [
    { id: "json", kind: "planning_json", filename: "varnamo.json", size: 20480, level: 4, added: "2026-11-14T08:00:00Z" },
    { id: "listor", kind: "station_lists", filename: "Stationslistor.zip", size: 2048, level: 2, added: "2026-11-14T08:00:00Z" },
    { id: "utsida", kind: "station_outside", filename: "Norrby.json", size: 2048, level: 1, added: "2026-11-14T08:00:00Z" },
  ],
  questions: [
    { id: "q1", cause: "train_type", message: "Vad kör tågslaget RX?", refs: ["train_type:RX"], answer: null,
      alternatives: [{ value: "passengers", label: "Resande", origins: [{ source: "json", at: "TrainCategories Id 4" }] }, { value: "goods", label: "Gods", origins: [{ source: "listor", at: "Nby.pdf, sida 2, rad 7" }] }] },
    { id: "q2", cause: "station_track", message: "Vilket spår är planens spår 2 i Norrby?", refs: ["place:nby.station"], answer: null, alternatives: [{ value: "t2", label: "2a" }] },
    { id: "q3", cause: "train_type", message: "Vad kör tågslaget GM?", refs: ["train_type:GM"], answer: null, alternatives: [] },
    { id: "q4", cause: "cad_tracks", message: "Dubbelspår?", refs: ["section:s1"], answer: null, alternatives: [] },
  ],
  rulebook: { train_types: [] },
} as unknown as Draft;
const questions = draft.questions!;
const facts = new Facts(draft.facts ?? [], draft.package);

describe("Frågorna grupperade per orsak (IMPORT-02)", () => {
  it("keeps the questions of one cause together, in the order they came", () => {
    expect(byCause(questions).map(q => q.id)).toEqual(["q1", "q3", "q2", "q4"]);
  });

  it("puts a heading with the cause and how many over each group in Kontroll, after the check's findings", () => {
    const findings = [{ id: "f1", code: "x", severity: "conflict" as const, message: "Krock", refs: [] }];
    const html = renderToStaticMarkup(<DataPage admin meet="varnamo" draft={draft} findings={findings} versions={[]} initialBlocks={["check"]} />);
    const order = ["Trafikkontrollen · 1 fynd", "Krock", "Tågslag · 2 frågor", "tågslaget RX", "tågslaget GM", "Spår i stationen · 1 fråga", "planens spår 2", "Antal spår · 1 fråga", "Dubbelspår?"].map(text => html.indexOf(text));
    expect(order.every(at => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html.match(/<th colSpan="4" scope="rowgroup"/gi)).toHaveLength(4);
  });

  it("filters a question by the places it is about", () => {
    expect(questions.map(q => questionPlaces(q, draft.package!))).toEqual([[], ["nby"], [], ["nby", "sjv"]]);
  });

  it("knows the visit two station lists disagree about, and its place (IMPORT-16)", () => {
    const pkg = { ...draft.package!, trains: [{ id: "lt-7", number: "7", days: ["mon"], calls: [{ id: "lt-7.1", place: "sjv", stops: true }] }] } as unknown as NonNullable<Draft["package"]>;
    const asked = { ...questions[0]!, id: "list-lt-7.1", cause: "list_row", refs: ["call:lt-7.1"] };
    expect(questionPlaces(asked, pkg)).toEqual(["sjv"]);
    expect(causeText("list_row")).toBe("Stationslistor som säger olika");
  });

  it("shows each alternative with the file, the page and the row, and a link to the file for the planner", () => {
    const card = (admin: boolean) => renderToStaticMarkup(<FragaKort question={questions[0]!} admin={admin} saving={false} meet="varnamo" sources={draft.sources} onAnswer={() => undefined} />);
    const html = card(true);
    expect(html).toContain("Tågslag");
    expect(html).toContain("Vad kör tågslaget RX?");
    expect(html).toContain('href="/api/planering/1/meets/varnamo/sources/json"');
    expect(html).toContain(">varnamo.json</a> · TrainCategories Id 4");
    expect(html).toContain(">Stationslistor.zip</a> · Nby.pdf, sida 2, rad 7");
    // A reader sees where it comes from; the file itself is only for the administrator.
    const reader = card(false);
    expect(reader).toContain("varnamo.json · TrainCategories Id 4");
    expect(reader).not.toContain("href=");
    expect(reader).not.toContain("<button");
  });

  it("says where what the question is about comes from, with the file", () => {
    const html = renderToStaticMarkup(<Varifran items={questionFacts(questions[0]!, facts)} base="finding:q1" admin meet="varnamo" sources={draft.sources} />);
    expect(html).toContain("Varifrån");
    expect(questionFacts(questions[1]!, facts).map(fact => fact.ref)).toEqual(["place:nby.station"]);
    expect(html).toContain(">Stationslistor.zip</a> · Nby.pdf, sida 2, rad 7");
  });
});
