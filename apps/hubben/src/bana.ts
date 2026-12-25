// Banöversikten (SKARM-21, H47): the line drawn from the places and sections of the meet package,
// with a train number field per track and per part of a section. Without detection the number
// follows the buttons: the start track, the section at departure, the destination track at
// arrival. Shared by the screens, Nu, Översikt and Deltagarna; without React, so it can be
// tested on its own.
import type { components } from "../../../contracts/types";
import type { Now } from "./api";
import type { Package } from "./andringar";
import { DAY, timeline } from "./graf";
import { LANGUAGE, t } from "./i18n";

type Schemas = components["schemas"];
type Place = Package["places"][number];
type Section = NonNullable<Package["sections"]>[number];
export type Leg = Now["legs"][number];

/** The box of a place that clears, and how much room its tracks take. */
export const BOX_W = 176;
export const HEAD_H = 44;
export const ROW_H = 27;
export const GAP_X = 120;
export const GAP_Y = 76;
export const FOLD_EDGE = 24;
export const FIELD_W = 82;
export const FIELD_H = 22;
const FIELD_SPACE = 16; // 8 on either side for the halt mark and the station edge.

const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const halt = (place: Place | undefined) => place?.kind === "halt";

export type Link = { a: string; b: string; section: Section | null };

/** The links between places that clear: each section, and the way a train runs where no section
 * joins two places (track without clearance). */
export function linksOf(pkg: Package): Link[] {
  const places = new Map(pkg.places.map((place) => [place.id, place]));
  const found = new Map<string, Link>();
  for (const section of pkg.sections ?? []) found.set(pair(section.place_a, section.place_b), { a: section.place_a, b: section.place_b, section });
  for (const train of pkg.trains ?? []) {
    const stops = train.calls.filter((call) => places.has(call.place) && !halt(places.get(call.place))).map((call) => call.place);
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1] as string;
      const b = stops[i] as string;
      if (a !== b && !found.has(pair(a, b))) found.set(pair(a, b), { a, b, section: null });
    }
  }
  return [...found.values()];
}

// Some graph pages continue past the last clearance station. Keep these
// sidings dashed, as in Planering. The halts inside a section already have
// their own mark between its train fields, never another track box.
function endLinks(pkg: Package, mapped?: Set<string>): Link[] {
  const names = new Map(pkg.places.map(p => [p.id, p]));
  const inside = new Set((pkg.sections ?? []).flatMap(section =>
    (section.parts ?? []).flatMap(p => [p.from_place, p.to_place])));
  const found = new Map<string, Link>();
  for (const page of pkg.display?.graph_pages ?? []) {
    for (const line of [page.places, [...page.places].reverse()]) {
      const start = line.findIndex(id => !halt(names.get(id)));
      if (start < 0 || !names.has(line[start]!)) continue;
      for (let i = start; i > 0; i--) {
        const a = line[i]!, b = line[i - 1]!;
        if (inside.has(b) || a === b || (mapped && (!mapped.has(a) || !mapped.has(b)))) break;
        found.set(pair(a, b), { a, b, section: null });
      }
    }
  }
  return [...found.values()];
}

export type Box = { place: Place; x: number; y: number; w: number; h: number; tracks: string[]; band: number };
/** gaps: where the way back runs between one band and the next, by band. */
export type Drawing = { boxes: Map<string, Box>; links: Link[]; width: number; height: number; gaps: number[] };

const trackNames = (place: Place) => (place.kind === "shadow_yard" || halt(place) ? [] : (place.tracks ?? []).map((track) => track.name));
const boxHeight = (place: Place) => halt(place) ? 32 : HEAD_H + Math.max(trackNames(place).length, place.kind === "shadow_yard" ? 1 : 0) * ROW_H + 10;

// Keep the main line and its folds when a siding has free space directly
// below its station. If two branches need the same place use the full grid.
function stationGrid(places: Place[], links: Link[]) {
  const ids = places.map(place => place.id);
  const stations = new Set(places.filter(p => !halt(p)).map(p => p.id));
  const regular = () => ({ grid: gridOf(ids, links), verticalEnds: false });
  if (ids.length === stations.size) return regular();
  const grid = gridOf([...stations], links.filter(l => stations.has(l.a) && stations.has(l.b)));
  const taken = new Set([...grid.values()].map(pos => pos.join(",")));
  for (const { a, b } of links) {
    if (stations.has(b)) continue;
    const pos = grid.get(a);
    if (!pos || grid.has(b)) return regular();
    const slot: [number, number] = [pos[0], pos[1] + 1];
    if (taken.has(slot.join(","))) return regular();
    grid.set(b, slot);
    taken.add(slot.join(","));
  }
  return { grid, verticalEnds: true };
}

