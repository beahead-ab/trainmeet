import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Banoversikt, BanaSvep, lineStrip, type BanoversiktProps } from "@trainmeet/hubben";
import { LANGUAGE } from "@trainmeet/design";

type Props = Omit<BanoversiktProps, "strip" | "aspect"> & { participant?: boolean };

// H47, H49. Fit a long line in the room available on a laptop. On a
// phone, keep the full-size fields and the shortcuts to adjacent stations.
export function useLineView({ participant, ...props }: Props) {
  const { pkg, language = LANGUAGE, label } = props;
  const title = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState(false);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = title.current;
    if (!node) return;
    const size = () => {
      const width = node.clientWidth;
      // Account for the clock, the leader notice and any pending reminders.
      // Scrolling to a section must not change the scale under the pointer.
      const bottom = Math.ceil(node.getBoundingClientRect().bottom + window.scrollY);
      // Keep at least the room screen's 3:1 aspect on a wide desk. Otherwise
      // the clock controls can squeeze a two-row layout into one thin line.
      // A shared track adds a row above the counts. Both can change when a
      // train arrives or a new version replaces the controls.
      const card = node.parentElement;
      const counts = card?.querySelector<HTMLElement>(":scope > #deltagare-tal");
      const shared = card?.querySelector<HTMLElement>(":scope > .delade-spar");
      const below = counts ? counts.offsetHeight + (shared?.offsetHeight ?? 0) + 48 : 24;
      const height = Math.min(820, Math.max(500, Math.ceil(width / 3), window.innerHeight - bottom - below));
      setRoom(old => old.width === width && old.height === height ? old : { width, height });
    };
    const observer = new ResizeObserver(size);
    observer.observe(node);
    if (node.parentElement) observer.observe(node.parentElement);
    const meet = node.closest("#meet, .deltagarsida");
    if (meet) observer.observe(meet);
    window.addEventListener("resize", size);
    size();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", size);
    };
  }, []);
  const strip = useMemo(() => {
    const { width, height } = room;
    if (width < 900 || lineStrip(pkg).width <= width) return null;
    const line = lineStrip(pkg, width / height);
    return { ...line, scale: Math.min(width / line.width, height / line.height) };
  }, [pkg, room]);
  const en = language === "en";
  const close = participant ? (en ? "Exit close-up" : "Avsluta närbild") : en ? "Show the whole layout" : "Visa hela banan";
  const toggle = strip && (
    <button className="forstora-spar" type="button" onClick={() => setDetail(!detail)}>
      {detail ? close : en ? "Enlarge tracks" : "Förstora spåren"}
    </button>
  );
  const map = strip && !detail ? (
    <div className="bana-svep hela-linjen" role="region" aria-label={label ?? (en ? "Track plan" : "Spårplan")} tabIndex={0}
      style={{ height: Math.ceil(strip.scale * strip.height) }}>
      <Banoversikt {...props} strip={strip} />
    </div>
  ) : <BanaSvep {...props} trimEmpty={!!participant} />;
  return { title, toggle, map, enlarge: () => { if (strip) setDetail(true); } };
}
