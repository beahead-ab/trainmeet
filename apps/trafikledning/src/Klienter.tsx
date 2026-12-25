import { TrackQuestions } from "@trainmeet/design";
import { SlappIn } from "./SlappIn";
import { Fjarrstyrning, remoteStations, type StationAction } from "./Fjarrstyrning";
import { useRef, useState } from "react";
import type { Automation, Client, CoupleTrack, LetIn, Now } from "./api";
import { APPROVAL, clientGroups, KINDS, LANGUAGES, SIDES, VIEWS, clientDetails, contactAge, lostContact, modeText, placeName, waits, wantedRows, type ClientGroup } from "./drift";
import { Chip, Chips, LoginFirst, Select } from "./ui";
import { t } from "./i18n";

// Klienter (S3, TRAFIK-04): boxes, TKL and screens, with the new ones under Väntar. Godkänn a
// TKL for a place, give a box its place, side and language, give a screen its view, and take
// a key back (H31). A TKL that wants several driftplatser, a station and its parts, has a row
// per driftplats, each approved or refused on its own (TRAFIK-35). A remote interlocking (TKL47)
// is approved the same way for the driftplatser in its remote area (TRAFIK-34). Only for the
// administrator.

export type ClientAction =
  | { action: "assign"; client_id: string; places: string[]; side: Client["side"]; language: string }
  | { action: "approve"; client_id: string; places: string[] }
  | { action: "refuse"; client_id: string; places: string[] }
  | { action: "revoke"; client_id: string }
  | { action: "view"; client_id: string; view: string }
  | ({ action: "track" } & CoupleTrack)
  | { action: "exit"; client_id: string; section: string; exit: string };

type Question = NonNullable<Client["questions"]>[number];

const SIDE_WORD: Record<string, string> = { get left() { return t("vänster"); }, get right() { return t("höger"); } };

/** Hubben frågar om en utfart (H26, TRAFIK-05): stationen i TKL eller trafikledningen här
 * svarar, och det första svaret gäller. */
