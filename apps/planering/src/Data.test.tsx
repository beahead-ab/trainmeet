import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Draft, ImportPreview } from "./api";
import { Kolumnfilter, matchesColumns } from "./Kolumnfilter";
import { changedFields, changesOf, clockValue, DataPage, shownValue, type Edit } from "./Data.tsx";
import { byStation, days, describePreview, Facts, reportSummary, sourceKind } from "./data";
import { defaultsFrom, defaultsText, describeDefaults, StandardTracks, trainTypes } from "./StandardTracks";
import { Skriv, Underlag } from "./Underlag";
import { TokensUrl } from "@trainmeet/design";
import { describeWeek, Trafikvecka, weekFrom, weekText } from "./Trafikvecka";

const go = () => undefined;
const draft = {
  meet: { id: "varnamo", name: "Värnamo Moduldagar", clearance_mode: "requested" },
  package: {
    places: [
      { id: "nby", code: "Nby", name: "Norrby", kind: "manned", remote_from: null, phone: "101", tracks: [{ name: "1", sort_order: 0 }] },
      { id: "sjv", code: "Sjv", name: "Sjövik", kind: "remote", remote_from: "nby", phone: null, tracks: [] },
    ],
    sections: [{ id: "s1", place_a: "nby", place_b: "sjv", tracks: "single", clearance_mode: null, parts: [{ id: "p1", from_place: "nby", to_place: "sjv" }] }],
    trains: [{ id: "t1", number: "101", train_type: "P", operator: null, days: ["mon", "tue", "wed", "thu", "fri"], calls: [{ id: "c1", place: "nby", departure: "06:00", stops: true }, { id: "c2", place: "sjv", arrival: "06:10", stops: true }] }],
    duties: [],
    turns: [],
    shunting: [],
  },
  facts: [
    { ref: "place:nby", certainty: "sure", origins: [{ source: "src1", at: "places[0]" }], note: null },
    { ref: "place:nby.phone", certainty: "confirmed", origins: [{ source: "planner", at: "Data" }], note: null },
    { ref: "section:s1", certainty: "likely", origins: [{ source: "regelboken", at: "R1" }], note: null },
  ],
  sources: [{ id: "src1", kind: "planning_json", filename: "varnamo.json", size: 20480, level: 4, added: "2026-11-14T08:00:00Z" }],
  questions: [],
  rulebook: { train_types: [] },
  report: { source: "src1", level: 4, places: { manned: 1, remote: 1 }, sections: 1, parts: 1, trains: 1, calls: 2, duties: 0, turns: 0, shunting: 0, notes: [], left_out: [] },
} as unknown as Draft;

const page = (admin: boolean, given: Draft = draft) => renderToStaticMarkup(<DataPage admin={admin} meet="varnamo" draft={given} findings={[]} versions={[]} onTell={go} />);

describe("Data, filters for individual columns (S5)", () => {
  const facts = new Facts(draft.facts ?? [], draft.package);
  const table = {
    key: "sections", label: "Sträckor", rows: [], ref: (row: unknown) => String(row),
    columns: [
      { name: "Från", text: () => "Östra\u00a0gården" },
      { name: "Till", text: () => "Sjövik" },
      { name: "", text: () => "Avgång +1" },
    ],
  };
  it("matches within each column, including the text column, Swedish and non-breaking spaces", () => {
    const show = (fields: Record<string, string>) => matchesColumns(table, "section:s1", fields, facts, draft.sources);
    expect(show({ Från: "  O\u0308STRA  GÅRDEN ", Till: "sjö", Text: "+1", Källa: "REGEL" })).toBe(true);
    expect(show({ Från: "Sjövik" })).toBe(false);
    expect(show({ Till: "Östra", Text: "Avgång" })).toBe(false);
    expect(show({ Text: ".*" })).toBe(false);
  });

  it("matches either source badge but only the certainty actually shown", () => {
    const show = (fields: Record<string, string>) => matchesColumns(table, "place:nby", fields, facts, draft.sources);
    expect(show({ Källa: "PLAN", Säkerhet: "confirmed" })).toBe(true);
    expect(show({ Källa: "JSON" })).toBe(true);
    expect(show({ Källa: "REGEL" })).toBe(false);
    expect(show({ Säkerhet: "sure" })).toBe(false);
    expect(matchesColumns(table, "place:sjv", { Källa: "–", Säkerhet: "–" }, facts, draft.sources)).toBe(true);
  });

  it("names the button by what it shows, also with filters on (WCAG 2.5.3)", () => {
    const html = renderToStaticMarkup(<Kolumnfilter table={table} fields={{ Från: "Nby", Till: "Sjv" }} facts={facts}
      sources={[]} onChange={go}>{null}</Kolumnfilter>);
    expect(html).toContain('aria-label="Kolumnfilter · 2 aktiva för Sträckor"');
    expect(html).toContain("Kolumnfilter<b> · 2</b>");
  });

  it("lets the keyboard scroll a table that has no row to stop at (WCAG 2.1.1)", () => {
    const scroller = (given: Draft) => page(false, given).match(/<div class="rulla"[^>]*>/g);
    const empty = { ...draft, package: { ...draft.package, sections: [] } } as Draft;
    expect(scroller(draft)).toEqual(['<div class="rulla">', '<div class="rulla">']);
    expect(scroller(empty)?.[1]).toBe('<div class="rulla" tabindex="0" role="group" aria-labelledby="block-sections">');
  });

  it("offers the same collapsed filters to the reader and the planner", () => {
    for (const admin of [false, true]) {
      const html = page(admin);
      expect(html).toContain('aria-label="Kolumnfilter för Sträckor"');
      expect(html).toContain('aria-controls="kolumner-places" aria-expanded="false"');
      expect(html).not.toContain('Rensa kolumnfilter');
    }
  });
});

