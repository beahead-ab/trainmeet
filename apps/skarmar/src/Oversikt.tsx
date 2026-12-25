import { useNarrow } from "./useNarrow";
import { MoreTrains } from "./Bana";
import { Banoversikt, useDriverIcons, BanaSvep, nextHappenings, numbers, sectionLabel, trafficOf, type Leg, type Package as HubPackage } from "@trainmeet/hubben";
export { nextHappenings, numbers, type Happening } from "@trainmeet/hubben";
import type { Package, ScreenPicture } from "./api";
import { clockText, WaitingForPackage, type ClockReading } from "./Klocka";
import { t } from "./i18n";

// Skärm · Översikt (SKARM-18): the clock, four numbers, Banöversikten smaller, the next four
// things that happen and the trains on the line just now.

type Now = NonNullable<ScreenPicture["now"]>;
const DAYS: Record<string, string> = { get mon() { return t("Måndag"); }, get tue() { return t("Tisdag"); }, get wed() { return t("Onsdag"); }, get thu() { return t("Torsdag"); }, get fri() { return t("Fredag"); }, get sat() { return t("Lördag"); }, get sun() { return t("Söndag"); } };

export function OversiktView(props: ClockReading & { pkg: Package | null }) {
  const { picture, pkg, fetchedAt, now, notice } = props;
  const swipe = useNarrow();
  const seen = picture.now as Now | null | undefined;
  const drivers = useDriverIcons(pkg && !notice ? seen?.switch_revision : null);
  if (!seen || !pkg) return <WaitingForPackage {...props}>{t("Hämtar träffen …")}</WaitingForPackage>;
  const hub = pkg as unknown as HubPackage;
  const traffic = trafficOf(hub, seen);
  const names = new Map(pkg.places.map((place) => [place.id, place.name]));
  const name = (id: string) => names.get(id) ?? id;
  const happenings = notice ? [] : nextHappenings(seen, names, 4, undefined, hub);
  const limit = swipe ? traffic.online.length : 8;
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
              : <p className={picture.clock.running ? "gar" : "star"}>{picture.clock.running ? t("Klockan går · ×{speed}", { speed: picture.clock.speed }) : t("Klockan står still")}</p>}
            <p>{t("{v} · dag {game_day} av {days}", { v: DAYS[picture.traffic_day] ?? "", game_day: picture.clock.game_day, days })}</p>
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
          {t("Banöversikt")} <span className="liten">{t("{places} driftplatser · {size} sträckor", { places: pkg.places.length, size: sections.size })}</span>
        </h2>
        <div className="oversikt-ritning">
          {swipe
            ? <BanaSvep drivers={drivers} trimEmpty pkg={hub} now={seen} traffic={traffic} label={t("Banöversikt")} />
            : <Banoversikt drivers={drivers} pkg={hub} now={seen} traffic={traffic} aspect={4.2} />}
        </div>
      </article>
      <div className="oversikt-botten">
        <article className="kort lista-kort">
          <h2>
            {t("Nästa händelser")} {!notice && <span className="liten">{t("de fyra närmaste")}</span>}
          </h2>
          <ul id="next">
            {happenings.map((item) => (
              <li key={`${item.leg.leg}-${item.text}`}>
                <span className="tid-kol">{`${String(Math.floor(item.minute / 60) % 24).padStart(2, "0")}:${String(item.minute % 60).padStart(2, "0")}`}</span>
                <b>{item.number}</b>
                <span className="vad">{item.text}</span>
                <span className={`not ${item.leg.state === "requested" ? "gul" : ""}`}>{item.note}</span>
              </li>
            ))}
            {!happenings.length && <li className="tom">{notice ? t("Visas när kontakten är tillbaka.") : t("Inget de närmaste timmarna.")}</li>}
          </ul>
        </article>
        <article className="kort lista-kort">
          <h2>
            {notice ? t("På linjen vid senaste kontakt") : t("På linjen just nu")} <span className="liten">{t("tåg · sträcka · riktning")}</span>
          </h2>
          <ul id="online" className={!swipe && traffic.online.length > 4 ? "tva-kolumner" : undefined}>
            {traffic.online.slice(0, limit).map((leg) => (
              <li key={leg.leg}>
                <b>{leg.train_number}</b>
                <span className="vad">{route(leg)}</span>
                <span className="not">{t("ankomst {v}", { v: leg.arrival ?? "–" })}</span>
              </li>
            ))}
            <MoreTrains legs={traffic.online.slice(limit)} />
            {!traffic.online.length && <li className="tom">{t("Inga tåg på linjen.")}</li>}
          </ul>
        </article>
      </div>
    </section>
  );
}
