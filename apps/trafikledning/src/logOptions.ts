import type { Now } from "./api";
import type { Journal, LogEntry } from "./logEntries";

// A number can move to another train, or disappear from the active plan altogether.
// Keep only the labels needed by the pickers, never an old page of log entries.
export type Options = { run?: string; numbers: string[]; places: [string, string][] };
export const emptyOptions: Options = { numbers: [], places: [] };

export function remember(old: Options, journal: Journal, filtered: boolean): Options {
  const keep = filtered && old.run === journal.run;
  const numbers = new Set<string>(keep ? old.numbers : []);
  const places = new Map<string, string>(keep ? old.places : []);
  // Newest first. Use the most recent known name when the station is no longer in Nu.
  const seen = new Set<string>();
  function station(id: unknown, name: unknown) {
    if (typeof id !== "string" || typeof name !== "string" || seen.has(id)) return;
    seen.add(id);
    places.set(id, name);
  }
  for (const event of journal.events) {
    const leg = event.data?.["leg_at_event"];
    if (!leg || typeof leg !== "object") continue;
    const info = leg as Record<string, unknown>;
    if (typeof info["train_number"] === "string") numbers.add(info["train_number"]);
    station(info["from_place"], info["departure"]);
    station(info["to_place"], info["arrival"]);
  }
  return { run: journal.run, numbers: [...numbers], places: [...places] };
}

export function optionsFor(now: Now | null, history: Options) {
  const places = new Map((now?.places ?? []).map((p) => [p.place, p.name]));
  for (const [id, name] of history.places) if (!places.has(id)) places.set(id, name);
  const numbers = new Set((now?.legs ?? []).map((leg) => leg.train_number));
  for (const number of history.numbers) numbers.add(number);
  return { places, numbers: [...numbers].sort((a, b) => a.localeCompare(b, "sv", { numeric: true })) };
}

/** Older hubs do not understand the number parameter. Also verify the displayed value here. */
export function numbered(rows: LogEntry[], number: string | null) {
  return number ? rows.filter((row) => row.event && row.train === number) : rows;
}