describe("Data (S6, PLAN-37)", () => {
  it("follows the number on the map to the pinned exits at both ends of a section", () => {
    const given = structuredClone(draft);
    const pkg = given.package!;
    const section = pkg.sections![0]!;
    section.source_ids = { planning_json: "C12" };
    for (const place of pkg.places) {
      place.station = {
        station_id: place.id, version: 2, part: null, exit_map: { [section.id]: "x" },
        outside: {
          format: "trainmeet.station-outside/1", station_id: place.id, name: place.name, tracks: [],
          exits: [{ id: "x", side: "left", name: place.id === "nby" ? "Mot sjön" : null },
            { id: "y", side: "right", name: "Annan utfart" }],
        },
      };
    }
    const grid = () => renderToStaticMarkup(<DataPage admin={false} meet="varnamo" draft={given} findings={[]} versions={[]} initialBlocks={["sections"]} />);
    const html = grid();
    expect(html).toContain(">Sträcka<");
    expect(html).toContain(">C12<");
    expect(html).toContain(">Utfarter<");
    expect(html).toContain("Norrby · Mot sjön");
    expect(html).toContain("Sjövik · x");
    expect(html).not.toContain("Annan utfart");
    // Neither a side nor a similar name is a confirmed connection.
    delete section.source_ids;
    section.side_at_a = "left";
    pkg.places[0]!.station!.exit_map = { s1: "missing" };
    pkg.places[1]!.station!.exit_map = {};
    const missing = grid();
    expect(missing).not.toContain("Mot sjön");
    expect(missing).not.toContain("Sjövik · x");
    expect(missing).not.toContain(">s1<");
  });

  it("finds an alias, a station part's parent and the section codes without another block (S5, T7)", () => {
    const given = structuredClone(draft);
    const [station, part] = given.package!.places;
    station!.aliases = ["Norrby C", "Vid älven"];
    part!.part_of = station!.id;
    part!.tracks = [{ name: "11", sort_order: 0 }];
    const grid = (key: string, term: string) => renderToStaticMarkup(
      <DataPage admin={false} meet="varnamo" draft={given} findings={[]} versions={[]} initialBlocks={[key]} initialSearch={term} />,
    );
    const html = grid("places", "VID älv");
    expect(html).toContain(">Norrby<");
    expect(html).not.toContain("block-aliases");
    expect(grid("tracks", "Norrby")).toContain("<b>11</b>");
    expect(grid("sections", "SJv · Sjövik")).not.toContain("Inget som passar filtret.");
  });

  it("shows only the two visits of the selected track conflict, even on the second visit (#314)", () => {
    const given = structuredClone(draft);
    const pkg = given.package!, train = pkg.trains![0]!;
    given.revision = 5;
    train.calls.push({ ...train.calls[0]!, id: "x", arrival: "06:25", departure: "06:28", track: "1" });
    pkg.trains!.push({ ...train, id: "t2", number: "1010", calls: [
      { ...train.calls[0]!, id: "y", arrival: "06:26", departure: "06:29", track: "1" },
      { ...train.calls[1]!, id: "z", arrival: "06:36" },
    ] });
    const show = (revision = "5", id = "sparet", refs = ["nby", "y", "x"]) => renderToStaticMarkup(
      <DataPage admin={false} meet="varnamo" draft={given} initialBlocks={["calls"]} versions={[]}
        initialFinding={{ revision, id }} findings={[{ id: "sparet", code: "track_conflict", severity: "conflict", refs, message: "Samtidigt" }]} />,
    );
    const html = show();
    expect(html).toContain("Samtidigt");
    expect(html).toContain("06:25");
    expect(html).toContain("06:26");
    expect(html).not.toContain("06:00");
    expect(html).not.toContain("06:36");
    for (const other of [show("4"), show("5", "annat"), show("5", "sparet", ["nby", "x"])]) {
      expect(other).not.toContain("06:25");
      expect(other).toContain("Ta bort urvalet");
      expect(other).toContain("Granska fynden i revision 5");
    }
    train.calls.at(-1)!.track = "2";
    expect(show()).not.toContain("06:25");
  });

  it.each(["single_track_conflict", "close_following"])("uses train and section ids for %s, never a partial train number", code => {
    const given = structuredClone(draft);
    given.revision = 4;
    const trains = given.package!.trains!, train = trains[0]!;
    for (const id of ["2", "3"]) trains.push({
      ...train, id: "t" + id, number: "101" + id, calls: train.calls.map(v => ({ ...v, id: v.id + id })),
    });
    const finding = { id: "section", code, severity: "conflict" as const, message: "Sträckan", refs: ["nby", "sjv", "t1", "t3", "s1"],
      line_intervals: [{ day: "fri" as const, start: 360, end: 367 }] };
    train.calls.unshift({ ...train.calls[0]!, id: "earlier:1", departure: "04:50" });
    const show = (ids?: string[]) => renderToStaticMarkup(
      <DataPage admin={false} meet="varnamo" draft={given} initialBlocks={["calls"]} versions={[]}
        initialFinding={{ revision: "4", id: finding.id }} findings={[finding]} lineVisits={ids ? { section: ids } : undefined} />,
    );
    const visits = ["c1", "c2", "c13", "c23"];
    const html = show(visits);
    expect(html).toContain("<b>P 101</b>");
    expect(html).toContain("<b>P 1013</b>");
    expect(html).not.toContain("<b>P 1012</b>");
    expect(html).not.toContain("04:50");
    expect(html.match(/class="markerad"/g)).toHaveLength(4);
    for (const bad of [show(), show(visits.slice(1)), show([...visits, "c22"]), show([...visits, "okänt"])]) {
      expect(bad).toContain("Granska fynden i revision 4");
      expect(bad).not.toContain("<b>P 101</b>");
    }
  });

  it("searches the two neighbouring calls by position, including a second visit (PLAN-25)", () => {
    const given = structuredClone(draft);
    const train = given.package!.trains![0]!;
    train.calls.push({ ...train.calls[0]!, id: "c3", departure: null, arrival: "06:25" });
    const calls = (term: string) => renderToStaticMarkup(
      <DataPage admin={false} meet="varnamo" draft={given} findings={[]} versions={[]} initialBlocks={["calls"]} initialSearch={term} />,
    );
    // Both ends touch Sjövik, but only the first leaves at 06:00 and only the last arrives at 06:25.
    const html = calls("Sjv · Sjövik");
    expect(html).toContain("06:00");
    expect(html).toContain("06:25");
    expect(html).not.toContain("06:10");
    expect(calls("Mån–Fre")).toContain("06:10");
  });

  it("shows the right day at a midnight stop and on the second night", () => {
    const given = structuredClone(draft);
    const train = given.package!.trains![0]!;
    train.calls = [
      { ...train.calls[0]!, departure: "23:40" },
      { ...train.calls[1]!, arrival: "23:55", departure: "00:02" },
      { ...train.calls[1]!, id: "c3", arrival: "00:09" },
      { ...train.calls[1]!, id: "c4", arrival: "00:19", day_offset: 2 },
    ];
    const html = renderToStaticMarkup(<DataPage admin={false} meet="varnamo" draft={given} findings={[]} versions={[]} initialBlocks={["trains", "calls"]} />);
    expect(html).toContain("23:55");
    expect(html).not.toContain("23:55 +1");
    expect(html).toContain("00:02 +1");
    expect(html).toContain("00:09 +1");
    expect(html.match(/00:19 \+2/g)).toHaveLength(2);
    train.calls[0]!.departure = "99:70";
    train.calls[1]!.arrival = "bad";
    const typed = renderToStaticMarkup(<DataPage admin meet="varnamo" draft={given} findings={[]} versions={[]} initialBlocks={["calls"]} />);
    expect(typed).toContain("99:70");
    expect(typed).toContain("bad");
    expect(typed).not.toContain("00:02 +");
    expect(typed).toContain("00:19 +2");
  });

  it("shows everyone the blocks with where each row comes from and how sure it is", () => {
    const html = page(false);
    expect(html).toContain('<button type="button" class="chip" aria-pressed="true"><b>2 </b>Driftplatser</button>');
    expect(html).toContain('<button type="button" class="chip" aria-pressed="false"><b>1 </b>Tåg</button>');
    expect(html).toContain("Norrby");
    expect(html).toContain('<span class="kalla" title="varnamo.json">JSON</span><span class="kalla andrad" title="Ändrat i Planering">PLAN</span>');
    expect(html).toContain('<span class="pill confirmed">bekräftad</span>');
    expect(html).toContain('<span class="kalla regel" title="Regelboken">REGEL</span>');
    expect(html).toContain("Begärd (träffens)");
    expect(html).toContain("Utkast");
    expect(html).not.toContain('id="add-source"');
    expect(html).not.toContain('id="save"');
    expect(html).not.toContain("<select class=\"cell\"");
  });

  it("gives the administrator the fields, undo, redo, Spara and Lägg till underlag", () => {
    const html = page(true);
    expect(html).toContain('id="add-source"');
    expect(html).toContain('id="undo" type="button" class="ikon" title="Ångra" aria-label="Ångra" disabled=""');
    expect(html).toContain('id="save" type="button" class="primar" disabled=""');
    expect(html).toContain('<select class="cell" aria-label="Spår">');
    expect(html).toContain('<select class="cell" aria-label="Klareringsläge">');
  });

  it("distinguishes a missing traffic check from a completed check with no findings (#733)", () => {
    const render = (ready: boolean) => renderToStaticMarkup(
      <DataPage admin={false} meet="varnamo" draft={draft} findings={ready ? [] : null} versions={[]} initialBlocks={["check"]} />,
    );
    expect(render(false)).toContain("Kontroll <b>…</b>");
    expect(render(false)).toContain("Trafikkontroll saknas");
    expect(render(false)).not.toContain("Kontroll <b>0</b>");
    expect(render(true)).not.toContain("Trafikkontroll saknas");
  });

  it("asks for a source first when the meet has none", () => {
    const empty = { ...draft, package: null } as unknown as Draft;
    expect(page(false, empty)).toContain("Inget underlag än");
    expect(page(false, empty)).not.toContain('id="add-first"');
    expect(page(true, empty)).toContain('id="add-first"');
  });

  it("keeps the latest unsaved change and sends them all with Spara", () => {
    const pending: Edit[] = [
      { kind: "place", id: "nby", before: "101", after: "102" },
      { kind: "place", id: "nby", before: "102", after: null },
      { kind: "tracks", id: "s1", before: "single", after: "double" },
      { kind: "section", id: "s1", before: null, after: "direct" },
    ];
    expect(shownValue(pending, "place", "nby", "101")).toBeNull();
    expect(shownValue(pending, "place", "sjv", null)).toBeNull();
    expect(shownValue(pending.slice(0, 1), "place", "nby", "101")).toBe("102");
    expect(changesOf(pending)).toEqual([{ place: "nby", phone: "102" }, { place: "nby", phone: null }, { section: "s1", tracks: "double" }, { section: "s1", clearance_mode: "direct" }]);
    // Koppla station (PLAN-05): the place and the station among the sources, or none.
    expect(changesOf([{ kind: "station", id: "p4", before: null, after: "lekby-tkl" }, { kind: "station", id: "p4", before: "lekby-tkl", after: null }])).toEqual([
      { place: "p4", station: "lekby-tkl" },
      { place: "p4", station: null },
    ]);
  });

  it("sends the grid's changes to calls and trains, and reads times as the planner types them (PLAN-01)", () => {
    const pending: Edit[] = [
      { kind: "departure", id: "c1", before: "06:00", after: "06:05" },
      { kind: "track", id: "c1", before: null, after: "1" },
      { kind: "number", id: "t1", before: "101", after: "111" },
      { kind: "note", id: "t1", before: null, after: "Ånglok" },
      { kind: "days", id: "t1", before: "mon,tue", after: "sat,sun" },
    ];
    expect(changesOf(pending)).toEqual([
      { call: "c1", field: "departure", value: "06:05" },
      { call: "c1", field: "track", value: "1" },
      { train: "t1", field: "number", value: "111" },
      { train: "t1", field: "note", value: "Ånglok" },
      { train: "t1", days: ["sat", "sun"] },
    ]);
    expect(["615", "6.15", "6:15", "0615", "06:15", "x"].map(clockValue)).toEqual(["06:15", "06:15", "06:15", "06:15", "06:15", "x"]);
  });

  it("shows the trains with their note, and every call in order", () => {
    const html = renderToStaticMarkup(<DataPage admin meet="varnamo" draft={draft} findings={[]} versions={[]} initialBlocks={["trains", "calls"]} />);
    expect(html).toContain("<th>Anmärkning</th>");
    expect(html).toContain("<b>P 101</b>");
    expect(html).toContain("Mån–Fre");
    const asked = renderToStaticMarkup(<DataPage admin meet="varnamo" draft={draft} findings={[]} versions={[]} initialBlocks={["calls"]} initialSearch="999" />);
    expect(asked).toContain('value="999"');
    expect(asked).toContain("Inget som passar filtret.");
  });

  it("links a visit and its fields to the whole id, including dots (PLAN-25)", () => {
    const given = structuredClone(draft);
    const calls = given.package!.trains![0]!.calls;
    calls[0]!.id = "v";
    calls[1]!.id = "v.2";
    const origins = (source: string) => [{ source, at: "rad" }];
    const facts = new Facts([
      { ref: "call:v", note: null, certainty: "sure", origins: origins("plan") },
      { ref: "call:v.2", note: null, certainty: "sure", origins: origins("list") },
      { ref: "call:v.2.track", note: null, certainty: "confirmed", origins: [...origins("list"), ...origins("planner")] },
    ], given.package);
    expect([...facts.sources("call:v")]).toEqual(["plan"]);
    expect([...facts.sources("call:v.2")]).toEqual(["list", "planner"]);
    expect(facts.certainty("call:v.2")).toBe("confirmed");
    expect(facts.certainty("call:v")).toBe("sure");
  });

  it("reads the facts, the days and the report as before", () => {
    const facts = new Facts(draft.facts ?? []);
    expect(facts.certainty("place:nby")).toBe("confirmed");
    expect([...facts.sources("place:nby")]).toEqual(["src1", "planner"]);
    expect(days(["mon", "tue", "wed", "thu", "fri"])).toBe("Mån–Fre");
    expect(days(["mon", "wed"])).toBe("Mån, Ons");
    expect(days(["mon", "tue", "wed", "thu", "fri", "sat", "sun"])).toBe("Dagl");
    expect(reportSummary(draft.report as NonNullable<Draft["report"]>)).toContain("2 driftplatser (1 bemannad, 1 fjärrstyrd), 1 klareringssträcka, 1 tåg med 2 besök");
  });
});

