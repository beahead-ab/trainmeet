// Inställningar › Träffen (KLAR-02, KLAR-13, TKL101). Hubben approves the
// station and each part. Only display the places and answers we have received.
import { TrackQuestions } from "@trainmeet/design";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type Connection, type FoundHub, type State, type TrackAnswer, type View } from "./api";
import { ProvChip } from "./Provmarkering";
import { Questions } from "./Stallverket";

export type ConnectionProps = {
  state: State;
  connection: Connection | null;
  view: View | null;
  version: number | null;
  busy: boolean;
  onRead: () => void;
  onConnect: (address: string, code: string | null) => Promise<void>;
  onDisconnect: () => Promise<void>;
  onExit: (section: string, exit: string) => void;
  onTrack: (place: string, answer: TrackAnswer) => void;
};

const statusName = { waiting: "Väntar", approved: "Godkänd", refused: "Nekad", revoked: "Återkallad" };

function Step({ n, children, done = false, current = false }: {
  n: number; children: ReactNode; done?: boolean; current?: boolean;
}) {
  return (
    <h2 aria-live={n === 3 ? "polite" : undefined}>
      <span className="anslut-nr" aria-hidden="true" data-done={done} data-current={current}>{n}</span>
      {children}
    </h2>
  );
}

function Search({ cloud, onConnect }: { cloud: boolean; onConnect: ConnectionProps["onConnect"] }) {
  const [hubs, setHubs] = useState<FoundHub[] | null>(null);
  const [search, setSearch] = useState(0);
  const [error, setError] = useState("");
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Only the local/manual form looks for hubs. Do not start a search while
  // loading an existing connection, or behind the list of the owner's meets.
  useEffect(() => {
    let active = true;
    setError("");
    setHubs(null);
    void api.hubs().then(
      result => { if (active) setHubs(result); },
      (reason: unknown) => {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : "TKL kunde inte leta efter hubbar.");
        setHubs([]);
      },
    );
    return () => { active = false; };
  }, [search]);

  const connect = async (to: string, withCode: string | null) => {
    if (sending || !to) return;
    setMessage("");
    setSending(true);
    try {
      await onConnect(to, withCode);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "Det gick inte att ansluta.");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <Step n={1} current>{cloud ? "Hubbar över internet" : "Hubben på träffnätet"}</Step>
      <p>{cloud ? "Välj en av de hubbar som TKL i molnet når." : "Bara en hubb med startad träff syns här."}</p>
      {error ? <p role="alert">{error}</p> : hubs === null ? (
        <p role="status">Letar …</p>
      ) : hubs.length ? (
        <ul className="anslut-hubbar">
          {hubs.map(hub => (
            <li key={hub.address}>
              <div>
                <strong>{hub.meet || hub.name}</strong>
                <p>{hub.meet ? hub.name : "Ingen träff startad"} · {hub.nearby ? "på träffnätet" : "över internet"}</p>
              </div>
              {hub.nearby ? (
                <button type="button" aria-label={`Anslut till ${hub.meet || hub.name}`} disabled={sending}
                  onClick={() => void connect(hub.address, null)}>Anslut</button>
              ) : (
                <button type="button" aria-label={`Välj ${hub.meet || hub.name}`} disabled={sending} onClick={() => {
                  setAddress(hub.address);
                  setCode("");
                  input.current?.focus();
                }}>Välj</button>
              )}
            </li>
          ))}
        </ul>
      ) : <p role="status">Ingen hubb hittades.</p>}
      <button type="button" className="lank" disabled={sending || hubs === null} onClick={() => setSearch(n => n + 1)}>Leta igen</button>
      <form onSubmit={event => {
        event.preventDefault();
        void connect(address.trim(), code.trim() || null);
      }}>
        <h3>Ange adress och kod</h3>
        <p>Över internet behövs en kod. Den finns under Anslut hos trafikledningen eller i Provbanan.</p>
        <div className="anslut-adress">
          <label>
            Hubbens adress
            <input value={address} disabled={sending} onChange={event => { setAddress(event.target.value); setCode(""); }}
              placeholder={cloud ? "Välj en hubb ovan" : "http://trainmeet.local"} required />
          </label>
          <label>
            Kod
            <input value={code} ref={input} disabled={sending} onChange={event => setCode(event.target.value)}
              inputMode="numeric" autoComplete="off" maxLength={20} className="tm-mono" />
          </label>
          <button type="submit" className="primar" disabled={sending || !address.trim()}>Anslut</button>
        </div>
      </form>
      {sending ? <p role="status">Ansluter …</p> : null}
      {message ? <p role="alert">{message}</p> : null}
    </>
  );
}

function Station({ state, connection, version }: Pick<ConnectionProps, "state" | "connection" | "version">) {
  const made = connection?.connected ? connection : null;
  const number = made ? made.outside_version : version;
  const parts = made?.parts ?? [];
  return (
    <section className="anslut-kort">
      <Step n={2} done={!!made}>Det här säger TKL</Step>
      <p>Trafikledningen väljer driftplats för stationen och dess delar.</p>
      <dl>
        <div>
          <dt>Station</dt>
          <dd><strong>{state.station?.name}</strong> <span className="tm-mono">{state.station?.station_id}</span></dd>
        </div>
        <div>
          <dt>Utsida</dt>
          <dd>{state.login ? "Arbetskopian i webbläsaren" : number
            ? `Version ${number} ${made ? "följde med" : "följer med"}`
            : made ? "Ingen version angiven" : "Utsidan i Studio blir version 1 när TKL ansluter."}</dd>
        </div>
        <div>
          <dt>Driftplats</dt>
          <dd>{made?.place ?? (made?.status === "waiting" ? "Väntar på trafikledningen" : "Ingen godkänd plats för stationen")}</dd>
        </div>
        {parts.map(part => (
          <div key={part.part}>
            <dt>Del · {part.part}</dt>
            <dd>{part.place} <span className="anslut-lage" data-state={part.status}>{statusName[part.status]}</span></dd>
          </div>
        ))}
      </dl>
      <p className="anslut-fot">Flera kan dela samma plats. Det första svaret gäller.</p>
    </section>
  );
}

