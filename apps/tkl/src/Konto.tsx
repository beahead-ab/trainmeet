import { tr } from "./i18n";
// TKL i molnet (#88, TKL5, TKLMOLN-01–TKLMOLN-11): the station belongs to the account in
// TrainMeet ID. TKL starts with Logga in med TrainMeet ID instead of first start and the PIN, one
// login for everything (TKLMOLN-10). Dina stationer lists the account's station packages in
// Hubbens Synk; Öppna reads the latest version into this browser's working copy, and Ny station
// saves version 1 in Synk at once. The account row says which version the working copy builds on
// and whether it has changes not saved yet; Spara i molnet writes the next version, and a save on
// top of a newer one is refused with the choice Läs in den nya or Spara ändå ovanpå (H71,
// TKLMOLN-09). Unapplied Studio drafts stay with the open copy.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, Problem, type CloudStation, type CloudStations, type Saved, type State } from "./api";
import { FirstStartRemote } from "./Fjarr.tsx";
import { shortId } from "./Forsta";
import { Stationslista } from "./Stationskort";
import { draftNote, leaveQuestion } from "./arbetskopia";
import "./konto.css";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
export const LOGIN = "/api/tkl/1/id/login";
/** Dina stationer, also while a station is open: a path of its own in the web app. */
export const STATIONER = "/stationer";

/** The account row's words about the working copy (TKLMOLN-07). */
export function copySaid(base: number | null | undefined, changed: boolean): string {
  if (!base) return changed ? tr("inte sparad i molnet än") : tr("inte sparad i molnet");
  return tr("version {0} i molnet{1}", base, changed ? tr(" · osparade ändringar") : tr(" · sparad"));
}

function mayReplace(state: State) {
  const question = leaveQuestion(state);
  return !question || window.confirm(question);
}

/** Logga in med TrainMeet ID (TKLMOLN-01): the first thing TKL in the cloud shows, and how a
 * working copy locked with Lås is opened again. A plain link: TKL's server goes to ID. */
export function Inloggning({ state, failed = false }: { state: State; failed?: boolean }) {
  const locked = state.set_up && !state.unlocked;
  return (
    <section className="inloggning">
      <p className="overrad">{tr("TKL i molnet")}</p>
      <h1>{state.locked ? tr("{0} är låst.", state.station?.name ?? "TKL") : locked ? tr("Logga in med TrainMeet ID igen.") : tr("Logga in med TrainMeet ID.")}</h1>
      <p>
        {locked
          ? tr("Logga in med TrainMeet ID igen för att låsa upp. Inloggningen är samma för allt; TKL i molnet har ingen PIN-kod.")
          : tr("Dina stationer ligger i molnet och följer med dig till varje dator och platta. En inloggning för allt, ingen PIN-kod.")}
      </p>
      {state.locked ? <p className="liten">{tr("Låst för stationen i den här webbläsaren: också Stream Deck visar bara klockan (SD30).")}</p> : null}
      {failed ? (
        <p className="fel" role="alert">
          {tr("Inloggningen gick inte. Försök igen.")}
        </p>
      ) : null}
      <a id="id-login" className="knapp primar" href={LOGIN}>
        {tr("Logga in med TrainMeet ID")}
      </a>
      <p className="liten">{tr("En TKL på stationens egen dator har kvar sin PIN och sin egen station, och kan köra samtidigt (TKLMOLN-04). LocoNet finns bara där.")}</p>
    </section>
  );
}

type ListProps = {
  person: string;
  stations: CloudStation[] | null;
  instance?: string | null;
  open: string | null;
  openName: string | null;
  currentLevel?: number | null;
  drafts?: string;
  changed: boolean;
  busy: boolean;
  message: string;
  /** TrainMeet ID did not answer about the stations others have shared. */
  sharedUnknown?: boolean;
  creating: boolean;
  onCreate: () => void;
  onLogout: () => void;
  onContinue: (path: string) => void;
  onOpen: (station: CloudStation, path?: string) => void;
  onShare: (station: CloudStation) => void;
  onNew: (name: string, stationId: string) => void;
  onRemote: () => void;
  onBack: (() => void) | null;
  helpUrl?: string | null;
};

