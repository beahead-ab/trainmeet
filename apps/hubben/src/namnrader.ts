// Keep the timetable at the measured distances. Only the labels in the
// margin can move when two successive places are very close together.
type Row = { place: string; name: string; y: number };
export function labelRows(rows: Row[], height: number, maxStep: number) {
  const parts = rows.map(({ name }) => {
    const breaks = Array.from(name.matchAll(/\s+/g), m => m.index);
    if (name.length <= 13 || !breaks.length) return [name];
    const half = name.length / 2;
    const split = breaks.reduce((a, b) => Math.abs(a - half) < Math.abs(b - half) ? a : b);
    return [name.slice(0, split), name.slice(split).trimStart()];
  });
  const lines = parts.reduce((sum, words) => sum + words.length, 0);
  // Leave more space between two names than between the lines of one name.
  const step = Math.min(maxStep, (height - 12) / (lines + rows.length / 3));
  // Stack only rows that would collide. A stack's common displacement
  // is the mean of the preferred offsets of its members.
  const groups: { offset: number; count: number }[] = [];
  let used = 0;
  const packed = rows.map(({ place, y }, i) => {
    const words = parts[i]!;
    const block = step * (words.length + 1 / 3);
    const center = used + block / 2;
    used += block;
    let offset = y - center, count = 1;
    while (groups.length && groups.at(-1)!.offset > offset) {
      const previous = groups.pop()!;
      offset = (previous.offset * previous.count + offset * count) / (previous.count + count);
      count += previous.count;
    }
    groups.push({ offset, count });
    return { place, y, center, words, step };
  });
  const offsets = groups.flatMap(g => Array<number>(g.count).fill(Math.max(6, Math.min(height - 6 - used, g.offset))));
  return packed.map((row, i) => ({ ...row, at: row.center + offsets[i]! }));
}
