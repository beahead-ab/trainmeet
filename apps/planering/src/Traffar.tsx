import { memo, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { planningTabs, Problem, PROVBANAN, tabLabel, type Now } from "@trainmeet/hubben";
import { planning, type IdMeetChoice, type MeetSummary, type NewMeet } from "./api";
import { COUNTRIES, dates, levelText, number, when } from "./text";
import { LOCALE, t } from "./i18n";

// Träffar (S6): the meets planned here and run in Drift, Provbanan last; and Ny träff for the
// administrator. Everyone sees the list (S1).

export type TraffarProps = {
  /** The one with the hub's PIN: Ny träff with a name and dates. */
  admin: boolean;
  /** Logged in with TrainMeet ID: Ny träff from a meet in ID (ID10, #78). */
  person?: boolean;
  idMeets?: IdMeetChoice[] | null;
  meets: MeetSummary[] | null;
  now?: Pick<Now, "meet_id" | "version" | "leader" | "withdrawn"> | null;
  navigate: (href: string) => void;
  failed?: boolean;
  reload?: () => void;
  onFail?: (error: unknown) => void;
};

// The list describes versions here. A current run is shown only when the
// Hub has just confirmed it. The links never invoke Byt träff (TRAFIK-14).
type Filter = "all" | "version" | "draft" | "trial";
const filterLabels = (): [Filter, string][] => [["all", t("Alla")], ["version", t("Med version")], ["draft", t("Utan version")], ["trial", t("Prov")]];
const fold = (s: string) => s.normalize("NFC").toLocaleLowerCase(LOCALE);

// A Hub with only Provbanan has no planning tabs. Keep the examples
// separate from the local list. No pictures are fetched on a meet network.
const exampleLabels = () => [
  ["nuprov", t("Hela banan i Nu")],
  ["dataprov", "Data"],
  ["grafprov", t("Graf")],
  ["versionerprov", t("Versioner")],
  ["skarmprov", t("Klockorna och tågdiagrammet")],
] as const;

// The header clock ticks every second. The dates and destinations do not.
const MeetRow = memo(function MeetRow({ row, current }: { row: MeetSummary; current?: TraffarProps["now"] }) {
  const { meet, home, versions } = row;
  const latest = versions?.at(-1);
  const available = versions?.filter(v => !v.withdrawn).at(-1);
  const start = available ? t("Version {number} kan väljas i Byt träff", { number: available.number }) : t("Ingen startbar version");
  return (
    <tr>
      <td>
        {home ? <b>{meet.name}</b> : <a href={`/planering/${encodeURIComponent(meet.id)}`}>{meet.name}</a>}
        <div className="liten">{dates(meet)} · {COUNTRIES[meet.country] ?? meet.country}</div>
      </td>
      <td>
        {current ? <>
          <span className={current.leader ? "planlage" : "planlage drift"}>
            {current.leader ? t("Senast följd") : t("I Drift här")} · v{current.version}
          </span>
          {current.leader && <div className="liten">{t("Besked från ledaren {when}", { when: when(current.leader.heard) })}</div>}
          {(current.withdrawn || versions?.find(v => v.number === current.version)?.withdrawn) && <div className="liten">{t("Tillbakadragen")}</div>}
        </> :
          !latest ? <span className="planlage utkast">{t("Utkast")}</span> :
          latest.withdrawn ? <span className="planlage">{t("Tillbakadragen")}</span> :
          <span className="planlage publicerad">{t("Publicerad")}</span>}
      </td>
      <td><span className={"niva" + (row.level ? "" : " ingen")}>{levelText(row.level)}</span></td>
      <td>
        {latest ? (
          <>
            Version {latest.number}
            {latest.withdrawn && <strong> {t("· Tillbakadragen")}</strong>}
            <div className="liten">{when(latest.published)}</div>
          </>
        ) : <span className="svag">{t("Ingen version än")}</span>}
      </td>
      <td className="tal">{row.places ? number(row.places) : "–"}</td>
      <td className="tal">{row.trains ? number(row.trains) : "–"}</td>
      <td className="tal">{row.questions ? String(row.questions) : "–"}</td>
      <td>
        {home ? <span className="liten">{t("Planeras i {home} · {start}", { home, start })}</span> :
          <nav aria-label={t("Planering för {name}", { name: meet.name })}>
            {planningTabs(null, meet.id).map(([title, link]) => <a key={link} href={link}>{tabLabel(title)}</a>)}
          </nav>}
      </td>
    </tr>
  );
});

export function TraffarPage({ admin, person = false, idMeets = null, meets, failed = false, reload, onFail, navigate, now }: TraffarProps) {
  const active = useRef(false);
  const posting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<{ name: string; uncertain: boolean } | null>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (!review) return;
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView({ block: "center" });
  }, [review, failed]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const needle = fold(query.trim());
  const matches = (meets ?? []).filter(row => fold(row.meet.name).includes(needle));
  const trial = fold(t("Provbanan")).includes(needle);
  const published = matches.filter(row => row.versions?.length);
  const totals = {
    all: matches.length + Number(trial), version: published.length,
    draft: matches.length - published.length, trial: Number(trial),
  };
  const rows = filter === "all" ? matches : filter === "version" ? published :
    filter === "draft" ? matches.filter(row => !row.versions?.length) : [];
  const count = totals[filter];
  const noPlan = meets?.length === 0;
  const reset = () => {
    setQuery("");
    setFilter("all");
    document.getElementById("sok-traff")?.focus();
  };
  const checking = !meets || (person && !admin && !idMeets);
  const pending = failed ? t("Träffarna kunde inte hämtas.") : t("Hämtar träffarna …");
  const create = async (fresh: NewMeet) => {
    if (posting.current || checking || (!admin && !person)) return;
    posting.current = true;
    setBusy(true);
    setReview(null);
    try {
      const created = await planning.create(fresh);
      if (active.current) navigate(`/planering/${encodeURIComponent(created.meet.id)}`);
    } catch (error) {
      if (!active.current) return;
      const uncertain = error instanceof Problem && (error.status === 0 || error.status >= 500);
      if (uncertain || (fresh.id_meet && error instanceof Problem && error.status === 409)) {
        // A name is not an identity. Reveal the unfiltered list and let the
        // planner choose. Only a full response above can open a new draft.
        setFilter("all");
        setQuery("");
        setReview({ name: fresh.name, uncertain });
        reload?.();
        if (!uncertain) onFail?.(error);
      } else {
        onFail?.(error);
      }
    } finally {
      posting.current = false;
      setBusy(false);
    }
  };
  const showNew = () => {
    const target = document.getElementById(admin ? "new-name" : "ny-rubrik");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  };
  return (
    <div className="traffar">
      <div className="sidrubrik">
        <h1>{t("Träffar")} <span id="meet-count" className="antal">{meets ? meets.length + 1 : ""}</span></h1>
        <span className="under">{noPlan ? t("Det finns ingen planerad träff här ännu.") : t("Öppna en plan utan att påverka trafiken i Drift.")}</span>
        {admin || person ? (
          <button type="button" className="primar" onClick={showNew} aria-controls="ny">
            {admin ? t("Ny träff") : t("Träffar i ID")}
          </button>
        ) : null}
      </div>
      {(review || failed) && (
        <p id="create-review" ref={notice} tabIndex={-1} className="notis" role="status">
          {review && <><b>{review.name}</b>{" · "}{review.uncertain ? t("Det kunde inte bekräftas om träffen skapades.") : t("Träffen kunde inte skapas.")}{" "}</>}
          {failed ? <>{t("En lista saknas.")} <button type="button" onClick={reload}>{t("Hämta träffarna igen")}</button></>
            : checking ? t("Hämtar träffarna …") : t("Granska träffarna nedan innan du försöker igen.")}
        </p>
      )}
      <section className="kort traffkort" aria-label={t("Hitta en träff")}>
        <div className="traffilter" hidden={noPlan && !query && filter === "all"}>
          <input id="sok-traff" type="search" autoComplete="off" placeholder={t("Sök träff")} aria-label={t("Sök träff")}
            value={query} onChange={event => setQuery(event.target.value)} />
          <div role="group" aria-label={t("Visa träffar")}>
            {filterLabels().map(([id, label]) => (
              <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {label} {meets && <span>{totals[id]}</span>}
              </button>
            ))}
          </div>
          {query || filter !== "all" ? <button type="button" onClick={reset}>{t("Visa alla")}</button> : null}
          <span className="traffantal" role="status">{meets ? t("{count} av {v} träffar", { count, v: meets.length + 1 }) : pending}</span>
        </div>
        <table className="tabell trafflista" aria-label={t("Träffar")}>
          <thead>
            <tr>
              <th scope="col">{t("Träff")}</th>
              <th scope="col">{t("Läge")}</th>
              <th scope="col">{t("Underlag")}</th>
              <th scope="col">{t("Senaste version")}</th>
              <th scope="col" className="tal">{t("Platser")}</th>
              <th scope="col" className="tal">{t("Tåg")}</th>
              <th scope="col" className="tal">{t("Frågor")}</th>
              <th scope="col">{t("Öppna i Planering")}</th>
            </tr>
          </thead>
          <tbody id="meets">
            {meets === null ? (
              <tr><td colSpan={8} className="tom">{pending}</td></tr>
            ) : !count ? (
              <tr><td colSpan={8} className="tom">{t("Ingen träff passar din sökning. Ändra sökningen eller välj Visa alla.")}</td></tr>
            ) : (
              <>
                {rows.map(row => (
                  <MeetRow key={row.meet.id} row={row} current={now?.meet_id === row.meet.id ? now : undefined} />
                ))}
                {trial && (filter === "all" || filter === "trial") ? (
                  <tr>
                    <td><a href="/provbanan">{t("Provbanan")}</a><div className="liten">{t("Inbyggd provbana · Alltid")}</div></td>
                    <td><span className="planlage">{now?.meet_id !== "provbanan" ? t("Prov") : now.leader ? t("Prov · Senast följd") : t("Prov · I Drift här")}</span></td>
                    <td className="svag">–</td>
                    <td>Version {PROVBANAN.version}</td>
                    {/* The built-in package has four stations and a halt (contracts/examples/provbanan.meet.json). */}
                    <td className="tal">5</td>
                    <td className="tal">10</td>
                    <td className="tal">–</td>
                    <td className="liten">{t("På Provbanan övar du i Drift. Den har ingen plan med egna flikar.")}</td>
                  </tr>
                ) : null}
              </>
            )}
          </tbody>
        </table>
        {noPlan && (
          <section className="traffexempel" aria-labelledby="exempel-rubrik">
            <h2 id="exempel-rubrik">{t("Så ser en planerad träff ut")}</h2>
            <p>{t("När du öppnar en plan får du flikarna Data, Bana, Graf, Versioner, Förarna och Klockan.")}</p>
            <p className="liten">{t("Provbilder i specifikationen. Länkarna öppnas i en ny flik och kräver internet.")}</p>
            <nav aria-label={t("Provbilder i specifikationen")}>
              {exampleLabels().map(([id, title]) => (
                <a key={id} href={`https://platform.trainmeet.app/spec#doc-${id}`} target="_blank" rel="noreferrer">{title}</a>
              ))}
            </nav>
          </section>
        )}
      </section>
      {admin ? <NewMeetCard disabled={busy || checking} onCreate={create} /> : person ? <FromIdCard failed={failed} disabled={busy || checking} choices={idMeets} onCreate={create} /> : <p className="liten">{t("Logga in för att skapa en träff.")}</p>}
    </div>
  );
}

