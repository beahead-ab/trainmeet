import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Checkins, driverSummary, type DriverIcons } from "./DriverIcons";
import { describeLine, fieldAt, orderedTrack, trackNote, trackTiming, yardLabel } from "./bantext";
import type { Now } from "./api";
import type { Package } from "./andringar";
import { BOX_W, drawing, FIELD_H, FIELD_W, fitDrawing, FOLD_EDGE, GAP_X, HEAD_H, KIND_ENGLISH, KIND_TEXT, plural, reminderMinutes, ROW_H, sectionLabel, sectionNote, trafficOf, type Box, type OnSection, type OnTrack, type Traffic } from "./bana";
import { LANGUAGE } from "./i18n";

// Banöversikten (SKARM-21, H47) as SVG, drawn for a 1920 × 1080 screen and scaled to fit: a box
// per place that clears with a field per track, the sections with a field per track and part,
// and the halts as marks along them. Green is cleared, red occupied, yellow dashed requested,
// blue dashed on the way here, dotted ends here.

type Point = [number, number];
const MARGIN = 28;
const CALLOUT = 46;
const shorten = (name: string, limit: number) => name.length > limit ? name.slice(0, limit - 1).trimEnd() + "…" : name;

/** The way a link is drawn: straight on a row, down in a column, an elbow between rows, or
 * back through the gap to the next band, like the end of a line of text. */
function route(a: Box, b: Box, gaps: number[]): Point[] {
  const ya = a.y + (a.tracks.length ? HEAD_H + ROW_H / 2 : a.h / 2);
  const yb = b.y + (b.tracks.length ? HEAD_H + ROW_H / 2 : b.h / 2);
  if (a.band !== b.band) {
    const [first, second, y1, y2] = a.band < b.band ? [a, b, ya, yb] : [b, a, yb, ya];
    const gap = gaps[first.band] ?? first.y + first.h + 20;
    const out: Point[] = [
      [first.x + first.w, y1],
      [first.x + first.w + FOLD_EDGE, y1],
      [first.x + first.w + FOLD_EDGE, gap],
      [second.x - FOLD_EDGE, gap],
      [second.x - FOLD_EDGE, y2],
      [second.x, y2],
    ];
    return a.band < b.band ? out : out.reverse();
  }
  if (Math.abs(a.y - b.y) < 1) {
    const [left, right] = a.x < b.x ? [a, b] : [b, a];
    const y = Math.min(ya, yb);
    return a.x < b.x ? [[left.x + left.w, y], [right.x, y]] : [[right.x, y], [left.x + left.w, y]];
  }
  if (Math.abs(a.x - b.x) < BOX_W) {
    const x = (Math.max(a.x, b.x) + Math.min(a.x + a.w, b.x + b.w)) / 2;
    return a.y < b.y ? [[x, a.y + a.h], [x, b.y]] : [[x, a.y], [x, b.y + b.h]];
  }
  const right = b.x > a.x;
  const start: Point = [right ? a.x + a.w : a.x, ya];
  const end: Point = [right ? b.x : b.x + b.w, yb];
  const middle = (start[0] + end[0]) / 2;
  return [start, [middle, ya], [middle, yb], end];
}

/** The point a fraction of the way along a route. */
export function along(points: Point[], fraction: number): Point {
  const lengths = points.slice(1).map((point, i) => Math.hypot(point[0] - (points[i] as Point)[0], point[1] - (points[i] as Point)[1]));
  let left = fraction * lengths.reduce((sum, length) => sum + length, 0);
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i] as number;
    const [x1, y1] = points[i] as Point;
    const [x2, y2] = points[i + 1] as Point;
    if (left <= length || i === lengths.length - 1) {
      const t = length ? Math.min(1, left / length) : 0;
      return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
    }
    left -= length;
  }
  return points[0] as Point;
}

