import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNarrow } from "./useNarrow";
import { nameRows, PlaceName } from "./Platsnamn";
import { DAY, lines, lineSections, runTimes, runsBetween, type Line, type Package as HubPackage } from "@trainmeet/hubben";
import type { Package, ScreenPicture } from "./api";
import { gameSeconds, WaitingForPackage, type ClockReading } from "./Klocka";
import { t } from "./i18n";

// Skärm · Tågdiagram (SKARM-18): three hours of the main line (the plan's graph line with the
// most traffic), from half an hour before now.
// What has run is blue, what is planned grey, and now a yellow line. The window follows the
// clock. Without detection, blue follows the schedule up to now, but only on legs
// that Drift says have actually departed.

type Now = NonNullable<ScreenPicture["now"]>;
export const WINDOW = 180;
export const BEFORE = 30;
const fullSize = { width: 1920, height: 860 };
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
  if (all.length < 2) return all[0];
  const score = (line: Line) => {
    const on = new Set(line.places);
    const { through } = lineSections(pkg, line);
    let runs = 0;
    for (const train of pkg.trains ?? []) {
      let from: string | undefined;
      const via: string[] = [];
      for (const { place, arrival, departure } of train.calls) {
        if (!on.has(place)) {
          if (from) via.push(place);
          continue;
        }
        // As in runsBetween, bridge omitted halts, never a detour along another branch.
        if (from && via.length && !through(from, via, place)) from = undefined;
        via.length = 0;
        if (!arrival && !departure) continue;
        if (from && from !== place) runs++;
        from = place;
      }
    }
    return runs;
  };
  return all.map(line => ({ line, runs: score(line) }))
    .sort((a, b) => b.runs - a.runs || b.line.places.length - a.line.places.length)[0]?.line;
}

type XY = readonly [x: number, y: number];

type Trace = { x0: number; y0: number; x1: number; y1: number };
type Box = { x: number; y: number; width: number };

// Time increases from left to right. Keep vertical legs at a single time.
function within({ x0, y0, x1, y1 }: Trace, left: number, right: number): Trace | undefined {
  if (x1 < left || x0 > right) return;
  const start = x0 < left && x1 > x0 ? (left - x0) / (x1 - x0) : 0;
  const end = x1 > right && x1 > x0 ? (right - x0) / (x1 - x0) : 1;
  return { x0: Math.max(x0, left), y0: y0 + start * (y1 - y0), x1: Math.min(x1, right), y1: y0 + end * (y1 - y0) };
}

function visiblePath(points: XY[], left: number, right: number) {
  const traces: Trace[] = [];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1]!, [x1, y1] = points[i]!;
    const part = within({ x0, y0, x1, y1 }, left, right);
    if (part) traces.push(part);
  }
  return traces;
}

function crosses(trace: Trace, { x, y, width }: Box) {
  const part = within(trace, x - 2, x + width);
  return part && Math.min(part.y0, part.y1) < y + 5 && Math.max(part.y0, part.y1) > y - 17;
}

/** Place numbers alongside the visible part of their own path. Avoid other numbers
 * and the yellow time line. A crowded graph must not change the train's times. */
function labels(nowX: number, left: number, edge: number, height: number, traces: Trace[]) {
  const placed: Box[] = [];
  return (path: Trace[], number: string) => {
    const width = Math.max(16, 11 * number.length + 4);
    let fallback: Box | undefined;
    for (const { x0, y0, x1, y1 } of path) {
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const px = x0 + t * (x1 - x0), py = y0 + t * (y1 - y0);
        // Try the closest side first, then one or two digits farther
        // away. Only the number can use the margin beyond the last tick.
        for (const dx of [6, -width - 4, -width / 2, 16, -width - 14, 26, -width - 24]) {
          for (const dy of (y1 >= y0) === (dx > 0) ? [-6, 20, 5, -26, 40] : [20, -6, 5, 40, -26]) {
            const x = px + dx, y = py + dy;
            if (x < left || x + width > edge || y < TOP + 10 || y > height - BOTTOM + 4) continue;
            if (x <= nowX + 5 && x + width >= nowX - 5) continue;
            if (placed.some((b) => Math.abs(b.y - y) < 23 && b.x < x + width && x < b.x + b.width)) continue;
            const box = { x, y, width };
            if (traces.some(trace => crosses(trace, box))) {
              fallback ??= box;
              continue;
            }
            placed.push(box);
            return box;
          }
        }
      }
    }
    // Never label another train's arrival with the departing number if
    // the only visible part of that departure is a stop at the edge.
    if (fallback && path.some(({ y0, y1 }) => y0 !== y1)) {
      placed.push(fallback);
      return fallback;
    }
    return null;
  };
}