/** Ny träff for someone logged in with TrainMeet ID (ID10, PLAN-19): the hub's meet is made
 * from a meet in ID where they are the club's admin or the organizer, and linked to it. The roles
 * there decide who plans it and who runs it. */
export function FromIdCard({ choices, onCreate, disabled, failed }: { failed: boolean; choices: IdMeetChoice[] | null; disabled: boolean; onCreate: (fresh: NewMeet) => void }) {
  return (
    <section className="kort" id="ny" aria-labelledby="ny-rubrik">
      <h2 id="ny-rubrik" tabIndex={-1}>{t("Ny träff ur TrainMeet ID")}</h2>
      <p className="liten">{t("Träffarna i TrainMeet ID där du är arrangör eller klubbens administratör. Rollerna där bestämmer vem som planerar träffen och vem som kör den.")}</p>
      <ul id="id-meets" className="lista">
        {choices === null ? (
          <li className="tom">{failed ? t("ID-listan saknas.") : t("Hämtar träffarna i ID …")}</li>
        ) : choices.length === 0 ? (
          <li className="tom">{t("Du är inte arrangör för någon träff i TrainMeet ID. Arrangören eller klubbens administratör delar ut rollen där.")}</li>
        ) : (
          choices.map((choice) => (
            <li key={choice.id}>
              <div className="vem">
                <b>{choice.name}</b>
                <span className="liten">{`${choice.club_name} · ${choice.starts_on} – ${choice.ends_on}`}</span>
              </div>
              <div className="kontroller">
                {choice.hub_meet ? (
                  <a href={`/planering/${encodeURIComponent(choice.hub_meet)}`}>{t("Öppna")}</a>
                ) : (
                  <button type="button" disabled={disabled} className="primar" onClick={() => onCreate({ name: choice.name, country: "se", first_date: choice.starts_on, last_date: choice.ends_on, id_meet: choice.id })}>
                    {t("Skapa träffen i hubben")}
                  </button>
                )}
              </div>
            </li>
          ))
        )}
      </ul>
    </section>
  );
}