describe("Data · two planners edit a field (PLAN-38)", () => {
  const phone: Edit = { kind: "place", id: "nby", before: "100", after: "102" };

  it("compares the first saved value with the latest local one and groups by field", () => {
    const last = { ...phone, before: "102", after: "103" };
    const station: Edit = { kind: "station", id: "nby", before: "a", after: "b" };
    expect(changedFields(draft, [phone, station, last])).toEqual([
      { first: phone, last, current: { label: "Norrby", value: "101" } },
      { first: station, last: station, current: { label: "Norrby", value: null } },
    ]);
    // Returning to the original value would still overwrite a different saved one.
    expect(changedFields(draft, [phone, { ...last, after: "100" }])).toHaveLength(1);
  });

  it("leaves independent and identical edits alone and keeps deleted targets separate", () => {
    expect(changedFields(draft, [
      { ...phone, before: "101" }, { ...phone, before: "102", after: "103" },
      { ...phone, id: "sjv", before: null }, { ...phone, id: "missing" },
    ])).toEqual([]);
    expect(changedFields(draft, [phone, { ...phone, before: "102", after: "101" }])).toEqual([]);
    expect(changedFields(draft, [{ ...phone, missing: true }])).toEqual([]);
    expect(changedFields({ ...draft, package: null }, [phone])).toEqual([]);
  });

  it("uses the saved section, train and call fields including empty cells", () => {
    const fields: [Edit["kind"], string, string | null][] = [
      ["section", "s1", null], ["tracks", "s1", "single"], ["days", "t1", "mon,tue,wed,thu,fri"],
      ["number", "t1", "101"], ["note", "t1", null], ["departure", "c1", "06:00"],
      ["arrival", "c2", "06:10"], ["track", "c2", null],
    ];
    const pending = fields.map(([kind, id]) => ({ kind, id, before: "old", after: "new" }));
    expect(changedFields(draft, pending).map(r => r.current.value)).toEqual(fields.map(f => f[2]));
  });

  it("keeps a traffic week together through undo, review and the final save", () => {
    const before = weekText({ start_weekday: "mon", days: 6, runs_over_midnight: true });
    const next = weekText({ start_weekday: "fri", days: 6, runs_over_midnight: true });
    const last = weekText({ start_weekday: "fri", days: 3, runs_over_midnight: false });
    const one: Edit = { kind: "traffic_week", id: draft.meet.id, before, after: next };
    const pending = [one, { ...one, before: next, after: last }];
    expect(weekFrom(weekText(undefined))).toEqual({ start_weekday: "mon", days: 1, runs_over_midnight: false });
    expect(changesOf(pending)).toEqual([{ traffic_week: weekFrom(last) }]);
    expect(changesOf(pending.slice(0, -1))).toEqual([{ traffic_week: weekFrom(next) }]);
    expect(describeWeek(weekFrom(last))).toBe("fredag · 3 speldygn · ingen trafik över midnatt");
    const fresh = { ...draft, package: { ...draft.package!, meet: { ...draft.meet, traffic_week: weekFrom(next) } } };
    expect(changedFields(fresh, pending).map(r => r.current.value)).toEqual([next]);
    expect(changedFields(fresh, [one])).toEqual([]);
  });

  it("shows the original and current week to a reader without controls", () => {
    const original = { start_weekday: "mon" as const, days: 6, runs_over_midnight: true };
    const html = renderToStaticMarkup(<Trafikvecka draft={{ ...draft, imported_week: original }}
      value={{ ...original, start_weekday: "fri" }} pending={0} saving={false} />);
    expect(html).toContain("fredag · 6 speldygn · trafik över midnatt");
    expect(html).toContain("Före egna ändringar · måndag");
    expect(html).not.toMatch(/<(button|input|select)/);
  });

  it("submits only the final ordered list of defaults per place and round trips plan names", () => {
    const before = defaultsText([{ track: "1", train_type: null, towards: null }]);
    const first = defaultsText([{ track: "2, 3/4", train_type: "P", towards: "left" }]);
    const last = defaultsText([{ track: "1", train_type: null, towards: "right" }, ...defaultsFrom(first)]);
    const edit: Edit = { kind: "default_tracks", id: "nby", placeCode: "Nby", before, after: first };
    const other = { ...edit, id: "sjv", placeCode: "Sjv", after: "[]" };
    expect(changesOf([edit, other, { ...edit, before: first, after: last }])).toEqual([
      { defaults_at: "sjv", default_tracks: [] },
      { defaults_at: "nby", default_tracks: [
        { track: "1", train_type: null, towards: "right" },
        { track: "2, 3/4", train_type: "P", towards: "left" },
      ] },
    ]);
    expect(describeDefaults(last)).toBe("Spår 1 · alla tågslag · åt höger, Spår 2, 3/4 · P · åt vänster");
    expect(describeDefaults("[]")).toBe("Inga standardspår");
    expect(defaultsFrom(defaultsText([{ track: "4", train_type: null, towards: null, future: "kept" }]))[0]).toMatchObject({ future: "kept" });
  });

  it("handles a simultaneous order change like other edits to the same field", () => {
    const given = structuredClone(draft);
    const place = given.package!.places[0]!;
    const before = defaultsText([{ track: "1", train_type: null, towards: null }]);
    const after = defaultsText([{ track: "1", train_type: null, towards: null }, { track: "2", train_type: "P", towards: null }]);
    const edit: Edit = { kind: "default_tracks", id: "nby", placeCode: "Nby", before, after };
    place.default_tracks = [{ track: "1", towards: null, train_type: null }];
    expect(changedFields(given, [edit])).toEqual([]);
    place.default_tracks = defaultsFrom(after);
    expect(changedFields(given, [edit])).toEqual([]);
    place.default_tracks.reverse();
    expect(changedFields(given, [edit])).toEqual([{
      first: edit, last: edit, current: { label: "Norrby", value: defaultsText(place.default_tracks) },
    }]);
  });

  it("offers only the place's tracks and the plan's train types, with a read-only list for a reader", () => {
    const pkg = draft.package!;
    const props = { place: pkg.places[0]!, types: trainTypes(pkg), rules: [{ track: "1", train_type: null, towards: null }] };
    const reader = renderToStaticMarkup(<StandardTracks {...props} />);
    expect(reader).toContain("Spår 1 · alla tågslag · båda håll");
    expect(reader).not.toMatch(/button|select/);
    const writer = renderToStaticMarkup(<StandardTracks {...props} change={go} />);
    expect(writer).toContain("Lägg till standardspår");
    expect(writer).toContain('value="1">1</option>');
    expect(writer).toContain('value="P">P</option>');
    expect(writer).toContain("Färdriktning");
    expect(writer).toContain("Båda håll");
  });

  it("distinguishes the named track and each field of a duty leg", () => {
    const plan = { ...draft, package: {
      ...draft.package,
      places: [{ id: "nby", name: "Norrby", tracks: [{ name: "1/2", destinations: ["sjv", "mly"] }] }],
      duties: [{ id: "d", name: "Tidigt", legs: [
        { train: "t1", from_call: "c1", to_call: "c2", dcc_address: "0031", locomotive: "Rc", consist: "B7" },
      ] }],
    } } as unknown as Draft;
    const edits: Edit[] = [
      { kind: "destinations", id: "nby/1/2", before: "sjv", after: "" },
      { kind: "dcc_address", id: "d/t1/c1/c2", before: "32", after: "33" },
      { kind: "locomotive", id: "d/t1/c1/c2", before: null, after: "Dm" },
      { kind: "consist", id: "d/t1/c1/c2", before: null, after: "A1" },
    ];
    expect(changedFields(plan, edits).map(r => r.current)).toEqual([
      { label: "Norrby · spår 1/2", value: "sjv,mly" }, { label: "Tidigt · del 1", value: "0031" },
      { label: "Tidigt · del 1", value: "Rc" }, { label: "Tidigt · del 1", value: "B7" },
    ]);
  });
});

