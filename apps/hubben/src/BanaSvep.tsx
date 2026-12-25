import { Banoversikt, lineStrip, type BanoversiktProps } from "./Banoversikt";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { neighbours, type Neighbour } from "./grannar";
import { orderedTrack, trackNote } from "./bantext";
import type { Traffic } from "./bana";
import { LANGUAGE, t } from "./i18n";

// Explain the one outline per track even on a touch screen, where there
// is no hover. The map and these rows use the very same traffic snapshot.
export function DeladeSpar({ pkg, traffic, language }: Pick<BanoversiktProps, "pkg" | "language"> & { traffic: Traffic }) {
  const en = (language ?? LANGUAGE) === "en";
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

// H47. The room screen and a follower only know the observed traffic. In Nu
// the leading hub can also explain the current automatic stabling delay.
export function Bantecken({ minutes }: { minutes?: number | null }) {
  return (
    <footer className="bana-fot bantecken" aria-label={t("Tecken på banan")}>
      <span>
        {t("Utan detektering följer tågnumret knapparna. Det flyttas från startspåret till sträckan vid avgång och till målspåret vid ankomst.")}
        {minutes != null && ` ${minutes === 1 ? t("Automatisk undanställning efter 1 spelminut.") : t("Automatisk undanställning efter {minutes} spelminuter.", { minutes })}`}
      </span>
      <span className="teckning klar">{t("klart")}</span>
      <span className="teckning belagt">{t("belagt")}</span>
      <span className="teckning begard">{t("begärt")}</span>
      <span className="teckning kommer">{t("på väg hit")}</span>
      <span className="teckning slutar">{t("slutar här")}</span>
    </footer>
  );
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
    if (!pan || !map) return;
    return fitStrip(pan, map, trimEmpty ? setPhoneWidth : undefined);
  }, [trimEmpty, pkg, props.now, language, phoneWidth]);
  const ways = (language ?? LANGUAGE) === "en" ? { left: "To the left", right: "To the right" } : { left: "Till vänster", right: "Till höger" };
  return (
    <>
      <div className="bana-svep" ref={scroll} role="region" aria-label={label ?? t("Spårplan")} tabIndex={0}>
        <div style={{ minWidth: strip.width }}>
          <Banoversikt {...props} strip={strip} />
        </div>
      </div>
      <Edges strip={strip} scroll={scroll} t={ways} />
    </>
  );
}

// H49. A branch far outside the phone's viewport can be many rows deep.
// Trim only empty space above and below. Keep even a partly visible place,
// and measure the whole section including its reminder, labels and fields.
function fitStrip(pan: HTMLElement, map: SVGSVGElement, setWidth?: (width: number) => void) {
  const phone = matchMedia("(max-width: 760px)");
  let placeRequests: () => void;
  let showNumbers: () => void;
  const update = () => {
    placeRequests();
    showNumbers();
    if (!setWidth || !phone.matches) return;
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
    setWidth?.(phone.matches ? pan.clientWidth : 0);
    placeRequests = measureRequests(pan, map);
    showNumbers = measureNumbers(pan, map);
    update();
  };
  window.addEventListener("resize", resize);
  document.fonts.addEventListener("loadingdone", resize);
  pan.addEventListener("scroll", update, { passive: true });
  resize();
  return () => {
    window.removeEventListener("resize", resize);
    document.fonts.removeEventListener("loadingdone", resize);
    pan.removeEventListener("scroll", update);
  };
}

// A fragment such as "042" at the edge can be mistaken for another train.
// Keep the field and the map description, but show the number as a whole.
// Measure once per picture or resize. Scrolling only compares positions.
function measureNumbers(pan: HTMLElement, map: SVGSVGElement) {
  const offset = pan.scrollLeft - pan.getBoundingClientRect().left;
  const labels = Array.from(map.querySelectorAll<SVGTextElement>(".tagnummer"), label => {
    const box = label.getBoundingClientRect();
    return { label, left: offset + box.left, right: offset + box.right };
  });
  return () => {
    const start = pan.scrollLeft;
    const end = start + pan.clientWidth;
    for (const { label, left, right } of labels) {
      const partial = left < end && right > start && (left < start || right > end);
      label.toggleAttribute("data-klippt", partial);
    }
  };
}

// H39, H49. Slide a partly visible request into view. Use the original SVG
// positions (not last frame's translations) so swiping back restores the
// same layout. When two requests share an edge, make room above the tracks.
function measureRequests(pan: HTMLElement, map: SVGSVGElement) {
  const view = map.viewBox.baseVal;
  const height = view.height + view.y;
  const notes = Array.from(map.querySelectorAll<SVGGElement>(".pratbubbla"), note => {
    const { e: x, f: y } = note.transform.baseVal.getItem(0).matrix;
    const { width, height } = note.getBBox();
    return { note, x, y, width, height };
  });
  // Only measure when the picture, fonts or viewport change. Reuse the
  // original coordinates throughout a swipe, without moving the rails.
  const scale = map.getBoundingClientRect().width / view.width;
  const visible = pan.clientWidth / scale;
  if (!notes.length || !scale || visible >= view.width) {
    for (const { note } of notes) note.style.removeProperty("translate");
    if (view.y) {
      view.y = 0;
      view.height = height;
    }
    return () => {};
  }
  const fixed = Array.from(map.querySelectorAll<SVGGraphicsElement>(".driftplats, .sidogren, .hallplats, .strecka-namn, .falt"),
    node => node.getBBox()).sort((a, b) => b.y - a.y);
  return () => {
    const start = pan.scrollLeft / scale;
    const end = start + visible;
    const obstacles = [...fixed];
    let extra = 0;
    for (const { note, x, y, width, height: h } of notes) {
      const half = width / 2;
      const inset = half + 3;
      if (x + half <= start || x - half >= end || visible < 2 * inset) {
        note.style.removeProperty("translate");
        continue;
      }
      const center = Math.max(start + inset, Math.min(end - inset, x));
      let bottom = y;
      // Visit lower rows first. A collision can only move the request up.
      for (const r of obstacles) {
        if (center + half + 5 <= r.x || center - half - 5 >= r.x + r.width) continue;
        if (bottom > r.y - 5 && bottom - h < r.y + r.height + 5) bottom = r.y - 5;
      }
      note.style.translate = `${center - x}px ${bottom - y}px`;
      const row = new DOMRect(center - half, bottom - h, width, h);
      const pos = obstacles.findIndex(r => r.y < row.y);
      obstacles.splice(pos < 0 ? obstacles.length : pos, 0, row);
      extra = Math.max(extra, 12 - row.y);
    }
    // Keep the same horizontal scale when two requests need separate rows.
    if (view.y !== -extra) {
      view.height = height + extra;
      view.y = extra ? -extra : 0;
    }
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
