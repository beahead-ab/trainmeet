import { Banoversikt, useDriverIcons, BanaSvep, Bantecken, reminderMinutes, summary, trafficOf, type Leg, type Package as HubPackage, type Traffic } from "@trainmeet/hubben";
import { useNarrow } from "./useNarrow";
import type { Package, ScreenPicture } from "./api";
import { clockText, WaitingForPackage, type ClockReading } from "./Klocka";
import { t } from "./i18n";

// Skärm · Banöversikt (SKARM-21, H47): the meet and what is on the line, the clock top right,
// the line drawn from the package, and below it the trains on the line, cleared and not gone,
// waiting for an answer and ending here.

type Now = NonNullable<ScreenPicture["now"]>;
const SHOWN = 3;
const DAYS: Record<string, string> = { get mon() { return t("måndag"); }, get tue() { return t("tisdag"); }, get wed() { return t("onsdag"); }, get thu() { return t("torsdag"); }, get fri() { return t("fredag"); }, get sat() { return t("lördag"); }, get sun() { return t("söndag"); } };

type TrainList = { title: string; legs: Leg[]; line: (leg: Leg) => string; note: (leg: Leg) => string; state: string };

export function MoreTrains({ legs }: { legs: Leg[] }) {
  if (!legs.length) return null;
  const numbers = legs.slice(0, 5).map(leg => leg.train_number).join(", ");
  return <li className="tom fler">{t("Även {numbers}", { numbers })}{legs.length > 5 && t(" och {v} till", { v: legs.length - 5 })}</li>;
}

// Keep the four headings. When a list needs the space, put empty groups together
// and give free columns to the group with the most trains still out of view.
function Strip({ groups, scroll }: { groups: TrainList[]; scroll: boolean }) {
  const active = groups.filter(group => group.legs.length);
  const empty = groups.filter(group => !group.legs.length);
  if (scroll || !empty.length || !active.some(group => group.legs.length > SHOWN)) {
    return <div className="remsa">{groups.map(group => <Group key={group.state} {...group} scroll={scroll} />)}</div>;
  }
  const columns = active.map(() => 1);
  let spare = groups.length - active.length;
  while (spare > 0) {
    const extra = active.map((group, i) => group.legs.length - SHOWN * columns[i]!);
    const most = Math.max(...extra);
    if (most <= 0) break;
    columns[extra.indexOf(most)]!++;
    spare--;
  }
  return (
    <div className="remsa">
      {active.map((group, i) => <Group key={group.state} {...group} columns={columns[i]} />)}
      <div className={spare ? "remsa-tomma" : "remsa-tomma under"} style={spare ? { gridColumn: `span ${spare}` } : undefined}>
        {empty.map(group => <Group key={group.state} {...group} />)}
      </div>
    </div>
  );
}

function Group({ title, legs, line, note, state, columns = 1, scroll }: TrainList & { columns?: number; scroll?: boolean }) {
  const limit = scroll ? legs.length : SHOWN * columns;
  return (
    <section className="remsa-del" aria-label={title} style={columns > 1 ? { gridColumn: `span ${columns}` } : undefined}>
      <h2>{title}</h2>
      <ul style={columns > 1 ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}>
        {legs.slice(0, limit).map((leg) => (
          <li key={leg.leg}>
            <span className={`bricka ${state}`}>{leg.train_number}</span>
            <span>
              <b>{line(leg)}</b>
              <span className="liten">{note(leg)}</span>
            </span>
          </li>
        ))}
        <MoreTrains legs={legs.slice(limit)} />
        {!legs.length && <li className="tom">{t("Inga.")}</li>}
      </ul>
    </section>
  );
}

export function BanaView(props: ClockReading & { pkg: Package | null }) {
  const { picture, pkg, fetchedAt, now, notice } = props;
  const swipe = useNarrow();
  const seen = picture.now as Now | null | undefined;
  const drivers = useDriverIcons(pkg && !notice ? seen?.switch_revision : null);
  if (!seen || !pkg) return <WaitingForPackage {...props}>{t("Hämtar banan …")}</WaitingForPackage>;
  const hub = pkg as unknown as HubPackage;
  const traffic: Traffic = trafficOf(hub, seen);
  const names = new Map(pkg.places.map((place) => [place.id, place.name]));
  const name = (id: string) => names.get(id) ?? id;
  const asked = new Map(seen.clearances.map((clearance) => [clearance.clearance_id, clearance]));
  const way = (leg: Leg) => `${name(leg.from_place)} → ${name(leg.to_place)}`;
  return (
    <section id="tracks-view" className="bana-vy" aria-labelledby="meet" tabIndex={swipe ? 0 : undefined}>
      <header className="bana-rubrik">
        <div>
          <h1 id="meet">{picture.meet}</h1>
          <p id="summary">{t("Banöversikt · {summary}", { summary: summary(traffic) })}</p>
        </div>
        <div className="bana-klocka">
          <p className="tid-liten">{clockText(picture, fetchedAt, now)}</p>
          {notice ? <p className="kontaktbortfall" role="status">{notice}</p>
            : <p className={picture.clock.running ? "gar" : "star"}>{t("{v} · ×{speed} · {v2} dag {game_day}", { v: picture.clock.running ? t("går") : t("står"), speed: picture.clock.speed, v2: DAYS[picture.traffic_day] ?? "", game_day: picture.clock.game_day })}</p>}
        </div>
      </header>
      <div className="bana-ritning">
        {swipe
          ? <BanaSvep drivers={drivers} trimEmpty pkg={hub} now={seen} traffic={traffic} label={t("Banöversikt")} />
          : <Banoversikt drivers={drivers} pkg={hub} now={seen} traffic={traffic} />}
      </div>
      <Strip scroll={swipe} groups={[
        { title: t("På linjen"), state: "belagt", legs: traffic.online, line: way,
          note: leg => `${t("ankomst {v}", { v: leg.arrival ?? "–" })}${leg.track ? t(" · spår {track}", { track: leg.track }) : ""}` },
        { title: t("Klart, inte avgått"), state: "klar", legs: traffic.cleared, line: way,
          note: leg => t("avgång {v}", { v: leg.departure ?? "–" }) },
        { title: t("Väntar på svar"), state: "begard", legs: traffic.requested, line: way,
          note: leg => {
            const clearance = leg.clearance_id ? asked.get(leg.clearance_id) : undefined;
            if (!clearance) return t("begärt");
            const waited = reminderMinutes(clearance.reminders);
            return t("begärt {requested_at} (speltid){v}", { requested_at: clearance.requested_at, v: waited ? t(" · väntat minst {waited} min i verklig tid", { waited }) : "" });
          } },
        { title: t("Slutar här"), state: "slutar", legs: traffic.ends,
          line: leg => `${name(leg.to_place)}${leg.track ? t(" spår {track}", { track: leg.track }) : ""}`,
          note: leg => {
            if (leg.terminus?.stabling_at) return t("ställs undan {stabling_at}", { stabling_at: leg.terminus.stabling_at });
            if (leg.terminus && !leg.terminus.arrived_at) return t("planerad ankomst {v}", { v: leg.arrival ?? "–" });
            return t("ankom {v}", { v: leg.terminus?.arrived_at ?? leg.arrival ?? "–" });
          } },
      ]} />
      <Bantecken />
    </section>
  );
}
