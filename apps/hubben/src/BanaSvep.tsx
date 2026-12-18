import { Banoversikt, lineStrip, type BanoversiktProps } from "./Banoversikt";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { neighbours, type Neighbour } from "./grannar";
import { orderedTrack, trackNote } from "./bantext";
import type { Traffic } from "./bana";

// Explain the one outline per track even on a touch screen, where there
// is no hover. The map and these rows use the very same traffic snapshot.
export function DeladeSpar({ pkg, traffic, language }: Pick<BanoversiktProps, "pkg" | "language"> & { traffic: Traffic }) {
  const en = language === "en";
  const names = new Map(pkg.places.map(place => [place.id, place.name]));
  const name = (id: string) => names.get(id) ?? id;
  const rows = [];
  for (const [place, tracks] of traffic.tracks) {
    for (const [track, list] of tracks) {
      if (list.length < 2) continue;
      const where = name(place) + (track ? (en ? " · track " : " · spår ") + track : "");
      rows.push(
        <div key={JSON.stringify([place, track])}>
          <dt>{where}</dt>
          {orderedTrack(list).map(item => (
            <dd key={item.train} data-state={item.state}>
              <b>{item.number}</b> {trackNote(item, name, en)}
            </dd>
          ))}
        </div>
      );
    }
  }
  return rows.length ? <dl className="delade-spar">{rows}</dl> : null;
}

// H49. The line scrolls at its natural size. The buttons use the same coordinates
// as the track fields, in Nu, Deltagarna and the narrow overview.
export function BanaSvep({ trimEmpty, ...props }: Omit<BanoversiktProps, "strip" | "aspect"> & { trimEmpty?: boolean }) {
  const { pkg, language, label } = props;
  const [phoneWidth, setPhoneWidth] = useState(0);
  const strip = useMemo(() => lineStrip(pkg, undefined, phoneWidth), [pkg, phoneWidth]);
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pan = scroll.current;
    const map = pan?.querySelector<SVGSVGElement>(".banoversikt");
    if (!trimEmpty || !pan || !map) return;
    return fitStrip(pan, map, setPhoneWidth);
  }, [trimEmpty, pkg, props.now, language, phoneWidth]);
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

// H49. A branch far outside the phone's viewport can be many rows deep.
// Trim only empty space above and below. Keep even a partly visible place,
// and measure the whole section including its reminder, labels and fields.
function fitStrip(pan: HTMLElement, map: SVGSVGElement, setWidth: (width: number) => void) {
  const phone = matchMedia("(max-width: 760px)");
  const update = () => {
    if (!phone.matches) return;
    const view = pan.getBoundingClientRect();
    const bounds = map.getBoundingClientRect();
    let top = bounds.bottom, bottom = bounds.top;
    for (const node of map.children) {
      if (!(node instanceof SVGGraphicsElement)) continue; // The map's description has no painted bounds.
      const r = node.getBoundingClientRect();
      if (r.right < view.left || r.left > view.right) continue;
      top = Math.min(top, r.top);
      bottom = Math.max(bottom, r.bottom);
    }
    const trim = (gap: number) => Math.min(0, 12 - Math.floor(gap)) + "px";
    map.style.setProperty("--tomt-uppe", trim(bottom > top ? top - bounds.top : 0));
    map.style.setProperty("--tomt-nere", trim(bottom > top ? bounds.bottom - bottom : 0));
  };
  // Changing the trim resizes the scroll area itself. Listen to the window
  // and fonts instead so the observer cannot trigger its own resize.
  const resize = () => {
    setWidth(phone.matches ? pan.clientWidth : 0);
    update();
  };
  window.addEventListener("resize", resize);
  document.fonts.addEventListener("loadingdone", update);
  pan.addEventListener("scroll", update, { passive: true });
  resize();
  return () => {
    window.removeEventListener("resize", resize);
    document.fonts.removeEventListener("loadingdone", update);
    pan.removeEventListener("scroll", update);
  };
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
