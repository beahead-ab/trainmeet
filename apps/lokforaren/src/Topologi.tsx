import { Checkins, driverSummary, gridOf, linksOf, useDriverIcons, type Package } from "@trainmeet/hubben";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, refKey, type DriverMe, type Korplan, type ServiceOffer, type TrainPosition } from "./api";
import { stationReport } from "./korplan";
import { partsOf } from "./tjanst";
import type { Text } from "./text";
import { Icon } from "./ui";

// Topologin i tjänsten (LOK-28, LF15, om-taget.jpg): the line as the meet has it, drawn small
// for the phone, with the service's way and its stops marked. The places stand as Bana in
// Planering and the track overview lay them out (gridOf): the longest way level, each branch on
// a row of its own. Halts along a section are not drawn, as in the track overview.

type Stop = { place: string; stops: boolean };

export type TopologyPlace = { id: string; name: string; x: number; y: number; onWay: boolean; stops: boolean; yard: boolean };
export type Topology = { places: TopologyPlace[]; way: TopologyPlace[]; links: { a: string; b: string; onWay: boolean }[]; width: number; height: number };

const STEP_X = 96;
const STEP_Y = 64;
const MARGIN = 40;

/** The service's way: its trains' calls from the duty's legs, the train itself, or the trains it
 * names (an extra train after the paper), with the places it stops at. */
function routeOf(pkg: Package, offer: ServiceOffer) {
  const halts = new Set(pkg.places.filter(place => place.kind === "halt").map(place => place.id));
  const way: Stop[] = [];
  const links = new Set<string>();
  for (const { calls } of partsOf(pkg, offer)) {
    let previous: string | undefined;
    for (const call of calls) {
      if (halts.has(call.place)) continue;
      // Do not highlight the gap between two separate assignments.
      if (previous) links.add(pair(previous, call.place));
      previous = call.place;
      const last = way[way.length - 1];
      if (last?.place === call.place) last.stops = last.stops || (call.stops ?? true);
      else way.push({ place: call.place, stops: call.stops ?? true });
    }
  }
  return { way, links };
}

export function wayOf(pkg: Package, offer: ServiceOffer): Stop[] {
  return routeOf(pkg, offer).way;
}

const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// Only the stations can place the train. A number may run on several
// days, and a duty can start or end part-way through the train's route.
export function mapPosition(pkg: Package, offer: ServiceOffer, me: DriverMe | null, plan: Korplan | null): TrainPosition | null {
  const position = stationReport(me, plan);
  if (!position || !me?.service || refKey(offer.service) !== refKey(me.service.service)) return null;
  const halts = new Set(pkg.places.filter(p => p.kind === "halt").map(p => p.id));
  for (const { train, calls } of partsOf(pkg, offer)) {
    if (train.id !== position.train) continue;
    const points = calls.filter(c => !halts.has(c.place));
    if (position.state !== "on_the_way") {
      if (points.some(c => c.place === position.place)) return position;
      continue;
    }
    const { from_place: from, to_place: to, section } = position;
    if (!from || !to || from === to || !points.some((c, i) => c.place === from && points[i + 1]?.place === to)) continue;
    if (section && !pkg.sections?.some(s => s.id === section && pair(s.place_a, s.place_b) === pair(from, to))) continue;
    return position;
  }
  return null;
}

// A point in the middle of the line is a label for the reported section.
// Do not interpolate a distance from times in the timetable.
function marker(drawn: Topology, report: TrainPosition, text: Text) {
  const find = (id: string | null | undefined) => drawn.places.find(p => p.id === id);
  const number = report.train_number;
  if (report.state === "on_the_way") {
    const from = find(report.from_place);
    const to = find(report.to_place);
    if (!from || !to || !drawn.links.some(l => l.onWay && pair(l.a, l.b) === pair(from.id, to.id))) return null;
    return { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2,
      label: text.trainOnWay(number, to.name), section: pair(from.id, to.id) };
  }
  const here = find(report.place);
  if (!here?.onWay) return null;
  return { x: here.x, y: here.y - 19,
    label: report.state === "done" ? text.trainDone(number, here.name) : text.trainAt(number, here.name), section: null };
}

