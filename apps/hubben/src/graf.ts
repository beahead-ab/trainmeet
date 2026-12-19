// Tågdiagrammet without the drawing: the lines of the graph, the traffic days, where each train
// runs on a day, and the typical running times that space the places when the plan gives no km.
// The same rules as the old page (hub/static/graf.js). Shared by Graf in Planering and the
// screens' Tågdiagram (SKARM-18).
import type { Package } from "./andringar";

type Train = NonNullable<Package["trains"]>[number];
type Call = Train["calls"][number];

export const DAY = 1440;
export const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const KIND: Record<string, string> = { passengers: "resande", goods: "gods", service: "tjanst" };

export const minutes = (text: string | null | undefined) => (text ? Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5)) : null);

export const clock = (value: number) => {
  const minute = ((Math.round(value) % DAY) + DAY) % DAY;
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
};

const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
};
const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** The minutes a call holds, counted from its train's first day. */
export function times(call: Partial<Call>): { arrival: number | null; departure: number | null } {
  const offset = (call.day_offset ?? 0) * DAY;
  let arrival = minutes(call.arrival);
  let departure = minutes(call.departure);
  if (arrival !== null) arrival += offset;
  if (departure !== null) {
    departure += offset;
    if (arrival !== null && departure < arrival) departure += DAY;
  }
  return { arrival, departure };
}

/** The typical running time between two places next to each other, from the trains. */
export function runTimes(pkg: Package): (a: string, b: string) => number {
  const samples = new Map<string, number[]>();
  for (const train of pkg.trains ?? []) {
    for (let i = 1; i < train.calls.length; i++) {
      const a = train.calls[i - 1] as Call;
      const b = train.calls[i] as Call;
      const start = times(a).departure ?? times(a).arrival;
      const end = times(b).arrival ?? times(b).departure;
      if (start === null || end === null || end <= start || end - start > 240) continue;
      const key = pair(a.place, b.place);
      samples.set(key, [...(samples.get(key) ?? []), end - start]);
    }
  }
  const typical = new Map([...samples].map(([key, values]) => [key, median(values) as number]));
  const fallback = median([...typical.values()]) ?? 5;
  return (a, b) => typical.get(pair(a, b)) ?? fallback;
}

export type Line = { id: string; name: string; places: string[]; distances: number[] | null; color: string | null };

/** The plan's sheets, its explicit graph order, or a line inferred from the sections. */
export function lines(pkg: Package): Line[] {
  const pages = pkg.display?.graph_pages ?? [];
  if (pages.length) {
    return pages.map((page) => ({ id: page.id, name: page.number ? `${page.number} · ${page.name}` : page.name, places: page.places, distances: page.distances ?? null, color: page.color ?? null }));
  }
  const names = new Map(pkg.places.map((place) => [place.id, place.name]));
  const single = (places: string[]): Line[] => [{
    id: "linjen", name: `${names.get(places[0]!)}–${names.get(places.at(-1)!)}`, places, distances: null, color: null,
  }];
  // An incomplete order can still indicate sides for a box. It must not drop
  // stations from the only sheet shown in Graf, the printout and Tågdiagram.
  const order = pkg.display?.graph_order;
  if (order && order.length >= 2 && order.length === names.size &&
    new Set(order).size === names.size && order.every(place => names.has(place))) return single([...order]);
  // Without the plan's lines: the longest way through the sections' parts.
  const next = new Map<string, Set<string>>();
  const link = (a: string, b: string) => next.set(a, new Set([...(next.get(a) ?? []), b]));
  for (const section of pkg.sections ?? []) {
    for (const part of section.parts ?? []) {
      link(part.from_place, part.to_place);
      link(part.to_place, part.from_place);
    }
  }
  const longest = (from: string, seen: Set<string>): string[] => {
    seen.add(from);
    let best = [from];
    for (const other of next.get(from) ?? []) {
      if (seen.has(other)) continue;
      const way = [from, ...longest(other, seen)];
      if (way.length > best.length) best = way;
    }
    seen.delete(from);
    return best;
  };
  let way: string[] = [];
  for (const place of next.keys()) {
    if ((next.get(place)?.size ?? 0) > 1) continue;
    const candidate = longest(place, new Set());
    if (candidate.length > way.length) way = candidate;
  }
  if (way.length < 2) way = pkg.places.map((place) => place.id);
  const original = [...names.keys()];
  if (way.length && original.indexOf(way[0]!) > original.indexOf(way.at(-1)!)) way.reverse();
  return single(way);
}