/** Where every place that clears stands. The organiser's map when it has all of them
 * (SKARM-17); otherwise the longest way stands level and each branch hangs off on a row of its
 * own, as Bana in Planering draws it. A long line can be broken into bands, like the lines of a
 * text, so that it is drawn larger on a wide screen. */
export function drawing(pkg: Package, bands = 1): Drawing {
  const ids = new Set(pkg.places.filter(p => !halt(p)).map(p => p.id));
  const links = linksOf(pkg).filter(link => ids.has(link.a) && ids.has(link.b));
  const reference = ((pkg.display as { reference_layout?: Record<string, { x: number; y: number }> } | undefined)?.reference_layout ?? {}) as Record<string, { x: number; y: number }>;
  const existing = new Set(links.flatMap(link => [link.a, link.b]));
  const fixed = existing.size > 1 && [...existing].every(id => reference[id]);
  // An extra halt must not switch an existing, complete plan to the
  // automatic grid, or connect an isolated piece beyond a missing point.
  links.push(...endLinks(pkg, fixed ? new Set(Object.keys(reference)) : undefined));
  const used = pkg.places.filter(place => links.some(link => link.a === place.id || link.b === place.id));
  const boxes = new Map<string, Box>();
  const gaps: number[] = [];
  if (used.length > 1 && used.every((place) => reference[place.id])) {
    const xs = used.map((place) => reference[place.id]?.x ?? 0);
    const ys = used.map((place) => reference[place.id]?.y ?? 0);
    const span = Math.max(1, Math.max(...xs) - Math.min(...xs));
    const count = used.filter(p => !halt(p)).length;
    const scale = Math.max(1, ((BOX_W + GAP_X) * Math.max(2, count / 2)) / span);
    for (const place of used) {
      const point = reference[place.id] as { x: number; y: number };
      boxes.set(place.id, { place, x: (point.x - Math.min(...xs)) * scale, y: (point.y - Math.min(...ys)) * scale, w: BOX_W, h: boxHeight(place), tracks: trackNames(place), band: 0 });
    }
  } else {
    const { grid, verticalEnds } = stationGrid(used, links);
    const left = Math.min(...[...grid.values()].map(([column]) => column));
    const columns = Math.max(...[...grid.values()].map(([column]) => column)) - left + 1;
    const per = Math.ceil(columns / Math.max(1, Math.min(bands, columns)));
    const bandOf = (column: number) => Math.floor((column - left) / per);
    // Every halt divides the section into separate number fields. Widen only the
    // gap they share. Keep branches aligned and start each new band at zero.
    const across = new Map<number, number>();
    const below = new Map<string, number>();
    // On a folded tree, branches can use the space beside a tall station.
    // An elbow or a long cross-link needs the full row between its ends.
    let compact = bands > 1 || verticalEnds;
    const doubleFolds = new Set<number>();
    const haltFolds = new Set<number>();
    for (const { a, b, section } of links) {
      const count = section?.parts?.length ?? 0;
      const [ca, ra] = grid.get(a)!;
      const [cb, rb] = grid.get(b)!;
      if (Math.abs(ca - cb) + Math.abs(ra - rb) !== 1) compact = false;
      if (ca === cb && Math.abs(ra - rb) === 1) {
        // A dashed siding only needs a short stem. Keep the full space
        // for a train field between stations on the same column.
        below.set(`${ca},${Math.min(ra, rb)}`, !section && !ids.has(b) ? 18 : GAP_Y);
      }
      if (bandOf(ca) !== bandOf(cb)) {
        const fold = Math.min(bandOf(ca), bandOf(cb));
        if (section?.tracks === "double") doubleFolds.add(fold);
        if (count > 1) haltFolds.add(fold);
        continue;
      }
      if (count < 2) continue;
      if (ra === rb && Math.abs(ca - cb) === 1) {
        const col = Math.min(ca, cb);
        across.set(col, Math.max(across.get(col) ?? GAP_X, count * (FIELD_W + FIELD_SPACE)));
      } else if (ca === cb && Math.abs(ra - rb) === 1) {
        const key = `${ca},${Math.min(ra, rb)}`;
        below.set(key, Math.max(below.get(key) ?? GAP_Y, count * (FIELD_H + FIELD_SPACE)));
      }
    }
    const x = new Map<number, number>();
    for (let col = left; col < left + columns; col++) {
      x.set(col, (col - left) % per === 0 ? 0 : x.get(col - 1)! + BOX_W + (across.get(col - 1) ?? GAP_X));
    }
    // Keep each horizontal stretch level, including the two ends of a branch.
    const rows = new Map<string, Place[]>();
    for (const place of used) {
      const [column, row] = grid.get(place.id) as [number, number];
      const key = `${bandOf(column)},${row}`;
      const group = rows.get(key) ?? [];
      group.push(place);
      rows.set(key, group);
    }
    const order = [...rows.keys()].map((key) => key.split(",").map(Number) as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const free = new Map<number, number>();
    const top = new Map<string, number>();
    let bottom = 0;
    let start = 0;
    let band = 0;
    for (const [b, row] of order) {
      if (b !== band) {
        // Leave room for the clearance and reminder above the return
        // track (104 units) and the name of a halt below it.
        const extra = doubleFolds.has(band) ? ROW_H : 0;
        gaps[band] = bottom + GAP_Y - 40 + extra / 2;
        // A halt on the bend and the check-ins above the next row must
        // fit together. A driver coming or going must not move any track.
        start = bottom + GAP_Y + extra + (haltFolds.has(band) ? ROW_H : 0);
        bottom = start;
        band = b;
      }
      const group = rows.get(`${b},${row}`)!;
      // Independent sidings need no horizontal alignment. Keep their
      // halts close to the station, also when swiping one column at a time.
      const independent = (p: Place) => compact && verticalEnds && halt(p);
      const y = compact ? Math.max(start, ...group.map(p => independent(p) ? start : free.get(grid.get(p.id)![0]) ?? start)) : bottom;
      let height = 0;
      let clearance = GAP_Y;
      for (const place of group) {
        const column = grid.get(place.id)![0];
        const h = boxHeight(place);
        const gap = below.get(`${column},${row}`) ?? (compact && verticalEnds ? 24 : GAP_Y);
        const at = independent(place) ? free.get(column) ?? start : y;
        free.set(column, at + h + gap);
        height = Math.max(height, at - y + h);
        clearance = Math.max(clearance, gap);
        top.set(place.id, at);
      }
      bottom = Math.max(bottom, y + height + (compact ? GAP_Y : clearance));
    }
    // Keep the reading order from the plan, also when the line folds on resize.
    for (const place of used) {
      const column = grid.get(place.id)![0];
      boxes.set(place.id, { place, x: x.get(column)!, y: top.get(place.id)!, w: BOX_W, h: boxHeight(place), tracks: trackNames(place), band: bandOf(column) });
    }
  }
  const all = [...boxes.values()];
  return {
    boxes,
    links: links.filter((link) => boxes.has(link.a) && boxes.has(link.b)),
    width: Math.max(0, ...all.map((box) => box.x + box.w)),
    height: Math.max(0, ...all.map((box) => box.y + box.h)),
    gaps,
  };
}

/** Fit the line, including the edges of the return track and the room for requests. */
export function fitDrawing(pkg: Package, aspect: number, extra: number, margin: (drawn: Drawing) => number): Drawing {
  let best = drawing(pkg);
  let scale = 0;
  for (let bands = 1; bands <= 3; bands++) {
    const drawn = bands === 1 ? best : drawing(pkg, bands);
    if (bands > 1 && !drawn.gaps.length) break;
    // A long section may need more fields than fit across a return
    // track. Two links cannot share the same return track either.
    const used = new Set<number>();
    if (drawn.links.some(link => {
      const a = drawn.boxes.get(link.a)!;
      const b = drawn.boxes.get(link.b)!;
      if (a.band === b.band) return false;
      const [first, second] = a.band < b.band ? [a, b] : [b, a];
      if (used.has(first.band) || second.band !== first.band + 1) return true;
      used.add(first.band);
      // The inner rail of a double track turns half a row sooner at each end.
      const width = first.x + first.w + 2 * FOLD_EDGE - second.x - (link.section?.tracks === "double" ? ROW_H : 0);
      return width < (link.section?.parts?.length || 1) * (FIELD_W + FIELD_SPACE);
    })) continue;
    const fits = Math.min(aspect / (drawn.width + 2 * margin(drawn)), 1 / (drawn.height + extra));
    if (fits > scale * 1.05) {
      scale = fits;
      best = drawn;
    }
  }
  // When the height sets the scale, use the remaining width for stations and
  // approaches. Keep the rails, text and arrows at their natural proportions.
  if (best.gaps.length) {
    const room = aspect * (best.height + extra) - 2 * margin(best);
    const spread = Math.min(1.5, room / best.width);
    if (spread > 1) {
      for (const box of best.boxes.values()) {
        box.x *= spread;
        box.w *= spread;
      }
      best.width *= spread;
    }
  }
  return best;
}

/** [column, row] for each place: the longest way on row 0, each branch on a free row. */
export function gridOf(order: string[], links: Link[]): Map<string, [number, number]> {
  const next = new Map<string, string[]>(order.map((id) => [id, []]));
  for (const link of links) {
    next.get(link.a)?.push(link.b);
    next.get(link.b)?.push(link.a);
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
  let main: string[] = [];
  for (const id of order) {
    if ((next.get(id)?.length ?? 0) > 1) continue;
    const way = longest(id, new Set());
    if (way.length > main.length) main = way;
  }
  if (!main.length && order.length) main = [order[0] as string];
  if (main.length && order.indexOf(main[0] as string) > order.indexOf(main[main.length - 1] as string)) main.reverse();
  const at = new Map<string, [number, number]>();
  const taken = new Set<string>();
  const claim = (id: string, column: number, row: number) => {
    at.set(id, [column, row]);
    taken.add(`${column},${row}`);
  };
  main.forEach((id, i) => claim(id, i, 0));
  const queue = [...main];
  while (queue.length) {
    const from = queue.shift() as string;
    const [column, row] = at.get(from) as [number, number];
    for (const first of next.get(from) ?? []) {
      if (at.has(first)) continue;
      const chain = [first];
      let previous = from;
      for (;;) {
        const last = chain[chain.length - 1] as string;
        const onward = (next.get(last) ?? []).filter((other) => other !== previous && !at.has(other) && !chain.includes(other));
        if (onward.length !== 1 || (next.get(last)?.length ?? 0) > 2) break;
        previous = last;
        chain.push(onward[0] as string);
      }
      // A branch goes down from where it leaves, then on sideways on its own row.
      let branchRow = row + 1;
      const free = (r: number) => chain.every((_, k) => !taken.has(`${column + k},${r}`));
      while (!free(branchRow)) branchRow++;
      chain.forEach((id, k) => claim(id, column + k, branchRow));
      queue.push(...chain);
    }
  }
  const bottom = Math.max(0, ...[...at.values()].map(([, r]) => r)) + 1;
  let spare = 0;
  for (const id of order) if (!at.has(id)) claim(id, spare++, bottom);
  return at;
}

// --- Where the trains are ------------------------------------------------------------------------

export type TrackState = "here" | "requested" | "cleared" | "coming" | "ends";
export type OnTrack = {
  train: string; number: string; state: TrackState; toward: string | null;
  at: string | null; stabling?: string | null;
};
export type OnSection = { train: string; number: string; state: "requested" | "cleared" | "occupied"; from: string; to: string; leg: Leg; progress: number };

export type Traffic = {
  tracks: Map<string, Map<string, OnTrack[]>>;
  yards: Map<string, number>;
  sections: Map<string, OnSection[]>;
  online: Leg[];
  cleared: Leg[];
  requested: Leg[];
  ends: Leg[];
};

export const minutesOf = (text: string | null | undefined) => (text ? Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5)) : null);
/** Minutes from a to b on the clock, the short way round midnight. */
export const between = (a: number, b: number) => ((b - a + 2160) % 1440) - 720;

