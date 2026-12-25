import { language, locale } from "@trainmeet/design";
import { tr } from "./i18n";
// Studio på nivå 0 (TKL21, KLAR-01): tracks and exits as a list, without a drawing. The list is
// the station's outside; it is saved on the computer, and Ny version av utsidan makes the version
// that goes with the next connection (TKL25). The telephone number is in the hub, not here (H24).
// A station with a model has its outside derived from the model's station tracks and line exits
// (STD-08, TKL92): the list is shown but not written, and a new version is made as before.
// Without the model the last outside is the list again.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, Problem, type Exit, type Outside, type Studio as StudioData, type Track } from "./api";
import "./utsidan.css";
import { SIDE } from "./niva0";
import { Levels, PlanWays } from "./LaggTillPlan";

export const FROM_MODEL = "Utsidan räknas fram ur stationens spårplan: stationsspåren och linjeutfarterna i stationsmodellen. Ändra dem i modellen, eller ta bort modellen i Spårplan för att skriva listan själv.";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

/** What is wrong with the list, in words; empty when it can be saved. */
export function problems(outside: Outside): string[] {
  const found: string[] = [];
  const trackIds = outside.tracks.map((t) => t.id);
  const exitIds = outside.exits.map((e) => e.id);
  if (!outside.tracks.length) found.push(tr("Stationen behöver minst ett spår."));
  if (!outside.exits.length) found.push(tr("Stationen behöver minst en utfart."));
  for (const id of [...trackIds, ...exitIds]) {
    if (!ID_PATTERN.test(id)) found.push(tr("\"{0}\" går inte som id: bokstäver, siffror, punkt, kolon eller bindestreck.", id));
  }
  if (new Set(trackIds).size !== trackIds.length) found.push(tr("Två spår har samma id."));
  if (new Set(exitIds).size !== exitIds.length) found.push(tr("Två utfarter har samma id."));
  if (outside.tracks.some((t) => !t.label.trim())) found.push(tr("Varje spår behöver en etikett."));
  for (const exit of outside.exits) {
    const unknown = (exit.tracks ?? []).filter((t) => !trackIds.includes(t));
    if (unknown.length) found.push(tr("Utfarten {0} pekar på spår som inte finns: {1}.", exit.id, unknown.join(", ")));
  }
  return found;
}

/** The list with one track's id changed or the track removed (to: null), and the exits' tracks
 * kept in step: an outside derived from a model names the tracks that reach each exit. */
export function withTrack(outside: Outside, index: number, to: string | null): Outside {
  const from = outside.tracks[index]?.id;
  const tracks = to === null ? outside.tracks.filter((_, i) => i !== index) : outside.tracks.map((t, i) => (i === index ? { ...t, id: to } : t));
  const exits = outside.exits.map((e) => {
    const reaching = e.tracks ?? [];
    if (from === undefined || !reaching.includes(from)) return e;
    return { ...e, tracks: to === null ? reaching.filter((t) => t !== from) : reaching.map((t) => (t === from ? to : t)) };
  });
  return { ...outside, tracks, exits };
}

type StudioProps = {
  initial?: StudioData;
  onChanged?: (studio: StudioData) => void;
  onLocked?: () => void;
  onDirty?: (dirty: boolean) => void;
  navigate?: (to: string) => void;
};
// Side of the station. "Sida" elsewhere can also mean a page.
const sideHeading = () => language() === "en" ? "Side" : "Sida";
const REVIEW = "Utsidan eller stationspaketet har ändrats. Granska Utsidan och välj igen.";
const UNCERTAIN = "Svaret uteblev. Granska Utsidan och senaste versionen innan du väljer igen.";

/** Entering the page always reads a fresh pair of draft and revision. Only
 * the active page may update the shared copy used by the interlocking. */
