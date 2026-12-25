import { callDays, clock, DAY, minutes, type Leg, type Now, type Package } from "@trainmeet/hubben";
import { useMemo, useState } from "react";
import { LANGUAGE, type Language } from "@trainmeet/design";

const TEXT = {
  sv: {
    title: "Tidtabell", times: "Planerade tider", search: "Tågnummer eller station",
    trains: (n: number) => `${n} tåg`, empty: "Inget tåg matchar sökningen.", none: "Ingen tidtabell för dagen.",
    more: "Hela tidtabellen", less: "Visa bara de närmaste", station: "Station", arrives: "Ank.", leaves: "Avg.",
    manual: "Körs manuellt", passes: "Passerar", later: (days: number) => days === 1 ? "Nästa dag" : `${days} dagar senare`,
    requested: "Väntar på svar", cleared: "Klart", on_the_way: "På linjen", arrived: "Framme",
  },
  en: {
    title: "Timetable", times: "Planned times", search: "Train number or station",
    trains: (n: number) => n === 1 ? "1 train" : `${n} trains`, empty: "No trains match your search.", none: "No timetable for this day.",
    more: "Full timetable", less: "Show only the nearest trains", station: "Station", arrives: "Arr.", leaves: "Dep.",
    manual: "Run manually", passes: "Passes", later: (days: number) => days === 1 ? "Next day" : `${days} days later`,
    requested: "Waiting for an answer", cleared: "Cleared", on_the_way: "On the line", arrived: "Arrived",
  },
};
type Words = typeof TEXT.sv;
const fold = (value: string) => value.trim().normalize().toLowerCase();

// Use the running version (including changes) and Drift's weekday. Stops along
// a section and manual trains need not appear in the list of clearance legs.
export function dayTrains(pkg: Package, day: Now["traffic_day"]) {
  const names = new Map(pkg.places.map(place => [place.id, place.name]));
  return (pkg.trains ?? []).filter(train => train.days.includes(day)).map(train => {
    const days = callDays(train);
    const visits = train.calls.map(call => {
      const offset = days.get(call)!;
      const arrival = minutes(call.arrival);
      const departure = minutes(call.departure);
      return {
        id: call.id, place: call.place, station: names.get(call.place) ?? call.place,
        arrival: arrival === null ? null : arrival + offset.arrival * DAY,
        departure: departure === null ? null : departure + offset.departure * DAY,
        passes: call.stops === false,
      };
    });
    const first = visits[0], last = visits.at(-1);
    const starts = first?.departure ?? first?.arrival ?? null;
    const ends = last?.arrival ?? last?.departure ?? null;
    const service = [train.operator, train.train_type].filter(Boolean).join(" ");
    return { id: train.id, number: train.number, manual: train.manual, service, starts, ends, visits };
  }).sort((a, b) => (a.starts ?? Infinity) - (b.starts ?? Infinity));
}
type Row = ReturnType<typeof dayTrains>[number];
type State = "on_the_way" | "requested" | "cleared" | "arrived" | null;

// Match a specific visit. The number can be shared (F9), the route can
// return to the same station, and the incoming list is ordered by time.
function observed(row: Row, byVisit: Map<string, Leg>): State {
  for (let i = row.visits.length - 1; i >= 0; i--) {
    const leg = byVisit.get(row.visits[i]!.id);
    if (leg?.train !== row.id || leg.state === "planned") continue;
    if (leg.state === "arrived") {
      return leg.to_place === row.visits.at(-1)?.place && !row.visits.slice(i + 1).some(v => byVisit.has(v.id)) ? "arrived" : null;
    }
    if (leg.state === "requested" || leg.state === "cleared" || leg.state === "on_the_way") return leg.state;
  }
  return null;
}

export function selectTrains(rows: Row[], now: Now, query: string, all: boolean) {
  const needle = fold(query);
  const byVisit = new Map(now.legs.map(leg => [leg.leg, leg]));
  const matches = rows.flatMap(row => {
    const visit = needle ? row.visits.find(v => fold(v.station).includes(needle)) : undefined;
    if (needle && !visit && !fold(row.number).includes(needle)) return [];
    const time = visit ? visit.arrival ?? visit.departure : row.starts;
    return [{ ...row, time, state: observed(row, byVisit) }];
  });
  // The first train to leave its origin need not be the first one at the
  // requested station. A manual train without a time still belongs in the list.
  if (needle) matches.sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
  const minute = Math.floor(now.clock.seconds / 60);
  const upcoming = matches.filter(row => row.state !== "arrived" && (row.state !== null || row.ends === null || row.ends >= minute));
  const shown = all || needle ? matches : upcoming.length ? upcoming.slice(0, 4) : matches.slice(-4);
  return { shown, toggle: !needle && (all || shown.length < matches.length) };
}

