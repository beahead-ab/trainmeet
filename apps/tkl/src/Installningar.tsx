// Inställningar (TKLAPP): Anslutning to the meet (KLAR-02, KLAR-13), Skärmar och ljud on this
// screen (TKL33), and the PIN. The hub is found on the meet's network; over the internet the
// dispatcher gives a code. The key from the approval stays in TKL's server. TKL in the cloud
// with TrainMeet ID (#88) lists the meets the account may join instead, each directly or
// through the cloud hub's relay, and Provbanan with its code; it has no PIN.
import { useEffect, useState, type FormEvent } from "react";
import { api, Problem, type Connection, type FoundHub, type IdState, type Meet, type Meets, type Question, type Saved, type State } from "./api";
import { SOUND_NAMES, type Sounds } from "./ljud";
import { SIDE } from "./niva0";
import { ProvChip } from "./Provmarkering";
import { leaveQuestion } from "./arbetskopia";
import { Uppdatering, type ProgramInfo } from "./Uppdatering";

export type Part = "anslutning" | "molnet" | "ljud" | "pin" | "uppdatering";
const PARTS: [Part, string][] = [
  ["anslutning", "Anslutning"],
  ["molnet", "TrainMeet ID och molnet"],
  ["ljud", "Skärmar och ljud"],
  ["pin", "PIN"],
  ["uppdatering", "Uppdatering"],
];
const STATUS: Record<string, string> = { waiting: "Väntar", approved: "Godkänd", refused: "Nekad", revoked: "Återkallad" };

type Props = {
  program: ProgramInfo;
  screen: number;
  part: Part;
  state: State;
  connection: Connection | null;
  hubs: FoundHub[] | null;
  questions: Question[];
  sounds: Sounds;
  version: number | null;
  onPart: (part: Part) => void;
  onFind: () => void;
  onConnect: (address: string, code: string | null) => Promise<void>;
  onDisconnect: () => Promise<void>;
  onExit: (section: string, exit: string) => void;
  onSounds: (sounds: Sounds) => void;
  onPin: (old: string, pin: string) => Promise<void>;
};

export function Installningar(props: Props) {
  const { part, state, connection, onPart } = props;
  const waiting = connection?.connected && connection.status === "waiting";
  return (
    <div className="installningar">
      <nav className="sidomeny" aria-label="Inställningar">
        {PARTS.filter(([key]) => !(state.login && key === "pin") && !(state.mode === "cloud" && key === "uppdatering")).map(([key, label]) => (
          <button key={key} type="button" aria-current={part === key ? "page" : undefined} onClick={() => onPart(key)}>
            {label}
            {key === "anslutning" && waiting ? <span className="liten"> (väntar)</span> : null}
          </button>
        ))}
        <p className="liten">
          {state.software} · {state.mode === "cloud" ? "i molnet" : "lokal"}
        </p>
      </nav>
      <div className="innehall">
        {part === "anslutning" ? <Anslutning {...props} /> : null}
        {part === "molnet" ? <Molnet /> : null}
        {part === "ljud" ? <Ljud screen={props.screen} sounds={props.sounds} onSounds={props.onSounds} /> : null}
        {part === "pin" ? <Pin onPin={props.onPin} /> : null}
        {part === "uppdatering" && state.mode === "local" ? <Uppdatering info={props.program} connected={!!connection?.connected} /> : null}
      </div>
    </div>
  );
}

