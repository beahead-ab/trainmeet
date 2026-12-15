// The four ways in on a station without a model (STUDIO-01, ANYRAIL-10).
// Files and CAD proposals always go through Rita and its review.
import { useEffect, useState } from "react";
import { api, type Upload } from "./api";
import { wayIn } from "./laddaupp";

export function anyrailHref(host: string) {
  // TKL_CAD may be an internal service, never a link for the browser.
  if (host === "test.tkl.trainmeet.app") return "https://test.cad.trainmeet.app/moduler/ny/anyrail";
  if (host === "tkl.trainmeet.se") return "https://cad.trainmeet.se/moduler/ny/anyrail";
  return null;
}

function publicCad() {
  return typeof location !== "undefined" ? anyrailHref(location.hostname) : null;
}

export function AnyRailLink({ available, card = false }: { available: boolean; card?: boolean }) {
  const url = publicCad();
  if (available && url) {
    return <a className="oppna-cad" href={url} target="_blank" rel="noopener noreferrer"
      aria-label="Öppna AnyRail i TrainMeet CAD i en ny flik">{card ? "Öppna CAD" : "AnyRail i CAD"}</a>;
  }
  return <button type="button" disabled title="Läs filen i TrainMeet CAD under Ny modul. Välj sedan Från CAD i Studio.">{card ? "Öppna CAD" : "AnyRail i CAD"}</button>;
}

/** Recheck availability after a lost connection. No reading or editing
 * the station is needed to choose a file in a different application. */
export function useEntry() {
  const [upload, setUpload] = useState<Upload | null>(null);
  const [failed, setFailed] = useState(false);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  useEffect(() => {
    const changed = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    return () => {
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
    };
  }, []);
  useEffect(() => {
    if (!online) {
      setUpload(null);
      setFailed(false);
      return;
    }
    let active = true;
    setFailed(false);
    api.upload().then(data => { if (active) setUpload(data); }, () => {
      if (!active) return;
      setUpload(null);
      setFailed(true);
    });
    return () => { active = false; };
  }, [online]);
  const entry = online && failed
    ? { open: false, reason: "Kunde inte läsa om CAD är tillgängligt. Öppna Rita för att försöka igen." }
    : wayIn(upload, online);
  return entry;
}

const levels = [
  ["Klarering", "du är här · spår och utfarter som lista"],
  ["Spårplan", "spår, växlar, utfarter"],
  ["Signaler och spårledningar", "tågvägar signal till signal"],
  ["Kopplad till LocoNet", "bara i lokal TKL"],
];

export function Levels() {
  return (
    <ol className="utsida-nivaer" aria-label="Stationens nivåer">
      {levels.map(([title, detail], i) => (
        <li key={title} aria-current={i === 0 ? "step" : undefined}>
          <span>{i}</span>
          <div><strong>{title}</strong><small>{detail}</small></div>
        </li>
      ))}
    </ol>
  );
}

function WayIcon({ index }: { index: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {index === 0 ? <path d="M2 9h20M2 18h5l9-9" /> :
        index === 1 ? <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M6 14l4-4 4 4 3-3 1 1" /></> :
        index === 2 ? <path d="M5 5h14v14H5zM9 2v6m6-6v6M9 16v6m6-6v6M2 9h6m-6 6h6m8-6h6m-6 6h6" /> :
        <path d="M2 18l4-4 3 2 4-5 3 2 5-6M3 9h4m10 9h4" />}
    </svg>
  );
}

export function PlanWays({ navigate }: { navigate: (href: string) => void }) {
  const entry = useEntry();
  const options = [
    { title: "Rita", text: "Rita spår, växlar och signaler. TKL lägger ut panelen.", button: "Rita", to: "/studio/rita" },
    { title: "Ladda upp ritning", text: "CAD läser bild, PDF eller SVG. Du ser priset i förväg.", button: "Välj fil", to: "/studio/rita/ritning" },
    { title: "Från CAD", text: "Hämta spåren från din anläggning eller dina moduler i TrainMeet CAD.", button: "Hämta", to: "/studio/rita/cad" },
    { title: "AnyRail, via CAD", text: "Läs filen under Ny modul. Välj sedan Från CAD här." },
  ];
  return (
    <section className="utsida-vagar ruta" aria-label="Lägg till spårplan">
      <div className="utsida-rubrik"><h2>Lägg till spårplan</h2><span className="overrad">Nivå 1</span></div>
      <p className="liten">Klareringen fungerar som vanligt medan du bygger.</p>
      <ul>
        {options.map(({ title, text, to, button }, i) => (
          <li key={title}>
            <WayIcon index={i} />
            <div><strong>{title}</strong><p className="liten">{text}</p></div>
            {to ? (
              <button type="button" disabled={i !== 0 && !entry.open}
                aria-label={i === 0 ? "Rita en spårplan" : i === 1 ? "Välj fil för att ladda upp ritning" : "Hämta från CAD"}
                onClick={() => navigate(to)}>{button}</button>
            ) : <AnyRailLink available={entry.open} card />}
          </li>
        ))}
      </ul>
      <div className="utsida-tips">
        {!entry.open ? <p className="liten" role="status">{entry.reason || "Läser om TrainMeet CAD går att använda …"}</p> : null}
        <details>
          <summary>Mallen för ritningen</summary>
          <p>Rita stationen vågrätt. Använd 45° vid växlar och kurvor. Märk signaler, växlar och block med id. Rita små streck vid blockgränserna.</p>
        </details>
      </div>
    </section>
  );
}