// On a linear duty, put its own line across the screen and short branches
// above or below the junction (banan.jpg). Keep the package's orientation
// on the return trip. A fork in the duty itself needs the full network grid.
function dutyGrid(order: string[], links: ReturnType<typeof linksOf>, way: Stop[], path: Set<string>) {
  // On a single unbranched line the train may simply start in the middle.
  const degrees = new Map<string, number>();
  for (const { a, b } of links) {
    for (const id of [a, b]) degrees.set(id, (degrees.get(id) ?? 0) + 1);
  }
  if (![...degrees.values()].some(n => n > 2)) return null;
  const line = [...new Set(way.map(p => p.place))];
  if (line.length < 2 || path.size !== line.length - 1 || line.some((id, i) =>
    !order.includes(id) || (i && !path.has(pair(line[i - 1]!, id))))) return null;
  if (order.indexOf(line[0]!) > order.indexOf(line.at(-1)!)) line.reverse();
  const seen = new Set<string>();
  const cells = new Map<string, [number, number]>();
  const branches = line.map(() => [] as string[]);
  for (const { a, b } of links) {
    const left = line.indexOf(a), right = line.indexOf(b);
    if (left !== -1 && right !== -1) {
      if (Math.abs(left - right) !== 1) return null;
      continue;
    }
    if (left === -1 && right === -1) return null;
    const side = branches[Math.max(left, right)]!;
    const end = left === -1 ? a : b;
    if (seen.has(end) || side.length >= 2) return null;
    seen.add(end);
    side.push(end);
  }
  line.forEach((id, column) => {
    cells.set(id, [column, 0]);
    const side = branches[column]!;
    if (side.length === 2) cells.set(side[0]!, [column, -1]);
    if (side.length) cells.set(side.at(-1)!, [column, 1]);
  });
  return cells.size === order.length ? cells : null;
}

/** Where each place stands, and which links and places the service's way takes. */
export function topologyOf(pkg: Package, offer: ServiceOffer, widths?: Map<string, number>, available = 0, withIcons = false): Topology | null {
  // Keep faces below the station name, clear of a train above it and of the next row.
  const step = STEP_Y + (withIcons ? 24 : 0);
  const links = linksOf(pkg);
  const used = pkg.places.filter((place) => place.kind !== "halt" && links.some((link) => link.a === place.id || link.b === place.id));
  if (used.length < 2) return null;
  const { way, links: wayLinks } = routeOf(pkg, offer);
  const order = used.map(place => place.id);
  const linear = dutyGrid(order, links, way, wayLinks);
  const grid = linear ?? gridOf(order, links);
  const onWay = new Set(way.map((stop) => stop.place));
  const stops = new Set(way.filter((stop) => stop.stops).map((stop) => stop.place));
  const columns = [...new Set([...grid.values()].map(([column]) => column))].sort((a,b) => a - b);
  const rows = [...grid.values()].map(([, row]) => row);
  const half = new Map<number, number>();
  for (const [id, [column]] of grid) {
    half.set(column, Math.max(half.get(column) ?? (withIcons ? 26 : 18), Math.ceil((widths?.get(id) ?? 0) / 2) + 5));
  }
  // Fit the whole line when the labels fit. Never shrink the text itself.
  const x = new Map<number, number>();
  const minimum = [...half.values()].reduce((sum, side) => sum + side * 2, 0);
  const extra = Math.max(0, Math.min(available - minimum, columns.length * STEP_X - minimum));
  const gap = extra / columns.length;
  let end = 0;
  let centre = 0;
  for (const column of columns) {
    const side = half.get(column) ?? 0;
    centre = available && widths ? end + side + gap / 2 : Math.max(end + side, x.size ? centre + STEP_X : MARGIN);
    x.set(column, centre);
    end = centre + side + gap / 2;
  }
  const top = Math.min(...rows);
  const places = used.flatMap((place) => {
    const at = grid.get(place.id);
    if (!at) return [];
    const [column, row] = at;
    // Let a side line slope outwards without moving the label into the next column.
    const slack = (half.get(column) ?? 0) + gap / 2 - Math.max(withIcons ? 22 : 0, (widths?.get(place.id) ?? 0) / 2) - 5;
    const shift = linear && row ? Math.max(0, Math.min(18, slack)) * (column ? 1 : -1) : 0;
    return [{ id: place.id, name: place.name, x: (x.get(column) ?? MARGIN) + shift,
      y: MARGIN + (row - top) * step, onWay: onWay.has(place.id),
      stops: stops.has(place.id), yard: place.kind === "shadow_yard" }];
  });
  const ids = new Map(places.map((place) => [place.id, place]));
  return {
    places,
    way: way.flatMap(stop => ids.get(stop.place) ?? []),
    links: links.filter((link) => ids.has(link.a) && ids.has(link.b)).map((link) => ({ a: link.a, b: link.b, onWay: wayLinks.has(pair(link.a, link.b)) })),
    width: available && widths ? Math.round(end) : Math.max(end, centre + MARGIN),
    height: MARGIN * 2 + (Math.max(...rows) - top) * step + (withIcons ? 16 : 0),
  };
}

