// Inställningar (TKLAPP): Anslutning to the meet (KLAR-02, KLAR-13), Skärmar och ljud on this
// screen (TKL33), and the PIN. The hub is found on the meet's network; over the internet the
// dispatcher gives a code. The key from the approval stays in TKL's server. TKL in the cloud
// with TrainMeet ID (#88) lists the meets the account may join instead, each directly or
// through the cloud hub's relay, and Provbanan with its code; it has no PIN.
import { useEffect, useState, type FormEvent } from "react";
import { api, Problem, type IdState, type Meet, type Meets, type Saved } from "./api";
import { Anslutning, type ConnectionProps } from "./Anslutning";
import { Skarmar } from "./Skarmar";
import { Utseende } from "./Utseende";
import type { Screens } from "./useScreens";
import { ProvChip } from "./Provmarkering";
import { leaveQuestion } from "./arbetskopia";
import { newer, Uppdatering, type ProgramInfo } from "./Uppdatering";
import { LanguageButton, t } from "./i18n";

export type Part = "anslutning" | "molnet" | "ljud" | "pin" | "uppdatering" | "utseende";
export function settingsPart(path: string): Part {
  for (const key of ["molnet", "ljud", "uppdatering", "utseende", "pin"] as const) {
    if (path === "/installningar/" + key) return key;
  }
  return "anslutning";
}
type Props = ConnectionProps & {
  program: ProgramInfo;
  screens: Screens;
  clock?: string;
  part: Part;
  onPart: (part: Part) => void;
  onPlan: () => void;
  onPin: (old: string, pin: string) => Promise<void>;
};

export function Installningar(props: Props) {
  const { part, state, connection, onPart } = props;
  const waiting = connection?.connected && connection.status === "waiting";
  const cloud = state.mode === "cloud";
  const item = (key: Part, label: string) => (
    <button key={key} type="button" aria-current={part === key ? "page" : undefined} onClick={() => onPart(key)}>
      {label}
      {key === "anslutning" && waiting ? <span className="meny-vantar">{t("väntar")}</span> : null}
      {key === "uppdatering" && newer(props.program.status) ? <span className="meny-ny" aria-hidden="true">{t("ny")}</span> : null}
    </button>
  );
  return (
    <div className="installningar stationens-val">
      <nav className="sidomeny" aria-label={t("Inställningar")}>
        <p className="meny-rubrik">{t("Träffen")}</p>
        {item("anslutning", t("Anslutning"))}
        <p className="meny-rubrik">{cloud ? t("Den här webbläsaren") : t("Den här datorn")}</p>
        {item("ljud", t("Skärmar och ljud"))}
        {item("utseende", t("Utseende"))}
        {!state.login && item("pin", "PIN")}
        {item("molnet", t("TrainMeet ID och molnet"))}
        {!cloud && item("uppdatering", t("Uppdatering"))}
        <p className="meny-station">
          <strong>{state.station?.name}</strong>
          {state.software} · {cloud ? t("i molnet") : t("lokal")}
          <LanguageButton />
        </p>
      </nav>
      <div className="innehall">
        {part === "anslutning" ? (
          <Anslutning key={String(connection?.connected)} {...props}>
            {state.login ? <Traffar onConnect={props.onConnect} /> : null}
          </Anslutning>
        ) : null}
        {part === "molnet" ? <Molnet /> : null}
        {part === "ljud" ? <Skarmar screens={props.screens} clock={props.clock} level={state.station?.level ?? 0} /> : null}
        {part === "utseende" ? <Utseende key={`${state.station?.station_id}-${state.station?.level}-${props.screens.current}`}
          screens={props.screens} level={state.station?.level ?? 0} onPlan={props.onPlan} /> : null}
        {part === "pin" ? <Pin onPin={props.onPin} /> : null}
        {part === "uppdatering" && !cloud ? <Uppdatering info={props.program} connected={!!connection?.connected} /> : null}
      </div>
    </div>
  );
}

