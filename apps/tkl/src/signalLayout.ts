// The same drawn centres must drive symbols, signals' gaps, labels, rings and clicks.
// Only the view moves. Track cells, signal ids and the interlocking's paths stay as saved.
import type { Panel } from "./api";
import type { Skin } from "./skal";
import type { Cell, DrawnSignal } from "./stallverk";

/** Keep a crowded fan legible. A free line is a ray at the turntable,
 * possibly the outer part after a joint. The buttons stay at the stops. */
export function stallNames(panel: Panel) {
  const names = new Map<string, { cell: Cell; anchor: "start" | "end"; from: Cell; to: Cell }>();
  if (!panel.tables?.length || panel.source !== "engine") return names;
  const ends = new Set(panel.lines.filter(l => l.free).flatMap(l => l.cells.map(at => at.join(","))));
  const stops = panel.nodes.filter(n => ends.has(n.cell.join(",")));
  const fans = new Map<Cell, { text: string; at: Cell; y: number }[]>();
  for (const label of panel.labels ?? []) {
    if (label.kind !== "point") continue;
    const at = stops.find(n => n.id === label.text)?.cell;
    if (!at) continue;
    const distance = ([x, y]: Cell) => Math.hypot(x - at[0], y - at[1]);
    const centre = panel.tables.map(t => t.cell).reduce((a, b) => distance(a) < distance(b) ? a : b);
    const fan = fans.get(centre) ?? [];
    fan.push({ text: label.text, at, y: label.cell[1] });
    fans.set(centre, fan);
  }
  for (const [[cx, cy], fan] of fans) {
    for (const side of [-1, 1]) {
      const row = fan.filter(p => (p.at[0] < cx ? -1 : 1) === side).sort((a, b) => a.y - b.y);
      if (!row.some((p, i) => i > 0 && p.y - row[i - 1]!.y < 1)) continue;
      const x = cx + side * (Math.max(...row.map(p => Math.abs(p.at[0] - cx))) + 1.3);
      const anchor = side < 0 ? "end" : "start";
      // Work away from the horizontal on both sides of the pit.
      const split = row.filter(p => p.y < cy).length;
      for (const d of [-1, 1]) {
        let edge = cy + d * 0.5;
        for (const p of d < 0 ? row.slice(0, split).reverse() : row.slice(split)) {
          const y = d < 0 ? Math.min(p.y, edge) : Math.max(p.y, edge);
          names.set(p.text, { cell: [x, y], anchor, from: p.at, to: [x - side * 0.2, y] });
          edge = y + d;
        }
      }
    }
  }
  return names;
}

/** A drawn plan may pack the tracks a single row apart. The customary layout
 * has three rows from one track to the next. Count each horizontal row once,
 * so an isolated siding or a joint on a diagonal cannot shrink the panel. */
export function panelUnit(panel: Panel) {
  const [dx, dy] = panel.cell;
  const normal = Math.min(dx, dy);
  if (panel.source !== "plan") return normal;
  const rows = new Set<number>();
  for (const { cells } of panel.lines) {
    cells.forEach(([x, y], i) => {
      const prev = cells[i - 1];
      if (prev && prev[1] === y && Math.abs(prev[0] - x) > 0.5) rows.add(y);
    });
  }
  const sorted = [...rows].sort((a, b) => a - b);
  const gaps = sorted.slice(1).map((y, i) => y - sorted[i]!).sort((a, b) => a - b);
  const pitch = gaps[Math.floor(gaps.length / 2)];
  return pitch === undefined ? normal : Math.min(normal, Math.max(0.45 * normal, pitch * dy / 2.25));
}

/** The approach in the panel is in grid cells. Skin shapes turn in screen
 * units. Opposing signals at a shared boundary stand on their own approach. */
export function panelSignals<T extends Pick<DrawnSignal, "symbol" | "toward" | "label" | "type">>(signals: T[], [dx, dy]: Cell, u: number): T[] {
  return signals.map((s) => {
    const [x, y] = s.symbol;
    const tx = s.toward[0] * dx;
    const ty = s.toward[1] * dy;
    const length = Math.hypot(tx, ty) || 1;
    const toward: Cell = [tx / length, ty / length];
    const pair = signals.some((other) =>
      other !== s && other.symbol[0] === x && other.symbol[1] === y &&
      s.toward[0] * other.toward[0] + s.toward[1] * other.toward[1] < 0,
    );
    if (!pair) return { ...s, toward };
    const step = (s.type === "hdvsi" ? 0.99 : 0.62) * u;
    const ax = toward[0] * step / dx;
    const ay = toward[1] * step / dy;
    return { ...s, toward, symbol: [x - ax, y - ay], label: [s.label[0] - ax, s.label[1] - ay] };
  });
}

/** Nearby buttons, including an end lamp beside the line, may meet halfway.
 * Elsewhere keep the full area, even on a narrow panel. */
