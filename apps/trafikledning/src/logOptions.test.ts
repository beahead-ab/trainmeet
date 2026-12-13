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
