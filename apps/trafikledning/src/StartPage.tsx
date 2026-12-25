import { linkClick } from "@trainmeet/design";
import { useState, type FormEvent } from "react";
import { places, trains } from "../../../contracts/examples/provbanan.meet.json";
import { idLoginAddress, type HubInfo, type Version } from "./api";
import { LANGUAGE, LanguageButton, t } from "./i18n";

// The start page: Den här hubben (first start, logging in, who one is: S1, H52) and what runs
// on the hub, as before (hub/page.py).

export const SPEC_URL = "https://platform.trainmeet.app";
export const REPO_URL = "https://github.com/beahead-ab/trainmeet";

export type StartProps = {
  info: HubInfo | null;
  version: Version | null;
  message: string;
  navigate: (href: string) => void;
  onSetUp?: (name: string, pin: string) => void | Promise<void>;
  onLogIn?: (pin: string) => void;
  /** Engångskoden från trafikledningen (H56). */
  onLogInWithCode?: (code: string) => void;
  /** Logga in igen with the ticket from ID, without internet (KONTO-11). */
  onLogInAgain?: () => void;
  onLogOut?: () => void;
};

export function StartPage(props: StartProps) {
  const { info, version, navigate } = props;
  const setup = info && !info.set_up;
  return (
    <>
      {setup ? <FirstStart {...props} info={info} /> : (
        <div className={info?.logged_in ? "start-val" : undefined}>
          {info && <HubCard {...props} info={info} />}
          <Practice navigate={navigate} account={info} />
        </div>
      )}
      {version && <Built version={version} />}
      <footer className="fot">
        <a href={REPO_URL}>{t("Koden på GitHub")}</a>
        <a href={SPEC_URL}>{t("Specen")}</a>
        <span>AGPL-3.0</span>
      </footer>
    </>
  );
}

// H51. This is the route of the supplied exercise, never a live train position.
export function PracticeLine() {
  return (
    <ol className="prov-linje" aria-label={t("Provbanans stationer och hållplats")}>
      {places.map(place => <li key={place.id} className={place.kind === "halt" ? "hallplats" : undefined}>{place.name}</li>)}
    </ol>
  );
}

function Practice({ navigate, account }: Pick<StartProps, "navigate"> & { account: HubInfo | null }) {
  const first = account?.set_up === false;
  return (
    <section className={first ? "kort forsta-steg ovningsbana" : "kort ovningsbana"} aria-labelledby="prov-rubrik">
      <p className="tm-overrubrik">{first ? t("Ruta 3 av 3") : t("Prova Drift")}</p>
      <h2 id="prov-rubrik">Provbanan</h2>
      <p>{t("Följ {trains} tåg mellan", { trains: trains.length })} {places[0]?.name} {t("och")} {places.at(-1)?.name}{t(". Övningen hör till din webbläsare och påverkar ingen riktig träff.")}</p>
      <PracticeLine />
      <div className="lankar">
        <a id="open-practice" className="tm-knapp" href="/provbanan" onClick={linkClick(navigate, "/provbanan")}>
          {t("Öppna Provbanan")}
        </a>
        {!account?.admin && <a href="/planering">{t("Planering")}</a>}
        {!account?.logged_in && <a href="/drift" onClick={linkClick(navigate, "/drift")}>{t("Se träffen")}</a>}
      </div>
      {first && (
        <p className="ovningstips">{t("Första gången väljer du")} <strong>{t("Starta provkörning")}</strong>{t(". Sedan kan du öppna en box och starta klockan.")}</p>
      )}
    </section>
  );
}

export function Built({ version }: { version: Version }) {
  const local = !version.commit && !version.pr;
  const built = version.built ? builtText(version.built) : "–";
  return (
    <dl className="bygge">
      <dt>Status</dt>
      <dd>
        <span className="status">{t("Igång")}</span>
      </dd>
      <dt>Version</dt>
      <dd>{version.version}</dd>
      <dt>{t("Ändring")}</dt>
      <dd>
        {local ? (
          <span className="lokal">{t("Lokalt bygge")}</span>
        ) : version.pr && version.pr_url ? (
          <a href={version.pr_url}>{`#${version.pr}${version.title ? ` ${version.title}` : ""}`}</a>
        ) : (
          (version.title ?? t("Direkt på main"))
        )}
      </dd>
      <dt>Commit</dt>
      <dd>
        {version.commit && version.commit_url ? (
          <a className="tm-mono" href={version.commit_url}>
            {version.commit.slice(0, 7)}
          </a>
        ) : (
          "–"
        )}
      </dd>
      <dt>{t("Byggd")}</dt>
      <dd>{built}</dd>
    </dl>
  );
}

