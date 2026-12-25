import { locale } from "@trainmeet/design";
import { tr } from "./i18n";
// Foto och kontroll, CAD-02. Label coordinates are on the module, not on the
// perspective photo. The end of every leader stays at its real millimetre value.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Module, PhotoMeasure } from "./api";
import { gableLine, onGable, type Point } from "./geometry";

const number = (n: number) => n.toLocaleString(locale(), { maximumFractionDigits: 1, useGrouping: false });

type Mark = { key: string; owner?: number; photo?: number; kind: "owner" | "photo"; at: Point; text: string; y: number };

export function dimensions(module: Module, measures: PhotoMeasure[], end: "A" | "B", unit: number) {
  const track1 = module.gables.find(g => g.end === "A")?.tracks[0] ?? 0;
  const line = gableLine(module.shape, track1, end);
  const own = module.gables.find(g => g.end === end)?.tracks ?? [];
  const observed = measures.filter(m => m.gable === end && m.track != null);
  const labels: Mark[] = [];
  const count = Math.max(own.length, ...observed.map(m => m.track!));
  for (let i = 0; i < count; i++) {
    const m = observed.find(m => m.track === i + 1);
    // A missing owner measurement is not a confirmation of the AI's guess.
    const owner = m ? m.owner : own[i];
    const key = m?.key ?? `gavel.${end.toLowerCase()}.${i + 1}`;
    const mark = (value: number, kind: Mark["kind"], text: string) => {
      const at = onGable(line, value);
      labels.push({ key, owner: owner ?? undefined, photo: m?.photo, kind, at, text, y: at[1] });
    };
    if (owner != null) mark(owner, "owner", m && !m.agrees ? tr("du {0}", number(owner)) : number(owner));
    if (m && (!m.agrees || owner == null)) mark(m.photo, "photo", tr("foto {0}", number(m.photo)));
  }
  labels.sort((a, b) => a.at[1] - b.at[1]);
  // Equal or closely spaced ends must still have distinct baselines. Centring
  // a cluster avoids pushing all of its labels past the last track.
  const gap = 3.2 * unit;
  for (let i = 0; i < labels.length; i++) {
    let first = i;
    let centre = labels[i]!.y;
    while (first > 0 && labels[first - 1]!.y + gap > centre - (i - first) * gap / 2) {
      --first;
      centre += (labels[first]!.y - centre) / (i - first + 1);
    }
    for (let j = first; j <= i; j++) labels[j]!.y = centre + (j - (first + i) / 2) * gap;
  }
  const gutter = Math.max(10, ...labels.map(l => 4.5 + l.text.length * 1.53)) * unit;
  return { end, line, labels, gutter };
}

const labelSize = 2.26;

/** Keep the same SVG and millimetre scale. On a small screen either end
 * can be brought into view, then the rest explored by panning. */
export function DrawingView({ width, height, unit, children }: {
  width: number; height: number; unit: number; children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(0);
  const [end, setEnd] = useState<"A" | "B" | null>(null);
  const font = labelSize * unit;
  // The normal drawing is limited to 640 px in height by .cad-ritning.
  const small = space > 0 && font * Math.min(space / width, 640 / height) < 13;
  const enlarged = small && end != null;

  useLayoutEffect(() => {
    const el = viewport.current!;
    const measure = () => setSpace(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!small) setEnd(null);
    const el = viewport.current!;
    el.scrollLeft = enlarged && end === "B" ? el.scrollWidth : 0;
  }, [small, enlarged, end, space]);

  function show(side: "A" | "B") {
    // Pressing the same button again after a swipe returns to that end.
    const el = viewport.current!;
    if (side === end) el.scrollLeft = side === "B" ? el.scrollWidth : 0;
    else setEnd(side);
  }

  return (
    <>
      {small && (
        <div className="cad-visa-gavel" role="group" aria-label={tr("Förstoring av ritningen")}>
          <button className="tm-knapp" type="button" aria-label={tr("Förstora gavel A")} onClick={() => show("A")}>{tr("Gavel A")}</button>
          <button className="tm-knapp" type="button" aria-label={tr("Visa hela ritningen")} disabled={!enlarged} onClick={() => setEnd(null)}>{tr("Hela")}</button>
          <button className="tm-knapp" type="button" aria-label={tr("Förstora gavel B")} onClick={() => show("B")}>{tr("Gavel B")}</button>
        </div>
      )}
      <div ref={viewport} className="cad-mattvy"
        role={enlarged ? "region" : undefined} aria-label={enlarged ? tr("Förstorad ritning") : undefined}
        tabIndex={enlarged ? 0 : undefined}>
        <div style={enlarged ? { minWidth: Math.ceil(width * 16 / font) } : undefined}>{children}</div>
      </div>
    </>
  );
}

export function GableMarks({ side, edge, unit }: { side: ReturnType<typeof dimensions>; edge: number; unit: number }) {
  const d = side.end === "A" ? -1 : 1;
  const x = edge + d * 1.65 * unit;
  const [cx, cy] = side.line.corner;
  const digits = side.labels.filter(m => m.kind === "owner");
  const anchor = d < 0 ? "end" : "start";
  return (
    <g className="cad-fotomatt" fontSize={unit * labelSize} strokeWidth={unit * 0.18}>
      {digits.length > 0 && (
        <path className="cad-egen-linje" fill="none"
          d={`M${cx} ${cy}H${x}V${digits.at(-1)!.at[1]}`} strokeDasharray={`${unit * 0.6} ${unit * 0.35}`} />
      )}
      {side.labels.map(({ key, kind, owner, photo, at: [px, py], text, y }) => (
        <g key={key + kind} data-matt={key} data-egen={owner} data-foto={photo} className={kind === "photo" ? "cad-fotovarde" : "cad-egetvarde"}>
          <path fill="none" d={`M${px} ${py}H${x}L${x + d * unit * 1.1} ${y}`} />
          {kind === "photo" ? (
            <rect x={px - unit * 1.9} y={py - unit * 1.2} width={unit * 3.8} height={unit * 2.4} rx={unit * 0.6} fill="none" strokeWidth={unit * 0.28} />
          ) : (
            <path d={`M${x - unit * 0.52} ${py + unit * 0.52}l${unit * 1.04} ${-unit * 1.04}`} />
          )}
          <text x={x + d * unit * 1.55} y={y} dy="0.35em" textAnchor={anchor}>{text}</text>
        </g>
      ))}
    </g>
  );
}