/** Whether the route runs up or down where the fraction lands, so that words go beside it. */
export function upright(points: Point[], fraction: number): boolean {
  const [x1, y1] = along(points, Math.max(0, fraction - 0.01));
  const [x2, y2] = along(points, Math.min(1, fraction + 0.01));
  return Math.abs(y2 - y1) > Math.abs(x2 - x1);
}

// On a folded line the train can leave to the right, turn, then pass left between
// the rows. Follow the track at the field, not the relative station positions.
function directed(number: string, points: Point[], fraction: number, reverse = false) {
  const [x1, y1] = along(points, Math.max(0, fraction - 0.001));
  const [x2, y2] = along(points, Math.min(1, fraction + 0.001));
  if (Math.abs(y2 - y1) > Math.abs(x2 - x1)) {
    return number + ((y2 > y1) !== reverse ? " ▼" : " ▲");
  }
  return (x2 > x1) !== reverse ? number + " ▶" : "◀ " + number;
}

const STATE_ORDER: OnSection["state"][] = ["occupied", "cleared", "requested"];
const SECTION_CLASS: Record<OnSection["state"], string> = { occupied: "belagd", cleared: "klar", requested: "begard" };
const TRACK_CLASS: Record<OnTrack["state"], string> = { here: "inne", requested: "begard", cleared: "klar", coming: "kommer", ends: "slutar" };

// The two directions have independent clearance channels. As at Torp in
// hub/banoversikt.jpg the eastbound track is above the westbound track.
// Offset to the left of travel even when a line turns back between rows.
const HALF_ROW = ROW_H / 2;
const HALF_COLUMN = (FIELD_W + 8) / 2;
function parallel(points: Point[], direction: number, folded = false): Point[] {
  if (!direction) return points;
  return points.map(([x, y], i) => {
    const [ax, ay] = points[i - 1] ?? [x, y];
    const [bx, by] = points[i + 1] ?? [x, y];
    // The short verticals at each fold carry no fields.
    return [x + direction * Math.sign(by - ay) * (folded ? HALF_ROW : HALF_COLUMN),
      y - direction * Math.sign(bx - ax) * HALF_ROW];
  });
}

const coordinates = (points: Point[]) => points.map(([x, y]) => `${x},${y}`).join(" ");

// The outside rail on each turn extends beyond the usual fold edge.
function sideMargin(drawn: ReturnType<typeof drawing>) {
  const wider = drawn.gaps.length && drawn.links.some(link => link.section?.tracks === "double" &&
    drawn.boxes.get(link.a)?.band !== drawn.boxes.get(link.b)?.band);
  return wider ? MARGIN + HALF_ROW : MARGIN;
}

// A halt at the left of a vertical section needs room for its tick, name
// and two icons. Use an inset, so the positions and the distances inside
// the plan stay fixed. Do not pan the map when an icon comes or goes.
function haltInset(drawn: ReturnType<typeof drawing>) {
  let inset = 0;
  for (const { a, b, section } of drawn.links) {
    if ((section?.parts?.length ?? 0) < 2) continue;
    const first = drawn.boxes.get(a)!;
    const second = drawn.boxes.get(b)!;
    if (first.band !== second.band || first.y === second.y || Math.abs(first.x - second.x) >= BOX_W) continue;
    const x = (first.x + second.x + first.w) / 2;
    const extra = section?.tracks === "double" ? HALF_COLUMN : 0;
    inset = Math.max(inset, 24 + extra + 56 + 49 - x);
  }
  return inset;
}

// In a scrolling view the picture and its edge buttons need the same unwrapped
// coordinates. The large view can use the screen's folded line when it fits better.
export function lineStrip(pkg: Package, aspect?: number, phoneWidth = 0) {
  const drawn = aspect ? fitDrawing(pkg, aspect, 2 * MARGIN + CALLOUT, sideMargin) : drawing(pkg);
  // Where only one station and its approaches fit, start with the next
  // column just outside the window. The same inset works at the far end.
  const base = phoneWidth < drawn.width && phoneWidth <= BOX_W + 2 * GAP_X
    ? Math.max(sideMargin(drawn), phoneWidth - BOX_W - GAP_X + 6) : sideMargin(drawn);
  const margin = Math.max(base, haltInset(drawn));
  return { drawn, margin, top: MARGIN + CALLOUT, width: drawn.width + margin + base, height: drawn.height + 2 * MARGIN + CALLOUT };
}

