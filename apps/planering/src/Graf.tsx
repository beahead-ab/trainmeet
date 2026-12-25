import { useEffect, useId, useLayoutEffect, useRef, useState, type Ref, type RefObject } from "react";
import { dayName, labelRows, lineSections, type Weekday } from "@trainmeet/hubben";
import type { Check, Draft, Finding } from "./api";
import { plural, trainName, type Package } from "./data";
import { clock, DAY, DAY_FULL, endTime, firstOccurrence, KIND, lines, marksOf, minutes, onLine, runTimes, runs, trafficDays, type Line, type Mark } from "./graf";
import { t } from "./i18n";

// Graf (S6): the day's trains along one line as a graphical timetable, after the planning
// program's sheets, with the traffic check's findings numbered. The places stand fixed to the
// left and the day scrolls sideways; drag it with the mouse. Print as PDF on A3, the whole day.

const ZOOM = [1, 2, 3, 4, 6, 7, 8];
const findingNames = () => new Map([
  ["single_track_conflict", t("Möte på enkelspår")],
  ["track_conflict", t("Två tåg på samma spår")],
  ["close_following", t("Tågen följer tätt")],
  ["no_section", t("Sträcka saknas")],
]);

function VisiblePeriod({ area, scale }: { area: RefObject<HTMLDivElement | null>; scale: number }) {
  const [period, setPeriod] = useState("");
  // The graph is the following sibling. Its ref and initial scroll offset must be set first.
  useEffect(() => {
    const node = area.current;
    if (!node) return;
    const ticks = Array.from(node.querySelectorAll<SVGGElement>("[data-minute]"),
      group => ({ group, x: Number(group.dataset.minute) * scale }));
    const show = () => {
      const left = Math.max(0, node.scrollLeft);
      const right = left + node.clientWidth;
      setPeriod(`${clock(Math.floor(left / scale))}–${endTime(Math.ceil(right / scale))}`);
      // Leave room for each visible HH:MM (about 38 px) and a gap. Move
      // only the captions that would run out of space, never the grid.
      const visible = ticks.filter(t => t.x >= left && t.x <= right);
      const inset = 21;
      const space = Math.min(46, (right - left - 2 * inset) / Math.max(1, visible.length - 1));
      let i = 0;
      for (const { group, x } of ticks) {
        const edge = visible[i]?.group === group ? "inside" : "outside";
        if (group.dataset.edge !== edge) group.dataset.edge = edge;
        if (edge === "outside") continue;
        const min = left + inset + i * space;
        const max = right - inset - (visible.length - i - 1) * space;
        const shift = Math.max(min, Math.min(x, max)) - x;
        group.style.setProperty("--tid-x", `${shift}px`);
        i++;
      }
    };
    const observer = new ResizeObserver(show);
    observer.observe(node);
    node.addEventListener("scroll", show);
    show();
    return () => { observer.disconnect(); node.removeEventListener("scroll", show); };
  }, [area, scale]);
  return <span className="graf-tid" title={t("Synligt tidsintervall")}>{period}</span>;
}

type SheetProps = { pkg: Package; line: Line; day: string; kinds: Map<string, string | null>; marks: Mark[]; perMinute: number; compact?: boolean; height?: number };

/** What one line on one day looks like: the rows, the hours, the trains and the marks. */
export function sheet({ pkg, line, day, kinds, perMinute, compact = false, height: wanted }: SheetProps) {
  const names = new Map(pkg.places.map((place) => [place.id, place]));
  const run = runTimes(pkg);
  const distance = [0];
  for (let i = 1; i < line.places.length; i++) {
    distance.push(line.distances ? (line.distances[i] ?? 0) : (distance[i - 1] ?? 0) + run(line.places[i - 1] as string, line.places[i] as string));
  }
  const total = Math.max(distance[distance.length - 1] ?? 0, 1);
  const gaps = distance
    .slice(1)
    .map((value, i) => value - (distance[i] ?? 0))
    .filter((gap) => gap > 0);
  const smallest = Math.min(...gaps, total);
  const top = compact ? 34 : 36;
  const bottom = compact ? 26 : 30;
  // A3 has a fixed height. Stretching a whole sheet for a single short
  // section can push the plot off the page, away from its heading.
  const inner = compact ? (wanted ?? 780) : Math.min(Math.max(wanted ?? 520, (22 * total) / smallest), 1100);
  const height = top + inner + bottom;
  const rows = new Map(line.places.map((place, i) => [place, i]));
  const rowY = line.places.map((_, i) => top + ((distance[i] ?? 0) / total) * inner);
  const left = compact ? 150 : 0;
  const width = DAY * perMinute;
  const x = (minute: number) => left + minute * perMinute;
  const sections = lineSections(pkg, line);
  const trains = (pkg.trains ?? [])
    .map((train) => ({ train, found: runs(train, rows, day, sections.through) }))
    .filter(({ found }) => found.length > 0)
    .map(({ train, found }) => ({ train, found, kind: KIND[kinds.get(train.train_type ?? "") ?? ""] ?? "okand", label: trainName(train) }));
  const bands = sections.bands.map(({ from, to }) => ({
    label: t("Dubbelspår {v}–{v2}", { v: names.get(from)?.name ?? from, v2: names.get(to)?.name ?? to }),
    start: rowY[rows.get(from)!]!,
    end: rowY[rows.get(to)!]!,
  })).filter(band => band.end > band.start);
  return { names, top, inner, height, rows, rowY, left, width, x, trains, bands };
}

