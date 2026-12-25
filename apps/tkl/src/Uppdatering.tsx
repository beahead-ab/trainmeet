import { tr } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { api, Problem, type Program } from "./api";

export function inProgress(status: Program | null) {
  return !!status && ["requested", "installing", "testing"].includes(status.state);
}

export function newer(status: Program | null) {
  return !!(status && status.installation === "managed" && status.latest && status.build &&
    status.build !== status.latest && !inProgress(status));
}

// Bound both the response and its body. A lost reply to a POST does not
// mean the launcher stopped. Only read the status afterwards (TKL15).
async function programRequest(change?: { build: string; latest: string }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const result = await (change ? api.updateProgram(change, controller.signal) : api.program(controller.signal));
    if (controller.signal.aborted || !result?.version || typeof result.connected !== "boolean" ||
        !["manual", "managed", "cloud"].includes(result.installation) ||
        !["idle", "requested", "installing", "testing", "done", "failed"].includes(result.state)) {
      throw new Problem(tr("Kunde inte läsa programversionen."), 0);
    }
    return result;
  } finally {
    clearTimeout(timeout);
  }
}

export function useProgram(enabled: boolean, connected: boolean, visible: boolean) {
  const [status, setStatus] = useState<Program | null>(null);
  const [error, setError] = useState("");
  const [refusal, setRefusal] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [locked, setLocked] = useState(false);
  const firstBuild = useRef<string | null>(null);
  const [changed, setChanged] = useState(false);
  const posting = useRef(false);
  const [sending, setSending] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const busy = inProgress(status);
  useEffect(() => {
    if (!enabled || sending) return;
    const id = ++generation.current;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const info = await programRequest();
        if (generation.current !== id) return;
        firstBuild.current ??= info.build;
        const replaced = !!info.build && firstBuild.current !== info.build;
        setChanged(replaced);
        if (inProgress(info) || info.state === "failed" || (info.state === "done" && replaced)) {
          setUncertain(false);
          if (inProgress(info)) setRefusal("");
        }
        setStatus(info);
        setError("");
        setLocked(false);
      } catch (reason) {
        if (generation.current !== id) return;
        setLocked(reason instanceof Problem && reason.status === 401);
        setError(busy ? tr("Väntar på att TKL ska starta igen …") : tr("Kunde inte läsa programversionen."));
      }
      timer = setTimeout(read, busy ? 1500 : visible ? 15000 : 300000);
    }
    void read();
    return () => { ++generation.current; clearTimeout(timer); };
  }, [enabled, connected, visible, sending, retry, busy]);

  async function install() {
    if (!enabled || !newer(status) || posting.current || sending || error || refusal || uncertain ||
        status?.connected || connected || !status?.build || !status.latest) return;
    posting.current = true;
    ++generation.current;
    setSending(true);
    setError("");
    setRefusal("");
    try {
      const queued = await programRequest({ build: status.build, latest: status.latest });
      setStatus(queued);
    } catch (reason) {
      if (reason instanceof Problem && reason.status >= 400 && reason.status < 500) setRefusal(reason.message);
      else setUncertain(true);
    } finally {
      posting.current = false;
      setSending(false);
    }
  }
  const alert = locked ? tr("Lås upp TKL igen för att kontrollera versionen.") :
    error || refusal || (uncertain ? tr("TKL har inte bekräftat uppdateringen. Läs om versionen innan du försöker igen.") : "");
  return { status, error: alert, locked, sending, install, changed, refresh: () => {
    setRefusal("");
    setUncertain(false);
    setStatus(null);
    setRetry(n => n + 1);
  } };
}

export type ProgramInfo = ReturnType<typeof useProgram>;

