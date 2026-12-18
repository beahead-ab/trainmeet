import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Banoversikt, DeladeSpar, clockText, ENGLISH, lineStrip, numbers, SWEDISH, type Now, type Package, type Traffic } from "@trainmeet/hubben";

type Props = {
  now: Now;
  pkg: Package;
  traffic: Traffic;
  elapsedMs: number;
  stale: boolean;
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

function MapDialog({ now, pkg, traffic, elapsedMs, stale, language = "sv", close }: Props & { close: () => void }) {
  const en = language === "en";
  const title = en ? "Track layout" : "Banöversikt";
  const lost = stale || now.external_clock?.available === false;
  const state = lost ? (en ? "Last confirmed time" : "Senast bekräftad tid")
    : now.clock.running ? (en ? "Running" : "Går") : (en ? "Stopped" : "Står still");
  const counts = numbers(traffic, en ? ENGLISH : SWEDISH);
  const [aspect, setAspect] = useState(2);
  const [zoom, setZoom] = useState<{ section?: string; leg?: string } | null>(null);
  // On a long line, two neighbours can straddle a fold. Unfold for a
  // train's close-up so both ends of its section come into view together.
  const fit = zoom?.section ? undefined : aspect;
  const strip = useMemo(() => lineStrip(pkg, fit), [pkg, fit]);
  const names = new Map(pkg.places.map(p => [p.id, p.name]));
  const dialog = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const prefix = useId();
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const resize = new ResizeObserver(([size]) => {
      if (size && size.contentRect.height > 0) setAspect(size.contentRect.width / size.contentRect.height);
    });
    resize.observe(area.current!);
    return () => { resize.disconnect(); el.close(); };
  }, []);
  const dismiss = () => {
    dialog.current?.close();
    close();
  };
  // Centre on the selected section once. Subsequent ticks must not undo
  // a manual scroll. The unscaled page behind the dialog never moves.
  useLayoutEffect(() => {
    if (!zoom || !area.current) return;
    const el = area.current;
    el.focus({ preventScroll: true });
    const section = zoom.section ? document.getElementById(prefix + zoom.section) : null;
    const target = section && (Array.from(section.querySelectorAll("rect[data-leg]"))
      .find(field => field.getAttribute("data-leg") === zoom.leg) ?? section);
    const r = (target ?? el.firstElementChild!).getBoundingClientRect();
    const b = el.getBoundingClientRect();
    el.scrollLeft += r.x + r.width / 2 - b.x - b.width / 2;
    el.scrollTop += r.y + r.height / 2 - b.y - b.height / 2;
  }, [zoom, prefix]);
  return (
    <dialog ref={dialog} className="stor-bana" aria-label={title} onCancel={e => { e.preventDefault(); dismiss(); }}>
      <div className="stor-rubrik">
        <div>
          <h2>{now.name}</h2>
          <p>{title} · {counts.map(([n, what]) => n + " " + what).join(" · ")}</p>
        </div>
        <div className="stor-tid">
          <strong>{clockText(now, lost ? 0 : elapsedMs)}</strong>
          <p role="status" data-lost={lost}>{state}{lost ? "" : " · ×" + now.clock.speed}</p>
        </div>
        <button type="button" onClick={dismiss}>{en ? "Close" : "Stäng"}</button>
      </div>
      <div className="stor-karta" role="region" aria-label={title} ref={area} tabIndex={0}>
        <div style={zoom ? { minWidth: "max(175%, " + strip.width + "px)", minHeight: "max(175%, " + strip.height + "px)" } : undefined}>
          <Banoversikt pkg={pkg} now={now} traffic={traffic} strip={strip} language={language} sectionPrefix={prefix} />
        </div>
      </div>
      <DeladeSpar pkg={pkg} traffic={traffic} language={language} />
      <div className="stor-val">
        <button type="button" onClick={() => setZoom(zoom ? null : {})}>
          {zoom ? (en ? "Fit whole layout" : "Visa hela banan") : (en ? "Zoom in" : "Förstora")}
        </button>
        {traffic.online.length > 0 && (
          <ul aria-label={en ? "On the line" : "På linjen"}>
            {traffic.online.map(leg => (
              <li key={leg.leg}>
                <button type="button" onClick={() => setZoom({ section: leg.section, leg: leg.leg })}>
                  <span className="stor-beskrivning">{en ? "Show train " : "Visa tåg "}</span>
                  <b>{leg.train_number}</b> {names.get(leg.from_place)} – {names.get(leg.to_place)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}
