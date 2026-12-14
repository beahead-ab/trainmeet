import { expect, it } from "vitest";
import type { DriftEvent, Now } from "./api";
import { entries, type Journal } from "./logEntries";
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
  const refusal = { place: "hamn", client_id: "box", what: "Avgång", reason: null, message: "Klarering saknas.",
    wall_time: "2026-12-13T10:00:00Z", model_time: "14:32" };
  const journal: Journal = { run: "one", events: [{ ...old("a"), seq: 4, place: "depa", data: {} }],
    refusals: [refusal, { ...refusal, place: null }, { ...refusal, place: "b" }] };
  const choices = optionsFor(now, remember(emptyOptions, journal, false));
  expect([...choices.places]).toEqual([["b", "Mellby"], ["depa", "depa"], ["hamn", "hamn"]]);
  expect(choices.numbers).toEqual(["116"]);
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
