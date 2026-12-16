import { memo, useState, type FormEvent } from "react";
import { planningTabs, PROVBANAN, type Now } from "@trainmeet/hubben";
import type { IdMeetChoice, MeetSummary, NewMeet } from "./api";
import { COUNTRIES, dates, levelText, number, when } from "./text";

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
  onCreate?: (fresh: NewMeet) => void;
};

// The list describes versions here. A current run is shown only when the
// Hub has just confirmed it. The links never invoke Byt träff (TRAFIK-14).
type Filter = "all" | "version" | "draft" | "trial";
const FILTERS: [Filter, string][] = [["all", "Alla"], ["version", "Med version"], ["draft", "Utan version"], ["trial", "Prov"]];
const fold = (s: string) => s.normalize("NFC").toLocaleLowerCase("sv-SE");

// A Hub with only Provbanan has no planning tabs. Keep the examples
// separate from the local list. No pictures are fetched on a meet network.
const examples = [
  ["nuprov", "Hela banan i Nu"],
  ["dataprov", "Data"],
  ["grafprov", "Graf"],
  ["versionerprov", "Versioner"],
  ["skarmprov", "Klockorna och tågdiagrammet"],
] as const;

// The header clock ticks every second. The dates and destinations do not.
const MeetRow = memo(function MeetRow({ row, current }: { row: MeetSummary; current?: TraffarProps["now"] }) {
  const { meet, home, versions } = row;
  const latest = versions?.at(-1);
  const available = versions?.filter(v => !v.withdrawn).at(-1);
  const start = available ? `Version ${available.number} kan väljas i Byt träff` : "Ingen startbar version";
  return (
    <tr>
      <td>
        {home ? <b>{meet.name}</b> : <a href={`/planering/${encodeURIComponent(meet.id)}`}>{meet.name}</a>}
        <div className="liten">{dates(meet)} · {COUNTRIES[meet.country] ?? meet.country}</div>
      </td>
      <td>
        {current ? <>
          <span className={current.leader ? "planlage" : "planlage drift"}>
            {current.leader ? "Senast följd" : "I Drift här"} · v{current.version}
          </span>
          {current.leader && <div className="liten">Besked från ledaren {when(current.leader.heard)}</div>}
          {(current.withdrawn || versions?.find(v => v.number === current.version)?.withdrawn) && <div className="liten">Tillbakadragen</div>}
        </> :
          !latest ? <span className="planlage utkast">Utkast</span> :
          latest.withdrawn ? <span className="planlage">Tillbakadragen</span> :
          <span className="planlage publicerad">Publicerad</span>}
      </td>
      <td><span className={"niva" + (row.level ? "" : " ingen")}>{levelText(row.level)}</span></td>
      <td>
        {latest ? (
          <>
            Version {latest.number}
            {latest.withdrawn && <strong> · Tillbakadragen</strong>}
            <div className="liten">{when(latest.published)}</div>
          </>
        ) : <span className="svag">Ingen version än</span>}
      </td>
      <td className="tal">{row.places ? number(row.places) : "–"}</td>
      <td className="tal">{row.trains ? number(row.trains) : "–"}</td>
      <td className="tal">{row.questions ? String(row.questions) : "–"}</td>
      <td>
        {home ? <span className="liten">Planeras i {home} · {start}</span> :
          <nav aria-label={`Planering för ${meet.name}`}>
            {planningTabs(null, meet.id).map(([title, link]) => <a key={link} href={link}>{title}</a>)}
          </nav>}
      </td>
    </tr>
  );
});