/** The radio button for a choice, whatever order React writes its attributes in. */
const radio = (html: string, value: string) => html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))?.[0] ?? "";

describe("a scanned file, before anything goes to the AI (IMPORT-05)", () => {
  it("says the pages to write down and who pays, and asks first", () => {
    const pages = { filename: "Lekby.png", pages: 3, saved: 1, model: "en-modell", tokens: 3460, trainmeet_ai: null };
    const html = renderToStaticMarkup(<Skriv pages={pages} writing={false} onWrite={go} />);
    expect(html).toContain("2 sidor att skriva av · cirka 3\u00a0460 tokens · 1 redan avskriven, kostar inget");
    expect(html).toContain("2 sidor betalas av din AI-tjänst (en-modell).");
    expect(html).toContain('id="transcribe"');
    expect(html).toContain(">Skriv av 2 sidor som stationslista</button>");
    expect(html).toContain('id="transcribe-picture"');
    expect(html).toContain(">Visa pris för graf</button>");
    const none = renderToStaticMarkup(<Skriv pages={{ ...pages, model: null }} writing={false} onWrite={go} />);
    expect(none).toContain('href="/installningar#ai"');
    expect(none).toContain("och tryck sedan Skriv av.");
    const kept = renderToStaticMarkup(<Skriv pages={{ ...pages, saved: 3, model: null }} writing={false} onWrite={go} />);
    expect(kept).toContain("Läs avskriften");
    expect(kept).toContain("3 sidor redan avskrivna · kostar inget");
    expect(kept).not.toContain("att skriva av");
    expect(kept).not.toContain("tokens");
    const panel = renderToStaticMarkup(<Underlag meet="m" onClose={go} onApplied={go} initial={{ name: "Lekby.png", state: "ai", pages }} />);
    expect(panel).toContain("Skannad · välj avskrift");
    expect(panel).toContain("Behöver AI");
  });

  it("offers TrainMeets AI with where the pages go and who pays, chosen by the planner (#79, TK12)", () => {
    const pages = { filename: "Lekby.png", pages: 3, saved: 1, model: null, tokens: 3460, trainmeet_ai: { payer: "Västby MJK", available: 1500, price: 24, where: "Claude hos Anthropic, utanför EU", own_ai: null } };
    const html = renderToStaticMarkup(<Skriv pages={pages} writing={false} onWrite={go} />);
    expect(html).toContain("TrainMeets AI");
    // The price in TrainMeet's tokens before anything starts (IMPORT-05): 12 a page.
    expect(html).toContain("2 sidor att skriva av · 24 tokens · 1 redan avskriven, kostar inget");
    expect(html).toContain("Sidorna läses av Claude hos Anthropic, utanför EU. 24 tokens dras från Västby MJK, som har 1\u00a0500 kvar.");
    // Nothing is chosen for the planner: the buttons wait until TrainMeets AI is chosen.
    expect(html).not.toContain("checked");
    expect(html).toMatch(/id="transcribe"[^>]*disabled=""/);
    const own = renderToStaticMarkup(<Skriv pages={{ ...pages, model: "en-modell" }} writing={false} onWrite={go} />);
    expect(radio(own, "own")).toContain('checked=""');
    expect(own).not.toMatch(/id="transcribe"[^>]*disabled=""/);
    expect(own).toContain("2 sidor att skriva av · cirka 3\u00a0460 tokens");
    const poor = renderToStaticMarkup(<Skriv pages={{ ...pages, trainmeet_ai: { ...pages.trainmeet_ai, available: 10 } }} writing={false} onWrite={go} />);
    expect(poor).toContain("Saldot räcker inte. Köp fler tokens i TrainMeet ID, eller koppla in egen AI.");
    // With ID's address both choices are links (TOKEN-04).
    const linked = renderToStaticMarkup(<TokensUrl.Provider value="https://id.example.test/tokens"><Skriv pages={{ ...pages, trainmeet_ai: { ...pages.trainmeet_ai, available: 10 } }} writing={false} onWrite={go} /></TokensUrl.Provider>);
    expect(linked).toContain('Saldot räcker inte. <a href="https://id.example.test/tokens">Köp fler tokens i TrainMeet ID</a>, eller <a href="https://id.example.test/tokens?egen-ai=1">koppla in egen AI</a>.');
    expect(radio(poor, "trainmeet")).toContain('disabled=""');
    // The club's own AI on its account in ID reads for nothing (TK4, TOKEN-03).
    const theirs = renderToStaticMarkup(<Skriv pages={{ ...pages, trainmeet_ai: { ...pages.trainmeet_ai, price: 0, available: 0, own_ai: "en-modell" } }} writing={false} onWrite={go} />);
    expect(theirs).toContain("Egen AI på kontot");
    expect(theirs).toContain("2 sidor att skriva av · inga tokens");
    expect(theirs).toContain("Sidorna läses av den egna AI:n som Västby MJK har kopplat in i TrainMeet ID (en-modell). Inga tokens dras.");
    expect(radio(theirs, "trainmeet")).not.toContain('disabled=""');
  });
});