export function Studio({ initial, onChanged, onLocked, onDirty, navigate }: StudioProps) {
  const [studio, setStudio] = useState(initial);
  const [message, setMessage] = useState("");
  const [copy, setCopy] = useState<Outside>();
  const [retry, setRetry] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ticket = useRef(0);
  const notice = useRef<HTMLDivElement>(null);

  const accept = useCallback((next: StudioData) => {
    setStudio(next);
    onChanged?.(next);
  }, [onChanged]);

  const load = useCallback(async (why: string) => {
    const current = ++ticket.current;
    setBusy(true);
    setRetry(null);
    setMessage("");
    try {
      const shown = await api.studio();
      if (current !== ticket.current) return;
      accept(shown);
      setMessage(why);
    } catch (error) {
      if (current !== ticket.current) return;
      if (error instanceof Problem && error.status === 401) onLocked?.();
      setRetry(why);
      setMessage([why, tr("Kunde inte läsa utsidan."), error instanceof Error ? error.message : ""].join(" ").trim());
    } finally {
      if (current === ticket.current) setBusy(false);
    }
  }, [accept, onLocked]);

  useEffect(() => {
    if (!initial) void load("");
    return () => { ticket.current++; };
  }, [initial, load]);

  useEffect(() => {
    if (!message) return;
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView({ block: "center" });
  }, [message]);

  const write = async (draft?: Outside) => {
    if (busy || retry !== null || !studio?.revision) return;
    const current = ++ticket.current;
    setBusy(true);
    setMessage("");
    try {
      const next = draft ? await api.saveList(draft, studio.revision) : await api.newVersion(studio.revision);
      if (current !== ticket.current) return;
      accept(next);
      if (draft) setCopy(undefined);
    } catch (error) {
      if (current !== ticket.current) return;
      if (error instanceof Problem && error.status === 401) onLocked?.();
      if (error instanceof Problem && (error.status === 412 || !error.status || error.status >= 500)) {
        // Do not resend the operation. Keep the owner's text for comparison
        // even if the new outside is read-only or the read itself fails.
        if (draft) setCopy(draft);
        await load(error.status === 412 ? tr(REVIEW) : tr(UNCERTAIN));
      } else {
        setMessage(error instanceof Error ? error.message : tr("Det gick inte att spara."));
      }
    } finally {
      if (current === ticket.current) setBusy(false);
    }
  };

  return (
    <div className="utsidan">
      {message ? (
        <div className="fel" role="alert" ref={notice} tabIndex={-1}>
          {message}
          {retry !== null ? <button type="button" onClick={() => void load(retry)}>{tr("Läs in utsidan igen")}</button> : null}
        </div>
      ) : null}
      {copy ? <EarlierList copy={copy} shown={!busy && retry === null ? studio?.draft : undefined} /> : null}
      {busy ? <p role="status">{studio ? tr("Väntar på TKL …") : tr("Läser listan …")}</p> : null}
      {studio ? (
        <>
          {!studio.revision ? <p role="alert" className="fel">{tr("TKL saknar underlag för versionskontroll. Uppdatera TKL och läs in sidan igen.")}</p> : null}
          <fieldset className="utsida-form" disabled={busy || retry !== null || !studio.revision}>
            {studio.station_model ? (
              <Derived studio={studio} onVersion={() => void write()} />
            ) : (
              <List key={studio.revision} studio={studio} onSave={draft => void write(draft)} onVersion={() => void write()} onDirty={onDirty} navigate={navigate} />
            )}
          </fieldset>
        </>
      ) : null}
    </div>
  );
}

/** Compare by the station's ids, not by a row's position in either list. */
export function EarlierList({ copy, shown }: { copy: Outside; shown?: Outside }) {
  const exits = (e: Exit) => [SIDE[e.side] ?? e.side, e.name].filter(Boolean).join(" · ");
  const compare = <T extends { id: string },>(before: T[], now: T[] | undefined, text: (row: T) => string) => {
    const mine = new Map(before.map(row => [row.id, text(row)]));
    const latest = new Map(now?.map(row => [row.id, text(row)]));
    return [...new Set([...mine.keys(), ...latest.keys()])].map(id => (
      <li key={id}>
        <span>{id} · {mine.get(id) ?? tr("Saknas i min lista")}</span>
        {now && latest.get(id) !== mine.get(id) ? (
          <strong>{latest.has(id) ? tr("Nu · {0}", latest.get(id)) : tr("Saknas på stationen")}</strong>
        ) : null}
      </li>
    ));
  };
  return (
    <details className="ruta egen-lista">
      <summary>{tr("Min tidigare lista att jämföra med")}</summary>
      <p>{tr("Här ser du vad du försökte spara. Listan finns kvar tills du lämnar sidan eller sparar en ny lista.")}</p>
      <h2>{tr("Spår")}</h2>
      <ul>{compare(copy.tracks, shown?.tracks, t => t.label)}</ul>
      <h2>{tr("Utfarter")}</h2>
      <ul>{compare(copy.exits, shown?.exits, exits)}</ul>
    </details>
  );
}

