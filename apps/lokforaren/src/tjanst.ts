import type { Package, Weekday } from "@trainmeet/hubben";
import { trainsOf, type ServiceOffer } from "./api";

export type DayPlan = Package & { trafficDay?: Weekday };
type Train = NonNullable<Package["trains"]>[number];
type Leg = NonNullable<NonNullable<Package["duties"]>[number]["legs"]>[number];
type Part = { train: Train; calls: Train["calls"]; leg?: Leg };

/** Same leg boundaries as drift/drivers.py. Match by id even when the number
 * runs twice. The service, vehicles and map share the same traffic day. */
export function partsOf(pkg: DayPlan, offer: ServiceOffer): Part[] {
  const trains = (pkg.trains ?? []).filter(train => !pkg.trafficDay || train.days.includes(pkg.trafficDay));
  const ids = new Map(trains.map(train => [train.id, train]));
  const ref = offer.service;
  if (ref.kind === "duty") {
    const duty = pkg.duties?.find(d => d.id === ref.id);
    const parts = (duty?.legs ?? []).flatMap(leg => {
      const train = ids.get(leg.train);
      if (!train) return [];
      const from = train.calls.findIndex(call => call.id === leg.from_call);
      const to = train.calls.findIndex(call => call.id === leg.to_call);
      // A damaged reference must never expand to a whole train.
      if (from < 0 || to < from) return [];
      return [{ train, calls: train.calls.slice(from, to + 1), leg }];
    });
    // Older hubs do not report the traffic day with the package. A duty
    // whose legs have different calendars cannot be reconstructed safely.
    if (!pkg.trafficDay && parts.length > 1) {
      const calendars = new Set(parts.map(part => [...part.train.days].sort().join(",")));
      if (calendars.size > 1) return [];
    }
    return parts;
  }
  if (ref.kind === "train") {
    const train = ids.get(ref.id);
    return train ? [{ train, calls: train.calls }] : [];
  }
  // Existing paper fallback for the line and vehicles, only for unique numbers.
  // Never borrow these times for the paper's timetable.
  return trainsOf(offer).flatMap(number => {
    const found = trains.filter(train => train.number === number);
    const train = found.length === 1 ? found[0] : null;
    return train ? [{ train, calls: train.calls }] : [];
  });
}