describe("where a fact comes from", () => {
  it("never infers a JSON origin from a reference to an absent source", () => {
    for (const sources of [draft.sources, [], undefined])
      expect(sourceKind({ source: "old", at: "spår" }, sources)).toEqual(["?", "", "Underlaget saknas i utkastet"]);
  });

  it("tags the source by its kind", () => {
    const sources = [
      { id: "u1", kind: "planning_json", filename: "plan.json" },
      { id: "u2", kind: "station_lists", filename: "listor.zip" },
      { id: "u3", kind: "track_picture", filename: "Banan.pdf" },
      { id: "u4", kind: "graph_picture", filename: "Tidtabell.pdf" },
      { id: "u5", kind: "station_outside", filename: "Mellby.station.json" },
      { id: "u6", kind: "cad_assembly", filename: "Grimslöv.json" },
    ] as unknown as Draft["sources"];
    expect(["u4", "u5", "u6", "regelboken"].map(source => sourceKind({ source, at: "x" }, sources)[0])).toEqual(["GRAF", "STN", "CAD", "REGEL"]);
    expect(sourceKind({ source: "u5", at: "x" }, sources)).toEqual(["STN", "station", "Mellby.station.json"]);
    expect(["u1", "u2", "u3", "planner"].map((source) => sourceKind({ source, at: "x" }, sources)[0])).toEqual(["JSON", "ST", "BILD", "PLAN"]);
  });
});

