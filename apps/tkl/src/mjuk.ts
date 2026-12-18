// STD-12, TKL42. Express the measured drawing in square cells for the
// ordinary interlocking renderer. Never write the result to the station.
import type { Panel } from "./api";
import { gaugeOf, hasRealForm } from "./foto";
import type { Cell } from "./stallverk";

export type Soft = { panel: Panel; missing: Set<string>; keys: Set<string>; joints: Cell[]; centre: Cell };

const offset = ([x, y]: Cell, a: number, b: number): Cell => [x + a, y + b];
const length = ([x, y]: Cell) => Math.hypot(x, y);

/** The middle of a curved station may be empty. Open the close-up on
 * the nearest point on a rail, even between two far-apart endpoints. */
export function nearestRail(lines: { cells: Cell[] }[], [x, y]: Cell): Cell {
  let best: Cell = [x, y];
  let distance = Infinity;
  for (const line of lines) {
    for (let i = 1; i < line.cells.length; i++) {
      const [a, b] = line.cells[i - 1]!;
      const [c, d] = line.cells[i]!;
      const dx = c - a, dy = d - b;
      const t = Math.min(1, Math.max(0, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
      const p: Cell = [a + dx * t, b + dy * t];
      const gap = Math.hypot(p[0] - x, p[1] - y);
      if (gap < distance) {
        best = p;
        distance = gap;
      }
    }
  }
  return best;
}

/** Some joints are single points in an old drawing. Keep the original
 * grid available for their state instead of guessing a new track. */
export function softPanel(plan: Panel): Soft | null {
  if (!hasRealForm(plan) || !plan.real_box) return null;
  const [left, top, width, height] = plan.real_box;
  const scale = gaugeOf(plan) * 1.2;
  if (!(scale > 0)) return null;
  const cell = ([x, y]: Cell): Cell => [(x - left) / scale, (y - top) / scale];
  const missing = new Set<string>();
  const lines = plan.lines.flatMap(l => {
    const real = l.real ?? [];
    if (real.length < 2 || real.every(([x, y]) => x === real[0]![0] && y === real[0]![1])) {
      missing.add(l.piece);
      return [];
    }
    return [{ ...l, cells: real.map(cell) }];
  });
  if (!lines.length) return null;

  const centres = new Map((plan.tables ?? []).map(t => [t.node, t.real]));
  const nodes = plan.nodes.flatMap(n => {
    const at = centres.get(n.id) ?? n.real;
    return at ? [{ ...n, cell: cell(at) }] : [];
  });
  const byId = new Map(nodes.map(n => [n.id, n.cell]));
  const tables = (plan.tables ?? []).flatMap(t =>
    t.real && t.real_radius ? [{ ...t, cell: cell(t.real), radius: t.real_radius / scale }] : [],
  );
  const signals = (plan.signals ?? []).flatMap(s => {
    const at = s.real ? cell(s.real) : byId.get(s.node);
    if (!at) return [];
    // Opposing signals at a joint of zero length can have the very same
    // fallback tangent. Their two approaches on the grid disambiguate it.
    const ambiguous = plan.signals?.some(q => q !== s && q.node === s.node &&
      q.toward[0] * s.toward[0] + q.toward[1] * s.toward[1] < 0 &&
      q.real_toward && s.real_toward && q.real_toward[0] * s.real_toward[0] + q.real_toward[1] * s.real_toward[1] > 0);
    const toward = !ambiguous && s.real_toward && length(s.real_toward) ? s.real_toward : s.toward;
    const side = s.side === "over" ? -1 : 1;
    const symbol = s.type === "stop_lamp" ? offset(at, 0, 0.55 * side) : at;
    return [{ ...s, cell: at, symbol, toward, label: offset(symbol, 0, 1.1 * side) }];
  });
  const switches = (plan.switches ?? []).flatMap(s => {
    const at = s.real ? cell(s.real) : byId.get(s.node);
    if (!at) return [];
    return [{ ...s, cell: at, label: offset(at, 0, s.label[1] <= s.cell[1] ? -1.1 : 1.1) }];
  });
  const derailers = (plan.derailers ?? []).flatMap(d => {
    const at = d.real ? cell(d.real) : byId.get(d.node);
    return at ? [{ ...d, cell: at, label: offset(at, 0, 1.1) }] : [];
  });
  const functions = (plan.functions ?? []).flatMap(f => {
    const at = byId.get(f.node);
    return at ? [{ ...f, cell: offset(at, 0, f.side === "over" ? -2.3 : 2.3) }] : [];
  });
  // A partial drawing must never silently lose a control.
  if (nodes.length !== plan.nodes.length || signals.length !== (plan.signals ?? []).length ||
      switches.length !== (plan.switches ?? []).length || tables.length !== (plan.tables ?? []).length ||
      derailers.length !== (plan.derailers ?? []).length || functions.length !== (plan.functions ?? []).length) return null;

  const labels = (plan.labels ?? []).flatMap(l => {
    if (!l.real) return [];
    const at = cell(l.real);
    const side = l.anchor === "start" ? 1 : l.anchor === "end" ? -1 : 0;
    return [{ ...l, cell: offset(at, side * 0.9, side ? 0.25 : 1.1) }];
  });
  const track_names = (plan.track_names ?? []).flatMap(t => {
    if (!t.real) return [];
    const at = cell(t.real);
    return [{ ...t, cell: offset(at, 0, -0.6), train_number: offset(at, -1.5, -1.35) }];
  });
  // Switches at a common joint keep the rail geometry but have separate
  // controls on the number labels, just as in Foto (#946).
  const keys = new Set<string>();
  const joints: Cell[] = [];
  const groups = new Map<string, typeof switches>();
  for (const sw of switches) {
    const key = sw.cell.join(",");
    const group = groups.get(key) ?? [];
    group.push(sw);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    joints.push(group[0]!.cell);
    group.sort((a,b) => a.number.localeCompare(b.number, "sv", { numeric: true }));
    group.forEach((s,i) => {
      keys.add(s.number);
      s.label = offset(s.cell, (i - (group.length - 1) / 2) * 2.2, -2.4);
    });
  }
  const panel: Panel = {
    ...plan, width: width / scale, height: height / scale, cell: [24, 24],
    lines, nodes, switches, signals, derailers, tables, labels, track_names, functions,
    fields: [], platforms: [], building: null,
  };
  return { panel, missing, keys, joints, centre: nearestRail(lines, [panel.width / 2, panel.height / 2]) };
}