function Time({ value, t }: { value: number | null; t: Words }) {
  if (value === null) return <span>–</span>;
  const days = Math.floor(value / DAY);
  return <span className="tidtabell-tid">{clock(value)}{days > 0 && <sup title={t.later(days)}>+{days}</sup>}</span>;
}

function TrainRow({ row, t, query, stale }: { row: Row & { state: State }; t: Words; query: string; stale: boolean }) {
  const [open, setOpen] = useState(false);
  const first = row.visits[0], last = row.visits.at(-1);
  const via = query ? row.visits.slice(1, -1).filter(v => fold(v.station).includes(query)) : [];
  const station = (visit: Row["visits"][number]) => query && fold(visit.station).includes(query)
    ? <mark>{visit.station}</mark> : visit.station;
  return (
    <details className="tidtabell-tag" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="tidtabell-nr"><b>{row.number}</b>{row.service && <small>{row.service}</small>}</span>
        {first && <span className="tidtabell-plats"><Time value={row.starts} t={t} /><span>{station(first)}</span></span>}
        {last && last !== first && <span className="tidtabell-plats"><Time value={row.ends} t={t} /><span>{station(last)}</span></span>}
        <span className="tidtabell-lage">
          {row.manual && <small>{t.manual}</small>}
          {!stale && row.state && <strong data-lage={row.state}>{t[row.state]}</strong>}
        </span>
        {via.map(visit => (
          <span className="tidtabell-via" key={visit.id}>
            {station(visit)}
            {visit.passes && <small>{t.passes}</small>}
            <span>
              <Time value={visit.arrival ?? visit.departure} t={t} />
              {visit.arrival !== null && visit.departure !== null && visit.arrival !== visit.departure &&
                <> – <Time value={visit.departure} t={t} /></>}
            </span>
          </span>
        ))}
      </summary>
      {open && (
        <table aria-label={`${row.number} · ${t.times}`}>
          <thead><tr><th>{t.station}</th><th>{t.arrives}</th><th>{t.leaves}</th></tr></thead>
          <tbody>
            {row.visits.map(visit => (
              <tr key={visit.id}>
                <th scope="row">{station(visit)}{visit.passes && <small>{t.passes}</small>}</th>
                <td><span aria-hidden="true">{t.arrives}</span><Time value={visit.arrival} t={t} /></td>
                <td><span aria-hidden="true">{t.leaves}</span><Time value={visit.departure} t={t} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}

export function Tidtabell({ pkg, now, language = LANGUAGE, stale }: { pkg: Package; now: Now; language?: Language; stale: boolean }) {
  const t = TEXT[language];
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1100px)").matches);
  const rows = useMemo(() => dayTrains(pkg, now.traffic_day), [pkg, now.traffic_day]);
  const { shown, toggle } = useMemo(() => selectTrains(rows, now, query, all), [rows, now, query, all]);
  return (
    <details className="tidtabell" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary><b>{t.title}</b> <span className="liten">· {t.trains(rows.length)}</span></summary>
      {rows.length ? (
        <>
          <div className="tidtabell-sok">
            <input type="search" aria-label={t.search} placeholder={t.search} value={query} onChange={event => setQuery(event.target.value)} />
            <span className="liten" role="status">{t.times} · {t.trains(shown.length)}</span>
            {toggle && (
              <button className="tm-knapp" type="button" aria-expanded={all} aria-controls="dagens-tag" onClick={() => setAll(!all)}>
                {all ? t.less : t.more}
              </button>
            )}
          </div>
          <div id="dagens-tag">
            {shown.map(row => <TrainRow key={row.id} row={row} t={t} query={fold(query)} stale={stale} />)}
            {!shown.length && <p>{t.empty}</p>}
          </div>
        </>
      ) : <p>{t.none}</p>}
    </details>
  );
}