describe("Lägg till underlag", () => {
  const preview = {
    review: { revision: 4, fingerprint: "b".repeat(64) },
    source: { id: "src2", kind: "planning_json", filename: "varnamo.json" },
    report: { level: 4, places: { manned: 12 }, sections: 11, trains: 228 },
    first: false,
    trains: { added: 2, removed: 0, changed: 3 },
    places: { added: 0, removed: 0, changed: 0 },
    sections: { added: 0, removed: 1, changed: 0 },
    times: 5,
    tracks: 0,
    questions: 1,
    kept: 2,
  } as unknown as ImportPreview;

  it("says the level and exactly what changes before anything is put in", () => {
    expect(describePreview(preview)).toBe("2 tåg nya · 3 tåg ändrade · 1 sträcka borta · 5 tider ändrade · 1 fråga. 2 ändringar från Planering står kvar.");
    expect(describePreview({ ...preview, first: true, trains: { added: 228 }, places: { added: 12 }, sections: { added: 11 } } as unknown as ImportPreview)).toBe("Allt är nytt: 228 tåg, 12 driftplatser, 11 sträckor.");
    const html = renderToStaticMarkup(<Underlag meet="varnamo" onClose={go} onApplied={go} initial={{ name: "varnamo.json", state: "read", preview }} />);
    expect(html).toContain("Planeringsfil · 228 tåg · 12 driftplatser · 11 sträckor");
    expect(html).toContain("Planeringsfilen (JSON)");
    expect(html).not.toContain("Tellurian");
    expect((html.match(/class="fylld"/g) ?? []).length).toBe(4);
    expect(html).toContain('id="apply" type="button" class="primar">Lägg in i utkastet');
    expect(renderToStaticMarkup(<Underlag meet="varnamo" onClose={go} onApplied={go} />)).toContain('id="apply" type="button" class="primar" disabled=""');
  });
  it("shows each station list's verdict against the planning file (IMPORT-27)", () => {
    const lists = {
      ...preview,
      source: { id: "src3", kind: "station_lists", filename: "lists.zip" },
      report: {
        level: 1,
        trains: 0,
        sections: 0,
        verdicts: [
          { document: "Lek Lekby.odt", place: "lek", rows: 52, agreeing: 52, differences: [] },
          { document: "R Rotebro.odt", place: "r", rows: 72, agreeing: 71, differences: ["Tåg 538 vid Rotebro: avgång 10:42 i listan, 10:40 i planen."] },
        ],
      },
      trains: { added: 0, removed: 0, changed: 0 },
      sections: { added: 0, removed: 0, changed: 0 },
      times: 0,
      questions: 0,
      kept: 0,
    } as unknown as ImportPreview;
    const html = renderToStaticMarkup(<Underlag meet="varnamo" onClose={go} onApplied={go} initial={{ name: "lists.zip", state: "read", preview: lists }} />);
    expect(html).toContain("Stationslistor · 2 listor · 124 tågbesök");
    expect(html).toContain("52 av 52 tågbesök stämmer");
    expect(html).toContain("Skiljer");
    expect(html).toContain("avgång 10:42 i listan, 10:40 i planen.");
  });

  it("says what the lists alone give, derived and osäkert (IMPORT-17)", () => {
    const derived = {
      ...preview,
      source: { id: "src4", kind: "station_lists", filename: "lists.zip" },
      report: { level: 1, places: { manned: 11, shadow_yard: 3, remote: 1, halt: 7 }, sections: 14, trains: 228, verdicts: [] },
      first: true,
      trains: { added: 228 },
      places: { added: 22 },
      sections: { added: 14 },
    } as unknown as ImportPreview;
    const html = renderToStaticMarkup(<Underlag meet="varnamo" onClose={go} onApplied={go} initial={{ name: "lists.zip", state: "read", preview: derived }} />);
    expect(html).toContain("Stationslistor · 228 tåg · 22 driftplatser · 14 sträckor, härledda");
    expect(html).toContain("Allt är nytt: 228 tåg, 22 driftplatser, 14 sträckor.");
    expect(html).toContain("osäkra tills du bekräftar dem i Bana");
    expect(html).not.toContain('id="verdicts"');
    const judged = { ...preview, report: { ...preview.report, verdicts: [{ document: "Lek Lekby.odt", place: "lek", rows: 52, agreeing: 52, differences: [] }] } } as unknown as ImportPreview;
    const both = renderToStaticMarkup(<Underlag meet="varnamo" onClose={go} onApplied={go} initial={{ name: "varnamo.json", state: "read", preview: judged }} />);
    expect(both).toContain('id="changes"');
    expect(both).toContain("Stationslistorna som redan är underlag får en dom var");
  });

  it("says what the track picture gives on top of the lists (level 2)", () => {
    const note = "Utkastet är härlett ur 14 stationslistor och banbilden. Banbilden visar 14 av 14 sträckor, 9 platser emellan och dubbelspår på 6 sträckor.";
    const drawn = {
      ...preview,
      source: { id: "src5", kind: "track_picture", filename: "Banan.pdf" },
      report: { level: 2, places: { manned: 11, shadow_yard: 3, remote: 1, halt: 16 }, sections: 14, trains: 228, verdicts: [], notes: [note] },
    } as unknown as ImportPreview;
    const html = renderToStaticMarkup(<Underlag meet="varnamo" onClose={go} onApplied={go} initial={{ name: "Banan.pdf", state: "read", preview: drawn }} />);
    expect(html).toContain("Banbild och stationslistor · 228 tåg · 31 driftplatser · 14 sträckor");
    expect(html).toContain(">BILD<");
    expect(html).toContain(note);
    expect((html.match(/class="fylld"/g) ?? []).length).toBe(2);
    const kept = { ...drawn, report: { level: 2, trains: 0, sections: 0, notes: ["Planeringsfilen har redan banan; banbilden sparas som underlag."] } } as unknown as ImportPreview;
    expect(renderToStaticMarkup(<Underlag meet="varnamo" onClose={go} onApplied={go} initial={{ name: "Banan.pdf", state: "read", preview: kept }} />)).toContain("Banbild · sparas som underlag");
  });
});