// The text beside the field in Nu and Banöversikt is optional. Actual fonts,
// switches of language, two-way track, branches and hand-placed stations all
// affect the free space. Measure first, then reveal only labels that fit.
// A hidden label is still available in the track title and the map description.
function fitTimings(map: SVGSVGElement) {
  const labels = Array.from(map.querySelectorAll<SVGTextElement>(".spartid"));
  if (!labels.length) return;
  const edge = map.getBoundingClientRect();
  const busy = Array.from(map.querySelectorAll(
    ".ruta, .spar, .strecka .falt, .strecka-namn, .strecka-not, .hallplats, .pratbubbla, .forarikoner",
  ), node => node.getBoundingClientRect());
  const fits = labels.map(label => {
    const r = label.getBoundingClientRect();
    if (r.height < 10 || r.right > edge.right || r.bottom > edge.bottom) return false;
    if (busy.some(b => r.right + 3 > b.left && b.right + 3 > r.left && r.bottom + 3 > b.top && b.bottom + 3 > r.top)) {
      return false;
    }
    busy.push(r);
    return true;
  });
  labels.forEach((label, i) => label.toggleAttribute("data-plats", fits[i]));
}

export type BanoversiktProps = {
  pkg: Package;
  now: Now;
  traffic?: Traffic;
  drivers?: DriverIcons;
  label?: string;
  sectionPrefix?: string;
  /** Width over height until the actual space on the screen is measured. */
  aspect?: number;
  /** A precomputed strip is normally shown at full size. */
  strip?: ReturnType<typeof lineStrip> & { scale?: number };
  language?: "sv" | "en";
};