function NewMeetCard({ onCreate, disabled }: { disabled: boolean; onCreate: (fresh: NewMeet) => void }) {
  const [name, setName] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [country, setCountry] = useState<NewMeet["country"]>("se");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onCreate({ name, country, first_date: first || null, last_date: last || null, id_meet: null });
  };
  return (
    <section className="kort" id="ny" aria-labelledby="ny-rubrik">
      <h2 id="ny-rubrik">{t("Ny träff")}</h2>
      <form id="new-meet" className="formular" onSubmit={submit}>
        <label>
          {t("Namn")} <input id="new-name" disabled={disabled} maxLength={120} required autoComplete="off" placeholder={t("Värnamo Moduldagar")} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="rad">
          <label>
            {t("Första dagen")} <input id="new-first" disabled={disabled} type="date" value={first} onChange={(event) => setFirst(event.target.value)} />
          </label>
          <label>
            {t("Sista dagen")} <input id="new-last" disabled={disabled} type="date" value={last} onChange={(event) => setLast(event.target.value)} />
          </label>
          <label>
            {t("Land")}{" "}
            <select id="new-country" disabled={disabled} value={country} onChange={(event) => setCountry(event.target.value as NewMeet["country"])}>
              {Object.entries(COUNTRIES).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button type="submit" className="primar" disabled={disabled}>
          {t("Skapa träffen")}
        </button>
      </form>
    </section>
  );
}
