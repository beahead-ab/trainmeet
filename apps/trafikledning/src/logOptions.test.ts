import { expect, it } from "vitest";
import type { DriftEvent, Now } from "./api";
import { eventRows } from "./drift";
import { entries, exportText, selectEntries, type Journal } from "./logEntries";
import { emptyOptions, numbered, optionsFor, remember } from "./logOptions";

const now = { meet_id: "m", version: 2, places: [{ place: "b", name: "Mellby" }],
  legs: [{ train: "a", train_number: "116" }] } as unknown as Now;
const leg = { departure: "Västby", from_place: "v", arrival: "Mellby", to_place: "b", train_number: "41" };
const old = (train: string) => ({ train, meet_id: "m", version: 1, kind: "train.arrived", data: { leg_at_event: leg } }) as unknown as DriftEvent;

it("keeps historical numbers and both ends of a leg for one run only", () => {
  const journal: Journal = { run: "first", events: [old("a"), old("z")], refusals: [] };
  const known = remember(emptyOptions, journal, false);
  const partial = remember(known, { ...journal, events: [] }, true);
  expect(optionsFor(now, partial).numbers).toEqual(["41", "116"]);
  expect(optionsFor(now, partial).places.get("v")).toBe("Västby");
  const next = remember(partial, { run: "next", events: [], refusals: [] }, true);
  expect(optionsFor(now, next).numbers).toEqual(["116"]);
  expect(optionsFor(now, next).places.has("v")).toBe(false);
  const rows = entries(journal, now, [], null);
  expect(numbered(rows, "41")).toHaveLength(2);
  expect(numbered(rows, "116")).toHaveLength(0);
});

it("offers removed places recorded only on an event or a refusal, without guessing names or trains", () => {
  const refusal = { place: "hamn", train_number: null, client_id: "box", what: "Avgång", reason: null, message: "Klarering saknas.",
    wall_time: "2026-12-13T10:00:00Z", model_time: "14:32" };
  const journal: Journal = { run: "one", events: [{ ...old("a"), seq: 4, place: "depa", data: {} }],
    refusals: [refusal, { ...refusal, place: null }, { ...refusal, place: "b" }] };
  const choices = optionsFor(now, remember(emptyOptions, journal, false));
  expect([...choices.places]).toEqual([["b", "Mellby"], ["depa", "depa"], ["hamn", "hamn"]]);
  expect(choices.numbers).toEqual(["116"]);
  // A train only a refused command has named can be chosen, also when it has left the plan (#372).
  const named = { ...journal, refusals: [{ ...refusal, train_number: "41" }, refusal] };
  expect(optionsFor(now, remember(emptyOptions, named, false)).numbers).toEqual(["41", "116"]);
  expect(numbered(entries(named, now, [], null), "41").map(row => row.refusal)).toEqual([named.refusals[0]]);
});

it("keeps the newest recorded station name when a train filter only returns older rows", () => {
  const before = { ...old("a"), seq: 3 };
  const after = { ...old("b"), seq: 7, data: { leg_at_event: { ...leg, departure: "Västra", train_number: "73" } } };
  const journal = { run: "one", events: [after, before], refusals: [] };
  const all = remember(emptyOptions, journal, false);
  const filtered = remember(all, { ...journal, events: [before] }, true);
  expect(optionsFor(now, filtered).places.get("v")).toBe("Västra");
  expect(optionsFor(now, remember(filtered, { ...journal, events: [before] }, false)).places.get("v")).toBe("Västby");
});

it("finds a version by either corrected train without counting it twice", () => {
  const before = { departure: "08:00", day_offset: 0 };
  const after = { departure: "08:10", day_offset: 0 };
  const corrections = [
    { place: "n", place_name: "Norrby", train_number: "41", before, after },
    { place: "s", place_name: "Sjövik", train_number: "77", before, after },
  ];
  const event = { seq: 4, kind: "version.switched", data: { version: 2, small: true, corrections } } as unknown as DriftEvent;
  const journal = { events: [event], refusals: [] };
  const history = remember(emptyOptions, journal, false);
  expect(optionsFor(now, history).numbers).toEqual(["41", "77", "116"]);
  expect(optionsFor(now, history).places.get("n")).toBe("Norrby");
  const rows = entries(journal, now, [], null);
  expect(rows).toHaveLength(1);
  expect(numbered(rows, "77")).toEqual(rows);
  expect(numbered(rows, "41")).toEqual(rows);
  expect(numbered(rows, "116")).toEqual([]);
});