// The fixed margin narrows on a phone. Print uses a different margin and
// is still hidden when React lays it out, so measure the type off-screen.
function PlaceLabels({ line, names, rowY, height, left }: Pick<ReturnType<typeof sheet>, "names" | "rowY" | "height" | "left"> & { line: Line }) {
  const group = useRef<SVGGElement>(null);
  const edge = left || 168;
  const labels = labelRows(line.places.map((place, i) => ({
    place, name: names.get(place)?.name ?? place, y: rowY[i]!,
  })), height, 16.5);
  useLayoutEffect(() => {
    const el = group.current!;
    const margin = el.closest(".graf-vanster");
    const ctx = document.createElement("canvas").getContext("2d")!;
    const fit = () => {
      const start = margin ? edge - margin.clientWidth : 0;
      for (const word of el.querySelectorAll("tspan")) {
        const style = getComputedStyle(word);
        ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const room = Number(word.getAttribute("x")) - start - 5;
        if (room > 0 && ctx.measureText(word.textContent ?? "").width > room) word.setAttribute("textLength", String(room));
        else word.removeAttribute("textLength");
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    if (margin) observer.observe(margin);
    // Large screens use larger type even when the margin stays the same.
    const large = matchMedia("(min-width: 1101px)");
    large.addEventListener("change", fit);
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      large.removeEventListener("change", fit);
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [line, names, edge, height]);
  return <g ref={group}>
    {labels.map(({ place, words, at, y, step }, index) => {
      const shifted = Math.abs(at - y) > 0.5;
      const x = edge - (shifted ? 24 : 12);
      const size = `min(1em, ${step * (words.length > 1 ? 0.85 : 1)}px)`;
      return (
        <g key={index}>
          {shifted && <line className="graf-ledare" x1={x + 4} y1={at} x2={edge} y2={y} />}
          <text x={x} y={at + 4} className={names.get(place)?.kind === "halt" ? "plats halt" : "plats"} aria-label={words.join(" ")}>
            {words.map((word, i) => (
              <tspan key={i} x={x} dy={i ? step : words.length === 2 ? -step / 2 : 0}
                style={{ fontSize: size }} lengthAdjust="spacingAndGlyphs">{word}</tspan>
            ))}
          </text>
        </g>
      );
    })}
  </g>;
}

export function GrafBlad(props: SheetProps & { scroller?: Ref<HTMLDivElement> }) {
  const { line, marks, perMinute, compact = false } = props;
  const { names, top, inner, height, rows, rowY, left, width, x, trains, bands } = sheet(props);
  const paper = useRef<SVGSVGElement>(null);
  const sheetId = useId();
  // A clipped train number can read as a different train. Do not move the
  // line or the number. Show the number when every digit is on the sheet.
  useEffect(() => {
    const area = paper.current?.parentElement;
    if (compact || !area) return;
    const observer = new IntersectionObserver(entries => {
      for (const { target, intersectionRatio } of entries)
        target.toggleAttribute("data-cut", intersectionRatio < 1);
    }, { root: area, threshold: 1 });
    area.querySelectorAll(".tagg .nr").forEach(label => observer.observe(label));
    return () => observer.disconnect();
  }, [compact, line.id, perMinute, props.day, props.pkg]);
  // Place the number alongside its own run. If two departures are close, try the
  // opposite side or move on along the path. Do not move either train's times.
  const occupied: { x: number; y: number; width: number }[] = [];
  const gap = compact ? 15 : 19;
  const labelWidth = (number: string) => number.length * (compact ? 8 : 10) + 4;
  function reserve(x: number, y: number, w: number) {
    if (x < left || x + w > left + width || y < top + 8 || y > top + inner + 4) return false;
    if (occupied.some(b => Math.abs(b.y - y) < gap && b.x < x + w && x < b.x + b.width)) return false;
    occupied.push({ x, y, width: w });
    return true;
  }
  function labelAt(points: [number, number][], number: string) {
    // The full-day printout keeps its smaller type. The screen needs more
    // space between labels at every zoom, including after a change of line.
    const w = labelWidth(number);
    for (let i = 1; i < points.length; i++) {
      const [x0, y0] = points[i - 1]!;
      const [x1, y1] = points[i]!;
      if (x1 < left || x0 > left + width) continue;
      const start = x0 < left && x1 > x0 ? (left - x0) / (x1 - x0) : 0;
      for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
        const t = start + fraction * (1 - start);
        const px = x0 + t * (x1 - x0);
        const py = y0 + t * (y1 - y0);
        if (px < left || px > left + width) continue;
        const down = y1 >= y0;
        for (const dy of down ? [gap - 1, -5] : [-5, gap - 1]) {
          for (const dx of [4, -w]) {
            const x = px + dx, y = py + dy;
            if (reserve(x, y, w)) return { x, y };
          }
        }
      }
    }
    return null;
  }
  const step = perMinute >= 3 ? 10 : 30;
  const ticks: number[] = [];
  for (let minute = 0; minute <= DAY; minute += step) ticks.push(minute);
  const placeLabels = <PlaceLabels line={line} names={names} height={height} rowY={rowY} left={left} />;
  // Keep each interval at its exact minutes. When two numbers meet, move the
  // circle along its own band first. Only a full band needs a leader to the side.
  const badges: { x: number; y: number; r: number }[] = [];
  function* positions(centre: number, low: number, high: number, step: number) {
    yield centre;
    for (let d = step; centre + d <= high || centre - d >= low; d += step) {
      if (centre + d <= high) yield centre + d;
      if (centre - d >= low) yield centre - d;
    }
  }
  function badgeAt(cx: number, y1: number, y2: number, number: number) {
    const r = Math.max(y1 === y2 ? 11 : 10, 4 * String(number).length + 2);
    const gap = 2 * r + 4;
    const min = left + r + 2;
    const max = left + width - r - 2;
    const x0 = Math.min(max, Math.max(min, cx));
    const y0 = (y1 + y2) / 2;
    for (const px of positions(x0, min, max, gap)) {
      for (const py of positions(y0, y1 + r + 2, y2 - r - 2, gap)) {
        if (badges.some(b => Math.hypot(px - b.x, py - b.y) < r + b.r + 4)) continue;
        return { x: px, y: py, r };
      }
    }
    return { x: x0, y: y0, r };
  }
  const findings = (
    <g className="fyndlager">
      {marks.map((mark) => {
        if (!onLine(mark, line)) return null;
        if (mark.from !== undefined) {
          const a = rows.get(mark.from);
          const b = rows.get(mark.to ?? "");
          if (a === undefined || b === undefined) return null;
          const [y1, y2] = [rowY[a] ?? 0, rowY[b] ?? 0].sort((p, q) => p - q) as [number, number];
          if (mark.intervals) {
            return mark.intervals.filter((p) => p.day === props.day).map(({ start, end }, i) => {
              const cx = x((start + end) / 2);
              const badge = badgeAt(cx, y1, y2, mark.number);
              badges.push(badge);
              const { x: labelX, y: cy, r } = badge;
              occupied.push({ x: labelX - r - 1, y: cy + 4, width: 2 * (r + 1) });
              return (
                <g key={`${mark.number}-${i}`} className="intervall" data-fynd={mark.number}>
                  <title>{`${mark.number}. ${mark.message} · ${clock(start)}–${endTime(end)}`}</title>
                  <rect x={x(start)} y={y1} width={x(end) - x(start)} height={y2 - y1} className={`band ${mark.severity}`} />
                  {Math.abs(labelX - cx) > r + 2 && (
                    <line x1={cx} y1={cy} x2={labelX} y2={cy} stroke={mark.severity === "conflict" ? "var(--rod)" : "var(--gul)"} strokeDasharray="3 2" />
                  )}
                  <circle cx={labelX} cy={cy} r={r} className={`ring ${mark.severity}`} />
                  <text x={labelX} y={cy + 4} className={`nummer ${mark.severity}`}>{mark.number}</text>
                </g>
              );
            });
          }
          const half = 4 * String(mark.number).length + 2;
          const labelY = (y1 + y2) / 2 + 4;
          occupied.push({ x: left, y: labelY, width: half * 2 });
          return (
            <g key={mark.number}>
              <rect x={x(0)} y={y1} width={width} height={Math.max(y2 - y1, 2)} className={`band ${mark.severity}`} />
              <text x={left + half} y={labelY} className={`nummer ${mark.severity}`}>
                {String(mark.number)}
              </text>
            </g>
          );
        }
        const row = rows.get(mark.place ?? "");
        if (row === undefined || mark.minute === null || mark.minute === undefined) return null;
        const cx = x(mark.minute);
        const cy = rowY[row] ?? 0;
        // Keep the hollow ring on the station. A crowded minute or an edge
        // needs a leader back to the true time. Leave the hour labels clear.
        const badge = badgeAt(cx, cy, cy, mark.number);
        badges.push(badge);
        const { x: labelX, r } = badge;
        const labelY = cy - r - 5 < top + 8 ? cy + r + 15 : cy - r - 5;
        for (const y of [cy + 4, labelY]) occupied.push({ x: labelX - r - 1, y, width: 2 * (r + 1) });
        return (
          <g key={mark.number} data-fynd={mark.number}>
            <title>{`${mark.number}. ${mark.message} · ${clock(mark.minute)}`}</title>
            {labelX !== cx && (
              <line x1={cx} y1={cy} x2={labelX} y2={cy} stroke="var(--rod)" strokeDasharray="3 2" />
            )}
            <circle cx={labelX} cy={cy} r={r} className={`ring ${mark.severity}`} />
            <text x={labelX} y={labelY} className={`nummer ${mark.severity}`}>
              {String(mark.number)}
            </text>
          </g>
        );
      })}
    </g>
  );
  // Reserve the usual positions first. A train that only visits the junction
  // on this sheet has no next leg to follow if both sides of its stop are full.
  const curves = trains.flatMap(({ train, found, kind, label }) =>
    found.map((points, index) => ({
      train, kind, label, points, index,
      stop: points.every(p => p[1] === points[0]?.[1]),
      at: labelAt(points.map(([minute, row]) => [x(minute), rowY[row] ?? 0]), train.number),
    })),
  );
  // Keep the existing order for leaders and for trains that overlap.
  curves.sort((a, b) => Number(a.stop) - Number(b.stop));
  function leaderAt(x1: number, y1: number, number: string) {
    const w = labelWidth(number);
    const reach = w + gap;
    for (let row = 1; row <= 3; row++) {
      for (const py of [y1 + gap - 1 + row * gap, y1 - 5 - row * gap]) {
        if (py < top + 8 || py > top + inner + 4) continue;
        // Pass the leader through a gap between the nearer numbers.
        const down = py > y1;
        const y2 = down ? py - (compact ? 11 : 14) : py + 3;
        const nearer = occupied.filter(b => down ? y1 < b.y && b.y < py : py < b.y && b.y < y1);
        for (const x2 of positions(x1, Math.max(left, x1 - reach), Math.min(left + width, x1 + reach), 2)) {
          if (nearer.some(b => b.x - 2 < x2 && x2 < b.x + b.width - 2)) continue;
          for (const start of [x2 - w + (compact ? 8 : 0), x2]) {
            const px = Math.max(left, Math.min(start, left + width - w));
            if (reserve(px, py, w)) {
              const turn = y1 + (down ? 3 : -3);
              return { x: px, y: py, link: `${x1},${y1} ${x2},${turn} ${x2},${y2}` };
            }
          }
        }
      }
    }
    return null;
  }
  function linkedLabel({ train, points, stop }: typeof curves[number]) {
    const first = points[0], last = points.at(-1);
    if (!first || !last) return null;
    if (stop) {
      const centre = (x(Math.max(0, first[0])) + x(Math.min(DAY, last[0]))) / 2;
      return leaderAt(centre, rowY[first[1]] ?? 0, train.number);
    }
    // A short run beside a numbered finding can also need a leader.
    // Attach it to the visible part of a leg, including across midnight.
    for (let i = 1; i < points.length; i++) {
      const [a, from] = points[i - 1]!;
      const [b, to] = points[i]!;
      if (b < 0 || a > DAY || from === to) continue;
      const start = Math.max(0, a);
      const end = Math.min(DAY, b);
      for (const fraction of [0.5, 0.25, 0.75, 0, 1]) {
        const minute = start + fraction * (end - start);
        const t = b > a ? (minute - a) / (b - a) : fraction;
        const y = (rowY[from] ?? 0) * (1 - t) + (rowY[to] ?? 0) * t;
        const at = leaderAt(x(minute), y, train.number);
        if (at) return at;
      }
    }
    return null;
  }
  const blad = (
    <svg ref={paper} className="graf-blad" width={left + width + 16} height={height} viewBox={`0 0 ${left + width + 16} ${height}`} role="img" aria-label={t("Tågdiagram {name}", { name: line.name })}>
      {bands.length > 0 && <desc>{bands.map(b => b.label).join(". ")}</desc>}
      {bands.map(({ start, end, label }) => (
        <rect key={start} className="graf-dubbel" x={left} y={start} width={width} height={end - start}>
          <title>{label}</title>
        </rect>
      ))}
      <g className="rutnat">
        {ticks.map((minute) => {
          const hour = minute % 60 === 0;
          const half = minute % 30 === 0;
          const caption = hour || (half && perMinute >= 3 && !compact);
          // The first and last captions must stay inside the sheet. The
          // timeline ends at 24:00, even though clock() wraps to 00:00.
          const anchor = minute === 0 ? "start" : minute === DAY ? "end" : "middle";
          return (
            <g key={minute} textAnchor={anchor} data-minute={caption && !compact ? minute : undefined}>
              <line x1={x(minute)} x2={x(minute)} y1={top} y2={top + inner} className={hour ? "timme" : half ? "halvtimme" : "tiominut"} />
              {caption && (
                <>
                  <text x={x(minute)} y={top - 12} className="tid">
                    {endTime(minute)}
                  </text>
                  <text x={x(minute)} y={top + inner + 20} className="tid">
                    {endTime(minute)}
                  </text>
                </>
              )}
            </g>
          );
        })}
        {line.places.map((place, i) => (
          <line key={i} x1={x(0)} x2={x(DAY)} y1={rowY[i]} y2={rowY[i]} className={names.get(place)?.kind === "halt" ? "rad halt" : "rad"} />
        ))}
      </g>
      {compact && placeLabels}
      <g className="tag">
        {/* All lines below all numbers. Reuse the same geometry for the
            pointer and hover highlight. IDs are local to this screen or A3 sheet. */}
        <g className="tagkurvor" aria-hidden="true">
          {curves.map(({ train, index, points, kind }, i) => (
            <path key={`${train.id}-${index}`} className={`taglinje ${kind}`} id={`${sheetId}-${i}`}
              d={points.map(([minute, row], j) => `${j ? "L" : "M"}${x(minute).toFixed(1)},${(rowY[row] ?? 0).toFixed(1)}`).join(" ")} />
          ))}
        </g>
        {curves.map((curve, i) => {
          const { train, points, kind, label, index } = curve;
          const first = points[0];
          const last = points[points.length - 1];
          if (!first || !last) return null;
          const from = names.get(first[2].place)?.name ?? "";
          const to = names.get(last[2].place)?.name ?? "";
          const linked = curve.at ? null : linkedLabel(curve);
          const at = curve.at ?? linked;
          return (
            <g key={`${train.id}-${index}`} className={`tagg ${kind}`}>
              <title>{`${label} · ${from} ${clock(first[0])} – ${to} ${clock(last[0])}`}</title>
              <use href={`#${sheetId}-${i}`} />
              {at && <text x={at.x} y={at.y} className="nr">{train.number}</text>}
              {linked && <polyline points={linked.link} className="hanvisning" />}
            </g>
          );
        })}
      </g>
      {findings}
    </svg>
  );
  if (compact) return <>{blad}{bands.length > 0 && <span className="teckning dubbel">{t("dubbelspår")}</span>}</>;
  return (
    <div className="graf">
      <div className="graf-vanster">
        <svg className="graf-namn" width={168} height={height} viewBox={`0 0 168 ${height}`} aria-hidden="true">
          {placeLabels}
        </svg>
      </div>
      <div
        className="graf-rulla"
        ref={props.scroller}
        tabIndex={0}
        role="region"
        aria-label={t("Dygnet på {name}. Rulla i sidled med piltangenterna. Home går till början och End till slutet av dygnet.", { name: line.name })}
        aria-keyshortcuts="Home End"
        onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.key !== "Home" && event.key !== "End") return;
          event.preventDefault();
          event.currentTarget.scrollLeft = event.key === "Home" ? 0 : event.currentTarget.scrollWidth;
        }}
      >
        {blad}
      </div>
    </div>
  );
}