/** The weekdays the meet's game week covers, in order. */
export function trafficDays(pkg: Package): string[] {
  const week = (pkg.meet as { traffic_week?: { start_weekday: string; days: number } | null }).traffic_week ?? { start_weekday: "mon", days: 1 };
  const start = WEEK.indexOf(week.start_weekday as (typeof WEEK)[number]);
  const result: string[] = [];
  for (let i = 0; i < Math.min(week.days, 7); i++) result.push(WEEK[(start + i) % 7] as string);
  return result;
}

// Use the plan's track count, including sections whose intermediate halts
// the selected graph page omits. Never draw across a different branch.
export function lineSections(pkg: Package, line: Line) {
  const halts = new Set(pkg.places.filter(place => place.kind === "halt").map(place => place.id));
  const shown = new Set(line.places);
  const bridges: string[][] = [];
  const sections = (pkg.sections ?? []).map(section => ({
    id: section.id,
    double: section.tracks === "double",
    path: [section.place_a, ...(section.parts ?? []).map(part => part.to_place)],
    places: new Set([section.place_a, section.place_b,
      ...(section.parts ?? []).flatMap(part => [part.from_place, part.to_place])]),
  }));
  const bands: { from: string; to: string }[] = [];
  const ids = new Set<string>();
  for (let i = 1; i < line.places.length; i++) {
    const from = line.places[i - 1]!, to = line.places[i]!;
    const matches = sections.filter(s => s.places.has(from) && s.places.has(to));
    for (const section of matches) {
      ids.add(section.id);
      // Lövhult need not have a row on the Åsen–Mellanå sheet. Keep the
      // order from the actual section, not just membership on the page.
      const a = section.path.indexOf(from), b = section.path.indexOf(to);
      if (a < 0 || b < 0 || Math.abs(a - b) < 2) continue;
      const path = section.path.slice(Math.min(a, b), Math.max(a, b) + 1);
      if (path.slice(1, -1).every(p => halts.has(p) && !shown.has(p))) bridges.push(path, [...path].reverse());
    }
    if (!matches.length || !matches.every(s => s.double)) continue;
    const previous = bands.at(-1);
    if (previous?.to === from) previous.to = to;
    else bands.push({ from, to });
  }
  const through: Through = (from, via, to) => bridges.some(path => {
    if (path[0] !== from || path.at(-1) !== to) return false;
    let i = 0;
    for (const place of via) {
      i = path.indexOf(place, i + 1);
      if (i < 1 || i === path.length - 1) return false;
    }
    return true;
  });
  return { ids, bands, through };
}

type Through = (from: string, via: string[], to: string) => boolean;
export type Point = [minute: number, row: number, call: Call];

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function timeline(train: Train) {
  // Match Planering's timeline, also for older calls whose times roll back without
  // an explicit day_offset. A run can continue for more than one day.
  let last = 0;
  const calls = train.calls.map((call) => {
    // Ignore malformed times still being edited in Data before comparing
    // the two clock values. A typo must not move the following visits.
    let { arrival, departure } = times({
      day_offset: call.day_offset,
      arrival: call.arrival && clockTime.test(call.arrival) ? call.arrival : null,
      departure: call.departure && clockTime.test(call.departure) ? call.departure : null,
    });
    const first = arrival ?? departure;
    if (first !== null) {
      const shift = Math.max(0, Math.ceil((last - first) / DAY)) * DAY;
      if (arrival !== null) arrival += shift;
      if (departure !== null) departure += shift;
      last = departure ?? arrival ?? last;
    }
    return { call, arrival, departure };
  });
  return { calls, last };
}

