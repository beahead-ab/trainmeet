// The same paths as Graf. Count a train once in each half hour in which it
// moves between places. Waiting at a platform is not time on the line.
import { DAY, WEEK, runs } from "@trainmeet/hubben";
import type { Package, Weekday } from "./api";

export type Movement = { from: number; to: number; number: string };
export type TrafficDay = { day: Weekday; index: number; counts: number[]; moves: Movement[] };

export function trafficWeek(pkg: Package, today: Weekday, gameDay: number): TrafficDay[] {
  const rows = new Map((pkg.places ?? []).map((p, index) => [p.id, index]));
  // The dispatcher may start on a different weekday from the planned one.
  const current = WEEK.indexOf(today);
  const numberOfDays = Math.min(31, Math.max(1, pkg.meet.traffic_week?.days ?? 1, gameDay));
  const first = Math.max(1, gameDay - numberOfDays + 1);
  const byDay = new Map<Weekday, Pick<TrafficDay, "counts" | "moves">>();
  return Array.from({length: numberOfDays}, (_, i) => {
    const index = first + i;
    const day = WEEK[(current + (index - gameDay) % 7 + 7) % 7]!;
    const known = byDay.get(day);
    if (known) return {day, index, ...known};
    const counts: number[] = Array(48).fill(0);
    const moves: Movement[] = [];
    for (const train of pkg.trains ?? []) {
      if (!train.calls?.length || !train.days?.length) continue;
      const used = new Set<number>();
      for (const path of runs(train, rows, day)) {
        for (let j = 1; j < path.length; j++) {
          const [start, a] = path[j - 1]!;
          const [end, b] = path[j]!;
          const from = Math.max(0, start);
          const to = Math.min(DAY, end);
          if (a === b || to <= from) continue;
          moves.push({from, to, number: train.number});
          for (let slot = Math.floor(from / 30); slot * 30 < to; slot++) used.add(slot);
        }
      }
      for (const slot of used) counts[slot] = (counts[slot] ?? 0) + 1;
    }
    byDay.set(day, {counts, moves});
    return {day, index, counts, moves};
  });
}

export function runningAt(day: TrafficDay, minute: number): string[] {
  return day.moves.filter(m => m.from <= minute && minute < m.to).map(m => m.number);
}
