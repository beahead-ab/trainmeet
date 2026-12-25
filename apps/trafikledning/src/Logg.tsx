import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, hub, Problem, type ArchivedLog, type ArchivedRun, type Client, type ClockControl, type DriftEvent, type Now, type Package, type Refusal, type TellurianLogEntry } from "./api";
import { logFile, logTime, shown } from "./drift";
import { emptyOptions, numbered, optionsFor, remember } from "./logOptions";
import { canUndo, entries, exportText, groups, readLog, selectEntries, type Group, type Journal, type LogEntry } from "./logEntries";
import { Chip, Chips, LoginFirst } from "./ui";
import "./logg.css";
import { LANGUAGE, LOCALE, t } from "./i18n";

/** Hand the browser a file to save. */
function save(name: string, type: string, text: BlobPart) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type LogRows = { kind: "events"; events: DriftEvent[] } | { kind: "refusals"; refusals: Refusal[] };

export type LoggProps = {
  admin: boolean;
  allowArchive?: boolean;
  onArchive?: (reading: boolean) => void;
  onDenied?: (exporting: boolean) => void;
  now: Now | null;
  /** The package Drift goes by, for the words of the driftändringar. */
  pkg?: Package | null;
  clients: Client[];
  navigate: (href: string) => void;
  onClock?: (control: ClockControl) => void;
  /** For tests: the rows to show, without asking the hub. */
  rows?: LogRows;
  /** For tests: what Tellurian changed, without asking the hub. */
  tellurian?: TellurianLogEntry[];
};


const pageSize = 13;
const categories = Object.keys(groups) as Group[];

type History = { saved: ArchivedLog; lost: () => void };
function savedRows(log: ArchivedLog): Journal {
  return { run: log.run.key, events: log.events.filter(shown), refusals: log.refusals };
}
async function earlier(history: History, place: string | null, number: string | null) {
  const { run } = history.saved;
  const result = await api.archive(run.key, place, number);
  if (result.run.key !== run.key || result.context.meet_id !== run.meet_id || result.context.version !== run.version) {
    throw new Problem(t("Körningen har ändrats."), 409);
  }
  return savedRows(result);
}

type Snapshot = { data: Journal | null; status: "loading" | "live" | "offline" | "sample" };

function inaccessible(error: unknown): error is Problem {
  return error instanceof Problem && [401, 403, 409].includes(error.status);
}

/** Read the two streams together. Only the latest successful read is live. A stalled request
 * times out, and a late response from an old filter can never replace the new result. */
