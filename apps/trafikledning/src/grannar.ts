import type { lineStrip } from "@trainmeet/hubben";

type Strip = ReturnType<typeof lineStrip>;
export type Neighbour = { id: string; name: string; center: number };

/** H49. Coordinates are SVG units, so zooming or rounding to a CSS pixel
 * does not change which station belongs on which side. */
export function neighbours(strip: Strip, offset: number, width: number) {
  const left: Neighbour[] = [];
  const right: Neighbour[] = [];
  if (!width || width >= strip.width - 1) return { left, right };
  const visible = new Set<string>();
  const end = offset + width;
  for (const { place, x, w } of strip.drawn.boxes.values()) {
    const start = x + strip.margin;
    const center = start + w / 2;
    const entry = { id: place.id, name: place.name, center };
    if (start < offset - 1 && center < offset + width / 2) left.push(entry);
    else if (start + w > end + 1) right.push(entry);
    else visible.add(place.id);
  }
  const connected = new Set<string>();
  for (const { a, b } of strip.drawn.links) {
    if (visible.has(a)) connected.add(b);
    if (visible.has(b)) connected.add(a);
  }
  const closest = (side: Neighbour[], direction: 1 | -1) => {
    side.sort((a, b) => direction * (a.center - b.center));
    const adjacent = side.filter((p) => connected.has(p.id));
    // In a gap there may be no whole station on screen. Show the closest
    // column, including any branch that shares it.
    return adjacent.length ? adjacent : side.filter((p) => p.center === side[0]?.center);
  };
  return { left: closest(left, -1), right: closest(right, 1) };
}