export function Uppdatering({ info, connected }: { info: ProgramInfo; connected: boolean }) {
  const { status, sending, error } = info;
  const busy = sending || inProgress(status);
  const blocked = connected || status?.connected;
  const manual = status?.installation === "manual";
  const change = newer(status);
  const current = !!status?.latest && status.build === status.latest;
  const failed = status?.state === "failed";
  const heading = busy ? tr("TKL uppdateras") : failed ? tr("Uppdateringen avbröts") : change ? tr("Ny version finns") :
    manual ? tr("Lokal installation") : current ? tr("Du har den senaste versionen") : tr("Programversion");
  const reload = info.locked || (status?.state === "done" && info.changed);
  const note = status?.message;
  return (
    <section className="program" aria-labelledby="programtitel">
      <header>
        <p className="overrad">{tr("Inställningar · Den här datorn")}</p>
        <h2 id="programtitel">{tr("Uppdatering")}</h2>
        <p>{tr("Gäller den här datorn. Ingenting uppdateras av sig självt.")}</p>
      </header>
      <div className="programkort">
        <section className="ruta program-version">
          <div className="program-rubrik">
            <h3>{heading}</h3>
            {change && !failed ? <span className="program-ny">{tr("Nytt bygge")}</span> : null}
          </div>
          {status ? (
            <dl>
              <div>
                <dt>{tr("Du kör")}</dt>
                <dd className="tm-mono">{status.version}</dd>
                {status.build ? <dd className="tm-mono">{status.build}</dd> : null}
              </div>
              <div>
                <dt>{tr("Tillgängligt bygge")}</dt>
                <dd className={status.latest ? "tm-mono" : ""}>{status.latest ?? (blocked ? tr("Kontrolleras efter träffen") : tr("Okänt"))}</dd>
              </div>
              <div>
                <dt>{tr("Programmet")}</dt>
                <dd>{manual ? tr("Du sköter uppdateringen själv.") : busy ? tr("Uppdatering pågår.") :
                  blocked ? tr("Uppdatering spärrad under träffen.") : failed ? tr("Kontrollera bygget som körs innan du försöker igen.") :
                  current ? tr("Samma bygge är installerat.") : change ? tr("Du kan uppdatera när stationen är ledig.") : tr("TKL söker efter ett nytt bygge när datorn har internet.")}</dd>
              </div>
            </dl>
          ) : !error ? <p role="status">{tr("Läser versionen …")}</p> : null}
          {note ? <p role="status" className={failed ? "fel" : ""}>{note}</p> : null}
          {error ? <p role="alert">{error}</p> : null}
          {manual ? (
            <p>{tr("Starta en lokal källkodsinstallation på Linux eller Mac med")} <code>uv run python -m tkl --uppdateringar</code>{tr(". Kör du TKL i en egen container, byt bild och behåll stationens datamapp.")}</p>
          ) : null}
          <div className="program-val">
            {!manual ? (
              <button type="button" className="primar" disabled={busy || blocked || !change || !!error || reload}
                onClick={() => void info.install()} aria-describedby="program-villkor">
                {busy ? tr("Uppdaterar …") : tr("Uppdatera nu")}
              </button>
            ) : null}
            {reload ? (
              <button type="button" onClick={() => location.reload()}>{info.locked ? tr("Till inloggningen") : tr("Läs in den nya versionen")}</button>
            ) : !sending && (error || (!busy && status && !status.latest && !blocked)) ? (
              <button type="button" onClick={info.refresh}>{tr("Läs om")}</button>
            ) : null}
            {!manual ? <p>{tr("TKL startar om. Stationen, PIN-koden och skärmarna finns kvar efter omstart.")}</p> : null}
          </div>
        </section>
        <div className="program-hjalp">
          <section className="ruta">
            <div className="program-rubrik">
              <h3>{tr("Under en träff")}</h3>
              {blocked ? <span className="program-ny">{tr("Spärrad")}</span> : null}
            </div>
            <p role="status" id="program-villkor">{blocked ? tr("Koppla från träffen innan du uppdaterar TKL.") : tr("TKL går inte att uppdatera medan stationen är ansluten till en träff.")}</p>
            <p className="program-sparr">{blocked ? tr("Avsluta först arbetet med trafiken. Öppna sedan Anslutning och koppla från träffen.") :
              tr("Även en anslutning som väntar på godkännande spärrar uppdateringen. TKL kontrollerar anslutningen igen när du trycker på knappen.")}</p>
          </section>
          <section className="ruta">
            <h3>{tr("Så går det till")}</h3>
            <ol>
              <li>{tr("TKL söker efter ett nytt bygge när datorn har internet.")}</li>
              {manual ? <li>{tr("Följ instruktionen för din installation.")}</li> : <li>{tr("Välj")} <strong>{tr("Uppdatera nu")}</strong> {tr("mellan två träffar.")}</li>}
              {manual ? <li>{tr("Kontrollera versionen efter omstart.")}</li> :
                <li>{tr("Om det nya programmet inte svarar startar den förra versionen igen.")}</li>}
            </ol>
          </section>
        </div>
      </div>
      <p className="program-fot">{tr("Stationens versioner i Studio påverkas inte av programuppdateringen.")}</p>
    </section>
  );
}
