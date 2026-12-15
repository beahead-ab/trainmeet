// Place text above the actual panel objects. Keep text out of every
// switch and signal target, including two signals at the same track joint.
type Box = { x: number; y: number; width: number; height: number };
type Cell = [number, number];
export type PanelName = {
  key: string;
  text: string;
  size: number;
  cell: Cell;
  at?: Cell;
  anchor?: string;
  kind?: string;
};

/** The panel uses TrainMeet Mono. Reserve space for its advance, the
 * dark stroke around the letters and a little air between two names.
 * Try nearby positions first. A leader follows a displaced name. */
export function arrangeNames(names: PanelName[], markers: Cell[], [dx, dy]: Cell, unit: number, box: Box) {
  const taken = markers.map(([x, y]) => ({ x: x * dx, y: y * dy, w: 0.3 * unit, h: 0.3 * unit }));
  const offsets = [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]] as const;
  return names.map((label) => {
    const { text, cell, size, anchor, at = cell } = label;
    const w = size * (0.32 * text.length + 0.12);
    const h = size * 0.63;
    const cx = cell[0] * dx + (anchor === "end" ? -w : anchor === "start" ? w : 0);
    const cy = cell[1] * dy - 0.31 * size;
    const inside = (value: number, start: number, length: number, margin: number) =>
      Math.max(start + margin, Math.min(start + length - margin, value));
    let choice = { x: cx, y: cy, w, h };
    let fewest = Infinity;
    search: for (let distance = 1; distance <= 8; distance++) {
      for (const [ox, oy] of offsets) {
        const x = inside(cx + ox * size * 0.85 * distance, box.x, box.width, w);
        const y = inside(cy + oy * size * 0.72 * distance, box.y, box.height, h);
        let covered = 0;
        for (const other of taken) {
          if (Math.abs(x - other.x) < w + other.w && Math.abs(y - other.y) < h + other.h) covered++;
          if (covered >= fewest) break;
        }
        if (covered < fewest) {
          choice = { x, y, w, h };
          fewest = covered;
          if (!covered) break search;
        }
      }
    }
    taken.push(choice);
    const moved = Math.hypot(choice.x - cx, choice.y - cy) > size;
    return { ...label, ...choice, start: moved ? [at[0] * dx, at[1] * dy] as Cell : null };
  });
}
