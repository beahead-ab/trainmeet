// Banan som karta (H47): the places and the clearance sections with their parts, laid out from
// the meet package. The plan has no coordinates, so the map is laid out here: the longest way
// through the line stands level, and each branch hangs off on a row of its own. Track that is
// only in the graph's lines (without clearance) is drawn dashed. The same rules as the old
// page (hub/static/bana.js), without the drawing.
import type { Package, Part, Section } from "./data";

export const STEP_X = 118;
export const STEP_Y = 118;
const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export type Link = { a: string; b: string; section: Section | null; part?: Part };

type GraphPage = { id: string; places: string[] };
const graphPages = (pkg: Package) => ((pkg.display as { graph_pages?: GraphPage[] } | undefined)?.graph_pages ?? []) as GraphPage[];

/** The physical links: every part of a section, and the graph's lines between places that no
 * section joins (track without clearance in the plan). */
export function links(pkg: Package): Link[] {
  const found = new Map<string, Link>();
  for (const section of pkg.sections ?? []) {
    if (!section.parts?.length) {
      const { place_a: a, place_b: b } = section;
      found.set(pair(a, b), { a, b, section });
    }
    for (const part of section.parts ?? []) {
      found.set(pair(part.from_place, part.to_place), { a: part.from_place, b: part.to_place, section, part });
    }
  }
  for (const page of graphPages(pkg)) {
    for (let i = 1; i < page.places.length; i++) {
      const a = page.places[i - 1] as string;
      const b = page.places[i] as string;
      if (!found.has(pair(a, b))) found.set(pair(a, b), { a, b, section: null });
    }
  }
  return [...found.values()];
}

export type Layout = { at: Map<string, [number, number]>; left: number; top: number; width: number; height: number };

