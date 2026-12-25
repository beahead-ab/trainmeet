// Mina stationer (#806) shows only the saved version of each station. Studio and Prova
// for the open station stay in the browser's working copy, even with unapplied drafts.
import { useEffect, useState } from "react";
import { api, type CloudStation, type StationCard } from "./api";
import { LOCALE, t } from "./i18n";

const levelLabels = () => [t("Klarering"), t("Växlar"), t("Signaler"), "LocoNet"];

/** When a station was saved, as the owner reads it. */
export function savedAt(iso: string): string {
  return new Date(iso).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" });
}

type CardProps = {
  station: CloudStation;
  instance?: string | null;
  busy: boolean;
  here: boolean;
  currentLevel?: number | null;
  onOpen: (station: CloudStation, path?: string) => void;
  onContinue: (path: string) => void;
  onShare: (station: CloudStation) => void;
};

function Miniatyr({ card }: { card: StationCard }) {
  if (!card.level) return <p>{t("Nivå 0 · ingen spårplan")}<br />{t("Klarering med grannarna")}</p>;
  const lines = card.lines ?? [];
  const cells = lines.flat();
  if (!cells.length) return (
    <p><b>{card.switches}</b>{t("{v} · ingen miniatyr än", { v: card.switches === 1 ? t("växel") : t("växlar") })}</p>
  );
  const x = cells.map(([x]) => x);
  const y = cells.map(([, y]) => y);
  const left = Math.min(...x), top = Math.min(...y);
  const width = Math.max(...x) - left, height = Math.max(...y) - top;
  return (
    <svg role="img" aria-label={t("Sparad spårplan med {switches} {v}", { switches: card.switches, v: card.switches === 1 ? t("växel") : t("växlar") })}
      viewBox={`${left - 1} ${top - 1} ${width + 2} ${height + 2}`}>
      {lines.map((line, i) => <polyline key={i} points={line.join(" ")} vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}

export function StationskortVy({
  station: s, busy, here, currentLevel, onOpen, onContinue, onShare, card, failed, onRetry,
}: CardProps & { card: StationCard | null; failed: boolean; onRetry: () => void }) {
  const follow = (path: string) => here ? onContinue(path) : onOpen(s, path);
  const level = here ? currentLevel : card?.level;
  return (
    <li className={here ? "stationskort oppen" : "stationskort"}>
      <div className="miniatyr">
        {card ? <Miniatyr card={card} /> : failed ? (
          <div role="status">
            <p>{t("Spårplan och nivå gick inte att hämta.")}</p>
            <button type="button" disabled={busy} onClick={onRetry}>{t("Försök igen")}</button>
          </div>
        ) : <p role="status">{t("Hämtar spårplan och nivå …")}</p>}
      </div>
      <div className="korttext">
        <div className="kortnamn">
          <h2>{s.name} <small className="tm-mono">{s.station_id}</small></h2>
          {card ? <span className={`niva niva-${card.level}`}>{t("Nivå {level} ·", { level: card.level })} {levelLabels()[card.level]}</span> : null}
        </div>
        <dl>
          <div><dt>{t("I Synk")}</dt><dd>{t("Version {version} · sparad", { version: s.version })} <time dateTime={s.saved}>{savedAt(s.saved)}</time></dd></div>
          <div><dt>{t("Till träffen")}</dt><dd>{card
            ? t("Utsidan · {tracks} spår · {exits} {v}", { tracks: card.tracks, exits: card.exits, v: card.exits === 1 ? t("utfart") : t("utfarter") })
            : t("Bara utsidan")}</dd></div>
          <div><dt>{t("Lokalt")}</dt><dd>{!card ? t("Uppgift saknas") : card.level === 3 ? t("LocoNet kräver lokal TKL")
            : card.level ? t("Spårplan för lokal TKL") : t("Klarering med grannarna")}</dd></div>
        </dl>
        {s.owner ? (
          <p className="delad">{t("Delad av {owner}. {v}", { owner: s.owner, v: s.may_edit ? t("Du får ändra.") : t("Du får titta, men inte spara i molnet.") })}</p>
        ) : (
          <button type="button" className="lank dela" disabled={busy} onClick={() => onShare(s)}>{t("Dela med en person")}</button>
        )}
        {here ? <p className="har">{t("Öppen här · genvägarna behåller arbetskopian.")}</p> : null}
        <div className="kortval" role="group" aria-label={t("Val för {name} ({station_id})", { name: s.name, station_id: s.station_id })}>
          <button type="button" disabled={busy} onClick={() => follow("/studio")}>{here ? t("Fortsätt i Studio") : t("Öppna i Studio")}</button>
          {level != null ? (
            <button type="button" disabled={busy} onClick={() => follow(level ? "/studio/prova" : "/studio/rita")}>
              {level ? t("Prova") : t("Lägg till spårplan")}
            </button>
          ) : null}
          <button type="button" className="lank" title={here ? t("Ersätt arbetskopian med den sparade versionen") : t("Öppna Ställverket")}
            disabled={busy} onClick={() => onOpen(s)}>
            {here ? t("Läs in igen") : t("Ställverket")}
          </button>
        </div>
      </div>
    </li>
  );
}

/** One read per visible station. The parent keys the card by account instance, id and
 * version. A late reply from another session must never appear under this name. */
function Stationskort(props: CardProps) {
  const { station: { station_id, version }, instance } = props;
  const [card, setCard] = useState<StationCard | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.stationCard(station_id, version, signal).then(result => {
      if (signal.aborted) return;
      if (result.instance !== instance || result.station_id !== station_id || result.version !== version) {
        setFailed(true);
        return;
      }
      setCard(result);
    }, () => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [station_id, version, instance, attempt]);
  return <StationskortVy {...props} card={card} failed={failed}
    onRetry={() => { setFailed(false); setAttempt(n => n + 1); }} />;
}

export const PAGE_SIZE = 6;
export function stationPage(stations: CloudStation[], search: string, page: number) {
  const term = search.trim().toLocaleLowerCase("sv");
  const matches = term ? stations.filter(s => (s.name + " " + s.station_id).toLocaleLowerCase("sv").includes(term)) : stations;
  const last = Math.max(Math.ceil(matches.length / PAGE_SIZE) - 1, 0);
  const index = Math.min(last, page);
  const from = index * PAGE_SIZE;
  return { visible: matches.slice(from, from + PAGE_SIZE), last, index, from, total: matches.length };
}

export function Stationslista({ stations, open, ...props }: Omit<CardProps, "station" | "here"> & {
  stations: CloudStation[]; open: string | null;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const { visible, last, index, from, total } = stationPage(stations, search, page);
  return (
    <>
      {stations.length > PAGE_SIZE ? (
        <div className="kortfilter">
          <label>{t("Sök station")}
            <input type="search" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} />
          </label>
          <p role="status">{total ? t("Visar {v}–{v2} av {total}", { v: from + 1, v2: from + visible.length, total }) : t("Inga stationer hittades.")}</p>
          {last > 0 ? <>
            <button type="button" disabled={!index} onClick={() => setPage(index - 1)}>{t("Föregående")}</button>
            <button type="button" disabled={index >= last} onClick={() => setPage(index + 1)}>{t("Nästa")}</button>
          </> : null}
        </div>
      ) : null}
      <ul className="stationslista">
        {visible.map(s => (
          <Stationskort key={JSON.stringify([props.instance, s.station_id, s.version])}
            {...props} station={s} here={s.station_id === open} />
        ))}
      </ul>
    </>
  );
}