export type GrafProps = {
  draft: Draft | null;
  findings: Finding[] | null;
  lineVisits?: Check["line_visits"];
  revision?: string;
  findingId?: string;
};

export function GrafPage({ draft, findings, lineVisits, revision, findingId }: GrafProps) {
  const pkg = draft?.package ?? null;
  const all = pkg ? lines(pkg) : [];
  const days = pkg ? trafficDays(pkg) : [];
  const [lineId, setLineId] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [zoom, setZoom] = useState(() => {
    // Roughly three hours at the reference size of 1920 × 1004.
    const width = typeof window === "undefined" ? 1280 : window.innerWidth;
    return width >= 1800 ? 5 : width >= 1600 ? 4 : width < 700 ? 2 : 3;
  });
  const [printing, setPrinting] = useState<Line[] | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const drawnZoom = useRef<number | null>(null);
  const keep = useRef<number | null>(null);

  const kinds = new Map((draft?.rulebook?.train_types ?? []).map((rule) => [rule.code, rule.content ?? null]));
  const marks = pkg && findings ? marksOf(pkg, findings, lineVisits) : [];
  const matches = findingId && draft && revision === String(draft.revision)
    ? marks.filter(mark => findings?.[mark.number - 1]?.id === findingId) : [];
  const selected = matches.length === 1 ? matches[0] : null;
  const target = selected && firstOccurrence(selected, all, days);
  const line = all.find((item) => item.id === lineId) ?? target?.line ?? all[0];
  const shownDay = day && days.includes(day) ? day : target?.day ?? days[0] ?? "mon";
  const dayMarks = marks.filter((mark) => !mark.days || mark.days.includes(shownDay));

  // The middle of what is seen stays in the middle when the scale changes; the first time,
  // the clock's start, where the game begins (the night before stands to the left).
  useLayoutEffect(() => {
    const area = scroller.current;
    if (!area || !pkg) return;
    const perMinute = ZOOM[zoom] ?? 3;
    const start = minutes((pkg.clock as { start_time?: string } | undefined)?.start_time) ?? 360;
    const middle = keep.current ?? (drawnZoom.current === null ? Math.max(0, start - 30) + area.clientWidth / 2 / perMinute : null);
    if (middle !== null) area.scrollLeft = Math.max(0, middle * perMinute - area.clientWidth / 2);
    keep.current = null;
    drawnZoom.current = perMinute;
  }, [zoom, line?.id, shownDay, pkg]);

  // Drag the sheet sideways with the mouse, as in the old graph.
  useEffect(() => {
    let dragging: { x: number; left: number } | null = null;
    const down = (event: PointerEvent) => {
      if (!scroller.current || event.button !== 0 || !scroller.current.contains(event.target as Node)) return;
      dragging = { x: event.clientX, left: scroller.current.scrollLeft };
    };
    const move = (event: PointerEvent) => {
      if (dragging && scroller.current) scroller.current.scrollLeft = dragging.left - (event.clientX - dragging.x);
    };
    const up = () => (dragging = null);
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, []);

  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(null);
  }, [printing]);

  const rezoom = (next: number) => {
    const area = scroller.current;
    if (area && drawnZoom.current) keep.current = (area.scrollLeft + area.clientWidth / 2) / drawnZoom.current;
    setZoom(Math.max(0, Math.min(next, ZOOM.length - 1)));
  };

  const pointTo = (minute: number, number: number) => {
    const area = scroller.current;
    if (!area) return;
    area.scrollLeft = minute * (ZOOM[zoom] ?? 3) - area.clientWidth / 2;
    area.focus({ preventScroll: true });
    const header = document.querySelector(".tm-sidhuvud")?.getBoundingClientRect().height ?? 0;
    const view = area.getBoundingClientRect();
    // Several conflicts can share a minute. Keep that minute in view if
    // possible, but never cut the requested number at the phone's edge.
    const target = view.left + minute * (ZOOM[zoom] ?? 3) - area.scrollLeft;
    const distance = (box: DOMRect) => Math.abs((box.left + box.right) / 2 - target);
    const [badge] = Array.from(area.querySelectorAll(`[data-fynd="${number}"] circle`))
      .map(el => el.getBoundingClientRect()).sort((a, b) => distance(a) - distance(b));
    if (badge) {
      if (badge.left < view.left + 4) area.scrollLeft += badge.left - view.left - 4;
      else if (badge.right > view.right - 4) area.scrollLeft += badge.right - view.right + 4;
    }
    // Keep the selected finding below the sticky Hub header, including phones where
    // the whole sheet cannot fit. Leave room for the visible hours above the grid.
    const period = document.querySelector(".graf-tid")?.getBoundingClientRect();
    const top = Math.min(view.top - 54, (period?.top ?? view.top) - 12) - header;
    window.scrollBy(0, badge ? Math.max(top, badge.bottom - window.innerHeight + 20) : top);
  };

  // The draft and the check arrive separately. Follow a link once, then
  // leave panning, zooming and further choices to the reader.
  const followed = useRef(false);
  useLayoutEffect(() => {
    if (followed.current || !target || !selected || day || lineId) return;
    followed.current = true;
    pointTo(target.minute, selected.number);
  }, [target, selected, day, lineId]);

  if (!draft) return <p className="liten">{t("Hämtar träffen …")}</p>;
  const warning = findingId && findings && !target && (
    <p id="graf-lankfel" className="att-kolla" role="status">
      {revision === String(draft.revision)
        ? t("Fyndet i länken går inte att placera i grafen.")
        : t("Länken gäller en annan revision av utkastet.")}
      {pkg && line && <> <a href="#i-grafen">{t("Granska fynden i revision {revision}", { revision: draft.revision })}</a></>}
    </p>
  );
  const heading = (
    <div className="sidrubrik">
      <div>
        <p className="overrubrik">{draft.meet.name}</p>
        <h1>{t("Graf")}</h1>
      </div>
      <span className="under">{findings ? t("dygnets tåg, med kontrollens fynd") : t("dygnets tåg")}</span>
    </div>
  );
  if (!pkg || !line) {
    return (
      <>
        {heading}
        {warning}
        <section className="kort" id="empty">
          <p className="liten">{t("Lägg till underlag under Data först.")}</p>
        </section>
      </>
    );
  }
  const drawn = sheet({ pkg, line, day: shownDay, kinds, marks: dayMarks, perMinute: ZOOM[zoom] ?? 3 });
  return (
    <>
      {heading}
      {warning}
      <div className="graf-yta" id="graph-page">
        <section className="kort graf-kort" aria-label={t("Tågdiagrammet")}>
          <div className="graf-rad">
            <div id="days" className="segment" role="group" aria-label={t("Trafikdag")}>
              {days.map((item) => (
                <button key={item} type="button" aria-pressed={item === shownDay} onClick={() => setDay(item)}>
                  {DAY_FULL[item]}
                </button>
              ))}
            </div>
            <label className="valj">
              {t("Linje")}{" "}
              <select id="line" value={line.id} onChange={(event) => setLineId(event.target.value)}>
                {all.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <span className="fyll" />
            <VisiblePeriod area={scroller} scale={ZOOM[zoom] ?? 3} />
            <div className="segment" role="group" aria-label={t("Skala")}>
              <button type="button" id="zoom-out" disabled={zoom === 0} aria-label={t("Visa mer av dygnet")} onClick={() => rezoom(zoom - 1)}>
                −
              </button>
              <button type="button" id="zoom-in" disabled={zoom === ZOOM.length - 1} aria-label={t("Visa mindre av dygnet")} onClick={() => rezoom(zoom + 1)}>
                +
              </button>
            </div>
          </div>
          <div id="graph">
            <GrafBlad pkg={pkg} line={line} day={shownDay} kinds={kinds} marks={dayMarks} perMinute={ZOOM[zoom] ?? 3} scroller={scroller} />
          </div>
          <footer className="graf-fot">
            <span id="graph-count" className="liten">{t("{plural} på {v} på {name} · dra i sidled för resten av dygnet", { plural: plural(drawn.trains.length, t("tåg"), t("tåg")), v: dayName(shownDay as Weekday), name: line.name })}</span>
            <span className="fyll" />
            <span className="teckning resande">{t("resande")}</span>
            <span className="teckning gods">{t("gods")}</span>
            <span className="teckning tjanst">{t("tjänst")}</span>
            <span className="teckning okand">{t("okänt slag")}</span>
            {drawn.bands.length > 0 && <span className="teckning dubbel">{t("dubbelspår")}</span>}
          </footer>
        </section>
        <aside className="kort graf-sida" aria-labelledby="i-grafen">
          <h2 id="i-grafen" tabIndex={-1}>
            {t("I grafen")} <span className="liten">{t("trafikkontrollen")}</span>
          </h2>
          <ol id="graph-findings" className="numrerade" role="list">
            {findings === null ? (
              <li className="tom">{t("Trafikkontroll saknas för den här revisionen.")}</li>
            ) : marks.length ? (
              marks.map((mark) => {
                const finding = findings[mark.number - 1];
                const title = findingNames().get(finding?.code ?? "");
                const minute = mark.minute;
                return (
                  <li key={mark.number} className={onLine(mark, line) ? undefined : "annan"}>
                    <div className="fyndrubrik">
                      <span className={`fyndnummer ${mark.severity}`}>{mark.number}</span>
                      {title && <strong>{title}</strong>}
                      <span className={`pill ${mark.severity}`}>{mark.severity === "conflict" ? t("Konflikt") : t("Iakttagelse")}</span>
                    </div>
                    <p>{mark.message}</p>
                    {!mark.place && !(mark.from && mark.to) ? <p className="liten">{t("Platsen i grafen är okänd.")}</p> :
                      !onLine(mark, line) ? <p className="liten">{t("Inte på den här linjen.")}</p> :
                      mark.intervals?.length === 0 ? <p className="liten">{t("Tid saknas i kontrollsvaret. Kör trafikkontrollen igen.")}</p> : null}
                    {onLine(mark, line) && !!mark.days?.length && !mark.days.includes(shownDay) && <p className="liten">{t("Inte den här dagen.")}</p>}
                    {onLine(mark, line) && !mark.singleVisit && minute != null && mark.days?.includes(shownDay) && (
                      <button className="lank" type="button" onClick={() => pointTo(minute, mark.number)}>
                        {t("Visa {clock}", { clock: clock(minute) })}
                      </button>
                    )}
                    {onLine(mark, line) && mark.intervals?.filter((p) => p.day === shownDay).map(({ start, end }, i) => (
                      <button className="lank" key={i} type="button" onClick={() => pointTo((start + end) / 2, mark.number)}>
                        {t("Visa {clock}–{endTime}", { clock: clock(start), endTime: endTime(end) })}
                      </button>
                    ))}
                    {finding && mark.visits && onLine(mark, line) && mark.days?.includes(shownDay) && (
                      <a className="till-data" aria-label={t("Visa i Data · fynd {number}", { number: mark.number })}
                        href={`/planering/${encodeURIComponent(draft.meet.id)}/data?block=calls&revision=${draft.revision}&fynd=${encodeURIComponent(finding.id)}`}>
                        {t("Visa i Data")}
                      </a>
                    )}
                  </li>
                );
              })
            ) : (
              <li className="tom">{t("Inga fynd.")}</li>
            )}
          </ol>
          <p className="overrubrik">{t("Skriv ut")}</p>
          <p className="liten">{t("PDF på A3 liggande, hela dygnet. Välj Spara som PDF i utskriften.")}</p>
          <div className="rad">
            <button type="button" id="print-line" disabled={findings === null} onClick={() => setPrinting([line])}>
              {t("Den här linjen")}
            </button>
            <button type="button" id="print-all" disabled={findings === null} className="lank" onClick={() => setPrinting(all)}>
              {t("Alla linjer")}
            </button>
          </div>
        </aside>
      </div>
      <div id="print" className="utskrift" aria-hidden="true">
        {printing?.map((item) => (
          <section key={item.id} className="utskriftssida">
            <h2>{`${draft.meet.name} · ${item.name} · ${DAY_FULL[shownDay] ?? shownDay}`}</h2>
            <GrafBlad pkg={pkg} line={item} day={shownDay} kinds={kinds} marks={dayMarks} perMinute={1} compact height={780} />
          </section>
        ))}
      </div>
    </>
  );
}
