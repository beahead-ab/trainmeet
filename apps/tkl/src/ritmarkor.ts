import { tr } from "./i18n";
import type { Cell, FullModel, Geometry, Ref } from "./rita";
import { nodeAt, pieceAt } from "./rita";

type Bounds = { x: number; y: number; width: number; height: number };
const arrows: Record<string, Cell> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** Page keys follow switch numbers in the model, including off-grid switches from CAD. */
export function moveCursor(model: FullModel, geometry: Geometry, box: Bounds, at: Cell, key: string): Cell | null {
  const delta = arrows[key];
  if (delta) return [
    Math.min(box.x + box.width - 1, Math.max(box.x, Math.round(at[0]) + delta[0])),
    Math.min(box.y + box.height - 1, Math.max(box.y, Math.round(at[1]) + delta[1])),
  ];
  if (key !== "PageDown" && key !== "PageUp") return null;
  const cells = model.switches.flatMap(sw => {
    const cell = geometry.cells.get(sw.node);
    return cell ? [cell] : [];
  });
  const here = cells.findIndex(([x, y]) => x === at[0] && y === at[1]);
  const step = key === "PageDown" ? 1 : -1;
  return cells.length ? cells[((here === -1 && step < 0 ? 0 : here) + step + cells.length) % cells.length]! : at;
}

/** Give a switch or an exit the same inspector as a click on its knot. */
export function selectedNode(model: FullModel, node: string): Ref {
  const sw = model.switches.find(s => s.node === node);
  if (sw) return { kind: "switch", id: sw.number };
  const exit = model.line_exits.find(e => e.node === node);
  if (exit) return { kind: "exit", id: exit.id };
  return { kind: "node", id: node };
}

export function objectsAt(model: FullModel, geometry: Geometry, at: Cell): Ref[] {
  const node = nodeAt(geometry, at);
  if (!node) {
    const track = pieceAt(geometry, at);
    return track ? [{ kind: "piece", id: track.piece }] : [];
  }
  const knot = selectedNode(model, node);
  const items: Ref[] = [];
  if (knot.kind !== "node") items.push(knot);
  for (const derailer of model.derailers) if (derailer.node === node) items.push({ kind: "derailer", id: derailer.number });
  for (const signal of model.signals) if (signal.node === node) items.push({ kind: "signal", id: signal.name });
  for (const place of model.line_places) {
    if (place.kind === "halt" ? place.node === node : knot.kind === "switch" && place.switch === knot.id) items.push({ kind: "line_place", id: place.id });
  }
  if (knot.kind === "node") items.push(knot);
  return items;
}

const kinds: Record<Ref["kind"], string> = {
  get node() { return tr("punkt"); }, get piece() { return tr("spår"); }, get switch() { return tr("växel"); }, signal: "signal", get derailer() { return tr("spårspärr"); },
  get circuit() { return tr("spårledning"); }, get lever() { return tr("spak"); }, get exit() { return tr("utfart"); }, get line_place() { return tr("linjeplats"); },
};

export function objectLabel(ref: Ref) {
  return `${kinds[ref.kind]} ${ref.id}`;
}