const WAY: Record<Meet["way"], string> = {
  get here() { return t("Molnhubben kör träffen"); },
  get relay() { return t("Genom molnhubbens relä"); },
  get none() { return t("Körs inte just nu"); },
  get preview() { return t("Provkörning"); },
};

/** How the meet is reached, in words. */
export function wayOf(meet: Meet): string {
  if (meet.way === "relay") return t("{v} leder träffen · {v2}", { v: meet.hub_name ?? t("Pi:n"), v2: WAY.relay.toLowerCase() });
  if (meet.way === "preview") return t("{preview} på {v}, skild från de riktiga träffarna", { preview: WAY.preview, v: meet.hub_name ?? t("molnhubben") });
  return WAY[meet.way];
}

/** The meets the account may join from ID's roles, and Provbanan (TKLMOLN-03, TKLMOLN-11).
 * Pure, for the tests. */
export function TraffarVy({ meets, chosen, code, sending, onChoose, onCode, onConnect }: { meets: Meets | null; chosen: number | null; code: string; sending: boolean; onChoose: (index: number) => void; onCode: (code: string) => void; onConnect: (meet: Meet) => void }) {
  return (
    <section className="ruta">
      <h2>{t("Träffar")}</h2>
      <p className="liten">{t("Träffarna i dina klubbar enligt TrainMeet ID, och Provbanan. Koden kommer från trafikledningen, eller från din provkörning i Provbanan.")}</p>
      {meets?.message ? <p className="fel">{meets.message}</p> : null}
      {meets === null ? (
        <p className="tom">{t("Hämtar träffarna …")}</p>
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
                      {t("Kod")}
                      <input value={code} onChange={(e) => onCode(e.target.value)} inputMode="numeric" autoComplete="off" maxLength={20} className="tm-mono" autoFocus />
                    </label>
                    <button type="submit" className="primar" disabled={sending || !code.trim()}>
                      {t("Anslut")}
                    </button>
                  </form>
                ) : (
                  <button type="button" onClick={() => onChoose(index)}>
                    {t("Välj")}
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
    api.meets().then(setMeets, (error: unknown) => setMeets({ meets: [], message: error instanceof Error ? error.message : t("Träffarna gick inte att hämta.") }));
  }, []);
  const connect = async (meet: Meet) => {
    if (!meet.address) return;
    setSending(true);
    setMessage("");
    try {
      await onConnect(meet.address, code.trim() || null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("Det gick inte att ansluta."));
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
      (error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : t("Det gick inte att hämta kontot.")); },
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
        setMessage(t("Kontot eller versionen har ändrats. Granska uppgifterna innan du väljer igen."));
      } else {
        setSaved(result);
      }
    } catch (error) {
      if (error instanceof Problem && error.status === 412) {
        setState(await api.idState().catch(() => null));
      }
      setMessage(error instanceof Error ? error.message : t("Kontrollera kontot och försök igen."));
    } finally {
      setWorking(false);
    }
  };
  if (!state) return message ? (
    <section className="ruta">
      <p className="fel" role="alert">{message}</p>
      <button type="button" onClick={() => { setMessage(""); setReload(n => n + 1); }}>{t("Hämta kontot igen")}</button>
    </section>
  ) : <p className="liten">{t("Hämtar …")}</p>;
  if (state.bound) {
    return (
      <section className="ruta" id="molnet">
        <h2>{t("TrainMeet ID och molnet")}</h2>
        <p>
          {t("Inloggad som")} <b>{state.person ?? "–"}</b>.
        </p>
        <p className="liten">
          {t("Stationen hör till ditt konto och ligger i molnet{v}. Den här webbläsaren har en arbetskopia{v2}. Spara i molnet står överst på sidan.", { v: state.saved ? `, version ${state.saved}` : "", v2: state.changed ? t(" med ändringar som inte är sparade") : "" })}
        </p>
        {state.changed ? <p className="varning">{t("Logga ut tar bort arbetskopian här, med ändringarna som inte är sparade.")}</p> : null}
        <button
          type="button"
          onClick={() => {
            void (async () => {
              const latest = await api.state().catch(() => null);
              const question = latest ? leaveQuestion(latest) : t("TKL kan inte kontrollera ändringar. Vill du logga ut och lämna arbetskopian?");
              if (question && !window.confirm(question)) return;
              await api.idLogOut(latest?.account?.revision);
              location.assign("/");
            })().catch((e: unknown) => setMessage(e instanceof Error ? e.message : t("Det gick inte att logga ut. Försök igen.")));
          }}
        >
          {t("Logga ut från TKL i molnet")}
        </button>
        {state.help_url ? (
          <p>
            <a href={`${state.help_url}?${new URLSearchParams({ app: "tkl", sida: "/installningar/molnet", version: "" })}`}>{t("Hjälp och fel")}</a>
          </p>
        ) : null}
        {message ? <p className="fel" role="alert">{message}</p> : null}
      </section>
    );
  }
  if (!state.available) {
    return (
      <section className="ruta">
        <h2>{t("TrainMeet ID och molnet")}</h2>
        <p className="liten">{t("Den här TKL har ingen inloggning med TrainMeet ID. Stationen stannar på datorn.")}</p>
      </section>
    );
  }
  return (
    <section className="ruta" id="molnet">
      <h2>{t("TrainMeet ID och molnet")}</h2>
      {state.person ? (
        <>
          <p>
            {t("Inloggad som")} <b>{state.person}</b>.
          </p>
          <p className="liten">
            {state.local ? t("Utsidan på datorn har version {local}. ", { local: state.local }) : t("Utsidan på datorn har ingen version än. ")}
            {state.saved ? t("Den här datorn sparade senast version {saved} i molnet.", { saved: state.saved }) : t("Den här datorn har ännu inte sparat i molnet.")}
            {state.cloud ? t(" Molnhubben: {cloud}.", { cloud: state.cloud }) : ""}
          </p>
          <div className="knappar">
            <button id="spara-i-molnet" type="button" className="primar" disabled={working || !state.cloud} onClick={() => void local(null)}>
              {t("Spara i molnet")}
            </button>
            <button type="button" disabled={working} onClick={() => void local("logout")}>
              {t("Logga ut från ID")}
            </button>
            {state.help_url ? (
              <a href={`${state.help_url}?${new URLSearchParams({ app: "tkl", sida: "/installningar/molnet", version: "" })}`}>{t("Hjälp och fel")}</a>
            ) : null}
          </div>
          {saved?.version ? <p role="status" id="sparad">{t("Sparad som version {version} i molnet.", { version: saved.version })}</p> : null}
          {saved?.behind ? (
            <div className="notis" role="alert">
              <p>{saved.message}</p>
              <button id="spara-ovanpa" type="button" disabled={working} onClick={() => void local(saved.behind ?? null)}>
                {t("Spara ovanpå version {behind}", { behind: saved.behind })}
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <p className="liten">{t("Logga in med TrainMeet ID för att spara stationen i molnet och hämta den på en annan dator.")}</p>
          <a id="id-login" className="knapp primar" href="/api/tkl/1/id/login">
            {t("Logga in med TrainMeet ID")}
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
      setMessage(t("PIN-koden är bytt."));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("Det gick inte."));
    }
  };
  return (
    <form className="ruta" onSubmit={submit}>
      <h2>{t("Byt PIN")}</h2>
      <label>
        {t("Nuvarande PIN")}
        <input type="password" inputMode="numeric" value={old} onChange={(e) => setOld(e.target.value.replace(/\D/g, ""))} autoComplete="current-password" />
      </label>
      <label>
        {t("Ny PIN")}
        <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} autoComplete="new-password" />
      </label>
      <p className="liten">{t("Minst fyra siffror. Andra skärmar får låsa upp igen.")}</p>
      {message ? <p role="status">{message}</p> : null}
      <button type="submit" className="primar" disabled={old.length < 4 || pin.length < 4}>
        {t("Byt PIN")}
      </button>
    </form>
  );
}