export function Anslutning({ state, connection, hubs, questions, version, onFind, onConnect, onDisconnect, onExit }: Props) {
  const cloud = state.mode === "cloud";
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const connect = async (to: string, withCode: string | null) => {
    setMessage("");
    setSending(true);
    try {
      await onConnect(to, withCode);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Det gick inte att ansluta.");
    } finally {
      setSending(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void connect(address.trim(), code.trim() || null);
  };
  const name = state.station?.name ?? "";
  if (connection?.connected) {
    const approved = connection.status === "approved";
    return (
      <>
        <section className="ruta">
          <h2>
            {approved ? "Ansluten" : connection.status === "waiting" ? "Väntar på godkännande" : STATUS[connection.status ?? ""] ?? "Ansluten"} {connection.preview ? <ProvChip /> : null}
          </h2>
          <ol className="steg">
            <li className="klart">Hittade Hubben · {connection.hub_name ?? connection.address}</li>
            {connection.relayed ? <li className="klart">Genom molnhubbens relä, till Pi:n som leder träffen</li> : null}
            <li className="klart">{state.login ? `Bad om att få köra ${name}, med utsidan som den är i arbetskopian` : `Bad om att få köra ${name}, med utsidan version ${connection.outside_version}`}</li>
            <li className={approved ? "klart" : ""}>{approved ? "Godkänd av trafikledningen" : "Godkännande av trafikledningen i Klienter"}</li>
            <li className={approved ? "klart" : ""}>Nyckel för träffen och platsen</li>
          </ol>
          {connection.message ? <p className="fel">{connection.message}</p> : null}
          <p className="liten">Nyckeln klarar omstarter och kan återkallas i Hubben. Den stannar i TKL och visas aldrig.</p>
          <button type="button" className="fara" onClick={() => void onDisconnect()}>
            Koppla från
          </button>
        </section>
        {questions.length ? (
          <section className="ruta">
            <h2>Hubben frågar</h2>
            {questions.map((q) => (
              <div key={q.section} className="fraga">
                <p>{`Vilken av ${name}s utfarter går mot ${q.other_name}?${q.side ? ` Sträckan ligger åt ${SIDE[q.side]?.toLowerCase()}.` : ""}`}</p>
                <div className="knappar">
                  {q.alternatives.map((a) => (
                    <button key={a.exit} type="button" onClick={() => onExit(q.section, a.exit)}>
                      {a.name ? `${a.exit} · ${a.name}` : a.exit}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <p className="liten">Trafikledningen kan också svara i Klienter. Det första svaret gäller hela träffen.</p>
          </section>
        ) : null}
      </>
    );
  }
  if (state.login) {
    return (
      <>
        <Traffar onConnect={onConnect} />
        <section className="ruta">
          <h2>Det här säger TKL</h2>
          <p>
            Stationen <b>{name}</b> <span className="tm-mono liten">{state.station?.station_id}</span>, med utsidan som den är i arbetskopian.
          </p>
          <p className="liten">Trafikledningen ger koden och väljer driftplatsen när TKL godkänns. Leder en Pi träffen går anslutningen genom molnhubbens relä, på den förbindelse Pi:n redan har öppen.</p>
        </section>
      </>
    );
  }
  return (
    <>
      <section className="ruta">
        <h2>{cloud ? "Hubbar över internet" : "Hubben på träffnätet"}</h2>
        <p className="liten">
          {cloud
            ? "TKL i molnet når de hubbar den är inställd för. Över internet behövs en kod från trafikledningen."
            : "Bara en hubb med startad träff syns här."}
        </p>
        {hubs === null ? (
          <p className="tom">Letar …</p>
        ) : hubs.length ? (
          <ul className="hubbar">
            {hubs.map((hub) => (
              <li key={hub.address}>
                <div>
                  <b>{hub.name}</b>
                  <span className="liten">
                    {" "}
                    · {hub.meet ?? "ingen träff startad"} · {hub.nearby ? "på träffnätet" : "över internet"}
                  </span>
                </div>
                {hub.nearby ? (
                  <button type="button" className="primar" disabled={sending} onClick={() => void connect(hub.address, null)}>
                    Anslut
                  </button>
                ) : (
                  <button type="button" onClick={() => setAddress(hub.address)}>
                    Välj
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="tom">Ingen hubb hittades.</p>
        )}
        <button type="button" className="lank" onClick={onFind}>
          Leta igen
        </button>
      </section>
      <form className="ruta" onSubmit={submit}>
        <h2>Ange adress och kod</h2>
        <p className="liten">Över internet behövs en kod från trafikledningen. Den står under Anslut i trafikledningens sidhuvud, eller i Provbanan.</p>
        <label>
          Hubbens adress
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={cloud ? "Välj en hubb ovan" : "http://trainmeet.local"} required />
        </label>
        <label>
          Kod
          <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="off" maxLength={20} className="tm-mono" />
        </label>
        <button type="submit" className="primar" disabled={sending || !address.trim()}>
          Anslut
        </button>
      </form>
      <section className="ruta">
        <h2>Det här säger TKL</h2>
        <p>
          Stationen <b>{name}</b> <span className="tm-mono liten">{state.station?.station_id}</span>
          {version ? `, utsidan version ${version} följer med.` : ", och utsidan i Studio blir version 1 när TKL ansluter."}
        </p>
        <p className="liten">Trafikledningen väljer driftplatsen när TKL godkänns. Flera kan be om samma plats; den som svarar först gäller.</p>
      </section>
      {message ? (
        <p className="fel" role="alert">
          {message}
        </p>
      ) : null}
    </>
  );
}

const WAY: Record<Meet["way"], string> = {
  here: "Molnhubben kör träffen",
  relay: "Genom molnhubbens relä",
  none: "Körs inte just nu",
  preview: "Provkörning",
};

/** How the meet is reached, in words. */
export function wayOf(meet: Meet): string {
  if (meet.way === "relay") return `${meet.hub_name ?? "Pi:n"} leder träffen · ${WAY.relay.toLowerCase()}`;
  if (meet.way === "preview") return `${WAY.preview} på ${meet.hub_name ?? "molnhubben"}, skild från de riktiga träffarna`;
  return WAY[meet.way];
}

/** The meets the account may join from ID's roles, and Provbanan (TKLMOLN-03, TKLMOLN-11).
 * Pure, for the tests. */
export function TraffarVy({ meets, chosen, code, sending, onChoose, onCode, onConnect }: { meets: Meets | null; chosen: number | null; code: string; sending: boolean; onChoose: (index: number) => void; onCode: (code: string) => void; onConnect: (meet: Meet) => void }) {
  return (
    <section className="ruta">
      <h2>Träffar</h2>
      <p className="liten">Träffarna i dina klubbar enligt TrainMeet ID, och Provbanan. Koden kommer från trafikledningen, eller från din provkörning i Provbanan.</p>
      {meets?.message ? <p className="fel">{meets.message}</p> : null}
      {meets === null ? (
        <p className="tom">Hämtar träffarna …</p>
      ) : (
        <ul className="traffar">
          {(meets.meets ?? []).map((meet, index) => (
            <li key={`${meet.meet ?? "provbanan"}-${index}`}>
              <div>
                <b>{meet.name}</b> {meet.way === "preview" ? <ProvChip /> : null}
                <span className="liten">
                  {meet.club_name ? ` · ${meet.club_name}` : ""}
                  {meet.starts_on ? ` · ${meet.starts_on}${meet.ends_on && meet.ends_on !== meet.starts_on ? `–${meet.ends_on}` : ""}` : ""}
                </span>
              </div>
              <span className="liten">{wayOf(meet)}</span>
              {meet.address ? (
                chosen === index ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      onConnect(meet);
                    }}
                  >
                    <label>
                      Kod
                      <input value={code} onChange={(e) => onCode(e.target.value)} inputMode="numeric" autoComplete="off" maxLength={20} className="tm-mono" autoFocus />
                    </label>
                    <button type="submit" className="primar" disabled={sending || !code.trim()}>
                      Anslut
                    </button>
                  </form>
                ) : (
                  <button type="button" onClick={() => onChoose(index)}>
                    Välj
                  </button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Traffar({ onConnect }: { onConnect: (address: string, code: string | null) => Promise<void> }) {
  const [meets, setMeets] = useState<Meets | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    api.meets().then(setMeets, (error: unknown) => setMeets({ meets: [], message: error instanceof Error ? error.message : "Träffarna gick inte att hämta." }));
  }, []);
  const connect = async (meet: Meet) => {
    if (!meet.address) return;
    setSending(true);
    setMessage("");
    try {
      await onConnect(meet.address, code.trim() || null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Det gick inte att ansluta.");
    } finally {
      setSending(false);
    }
  };
  return (
    <>
      <TraffarVy meets={meets} chosen={chosen} code={code} sending={sending} onChoose={(index) => { setChosen(index); setCode(""); }} onCode={setCode} onConnect={(meet) => void connect(meet)} />
      {message ? (
        <p className="fel" role="alert">
          {message}
        </p>
      ) : null}
    </>
  );
}

/** TrainMeet ID och molnet (TKL18, SYNK-06, SYNK-30, #78): log in with ID, and Spara i molnet
 * saves the latest version of the outside as the station package in the cloud hub. A save on
 * top of an older version is refused, and the owner chooses (H71). */
export function Molnet({ initial }: { initial?: IdState }) {
  const [state, setState] = useState<IdState | null>(initial ?? null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (initial) return;
    let active = true;
    void api.idState().then(
      next => { if (active) setState(next); },
      (error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : "Det gick inte att hämta kontot."); },
    );
    return () => { active = false; };
  }, [initial, reload]);
  const local = async (onTop: number | null | "logout") => {
    if (working || !state) return;
    setWorking(true);
    setMessage("");
    setSaved(null);
    try {
      if (onTop === "logout") {
        setState(await api.idLogOut(state.revision));
        return;
      }
      const result = await api.saveInCloud(onTop, state.revision);
      const latest = await api.idState();
      setState(latest);
      if (result.revision && result.revision !== latest.revision) {
        setMessage("Kontot eller versionen har ändrats. Granska uppgifterna innan du väljer igen.");
      } else {
        setSaved(result);
      }
    } catch (error) {
      if (error instanceof Problem && error.status === 412) {
        setState(await api.idState().catch(() => null));
      }
      setMessage(error instanceof Error ? error.message : "Kontrollera kontot och försök igen.");
    } finally {
      setWorking(false);
    }
  };
  if (!state) return message ? (
    <section className="ruta">
      <p className="fel" role="alert">{message}</p>
      <button type="button" onClick={() => { setMessage(""); setReload(n => n + 1); }}>Hämta kontot igen</button>
    </section>
  ) : <p className="liten">Hämtar …</p>;
  if (state.bound) {
    return (
      <section className="ruta" id="molnet">
        <h2>TrainMeet ID och molnet</h2>
        <p>
          Inloggad som <b>{state.person ?? "–"}</b>.
        </p>
        <p className="liten">
          {`Stationen hör till ditt konto och ligger i molnet${state.saved ? `, version ${state.saved}` : ""}. Den här webbläsaren har en arbetskopia${state.changed ? " med ändringar som inte är sparade" : ""}. Spara i molnet står överst på sidan.`}
        </p>
        {state.changed ? <p className="varning">Logga ut tar bort arbetskopian här, med ändringarna som inte är sparade.</p> : null}
        <button
          type="button"
          onClick={() => {
            void (async () => {
              const latest = await api.state().catch(() => null);
              const question = latest ? leaveQuestion(latest) : "TKL kan inte kontrollera ändringar. Vill du logga ut och lämna arbetskopian?";
              if (question && !window.confirm(question)) return;
              await api.idLogOut(latest?.account?.revision);
              location.assign("/");
            })().catch((e: unknown) => setMessage(e instanceof Error ? e.message : "Det gick inte att logga ut. Försök igen."));
          }}
        >
          Logga ut från TKL i molnet
        </button>
        {message ? <p className="fel" role="alert">{message}</p> : null}
      </section>
    );
  }
  if (!state.available) {
    return (
      <section className="ruta">
        <h2>TrainMeet ID och molnet</h2>
        <p className="liten">Den här TKL har ingen inloggning med TrainMeet ID. Stationen stannar på datorn.</p>
      </section>
    );
  }
  return (
    <section className="ruta" id="molnet">
      <h2>TrainMeet ID och molnet</h2>
      {state.person ? (
        <>
          <p>
            Inloggad som <b>{state.person}</b>.
          </p>
          <p className="liten">
            {state.local ? `Utsidan på datorn har version ${state.local}. ` : "Utsidan på datorn har ingen version än. "}
            {state.saved ? `Den här datorn sparade senast version ${state.saved} i molnet.` : "Den här datorn har ännu inte sparat i molnet."}
            {state.cloud ? ` Molnhubben: ${state.cloud}.` : ""}
          </p>
          <div className="knappar">
            <button id="spara-i-molnet" type="button" className="primar" disabled={working || !state.cloud} onClick={() => void local(null)}>
              Spara i molnet
            </button>
            <button type="button" disabled={working} onClick={() => void local("logout")}>
              Logga ut från ID
            </button>
          </div>
          {saved?.version ? <p role="status" id="sparad">{`Sparad som version ${saved.version} i molnet.`}</p> : null}
          {saved?.behind ? (
            <div className="notis" role="alert">
              <p>{saved.message}</p>
              <button id="spara-ovanpa" type="button" disabled={working} onClick={() => void local(saved.behind ?? null)}>
                {`Spara ovanpå version ${saved.behind}`}
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <p className="liten">Logga in med TrainMeet ID för att spara stationen i molnet och hämta den på en annan dator.</p>
          <a id="id-login" className="knapp primar" href="/api/tkl/1/id/login">
            Logga in med TrainMeet ID
          </a>
        </>
      )}
      {message ? (
        <p className="fel" role="alert">
          {message}
        </p>
      ) : null}
    </section>
  );
}

function Ljud({ screen, sounds, onSounds }: Pick<Props, "screen" | "sounds" | "onSounds">) {
  return (
    <section className="ruta">
      <h2>Ljud på skärm {screen}</h2>
      {(Object.keys(SOUND_NAMES) as (keyof Sounds)[]).map((sound) => (
        <label key={sound} className="kryss">
          <input type="checkbox" checked={sounds[sound]} onChange={(e) => onSounds({ ...sounds, [sound]: e.target.checked })} />
          {SOUND_NAMES[sound]}
        </label>
      ))}
      <p className="liten">Ljudvalen sparas i den här webbläsaren för varje station och skärmnummer. En ny skärm börjar med dina tidigare gemensamma val.</p>
    </section>
  );
}

export function Pin({ onPin }: { onPin: (old: string, pin: string) => Promise<void> }) {
  const [old, setOld] = useState("");
  const [pin, setPin] = useState("");
  const [message, setMessage] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setMessage("");
    try {
      await onPin(old, pin);
      setOld("");
      setPin("");
      setMessage("PIN-koden är bytt.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Det gick inte.");
    }
  };
  return (
    <form className="ruta" onSubmit={submit}>
      <h2>Byt PIN</h2>
      <label>
        Nuvarande PIN
        <input type="password" inputMode="numeric" value={old} onChange={(e) => setOld(e.target.value.replace(/\D/g, ""))} autoComplete="current-password" />
      </label>
      <label>
        Ny PIN
        <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} autoComplete="new-password" />
      </label>
      <p className="liten">Minst fyra siffror. Andra skärmar får låsa upp igen.</p>
      {message ? <p role="status">{message}</p> : null}
      <button type="submit" className="primar" disabled={old.length < 4 || pin.length < 4}>
        Byt PIN
      </button>
    </form>
  );
}