function useLog(place: string | null, train: string | null, observe: ResultsProps["observe"], blocked: boolean, given?: LogRows, history?: History, expectedRun?: string | null) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ data: null, status: blocked ? "offline" : "loading" });
  // Resetting the filters after a denial remounts this result. Don't immediately
  // replace the error with a request for the entire (unfiltered) log.
  const retry = useRef(blocked);
  const previous = useRef<Journal | undefined>(undefined);
  const generation = useRef(0);
  const [busy, setBusy] = useState(false);
  // Reads and downloads share the same lifetime. A reply started before the
  // network changed cannot confirm contact or authorize saving a file.
  const interrupt = useCallback((denied?: Problem, exporting = false) => {
    generation.current++;
    setBusy(false);
    if (history) return history.lost();
    if (denied) {
      previous.current = undefined;
      observe(null, false, denied, exporting);
    }
    setSnapshot(prev => ({data: denied ? null : prev.data, status:"offline"}));
  }, [history, observe]);
  useEffect(() => {
    if (given) return;
    // A new expectedRun cancels downloads started before Nu replied.
    setBusy(false);
    let active = true;
    function offline() { interrupt(); }
    window.addEventListener("offline", offline);
    function stop() {
      active = false;
      generation.current++;
      window.removeEventListener("offline", offline);
    }
    if (history) {
      const read = place || train ? earlier(history, place, train) : Promise.resolve(savedRows(history.saved));
      void read.then(data => {
        if (!active) return;
        observe(data, !!(place || train));
        setSnapshot({data, status:"live"});
      }, () => { if (active) history.lost(); });
      return stop;
    }
    let timer: number;
    let deadline: number;
    async function read() {
      const start = generation.current;
      const timeout = new Promise<never>((_, reject) => {
        deadline = window.setTimeout(() => reject(new Error("timeout")), 10000);
      });
      try {
        const data = await Promise.race([readLog(place, train, previous.current, expectedRun), timeout]);
        if (active && start === generation.current) {
          if (previous.current && previous.current.run !== data.run) {
            generation.current++;
            setBusy(false);
          }
          if (data !== previous.current) observe(data, !!(place || train));
          previous.current = data;
          setSnapshot(prev => prev.status === "live" && data === prev.data ? prev : { data, status: "live" });
        }
      } catch (error) {
        if (active && inaccessible(error)) interrupt(error);
        else if (active && start === generation.current) interrupt();
      } finally {
        window.clearTimeout(deadline);
        if (active) timer = window.setTimeout(read, 5000);
      }
    }
    // A Pi can still be reachable over the local network without internet.
    // Only a new pair of successful reads restores Live.
    if (retry.current) timer = window.setTimeout(read, 5000);
    else void read();
    return () => {
      stop();
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    };
  }, [place, train, given, observe, history, interrupt, expectedRun]);
  const state: Snapshot = given ? { status: "sample", data: { events: given.kind === "events" ? given.events : [], refusals: given.kind === "refusals" ? given.refusals : [] } } : snapshot;
  return { ...state, generation, interrupt, busy, setBusy };
}

export function LoggPage(props: LoggProps) {
  if (props.allowArchive) return <RunPicker {...props} />;
  if (!props.admin) return <LoginFirst navigate={props.navigate} />;
  return <CurrentLog {...props} />;
}

function CurrentLog(props: LoggProps) {
  // The journal and Nu load independently. The first Nu reply confirms a
  // search already in progress unless the journal identified another run.
  const now = props.now?.run_key ?? props.now?.meet_id ?? "";
  const [view, setView] = useState({ now, journal: "", key: 0 });
  const onJournal = useCallback((journal: string) => {
    setView(v => v.now || v.journal === journal ? v : { ...v, journal });
  }, []);
  if (view.now !== now) {
    // A restart, loss of the current run or an unverified match drops rows,
    // filters and pending exports together, before rendering the new run.
    const same = !view.now && (!view.journal || view.journal === props.now?.run_key);
    setView({ now, journal: "", key: same ? view.key : view.key + 1 });
  }
  return <Logg key={view.key} {...props} onJournal={onJournal} />;
}