export function hitRadius(where: Cell, buttons: { at: Cell }[], [dx, dy]: Cell, u: number) {
  let r = 0.85 * u;
  for (const { at } of buttons) {
    const distance = Math.hypot((where[0] - at[0]) * dx, (where[1] - at[1]) * dy);
    if (distance > 0) r = Math.min(r, distance / 2);
  }
  return r;
}

type Bounds = { x: number; y: number; w: number; h: number };

/** A signal name belongs on its specified side of the track (including both
 * lines of double track). Try the normal spot first, then small nudges on the
 * same side. Do not recalculate with the aspect or the selected route. */
export function signalNames(
  signals: DrawnSignal[], panel: Panel, skin: Skin, u: number,
  label: (name: string) => string, sideOf: (signal: DrawnSignal) => number, switchLabel: ((name: string) => string) | null,
  soft?: { keys: Set<string>; track: ((name: string) => string) | null },
) {
  const [dx, dy] = panel.cell;
  const px = ([x, y]: Cell): Cell => [x * dx / u, y * dy / u];
  const taken: Bounds[] = signals.map((s) => {
    const [x, y] = px(s.symbol);
    const [tx, ty] = s.toward;
    const side = sideOf(s);
    // Use the skin's actual shapes. In 59 the lamps are beside the track.
    const { shapes } = skin.signal({ type: s.type, aspect: "stop", end: false, blocked: false });
    const xs: number[] = [];
    const ys: number[] = [];
    for (const shape of shapes) {
      for (const [a, h] of shape.points) {
        xs.push(x + tx * a + ty * side * h);
        ys.push(y + ty * a - tx * side * h);
      }
    }
    const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
    return { x: (l + r) / 2, y: (t + b) / 2, w: (r - l) / 2, h: (b - t) / 2 };
  });
  // The measured drawing can put a track name next to a signal, or
  // a switch number on a lamp. Keep the actual controls on their rails.
  const switches = new Map<string, Cell>();
  if (soft?.track) {
    for (const t of panel.track_names ?? []) {
      const [x, y] = px(t.cell);
      const w = 0.35 * skin.text * soft.track(t.name).length;
      taken.push({ x: x - w, y: y - 0.35 * skin.text, w, h: 0.65 * skin.text });
    }
  }
  if (switchLabel || soft?.keys.size) {
    for (const sw of panel.switches ?? []) {
      const [x, y] = px(sw.label);
      if (soft?.keys.has(sw.number)) {
        taken.push({ x, y, w: 0.95, h: 0.5 });
      } else if (switchLabel) {
        const w = 0.3 * skin.text * switchLabel(sw.number).length, h = 0.56 * skin.text;
        const shift = soft ? [0, -0.4, 0.4, -0.8, 0.8].find(a => !taken.some(p =>
          Math.abs(x + a - p.x) < w + p.w + 0.1 && Math.abs(y - p.y) < h + p.h + 0.1,
        )) ?? 0 : 0;
        if (shift) switches.set(sw.number, [(x + shift) * u / dx, sw.label[1]]);
        taken.push({ x: x + shift, y, w, h });
      }
    }
  }
  const tracks: Bounds[] = [];
  for (const { cells } of panel.lines) {
    for (let i = 1; i < cells.length; i++) {
      const [x, y] = px(cells[i - 1]!);
      const [end, row] = px(cells[i]!);
      if (row === y) tracks.push({ x: (x + end) / 2, y, w: Math.abs(x - end) / 2, h: skin.width / 2 });
    }
  }

  const result = new Map<string, Cell>();
  for (const s of signals) {
    const [x, y] = px(s.symbol);
    const [tx, ty] = s.toward;
    const side = sideOf(s);
    const sign = s.side === "over" ? -1 : 1;
    const mast = s.type === "stop_lamp" ? null : skin.beside;
    const cx = mast ? x + tx * mast.along + ty * side * mast.label : px(s.label)[0];
    const cy = mast ? y + ty * mast.along - tx * side * mast.label : y + 1.05 * sign;
    const w = Math.max(0.35, 0.35 * skin.text * label(s.name).length);
    const h = 0.68 * skin.text;
    const offsets = [0, -0.5, 0.5, -1, 1, -1.5, 1.5, -2, 2];
    let best = { x: cx, y: cy, w, h };
    let score = Infinity;
    for (const offset of offsets) {
      for (const step of [0, 0.2, -0.2, 0.4, -0.4, 0.65]) {
        const q = { x: cx + offset, y: cy + sign * step, w, h };
        const distance = Math.abs(offset) + Math.abs(step);
        if (distance >= score) continue;
        const overlaps = (p: Bounds) => Math.abs(q.x - p.x) < w + p.w + 0.08 && Math.abs(q.y - p.y) < h + p.h + 0.05;
        const loss = distance + (taken.some(overlaps) ? 10 : 0) + (tracks.some(overlaps) ? 3 : 0);
        if (loss < score) {
          score = loss;
          best = q;
        }
      }
      if (!score) break;
    }
    taken.push(best);
    result.set(s.name, [best.x * u / dx, best.y * u / dy]);
  }
  return { signals: result, switches };
}
