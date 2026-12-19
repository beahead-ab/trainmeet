import type { Now } from "./api";
import type { Package } from "./andringar";
import { between, currentLegs, minutesOf, type Leg, type Traffic } from "./bana";
import { DAY, timeline } from "./graf";

// The next things that happen on the whole line, and the numbers above the line: the same on the
// screens' Översikt (SKARM-18) and on the participant page (DELT-01), in the page's language.

export type Happening = { minute: number; number: string; text: string; note: string | null; leg: Leg };

export type Words = {
  arrives: (place: string, track: string | null) => string;
  stables: (place: string, track: string | null) => string;
  departs: (from: string, to: string) => string;
  waiting: string;
  cleared: string;
  now: string;
  pastDue: string;
  inMinutes: (minutes: number) => string;
  numbers: [(count: number) => string, (count: number) => string, string, string];
};

export const SWEDISH: Words = {
  arrives: (place, track) => `ankommer ${place}${track ? ` spår ${track}` : ""}`,
  stables: (place, track) => `ställs undan i ${place}${track ? `, spår ${track} släpps` : ""}`,
  departs: (from, to) => `avgår ${from} mot ${to}`,
  waiting: "väntar på svar",
  cleared: "klart",
  now: "nu",
  pastDue: "tid passerad",
  inMinutes: (minutes) => `om ${minutes} min`,
  numbers: [() => "tåg på linjen", () => "tåg inne på driftplatserna", "väntar på svar", "klart, inte avgått"],
};

export const ENGLISH: Words = {
  arrives: (place, track) => `arrives ${place}${track ? ` track ${track}` : ""}`,
  stables: (place, track) => `stabled at ${place}${track ? `, track ${track} released` : ""}`,
  departs: (from, to) => `leaves ${from} for ${to}`,
  waiting: "waiting for an answer",
  cleared: "cleared",
  now: "now",
  pastDue: "past due",
  inMinutes: (minutes) => `in ${minutes} min`,
  numbers: [(n) => n === 1 ? "train on the line" : "trains on the line", (n) => n === 1 ? "train at a station" : "trains at stations", "waiting for an answer", "cleared, not yet left"],
};

// At 00:01 a call at 00:05 may still be 24 hours away. Drift counts seconds
// past midnight until Starta ny dag. Match both the visit and the timetable
// time before using the package's day (including a stop across midnight).
function distance(clock: number, seconds: number, pkg?: Package | null) {
  const now = Math.floor(seconds / 60);
  const fallback = ({ minute }: Happening) => between(clock, minute);
  if (!pkg || !Number.isSafeInteger(now) || now % DAY !== clock) return fallback;
  const halts = new Set(pkg.places.filter(place => place.kind === "halt").map(place => place.id));
  const trips = new Map<string, { train: string; from: string; to: string; departure: number | null; arrival: number | null }>();
  for (const train of pkg.trains ?? []) {
    const stops = timeline(train).calls.filter(stop => !halts.has(stop.call.place));
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1]!, b = stops[i]!;
      trips.set(a.call.id, { train: train.id, from: a.call.place, to: b.call.place, departure: a.departure, arrival: b.arrival });
    }
  }
  return (item: Happening) => {
    const { leg } = item;
    const trip = trips.get(leg.leg);
    // Stabling follows the actual arrival. A paper train or a more recent
    // change in Drift may also have no matching time in the package.
    if (!trip || trip.train !== leg.train || trip.from !== leg.from_place || trip.to !== leg.to_place ||
      leg.state === "arrived") return fallback(item);
    const at = leg.state === "on_the_way" ? trip.arrival : trip.departure;
    return at !== null && at % DAY === item.minute ? at - now : fallback(item);
  };
}

/** The next things that happen, from now on: departures, the trains that wait for an answer,
 * arrivals of those on the line and automatic stabling at their final stop. */
export function nextHappenings(seen: Now, names: Map<string, string>, count = 4, words: Words = SWEDISH, pkg?: Package | null): Happening[] {
  const clock = minutesOf(seen.clock.time) ?? 0;
  const until = distance(clock, seen.clock.seconds, pkg);
  const name = (id: string) => names.get(id) ?? id;
  const found: Happening[] = [];
  // Keep Drift's order for events at the same minute.
  const current = new Set([...currentLegs(seen.legs, pkg).values()].flat());
  for (const leg of seen.legs) {
    if (!current.has(leg)) continue;
    if (leg.state === "arrived" && leg.terminus?.stabling_at && !leg.terminus.set_aside) {
      const minute = minutesOf(leg.terminus.stabling_at);
      if (minute !== null) found.push({ minute, number: leg.train_number, text: words.stables(name(leg.to_place), leg.track ?? null), note: null, leg });
    }
    if (leg.state === "on_the_way" && leg.arrival) found.push({ minute: minutesOf(leg.arrival) ?? 0, number: leg.train_number, text: words.arrives(name(leg.to_place), leg.track ?? null), note: null, leg });
    else if ((leg.state === "planned" || leg.state === "requested" || leg.state === "cleared") && leg.departure) {
      found.push({ minute: minutesOf(leg.departure) ?? 0, number: leg.train_number, text: words.departs(name(leg.from_place), name(leg.to_place)), note: leg.state === "requested" ? words.waiting : leg.state === "cleared" ? words.cleared : null, leg });
    }
  }
  return found
    .map((item) => ({ item, away: until(item) }))
    .filter(({ item, away }) => away >= 0 || item.leg.state !== "planned")
    .filter(({ away }) => away >= -10 && away <= 180)
    .sort((a, b) => a.away - b.away)
    .slice(0, count)
    .map(({ item, away }) => ({
      ...item,
      note: item.note ?? (away < 0 ? words.pastDue : away === 0 ? words.now : words.inMinutes(away)),
    }));
}

/** The four numbers along the top. */
export function numbers(traffic: Traffic, words: Words = SWEDISH): [number, string][] {
  const inside = [...traffic.tracks.values()].flatMap((tracks) => [...tracks.values()].flat()).filter((entry) => entry.state !== "coming").length + [...traffic.yards.values()].reduce((sum, count) => sum + count, 0);
  return [
    [traffic.online.length, words.numbers[0](traffic.online.length)],
    [inside, words.numbers[1](inside)],
    [traffic.requested.length, words.numbers[2]],
    [traffic.cleared.length, words.numbers[3]],
  ];
}
