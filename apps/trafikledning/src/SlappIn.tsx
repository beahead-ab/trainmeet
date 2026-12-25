import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { hub, Problem, type GivenCode, type LetIn, type Now } from "./api";
import { useOneTimeCode } from "./useOneTimeCode";
import { LOCALE, t } from "./i18n";

const ROLE_WORD: Record<string, string> = {
  get dispatcher() { return t("Trafikledare"); },
  get organizer() { return t("Arrangör"); },
  get loco_lead() { return t("Lokledare"); },
  get remote_clearer() { return t("Fjärrtågklarerare"); },
};

const clock = (iso: string) => new Date(iso).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });

/** Kvar av koden: minutes and seconds, as 14:59. */
export function remaining(expires: string, at: number): string {
  const left = Math.max(0, Math.round((new Date(expires).getTime() - at) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

type Admission = { run?: Now["run_key"] | undefined; onMessage?: ((message: string) => void) | undefined };
const noAccess = (error: unknown) => error instanceof Problem && [401, 403, 412].includes(error.status);
const accessChanged = () => t("Kontrollera träffen och din behörighet innan du försöker igen.");

// The invitation is visible once and is never reconstructed from a person's
// name, the list of sessions, the history of codes or a later poll.
function Invitation({ run, onMessage, denied }: Admission & { denied: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const code = useRef<HTMLDivElement>(null);
  const { name, setName, given, at, busy, give, dismiss } = useOneTimeCode(
    name => hub.giveCode(name, run),
    error => {
      if (noAccess(error)) {
        denied();
        onMessage?.(accessChanged());
      }
      else onMessage?.(t("Det gick inte att visa koden. Kontrollera kontakten med Hubben."));
    },
  );
  useLayoutEffect(() => {
    if (!given || !code.current || !card.current) return;
    // A late answer must not take focus away from another task.
    if (document.activeElement !== document.body && !card.current.contains(document.activeElement)) return;
    const panel = code.current;
    panel.focus({ preventScroll: true });
    const top = document.querySelector(".hubbhuvud")?.getBoundingClientRect().bottom ?? 0;
    const menu = document.querySelector(".tm-bottenmeny")?.getBoundingClientRect();
    const bottom = menu?.height ? menu.top : window.innerHeight;
    // Keep both the recipient and the code in view. On a short landscape
    // screen or with very large text, prioritise the six digits.
    for (const target of [card.current, panel, panel.querySelector(".koden")]) {
      const bounds = target?.getBoundingClientRect();
      if (!bounds || bounds.height + 16 > bottom - top) continue;
      if (bounds.top < top || bounds.bottom > bottom) {
        window.scrollBy(0, (bounds.top + bounds.bottom - top - bottom) / 2);
      }
      break;
    }
  }, [given]);
  return (
    <div className="kort inbjudningskort" ref={card}>
      <h3 tabIndex={-1}>{t("Ny engångskod")}</h3>
      {given ? (
        <>
          <div className="koduppgifter till">
            <div><span>{t("Namn")}</span><strong>{name ? <bdi>{name}</bdi> : t("Utan namn")}</strong></div>
            <div><span>{t("Roll på träffen")}</span><strong>{t("Trafikledare")}</strong></div>
          </div>
          <div ref={code} className="engangskod" tabIndex={-1} role="group" aria-label={t("Engångskod för trafikledare")}>
            <div className="kodrad">
              <span>{t("Koden")}</span>
              <span className="kodtid">{t("{remaining} kvar", { remaining: remaining(given.expires, at) })}</span>
            </div>
            <p className="koden tm-mono" id="engangskod" aria-live="polite" aria-atomic="true">
              <span>{[...given.code.slice(0, 3)].map((digit, index) => <b key={index}>{digit}</b>)}</span>
              {" "}
              <span>{[...given.code.slice(3)].map((digit, index) => <b key={index}>{digit}</b>)}</span>
            </p>
            <p>{t("Koden visas bara nu. Personen skriver in den i Hubben på sin egen skärm.")}</p>
            <button type="button" className="tm-knapp primar" onClick={() => {
              dismiss();
              card.current?.querySelector("h3")?.focus();
            }}>{t("Klar")}</button>
          </div>
        </>
      ) : (
        <form id="ge-kod" onSubmit={event => { event.preventDefault(); void give(); }}>
          <div className="koduppgifter">
            <label>
              <span>{t("Namn · valfritt")}</span>
              <input id="kod-namn" disabled={busy} maxLength={40} autoComplete="off" placeholder={t("Till exempel stationens namn")}
                value={name} onChange={event => setName(event.target.value)} />
            </label>
            <div><span>{t("Roll på träffen")}</span><strong>{t("Trafikledare")}</strong></div>
          </div>
          <button type="submit" disabled={busy} className="tm-knapp primar">{t("Ge en kod")}</button>
        </form>
      )}
    </div>
  );
}

const initials = (name: string | null | undefined) =>
  name?.trim().split(/\s+/).slice(0, 2).map(word => [...word][0]).join("").toLocaleUpperCase(LOCALE);

function codeState({ state, used, removed, expires }: GivenCode) {
  if (state === "waiting") return t("Väntar, gäller till {clock}", { clock: clock(expires) });
  if (state === "expired") return t("Gick ut {clock}", { clock: clock(expires) });
  const at = t("Använd {clock}", { clock: used ? clock(used) : "–" });
  return state === "removed" && removed ? t("{used}, borttagen {clock}", { used: at, clock: clock(removed) }) : at;
}

/** The codes given in the meet, newest first (KONTO-19): never the code itself. */
export function CodeHistory({ codes }: { codes: GivenCode[] }) {
  return (
    <ul className="lista kodhistorik">
      {codes.length ? codes.map((code, i) => (
        <li key={code.given + i} data-state={code.state}>
          <div className="vem">
            <b>{code.name || t("Utan namn")}</b>
            <span className="liten">{t("{role} · kod given {clock}", { role: ROLE_WORD[code.role] ?? code.role, clock: clock(code.given) })}</span>
          </div>
          <span className="kodlage">{codeState(code)}</span>
        </li>
      )) : <li className="tom">{t("Ingen kod har getts i träffen.")}</li>}
    </ul>
  );
}

// Read only while it is open. Who may not read it gets the page's own answer.
function GivenCodes({ run, denied }: Admission & { denied: () => void }) {
  const [codes, setCodes] = useState<GivenCode[] | null>(null);
  const [failed, setFailed] = useState(false);
  const refuse = useRef(denied);
  useLayoutEffect(() => { refuse.current = denied; });
  useEffect(() => {
    const leaving = new AbortController();
    let timer: number;
    const read = async () => {
      try {
        const list = await hub.givenCodes(run, AbortSignal.any([leaving.signal, AbortSignal.timeout(15000)]));
        if (leaving.signal.aborted) return;
        setCodes(list);
        setFailed(false);
      } catch (error) {
        if (leaving.signal.aborted) return;
        if (noAccess(error)) return refuse.current();
        setFailed(true);
      }
      timer = window.setTimeout(read, 10000);
    };
    void read();
    return () => {
      leaving.abort();
      window.clearTimeout(timer);
    };
  }, [run]);
  if (failed) return <p role="status">{t("Listan kunde inte läsas. Försöker igen …")}</p>;
  return codes ? <CodeHistory codes={codes} /> : <p role="status">{t("Hämtar listan …")}</p>;
}

// Släpp in (H56, KONTO-19, F18). A removal supersedes any older read,
// including one already in flight. A later visitor has their own list.
export function SlappIn({ initial, run, onMessage }: Admission & { initial?: LetIn[] | undefined }) {
  const [people, setPeople] = useState<LetIn[] | null>(initial ?? null);
  const [failure, setFailure] = useState<"denied" | "read" | "remove" | null>(null);
  const [removing, setRemoving] = useState("");
  const [history, setHistory] = useState(false);
  const revision = useRef(0);
  const writing = useRef(false);

  useEffect(() => {
    if (initial) return;
    let reading: AbortController | null = null;
    const read = async () => {
      if (reading || writing.current) return;
      const request = new AbortController();
      reading = request;
      const timeout = window.setTimeout(() => request.abort(), 15000);
      const ticket = revision.current;
      try {
        const list = await hub.letIn(run, request.signal);
        if (ticket !== revision.current) return;
        setPeople(list);
        setFailure(null);
      } catch (error) {
        if (ticket !== revision.current) return;
        setPeople(null);
        setFailure(noAccess(error) ? "denied" : "read");
      } finally {
        window.clearTimeout(timeout);
        reading = null;
      }
    };
    void read();
    const timer = window.setInterval(read, 10000);
    return () => {
      revision.current++;
      reading?.abort();
      window.clearInterval(timer);
    };
  }, [initial, run]);

  const takeAway = async (person: string) => {
    if (writing.current) return;
    writing.current = true;
    setRemoving(person);
    const ticket = ++revision.current;
    try {
      await hub.takeAway(person, run);
      if (ticket === revision.current) setPeople(list => list && list.filter(entry => entry.person !== person));
    } catch (error) {
      if (ticket !== revision.current) return;
      setPeople(null);
      setFailure(noAccess(error) ? "denied" : "remove");
    } finally {
      writing.current = false;
      if (ticket === revision.current) setRemoving("");
    }
  };

  const lost = () => {
    revision.current++;
    setPeople(null);
    setRemoving("");
    setFailure("denied");
  };

  return (
    <section id="slapp-in" aria-labelledby="slapp-in-rubrik">
      <div>
        <h2 id="slapp-in-rubrik" tabIndex={-1}>{t("Släpp in en person")}</h2>
        <p>{t("Den som inte har loggat in på Pi:n förut kan få en engångskod. Den gäller en gång i 15 minuter och ger rollen Trafikledare för hela träffen.")}</p>
        <details>
          <summary>{t("Vilken behörighet får personen?")}</summary>
          <p>{t("För en enda driftplats godkänner du i stället stationen i Klienter. För att dela ut tjänster utan att styra trafiken kan du ge en lokledarkod under Förare.")}</p>
          <p>{t("Inloggningen gäller högst sju dygn. Den slutar tidigare om träffen tar slut eller du tar bort personen. Om träffen fortsätter behövs en ny kod.")}</p>
          <p>{t("Här visas bara de som är inne med engångskod. Den som loggar in med TrainMeet ID har sina roller i ID.")}</p>
        </details>
        {failure !== "denied" && <Invitation run={run} onMessage={onMessage} denied={lost} />}
      </div>
      <div className="kort kodlista">
        <h3>{t("Insläppta med kod")}
          {people && <span>{people.length === 1 ? "1 person" : t("{n} personer", { n: people.length })}</span>}
        </h3>
        {!people ? <p role="status">{
          failure === "denied" ? accessChanged()
            : failure === "remove" ? t("Kontrollera om personen är kvar när listan uppdaterats.")
            : failure === "read" ? t("Listan kunde inte läsas. Försöker igen …") : t("Hämtar listan …")
        }</p> : (
          <ul id="inslappta" className="lista">
            {people.length ? people.map(person => (
              <li key={person.person}>
                {person.name && <span className="initialer" aria-hidden="true">{initials(person.name)}</span>}
                <div className="vem">
                  <b>{person.name || t("Utan namn")}</b>
                  <span className="liten">{t("{v} · med engångskod sedan {clock}", { v: ROLE_WORD[person.role] ?? person.role, clock: clock(person.since) })}</span>
                  {person.until && <span className="liten">{t("Som längst till")} <time dateTime={person.until}>{new Date(person.until).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" })}</time></span>}
                </div>
                <button type="button" className="fara" disabled={!!removing}
                  aria-label={t("Ta bort {v}", { v: person.name || t("personen utan namn") })} onClick={() => void takeAway(person.person)}>
                  {t("Ta bort")}
                </button>
              </li>
            )) : <li className="tom">{t("Ingen är insläppt med en kod.")}</li>}
          </ul>
        )}
        {failure !== "denied" && <details open={history} onToggle={event => setHistory(event.currentTarget.open)}>
          <summary>{t("Koder som getts")}</summary>
          <p>{t("Vem koden var till, rollen, tiden och läget. Själva koden visas aldrig igen.")}</p>
          {history && <GivenCodes run={run} denied={lost} />}
        </details>}
      </div>
    </section>
  );
}