function Versions({ studio, dirty = false }: { studio: StudioData; dirty?: boolean }) {
  const latest = studio.versions?.[0];
  if (!latest) return (
    <span className="liten">{dirty ? tr("Listan är inte sparad") : tr("Ingen version än")}
      {studio.station_model ? tr(" · stationsmodellen följer med versionen") : ""}
    </span>
  );
  return (
    <div className="utsida-sparat liten">
      <details className="utsida-versioner">
        <summary>{`Version ${latest.number} · ${new Date(latest.saved).toLocaleString(locale())}`}</summary>
        <ol aria-label={tr("Sparade versioner")}>
          {studio.versions?.map(v => (
            <li key={v.number}>Version {v.number} · <time dateTime={v.saved}>{new Date(v.saved).toLocaleString(locale())}</time></li>
          ))}
        </ol>
      </details>
      {dirty ? tr("Listan är inte sparad") : studio.changed ? tr("Ändrad sedan senaste versionen") : ""}
      {studio.station_model ? tr(" · stationsmodellen följer med versionen") : ""}
    </div>
  );
}

/** The outside derived from the station's model: shown, not written (STD-08, TKL92). */
function Derived({ studio, onVersion }: { studio: StudioData; onVersion: () => void }) {
  const outside = studio.draft;
  return (
    <div className="studio har-modell">
      <div className="sidrubrik">
        <h1>{outside.name} {tr("– utsidan ur spårplanen")}</h1>
        <p className="liten">{tr(FROM_MODEL)}</p>
      </div>
      <section className="ruta">
        <h2>{tr("Spår")}</h2>
        <table className="utsida-spar">
          <thead>
            <tr>
              <th>{tr("Spår")}</th>
              <th>{tr("Etikett")}</th>
            </tr>
          </thead>
          <tbody>
            {outside.tracks.map((track) => (
              <tr key={track.id}>
                <td className="tm-mono">{track.id}</td>
                <td>{track.label}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="ruta">
        <h2>{tr("Utfarter")}</h2>
        <table className="utsida-utfarter">
          <thead>
            <tr>
              <th>{tr("Utfart")}</th>
              <th>{sideHeading()}</th>
              <th>{tr("Namn")}</th>
              <th>{tr("Spår dit")}</th>
              <th>{tr("Signaler")}</th>
            </tr>
          </thead>
          <tbody>
            {outside.exits.map((exit) => (
              <tr key={exit.id}>
                <td data-label={tr("Utfart")} className="tm-mono">{exit.id}</td>
                <td data-label={sideHeading()}>{SIDE[exit.side] ?? exit.side}</td>
                <td data-label={tr("Namn")}>{exit.name ?? ""}</td>
                <td data-label={tr("Spår dit")}>{(exit.tracks ?? []).join(", ") || "–"}</td>
                <td data-label={tr("Signaler")}>{(exit.signals ?? []).join(", ") || "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <div className="fot rad">
        <Versions studio={studio} />
        <span className="tm-fyll" />
        <button type="button" className="primar" disabled={!studio.changed} onClick={onVersion}>
          {tr("Ny version av utsidan")}
        </button>
      </div>
    </div>
  );
}

/** Level 0: the list, written by hand (TKL21). */
function List({ studio, onSave, onVersion, onDirty, navigate }: {
  studio: StudioData; onSave: (outside: Outside) => void; onVersion: () => void;
  onDirty?: StudioProps["onDirty"]; navigate?: StudioProps["navigate"];
}) {
  const [draft, setDraft] = useState<Outside>(studio.draft);
  const wrong = problems(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(studio.draft);
  useEffect(() => {
    if (!dirty) return;
    onDirty?.(true);
    const leave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", leave);
    return () => {
      window.removeEventListener("beforeunload", leave);
      onDirty?.(false);
    };
  }, [dirty, onDirty]);
  const setTrack = (index: number, change: Partial<Track>) =>
    setDraft({ ...draft, tracks: draft.tracks.map((t, i) => (i === index ? { ...t, ...change } : t)) });
  const setExit = (index: number, change: Partial<Exit>) =>
    setDraft({ ...draft, exits: draft.exits.map((e, i) => (i === index ? { ...e, ...change } : e)) });
  return (
    <div className="studio utsida-lista">
      <div className="sidrubrik">
        <span className="overrad">{tr("Studio · Stationen")}</span>
        <h1>{draft.name} {tr("på nivå 0")}</h1>
        <p>{tr("Bara klarering. Skriv spåren och utfarterna som en lista. Det är stationens utsida, det enda Hubben behöver.")}</p>
      </div>
      <Levels />
      <div className="utsida-arbete">
        <section className="ruta utsida-falt" aria-label={tr("Utsidan")}>
          <div className="utsida-rubrik"><h2>{tr("Utsidan")}</h2><span className="liten">{tr("Det Hubben får · spår, utfarter, sidor och namn")}</span></div>
          <dl className="utsida-id">
            <div><dt>{tr("Namn")}</dt><dd>{draft.name}</dd></div>
            <div><dt>{tr("Kort namn")}</dt><dd className="tm-mono">{draft.station_id}</dd></div>
          </dl>
          <div className="utsida-kolumner">
            <section className="utsida-kolumn">
              <h2>{tr("Spår")}</h2>
              <table className="utsida-spar">
                <thead>
                  <tr>
                    <th>{tr("Spår")}</th>
                    <th>{tr("Etikett")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {draft.tracks.map((track, index) => (
                    <tr key={index}>
                      <td>
                        <input aria-label={tr("Spår {0}, id", index + 1)} className="tm-mono kort-falt" value={track.id} onChange={(e) => setDraft(withTrack(draft, index, e.target.value.trim()))} />
                      </td>
                      <td>
                        <input aria-label={tr("Spår {0}, etikett", index + 1)} value={track.label} onChange={(e) => setTrack(index, { label: e.target.value })} />
                      </td>
                      <td>
                        <button type="button" className="lank ta-bort" aria-label={tr("Ta bort spår {0}", index + 1)} onClick={() => setDraft(withTrack(draft, index, null))}>
                          <span aria-hidden="true">×</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                className="lank lagg-till" type="button"
                onClick={() => {
                  const next = String(draft.tracks.length + 1);
                  setDraft({ ...draft, tracks: [...draft.tracks, { id: next, label: tr("Spår {0}", next) }] });
                }}
              >
                {tr("+ Lägg till spår")}
              </button>
            </section>
            <section className="utsida-kolumn">
              <h2>{tr("Utfarter")}</h2>
              <table className="utsida-utfarter">
                <thead>
                  <tr>
                    <th>{tr("Utfart")}</th>
                    <th>{sideHeading()}</th>
                    <th>{tr("Mot")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {draft.exits.map((exit, index) => (
                    <tr key={index}>
                      <td data-label={tr("Utfart")}>
                        <input aria-label={tr("Utfart {0}, id", index + 1)} className="tm-mono kort-falt" value={exit.id} onChange={(e) => setExit(index, { id: e.target.value.trim() })} />
                      </td>
                      <td data-label={sideHeading()}>
                        <select aria-label={tr("Utfart {0}, sida", index + 1)} value={exit.side} onChange={(e) => setExit(index, { side: e.target.value as Exit["side"] })}>
                          {Object.entries(SIDE).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td data-label={tr("Mot")}>
                        <input aria-label={tr("Utfart {0}, mot", index + 1)} placeholder={tr("Granne")} value={exit.name ?? ""} onChange={(e) => setExit(index, { name: e.target.value || null })} />
                      </td>
                      <td>
                        <button type="button" className="lank ta-bort" aria-label={tr("Ta bort utfart {0}", index + 1)} onClick={() => setDraft({ ...draft, exits: draft.exits.filter((_, i) => i !== index) })}>
                          <span aria-hidden="true">×</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                className="lank lagg-till" type="button"
                onClick={() => setDraft({ ...draft, exits: [...draft.exits, { id: String.fromCharCode(65 + draft.exits.length), side: "right", name: null, tracks: [], signals: [] }] })}
              >
                {tr("+ Lägg till utfart")}
              </button>
            </section>
          </div>
          <p className="liten">{tr("Spårets id är det korta namnet, samma i Hubben och TKL. Etiketten är för TKL:s visning. Telefonnumret står i Hubben.")}</p>
          <p className="liten">{tr("Skriv grannens namn i Mot, så kan Hubben koppla utfarten till rätt sträcka. Är den osäker frågar den när TKL ansluter.")}</p>
          {wrong.length ? (
            <ul className="fel" role="alert">
              {wrong.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
          <div className="fot rad">
            <Versions studio={studio} dirty={dirty} />
            <span className="tm-fyll" />
            <button type="button" disabled={!dirty || wrong.length > 0} onClick={() => onSave(draft)}>
              {tr("Spara på datorn")}
            </button>
            <button type="button" className="primar" disabled={dirty || !studio.changed || wrong.length > 0} onClick={onVersion}>
              {tr("Ny version av utsidan")}
            </button>
          </div>
        </section>
        {navigate ? <PlanWays navigate={navigate} /> : null}
      </div>
    </div>
  );
}
