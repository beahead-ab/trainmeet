import { gridOf, linksOf, type Package } from "@trainmeet/hubben";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type ServiceOffer } from "./api";
import { partsOf } from "./tjanst";
import type { Text } from "./text";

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

/** Where each place stands, and which links and places the service's way takes. */
export function topologyOf(pkg: Package, offer: ServiceOffer, widths?: Map<string, number>, available = 0): Topology | null {
  const links = linksOf(pkg);
  const used = pkg.places.filter((place) => place.kind !== "halt" && links.some((link) => link.a === place.id || link.b === place.id));
  if (used.length < 2) return null;
  const grid = gridOf(
    used.map((place) => place.id),
    links,
  );
  const { way, links: wayLinks } = routeOf(pkg, offer);
  const onWay = new Set(way.map((stop) => stop.place));
  const stops = new Set(way.filter((stop) => stop.stops).map((stop) => stop.place));
  const columns = [...new Set([...grid.values()].map(([column]) => column))].sort((a,b) => a - b);
  const rows = [...grid.values()].map(([, row]) => row);
  const half = new Map<number, number>();
  for (const [id, [column]] of grid) {
    half.set(column, Math.max(half.get(column) ?? 18, Math.ceil((widths?.get(id) ?? 0) / 2) + 5));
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
    return [{ id: place.id, name: place.name, x: x.get(at[0]) ?? MARGIN, y: MARGIN + (at[1] - top) * STEP_Y, onWay: onWay.has(place.id), stops: stops.has(place.id), yard: place.kind === "shadow_yard" }];
  });
  const ids = new Map(places.map((place) => [place.id, place]));
  return {
    places,
    way: way.flatMap(stop => ids.get(stop.place) ?? []),
    links: links.filter((link) => ids.has(link.a) && ids.has(link.b)).map((link) => ({ a: link.a, b: link.b, onWay: wayLinks.has(pair(link.a, link.b)) })),
    width: available && widths ? Math.round(end) : Math.max(end, centre + MARGIN),
    height: MARGIN * 2 + (Math.max(...rows) - top) * STEP_Y,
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
export function Topologi({ pkg, offer, text }: { pkg: Package | null; offer: ServiceOffer; text: Text }) {
  const [widths, setWidths] = useState<Map<string, number>>();
  const [available, setAvailable] = useState(0);
  const drawn = pkg ? topologyOf(pkg, offer, widths, available) : null;
  const frame = useRef<HTMLDivElement>(null);
  const first = drawn?.way[0]?.x ?? 0;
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
  // A long line opens where the service's way begins; the rest is a swipe away.
  useLayoutEffect(() => {
    if (frame.current) frame.current.scrollLeft = Math.max(0, first - frame.current.clientWidth / 2);
  }, [first, drawn?.width, available, pkg, offer.service.kind, offer.service.id]);
  if (!drawn) return null;
  const at = new Map(drawn.places.map((place) => [place.id, place]));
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
        <svg viewBox={`0 0 ${drawn.width} ${drawn.height}`} width={drawn.width} height={drawn.height} role="img" aria-label={text.topologyLabel(drawn.way.map((place) => place.name))}>
          {drawn.links.map((link) => {
            const a = at.get(link.a) as TopologyPlace;
            const b = at.get(link.b) as TopologyPlace;
            const d = a.y === b.y ? `M${a.x} ${a.y}H${b.x}` : `M${a.x} ${a.y}H${(a.x + b.x) / 2}V${b.y}H${b.x}`;
            return <path key={pair(link.a, link.b)} d={d} className={link.onWay ? "pa-vagen" : "linje"} />;
          })}
          {drawn.places.map((place) => (
            <g key={place.id} data-place={place.id} className={place.onWay ? "plats pa-vagen" : "plats"}>
              <circle cx={place.x} cy={place.y} r={place.stops ? 7 : 5} className={place.yard ? "bangard" : place.stops ? "uppehall" : undefined} />
              <text x={place.x} y={place.y + 22} textAnchor="middle">
                {place.name}
              </text>
            </g>
          ))}
        </svg>
      </div>
      <p className="lok-topologi-forklaring">
        <span className="streck" aria-hidden="true" /> {text.yourService} <span className="prick" aria-hidden="true" /> {text.stop}
      </p>
    </section>
  );
}