/** Mina stationer (TKLMOLN-02): the account's latest saved versions, separate from the
 * working copy. A new owner can start typing the first station's name right away. */
export function DinaStationerVy({
  person, stations, instance, open, openName, currentLevel, changed, drafts, busy, message,
  sharedUnknown, creating, onCreate, onContinue, onOpen, onShare, onNew, onRemote, onBack, onLogout, helpUrl,
}: ListProps) {
  return (
    <div className="dina-stationer">
      <div className="stationsrubrik">
        <div>
          <p className="overrad">{tr("TKL i molnet")}<span className="kontonamn"> · {person}</span></p>
          <h1>{tr("Mina stationer")}</h1>
          <p>{tr("Inloggad med TrainMeet ID. Stationerna ligger i Hubbens Synk som dina privata versioner. Bara utsidan går in i en träff.")}</p>
        </div>
        {stations?.length ? (
          <button type="button" className="primar" disabled={busy} aria-expanded={creating} aria-controls="ny-station-form" onClick={onCreate}>
            {creating ? tr("Stäng formuläret") : tr("Ny station")}
          </button>
        ) : null}
      </div>
      {drafts ? <p className="notis varning" role="alert">{drafts}</p> : null}
      {changed && openName ? (
        <p className="notis varning" role="alert">
          {tr("{0} har ändringar som inte är sparade i molnet. Spara dem innan du byter station eller läser in den igen.", openName)}
        </p>
      ) : null}
      {message ? <p className="fel" role="alert">{message}</p> : null}
      {onBack ? (
        <button type="button" className="tillbaka" disabled={busy && stations !== null} onClick={onBack}>
          {tr("Tillbaka till")} {openName ?? tr("stationen")}
        </button>
      ) : null}
      {stations === null ? (
        <p className="tom" role="status">{tr("Hämtar dina stationer …")}</p>
      ) : (
        <>
          {!stations.length ? <p className="tom">{tr("Du har inga stationer i molnet än. Skapa en nedan.")}</p> : null}
          <div id="ny-station-form" hidden={!!stations.length && !creating}>
            <NyStation busy={busy} onNew={onNew} />
          </div>
          {stations.length ? <Stationslista stations={stations} instance={instance} open={open} currentLevel={currentLevel}
            busy={busy} onOpen={onOpen} onContinue={onContinue} onShare={onShare} /> : null}
          {sharedUnknown ? <p className="notis" role="status">{tr("Stationer som andra har delat med dig visas när TrainMeet ID svarar igen.")}</p> : null}
        </>
      )}
      <aside className="molninfo" aria-label={tr("Så fungerar TKL i molnet")}>
        <div><h2>{tr("Ett lager")}</h2><p>{tr("Hubbens Synk lagrar hela stationen. Lokal TKL och molnet läser samma versioner. Du får välja om någon sparat en nyare version.")}</p></div>
        <div><h2>{tr("Bara utsidan går vidare")}</h2><p>{tr("Spår, utfarter, sidor och namn går in i en träff eller till en Pi. Spårplan och adresser stannar hos dig.")}</p></div>
        <div><h2>{tr("Koppla in görs lokalt")}</h2><p>{tr("Nivå 3 visar sparade inställningar för LocoNet. Anslutningen ser du i lokal TKL. I molnet ritar du och provar i simulatorn.")}</p></div>
      </aside>
      <div className="kontoval">
        <button type="button" className="lank" disabled={busy} onClick={onRemote}>
          {tr("Använd webbläsaren som fjärrställverk")}
        </button>
        {helpUrl ? <a className="lank" href={helpUrl}>{tr("Hjälp och fel")}</a> : null}
        <button type="button" className="lank" disabled={busy} onClick={onLogout}>{tr("Logga ut från TKL i molnet")}</button>
      </div>
    </div>
  );
}
function NyStation({ busy, onNew }: { busy: boolean; onNew: (name: string, stationId: string) => void }) {
  const [name, setName] = useState("");
  const [stationId, setStationId] = useState("");
  const [touched, setTouched] = useState(false);
  const id = touched ? stationId : shortId(name);
  const ready = name.trim().length > 0 && ID_PATTERN.test(id);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) onNew(name.trim(), id);
  };
  return (
    <form className="ruta ny-station" onSubmit={submit}>
      <h2>{tr("Ny station")}</h2>
      <label>
        {tr("Namn")}
        <input id="ny-station-namn" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off" />
      </label>
      <label>
        {tr("Kort namn")}
        <input
          id="ny-station-id"
          value={id}
          onChange={(e) => {
            setTouched(true);
            setStationId(e.target.value);
          }}
          maxLength={80}
          autoComplete="off"
          className="tm-mono"
        />
      </label>
      <p className="liten">{tr("Stationens id, som följer den till varje träff. Version 1 sparas i molnet direkt.")}</p>
      <button id="ny-station" type="submit" className="primar" disabled={busy || !ready}>
        {tr("Skapa och spara i molnet")}
      </button>
    </form>
  );
}

