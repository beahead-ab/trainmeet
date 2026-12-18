import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useNarrow } from "./useNarrow";
import { nameRows, PlaceName } from "./Platsnamn";
import { DAY, WEEK, lines, runTimes, runs, type Line, type Package as HubPackage } from "@trainmeet/hubben";
import type { Package, ScreenPicture } from "./api";
import { clockSeconds, type ClockReading } from "./Klocka";

// Skärm · Tågdiagram (SKARM-18): three hours of the main line (the plan's graph line with the
// most traffic), from half an hour before now.
// What has run is blue, what is planned grey, and now a yellow line. The window follows the
// clock. Without detection, blue follows the schedule up to now, but only on legs
// that Drift says have actually departed.

type Now = NonNullable<ScreenPicture["now"]>;
export const WINDOW = 180;
export const BEFORE = 30;
const W = 1920;
const H = 860;
const LEFT = 170;
const RIGHT = 50;
const TOP = 50;
const BOTTOM = 60;

const hhmm = (minute: number) => {
  const m = ((Math.floor(minute) % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Where each place stands on the line, from 0 at the top to 1 at the bottom. */
export function rowsOf(pkg: HubPackage, line: Line): Map<string, number> {
  const run = runTimes(pkg);
  const at: number[] = [0];
  for (let i = 1; i < line.places.length; i++) at.push((at[i - 1] as number) + (line.distances ? (line.distances[i] ?? 0) - (line.distances[i - 1] ?? 0) : run(line.places[i - 1] as string, line.places[i] as string)));
  const end = Math.max(1, at[at.length - 1] as number);
  return new Map(line.places.map((place, i) => [place, (at[i] as number) / end]));
}

/** The main line: the plan's graph line where most trains run between its places. */
export function mainLine(pkg: HubPackage): Line | undefined {
  const all = lines(pkg);
  const score = (line: Line) => {
    const on = new Set(line.places);
    let runs = 0;
    for (const train of pkg.trains ?? []) {
      const calls = train.calls.filter((call) => on.has(call.place));
      runs += Math.max(0, calls.length - 1);
    }
    return runs;
  };
  return [...all].sort((a, b) => score(b) - score(a) || b.places.length - a.places.length)[0];
}

// Use the plan's track count, including sections whose intermediate halts
// the selected graph page omits. Never draw across a different branch.
function lineSections(pkg: HubPackage, line: Line) {
  const sections = (pkg.sections ?? []).map(section => ({
    id: section.id,
    double: section.tracks === "double",
    places: new Set([section.place_a, section.place_b,
      ...(section.parts ?? []).flatMap(part => [part.from_place, part.to_place])]),
  }));
  const bands: { from: string; to: string }[] = [];
  const ids = new Set<string>();
  for (let i = 1; i < line.places.length; i++) {
    const from = line.places[i - 1]!, to = line.places[i]!;
    const matches = sections.filter(s => s.places.has(from) && s.places.has(to));
    for (const section of matches) ids.add(section.id);
    if (!matches.length || !matches.every(s => s.double)) continue;
    const previous = bands.at(-1);
    if (previous?.to === from) previous.to = to;
    else bands.push({ from, to });
  }
  return { ids, bands };
}

type XY = readonly [x: number, y: number];

/** Place numbers alongside the visible part of their own path. Avoid other numbers
 * and the yellow time line. A crowded graph must not change the train's times. */
function labels(nowX: number, left: number, right: number) {
  const placed: { x: number; y: number; width: number }[] = [];
  return (points: XY[], number: string) => {
    const width = Math.max(16, 11 * number.length + 4);
    for (let i = 1; i < points.length; i++) {
      const [x0, y0] = points[i - 1]!;
      const [x1, y1] = points[i]!;
      if (x1 < left || x0 > right) continue;
      const start = x0 < left && x1 > x0 ? (left - x0) / (x1 - x0) : 0;
      const end = x1 > right && x1 > x0 ? (right - x0) / (x1 - x0) : 1;
      for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
        const t = start + (end - start) * fraction;
        const px = x0 + t * (x1 - x0), py = y0 + t * (y1 - y0);
        for (const dx of [6, -width - 4]) {
          for (const dy of (y1 >= y0) === (dx > 0) ? [-6, 20] : [20, -6]) {
            const x = px + dx, y = py + dy;
            if (x < left || x + width > right || y < TOP + 10 || y > H - BOTTOM + 4) continue;
            if (x <= nowX + 5 && x + width >= nowX - 5) continue;
            if (placed.some((b) => Math.abs(b.y - y) < 23 && b.x < x + width && x < b.x + b.width)) continue;
            placed.push({ x, y, width });
            return { x, y };
          }
        }
      }
    }
    return null;
  };
}

// SKARM-18. Keep the station names next to the same rows when the three
// hours are wider than the phone. A clock tick must not undo a swipe.
function TimeAxis({ children, places, stale }: { children: (left: number, right: number) => ReactNode; places: ReactNode; stale: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<[number, number]>([LEFT, W]);
  function readArea(area: HTMLDivElement) {
    if (!area.clientWidth) return;
    const unit = W / area.scrollWidth;
    setRange([LEFT + area.scrollLeft * unit, (area.scrollLeft + area.clientWidth) * unit]);
  }
  function showClock() {
    const area = ref.current;
    if (!area?.clientWidth) return;
    const scale = area.scrollWidth / W;
    const column = LEFT * scale;
    const time = (W - LEFT - RIGHT) * scale * BEFORE / WINDOW;
    area.scrollLeft = time - (area.clientWidth - column) / 2;
    readArea(area);
  }
  useLayoutEffect(() => {
    const resize = new ResizeObserver(showClock);
    if (ref.current) resize.observe(ref.current);
    showClock();
    return () => resize.disconnect();
  }, []);
  return (
    <>
      <div className="diagram-hjalp">
        <span>Svep längs tidsaxeln</span>
        <button type="button" onClick={() => { showClock(); ref.current?.focus({ preventScroll: true }); }}>
          {stale ? "Visa senast kända tid" : "Visa aktuell tid"}
        </button>
      </div>
      <div className="diagram-tid" role="region" aria-label="Tidsaxel" tabIndex={0} ref={ref}
        onScroll={event => readArea(event.currentTarget)}
        onKeyDown={event => {
          if (event.key !== "Home" && event.key !== "End") return;
          event.preventDefault();
          const area = event.currentTarget;
          area.scrollLeft = event.key === "Home" ? 0 : area.scrollWidth;
        }}>
        <div className="diagram-yta">
          {children(...range)}
          <svg className="diagram-platser" viewBox={`0 0 ${LEFT} ${H}`} style={{ width: `${100 * LEFT / W}%` }} aria-hidden="true">
            {places}
          </svg>
        </div>
      </div>
    </>
  );
}

export function DiagramView({ picture, pkg, fetchedAt, now, notice }: ClockReading & { pkg: Package | null }) {
  const narrow = useNarrow();
  const seen = picture.now as Now | null | undefined;
  if (!seen || !pkg) return <p className="laddar" role="status">{notice ?? "Hämtar tidtabellen …"}</p>;
  const hub = pkg as unknown as HubPackage;
  const line = mainLine(hub);
  if (!line) return <p className="laddar">Träffen har ingen linje att rita.</p>;
  const clock = clockSeconds(picture, fetchedAt, now) / 60;
  const start = clock - BEFORE;
  const rows = rowsOf(hub, line);
  const names = new Map(pkg.places.map((place) => [place.id, place.name]));
  const x = (minute: number) => LEFT + ((minute - start) / WINDOW) * (W - LEFT - RIGHT);
  const y = (row: number) => TOP + row * (H - TOP - BOTTOM);
  const visible = lineSections(hub, line);
  const bands = visible.bands.map(({ from, to }) => ({
    label: `Dubbelspår ${names.get(from) ?? from}–${names.get(to) ?? to}`,
    top: y(rows.get(from)!),
    bottom: y(rows.get(to)!),
  })).filter(band => band.bottom > band.top);
  const legs = new Map(seen.legs.map((leg) => [leg.leg, leg]));
  const halts = new Set(pkg.places.filter((place) => place.kind === "halt").map((place) => place.id));
  // A train that has turned off may still have a blue trace on this page.
  // Only its currently occupied section tells us which count it belongs in.
  const occupied = seen.legs.filter(leg => leg.state === "on_the_way");
  const online = new Set(occupied.map(leg => leg.train));
  const here = new Set(occupied.filter(leg => visible.ids.has(leg.section)).map(leg => leg.train));
  const count = here.size === online.size ? `${online.size} tåg på linjen`
    : `${here.size} tåg på visad linje · ${online.size - here.size} på övriga sträckor`;
  const planned = new Set<string>();
  const day = WEEK.indexOf(seen.traffic_day);
  const offsets = [0];
  if (start < 0) offsets.push(-1);
  if (start + WINDOW >= DAY) offsets.push(1);
  const linePath = (points: XY[]) => points.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
  const drawn = (hub.trains ?? []).flatMap((train) =>
    offsets.flatMap((offset) =>
      runs(train, rows, WEEK[(day + offset + 7) % 7]!).flatMap((points, k) => {
        const first = points[0]![0] + offset * DAY;
        const last = points[points.length - 1]![0] + offset * DAY;
        // runs() already includes trains crossing midnight. Include them just once.
        if ((offset < 0 && last >= 0) || (offset > 0 && first < DAY)) return [];
        if (last < start || first > start + WINDOW) return [];
        const positions = points.map(([minute, row]) => [x(minute + offset * DAY), y(row)] as const);
        const driven: string[] = [];
        let moving = false;
        for (let i = 0; offset === 0 && first >= 0 && i < points.length - 1; i++) {
          const [minute, , call] = points[i]!;
          if (minute > clock) break;
          if (call.id === points[i + 1]![2].id) continue; // a station stop
          if (!halts.has(call.place)) {
            const leg = legs.get(call.id);
            moving = leg?.train === train.id && (leg.state === "on_the_way" || leg.state === "arrived");
          }
          if (moving) driven.push(linePath([positions[i]!, positions[i + 1]!]));
        }
        if (!driven.length && last > clock) planned.add(train.id);
        return [{ key: `${train.id}-${k}-${offset}`, number: train.number, path: linePath(positions),
          driven, positions }];
      }),
    ),
  );
  const ticks = Array.from({ length: WINDOW / 30 + 1 }, (_, i) => Math.ceil(start / 30) * 30 + i * 30).filter((minute) => minute <= start + WINDOW);
  const captions = nameRows(line.places.map(place => ({
    place, name: names.get(place) ?? place, y: y(rows.get(place) ?? 0),
  })), H);
  const placeName = (place: string) =>
    <PlaceName key={place} label={captions.get(place)!} left={LEFT} halt={halts.has(place)} />;
  const plot = (left = 0, right = W) => {
    const placeLabel = labels(x(clock), Math.max(LEFT, left + 2), Math.min(W - RIGHT, right - 2));
    // A partial number at either edge could be misread as a different train.
    const fits = (minute: number) => x(minute) - 34 >= left && x(minute) + 34 <= right;
    return (
      <svg className="diagram" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Tågdiagram för ${line.name}, tre timmar från ${hhmm(start)}`}>
        <desc>{[line.places.map(id => names.get(id) ?? id).join(", "), ...bands.map(band => band.label)].join(". ")}</desc>
        <defs>
          <clipPath id="ruta">
            <rect x={LEFT} y={0} width={W - LEFT - RIGHT} height={H} />
          </clipPath>
          <clipPath id="kort">
            <rect x={LEFT} y={0} width={Math.max(0, x(clock) - LEFT)} height={H} />
          </clipPath>
        </defs>
        {bands.map(({ label, top, bottom }) => (
          <rect key={top} className="dubbel-bana" x={LEFT} y={top} width={W - RIGHT - LEFT} height={bottom - top}>
            <title>{label}</title>
          </rect>
        ))}
        {ticks.map((minute) => (
          <g key={minute} className="tidslinje">
            <line x1={x(minute)} y1={TOP} x2={x(minute)} y2={H - BOTTOM} />
            {fits(minute) && (
              <text x={x(minute)} y={H - BOTTOM + 28} textAnchor="middle">
                {hhmm(minute)}
              </text>
            )}
          </g>
        ))}
        {line.places.map((place) => (
          <g key={place} className="platslinje" data-hallplats={halts.has(place) || undefined}>
            <line x1={LEFT} y1={y(rows.get(place) ?? 0)} x2={W - RIGHT} y2={y(rows.get(place) ?? 0)} />
            {!narrow && placeName(place)}
          </g>
        ))}
        <g clipPath="url(#ruta)">
          {drawn.map((run) => <polyline key={run.key} points={run.path} className="tag planerat" />)}
          <g clipPath="url(#kort)">
            {drawn.flatMap((run) => run.driven.map((path, i) => <polyline key={`${run.key}-${i}`} points={path} className="tag kort" />))}
          </g>
          {drawn.map((run) => {
            const label = placeLabel(run.positions, run.number);
            return label && (
              <text key={run.key} x={label.x} y={label.y} className={run.driven.length ? "tagnr kort" : "tagnr"}>
                {run.number}
              </text>
            );
          })}
        </g>
        <line x1={x(clock)} y1={TOP - 10} x2={x(clock)} y2={H - BOTTOM} className="nu" />
        {fits(clock) && (
          <>
            <rect x={x(clock) - 34} y={TOP - 38} width={68} height={26} rx={5} className="nu-bricka" />
            <text x={x(clock)} y={TOP - 19} textAnchor="middle" className="nu-text">
              {hhmm(clock)}
            </text>
          </>
        )}
      </svg>
    );
  };
  return (
    <section id="graph-view" className="diagram-vy" aria-labelledby="meet" tabIndex={narrow ? 0 : undefined}>
      <header className="bana-rubrik">
        <div>
          <h1 id="meet">{picture.meet}</h1>
          <p id="summary">{`Tågdiagram · ${line.name}`}</p>
        </div>
        {notice && <p className="kontaktbortfall" role="status">{notice} · senast {hhmm(clock)}</p>}
      </header>
      {narrow
        ? <TimeAxis key={line.id} places={line.places.map(placeName)} stale={!!notice}>{plot}</TimeAxis>
        : plot()}
      <footer className="bana-fot">
        <span id="graph-count">{`${count} · ${planned.size} planerade`}{!notice && " inom tre timmar"}</span>
        <span className="teckning kort-teckning">kört</span>
        <span className="teckning">planerat</span>
        <span className="teckning nu-teckning">{notice ? "senast" : "nu"}</span>
        {bands.length > 0 && <span className="teckning dubbel-teckning">dubbelspår</span>}
      </footer>
    </section>
  );
}