/** A stop can start before midnight and end the following day. Resolve the
 * whole route before picking a single visit or a part of a driver's duty. */
export function callDays(train: Train) {
  const day = (minute: number | null) => minute === null ? 0 : Math.floor(minute / DAY);
  return new Map(timeline(train).calls.map(({ call, arrival, departure }) => [
    call, { arrival: day(arrival), departure: day(departure) },
  ]));
}

/** The runs of one train along the line on a day: points of [minute, row]. A train from the day
 * before that runs on past midnight comes in at the left edge. */
export function runs(train: Train, rows: Map<string, number>, day: string, through?: Through): Point[][] {
  // Call times have minute precision. The next midnight belongs to the next sheet.
  return runsBetween(train, rows, day, 0, DAY - 1, through).map(run => run.points);
}

/** The window is in minutes from the start of the traffic day, inclusive.
 * Only runs starting on day zero can own that day's recorded departures.
 * A later piece of a route may have no visible point before midnight. */
export function runsBetween(train: Train, rows: Map<string, number>, day: string, start: number, end: number, through?: Through) {
  const index = WEEK.indexOf(day as (typeof WEEK)[number]);
  const days = train.days as string[];
  const { calls, last } = timeline(train);
  const result: { offset: number; points: Point[] }[] = [];
  const first = Math.ceil((start - last) / DAY);
  const final = Math.floor(end / DAY);
  if (index < 0 || !Number.isSafeInteger(first) || !Number.isSafeInteger(final)) return result;
  for (let offset = final; offset >= first; offset--) {
    const weekday = WEEK[(index + 7 + offset % 7) % 7];
    if (!weekday || !days.includes(weekday)) continue;
    const shift = offset * DAY;
    let current: Point[] = [];
    const missing: string[] = [];
    const add = () => {
      if (current.length > 1 && current[0]![0] <= end && current[current.length - 1]![0] >= start) {
        result.push({ offset, points: current });
      }
    };
    for (const { call, arrival, departure } of calls) {
      const row = rows.get(call.place);
      if (row === undefined) {
        if (current.length) missing.push(call.place);
        continue;
      }
      if (missing.length) {
        if (!through?.(current.at(-1)![2].place, missing, call.place)) {
          add();
          current = [];
        }
        missing.length = 0;
      }
      if (arrival !== null) current.push([arrival + shift, row, call]);
      if (departure !== null && departure !== arrival) current.push([departure + shift, row, call]);
    }
    add();
  }
  return result;
}

/** A finding as a mark in the graph: a ring at a moment, or a band between two places. */
type Interval = { day: string; start: number; end: number };
type Finding = { id?: string; severity: string; message: string; code: string; refs?: string[]; line_intervals?: Interval[] };
export type Mark = {
  number: number; severity: string; message: string;
  place?: string; minute?: number | null; singleVisit?: boolean; days?: string[]; from?: string; to?: string;
  section?: string[]; intervals?: Interval[];
  visits?: string[];
};

type Visit = { train: Train; call: Call };

/** Same half-open station occupation as PLAN-35 B in planering/check.py.
 * A visit crossing the week boundary also meets visits early on Monday. */
function occupations({ train, call }: Visit): [number, number][] {
  const { arrival, departure } = times(call);
  const first = arrival ?? departure;
  if (first === null) return [];
  const duration = call.stops === false ? 1 : (departure ?? first) - first;
  if (duration <= 0) return [];
  const week = WEEK.length * DAY;
  const result: [number, number][] = [];
  for (const day of train.days as (typeof WEEK)[number][]) {
    const start = (WEEK.indexOf(day) * DAY + first) % week;
    const end = start + duration;
    result.push([start, end]);
    if (end > week) result.push([start - week, end - week]);
  }
  return result;
}