export function Banoversikt({ pkg, now, drivers, traffic = trafficOf(pkg, now), language = LANGUAGE, label = language === "en" ? "Track layout" : "Banöversikt", sectionPrefix, aspect = 3, strip }: BanoversiktProps) {
  const svg = useRef<SVGSVGElement>(null);
  const [room, setRoom] = useState<{ width: number; height: number }>();
  const fit = !strip;
  useEffect(() => {
    const parent = svg.current?.parentElement;
    if (!fit || !parent) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setRoom({ width, height });
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [fit]);
  const ratio = room ? room.width / room.height : aspect;
  const { drawn, margin, top, width, height } = useMemo(
    () => strip ?? lineStrip(pkg, ratio), [pkg, strip, ratio]
  );
  // Keep the direction and the whole number inside the same field even for a five-digit
  // train or a second train on the same track. A scrolling strip already has full-size text.
  const small = strip ? (strip.scale ?? 1) < 0.8 : room && Math.min(room.width / width, room.height / height) < 0.8;
  useLayoutEffect(() => {
    if (svg.current && !small) fitTimings(svg.current);
  }, [drawn, traffic, drivers, small, language]);
  // One observer for the life of the map, independent of the clock ticks.
  useEffect(() => {
    const map = svg.current;
    if (!map) return;
    const measure = () => fitTimings(map);
    const observer = new ResizeObserver(measure);
    observer.observe(map);
    const pan = map.closest(".bana-svep");
    if (pan) observer.observe(pan);
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, []);
  function trainNumber(label: string, x: number, y: number, available: number) {
    const limit = available - 8;
    const fitText = label.length * (small ? 13 : 11) > limit;
    return <text x={x} y={y + (small ? 7 : 6)} className="tagnummer" textAnchor="middle"
      textLength={fitText ? limit : undefined} lengthAdjust="spacingAndGlyphs">{label}</text>;
  }
  const en = language === "en";
  const sections = drawn.links.filter((link) => link.section).length;
  const stations = [...drawn.boxes.values()].filter(box => box.place.kind !== "halt").length;
  const description = en
    ? `${plural(stations, "station", "stations")} and ${plural(sections, "section", "sections")}`
    : `${stations} driftplatser och ${sections} sträckor`;
  const places = new Map(pkg.places.map((place) => [place.id, place]));
  const clearances = new Map(now.clearances.map((clearance) => [clearance.clearance_id, clearance]));
  const waited = (entry: OnSection) => reminderMinutes(entry.leg.clearance_id ? clearances.get(entry.leg.clearance_id)?.reminders : 0);
  const shift = (point: Point): Point => [point[0] + margin, point[1] + top];
  const name = (id: string) => places.get(id)?.name ?? id;
  const trackLabel = (entry: OnTrack, box: Box) => {
    const toward = entry.toward ? drawn.boxes.get(entry.toward) : undefined;
    if (!toward || toward === box) return entry.number;
    return directed(entry.number, route(box, toward, drawn.gaps), 0);
  };
  // H47. Keep a single field, but share the arrow if the trains are bound
  // for the same place. Limit compression and keep forecasts separate.
  const numberField = (first: OnTrack, list: OnTrack[], box: Box) => {
    const label = trackLabel(first, box);
    if (list.length === 1) return label;
    const present = list.filter(entry => entry.state !== "coming");
    const inbound = list.length - present.length;
    if (inbound && present.length) {
      const here = present.length === 1 ? label : `${present.length} ${en ? "here" : "inne"}`;
      return `${here} · ${inbound} ${en ? "inbound" : "på väg"}`;
    }
    const joined = list.every(entry => entry.toward === first.toward)
      ? trackLabel({ ...first, number: list.map(entry => entry.number).join("·") }, box)
      : list.map(entry => trackLabel(entry, box)).join("·");
    return joined.length <= 15 ? joined : `${label} · ${list.length - 1} ${en ? "more" : "till"}`;
  };
  const checkedIn = en ? "Drivers checked in" : "Incheckade förare";
  const driverText = driverSummary(drivers, pkg.places, checkedIn);
  const text = describeLine(drawn, traffic, id => places.get(id)?.name ?? (en ? "unknown location" : "okänd plats"), waited, en);
  return (
    <svg ref={svg} className="banoversikt" data-liten={small || undefined} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={[`${label}: ${description}`, driverText].filter(Boolean).join(". ")}>
      {text && <desc>{text}</desc>}
      {drawn.links.map((link) => {
        const a = drawn.boxes.get(link.a) as Box;
        const b = drawn.boxes.get(link.b) as Box;
        const points = route(a, b, drawn.gaps).map(shift);
        const path = coordinates(points);
        const section = link.section;
        if (!section) return <polyline key={`${link.a}-${link.b}`} points={path} className="spar utan" />;
        const on = traffic.sections.get(section.id) ?? [];
        const double = section.tracks === "double";
        const forward = link.a === section.place_a;
        const parts = section.parts?.length ? section.parts : [{ from_place: section.place_a, to_place: section.place_b }];
        const count = parts.length;
        // Across a fold the two vertical legs pass close to stations. Place
        // the fields, stops and label along the free return track instead.
        const fields = a.band === b.band ? points : points.slice(2, 4);
        const [mx, my] = along(fields, 0.5);
        const titleY = my - (double ? HALF_ROW : 0);
        const titleX = mx + FIELD_W / 2 + 10 + (double ? HALF_COLUMN : 0);
        const pending = on.filter(entry => entry.state === "requested").map(entry => ({
          number: entry.number,
          destination: name(entry.to),
          waited: waited(entry),
        }));
        return (
          <g key={section.id} id={sectionPrefix ? sectionPrefix + section.id : undefined} tabIndex={sectionPrefix ? -1 : undefined} className="strecka">
            {(double ? [1, -1] : [0]).map(direction => {
              const trains = on.filter(entry => !direction || (entry.from === link.a) === (direction === 1));
              const state = STATE_ORDER.find(s => trains.some(entry => entry.state === s));
              const track = parallel(points, direction, a.band !== b.band);
              const row = a.band === b.band ? track : parallel(fields, direction);
              const fieldWidth = a.band === b.band && a.y === b.y ? FIELD_W * a.w / BOX_W : FIELD_W;
              return (
                <g key={direction}>
                  <polyline points={coordinates(track)} className={`spar ${double ? "dubbel" : "enkel"}${state ? " " + SECTION_CLASS[state] : ""}`} />
                  {parts.map((_, k) => {
                    const at = (k + 0.5) / count;
                    const [x, y] = along(row, at);
                    const shown = trains.find(entry => entry.state === "occupied" && fieldAt(entry, link.a, count) === k);
                    return (
                      <g key={k}>
                        <rect x={x - fieldWidth / 2} y={y - FIELD_H / 2} width={fieldWidth} height={FIELD_H} rx={3}
                          data-leg={sectionPrefix && shown?.leg.leg} className={`falt ${shown ? "belagt" : ""}`} />
                        {shown && trainNumber(directed(shown.number, row, at, shown.from !== link.a), x, y, fieldWidth)}
                      </g>
                    );
                  })}
                </g>
              );
            })}
            {upright(fields, 0.5) ? (
              <>
                <text x={titleX} y={my - 4} className="strecka-namn">
                  {sectionLabel(section)}
                </text>
                <text x={titleX} y={my + 12} className="strecka-not">
                  {sectionNote(section, pkg, language)}
                </text>
              </>
            ) : (
              <>
                <text x={mx} y={titleY - FIELD_H - 18} className="strecka-namn" textAnchor="middle">
                  {sectionLabel(section)}
                </text>
                <text x={mx} y={titleY - FIELD_H - 4} className="strecka-not" textAnchor="middle">
                  {sectionNote(section, pkg, language)}
                </text>
              </>
            )}
            {parts.slice(0, -1).map((part, k) => {
              const [x, y] = along(fields, (k + 1) / count);
              const stop = forward ? part.to_place : (parts[count - 2 - k] ?? part).to_place;
              const side = upright(fields, (k + 1) / count);
              const extra = double ? (side ? HALF_COLUMN : HALF_ROW) : 0;
              // A halt shares the space between the section's number fields.
              // On a tightly drawn plan keep the faces below the name. Never
              // move the organiser's stations to make space for a check-in.
              const icons = drivers?.get(stop);
              const badge = icons?.length ? 22 * Math.min(icons.length, 2) + 5 : 0;
              const step = Math.abs(along(fields, k / count)[0] - x);
              const room = side ? x - extra - 24 : Math.max(28, (count > 2 ? step : step * 2) - 6);
              const label = name(stop);
              const stack = badge && !side && label.length * 7 + badge > room;
              const beside = stack ? 0 : badge;
              const length = Math.min(Math.max(28, label.length * 7), Math.max(28, room - beside));
              const left = side ? x - 20 - extra - length - beside : x - (length + beside) / 2;
              const labelX = side ? x - 20 - extra : x + beside / 2;
              const labelY = side ? y + 4 : y + 32 + extra;
              const scale = stack ? Math.min(1, room / (badge - 5)) : 1;
              return (
                <g key={`h${k}`} className="hallplats">
                  {side ? <line x1={x - 14 - extra} y1={y} x2={x + 14 + extra} y2={y} /> : <line x1={x} y1={y - 14 - extra} x2={x} y2={y + 14 + extra} />}
                  <text x={labelX} y={labelY} textAnchor={side ? "end" : "middle"}
                    textLength={badge && label.length * 9 > length ? length : undefined} lengthAdjust="spacingAndGlyphs">
                    {label}
                  </text>
                  {badge > 0 && <g transform={`translate(${stack ? x : left + (badge - 5) / 2} ${stack ? labelY + 16 : labelY - 4}) scale(${scale})`}>
                    <Checkins icons={icons} x={0} y={0} title={checkedIn} limit={2} />
                  </g>}
                </g>
              );
            })}
            {pending.length > 0 && <Requests requests={pending} en={en} x={mx} y={titleY - FIELD_H - 36} />}
            <polyline points={path} className="spar-traff">
              <title>{`${en ? "Section" : "Sträcka"} ${sectionLabel(section) ? `${sectionLabel(section)}, ` : ""}${name(section.place_a)}–${name(section.place_b)}`}</title>
            </polyline>
          </g>
        );
      })}
      {[...drawn.boxes.values()].map((box) => {
        const [x, y] = shift([box.x, box.y]);
        const place = box.place;
        // Keep clear of the large station name and of the last number field
        // above a branch. On double track both fields reach the station edge.
        const group = drivers?.get(place.id);
        const above = group?.length ? drawn.links.find(link => {
          if (!link.section || (link.a !== place.id && link.b !== place.id)) return false;
          const other = drawn.boxes.get(link.a === place.id ? link.b : link.a)!;
          return other.band === box.band && other.y < box.y && other.x === box.x;
        }) : undefined;
        const outside = above?.section?.tracks === "double" && box.w < 2 * (FIELD_W + 52);
        const center = outside ? (x + box.w + 48 < width ? x + box.w + 24 : x - 24)
          : x + box.w - (above ? 24 : 48);
        const icons = <Checkins icons={group} x={center} y={y - (place.kind === "halt" ? 6 : 11)}
          title={checkedIn} limit={above ? 2 : 4} />;
        const more = box.w - BOX_W;
        const roomy = small && more >= 40;
        const phone = place.phone && `${en ? "ext." : "tel"} ${place.phone}`;
        // Keep the extension separate even when a wider station can show
        // the whole name. Leave at least half the heading for the name.
        const phoneWidth = phone ? Math.min((box.w - 30) / 2, phone.length * (roomy ? 9 : 8)) : 0;
        const nameWidth = box.w - (phone ? 30 + phoneWidth : 24);
        const shortName = shorten(place.name, (place.phone ? 13 : 19) + Math.floor(more / 10));
        if (place.kind === "halt") return (
          <g key={place.id} className="sidogren">
            <rect className="ruta" x={x} y={y} width={box.w} height={box.h} rx={box.h / 2} />
            <text x={x + box.w / 2} y={y + 22} textAnchor="middle" className="plats-namn" aria-label={place.name}
              textLength={shortName.length * 11 > nameWidth ? nameWidth : undefined} lengthAdjust="spacingAndGlyphs">{shortName}</text>
            {icons}
            <title>{`${place.name} · ${en ? "halt without clearance" : "hållplats utan klarering"}`}</title>
          </g>
        );
        const yard = place.kind === "shadow_yard";
        const tracks = traffic.tracks.get(place.id);
        const sub = place.kind === "remote" && place.remote_from
          ? `${en ? "controlled from" : "styrs från"} ${name(place.remote_from)}`
          : ((en ? KIND_ENGLISH : KIND_TEXT)[place.kind] ?? "");
        return (
          <g key={place.id} className={`driftplats ${yard ? "skugga" : ""}`} data-bred={roomy || undefined}
            data-station={sectionPrefix ? place.id : undefined}>
            <rect x={x} y={y} width={box.w} height={box.h} rx={6} className="ruta" />
            {icons}
            {shortName !== place.name && <title>{place.name}</title>}
            <text x={x + 12} y={y + 22} className="plats-namn" aria-label={place.name}
              textLength={shortName.length * (roomy ? 14.5 : 10.5) > nameWidth ? nameWidth : undefined} lengthAdjust="spacingAndGlyphs">
              {shortName}
            </text>
            {phone && (
              <text x={x + box.w - 10} y={y + 22} className="plats-tel" textAnchor="end"
                textLength={phone.length * (roomy ? 9 : 8) > phoneWidth ? phoneWidth : undefined} lengthAdjust="spacingAndGlyphs">
                {phone}
              </text>
            )}
            <text x={x + 12} y={y + (roomy ? 42 : 38)} className="plats-sort">
              {sub}
            </text>
            {yard && (
              <text x={x + 12} y={y + HEAD_H + 16} className="plats-antal">
                {yardLabel(traffic, place.id, en)}
              </text>
            )}
            {box.tracks.map((track, i) => {
              const ty = y + HEAD_H + i * ROW_H;
              const list = orderedTrack(tracks?.get(track) ?? []);
              const entry = list[0];
              const timing = entry && list.length === 1 ? trackTiming(entry, en) : null;
              return (
                <g key={track}>
                  {(list.length > 1 || timing) && <title>{list.map(item => item.number + " " + trackNote(item, name, en)).join(" · ")}</title>}
                  <text x={x + 12} y={ty + 17} className="spar-namn">
                    {track}
                  </text>
                  <rect x={x + 40} y={ty + 2} width={box.w - 52} height={FIELD_H} rx={3} className={`falt ${entry ? TRACK_CLASS[entry.state] : ""}`} />
                  {entry && trainNumber(numberField(entry, list, box),
                    x + 40 + (box.w - 52) / 2, ty + 13, box.w - 52)}
                  {entry && timing && !small && (
                    <text className={`spartid ${TRACK_CLASS[entry.state]}`} x={x + box.w + 8} y={ty + 18}
                      aria-hidden="true">{timing}</text>
                  )}
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

type Pending = { number: string; destination: string; waited: number };

// One request per direction (H39, H47). With two, share the heading but
// keep each wait beside its own number, including when only one has a reminder.
function Requests({ requests, en, x, y }: { requests: Pending[]; en: boolean; x: number; y: number }) {
  const two = requests.length === 2;
  const reminder = requests.some(r => r.waited > 0);
  const paired = two && reminder;
  const height = paired ? 55 : two || reminder ? 46 : 30;
  const message = ({ number, destination }: Pending) =>
    en ? `${number} to ${destination} · pending` : `${number} begärt mot ${destination}`;
  const wait = ({ waited }: Pending) => waited ? `≥${waited} min ${en ? "real time" : "i verklig tid"}` : "";
  return (
    <g className="pratbubbla" transform={`translate(${x},${paired ? y + 2 : y})`}>
      <title>{requests.map(r => [message(r), wait(r)].filter(Boolean).join(" · ")).join("\n")}</title>
      <rect x={-110} y={-height} width={220} height={height} rx={6} />
      {paired && <text y={-40.5} textAnchor="middle">{en ? "Pending · wait in real time" : "Begärt · väntan i verklig tid"}</text>}
      {requests.map((r, i) => {
        const label = paired ? `${r.number} ${en ? "to" : "mot"} ${r.destination}` : message(r);
        const baseline = paired ? -23 + i * 17.5 : height === 30 ? -10 : -27 + i * 18;
        return (
          <Fragment key={r.number}>
            <text x={paired ? -101 : 0} y={baseline} textAnchor={paired ? "start" : "middle"}
              textLength={paired ? (label.length > 15 ? 135 : undefined) : label.length > 24 ? 208 : undefined} lengthAdjust="spacingAndGlyphs">
              {shorten(label, paired ? 19 : 28)}
            </text>
            {r.waited > 0 && (paired
              ? <text x={101} y={baseline} textAnchor="end" textLength={r.waited >= 1000 ? 60 : undefined}
                  lengthAdjust="spacingAndGlyphs">{`≥${r.waited} min`}</text>
              : <text y={-9} textAnchor="middle" textLength={r.waited >= 10000 ? 208 : undefined}
                  lengthAdjust="spacingAndGlyphs">{wait(r)}</text>)}
          </Fragment>
        );
      })}
    </g>
  );
}