// SKARM-18. Keep the station names next to the same rows when the three
// hours are wider than the phone. A clock tick must not undo a swipe.
function TimeAxis({ children, places, stale }: { children: (left: number, right: number) => ReactNode; places: ReactNode; stale: boolean }) {
  const { width: W, height: H } = fullSize;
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
        <span>{t("Svep längs tidsaxeln")}</span>
        <button type="button" onClick={() => { showClock(); ref.current?.focus({ preventScroll: true }); }}>
          {stale ? t("Visa senast kända tid") : t("Visa aktuell tid")}
        </button>
      </div>
      <div className="diagram-tid" role="region" aria-label={t("Tidsaxel")} tabIndex={0} ref={ref}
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

// On a laptop, fit the *axes* into the available space. Scaling down
// the whole 1920-wide drawing also shrinks the numbers and the clock.
// A phone instead scrolls the unbroken time axis behind fixed names.
function useChartSize() {
  const [size, setSize] = useState(fullSize);
  const measure = useCallback((svg: SVGSVGElement) => {
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (!width || !height) return;
      // At least 14 CSS pixels for train numbers (16 drawing units).
      const scale = 14 / 16;
      setSize({ width: Math.min(fullSize.width, width / scale), height: Math.min(fullSize.height, height / scale) });
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  return { size, measure };
}

export function DiagramView(props: ClockReading & { pkg: Package | null }) {
  const { picture, pkg, fetchedAt, now, notice } = props;
  const narrow = useNarrow();
  const { size, measure } = useChartSize();
  const { width: W, height: H } = narrow ? fullSize : size;
  const seen = picture.now as Now | null | undefined;
  const hub = pkg as unknown as HubPackage | null;
  const line = useMemo(() => hub && mainLine(hub), [hub]);
  if (!seen || !hub) return <WaitingForPackage {...props}>{t("Hämtar tidtabellen …")}</WaitingForPackage>;
  if (!line) return <p className="laddar">{t("Träffen har ingen linje att rita.")}</p>;
  const clock = gameSeconds(picture, fetchedAt, now) / 60;
  const start = clock - BEFORE;
  const rows = rowsOf(hub, line);
  const names = new Map(hub.places.map((place) => [place.id, place.name]));
  const x = (minute: number) => LEFT + ((minute - start) / WINDOW) * (W - LEFT - RIGHT);
  const y = (row: number) => TOP + row * (H - TOP - BOTTOM);
  const visible = lineSections(hub, line);
  const bands = visible.bands.map(({ from, to }) => ({
    label: t("Dubbelspår {v}–{v2}", { v: names.get(from) ?? from, v2: names.get(to) ?? to }),
    top: y(rows.get(from)!),
    bottom: y(rows.get(to)!),
  })).filter(band => band.bottom > band.top);
  const legs = new Map(seen.legs.map((leg) => [leg.leg, leg]));
  const halts = new Set(hub.places.filter((place) => place.kind === "halt").map((place) => place.id));
  // A train that has turned off may still have a blue trace on this page.
  // Only its currently occupied section tells us which count it belongs in.
  const occupied = seen.legs.filter(leg => leg.state === "on_the_way");
  const online = new Set(occupied.map(leg => leg.train));
  const here = new Set(occupied.filter(leg => visible.ids.has(leg.section)).map(leg => leg.train));
  const count = here.size === online.size ? t("{size} tåg på linjen", { size: online.size })
    : t("{size} tåg på visad linje · {v} på övriga sträckor", { size: here.size, v: online.size - here.size });
  const planned = new Set<string>();
  const linePath = (points: XY[]) => points.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
  const drawn = (hub.trains ?? []).flatMap((train) =>
    runsBetween(train, rows, seen.traffic_day, start, start + WINDOW, visible.through).map(({ points, offset }, k) => {
      const last = points[points.length - 1]![0];
      const positions = points.map(([minute, row]) => [x(minute), y(row)] as const);
      const driven: string[] = [];
      let moving = false;
      for (let i = 0; offset === 0 && i < points.length - 1; i++) {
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
      return { key: `${train.id}-${k}-${offset}`, number: train.number, path: linePath(positions),
        driven, positions };
    }),
  );
  const ticks = Array.from({ length: WINDOW / 30 + 1 }, (_, i) => Math.ceil(start / 30) * 30 + i * 30).filter((minute) => minute <= start + WINDOW);
  const captions = nameRows(line.places.map(place => ({
    place, name: names.get(place) ?? place, y: y(rows.get(place) ?? 0),
  })), H);
  const placeName = (place: string) =>
    <PlaceName key={place} label={captions.get(place)!} left={LEFT} halt={halts.has(place)} />;
  const plot = (left = 0, right = W) => {
    const startX = Math.max(LEFT, left + 2), endX = Math.min(W - RIGHT, right - 2);
    const paths = drawn.map(run => visiblePath(run.positions, startX, endX));
    const placeLabel = labels(x(clock), startX, right - 2, H, paths.flat());
    // A partial number at either edge could be misread as a different train.
    const fits = (minute: number) => x(minute) - 34 >= left && x(minute) + 34 <= right;
    return (
      <svg className="diagram" ref={narrow ? undefined : measure} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("Tågdiagram för {name}, tre timmar från {hhmm}", { name: line.name, hhmm: hhmm(start) })}>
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
        </g>
        {drawn.map((run, i) => {
          const label = placeLabel(paths[i]!, run.number);
          return label && (
            <text key={run.key} x={label.x} y={label.y} className={run.driven.length ? "tagnr kort" : "tagnr"}>
              {run.number}
            </text>
          );
        })}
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
          <p id="summary">{t("Tågdiagram · {name}", { name: line.name })}</p>
        </div>
        {notice && <p className="kontaktbortfall" role="status">{t("{notice} · senast {hhmm}", { notice, hhmm: hhmm(clock) })}</p>}
      </header>
      {narrow
        ? <TimeAxis key={line.id} places={line.places.map(placeName)} stale={!!notice}>{plot}</TimeAxis>
        : plot()}
      <footer className="bana-fot">
        <span id="graph-count">{`${count} · ${planned.size} ${planned.size === 1 ? t("planerat") : t("planerade")}`}{!notice && t(" inom tre timmar")}</span>
        <span className="teckning kort-teckning">{t("kört")}</span>
        <span className="teckning">{t("planerat")}</span>
        <span className="teckning nu-teckning">{notice ? t("senast") : t("nu")}</span>
        {bands.length > 0 && <span className="teckning dubbel-teckning">{t("dubbelspår")}</span>}
      </footer>
    </section>
  );
}