const runDate = {
  sv: new Intl.DateTimeFormat("sv-SE", {dateStyle:"short", timeStyle:"medium"}),
  en: new Intl.DateTimeFormat("en-GB", {dateStyle:"short", timeStyle:"medium"}),
};
function RunPicker(props: LoggProps) {
  const [choices, setChoices] = useState<ArchivedRun[] | null>(null);
  const [key, setKey] = useState("");
  const [history, setHistory] = useState<History | undefined>();
  const [problem, setProblem] = useState("");
  const onArchive = props.onArchive;
  useLayoutEffect(() => {
    onArchive?.(!!key || !!problem || !props.admin);
    return () => onArchive?.(false);
  }, [key, problem, props.admin, onArchive]);
  const lost = useCallback(() => {
    setHistory(undefined);
    setKey("");
    setChoices([]);
    setProblem(t("Den sparade loggen är inte längre tillgänglig. Kontrollera anslutningen och din roll på träffen."));
  }, []);
  useEffect(() => {
    let active = true;
    let timer: number;
    // Re-check the organizer's access without downloading an entire older run.
    async function refresh() {
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error("timeout")), 10000);
        });
        const list = await Promise.race([api.archives(), timeout]);
        if (!active) return;
        if (key && !list.some(row => row.key === key)) return lost();
        setChoices(list);
      } catch {
        if (active) lost();
      } finally {
        window.clearTimeout(timer);
        if (active) timer = window.setTimeout(refresh, key ? 5000 : 30000);
      }
    }
    void refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [key, lost, props.now?.meet_id, props.now?.run_key]);
  useEffect(() => {
    if (!key) return;
    let active = true;
    void api.archive(key).then(saved => {
      if (!active) return;
      if (saved.run.key !== key || saved.run.meet_id !== saved.context.meet_id ||
          saved.run.version !== saved.context.version) return lost();
      setHistory({saved, lost});
    }, () => { if (active) lost(); });
    return () => { active = false; };
  }, [key, lost]);
  return <>
    {!!choices?.length && <div className="log-archive">
      <label>{t("Körning")}
        <select value={key} onChange={(e) => {
          setHistory(undefined); setProblem(""); setKey(e.target.value);
        }}>
          <option value="">{props.admin ? t("Pågående träff") : t("Välj en avslutad körning")}</option>
          {choices.map(run => <option key={run.key} value={run.key}>
            {run.name} · {runDate[LANGUAGE].format(new Date(run.started))} · v{run.version}
          </option>)}
        </select>
      </label>
      {history && <strong>{t("{name} · version {version} · avslutad", { name: history.saved.run.name, version: history.saved.run.version })}</strong>}
    </div>}
    {problem && <p role="alert">{problem} {props.admin &&
      <button type="button" onClick={() => setProblem("")}>{t("Visa pågående träff")}</button>}</p>}
    {problem ? null : key ? history ? <Logg key={key} admin={false} now={history.saved.context} clients={[]}
      navigate={props.navigate} archive={history} /> : <p role="status">{t("Hämtar loggen …")}</p>
      : props.admin ? <CurrentLog {...props} /> :
        <p>{choices === null ? t("Hämtar körningar …") : choices.length ?
          t("Välj en körning för att läsa loggen eller hämta en fil.") :
          t("Du har inga avslutade körningar att visa. Loggen är tillgänglig för träffens arrangör och administratör.")}</p>}
  </>;
}

