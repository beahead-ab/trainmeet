import { Banoversikt, lineStrip, type BanoversiktProps } from "./Banoversikt";
import { useEffect, useMemo, useRef, useState } from "react";
import { neighbours, type Neighbour } from "./grannar";

// H49. The line scrolls at its natural size. The buttons use the same coordinates
// as the track fields, in Nu, Deltagarna and the narrow overview.
export function BanaSvep({ phoneWidth, ...props }: Omit<BanoversiktProps, "strip" | "aspect"> & { phoneWidth?: number }) {
  const { pkg, language, label } = props;
  const strip = useMemo(() => lineStrip(pkg, undefined, phoneWidth), [pkg, phoneWidth]);
  const scroll = useRef<HTMLDivElement>(null);
  const t = language === "en" ? { left: "To the left", right: "To the right" } : { left: "Till vänster", right: "Till höger" };
  return (
    <>
      <div className="bana-svep" ref={scroll} role="region" aria-label={label ?? "Spårplan"} tabIndex={0}>
        <div style={{ minWidth: strip.width }}>
          <Banoversikt {...props} strip={strip} />
        </div>
      </div>
      <Edges strip={strip} scroll={scroll} t={t} />
    </>
  );
}

function Edges({ strip, scroll, t }: { strip: ReturnType<typeof lineStrip>; scroll: React.RefObject<HTMLDivElement | null>; t: { left: string; right: string } }) {
  const [edges, setEdges] = useState(() => neighbours(strip, 0, 0));
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const update = () => {
      const next = neighbours(strip, el.scrollLeft, el.clientWidth);
      setEdges(next);
    };
    const resize = new ResizeObserver(update);
    resize.observe(el);
    el.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      resize.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [scroll, strip]);
  const jump = (place: Neighbour) => {
    const el = scroll.current;
    if (!el) return;
    el.scrollLeft = place.center - el.clientWidth / 2;
    el.focus({ preventScroll: true });
  };
  if (!edges.left.length && !edges.right.length) return null;
  const side = (places: Neighbour[], label: string) => places.map((place) => (
    <button className="tm-knapp" type="button" key={place.id} onClick={() => jump(place)}>
      <span>{label}</span>
      {place.name}
    </button>
  ));
  return (
    <div className="bana-grannar">
      <div className="bana-vanster">{side(edges.left, t.left)}</div>
      <div className="bana-hoger">{side(edges.right, t.right)}</div>
    </div>
  );
}
