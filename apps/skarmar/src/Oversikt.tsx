import { useSyncExternalStore } from "react";
import { Banoversikt, BanaSvep, nextHappenings, numbers, sectionLabel, trafficOf, type Leg, type Package as HubPackage } from "@trainmeet/hubben";
export { nextHappenings, numbers, type Happening } from "@trainmeet/hubben";
import type { Package, ScreenPicture } from "./api";
import { clockText, type ClockReading } from "./Klocka";

// Skärm · Översikt (SKARM-18): the clock, four numbers, Banöversikten smaller, the next four
// things that happen and the trains on the line just now.

type Now = NonNullable<ScreenPicture["now"]>;
const DAYS: Record<string, string> = { mon: "Måndag", tue: "Tisdag", wed: "Onsdag", thu: "Torsdag", fri: "Fredag", sat: "Lördag", sun: "Söndag" };

// SKARM-22: on the phone the same line and neighbours as in Nu and Deltagarna.
const narrow = "(max-width: 900px), (max-aspect-ratio: 1/1)";
function watchWidth(changed: () => void) {
  const match = window.matchMedia(narrow);
  match.addEventListener("change", changed);
  return () => match.removeEventListener("change", changed);
}

export function OversiktView({ picture, pkg, fetchedAt, now, notice }: ClockReading & { pkg: Package | null }) {
  const swipe = useSyncExternalStore(watchWidth, () => window.matchMedia(narrow).matches, () => false);
  const seen = picture.now as Now | null | undefined;
  if (!seen || !pkg) return <p className="laddar" role="status">{notice ?? "Hämtar träffen …"}</p>;
  const hub = pkg as unknown as HubPackage;
  const traffic = trafficOf(hub, seen);
  const names = new Map(pkg.places.map((place) => [place.id, place.name]));
  const name = (id: string) => names.get(id) ?? id;
  const happenings = notice ? [] : nextHappenings(seen, names);
  const sections = new Map((hub.sections ?? []).map((section) => [section.id, section]));
  const route = (leg: Leg) => {
    const section = sections.get(leg.section);
    const label = section && sectionLabel(section);
    return [label, `${name(leg.from_place)} → ${name(leg.to_place)}`].filter(Boolean).join(" · ");
  };
  const days = (pkg.meet as { traffic_week?: { days?: number } | null }).traffic_week?.days ?? 1;
  return (
    <section id="overview-view" className="oversikt-vy" aria-labelledby="meet" tabIndex={swipe ? 0 : undefined}>
      <div className="oversikt-topp">
        <article className="kort klock-kort">
          <p className="tid-stor">{clockText(picture, fetchedAt, now)}</p>
          <div>
            <h1 id="meet">{picture.meet}</h1>
            {notice ? <p className="kontaktbortfall" role="status">{notice}</p>
              : <p className={picture.clock.running ? "gar" : "star"}>{picture.clock.running ? `Klockan går · ×${picture.clock.speed}` : "Klockan står still"}</p>}
            <p>{`${DAYS[picture.traffic_day] ?? ""} · dag ${picture.clock.game_day} av ${days}`}</p>
          </div>
        </article>
        {numbers(traffic).map(([count, text], index) => (
          <article key={text} className={index === 2 && count ? "kort tal-kort vantar-svar" : "kort tal-kort"}>
            <p className="tal">{count}</p>
            <p>{text}</p>
          </article>
        ))}
      </div>
      <article className="kort oversikt-bana">
        <h2>
          Banöversikt <span className="liten">{`${pkg.places.length} driftplatser · ${sections.size} sträckor`}</span>
        </h2>
        <div className="oversikt-ritning">
          {swipe
            ? <BanaSvep pkg={hub} now={seen} traffic={traffic} label="Banöversikt" />
            : <Banoversikt pkg={hub} now={seen} traffic={traffic} aspect={4.2} />}
        </div>
      </article>
      <div className="oversikt-botten">
        <article className="kort lista-kort">
          <h2>
            Nästa händelser {!notice && <span className="liten">de fyra närmaste</span>}
          </h2>
          <ul id="next">
            {happenings.map((item) => (
              <li key={`${item.leg.leg}-${item.text}`}>
                <span className="tid-kol">{`${String(Math.floor(item.minute / 60) % 24).padStart(2, "0")}:${String(item.minute % 60).padStart(2, "0")}`}</span>
                <b>{item.number}</b>
                <span className="vad">{item.text}</span>
                <span className={`not ${item.note === "väntar på svar" ? "gul" : ""}`}>{item.note}</span>
              </li>
            ))}
            {!happenings.length && <li className="tom">{notice ? "Visas när kontakten är tillbaka." : "Inget de närmaste timmarna."}</li>}
          </ul>
        </article>
        <article className="kort lista-kort">
          <h2>
            {notice ? "På linjen vid senaste kontakt" : "På linjen just nu"} <span className="liten">tåg · sträcka · riktning</span>
          </h2>
          <ul id="online">
            {traffic.online.slice(0, 4).map((leg) => (
              <li key={leg.leg}>
                <b>{leg.train_number}</b>
                <span className="vad">{route(leg)}</span>
                <span className="not">{`ankomst ${leg.arrival ?? "–"}`}</span>
              </li>
            ))}
            {traffic.online.length > 4 && <li className="tom">{`och ${traffic.online.length - 4} till`}</li>}
            {!traffic.online.length && <li className="tom">Inga tåg på linjen.</li>}
          </ul>
        </article>
      </div>
    </section>
  );
}
