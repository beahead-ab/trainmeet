import type { Now } from "./api";
import { numberAtEvent, correctedVisits } from "./drift";
import type { Journal, LogEntry } from "./logEntries";

// A number can move to another train, or disappear from the active plan altogether.
// Keep only the labels needed by the pickers, never an old page of log entries.
type Station = { name: string; seq: number };
export type Options = { run?: string; numbers: string[]; places: [string, Station][] };
export const emptyOptions: Options = { numbers: [], places: [] };

export function remember(old: Options, journal: Journal, filtered: boolean): Options {
  const keep = filtered && old.run === journal.run;
  const numbers = new Set<string>(keep ? old.numbers : []);
  const places = new Map<string, Station>(keep ? old.places : []);
  // A filtered response can contain only older names. Sequence, not wall time,
  // identifies the last recorded name. A bare station id is still selectable.
  function station(id: unknown, name?: unknown, seq = 0) {
    if (typeof id !== "string" || !id) return;
    const saved = places.get(id);
    if (typeof name === "string" && name) {
      if (!saved || seq > saved.seq) places.set(id, { name, seq });
    } else if (!saved) places.set(id, { name: id, seq: 0 });
  }
  for (const event of journal.events) {
    const track = event.kind === "train.track_changed";
    station(event.place, track ? event.data?.["place_name"] : undefined, event.seq);
    const number = numberAtEvent(event);
    if (number) numbers.add(number);
    for (const row of correctedVisits(event)) {
      numbers.add(row.train_number);
      station(row.place, row.place_name, event.seq);
    }
    const leg = event.data?.["leg_at_event"];
    if (!leg || typeof leg !== "object") continue;
    const info = leg as Record<string, unknown>;
    if (typeof info["train_number"] === "string") numbers.add(info["train_number"]);
    station(info["from_place"], info["departure"], event.seq);
    station(info["to_place"], info["arrival"], event.seq);
  }
  for (const refusal of journal.refusals) {
    station(refusal.place);
    if (refusal.train_number) numbers.add(refusal.train_number);
  }
  return { run: journal.run, numbers: [...numbers], places: [...places] };
}

export function optionsFor(now: Now | null, history: Options) {
  const places = new Map((now?.places ?? []).map((p) => [p.place, p.name]));
  for (const [id, { name }] of history.places) if (!places.has(id)) places.set(id, name);
  const numbers = new Set((now?.legs ?? []).map((leg) => leg.train_number));
  for (const number of history.numbers) numbers.add(number);
  return { places, numbers: [...numbers].sort((a, b) => a.localeCompare(b, "sv", { numeric: true })) };
}

/** Older hubs do not understand the number parameter. Also verify the displayed value here. */
export function numbered(rows: LogEntry[], number: string | null) {
  return number ? rows.filter((row) => row.train === number ||
    (row.event && correctedVisits(row.event).some(visit => visit.train_number === number))) : rows;
}