/** Dina stationer with its calls; a new state when a station is opened or made. */
export function DinaStationer({ state, onState, onRefresh, onBack }: {
  state: State; onState: (state: State, path?: string) => void; onRefresh: (state: State) => void; onBack: (() => void) | null;
}) {
  const [listed, setListed] = useState<CloudStations | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [remote, setRemote] = useState(false);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (creating) document.getElementById("ny-station-namn")?.focus();
  }, [creating]);
  const [lookup, setLookup] = useState(0);
  const revision = state.account?.revision;
  useEffect(() => {
    let active = true;
    setListed(null);
    void Promise.all([api.cloudStations(), api.state()]).then(
      ([stations, latest]) => {
        if (!active) return;
        onRefresh(latest);
        if (stations.instance && stations.instance !== latest.account?.instance) {
          setMessage(tr("Kontot eller stationen har ändrats. Hämta listan igen."));
          return;
        }
        setListed(stations);
      },
      (error: unknown) => {
        if (active) setMessage(error instanceof Error ? error.message : tr("Dina stationer gick inte att hämta."));
      },
    );
    return () => { active = false; };
  }, [lookup, onRefresh]);
  // Locking or changing accounts in another tab must cover the old station cards,
  // also when there is no station open (and thus no Kontorad polling for changes).
  useEffect(() => {
    if (!listed || busy) return;
    let active = true;
    const review = () => {
      if (document.hidden) return;
      void api.state().then(latest => {
        if (!active || (latest.account && latest.account.instance === listed.instance && !latest.locked)) return;
        active = false;
        setRemote(false);
        setCreating(false);
        setListed(null);
        setMessage(tr("Kontot eller stationen har ändrats. Hämta listan igen."));
        onRefresh(latest);
      }, () => undefined);
    };
    const timer = setInterval(review, 15_000);
    addEventListener("focus", review);
    return () => {
      active = false;
      clearInterval(timer);
      removeEventListener("focus", review);
    };
  }, [busy, listed, onRefresh]);
  const doing = async (work: () => Promise<State>, path = "/", replace = true) => {
    if (busy || !listed || (replace && !mayReplace(state))) return;
    setBusy(true);
    setMessage("");
    try {
      const next = await work();
      if (!replace && next.account?.instance !== listed.instance) {
        throw new Problem(tr("Den öppna stationen har ändrats. Granska den innan du fortsätter."), 412);
      }
      onState(next, path);
    } catch (error) {
      if (error instanceof Problem && error.status === 412) {
        setRemote(false);
        setLookup(n => n + 1);
      }
      setMessage(error instanceof Error ? error.message : tr("Det gick inte."));
    } finally {
      setBusy(false);
    }
  };
  const share = async (station: CloudStation) => {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      location.assign((await api.shareStation(station.station_id)).page);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr("Det gick inte."));
    } finally {
      setBusy(false);
    }
  };
  if (!listed && message) return (
    <div className="dina-stationer">
      <h1>{tr("Mina stationer")}</h1>
      <p className="fel" role="alert">{message}</p>
      <button type="button" onClick={() => { setMessage(""); setLookup(n => n + 1); }}>{tr("Hämta stationerna igen")}</button>
      {onBack ? <button type="button" onClick={onBack}>{tr("Tillbaka till stationen")}</button> : null}
    </div>
  );
  if (remote) {
    return (
      <>
        <FirstStartRemote cloud pinless onSetUp={(name, area, places) => doing(() => api.remoteSetUpInCloud(name, area, places, revision))} />
        {message ? <p role="alert" className="fel">{message}</p> : null}
        <button type="button" className="lank" disabled={busy} onClick={() => setRemote(false)}>
          {tr("Tillbaka till Dina stationer")}
        </button>
      </>
    );
  }
  return (
    <DinaStationerVy
      person={state.account?.person ?? ""}
      stations={listed ? (listed.stations ?? []) : message ? [] : null}
      instance={listed?.instance}
      currentLevel={state.station?.level}
      open={listed?.open ?? null}
      openName={state.station?.name ?? null}
      changed={!!state.account?.changed}
      drafts={draftNote(state.account)}
      busy={busy || !listed}
      message={message}
      sharedUnknown={listed?.shared_unknown}
      creating={creating}
      onCreate={() => setCreating(show => !show)}
      onLogout={() => void doing(async () => { await api.idLogOut(revision); return api.state(); })}
      onContinue={path => void doing(api.state, path, false)}
      onOpen={(station, path) => void doing(() => api.openStation(station.station_id, revision, station.version), path)}
      onShare={station => void share(station)}
      onNew={(name, stationId) => void doing(() => api.newStation(name, stationId, revision))}
      onRemote={() => setRemote(true)}
      onBack={onBack}
      helpUrl={state.help_url ? `${state.help_url}?${new URLSearchParams({ app: "tkl", sida: "/stationer", version: state.software })}` : null}
    />
  );
}