// At 00:01 a call at 00:05 may still be 24 hours away. Drift counts seconds
// past midnight until Starta ny dag. Match both the visit and the timetable
// time before using the package's day (including a stop across midnight).
export function minutesInWindow({ time, seconds }: Now["clock"], pkg: Package | null | undefined, from: number, to: number) {
  const clock = minutesOf(time) ?? 0;
  const now = Math.floor(seconds / 60);
  const within = (delta: number) => delta >= from && delta <= to ? delta : null;
  const fallback = (_leg: Leg, minute: number) => within(between(clock, minute));
  if (!pkg || !Number.isSafeInteger(now) || now % DAY !== clock) return fallback;
  const halts = new Set(pkg.places.filter(place => place.kind === "halt").map(place => place.id));
  const trips = new Map<string, { train: string; from: string; to: string; departure: number | null; arrival: number | null }>();
  const pending = new Map(pkg.trains?.map(train => [train.id, train]));
  return (leg: Leg, minute: number) => {
    // Both windows are shorter than half a day. Stabling follows the actual arrival.
    const near = fallback(leg, minute);
    if (near === null || leg.state === "arrived") return near;
    // Resolve each relevant train once. Most trains are outside the window.
    const train = pending.get(leg.train);
    if (train) {
      pending.delete(leg.train);
      const stops = timeline(train).calls.filter(stop => !halts.has(stop.call.place));
      for (let i = 1; i < stops.length; i++) {
        const a = stops[i - 1]!, b = stops[i]!;
        trips.set(a.call.id, { train: train.id, from: a.call.place, to: b.call.place, departure: a.departure, arrival: b.arrival });
      }
    }
    const trip = trips.get(leg.leg);
    // A paper train or a more recent change in Drift may have no matching time.
    if (!trip || trip.train !== leg.train || trip.from !== leg.from_place || trip.to !== leg.to_place) return near;
    const at = leg.state === "on_the_way" ? trip.arrival : trip.departure;
    return at !== null && at % DAY === minute ? within(at - now) : near;
  };
}