const FRESH_MS = 60_000;
type Line = { key: string; pkg: Package; at: number };
let kept: Line | null = null;

/** Only reuse an identified plan for the same driver. A new plan may reuse
 * every train and duty id. Older hubs have no revision, so reread on open. */
export function usePackage(driver?: string, revision?: string): Package | null {
  const key = driver ? JSON.stringify([driver, revision]) : null;
  const [line, setLine] = useState<Line | null>(null);
  useEffect(() => {
    setLine(null);
    if (!key) return;
    if (revision && kept?.key === key && Date.now() - kept.at < FRESH_MS) {
      setLine(kept);
      return;
    }
    let gone = false;
    let timer: number | undefined;
    let request: AbortController;
    async function read(key: string) {
      request = new AbortController();
      timer = window.setTimeout(() => request.abort(), 10000);
      try {
        const pkg = await api.package(revision, request.signal);
        if (gone) return;
        if (!Array.isArray(pkg?.places)) throw new Error("Missing places");
        window.clearTimeout(timer);
        const found = { key, pkg, at: Date.now() };
        if (revision) kept = found;
        setLine(found);
      } catch {
        if (gone) return;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => void read(key), 10000);
      }
    }
    void read(key);
    return () => {
      gone = true;
      request.abort();
      window.clearTimeout(timer);
    };
  }, [key, revision]);
  return line?.key === key ? line.pkg : null;
}

