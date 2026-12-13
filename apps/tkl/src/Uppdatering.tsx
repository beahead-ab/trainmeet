import { useEffect, useRef, useState } from "react";
import { api, type Program } from "./api";

export function inProgress(status: Program | null) {
  return !!status && ["requested", "installing", "testing"].includes(status.state);
}

export function newer(status: Program | null) {
  return !!(status && status.installation === "managed" && status.latest && status.build &&
    status.build !== status.latest && !inProgress(status));
}

export function useProgram(enabled: boolean, connected: boolean, visible: boolean) {
  const [status, setStatus] = useState<Program | null>(null);
  const [error, setError] = useState("");
  const [refusal, setRefusal] = useState("");
  const [oldBuild, setOldBuild] = useState<string | null>(null);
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
        const info = await api.program();
        if (generation.current !== id) return;
        setStatus(info);
        setError("");
      } catch {
        if (generation.current !== id) return;
        setError(busy ? "Väntar på att TKL ska starta igen …" : "Kunde inte läsa programversionen.");
      }
      timer = setTimeout(read, busy ? 1500 : visible ? 15000 : 300000);
    }
    void read();
    return () => { ++generation.current; clearTimeout(timer); };
  }, [enabled, connected, visible, sending, retry, busy]);

  async function install() {
    if (!enabled || !newer(status) || sending || status?.connected || connected || !status?.build || !status.latest) return;
    ++generation.current;
    setSending(true);
    setError("");
    setRefusal("");
    try {
      const queued = await api.updateProgram({ build: status.build, latest: status.latest });
      setOldBuild(status.build);
      setStatus(queued);
    } catch (reason) {
      setRefusal(reason instanceof Error ? reason.message : "Uppdateringen kunde inte starta.");
    } finally {
      setSending(false);
    }
  }
  return { status, error: refusal || error, sending, install, changed: oldBuild && oldBuild !== status?.build,
    refresh: () => { setRefusal(""); setRetry(n => n + 1); } };
}

export type ProgramInfo = ReturnType<typeof useProgram>;

export function Uppdatering({ info, connected }: { info: ProgramInfo; connected: boolean }) {
  const { status, sending, error } = info;
  const busy = sending || inProgress(status);
  const blocked = connected || status?.connected;
  const manual = status?.installation === "manual";
  const change = newer(status);
  const heading = busy ? "TKL uppdateras" : change ? "Ny version finns" :
    manual ? "Lokal installation" : status?.latest ? "Du har den senaste versionen" : "Programversion";
  return (
    <div className="program">
      <p className="liten">Inställningar · Den här datorn</p>
      <h2>Uppdatering</h2>
      <p>Gäller den här stationens TKL. Ingenting uppdateras av sig självt.</p>
      <div className="programkort">
        <section className="ruta">
          <h3>{heading}</h3>
          {status ? (
            <dl>
              <div><dt>Du kör</dt><dd className="tm-mono">{status.version}{status.build && " · " + status.build}</dd></div>
              <div><dt>Tillgängligt bygge</dt><dd className="tm-mono">{status.latest ?? (blocked ? "Kontrolleras efter träffen" : "Okänt")}</dd></div>
            </dl>
          ) : !error ? <p role="status">Läser versionen …</p> : null}
          {status?.message ? <p role="status" className={status.state === "failed" ? "fel" : ""}>{status.message}</p> : null}
          {error ? <p role="alert">{error}</p> : null}
          {manual ? (
            <p>Starta en lokal källkodsinstallation på Linux eller Mac med <code>uv run python -m tkl --uppdateringar</code>. Kör du TKL i en egen container, byt bild och behåll stationens datamapp.</p>
          ) : (
            <button type="button" className="primar" disabled={busy || blocked || !change || !!error} onClick={() => void info.install()}>
              {busy ? "Uppdaterar …" : "Uppdatera nu"}
            </button>
          )}
          {!busy && (!status?.latest || error) && !blocked ? <button type="button" onClick={info.refresh}>Läs om</button> : null}
          {status?.state === "done" && info.changed && <button type="button" onClick={() => location.reload()}>Läs in den nya versionen</button>}
          <p className="liten">Stationen, PIN-koden och skärmarna finns kvar efter omstart.</p>
        </section>
        <div>
          <section className="ruta">
            <h3>Under en träff</h3>
            <p role="status">{blocked ? "Koppla från träffen innan du uppdaterar TKL." : "TKL går inte att uppdatera medan stationen är ansluten till en träff."}</p>
          </section>
          <section className="ruta">
            <h3>Så går det till</h3>
            <ol>
              <li>TKL söker efter ett nytt bygge när datorn har internet.</li>
              <li>Du väljer när TKL ska uppdateras och startas om.</li>
              <li>Om det nya programmet inte svarar startar den förra versionen igen.</li>
            </ol>
          </section>
        </div>
      </div>
    </div>
  );
}