function Logg(props: LoggProps & {archive?: History; onJournal?: (run: string) => void}) {
  const { now, tellurian, onDenied, onJournal } = props;
  const [place, setPlace] = useState("");
  const [number, setNumber] = useState("");
  const [history, setHistory] = useState(emptyOptions);
  const { numbers, places } = optionsFor(now, history);
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState<Group>("all");
  const [limit, setLimit] = useState(pageSize);
  const run = useRef<string | undefined>(undefined);
  const [accessError, setAccessError] = useState("");
  const observe = useCallback<ResultsProps["observe"]>((data, filtered, problem, exporting = false) => {
    setAccessError(problem?.message ?? "");
    if (problem && (problem.status === 401 || problem.status === 403)) onDenied?.(exporting);
    if (run.current && run.current !== data?.run) {
      setPlace("");
      setNumber("");
      setSearch("");
      setGroup("all");
      setLimit(pageSize);
    }
    if (data?.run) onJournal?.(data.run);
    run.current = data?.run;
    setHistory((prev) => data ? remember(prev, data, filtered) : emptyOptions);
  }, [onDenied, onJournal]);
  return (
    <>
      <h1 className="log-title">{t("Logg")}</h1>
      {accessError && <p role="alert">{accessError}</p>}
      <div className="log-filters">
        <div className="log-search">
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="8" cy="8" r="5.5" />
            <path d="M12 12 18 18" />
          </svg>
          <input type="search" aria-label={t("Sök i loggen")} placeholder={t("Tågnummer, driftplats eller text")} value={search}
            onChange={(e) => { setSearch(e.target.value); setLimit(pageSize); }} />
        </div>
        <label>{t("Driftplats")}
          <span aria-hidden="true" className="log-value">{places.get(place) ?? (place || t("Alla"))}</span>
          <select aria-label={t("Driftplats")} value={place} onChange={(e) => { setPlace(e.target.value); setLimit(pageSize); }}>
            <option value="">{t("Alla")}</option>
            {[...places].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label>{t("Tåg")}
          <span aria-hidden="true" className="log-value">{number || t("Alla")}</span>
          <select aria-label={t("Tåg")} id="log-train" value={number} onChange={(e) => { setNumber(e.target.value); setLimit(pageSize); }}>
            <option value="">{t("Alla")}</option>
            {numbers.map((n) => <option key={n}>{n}</option>)}
          </select>
        </label>
      </div>
      <LogResults key={JSON.stringify([place, number])} {...props} place={place || null} train={number || null}
        observe={observe} blocked={!!accessError} station={places.get(place) ?? place}
        search={search} group={group} choose={(next) => { setGroup(next); setLimit(pageSize); }}
        limit={limit} more={() => setLimit(limit + pageSize)} />
      {now?.tellurian && <TellurianLog key={now.run_key} run={now.run_key} entries={tellurian} />}
    </>
  );
}

type ResultsProps = LoggProps & {
  archive?: History;
  blocked: boolean;
  observe: (data: Journal | null, filtered: boolean, problem?: Problem, exporting?: boolean) => void;
  station: string;
  place: string | null; train: string | null; search: string; group: Group;
  choose: (group: Group) => void; limit: number; more: () => void;
};

function LogResults({ now, pkg = null, clients, place, train, observe, blocked, station, search, group, choose, limit, more, onClock, rows, archive }: ResultsProps) {
  const { data, status, generation, interrupt, busy, setBusy } = useLog(place, train, observe, blocked, rows, archive, now?.run_key);
  const { selected, counts } = selectEntries(data ? numbered(entries(data, now, clients, pkg), train) : [], search, group);
  const visible = selected.slice(0, limit);
  const filtered = !!(search.trim() || place || train || group !== "all");
  const live = status === "live";
  const [problem, setProblem] = useState("");
  function download(format: "csv" | "json", list = selected, whole = false) {
    const kind = list.every((r) => r.refusal) ? "nekade" : "logg";
    const file = (whole ? "hela-" : "") + logFile(now, kind, format);
    save(file, format === "csv" ? "text/csv;charset=utf-8" : "application/json", exportText(list, format, now, clients, pkg));
  }
  async function complete(format: "csv" | "json" | "pdf", selection = false) {
    if (busy || !live || !data?.run || (format === "pdf" && !place)) return;
    const start = generation.current;
    const current = () => generation.current === start;
    setBusy(true);
    setProblem("");
    try {
      async function read(p: string | null, n: string | null) {
        let deadline: number | undefined;
        try {
          const timeout = new Promise<never>((_, reject) => {
            deadline = window.setTimeout(() => reject(new Error("timeout")), 10000);
          });
          return await Promise.race([archive ? earlier(archive, p, n) : readLog(p, n, undefined, now?.run_key), timeout]);
        } catch (error) {
          if (current() && !inaccessible(error)) {
            interrupt();
            setProblem(t("Exporten avbröts. Försök igen när Hubben svarar."));
          }
          throw error;
        } finally {
          window.clearTimeout(deadline);
        }
      }
      const journal = await read(selection || format === "pdf" ? place : null, selection ? train : null);
      if (!current()) return;
      if (journal.run !== data.run || (now && journal.events.some((event) => event.meet_id !== now.meet_id))) throw new Problem(t("Träffen har bytts. Läs om loggen."), 409);
      const all = entries(journal, now, clients, pkg);
      const list = selection ? selectEntries(numbered(all, train), search, group).selected : all;
      if (!list.length) throw new Error(t("Det finns inga rader att exportera."));
      if (format === "pdf" && place) {
        const { stationPdf } = await import("./stationPdf");
        const pdf = await stationPdf(list, place, station, now?.name ?? t("Träffen"));
        if (!current()) return;
        const check = await read(place, null);
        if (!current()) return;
        if (check.run !== data.run) throw new Problem(t("Körningen har bytts. Läs om loggen."), 409);
        save(logFile(now, "logg", "csv").replace(/\.csv$/, "-" + place + ".pdf"), "application/pdf", new Uint8Array(pdf));
      } else if (format !== "pdf") {
        download(format, list, !selection);
      }
    } catch (error) {
      if (!current()) return;
      if (inaccessible(error)) return interrupt(error, true);
      if (archive && error instanceof Problem) return archive.lost();
      setProblem(error instanceof Error ? error.message : t("Exporten misslyckades."));
    } finally {
      if (current()) setBusy(false);
    }
  }
  return (
    <>
      <div className="log-status">
        <span role="status" className={archive ? "archived" : status}>{({ live: archive ? t("Arkiv") : "Live", loading: t("Hämtar …"), offline: t("Kontakt saknas"), sample: t("Exempel") })[status]}</span>
        <a className="log-export" href="#log-export" onClick={(event) => { event.preventDefault(); document.getElementById("log-export")?.focus(); }}>{t("Exportera")}</a>
      </div>
      {status === "offline" && <p role="alert">{t("Loggen kunde inte uppdateras.")} {data && t("Visar senast hämtade uppgifter. ")}{t("Försöker igen …")}</p>}
      <Chips label={t("Händelseslag")}>
        {categories.map((key) => <Chip key={key} label={groups[key]} pressed={group === key} count={data ? counts[key] : undefined} onClick={() => choose(key)} />)}
      </Chips>
      {train && <p className="liten">{t("Avvisade kommandon utan känt tåg visas när alla tåg är valda.")}</p>}
      <div className="log-panels">
        <section className="log-list" aria-labelledby="log-heading">
          <header><h2 id="log-heading">{t("Händelser")}</h2>
            <span>{data && selected.length.toLocaleString(LOCALE) + " · "}{t("nyast först · speltid och verklig tid")}</span>
          </header>
          <div className="log-scroll">
            <table aria-labelledby="log-heading">
              <thead><tr>{[t("Speltid"), t("Verklig"), t("Driftplats"), t("Tåg"), t("Slag"), t("Vad hände"), t("Vem")].map((name) => <th key={name} scope="col">{name}</th>)}</tr></thead>
              <tbody id="log">
                {visible.map((row, i) => <EventRow key={row.event?.seq ?? "r-" + i} row={row}
                  undo={!archive && live && canUndo(now, row.event) ? onClock : undefined} />)}
                {!visible.length && <tr><td className="tom" colSpan={7}>
                  {!data ? (status === "offline" ? t("Loggen är inte tillgänglig.") : t("Hämtar loggen …")) : filtered ? t("Inga händelser matchar filtren.") : t("Inget har hänt här än.")}
                </td></tr>}
              </tbody>
            </table>
          </div>
          {data && <footer><span>{t("Visar {visible} av {v}", { visible: visible.length, v: selected.length.toLocaleString(LOCALE) })}</span>
            {visible.length < selected.length && <button type="button" onClick={more}>{t("Visa fler")}</button>}
          </footer>}
        </section>
        <aside>
          <h2>{t("Om loggen")}</h2>
          <p>{t("Här ser du vad som hänt i träffen. Loggen läses in igen vid omstart.")}</p>
          <ul>
            <li>{t("Speltiden följer träffens klocka. Verklig tid visas i din tidszon.")}</li>
            <li>{archive ? t("Du kan läsa och exportera den avslutade körningen. Trafiken påverkas inte.") : t("Tidshopp ändrar aldrig ordningen i loggen. Du kan ångra det senaste hoppet när Hubben leder träffen.")}</li>
            <li>{t("När klockan går påminner Drift om en obesvarad begäran var tredje minut i verklig tid.")}</li>
            <li>{t("På en automatisk slutstation kan automatiken ställa undan tåget. När det sista tåget har flyttats frigörs spåret.")}</li>
            <li>{t("Avvisade kommandon visas med skälet. De ändrar inget i trafiken. Tåget visas när kommandot säkert gällde ett visst tåg, annars ett streck.")}</li>
            {!archive && <li>{t("Efter träffen kan arrangören öppna och exportera den avslutade körningen.")}</li>}
          </ul>
          <h2 id="log-export" tabIndex={-1}>Export</h2>
          <details>
            <summary>{t("CSV och JSON för hela träffen")}</summary>
            <p>{t("Alla händelser och avvisade kommandon, utan filter. Äldst först.")}</p>
            <button type="button" disabled={busy || !live} onClick={() => void complete("csv")}>{t("Hela träffen som CSV")}</button>
            <button type="button" disabled={busy || !live} onClick={() => void complete("json")}>{t("Hela träffen som JSON")}</button>
          </details>
          <details>
            <summary>{t("PDF per driftplats")}</summary>
            <p>{place ? t("Bara poster registrerade på ") + station + t(", oavsett övriga filter.") : t("Välj en driftplats ovanför loggen.")}</p>
            <button type="button" disabled={busy || !live || !place} onClick={() => void complete("pdf")}>{t("Hämta PDF")}</button>
          </details>
          {busy && <p role="status">{t("Skapar fil …")}</p>}
          {problem && <p role="alert">{problem}</p>}
          <details>
            <summary>{t("Exportera urvalet")}</summary>
            <p>{t("Alla rader som matchar filtren, även de som ännu inte visas. Äldst först.")}</p>
            <button id="export-csv" type="button" disabled={busy || !live || !selected.length} onClick={() => void complete("csv", true)}>{t("Exportera CSV")}</button>
            <button id="export-json" type="button" disabled={busy || !live || !selected.length} onClick={() => void complete("json", true)}>{t("Exportera JSON")}</button>
          </details>
        </aside>
      </div>
    </>
  );
}

function EventRow({ row, undo }: { row: LogEntry; undo?: LoggProps["onClock"] }) {
  const { event, refusal, place, train, group, label, detail, who, wall } = row;
  const raw = event ?? refusal;
  return (
    <tr>
      <td>{logTime(raw)}</td>
      <td><time dateTime={raw.wall_time} title={raw.wall_time}>{wall}</time></td>
      <td>{place || "–"}</td>
      <td>{train || "–"}</td>
      <td><span className={"log-kind " + group} data-kind={event?.kind}>{label}</span></td>
      <td>{detail}</td>
      <td>{who}{event && undo && <button type="button" onClick={() => undo({ action: "undo_jump", jump: event.seq, speed: null, time: null, game_day: null })}>{t("Ångra")}</button>}</td>
    </tr>
  );
}

/** Tellurian Dispatch i skugga (IMPORT-34): what Tellurian changed, beside Drift's own log and
 * never in it. Read again every five seconds. */
export function TellurianLog({ entries: given, run }: { entries?: TellurianLogEntry[]; run?: string | null }) {
  const [entries, setEntries] = useState<TellurianLogEntry[]>(given ?? []);
  useEffect(() => {
    if (given) return;
    let live = true;
    let reading = 0;
    const read = async () => {
      const current = ++reading;
      try {
        const found = await hub.tellurianLog(run);
        if (live && current === reading) setEntries(found);
      } catch (error) {
        if (live && current === reading && error instanceof Problem && [401, 403, 412].includes(error.status)) {
          setEntries([]);
        }
      }
    };
    read();
    const timer = window.setInterval(read, 5000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [given, run]);
  return (
    <section id="tellurian-logg" aria-labelledby="tellurian-logg-rubrik">
      <h2 id="tellurian-logg-rubrik">{t("Annan trafikledning i skugga")}</h2>
      <p className="liten">{t("Ändringar i den andra trafikledningen, nyast först. Inget av det påverkar Drift.")}</p>
      <div className="ram">
        <table className="tabell">
          <thead>
            <tr>
              <th>{t("Tid")}</th>
              <th>{t("Annan trafikledning")}</th>
            </tr>
          </thead>
          <tbody>
            {entries.length ? (
              entries.map((entry, index) => (
                <tr key={index} className={entry.differs ? "skiljer" : undefined}>
                  <td>{entry.clock ?? new Date(entry.at).toLocaleTimeString(LOCALE)}</td>
                  <td>{entry.text}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={2} className="liten">
                  {t("Inget har ändrats i den andra trafikledningen än.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