export function ExitQuestions({ client, onAnswer }: { client: Client; onAnswer: (section: string, exit: string) => void }) {
  const questions = client.questions ?? [];
  if (!questions.length) return null;
  return (
    <div className="utfartsfragor">
      {questions.map((question: Question) => (
        <div key={question.section} className="utfartsfraga">
          <p>
            <b>{t("Hubben frågar:")}</b> {t("Vilken utfart går mot {other_name}?", { other_name: question.other_name })}
            {question.side ? <span className="liten">{t(" Sträckan ligger åt {v}.", { v: SIDE_WORD[question.side] ?? question.side })}</span> : null}
          </p>
          <div className="kontroller">
            {question.alternatives.map((choice) => (
              <button key={choice.exit} type="button" onClick={() => onAnswer(question.section, choice.exit)}>
                {choice.name ? `${choice.exit} · ${choice.name}` : choice.exit}
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="liten">{t("Stationen kan också svara i TKL. Det första svaret gäller hela träffen.")}</p>
    </div>
  );
}

export type KlienterProps = {
  admin: boolean;
  now: Now | null;
  clients: Client[];
  group?: ClientGroup;
  automation?: Automation | null;
  onPlace?: StationAction | undefined;
  navigate: (href: string) => void;
  onChange?: (change: ClientAction) => void | Promise<void>;
  /** What the hub said no to, said on the page. */
  onMessage?: (text: string) => void;
  /** Given in tests; the page reads it from the hub itself. */
  letIn?: LetIn[];
};

export function KlienterPage({ admin, now, clients, automation, onPlace, group: initial = "all", navigate, onChange, onMessage, letIn }: KlienterProps) {
  const [group, setGroup] = useState<ClientGroup>(initial);
  const pending = useRef(new Set<string>());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const send = async (change: ClientAction) => {
    const id = change.client_id;
    if (pending.current.has(id)) return;
    pending.current.add(id);
    setBusy(new Set(pending.current));
    try {
      await onChange?.(change);
    } finally {
      pending.current.delete(id);
      setBusy(new Set(pending.current));
    }
  };
  if (!admin) {
    return (
      <>
        <LoginFirst navigate={navigate} />
      </>
    );
  }
  // A filter never hides a request. Rows stay mounted while the list refreshes.
  const waiting = clients.filter(waits);
  const onlyRemote = waiting.length > 0 && waiting.every(client => client.kind === "remote");
  const other = clients.filter((client) => !waits(client));
  const test = clientGroups().find(([key]) => key === group)?.[2] ?? (() => true);
  const shown = other.filter(test);
  const remote = now && remoteStations(now, clients, automation);
  // Keep the usual client list first if only neighbouring stations are involved.
  const overview = now && remote?.stations.length ? (
    <Fjarrstyrning key={now.run_key} now={now} {...remote} clients={clients} onPlace={onPlace} />
  ) : null;
  // Keep the open selection across status updates. A changed assignment resets the editor.
  const row = (client: Client) => (
    <ClientRow
      key={JSON.stringify([client.client_id, client.places, client.side, client.language, client.view])}
      client={client} now={now} busy={busy.has(client.client_id)} onChange={send}
    />
  );
  const jump = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    target.focus({ preventScroll: true });
    const header = document.querySelector(".hubbhuvud")?.getBoundingClientRect().bottom ?? 0;
    window.scrollBy(0, target.getBoundingClientRect().top - Math.max(0, header) - 12);
  };
  return (
    <>
      <div className="klientintro">
        <div className={remote?.hasPanel ? "sidrubrik fjarrintro" : "sidrubrik"}>
          <h1>{remote?.hasPanel ? t("Klienter · fjärrstyrning") : t("Klienter")}</h1>
          {remote?.hasPanel
            ? <p>{t("Godkänn fjärrställverket för de stationer som ingår i fjärrområdet. Här kan du också ta över en station och lämna tillbaka den.")}</p>
            : <span className="liten">{t("Allt som är anslutet till träffen")}</span>}
        </div>
        {now && <nav className="klientgenvagar" aria-label={t("På sidan")}>
          {overview && <button type="button" onClick={() => jump("fjarr-rubrik")}>{t("Fjärrstyrning")}</button>}
          <button type="button" onClick={() => jump("client-places-title")}>{t("Driftplatser")}</button>
          <button type="button" onClick={() => jump("slapp-in-rubrik")}>{t("Släpp in")}</button>
        </nav>}
      </div>
      {waiting.length > 0 && (
        <section className={onlyRemote ? "klientko fjarrko" : "klientko"} aria-labelledby="queue-title">
          <div className="ko-rubrik">
            <h2 id="queue-title" aria-live="polite">{t("Väntar")} <span>{waiting.length}</span></h2>
            {!onlyRemote && <span className="liten">{t("Godkänn ställverk, tilldela boxar och välj vy för skärmar.")}</span>}
          </div>
          <ul id="waiting-clients" className="lista">{waiting.map(row)}</ul>
        </section>
      )}
      {remote?.hasPanel && overview}
      <div className="klientgrid">
        <section className="klientlista" aria-label={t("Övriga klienter")}>
          <Chips label={t("Visa")}>
            {clientGroups().map(([key, label, matches]) => (
              <Chip key={key} label={label} pressed={group === key} onClick={() => setGroup(key)} count={other.filter(matches).length} />
            ))}
          </Chips>
          <table id="clients" aria-label={t("Övriga klienter")}>
            <thead>
              <tr>
                {[t("Klient"), t("Typ"), t("Kopplad till"), "Status", t("Senast"), t("Åtgärd")].map(label => <th scope="col" key={label}>{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {shown.length ? shown.map(row) : (
                <tr><td className="tom" colSpan={6}>{group === "all" ? t("Inga övriga klienter. Anslut finns i sidhuvudet.") : t("Inga klienter i den här gruppen.")}</td></tr>
              )}
            </tbody>
          </table>
        </section>
        {now && <Places now={now} clients={clients} automation={automation} />}
      </div>
      {!remote?.hasPanel && overview}
      {now && <SlappIn run={now.run_key} initial={letIn} onMessage={onMessage} />}
    </>
  );
}

/** Only Drift knows who actually operates a place. A granted key alone is not contact. */
function Places({ now, clients, automation }: { now: Now; clients: Client[]; automation?: Automation | null }) {
  const name = (id: string) => clients.find((client) => client.client_id === id)?.name ?? t("Okänd klient");
  const halts = Object.values(automation?.halts ?? {});
  return (
    <aside className="klientplatser" aria-labelledby="client-places-title">
      <h2 id="client-places-title" tabIndex={-1}>{t("Driftplatser")} <span className="liten">{t("{v} i planen", { v: now.places.length + halts.length })}</span></h2>
      <ul>
        {now.places.map(({ place, name: title }) => {
          const status = automation?.places?.find((item) => item.place === place);
          const present = (status?.present ?? []).filter((id) => id !== status?.controller && id !== status?.operator);
          const waiting = clients.filter(client => waits(client) && (
            client.wanted?.length ? client.wanted.some(p => p.status === "waiting" && p.place === place)
              : client.places?.includes(place)
          ));
          return (
            <li key={place} className={status?.mode}>
              <b>{title}</b>
              <span className="liten">{status ? modeText(status, name) : t("Status saknas")}</span>
              {present.length > 0 && <span className="liten">{present.map(name).join(", ")}</span>}
              {waiting.map(c => <span className="liten" key={c.client_id}>{t("{name} väntar", { name: c.name })}</span>)}
            </li>
          );
        })}
        {halts.length > 0 && <li><b>{halts.join(" · ")}</b><span className="liten">{t("Hållplats eller industri, ingen klarering")}</span></li>}
      </ul>
    </aside>
  );
}

/** Godkännande per driftplats (TRAFIK-35): the station's place and each part's, a row each. A
 * refused part does not stop the station. */
export function WantedPlaces({ client, now, onChange }: { client: Client; now: Now | null; onChange?: (change: ClientAction) => void }) {
  const rows = wantedRows(client, now);
  if (!rows.length) return null;
  return (
    <ul className="driftplatser" aria-label={t("Driftplatser för {name}", { name: client.name })}>
      {rows.map((row) => (
        <li key={row.place} className={row.status === "waiting" ? "vantar" : undefined}>
          <span className="vem">
            <b>{row.name}</b>
            <span className="liten">{[row.part, row.said].filter(Boolean).join(" · ")}</span>
          </span>
          <span className="kontroller">
            {row.approve && (
              <button type="button" aria-label={t("Godkänn {name}", { name: row.name })} onClick={() => row.approve && onChange?.(row.approve)}>
                {t("Godkänn")}
              </button>
            )}
            {row.refuse && (
              <button type="button" className="fara" aria-label={t("Neka {name}", { name: row.name })} onClick={() => row.refuse && onChange?.(row.refuse)}>
                {t("Neka")}
              </button>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function ClientRow({ client, now, busy, onChange }: { client: Client; now: Now | null; busy: boolean; onChange: (change: ClientAction) => void }) {
  const places: [string, string][] = (now?.places ?? []).map((place) => [place.place, place.name]);
  const at = client.places ?? [];
  const [place, setPlace] = useState(at[0] ?? places[0]?.[0] ?? "");
  const [others, setOthers] = useState(() => at.slice(1));
  const [side, setSide] = useState<Client["side"]>(client.side);
  const [language, setLanguage] = useState<string>(client.language ?? "sv");
  const [view, setView] = useState(client.view ?? "clock");
  const [editing, setEditing] = useState(false);
  const id = client.client_id;
  let controls;
  if (client.kind === "screen") {
    controls = (
      <>
        <Select label={t("Vy för {name}", { name: client.name })} options={Object.entries(VIEWS)} value={view} onChange={setView} />
        <button type="button" onClick={() => onChange({ action: "view", client_id: id, view })}>
          {client.view ? t("Byt vy") : t("Visa")}
        </button>
      </>
    );
  } else if (client.kind === "tmbox" || client.kind === "tmbox_web") {
    function firstPlace(next: string) {
      // Selecting a place already in the list swaps it with the first place.
      setOthers(selected => selected.map(key => key === next ? place : key));
      setPlace(next);
    }
    controls = (
      <>
        <Select label={t("Driftplats för {name}", { name: client.name })} options={places} value={place} onChange={firstPlace} />
        {places.length > 1 && (
          <details className="boxplatser">
            <summary>{t("Fler driftplatser")}{others.length > 0 && ` (${others.length})`}</summary>
            <div role="group" aria-label={t("Fler driftplatser för {name}", { name: client.name })}>
              <p className="liten">{t("Boxen börjar i {placeName}. Byt plats med C och D i översikten. A visar kön för alla valda platser.", { placeName: placeName(now, place) })}</p>
              {places.filter(([key]) => key !== place).map(([key, title]) => (
                <label key={key}>
                  <input type="checkbox" checked={others.includes(key)}
                    onChange={() => setOthers(selected => selected.includes(key) ? selected.filter(value => value !== key) : [...selected, key])} />
                  {title}
                </label>
              ))}
            </div>
          </details>
        )}
        <Select label={t("Sida för {name}", { name: client.name })} options={Object.entries(SIDES)} value={side} onChange={(value) => setSide(value as Client["side"])} />
        <Select label={t("Språk för {name}", { name: client.name })} options={Object.entries(LANGUAGES)} value={language} onChange={setLanguage} />
        <button type="button" disabled={!place} onClick={() => onChange({ action: "assign", client_id: id, places: [place, ...others], side, language })}>
          {at.length ? t("Ändra") : t("Tilldela")}
        </button>
      </>
    );
  } else if (client.status === "approved") {
    controls = (
      <button type="button" className="fara" onClick={() => onChange({ action: "revoke", client_id: id })}>
        {t("Återkalla")}
      </button>
    );
  } else if ((client.wanted ?? []).some((row) => row.status === "waiting")) {
    // The places it wants are answered a row each, below.
    controls = null;
  } else {
    controls = (
      <>
        <Select label={t("Driftplats för {name}", { name: client.name })} options={places} value={place} onChange={setPlace} />
        <button type="button" disabled={!place} onClick={() => onChange({ action: "approve", client_id: id, places: [place] })}>
          {t("Godkänn")}
        </button>
      </>
    );
  }
  // Approved places already have a column. Keep individual answers and parts visible.
  const showPlaces = waits(client) || client.wanted?.some(p => p.status !== "approved" || p.part_of);
  const extra = (
    <>
      {showPlaces && <WantedPlaces client={client} now={now} onChange={onChange} />}
      {client.kind === "remote" && (
        <p className="liten">{t("Du godkänner stationerna var för sig. Det ger bara rätt att ta emot dem. Varje station lämnar själv över.")}</p>
      )}
      <TrackQuestions
        questions={client.track_questions}
        placeName={(place) => placeName(now, place)}
        busy={busy}
        onAnswer={(place, answer) => onChange({ action: "track", client_id: id, place, answer })}
      />
      <ExitQuestions client={client} onAnswer={(section, exit) => onChange({ action: "exit", client_id: id, section, exit })} />
    </>
  );
  if (waits(client)) return (
    <li className="vantar" inert={busy}>
      <div className="vem">
        <b>{client.name}</b>
        <span className="liten">{clientDetails(client, now)}</span>
      </div>
      <div className="kontroller">{controls}</div>
      {extra}
    </li>
  );
  const assigned = client.status === "approved";
  const box = client.kind === "tmbox" || client.kind === "tmbox_web";
  const editable = box || client.kind === "screen" || (!assigned && !client.wanted?.length);
  const link = client.kind === "screen" ? (client.view && (VIEWS[client.view] ?? client.view))
    : assigned ? at.map(key => placeName(now, key)).join(" + ") : "";
  const remote = client.controls?.map(key => placeName(now, key)).join(", ");
  const active = assigned && client.in_contact === true;
  const status = lostContact(client) ? t("Kontakt saknas")
    : active && client.kind === "screen" ? t("Visar")
    : active && (box || client.kind === "tmbox_app") ? t("Ansluten") : APPROVAL[client.status];
  const more = client.kind === "remote" || Boolean(client.track_questions?.length || client.questions?.length || showPlaces);
  return (
    <>
      <tr className="klientrad" inert={busy}>
        <th scope="row">
          <b>{client.name}</b>
          {client.display && <span className="liten">{client.display.cols}×{client.display.rows}</span>}
        </th>
        <td>{KINDS[client.kind]}</td>
        <td>
          {link || "–"}
          {box && <span className="liten">{[SIDES[client.side], client.language && LANGUAGES[client.language]].filter(Boolean).join(" · ")}</span>}
          {remote && <span className="liten">{t("Fjärrstyr {remote}", { remote })}</span>}
        </td>
        <td><span className={"klientstatus" + (lostContact(client) ? " tappad" : active ? " ansluten" : "")}>{status}</span></td>
        <td className="liten"><span className="smal">{t("Senast")} </span>{contactAge(client)}</td>
        <td>{client.kind === "screen" && !client.view ? <div className="kontroller">{controls}</div> : editable ? (
          <button type="button" aria-expanded={editing} aria-label={t("{v} för {name}", { v: editing ? t("Stäng") : t("Ändra"), name: client.name })} onClick={() => setEditing(!editing)}>
            {editing ? t("Stäng") : t("Ändra")}
          </button>
        ) : assigned ? controls : null}</td>
      </tr>
      {(editing || more) && (
        <tr className="klientval" inert={busy}>
          <td colSpan={6}>
            {editing && <div className="kontroller">{controls}</div>}
            {extra}
          </td>
        </tr>
      )}
    </>
  );
}