/** Topologi: the card in Hela tjänsten. Wide lines scroll sideways in the card (SKARM-22). */
export function Topologi({ pkg, offer, text, position, standalone, mapRevision }: {
  mapRevision?: string | null;
  pkg: Package | null; offer: ServiceOffer; text: Text; position?: TrainPosition | null; standalone?: boolean;
}) {
  const [widths, setWidths] = useState<Map<string, number>>();
  const [available, setAvailable] = useState(0);
  const drivers = useDriverIcons(standalone && pkg ? mapRevision : null);
  const drawn = pkg ? topologyOf(pkg, offer, widths, available, !!standalone) : null;
  const mark = position && drawn ? marker(drawn, position, text) : null;
  const frame = useRef<HTMLDivElement>(null);
  const first = mark?.x ?? drawn?.way[0]?.x ?? 0;
  useLayoutEffect(() => {
    const box = frame.current;
    if (!box) return;
    const measure = () => {
      const lengths = new Map<string, number>();
      for (const group of box.querySelectorAll<SVGGElement>("g[data-place]")) {
        const label = group.querySelector("text");
        if (group.dataset.place && label) lengths.set(group.dataset.place, label.getComputedTextLength());
      }
      setWidths(lengths);
    };
    measure();
    const resize = () => setAvailable(box.clientWidth);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    if (document.fonts.status === "loading") void document.fonts.ready.then(() => {
      if (frame.current === box) measure();
    });
    return () => observer.disconnect();
  }, [pkg, offer.service.kind, offer.service.id]);
  // A long line opens at the train, otherwise at the start of the duty.
  useLayoutEffect(() => {
    if (frame.current) frame.current.scrollLeft = Math.max(0, first - frame.current.clientWidth / 2);
  }, [first, drawn?.width, available, pkg, offer.service.kind, offer.service.id]);
  if (!drawn) return standalone && pkg ? <p role="status">{text.noLayout}</p> : null;
  const at = new Map(drawn.places.map((place) => [place.id, place]));
  // A halt or an industry may be a valid check-in without a station symbol
  // on the schematic. Label it separately, never at the nearest station.
  const unmarked = drivers.size ? pkg?.places.filter(p => !at.has(p.id) && drivers.has(p.id)) : null;
  const checkins = driverSummary(drivers, drawn.places, text.checkedInDrivers);
  return (
    <section className="lok-kort lok-topologi" aria-labelledby="lok-topologi-rubrik" id="topologi">
      <h2 id="lok-topologi-rubrik" className="lok-overrubrik">
        {text.topology}
      </h2>
      <div className="lok-topologi-ram" ref={frame} tabIndex={0} role="group" aria-labelledby="lok-topologi-rubrik"
        onKeyDown={event => {
          if (event.ctrlKey || event.metaKey || event.altKey || !["Home", "End"].includes(event.key)) return;
          event.preventDefault();
          event.currentTarget.scrollLeft = event.key === "Home" ? 0 : event.currentTarget.scrollWidth;
        }}>
        <svg viewBox={`0 0 ${drawn.width} ${drawn.height}`} width={drawn.width} height={drawn.height} style={{ minHeight: drawn.height }} role="img" aria-label={[text.topologyLabel(drawn.way.map((place) => place.name)), checkins].filter(Boolean).join(". ")}>
          {drawn.links.map((link) => {
            const a = at.get(link.a) as TopologyPlace;
            const b = at.get(link.b) as TopologyPlace;
            const d = a.y === b.y ? `M${a.x} ${a.y}H${b.x}`
              : Math.abs(a.x - b.x) <= 18 ? `M${a.x} ${a.y}L${b.x} ${b.y}`
              : `M${a.x} ${a.y}H${(a.x + b.x) / 2}V${b.y}H${b.x}`;
            const id = pair(link.a, link.b);
            return <path key={id} d={d} className={id === mark?.section ? "pa-vagen aktiv" : link.onWay ? "pa-vagen" : "linje"} />;
          })}
          {drawn.places.map((place) => (
            <g key={place.id} data-place={place.id} className={place.onWay ? "plats pa-vagen" : "plats"}>
              <circle cx={place.x} cy={place.y} r={place.stops ? 7 : 5} className={place.yard ? "bangard" : place.stops ? "uppehall" : undefined} />
              <text x={place.x} y={place.y + 22} textAnchor="middle">
                {place.name}
              </text>
            </g>
          ))}
          {drivers.size > 0 && drawn.places.map(place => (
            <Checkins key={place.id} x={place.x} y={place.y + 39} icons={drivers.get(place.id)}
              title={text.checkedInDrivers} limit={2} />
          ))}
          {mark && (
            <g className="lok-banmarke" key={position?.train} transform={`translate(${mark.x} ${mark.y})`} aria-hidden="true">
              <rect x="-11" y="-11" width="22" height="22" rx="6" />
              <svg x="-9" y="-9" width="18" height="18">{Icon.tag}</svg>
            </g>
          )}
        </svg>
      </div>
      {!!unmarked?.length && <ul className="lok-incheckningar" aria-label={text.checkedInDrivers}>
        {unmarked.map(place => {
          const icons = drivers.get(place.id)!;
          const width = Math.min(icons.length, 4) * 22 + 4;
          return <li key={place.id}>
            <svg width={width} height={26} role="img" aria-label={icons.map(i => i.initials).join(", ")}>
              <Checkins x={width / 2} y={13} icons={icons} title={text.checkedInDrivers} />
            </svg>
            {place.name}
          </li>;
        })}
      </ul>}
      <p className="lok-topologi-forklaring">
        <span><i className="streck" aria-hidden="true" />{text.yourService}</span>
        <span><i className="prick" aria-hidden="true" />{text.stop}</span>
        {(checkins || !!unmarked?.length) && <span><i className="forartecken" aria-hidden="true" />{text.checkedInDrivers}</span>}
      </p>
      {mark && <p className="lok-bantag" role="status">
        {Icon.tag}<span><b>{mark.label}</b> · {text.byStations}</span>
      </p>}
    </section>
  );
}