/** Where every place stands: [column, row]. */
export function layout(pkg: Package): Layout {
  const next = new Map<string, string[]>(pkg.places.map((place) => [place.id, []]));
  for (const link of links(pkg)) {
    next.get(link.a)?.push(link.b);
    next.get(link.b)?.push(link.a);
  }
  const order = pkg.places.map((place) => place.id);
  // A series of alternative routes can have exponentially many simple paths.
  // Bound the search for the horizontal spine. All other places and links
  // still participate when the branches are laid out below.
  let main: string[] = [];
  let remaining = Math.max(16_384, order.length * 32);
  const starts = order.filter(place => next.get(place)?.length === 1);
  if (!starts.length && order[0]) starts.push(order[0]);
  for (const start of starts) {
    const path = [{ id: start, index: 0 }];
    const seen = new Set([start]);
    while (path.length && remaining-- > 0) {
      const last = path.at(-1)!;
      const other = next.get(last.id)?.[last.index++];
      if (other === undefined) {
        if (path.length > main.length) main = path.map(p => p.id);
        path.pop();
        seen.delete(last.id);
      } else if (next.has(other) && !seen.has(other)) {
        seen.add(other);
        path.push({ id: other, index: 0 });
      }
    }
    if (remaining <= 0 || main.length === order.length) break;
  }
  if (main.length && order.indexOf(main[0] as string) > order.indexOf(main[main.length - 1] as string)) main.reverse();

  const at = new Map<string, [number, number]>();
  const taken = new Set<string>();
  const claim = (place: string, column: number, row: number) => {
    at.set(place, [column, row]);
    taken.add(`${column},${row}`);
  };
  main.forEach((place, i) => claim(place, i, 0));
  const queue = [...main];
  const branches: { column: number; row: number; target: number; step: number; chain: string[] }[] = [];
  while (queue.length) {
    const from = queue.shift() as string;
    const [column, row] = at.get(from) as [number, number];
    for (const first of next.get(from) ?? []) {
      if (at.has(first)) continue;
      // The branch: on from the first place as long as the way does not split.
      const chain = [first];
      let previous = from;
      for (;;) {
        const last = chain[chain.length - 1] as string;
        const onward = (next.get(last) ?? []).filter((other) => other !== previous && !at.has(other) && !chain.includes(other));
        if (onward.length !== 1 || (next.get(last)?.length ?? 0) > 2) break;
        previous = last;
        chain.push(onward[0] as string);
      }
      // At the centre either side fits. Continue to the right as in hub/bana.jpg.
      const right = column <= (main.length - 1) / 2 ? 1 : -1;
      const free = (step: number, branchRow: number) => chain.every((_, k) => !taken.has(`${column + step * (k + 1)},${branchRow}`));
      const findSpace = (): [number, number] => {
        for (let distance = 1; ; distance++) {
          const candidates = row < 0 ? [row - distance] : [row + distance, row - distance];
          for (const candidate of candidates) {
            for (const step of [right, -right]) if (free(step, candidate)) return [step, candidate];
          }
        }
      };
      const [step, branchRow] = findSpace();
      if (Math.abs(branchRow - row) === 1) branches.push({ column, row, target: branchRow, step, chain });
      chain.forEach((place, k) => claim(place, column + step * (k + 1), branchRow));
      queue.push(...chain);
    }
  }
  // A diagonal from x to x+1 can cut across a branch coming the
  // other way from x+1. Try turning one terminal branch outwards, then
  // both, then running straight out first. Do not move a junction or
  // a loop, and reserve the whole chain before moving anything.
  for (const left of branches) {
    if (left.step !== 1) continue;
    const right = branches.find(b => b.row === left.row && b.target === left.target &&
      b.column === left.column + 1 && b.step === -1);
    if (!right) continue;
    const terminal = (ids: string[]) => next.get(ids[ids.length - 1]!)?.length === 1;
    // Offsets of the first stops from the two junctions. A null
    // leaves that branch alone, including its direction along the row.
    // Last resort for two interlocking chains: reuse their exact run of
    // occupied cells, putting the left branch first and the right last.
    const shift = left.chain.length - right.chain.length;
    const offsets = [[-1, null], [null, 1], [-1, 1], [0, 0], [-1, -1], [1, 1], [shift, shift]] as const;
    for (const [a, b] of offsets) {
      if ((a !== null && !terminal(left.chain)) || (b !== null && !terminal(right.chain))) continue;
      const moves = [
        ...(a === null ? [] : left.chain.map((id, i) => ({ id, x: left.column + a - i }))),
        ...(b === null ? [] : right.chain.map((id, i) => ({ id, x: right.column + b + i }))),
      ];
      const old = new Set(moves.map(({ id }) => at.get(id)!.join(",")));
      const free = (key: string) => !taken.has(key) || old.has(key);
      if (!moves.every(({ x }) => free(`${x},${left.target}`))) continue;
      for (const key of old) taken.delete(key);
      for (const { id, x } of moves) claim(id, x, left.target);
      break;
    }
  }
  // A part of a station that no link reaches stands right by its station (PLAN-34): under it,
  // else above, else beside.
  for (const place of pkg.places) {
    const home = place.part_of ? at.get(place.part_of) : undefined;
    if (at.has(place.id) || !home) continue;
    const [column, row] = home;
    const spots: [number, number][] = [1, -1, 2, -2].flatMap((step): [number, number][] => [[column, row + step], [column + step, row + Math.sign(step)], [column - step, row + Math.sign(step)]]);
    const spot = spots.find(([c, r]) => !taken.has(`${c},${r}`));
    if (spot) claim(place.id, spot[0], spot[1]);
  }
  // Places no link reaches stand in a row of their own under the rest.
  const bottom = Math.max(0, ...[...at.values()].map(([, r]) => r)) + 1;
  let spare = 0;
  for (const place of order) if (!at.has(place)) claim(place, spare++, bottom);
  const columns = [...at.values()].map(([c]) => c);
  const used = [...at.values()].map(([, r]) => r);
  const left = columns.length ? Math.min(...columns) : 0;
  const top = used.length ? Math.min(...used) : 0;
  return { at, left, top, width: (columns.length ? Math.max(...columns) : 0) - left + 1, height: (used.length ? Math.max(...used) : 0) - top + 1 };
}

// If two diagonals still cross in a grid cell, the second one is
// drawn over a small gap. Distinct links never share both endpoints.
export function crossings(plan: Layout, shown: Link[]): Map<Link, "over" | "under"> {
  const first = new Map<string, Link>();
  const result = new Map<Link, "over" | "under">();
  for (const link of shown) {
    const [x, y] = plan.at.get(link.a)!;
    const [u, v] = plan.at.get(link.b)!;
    if (Math.abs(u - x) !== 1 || Math.abs(v - y) !== 1) continue;
    const cell = `${Math.min(x, u)},${Math.min(y, v)}`;
    const other = first.get(cell);
    if (other) {
      result.set(other, "under");
      result.set(link, "over");
    } else first.set(cell, link);
  }
  return result;
}

/** The plan's number for the section; a section derived from the station lists has none. */
export const sectionLabel = (section: Section) => (section.source_ids as Record<string, string> | undefined)?.["planning_json"] ?? "";