export function TraffarPage({ admin, person = false, idMeets = null, meets, onCreate, now }: TraffarProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const needle = fold(query.trim());
  const matches = (meets ?? []).filter(row => fold(row.meet.name).includes(needle));
  const trial = fold("Provbanan").includes(needle);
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
  const showNew = () => {
    const target = document.getElementById(admin ? "new-name" : "ny-rubrik");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  };
  return (
    <div className="traffar">
      <div className="sidrubrik">
        <h1>Träffar <span id="meet-count" className="antal">{meets ? meets.length + 1 : ""}</span></h1>
        <span className="under">{noPlan ? "Det finns ingen planerad träff här ännu." : "Öppna en plan utan att påverka trafiken i Drift."}</span>
        {admin || person ? (
          <button type="button" className="primar" onClick={showNew} aria-controls="ny">
            {admin ? "Ny träff" : "Träffar i ID"}
          </button>
        ) : null}
      </div>
      <section className="kort traffkort" aria-label="Hitta en träff">
        <div className="traffilter" hidden={noPlan && !query && filter === "all"}>
          <input id="sok-traff" type="search" autoComplete="off" placeholder="Sök träff" aria-label="Sök träff"
            value={query} onChange={event => setQuery(event.target.value)} />
          <div role="group" aria-label="Visa träffar">
            {FILTERS.map(([id, label]) => (
              <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {label} {meets && <span>{totals[id]}</span>}
              </button>
            ))}
          </div>
          {query || filter !== "all" ? <button type="button" onClick={reset}>Visa alla</button> : null}
          <span className="traffantal" role="status">{meets ? `${count} av ${meets.length + 1} träffar` : "Hämtar träffarna …"}</span>
        </div>
        <table className="tabell trafflista" aria-label="Träffar">
          <thead>
            <tr>
              <th scope="col">Träff</th>
              <th scope="col">Läge</th>
              <th scope="col">Underlag</th>
              <th scope="col">Senaste version</th>
              <th scope="col" className="tal">Platser</th>
              <th scope="col" className="tal">Tåg</th>
              <th scope="col" className="tal">Frågor</th>
              <th scope="col">Öppna i Planering</th>
            </tr>
          </thead>
          <tbody id="meets">
            {meets === null ? (
              <tr><td colSpan={8} className="tom">Hämtar träffarna …</td></tr>
            ) : !count ? (
              <tr><td colSpan={8} className="tom">Ingen träff passar din sökning. Ändra sökningen eller välj Visa alla.</td></tr>
            ) : (
              <>
                {rows.map(row => (
                  <MeetRow key={row.meet.id} row={row} current={now?.meet_id === row.meet.id ? now : undefined} />
                ))}
                {trial && (filter === "all" || filter === "trial") ? (
                  <tr>
                    <td><a href="/provbanan">Provbanan</a><div className="liten">Inbyggd provbana · Alltid</div></td>
                    <td><span className="planlage">{now?.meet_id !== "provbanan" ? "Prov" : now.leader ? "Prov · Senast följd" : "Prov · I Drift här"}</span></td>
                    <td className="svag">–</td>
                    <td>Version {PROVBANAN.version}</td>
                    {/* The built-in package has four stations and a halt (contracts/examples/provbanan.meet.json). */}
                    <td className="tal">5</td>
                    <td className="tal">10</td>
                    <td className="tal">–</td>
                    <td className="liten">På Provbanan övar du i Drift. Den har ingen plan med egna flikar.</td>
                  </tr>
                ) : null}
              </>
            )}
          </tbody>
        </table>
        {noPlan && (
          <section className="traffexempel" aria-labelledby="exempel-rubrik">
            <h2 id="exempel-rubrik">Så ser en planerad träff ut</h2>
            <p>När du öppnar en plan får du flikarna Data, Bana, Graf, Versioner, Förarna och Klockan.</p>
            <p className="liten">Provbilder i specifikationen. Länkarna öppnas i en ny flik och kräver internet.</p>
            <nav aria-label="Provbilder i specifikationen">
              {examples.map(([id, title]) => (
                <a key={id} href={`https://platform.trainmeet.app/spec#doc-${id}`} target="_blank" rel="noreferrer">{title}</a>
              ))}
            </nav>
          </section>
        )}
      </section>
      {admin ? <NewMeetCard onCreate={onCreate} /> : person ? <FromIdCard choices={idMeets} onCreate={onCreate} /> : <p className="liten">Logga in för att skapa en träff.</p>}
    </div>
  );
}

/** Ny träff for someone logged in with TrainMeet ID (ID10, PLAN-19): the hub's meet is made
 * from a meet in ID where they are the club's admin or the organizer, and linked to it. The roles
 * there decide who plans it and who runs it. */
export function FromIdCard({ choices, onCreate }: { choices: IdMeetChoice[] | null; onCreate?: (fresh: NewMeet) => void }) {
  return (
    <section className="kort" id="ny" aria-labelledby="ny-rubrik">
      <h2 id="ny-rubrik" tabIndex={-1}>Ny träff ur TrainMeet ID</h2>
      <p className="liten">Träffarna i TrainMeet ID där du är arrangör eller klubbens administratör. Rollerna där bestämmer vem som planerar träffen och vem som kör den.</p>
      <ul id="id-meets" className="lista">
        {choices === null ? (
          <li className="tom">Hämtar träffarna i ID …</li>
        ) : choices.length === 0 ? (
          <li className="tom">Du är inte arrangör för någon träff i TrainMeet ID. Arrangören eller klubbens administratör delar ut rollen där.</li>
        ) : (
          choices.map((choice) => (
            <li key={choice.id}>
              <div className="vem">
                <b>{choice.name}</b>
                <span className="liten">{`${choice.club_name} · ${choice.starts_on} – ${choice.ends_on}`}</span>
              </div>
              <div className="kontroller">
                {choice.hub_meet ? (
                  <a href={`/planering/${encodeURIComponent(choice.hub_meet)}`}>Öppna</a>
                ) : (
                  <button type="button" className="primar" onClick={() => onCreate?.({ name: choice.name, country: "se", first_date: choice.starts_on, last_date: choice.ends_on, id_meet: choice.id })}>
                    Skapa träffen i hubben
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

function NewMeetCard({ onCreate }: { onCreate?: (fresh: NewMeet) => void }) {
  const [name, setName] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [country, setCountry] = useState<NewMeet["country"]>("se");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onCreate?.({ name, country, first_date: first || null, last_date: last || null, id_meet: null });
  };
  return (
    <section className="kort" id="ny" aria-labelledby="ny-rubrik">
      <h2 id="ny-rubrik">Ny träff</h2>
      <form id="new-meet" className="formular" onSubmit={submit}>
        <label>
          Namn <input id="new-name" maxLength={120} required autoComplete="off" placeholder="Värnamo Moduldagar" value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="rad">
          <label>
            Första dagen <input id="new-first" type="date" value={first} onChange={(event) => setFirst(event.target.value)} />
          </label>
          <label>
            Sista dagen <input id="new-last" type="date" value={last} onChange={(event) => setLast(event.target.value)} />
          </label>
          <label>
            Land{" "}
            <select id="new-country" value={country} onChange={(event) => setCountry(event.target.value as NewMeet["country"])}>
              {Object.entries(COUNTRIES).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button type="submit" className="primar">
          Skapa träffen
        </button>
      </form>
    </section>
  );
}