it("keeps a change of track with its own train and does not guess a missing number", () => {
  const changed = { ...old("a"), kind: "train.track_changed", place: "b", wall_time: "2026-12-15T05:30:00Z",
    model_time: "06:00", seq: 2, actor: { kind: "dispatcher" }, data: { track: "3b", leg_at_event: leg } } as DriftEvent;
  const legacy = { ...changed, version: now.version, seq: 1, data: { track: "2" } };
  const events = [changed, legacy];
  const journal = { events, refusals: [] };
  const rows = entries(journal, now, [], null);
  expect(rows.map(r => r.train)).toEqual(["41", ""]);
  expect(numbered(rows, "116")).toEqual([]);
  expect(selectEntries(rows, "spår 3b", "all").selected).toEqual(numbered(rows, "41"));
  expect(eventRows(events, now, []).slice(1).map(cells => cells.slice(3, 6))).toEqual([
    ["Spårbyte till spår 2", "", "Mellby"],
    ["Spårbyte till spår 3b", "41", "Mellby"],
  ]);
  expect(JSON.parse(exportText(rows, "json", now, [], null))).toEqual([legacy, changed]);
  const isolated = { ...changed, place: "h", data: { track: "1", train_number: "122", place_name: "Hamnen" } };
  const noLine = { events: [isolated], refusals: [] };
  const options = optionsFor(now, remember(emptyOptions, noLine, false));
  expect(options.numbers).toContain("122");
  expect(options.places.get("h")).toBe("Hamnen");
  expect(entries(noLine, now, [], null)[0]).toMatchObject({ train: "122", place: "Hamnen" });
});

it("distinguishes retractions and leaves unrecorded numbers blank even in the same version", () => {
  const base = { ...old("a"), version: now.version, seq: 4, wall_time: "2026-12-15T05:30:00Z",
    model_time: "06:00", actor: { kind: "dispatcher" } } as DriftEvent;
  const events: DriftEvent[] = [
    { ...base, kind: "driver.message", data: { train_number: "830" } },
    { ...base, seq: 3, kind: "train.positioned", data: { value: false, leg_at_event: leg } },
    { ...base, seq: 2, kind: "train.crew_ready", data: { value: false, leg_at_event: leg } },
    { ...base, seq: 1, kind: "clearance.cancelled", data: { clearance_id: "first" } },
  ];
  const journal = { events, refusals: [] };
  const rows = entries(journal, now, [], null);
  expect(rows.map(row => row.train)).toEqual(["830", "41", "41", ""]);
  expect(optionsFor(now, remember(emptyOptions, journal, false)).numbers).toEqual(["41", "116", "830"]);
  expect(numbered(rows, "116")).toEqual([]);
  expect(selectEntries(rows, "återtaget", "all").selected.map(row => row.detail))
    .toEqual(["Beskedet ”Uppställt” återtaget", "Beskedet ”Föraren på plats” återtaget"]);
});

it("keeps the recorded number of a change in the filter, search, column and CSV", () => {
  const change = (seq: number, train: string | null, kind: string, train_number: string | null, number?: string) =>
    ({ meet_id: "m", version: 1, seq, kind: "change.made", train, wall_time: "2026-12-14T05:30:00Z",
       model_time: "05:00", actor: { kind: "dispatcher" },
       data: { change_id: "c" + seq, train_number, change: { kind, train, number, copy_of: "a", departure: "18:20" } } }) as unknown as DriftEvent;
  const events = [
    change(4, "a", "number", "41", "116"),
    change(3, null, "extra", null, "90123"),
    change(2, "b", "cancel", "41"),
    change(1, "a", "cancel", "7123"),
  ];
  const journal = { run: "one", events, refusals: [] };
  const rows = entries(journal, now, [], null);
  expect(rows.map((r) => r.train)).toEqual(["41", "90123", "41", "7123"]);
  expect(optionsFor(now, remember(emptyOptions, journal, false)).numbers).toEqual(["41", "116", "7123", "90123"]);
  expect(numbered(rows, "116")).toEqual([]);
  expect(numbered(rows, "41").map((r) => r.event?.seq)).toEqual([4, 2]);
  expect(numbered(rows, "90123").map((r) => r.event?.seq)).toEqual([3]);
  expect(selectEntries(rows, "7123", "all").selected).toEqual(numbered(rows, "7123"));
  expect(eventRows(events, now, []).slice(1).map((cells) => cells[4])).toEqual(["7123", "41", "90123", "41"]);
  expect(JSON.parse(exportText(rows, "json", now, [], null))).toEqual([...events].reverse());
  const missing = { ...change(5, "a", "number", null, "116"), version: now.version };
  const legacy = entries({ ...journal, events: [missing] }, now, [], null);
  expect(legacy[0]?.train).toBe("");
  expect(numbered(legacy, "116")).toEqual([]);
});