type RowProps = {
  state: State;
  saved: Saved | null;
  busy: boolean;
  message: string;
  onSave: (onTop: number | null) => void;
  onReadNew: () => void;
  onStations: () => void;
};

/** The account row over the pages (TKLMOLN-07): who is logged in, the version in Synk the
 * working copy builds on, Spara i molnet, and the choice when the cloud has a newer version.
 * Pure, for the tests. */
export function KontoradVy({ state, saved, busy, message, onSave, onReadNew, onStations }: RowProps) {
  const account = state.account;
  if (!account) return null;
  const current = saved?.revision && saved.revision !== account.revision ? null : saved;
  const behind = current?.behind ?? null;
  const drafts = draftNote(account);
  return (
    <div className="kontorad" aria-label={tr("Stationen i molnet")}>
      <div className="rad">
        <span>
          <b>{state.station?.name ?? tr("Stationen")}</b> <span className="liten">{drafts && !account.changed && account.base ? tr("version {0} i molnet · utkast här", account.base) : copySaid(account.base, !!account.changed)}</span>
        </span>
        <span className="tm-fyll" />
        <span className="liten">{account.person}</span>
        <button type="button" className="lank" disabled={busy} onClick={onStations}>
          {tr("Dina stationer")}
        </button>
        <button id="spara-i-molnet" type="button" className="primar" disabled={busy || (!account.changed && !!account.base)} onClick={() => onSave(null)}>
          {tr("Spara i molnet")}
        </button>
      </div>
      {drafts ? <p className="valet" role="status">{drafts}</p> : null}
      {current?.version ? (
        <p id="sparad" className="liten" role="status">
          {tr("Sparad som version {0} i molnet.", current.version)}
        </p>
      ) : null}
      {behind ? (
        <div className="varning valet" role="alert">
          <p>{current?.message ?? tr("Molnet har version {0}, som är nyare än den du arbetar i.", behind)}</p>
          <div className="knappar">
            <button id="las-in-den-nya" type="button" className="primar" disabled={busy} onClick={onReadNew}>
              {tr("Läs in den nya (version {0})", behind)}
            </button>
            <button id="spara-anda-ovanpa" type="button" disabled={busy} onClick={() => onSave(behind)}>
              {tr("Spara ändå ovanpå version {0}", behind)}
            </button>
          </div>
          <p className="liten">{tr("Läs in den nya tar bort ändringarna här. Spara ändå ovanpå gör stationen här till den som gäller, som en ny version efter den andra.")}</p>
        </div>
      ) : null}
      {message ? (
        <p className="fel" role="alert">
          {message}
        </p>
      ) : null}
    </div>
  );
}

