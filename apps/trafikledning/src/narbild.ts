type Box = { x: number; y: number; w: number; h: number };
type Room = { width: number; height: number };
const EDGE = 6;

// A vertical branch can begin at a tall station. The train is then far from
// the centre of its two stops. Keep the boxes if they fit, then their names.
// Leave very long sections scrollable rather than reducing the text to dots.
export function closeUp(a: Box, b: Box, room: Room) {
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x + a.w, b.x + b.w);
  const top = Math.min(a.y, b.y);
  const full = Math.max(a.y + a.h, b.y + b.h);
  const height = room.height - 2 * EDGE;
  const bottom = (full - top) * 0.85 <= height ? full : Math.max(a.y, b.y) + 32;
  const scale = Math.max(0.68, Math.min((room.width - 2 * EDGE) / (right - left), height / (bottom - top)));
  return { left, right, top, bottom, scale };
}

// Scroll just far enough away from the centre to keep both ends visible.
export function panBy(centre: number, size: number, first: number, last: number) {
  const preferred = centre - size / 2;
  const margin = Math.min(EDGE, (size - (last - first)) / 2);
  if (margin < 0) return preferred;
  return Math.min(first - margin, Math.max(last + margin - size, preferred));
}