/** When the image was built, in UTC as the old page showed it: 2026-11-06 07:12 UTC. */
export function builtText(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return "–";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${when.getUTCFullYear()}-${pad(when.getUTCMonth() + 1)}-${pad(when.getUTCDate())} ${pad(when.getUTCHours())}:${pad(when.getUTCMinutes())} UTC`;
}

// SYNK-01, H18 and H52. Choose both values before creating the local administrator.
function FirstStart({ info, message, navigate, onSetUp }: StartProps & { info: HubInfo }) {
  const [name, setName] = useState(info.name);
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [saving, setSaving] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const confirmed = /^[0-9]{6,12}$/.test(pin) && pin === again;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    if (pin !== again) {
      setMismatch(true);
      event.currentTarget.querySelector<HTMLInputElement>("#pin-again")?.focus();
      return;
    }
    setSaving(true);
    try {
      await onSetUp?.(name, pin);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form id="setup-form" aria-label={t("Första start")} onSubmit={submit}>
      <section className="kort forsta-steg" aria-labelledby="pin-rubrik">
        <p className="tm-overrubrik">{t("Ruta 1 av 3")}</p>
        <h1 id="pin-rubrik">{t("Välj en PIN")}</h1>
        <p>{t("Du blir Hubbens lokala administratör. Du behöver inget konto.")}</p>
        <label>
          {t("PIN-kod, 6–12 siffror")}
          <PinField id="pin" value={pin} onChange={value => { setMismatch(false); setPin(value); }} fresh />
        </label>
        <label>
          {t("Samma PIN-kod igen")}
          <PinField id="pin-again" value={again} onChange={value => { setMismatch(false); setAgain(value); }} fresh mismatch={mismatch} />
        </label>
        <p className="pin-besked" id="pin-besked" role="status">
          {mismatch && <span className="olika">{t("PIN-koderna är inte lika.")}</span>}
          {confirmed && <span className="status">{t("Koderna stämmer")}</span>}
        </p>
        <p><LanguageButton /></p>
      </section>
      <section className="kort forsta-steg" id="hubben" aria-labelledby="namn-rubrik">
        <p className="tm-overrubrik">{t("Ruta 2 av 3")}</p>
        <h2 id="namn-rubrik">{t("Namn och träffnät")}</h2>
        <label>
          {t("Vad heter Hubben?")}
          <input id="hub-name" maxLength={40} required value={name} autoComplete="off" onChange={event => setName(event.target.value)} />
        </label>
        <p>{t("Välj ett namn som deltagarna känner igen.")}</p>
        <p className="liten">{t("På en Pi kan du välja nät under kugghjulet när du har loggat in.")}</p>
        <button type="submit" className="tm-knapp primar" disabled={saving}>
          {saving ? t("Sparar…") : t("Spara och logga in")}
        </button>
        <p id="hub-message" className="meddelande" role="alert">{message}</p>
      </section>
      <Practice account={info} navigate={navigate} />
    </form>
  );
}

function HubCard({ info, message, navigate, onLogIn, onLogInWithCode, onLogInAgain, onLogOut }: StartProps & { info: HubInfo }) {
  const [pin, setPin] = useState("");
  const [code, setCode] = useState("");
  const [withCode, setWithCode] = useState(false);
  if (!info.logged_in) {
    // The PIN, or a one-time code from the dispatchers (H56): one at a time, so a wrong guess
    // never counts twice.
    const submit = (event: FormEvent) => {
      event.preventDefault();
      if (withCode) onLogInWithCode?.(code);
      else onLogIn?.(pin);
    };
    return (
      <section className="kort" id="hubben">
        <h1>{t("Logga in")}</h1>
        <p className="ingress">{t("Utan inloggning kan du titta. Logga in med hubbens PIN-kod, eller med en engångskod från trafikledningen, för att köra träffen.")}</p>
        <form id="login-form" className="formular" onSubmit={submit}>
          {withCode ? (
            <label>
              {t("Engångskod, 6 siffror")}{" "}
              <input id="code" type="text" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} />
            </label>
          ) : (
            <label>
              {t("PIN-kod")} <PinField id="pin" value={pin} onChange={setPin} />
            </label>
          )}
          <button type="submit" className="tm-knapp primar">
            {t("Logga in")}
          </button>
          {onLogInWithCode && (
            <button id="kodval" type="button" className="tm-knapp" onClick={() => setWithCode(!withCode)}>
              {withCode ? t("Jag har hubbens PIN-kod") : t("Jag har en engångskod")}
            </button>
          )}
        </form>
        {info.id_login && <IdLogIn ticketName={info.ticket_name} onAgain={onLogInAgain} />}
        <p id="hub-message" className="meddelande" role="alert">
          {message}
        </p>
      </section>
    );
  }
  return (
    <section className="kort" id="hubben">
      <p className="tm-overrubrik">{t("Inloggad")}</p>
      <h1>{info.name}</h1>
      {info.admin ? (
        <p className="ingress">{t("Du är inloggad som hubbens lokala administratör.")}</p>
      ) : info.person ? (
        <p className="ingress">{t("Du är inloggad med TrainMeet ID som {person}. Dina roller på träffarna kommer från ID.", { person: info.person })}</p>
      ) : (
        <p className="ingress">{t("Du är insläppt som trafikledare med en engångskod. Det gäller den här träffen i högst sju dygn. Inloggningen slutar tidigare om träffen tar slut eller trafikledningen tar bort dig. Be om en ny kod om träffen fortsätter.")}</p>
      )}
      <p className="lankar">
        <a className="tm-knapp primar" href="/drift" onClick={linkClick(navigate, "/drift")}>
          {info.admin || info.may_run || info.meet_role === "dispatcher" ? t("Kör träffen") : t("Se träffen")}
        </a>
        {info.admin && <a className="tm-knapp" href="/planering">{t("Planera en träff")}</a>}
        <a className="tm-knapp" href="/deltagare" onClick={linkClick(navigate, "/deltagare")}>
          {t("Deltagarsidan")}
        </a>
      </p>
      <button id="logout-start" type="button" className="tm-knapp" onClick={onLogOut}>
        {t("Logga ut")}
      </button>
      <p id="hub-message" className="meddelande" role="alert">
        {message}
      </p>
    </section>
  );
}

/** Logga in med TrainMeet ID (#78, KONTO-27): to ID and back to the page one came from. A
 * login that did not go through comes back with ?inloggning=fel. */
export function IdLogIn({
  language = LANGUAGE,
  label = t("Logga in med TrainMeet ID"),
  failedText = t("Inloggningen med TrainMeet ID gick inte. Försök igen."),
  ticketName = null,
  againLabel = (name: string) => t("Logga in igen som {name}", { name }),
  againNote = t("Utan internet: biljetten från TrainMeet ID gäller i 30 dagar på den här Pi:n. En roll som tas bort i TrainMeet ID gäller här tills biljetten går ut eller Pi:n får internet."),
  onAgain,
}: {
  language?: "sv" | "en";
  label?: string;
  failedText?: string;
  /** On the meet's Pi: whose ticket from ID this browser has (KONTO-11, KONTO-37). */
  ticketName?: string | null;
  againLabel?: (name: string) => string;
  againNote?: string;
  onAgain?: () => void;
}) {
  const failed = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("inloggning") === "fel";
  const back = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("next") ?? window.location.pathname : "/";
  return (
    <div className="idinloggning">
      {ticketName && onAgain && (
        <>
          <button id="id-again" type="button" className="tm-knapp primar" onClick={onAgain}>
            {againLabel(ticketName)}
          </button>
          <p className="liten">{againNote}</p>
        </>
      )}
      <a id="id-login" className={ticketName ? "tm-knapp" : "tm-knapp primar"} href={idLoginAddress(back, language)}>
        {label}
      </a>
      {failed && (
        <p className="meddelande" role="alert">
          {failedText}
        </p>
      )}
    </div>
  );
}

function PinField({ id, value, onChange, fresh = false, mismatch = false }: {
  id: string; value: string; onChange: (value: string) => void; fresh?: boolean; mismatch?: boolean;
}) {
  return (
    <input
      id={id}
      type="password"
      inputMode="numeric"
      pattern="[0-9]{6,12}"
      minLength={6}
      maxLength={12}
      required
      autoComplete={fresh ? "new-password" : "current-password"}
      aria-invalid={mismatch || undefined}
      aria-describedby={mismatch ? "pin-besked" : undefined}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