function trackOverlap(a: Visit, b: Visit) {
  const days = new Set<string>();
  let minute: number | null = null;
  const other = occupations(b);
  for (const [start, end] of occupations(a)) {
    for (const [from, to] of other) {
      const at = Math.max(start, from);
      if (at < 0 || at >= Math.min(end, to)) continue;
      days.add(WEEK[Math.floor(at / DAY)] as string);
      minute = at % DAY;
    }
  }
  return { minute, days: WEEK.filter((day) => days.has(day)) };
}

export function marksOf(pkg: Package, findings: Finding[], lineVisits?: Record<string, string[]>): Mark[] {
  const calls = new Map<string, Visit>();
  const sections = new Map((pkg.sections ?? []).map((s) => [s.id, s]));
  for (const train of pkg.trains ?? []) for (const call of train.calls) calls.set(call.id, { train, call });
  return findings.map((finding, index) => {
    const refs = finding.refs ?? [];
    const mark: Mark = { number: index + 1, severity: finding.severity, message: finding.message };
    if (finding.code === "single_track_conflict" || finding.code === "close_following") {
      // PLAN-35 A and C come from the server. Older packages have no intervals.
      // Don't guess from the train's first day or parse a translated description.
      const section = sections.get(refs[4] ?? "");
      if (!section || section.place_a !== refs[0] || section.place_b !== refs[1]) return mark;
      mark.from = section.place_a;
      mark.to = section.place_b;
      mark.section = [mark.from, ...(section.parts ?? []).slice(1).map((part) => part.from_place), mark.to];
      mark.intervals = (finding.line_intervals ?? []).filter(({ day, start, end }) =>
        WEEK.some((d) => d === day) && start >= 0 && start < end && end <= DAY);
      mark.days = [...new Set(mark.intervals.map((p) => p.day))];
      // Only the check knows which calls bound each run. Matching the
      // section's places also finds earlier visits and misses skipped stops.
      const visits = finding.id && lineVisits?.[finding.id];
      if (Array.isArray(visits) && mark.days.length && refs[2] !== refs[3]) {
        const ids = [...new Set(visits)];
        const trains = ids.map(id => calls.get(id)?.train.id);
        const a = trains.filter(id => id && id === refs[2]).length;
        const b = trains.filter(id => id && id === refs[3]).length;
        if (a >= 2 && b >= 2 && a + b === ids.length) mark.visits = ids;
      }
    } else if (finding.code === "no_section") {
      mark.from = refs[0];
      mark.to = refs[1];
    } else if (finding.code === "track_conflict") {
      const hit = calls.get(refs[1] ?? "");
      mark.place = refs[0];
      if (refs.length >= 3) {
        const other = calls.get(refs[2] ?? "");
        if (hit && other && hit.train !== other.train && hit.call.place === mark.place && other.call.place === mark.place) {
          Object.assign(mark, trackOverlap(hit, other));
          if (mark.days?.length && hit.call.track === other.call.track) mark.visits = [hit.call.id, other.call.id];
        }
      } else if (hit && hit.call.place === mark.place) {
        // Older findings may have just one visit.
        mark.singleVisit = true;
        const { arrival, departure } = times(hit.call);
        mark.minute = arrival ?? departure;
        mark.days = hit.train.days;
      }
    }
    return mark;
  });
}

export function onLine(mark: Mark, line: Line): boolean {
  if (mark.section) {
    const a = line.places.indexOf(mark.from ?? "");
    const b = line.places.indexOf(mark.to ?? "");
    if (a < 0 || b < 0 || a === b) return false;
    // Both orientations, including sheets that omit intermediate halts. A branch
    // between the same endpoints is a different section.
    const span = line.places.slice(Math.min(a, b), Math.max(a, b) + 1);
    if (a > b) span.reverse();
    let at = -1;
    for (const id of span) {
      at = mark.section.indexOf(id, at + 1);
      if (at === -1) return false;
    }
    return true;
  }
  if (mark.from !== undefined) return line.places.includes(mark.from) && line.places.includes(mark.to ?? "");
  return mark.place !== undefined && line.places.includes(mark.place);
}
