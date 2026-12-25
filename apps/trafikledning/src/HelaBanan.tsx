import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Banoversikt, DeladeSpar, clockText, ENGLISH, lineStrip, numbers, SWEDISH, type DriverIcons, type Now, type Package, type Traffic } from "@trainmeet/hubben";
import { LANGUAGE } from "@trainmeet/design";
import { closeUp, panBy } from "./narbild";

type Props = {
  now: Now;
  pkg: Package;
  traffic: Traffic;
  elapsedMs: number;
  stale: boolean;
  drivers?: DriverIcons;
  language?: "sv" | "en";
  label: string;
};

// H47, H49, S8. Enlarge only the map already visible to this reader. The
// separate screen client, its key and the assignment in Klienter stay out of it.
export function HelaBanan(props: Props) {
  const { now } = props;
  return <Open key={JSON.stringify([now.meet_id, now.run_key, now.version, now.switch_revision])} {...props} />;
}

function Open(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="oppna-bana" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {props.label}
      </button>
      {open && <MapDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function MapDialog({ now, pkg, drivers, traffic, elapsedMs, stale, language = LANGUAGE, close }: Props & { close: () => void }) {
  const en = language === "en";
  const title = en ? "Track layout" : "Banöversikt";
  const lost = stale || now.external_clock?.available === false;
  const state = lost ? (en ? "Last confirmed time" : "Senast bekräftad tid")
    : now.clock.running ? (en ? "Running" : "Går") : (en ? "Stopped" : "Står still");
  const counts = numbers(traffic, en ? ENGLISH : SWEDISH);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<{ section?: string; leg?: string; from?: string; to?: string } | null>(null);
  // On a long line, two neighbours can straddle a fold. Unfold for a
  // train's close-up so both ends of its section come into view together.
  const fit = zoom?.section ? undefined : room.width / room.height || 2;
  const strip = useMemo(() => lineStrip(pkg, fit), [pkg, fit]);
  const from = zoom?.from && strip.drawn.boxes.get(zoom.from);
  const to = zoom?.to && strip.drawn.boxes.get(zoom.to);
  const frame = from && to && room.height ? closeUp(from, to, room) : null;
  const enlarged = (length: number) => {
    const normal = "max(175%, " + length + "px)";
    return frame ? "min(" + normal + ", " + length * frame.scale + "px)" : normal;
  };
  const names = new Map(pkg.places.map(p => [p.id, p.name]));
  const route = (leg: Traffic["online"][number]) =>
    (names.get(leg.from_place) ?? leg.from_place) + " – " + (names.get(leg.to_place) ?? leg.to_place);
  const selected = zoom?.leg ? traffic.online.find(l => l.leg === zoom.leg && l.section === zoom.section) : undefined;
  const dialog = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const framed = useRef<{ zoom: typeof zoom; left: number; top: number; width: number; height: number } | null>(null);
  const prefix = useId();
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const resize = new ResizeObserver(([size]) => {
      if (size && size.contentRect.height > 0) setRoom(size.contentRect);
    });
    resize.observe(area.current!);
    return () => { resize.disconnect(); el.close(); };
  }, []);
  const dismiss = () => {
    dialog.current?.close();
    close();
  };
  const show = (selection: typeof zoom) => {
    if (selection) area.current?.focus({ preventScroll: true });
    setZoom(selection);
  };
  // Frame the section on selection and resize. Leave the keyboard focus
  // alone on resize, and preserve manual scrolling on every clock tick.
  useLayoutEffect(() => {
    if (!zoom || !area.current) return;
    // The longer "Fit whole layout" label can move the chosen button to
    // another row. Reveal it without scrolling the map or the outer page.
    const choice = dialog.current?.querySelector(".stor-val [aria-current]");
    const list = choice?.closest("ul");
    if (choice && list) {
      const button = choice.getBoundingClientRect();
      const view = list.getBoundingClientRect();
      if (button.bottom > view.bottom) list.scrollTop += button.bottom - view.bottom + 4;
      else if (button.top < view.top) list.scrollTop -= view.top - button.top + 4;
    }
    const el = area.current;
    // A new shared-track row can also resize the map without a new choice.
    const last = framed.current;
    if (last?.zoom === zoom && last.width === window.innerWidth && last.height === window.innerHeight
      && (el.scrollLeft !== last.left || el.scrollTop !== last.top)) return;
    const section = zoom.section ? document.getElementById(prefix + zoom.section) : null;
    const target = section && (Array.from(section.querySelectorAll("rect[data-leg]"))
      .find(field => field.getAttribute("data-leg") === zoom.leg) ?? section);
    const r = (target ?? el.firstElementChild!).getBoundingClientRect();
    const b = el.getBoundingClientRect();
    const x = r.x + r.width / 2 - b.x;
    const y = r.y + r.height / 2 - b.y;
    const matrix = el.querySelector("svg")?.getScreenCTM();
    if (frame && matrix && target) {
      const left = matrix.e + matrix.a * strip.margin - b.x;
      const top = matrix.f + matrix.d * strip.top - b.y;
      el.scrollLeft += panBy(x, b.width, left + matrix.a * frame.left, left + matrix.a * frame.right);
      el.scrollTop += panBy(y, b.height, top + matrix.d * frame.top, top + matrix.d * frame.bottom);
    } else {
      el.scrollLeft += x - b.width / 2;
      el.scrollTop += y - b.height / 2;
    }
    framed.current = { zoom, left: el.scrollLeft, top: el.scrollTop, width: window.innerWidth, height: window.innerHeight };
  }, [zoom, prefix, room]);
  return (
    <dialog ref={dialog} className="stor-bana" aria-label={title} onCancel={e => { e.preventDefault(); dismiss(); }}>
      <div className="stor-rubrik">
        <div>
          <h2>{now.name}</h2>
          <p>{selected ? selected.train_number + " · " + route(selected) : title} · {counts.map(([n, what]) => n + " " + what).join(" · ")}</p>
        </div>
        <div className="stor-tid">
          <strong>{clockText(now, lost ? 0 : elapsedMs)}</strong>
          <p role="status" data-lost={lost}>{state}{lost ? "" : " · ×" + now.clock.speed}</p>
        </div>
        <button type="button" onClick={dismiss}>{en ? "Close" : "Stäng"}</button>
      </div>
      <div className="stor-karta" role="region" aria-label={title} ref={area} tabIndex={0}>
        <div style={zoom ? { minWidth: enlarged(strip.width), minHeight: enlarged(strip.height) } : undefined}>
          <Banoversikt drivers={drivers} pkg={pkg} now={now} traffic={traffic} strip={strip} language={language} sectionPrefix={prefix} />
        </div>
      </div>
      <DeladeSpar pkg={pkg} traffic={traffic} language={language} />
      <div className="stor-val">
        <button type="button" onClick={() => show(zoom ? null : {})}>
          {zoom ? (en ? "Fit whole layout" : "Visa hela banan") : (en ? "Zoom in" : "Förstora")}
        </button>
        {traffic.online.length > 0 && (
          <ul aria-label={en ? "On the line" : "På linjen"}>
            {traffic.online.map(leg => (
              <li key={leg.leg}>
                <button type="button" title={route(leg)} aria-current={selected === leg || undefined}
                  aria-label={(en ? "Show train " : "Visa tåg ") + leg.train_number + " " + route(leg)}
                  onClick={() => show({ section: leg.section, leg: leg.leg, from: leg.from_place, to: leg.to_place })}>
                  <b>{leg.train_number}</b> <span>{route(leg)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}
