import { useEffect, useId, useState } from "react";
import type { components } from "../../../contracts/types";
import { call, hub } from "./api";

type Answer = components["schemas"]["trainmeet.driver-1.map"];
type Icon = components["schemas"]["trainmeet.driver-1.map.DriverIcon"];
export type DriverIcons = ReadonlyMap<string, readonly Icon[]>;

const empty: DriverIcons = new Map();

// Keep the personal layer out of public Now, the package and saved screen pictures.
// The phone's own key is not a login. Only the server decides whether to send icons.
export function iconsOf(answer: Answer, revision: string): DriverIcons {
  if (!revision || answer.revision !== revision || !Array.isArray(answer.icons)) return empty;
  const at = new Map<string, Icon[]>();
  for (const icon of answer.icons) {
    if (!icon || typeof icon.place !== "string" || typeof icon.initials !== "string" ||
        typeof icon.fading !== "boolean") continue;
    const group = at.get(icon.place) ?? [];
    group.push(icon);
    at.set(icon.place, group);
  }
  return at;
}

export function useDriverIcons(revision?: string | null): DriverIcons {
  const [layer, setLayer] = useState<{ revision: string; icons: DriverIcons } | null>(null);
  useEffect(() => {
    setLayer(null);
    if (!revision) return;
    let request: AbortController | null = null;
    let timer: number | undefined;
    function stop() {
      window.clearTimeout(timer);
      request?.abort();
      request = null;
    }
    function hide() {
      stop();
      setLayer(null);
    }
    function read() {
      if (document.hidden) return hide();
      const current = new AbortController();
      request = current;
      timer = window.setTimeout(() => {
        hide();
        timer = window.setTimeout(read, 5000);
      }, 4000);
      const show = (answer: Answer | null) => {
        if (current !== request) return;
        window.clearTimeout(timer);
        request = null;
        setLayer(answer && revision ? { revision, icons: iconsOf(answer, revision) } : null);
        timer = window.setTimeout(read, 5000);
      };
      void call<Answer>("/api/drift/1/drivers/map", undefined, {}, undefined, current.signal)
        .then(show, () => show(null));
    }
    // Forget the old access first, even when a response is still on the way.
    function refresh() {
      hide();
      read();
    }
    // Offline can mean no internet while the Pi still answers on the
    // meet Wi-Fi. Only a fresh authorised map can bring the markers back.
    function offline() {
      hide();
      if (!document.hidden) timer = window.setTimeout(read, 5000);
    }
    const unlisten = hub.onLoginChange(refresh);
    const network = (navigator as Navigator & { connection?: EventTarget }).connection;
    network?.addEventListener("change", refresh);
    window.addEventListener("offline", offline);
    window.addEventListener("pagehide", hide);
    window.addEventListener("online", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    read();
    return () => {
      stop();
      unlisten();
      network?.removeEventListener("change", refresh);
      window.removeEventListener("offline", offline);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("online", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [revision]);
  return revision && layer?.revision === revision ? layer.icons : empty;
}

export function driverSummary(icons: DriverIcons | undefined, places: readonly { id: string; name: string }[], title: string) {
  if (!icons?.size) return "";
  const groups = places.flatMap(({ id, name }) => {
    const found = icons.get(id);
    return found?.length ? [name + " · " + found.map(i => i.initials).join(", ")] : [];
  });
  return groups.length ? title + ". " + groups.join(". ") : "";
}

const localPhoto = /^\/api\/drift\/1\/drivers\/(?:photos\/forare-[0-9a-f]+\?v=2-\d+|map\/photo\/[0-9a-f]{64})$/;

// The parent keys the photo by URL. An ordinary clock tick permits no new
// request. After a lost image only a fresh map can authorise a retry.
function Photo({ icon, clip }: { icon: Icon; clip: string }) {
  const [failed, setFailed] = useState<Icon | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  const path = icon.photo && localPhoto.test(icon.photo) ? icon.photo : null;
  useEffect(() => {
    if (!path || loaded || failed === icon) return;
    const timeout = window.setTimeout(() => {
      // A replacement with the same URL can share a stalled request.
      setFailed(icon);
      setRetry(n => n + 1);
    }, 4000);
    return () => window.clearTimeout(timeout);
  }, [path, loaded, failed, icon]);
  if (failed === icon || !path) return null;
  const url = retry ? path + (path.includes("?") ? "&" : "?") + "retry=" + retry : path;
  return <image key={url} href={url} x={-10} y={-10} width={20} height={20}
    clipPath={`url(#${clip})`} preserveAspectRatio="xMidYMid slice"
    onLoad={() => setLoaded(true)} onError={() => setFailed(icon)} />;
}

// SVG so the markers follow their station on wide screens, when panning and on zoom.
// Never use a photo URL from another service. A failed image leaves the initials visible.
export function Checkins({ icons, x, y, title, limit = 4 }: {
  icons?: readonly Icon[]; x: number; y: number; title: string; limit?: number;
}) {
  const clip = useId();
  if (!icons?.length) return null;
  const shown = icons.length > limit ? [...icons.slice(0, limit - 1), null] : icons;
  const more = icons.length - shown.length + 1;
  return (
    <g className="forarikoner" transform={`translate(${x} ${y})`} aria-hidden="true">
      <title>{title + " · " + icons.map(i => i.initials).join(", ")}</title>
      <defs><clipPath id={clip}><circle r={10} /></clipPath></defs>
      {shown.map((icon, index) => (
        <g key={index} transform={`translate(${(index - (shown.length - 1) / 2) * 22} 0)`} opacity={icon?.fading ? 0.55 : 1}>
          <circle r={10.5} style={{ fill: icon ? "#174668" : "#243142", stroke: "#aff0ff", strokeWidth: 1.5 }} />
          <text textAnchor="middle" y={3.2} style={{ fill: "white", stroke: "none", fontSize: more > 9 && !icon ? 8 : 9, fontWeight: 700 }}>
            {icon ? icon.initials : "+" + more}
          </text>
          {icon?.photo && <Photo key={icon.photo} icon={icon} clip={clip} />}
        </g>
      ))}
    </g>
  );
}