/** A train shows at its start track this long before it leaves, and where it ends this long. */
export const SHOWN_BEFORE = 15;
export const SHOWN_AFTER = 10;

/** Drift may still list an earlier leg as planned after a later report.
 * Match visits rather than station names (a route may return to a station).
 * Use the package's call order when known, otherwise Drift's ordered legs.
 * An open request or a train on the line is always shown. */
export function currentLegs(legs: Leg[], pkg?: Package | null) {
  const byTrain = new Map<string, Leg[]>();
  for (const leg of legs) {
    const trip = byTrain.get(leg.train);
    if (trip) trip.push(leg);
    else byTrain.set(leg.train, [leg]);
  }
  const trains = new Map(pkg?.trains?.map(train => [train.id, train]));
  for (const [id, trip] of byTrain) {
    if (trip.length < 2) continue;
    const calls = trains.get(id)?.calls;
    if (calls) {
      const index = new Map(calls.map((call, i) => [call.id, i]));
      if (trip.every(leg => index.has(leg.leg))) trip.sort((a, b) => index.get(a.leg)! - index.get(b.leg)!);
    }
    const end = trip.find(leg => leg.state === "arrived" && leg.terminus);
    let last = -1;
    trip.forEach((leg, i) => { if (leg.state !== "planned") last = i; });
    if (end || last > 0) {
      byTrain.set(id, trip.filter((leg, i) => {
        if (leg.state !== "planned" && leg.state !== "arrived") return true;
        return end ? leg === end : i >= last;
      }));
    }
  }
  return byTrain;
}

