import { useLayoutEffect, useRef } from "react";

// Keep the timetable at the measured distances. Only the labels in the
// margin can move when two successive places are very close together.
type Row = { place: string; name: string; y: number };
export function nameRows(rows: Row[], height: number) {
  const parts = rows.map(({ name }) => {
    const breaks = Array.from(name.matchAll(/\s+/g), m => m.index);
    if (name.length <= 13 || !breaks.length) return [name];
    const half = name.length / 2;
    const split = breaks.reduce((a, b) => Math.abs(a - half) < Math.abs(b - half) ? a : b);
    return [name.slice(0, split), name.slice(split).trimStart()];
  });
  const lines = parts.reduce((sum, words) => sum + words.length, 0);
  // Leave more space between two names than between the lines of one name.
  const step = Math.min(24, (height - 12) / (lines + rows.length / 3));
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
  return new Map(packed.map((row, i) => [row.place, { ...row, at: row.center + offsets[i]! }]));
}

// A single long word can be wider than the column even on two lines.
// Use Inter's actual width, also after the browser has loaded the font.
function Word({ word, x, dy, size }: { word: string; x: number; dy: number; size: number }) {
  const ref = useRef<SVGTSpanElement>(null);
  useLayoutEffect(() => {
    const span = ref.current!;
    const fit = () => {
      span.removeAttribute("textLength");
      if (span.getComputedTextLength() > x - 6) span.setAttribute("textLength", String(x - 6));
    };
    fit();
    document.fonts.addEventListener("loadingdone", fit);
    return () => document.fonts.removeEventListener("loadingdone", fit);
  }, [word, x, size]);
  return <tspan ref={ref} x={x} dy={dy} fontSize={size} lengthAdjust="spacingAndGlyphs">{word}</tspan>;
}

type Name = { words: string[]; at: number; y: number; step: number };
export function PlaceName({ label, left, halt }: { label: Name; left: number; halt: boolean }) {
  const { words, y, at, step } = label;
  const shifted = Math.abs(at - y) > 0.5;
  const x = left - (shifted ? 24 : 14);
  const size = step * (halt ? 18 : 20) / 24;
  return (
    <>
      {shifted && <line className="namnledare" x1={x + 4} y1={at} x2={left} y2={y} />}
      <text x={x} y={at + size * 0.3} textAnchor="end" className={halt ? "hallplatsnamn" : undefined} aria-label={words.join(" ")}>
        <Word word={words[0]!} x={x} dy={words.length > 1 ? -step / 2 : 0} size={size} />
        {words[1] && <> <Word word={words[1]} x={x} dy={step} size={size} /></>}
      </text>
    </>
  );
}
