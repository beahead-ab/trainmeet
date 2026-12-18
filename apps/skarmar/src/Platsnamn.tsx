import { useLayoutEffect, useRef } from "react";
import { labelRows } from "@trainmeet/hubben";

export function nameRows(rows: { place: string; name: string; y: number }[], height: number) {
  return new Map(labelRows(rows, height, 24).map(row => [row.place, row]));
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