describe("Data: en del av en station som egen driftplats (PLAN-34)", () => {
  // Norrby's yard is a part of Norrby that is its own driftplats, last in the plan's list.
  const yard = { id: "nby-bg", code: "Nbg", name: "Norrby bangård", kind: "manned", remote_from: null, phone: null, tracks: [], part_of: "nby", station: { station_id: "norrby-tkl", version: 1, outside: { station_id: "norrby-tkl", name: "Norrby", tracks: [{ id: "1", label: "Spår 1" }], exits: [{ id: "v", side: "left" }], parts: [{ id: "bg", name: "Norrby bangård" }] }, track_map: {}, exit_map: {}, part: "bg" } };
  const station = { ...yard.station, part: null };
  const parted = {
    ...draft,
    stations: [{ version: 1, source: "u-1", outside: station.outside }],
    package: { ...draft.package, places: [{ ...draft.package?.places[0], station }, draft.package?.places[1], yard] },
  } as unknown as Draft;

  it("shows the part right after its station, marked with it, and coupled with it", () => {
    const html = renderToStaticMarkup(<DataPage admin meet="varnamo" draft={parted} findings={[]} versions={[]} initialBlocks={["places"]} />);
    const norrby = html.indexOf(">Norrby<");
    const part = html.indexOf(">Norrby bangård<");
    const sjovik = html.indexOf(">Sjövik<");
    expect(norrby).toBeGreaterThan(-1);
    expect(norrby).toBeLessThan(part);
    expect(part).toBeLessThan(sjovik);
    expect(html).toContain('<span class="del-av liten block">del av Norrby</span>');
    expect(html).toContain("Norrby · del");
  });

  it("orders any rows so that each part follows its station", () => {
    const rows = [{ id: "a" }, { id: "x", part_of: "b" }, { id: "b" }, { id: "y", part_of: "a" }, { id: "z", part_of: "gone" }];
    expect(byStation(rows).map((row) => row.id)).toEqual(["a", "y", "b", "x", "z"]);
  });
});