function Approval({ connection }: Pick<ConnectionProps, "connection">) {
  const made = connection?.connected ? connection : null;
  const approved = made?.status === "approved";
  const waiting = made?.status === "waiting";
  const heading = approved ? "Ansluten" : waiting ? "Väntar på godkännande" :
    made?.status ? statusName[made.status] : "Trafikledningens godkännande";
  return (
    <section className="anslut-kort">
      <Step n={3} done={approved} current={waiting}>{heading} {made?.preview ? <ProvChip /> : null}</Step>
      <p>{waiting ? "Trafikledningen godkänner i Hubben under Klienter." :
        approved ? "Kontrollera vilka driftplatser som är godkända för den här stationen." :
        made ? "Koppla från innan du ansluter igen." : "Anslut till träffen för att be om en plats."}</p>
      <ol className="anslut-steg">
        <li data-done={!!made}>{made ? "Hittade Hubben" : "Hitta Hubben"}</li>
        <li data-done={!!made}>{made ? "Bad om att få köra stationen" : "Be om att få köra stationen"}</li>
        <li data-done={approved}>
          {approved ? "Godkänd av trafikledningen" : "Godkännande av trafikledningen"}
          {made?.status && !approved ? <span className="anslut-lage" data-state={made.status}>{statusName[made.status]}</span> : null}
        </li>
        <li data-done={approved && !!made?.place}>Nyckel för träffen och platsen</li>
      </ol>
      {made?.message ? <p role="alert">{made.message}</p> : null}
      <p>Nyckeln klarar omstarter och kan återkallas i Hubben. Den stannar i TKL och visas aldrig.</p>
    </section>
  );
}

function Answers({ view, busy, onTrack, onExit, connection }: ConnectionProps) {
  const picture = view?.snapshot;
  const count = (picture?.questions.length ?? 0) + (picture?.track_questions?.length ?? 0);
  const blocked = busy || !!view?.stale;
  return (
    <section className="anslut-kort anslut-fragor">
      <h2>Hubben frågar {count > 0 ? <span className="anslut-lage">{count}</span> : null}</h2>
      {view?.stale ? <p role="status" className="anslut-gammal">
        {view.message || "Ingen kontakt med Hubben."} {picture ? "Du ser det senaste beskedet. " : ""}Vänta på kontakt innan du svarar.
      </p> : null}
      {picture && count ? (
        <>
          <TrackQuestions questions={picture.track_questions} placeName={() => picture.place.name} busy={blocked} onAnswer={onTrack} />
          <Questions questions={picture.questions} onExit={onExit} busy={blocked} />
        </>
      ) : !view?.stale ? (
        <p>{picture ? "Inga frågor just nu." : connection?.place ? "Hämtar frågorna …" : "När driftplatsen är godkänd visas eventuella frågor om spår och utfarter här."}</p>
      ) : null}
      <p className="anslut-fot">Du kan svara här eller be trafikledningen svara i Klienter.</p>
    </section>
  );
}

export function Anslutning(props: ConnectionProps & { children: ReactNode }) {
  const { connection, state, onConnect, onDisconnect, onRead } = props;
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const disconnect = async () => {
    if (leaving) return;
    setLeaving(true);
    setError("");
    try {
      await onDisconnect();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Det gick inte att koppla från.");
    } finally {
      setLeaving(false);
    }
  };
  return (
    <div className="anslutning">
      <div className="anslut-rubrik">
        <div>
          <p className="overrad">Inställningar · Träffen</p>
          <h1>Anslutning till träffen</h1>
          <p>TKL {state.mode === "cloud" ? "i molnet" : "på den här datorn"} och träffen som stationen ansluter till.</p>
        </div>
        {connection?.connected ? (
          <button type="button" disabled={leaving} onClick={() => void disconnect()}>{leaving ? "Kopplar från …" : "Koppla från"}</button>
        ) : null}
      </div>
      {error && connection?.connected ? <p role="alert">{error}</p> : null}
      {connection === null ? (
        <p role="status">Kontrollerar anslutningen … <button type="button" onClick={onRead}>Läs igen</button></p>
      ) : (
        <div className="anslut-rutor">
          <section className="anslut-kort">
            {connection.connected ? (
              <>
                <Step n={1} done>Hubben för träffen <span className="anslut-lage" data-state="approved">Hittad</span></Step>
                <p>{connection.preview ? "Provbanan är skild från den riktiga träffen." : "TKL har kontaktat den här Hubben."}</p>
                <div className="anslut-hubb">
                  <strong>{connection.hub_name ?? connection.address}</strong>
                  {connection.preview ? <ProvChip /> : null}
                  {connection.hub_name ? <p>{connection.address}</p> : null}
                  {connection.relayed ? <p>Genom molnhubbens relä till Pi:n som leder träffen.</p> : null}
                </div>
              </>
            ) : state.login ? props.children : <Search cloud={state.mode === "cloud"} onConnect={onConnect} />}
          </section>
          <Station {...props} />
          <Approval {...props} />
          <Answers {...props} busy={props.busy || leaving} />
        </div>
      )}
    </div>
  );
}
