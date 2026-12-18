// STD-03, STD-12, #973. A second, non-operating view of the open panel.
// The scroll frame, not the thumbnail, owns the view. Use the panel's SVG
// coordinates so the frame can be bordered, letterboxed or scaled.
import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { nearestRail } from "./mjuk";
import { revealPanel } from "./HittaTag";
import { round } from "./sparplan";
import type { Cell, TrackState } from "./stallverk";
import type { Say } from "./texter";

type Rail = { piece: string; cells: Cell[]; state: TrackState; colour: string; dim?: boolean };
type Mark = { at: Cell; colour: string };
type Props = {
  frame: RefObject<HTMLDivElement | null>;
  box: [number, number, number, number];
  cuts?: number[];
  rails: Rail[];
  marks: Mark[];
  ground: string;
  say: Say;
};

const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));

function geometry(div: HTMLElement) {
  const svg = div.querySelector<SVGSVGElement>("svg.stv-panel");
  const matrix = svg?.getScreenCTM();
  if (!matrix || !matrix.a || !matrix.d) return null;
  const outer = div.getBoundingClientRect();
  const left = outer.left + div.clientLeft, top = outer.top + div.clientTop;
  const corner = new DOMPoint(left, top).matrixTransform(matrix.inverse());
  return { x: corner.x, y: corner.y, width: div.clientWidth / matrix.a, height: div.clientHeight / matrix.d, matrix };
}

export function Oversikt({ frame, box, rails, marks, ground, say, cuts }: Props) {
  const [left, top, width, height] = box;
  const outline = useRef<SVGRectElement>(null);
  useEffect(() => {
    const div = frame.current;
    const rect = outline.current;
    if (!div || !rect) return;
    const sync = () => {
      const v = geometry(div);
      if (!v) return;
      const x = Math.max(left, v.x), y = Math.max(top, v.y);
      rect.setAttribute("x", String(x));
      rect.setAttribute("y", String(y));
      rect.setAttribute("width", String(Math.max(0, Math.min(left + width, v.x + v.width) - x)));
      rect.setAttribute("height", String(Math.max(0, Math.min(top + height, v.y + v.height) - y)));
    };
    const observer = new ResizeObserver(sync);
    observer.observe(div);
    const svg = div.querySelector("svg.stv-panel");
    if (svg) observer.observe(svg);
    div.addEventListener("scroll", sync, { passive: true });
    sync();
    return () => {
      observer.disconnect();
      div.removeEventListener("scroll", sync);
    };
  }, [frame, left, top, width, height]);

  const jump = (command: string, at?: Cell) => {
    const div = frame.current;
    const v = div && geometry(div);
    if (!div || !v) return;
    let x = v.x + v.width / 2, y = v.y + v.height / 2;
    switch (command) {
      case "ArrowLeft": x -= v.width * 0.8; break;
      case "ArrowRight": x += v.width * 0.8; break;
      case "ArrowUp": y -= v.height * 0.8; break;
      case "ArrowDown": y += v.height * 0.8; break;
      case "Home": x = left; break;
      case "End": x = left + width; break;
      default: [x, y] = at ?? [left + width / 2, top + height / 2];
    }
    // Keep the bend in sight while moving sideways along a long station.
    if (command !== "ArrowUp" && command !== "ArrowDown") {
      const mid = Math.min(width, v.width) / 2;
      x = clamp(x, left + mid, left + width - mid);
      const [, row] = nearestRail(rails, [x, y]);
      if (Math.abs(row - y) > v.height * 0.4) y = row;
    }
    div.scrollBy({
      left: (x - v.x - v.width / 2) * v.matrix.a,
      top: (y - v.y - v.height / 2) * v.matrix.d,
      behavior: "instant",
    });
    revealPanel(div);
  };
  const click = (event: MouseEvent<HTMLButtonElement>) => {
    if (!event.detail) return jump("middle");
    const matrix = outline.current?.ownerSVGElement?.getScreenCTM();
    if (!matrix) return;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    jump("point", [p.x, p.y]);
  };
  const key = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    jump(event.key);
  };

  return (
    <button type="button" className="stv-oversikt" onClick={click} onKeyDown={key} aria-label={say("overview")} title={say("moveOverview")}
      style={{ background: ground, width: `calc((var(--mini-height) - 8px) * ${width / height} + 8px)` }}>
      <svg viewBox={box.map(round).join(" ")} aria-hidden="true">
        {cuts?.map(x => (
          <line key={x} x1={x} x2={x} y1={top} y2={top + height} stroke="#9badbf" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
        ))}
        {rails.map(r => (
          <polyline key={r.piece} data-mini-state={r.state} points={r.cells.map(p => p.map(round).join(",")).join(" ")}
            fill="none" stroke={r.colour} opacity={r.dim ? 0.28 : 1} strokeLinejoin="round"
            strokeWidth={r.state === "free" ? 1.1 : 2.2} strokeDasharray={r.state === "out_of_service" ? "3 2" : undefined} vectorEffect="non-scaling-stroke" />
        ))}
        {marks.map(({ at, colour }, i) => (
          <circle key={i} cx={at[0]} cy={at[1]} r={width / 480} fill={colour} stroke={colour} strokeWidth={2} vectorEffect="non-scaling-stroke" />
        ))}
        <rect ref={outline} fill="#458cf5" fillOpacity={0.2} stroke="#62b4ff" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      </svg>
    </button>
  );
}