/** Where each train stands now: on a track, on a section, or nowhere on the line. */
export function trafficOf(pkg: Package, now: Now): Traffic {
  const calls = new Map((pkg.trains ?? []).flatMap((train) => train.calls.map((call) => [call.id, call] as const)));
  const places = new Map(pkg.places.map((place) => [place.id, place]));
  const clock = minutesOf(now.clock.time) ?? 0;
  const starting = minutesInWindow(now.clock, pkg, 0, SHOWN_BEFORE);
  const traffic: Traffic = { tracks: new Map(), yards: new Map(), sections: new Map(), online: [], cleared: [], requested: [], ends: [] };
  const put = (place: string, track: string | null | undefined, entry: OnTrack) => {
    if (places.get(place)?.kind === "shadow_yard") {
      // As on a numbered track, the destination of a moving train is
      // a prediction. Count it at the station only after arrival.
      if (entry.state === "coming") return;
      traffic.yards.set(place, (traffic.yards.get(place) ?? 0) + 1);
      return;
    }
    const known = trackNames(places.get(place) as Place);
    const name = track && known.includes(track) ? track : (known[0] ?? "");
    const at = traffic.tracks.get(place) ?? new Map<string, OnTrack[]>();
    at.set(name, [...(at.get(name) ?? []), entry]);
    traffic.tracks.set(place, at);
  };
  const onSection = (leg: Leg, state: OnSection["state"]) => {
    const start = minutesOf(leg.departure);
    const end = minutesOf(leg.arrival);
    const progress = start === null || end === null || end === start ? 0.5 : Math.min(1, Math.max(0, between(start, clock) / between(start, end)));
    const list = traffic.sections.get(leg.section) ?? [];
    list.push({ train: leg.train, number: leg.train_number, state, from: leg.from_place, to: leg.to_place, leg, progress });
    traffic.sections.set(leg.section, list);
  };
  for (const legs of currentLegs(now.legs, pkg).values()) {
    const moving = legs.find((leg) => leg.state === "on_the_way");
    const asked = legs.find((leg) => leg.state === "requested" || leg.state === "cleared");
    const start = (leg: Leg) => calls.get(leg.leg)?.track ?? null;
    if (moving) {
      traffic.online.push(moving);
      onSection(moving, "occupied");
      put(moving.to_place, moving.track, { train: moving.train, number: moving.train_number, state: "coming", toward: moving.to_place, at: moving.arrival ?? null });
      continue;
    }
    if (asked) {
      const state = asked.state === "cleared" ? "cleared" : "requested";
      (state === "cleared" ? traffic.cleared : traffic.requested).push(asked);
      onSection(asked, state);
      put(asked.from_place, start(asked), { train: asked.train, number: asked.train_number, state, toward: asked.to_place, at: asked.departure ?? null });
      continue;
    }
    const last = legs.find((leg) => leg.state === "arrived");
    const ahead = legs.find((leg) => leg.state === "planned");
    if (last && ahead) {
      put(last.to_place, last.track, { train: last.train, number: last.train_number, state: "here", toward: ahead.to_place, at: ahead.departure ?? null });
    } else if (last) {
      // A stabling time is a prediction. Only the report frees the track.
      if (last.terminus?.set_aside) continue;
      const at = last.terminus?.arrived_at ?? last.arrival ?? null;
      const arrived = minutesOf(at);
      if (arrived !== null && between(arrived, clock) >= 0 && between(arrived, clock) <= SHOWN_AFTER) {
        traffic.ends.push(last);
        put(last.to_place, last.track, {
          train: last.train, number: last.train_number, state: "ends", toward: null, at,
          stabling: last.terminus?.stabling_at,
        });
      }
    } else if (ahead) {
      const leaves = minutesOf(ahead.departure);
      if (leaves !== null && starting(ahead, leaves) !== null) {
        put(ahead.from_place, start(ahead), { train: ahead.train, number: ahead.train_number, state: "here", toward: ahead.to_place, at: ahead.departure ?? null });
      }
    }
  }
  return traffic;
}