/** How often the account row asks whether the working copy has changed: every page of Studio
 * changes it in its own way, and the row follows without each of them telling it. */
const FOLLOW_MS = 3000;

/** The account row with its calls. */
export function Kontorad({ state, onState, onOpened, onStations }: { state: State; onState: (state: State) => void; onOpened: (state: State) => void; onStations: () => void }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const changed = !!state.account?.changed;
  const base = state.account?.base ?? null;
  const revision = state.account?.revision;
  const ticket = useRef(0);
  useEffect(() => {
    if (busy) return;
    const look = () => {
      const current = ++ticket.current;
      void api.state().then(
        (next) => {
          if (current !== ticket.current) return;
          if (next.account?.revision !== revision || !!next.account?.changed !== changed ||
            (next.account?.base ?? null) !== base || next.unlocked !== state.unlocked) onState(next);
        },
        () => undefined,
      );
    };
    const every = setInterval(look, FOLLOW_MS);
    addEventListener("focus", look);
    return () => {
      clearInterval(every);
      ticket.current++;
      removeEventListener("focus", look);
    };
  }, [changed, base, revision, state.unlocked, onState, busy]);
  const failed = async (error: unknown, fallback: string) => {
    setMessage(error instanceof Error ? error.message : fallback);
    if (error instanceof Problem && error.status === 412) {
      setSaved(null);
      const latest = await api.state().catch(() => null);
      if (latest) onState(latest);
    }
  };
  const save = async (onTop: number | null) => {
    ticket.current++;
    setBusy(true);
    setMessage("");
    try {
      const result = await api.saveInCloud(onTop, revision);
      const next = await api.state();
      setSaved(result);
      if (result.revision && result.revision !== next.account?.revision) {
        setMessage(tr("Arbetskopian har ändrats. Granska den öppna stationen."));
      }
      onState(next);
    } catch (error) {
      await failed(error, tr("Det gick inte att spara i molnet."));
    } finally {
      setBusy(false);
    }
  };
  const readNew = async () => {
    const id = state.station?.station_id;
    if (!id || (draftNote(state.account) && !mayReplace(state))) return;
    ticket.current++;
    setBusy(true);
    setMessage("");
    try {
      onOpened(await api.openStation(id, revision, saved?.behind));
    } catch (error) {
      await failed(error, tr("Det gick inte att läsa in den nya."));
    } finally {
      setBusy(false);
    }
  };
  return <KontoradVy state={state} saved={saved} busy={busy} message={message} onSave={(onTop) => void save(onTop)} onReadNew={() => void readNew()} onStations={onStations} />;
}
