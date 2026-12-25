// Första start, tre rutor (TKLAPP, TKL18). ID is optional and only opens after local setup.
import { useRef, useState, type FormEvent } from "react";
import type { State } from "./api";
import { LANGUAGE, t } from "./i18n";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

/** The station's short name as its id: lower case, letters and digits (TKL14). */
export function shortId(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export type SetUpStation = (name: string, stationId: string, pin: string, showId: boolean) => Promise<void>;

/** One password input per PIN. The six cells are only guides, never six tab stops.
 * Longer PINs use the same field without the guides, so all twelve digits fit. */
function Pin({ label, value, onChange, invalid }: {
  label: string; value: string; onChange: (pin: string) => void; invalid?: boolean;
}) {
  return (
    <label>
      {label}
      <span className="pinrad">
        {value.length <= 6 ? (
          <span className="pinrutor" aria-hidden="true">
            <span /><span /><span /><span /><span /><span />
          </span>
        ) : null}
        <input
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          required
          minLength={4}
          maxLength={12}
          value={value}
          onChange={event => onChange(event.target.value.replace(/\D/g, ""))}
          aria-invalid={invalid || undefined}
          aria-describedby="pinrad-hjalp"
        />
      </span>
    </label>
  );
}

function Step({ n, title, done = false }: { n: number; title: string; done?: boolean }) {
  return (
    <legend>
      <span className="steg">
        <span className="ordning">{done ? <span className="bock">✓</span> : null}<span>{n}</span></span>
        {title}
        {n === 3 ? <span className="valfritt">{t("Valfritt")}</span> : <>
          {done ? <span className="bekraftat">{t("Klar")}</span> : null}
          <span className="aktiv">{t("Nu")}</span>
        </>}
      </span>
    </legend>
  );
}

export function FirstStart({ cloud, onSetUp }: { cloud: boolean; onSetUp: SetUpStation }) {
  const [name, setName] = useState("");
  const [stationId, setStationId] = useState("");
  const [touched, setTouched] = useState(false);
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [showId, setShowId] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const station = name.trim();
  const id = touched ? stationId : shortId(station);
  const idOk = ID_PATTERN.test(id);
  const idError = !idOk && (touched || !!station);
  const nameOk = !!station && idOk;
  const pinOk = /^[0-9]{4,12}$/.test(pin);
  const same = pinOk && pin === again;
  const mismatch = !!again && pin !== again;
  // Swedish adds s, but not after s, x or z; English always writes ’s.
  const owner = !station ? t("stationens") : LANGUAGE === "en" ? station + "’s" : /[sxz]$/i.test(station) ? station : station + "s";
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!nameOk || !same || saving.current) return;
    saving.current = true;
    setBusy(true);
    setMessage("");
    try {
      await onSetUp(station, id, pin, showId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("Det gick inte att starta TKL."));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <form className="stationsstart" onSubmit={submit} aria-busy={busy}>
      <p className="overrad">{t("Första start · tre rutor")}</p>
      <h1>{t("Gör {v} till {owner} ställverk", { v: cloud ? t("den här webbläsaren") : t("den här datorn"), owner })}</h1>
      <p className="starttext">{cloud
        ? t("Utan TrainMeet ID hör stationen till den här webbläsaren. Välj en PIN för att låsa upp TKL.")
        : t("Du låser upp TKL med en PIN på datorn. TrainMeet ID är valfritt. Du kan köra ställverket och klarera tåg på träffens nät även utan internet.")}</p>
      <div className="startrutor">
        <fieldset disabled={busy}>
          <Step title={t("Stationen")} n={1} done={nameOk} />
          <label>
            {t("Namn")}
            <input
              value={name}
              onChange={event => setName(event.target.value)}
              maxLength={40}
              autoComplete="off"
              required
              aria-invalid={(!!name && !station) || undefined}
              aria-describedby={name && !station ? "namnhjalp" : undefined}
            />
          </label>
          {name && !station ? <p id="namnhjalp" className="startfel" role="alert">{t("Skriv stationens namn.")}</p> : null}
          <label>
            {t("Kort namn")}
            <input
              value={id}
              onChange={event => {
                setTouched(true);
                setStationId(event.target.value);
              }}
              maxLength={80}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="tm-mono"
              required
              aria-invalid={idError || undefined}
              aria-describedby="idhjalp"
            />
          </label>
          <p id="idhjalp" className={idError ? "startfel" : ""} aria-live="polite">
            {idError
              ? t("Börja med A–Z, a–z eller 0–9. Därefter går även punkt, kolon, bindestreck och understreck bra.")
              : t("Det korta namnet blir stationens id i Studio och Hubben. Det följer med till varje träff.")}
          </p>
          <p className="startrad">{t("Har du redan ett id? Skriv det i Kort namn.")}</p>
        </fieldset>
        <fieldset disabled={busy}>
          <Step title="PIN" n={2} done={same} />
          <p>{t("Du skriver PIN-koden när TKL startar och när du låser upp {v}.", { v: cloud ? t("stationen i webbläsaren") : t("ställverket på datorn") })}</p>
          <Pin label={t("Välj PIN")} value={pin} onChange={setPin} />
          <Pin label={t("Skriv den igen")} value={again} onChange={setAgain} invalid={mismatch} />
          <p id="pinrad-hjalp" aria-live="polite">
            {same ? <span className="lika">{t("✓ Lika")}</span> : mismatch ? <span className="startfel">{t("Inte lika än.")} </span> : null}
            {t("Minst fyra siffror. Högst tolv.")}
          </p>
        </fieldset>
        <fieldset disabled={busy}>
          <Step title="TrainMeet ID" n={3} />
          <p>{t("Med TrainMeet ID kan du")}</p>
          <ul>
            <li>{t("synka stationens utsida till Hubben")}</li>
            <li>{t("spara stationen och använda TKL i molnet.")}</li>
          </ul>
          <p aria-live="polite">{showId
            ? t("Efter starten öppnas TrainMeet ID och molnet. Där kan du logga in om ID är tillgängligt.")
            : t("Du kan välja det senare under Inställningar › TrainMeet ID och molnet.")}</p>
          <div className="startval">
            <button type="button" aria-pressed={showId} onClick={() => setShowId(true)}>{t("Visa ID efter start")}</button>
            <button type="button" aria-pressed={!showId} onClick={() => setShowId(false)}>{t("Senare")}</button>
          </div>
        </fieldset>
      </div>
      {message ? <p className="startfel" role="alert">{message}</p> : null}
      <footer>
        <p><span aria-hidden="true">ⓘ</span> {t("{v} startar på", { v: station || t("Stationen") })} <strong>{t("nivå 0")}</strong>{t(". Du klarerar med grannarna. Lägg till spår och utfarter i Studio.")}</p>
        <span>{cloud ? t("Stationen hör till webbläsaren.") : t("Du väljer själv när du vill dela stationen.")}</span>
        <button type="submit" className="primar" disabled={!nameOk || !same || busy}>
          {busy ? t("Startar …") : t("Lås med PIN och starta")}
        </button>
      </footer>
    </form>
  );
}

export function Locked({ state, onUnlock }: { state: State; onUnlock: (pin: string) => Promise<void> }) {
  const [pin, setPin] = useState("");
  const [message, setMessage] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setMessage("");
    try {
      await onUnlock(pin);
    } catch (error) {
      setPin("");
      setMessage(error instanceof Error ? error.message : t("Det gick inte."));
    }
  };
  return (
    <form className="last" onSubmit={submit}>
      <h1>{state.station?.name ?? "TKL"}</h1>
      <p>{t("TKL är låst. Skriv PIN-koden.")}</p>
      {state.locked ? <p className="liten">{t("Låst för hela stationen: också Stream Deck visar bara klockan (SD30).")}</p> : null}
      <label>
        PIN
        <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} inputMode="numeric" type="password" autoComplete="current-password" maxLength={12} autoFocus />
      </label>
      {message ? (
        <p className="fel" role="alert">
          {message}
        </p>
      ) : null}
      <button type="submit" className="primar" disabled={pin.length < 4}>
        {t("Lås upp")}
      </button>
    </form>
  );
}