// --- Words ---------------------------------------------------------------------------------------

export const KIND_TEXT: Record<string, string> = {
  manned: "bemannad",
  remote: "fjärrstyrd",
  unmanned: "obemannad · automatiken",
  shadow_yard: "skuggbangård",
  halt: "hållplats",
};

export const KIND_ENGLISH: Record<string, string> = {
  manned: "staffed",
  remote: "remote control",
  unmanned: "unstaffed · automatic",
  shadow_yard: "fiddle yard",
  halt: "halt",
};

/** A section's short name: the plan's number for it, as the stations know it. */
/** The plan's number for the section; a section derived from the station lists has none. */
export const sectionLabel = (section: Section) => (section.source_ids as Record<string, string> | undefined)?.["planning_json"] ?? "";

/** What the section is: begärd or direkt, and dubbel when it is double track. */
export function sectionNote(section: Section, pkg: Package, language: "sv" | "en" = LANGUAGE): string {
  const mode = section.clearance_mode ?? (pkg.meet as Schemas["trainmeet.meet-1"]["meet"]).clearance_mode;
  if (language === "en") return [mode === "direct" ? "direct" : "on request", section.tracks === "double" ? "double" : null].filter(Boolean).join(" · ");
  return [mode === "direct" ? "direkt" : "begärd", section.tracks === "double" ? "dubbel" : null].filter(Boolean).join(" · ");
}

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The line under the meet's name: what is on the line now. */
export function summary(traffic: Traffic): string {
  return [
    plural(traffic.online.length, t("tåg på linjen"), t("tåg på linjen")),
    `${traffic.cleared.length} ${t("klart, inte avgått")}`,
    `${traffic.requested.length} ${t("väntar på svar")}`,
    `${traffic.ends.length} ${t("slutar här")}`,
  ].join(" · ");
}

/** H39: each reminder proves another three real minutes, even at 4×.
 * Pauses and restarts mean we only know a lower bound. */
export const reminderMinutes = (count?: number) => (count ?? 0) * 3;
