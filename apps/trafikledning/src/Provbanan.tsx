import { commandId, TrackQuestions } from "@trainmeet/design";
import { clockText, type Now, type Package } from "@trainmeet/hubben";
import exercise from "../../../contracts/examples/provbanan.meet.json";
import { TEXT, TrafficLine } from "./Deltagare";
import { PracticeLine } from "./StartPage";
import { useCallback, useEffect, useRef, useState } from "react";
import { PREVIEW_TIMEOUT, Problem, provbanan, type Client, type Command, type CoupleTrack, type Preview, type PreviewCase, type PreviewClients, type PreviewLeg } from "./api";
import { LANGUAGES, SIDES } from "./drift";
import { ExitQuestions } from "./Klienter";
import { Select } from "./ui";
import { LANGUAGE, t } from "./i18n";

// Provbanan (steg 2): try Drift on four places with Monday's ten trains, acting from the place
// named on each button. Each browser has its own run, kept for a day (H51); boxes, TKL and the
// TMBox app join it with its code. The same as the old page (hub/static/provbanan.js).

const REASONS: Record<string, string> = {
  get invalid_departure() { return t("Tåget har redan kört den här sträckan."); },
  get call_already_requested() { return t("Tåget har redan en pågående klarering."); },
  get channel_occupied() { return t("Sträckan är upptagen."); },
};
const CASES: Record<string, string> = { get waiting() { return t("Väntar på svar"); }, get approved() { return t("Klart"); }, get rejected() { return t("Nekad"); }, get cancelled() { return t("Återkallad"); } };
const KINDS: Record<string, string> = { tkl: "TKL", get tmbox_app() { return t("TMBox-appen"); }, get dispatch() { return t("Trafikledningen"); } };
const APPROVAL: Record<string, string> = { get waiting() { return t("Väntar på godkännande"); }, get approved() { return t("Godkänd för"); }, get refused() { return t("Nekad"); }, get revoked() { return t("Återkallad"); } };

const pad = (value: number) => String(value).padStart(2, "0");

/** The run's clock, going on between the hub's answers at the run's speed. */
export function runClock(state: Preview, elapsedMs: number): string {
  const { clock } = state;
  const elapsed = clock.running ? elapsedMs / 1000 : 0;
  const minute = Math.floor((clock.seconds + elapsed * clock.speed) / 60) % 1440;
  return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}

export function legLabel(leg: PreviewLeg, places: Preview["places"]): string {
  return [leg.departure.departure ?? t("Utan avgångstid"), t("tåg {train}", { train: leg.train }), `${places[leg.departure.place]} → ${places[leg.arrival.place]}`].join(" · ");
}

export function legInfo(leg: PreviewLeg, state: Preview): string {
  const mode = state.sections[leg.section] === "direct" ? t("Direktklarering") : t("Begärd klarering");
  const track = leg.arrival.track ? t(" · planerat ankomstspår {track}", { track: leg.arrival.track }) : "";
  const status = leg.complete ? t(" · framme") : leg.blocked ? ` · ${REASONS[leg.blocked] ?? leg.blocked}` : "";
  return mode + track + status;
}

const isActive = (item: PreviewCase) => !item.arrived && (item.status === "waiting" || item.status === "approved");

/** The cases still going on first, then the last five finished, newest first. */
export function shownCases(cases: PreviewCase[]): PreviewCase[] {
  const active = cases.filter(isActive);
  const finished = cases.filter((item) => !isActive(item)).slice(-5).reverse();
  return [...active, ...finished];
}

export const caseStatus = (item: PreviewCase) => (item.arrived ? t("Ankommen") : item.departed ? t("På väg") : (CASES[item.status] ?? item.status));

/** What can be done with a case now, and from which place. */
export function caseActions(item: PreviewCase, places: Preview["places"]): { label: string; place: string; action: string; payload: Record<string, unknown>; checked: boolean }[] {
  const to = item.to_place;
  const from = item.from_place;
  const actions = [];
  if (item.status === "waiting") {
    actions.push({ label: t("{v}: Ge klart", { v: places[to] ?? "" }), place: to, action: "clearance.response", payload: { clearance_id: item.id, approved: true }, checked: true });
    actions.push({ label: t("{v}: Neka", { v: places[to] ?? "" }), place: to, action: "clearance.response", payload: { clearance_id: item.id, approved: false }, checked: true });
  }
  if (!item.departed && (item.status === "waiting" || item.status === "approved")) {
    actions.push({ label: t("{v}: Återkalla", { v: places[from] ?? "" }), place: from, action: "clearance.cancel", payload: { clearance_id: item.id }, checked: true });
  }
  if (item.status === "approved" && !item.departed) {
    actions.push({ label: t("{v}: Avgå", { v: places[from] ?? "" }), place: from, action: "train.departed", payload: { call: item.departure }, checked: false });
  }
  if (item.departed && !item.arrived) {
    actions.push({ label: t("{v}: Ankom", { v: places[to] ?? "" }), place: to, action: "train.arrived", payload: { call: item.arrival }, checked: false });
  }
  return actions;
}

// This exact sample is validated in contracts/tests/test_meet.py and served by
// hub.provbanan. JSON imports omit defaults such as requires_hub.
const practice = exercise as unknown as Package;

export function practicePicture(state: Preview): Now | null {
  const p = state.picture;
  if (!p || p.meet_id !== practice.meet.id || p.meet_id !== state.context.meet_id ||
      p.version !== state.context.version || p.game_day !== state.context.game_day ||
      p.traffic_day !== state.traffic_day || p.run_key != null ||
      p.clock?.time !== state.clock.time || p.clock?.seconds !== Math.floor(state.clock.seconds) ||
      p.clock?.running !== state.clock.running || p.clock?.speed !== state.clock.speed ||
      !Array.isArray(p.legs) || !Array.isArray(p.clearances)) return null;
  return p;
}

export type ProvbananProps = {
  /** For tests: the run and its clients, without asking the hub. */
  initial?: { state: Preview | null; clients: PreviewClients | null };
};

export function ProvbananPage({ initial }: ProvbananProps) {
  const [state, setState] = useState<Preview | null>(initial?.state ?? null);
  const [loaded, setLoaded] = useState(Boolean(initial));
  const [clients, setClients] = useState<PreviewClients | null>(initial?.clients ?? null);
  const [unreachable, setUnreachable] = useState(false);
  const [notice, setNotice] = useState("");
  const [chosen, setChosen] = useState("");
  const [speed, setSpeed] = useState(initial?.state ? String(initial.state.clock.speed) : "");
  const [shownSpeed, setShownSpeed] = useState(initial?.state?.clock.speed ?? null);
  const updated = useRef(0);
  const busy = useRef(false);
  const changes = useRef(0);
  const clientReads = useRef({ sent: 0, shown: 0 });
  const [, setTick] = useState(0);

  const show = useCallback((next: Preview) => {
    updated.current = performance.now();
    setUnreachable(false);
    setState(next);
  }, []);

  const clearRun = useCallback(() => {
    // Neither a pending read nor a late assignment belongs to the next run.
    changes.current++;
    clientReads.current = { sent: 0, shown: 0 };
    setClients(null);
    setChosen("");
    setShownSpeed(null);
    setSpeed("");
    setState(null);
    setUnreachable(false);
  }, []);

  const readClients = useCallback(async () => {
    const run = clientReads.current;
    const id = ++run.sent;
    try {
      const next = await provbanan.clients();
      if (run !== clientReads.current || id <= run.shown) return;
      run.shown = id;
      setClients(next);
    } catch {
      if (run !== clientReads.current || id <= run.shown) return;
      run.shown = id;
      setClients(null);
    }
  }, []);

  // One thing at a time, as on the old page; a new run starts from nothing.
  const request = useCallback(
    async (action: () => Promise<Preview>, fresh = false) => {
      if (busy.current) return;
      busy.current = true;
      changes.current++;
      setNotice("");
      try {
        const next = await action();
        if (fresh) {
          clearRun();
          setLoaded(true);
          void readClients();
        }
        show(next);
      } catch (error) {
        if (error instanceof Problem && error.status > 0 && error.status < 500) {
          setNotice(error.message);
        } else {
          // A lost answer to a POST does not mean the hub did nothing. Read,
          // never repeat the action or offer another start before checking.
          if (fresh) clearRun();
          setUnreachable(true);
          setLoaded(false);
          setNotice(t("Svaret saknades. Kontrollera läget innan du väljer igen."));
        }
      } finally {
        busy.current = false;
      }
    },
    [show, readClients, clearRun],
  );

  // A 404 from the run itself means this browser no longer has an exercise.
  // Silence (or a 404 for a single box) cannot tell us that.
  const running = state !== null;
  useEffect(() => {
    if (initial || (loaded && !running)) return;
    let sent = 0, seen = 0, stopped = false;
    const read = async () => {
      if (busy.current || stopped) return;
      const before = changes.current;
      const id = ++sent;
      const outdated = () => stopped || before !== changes.current || id <= seen;
      try {
        const found = await provbanan.state();
        if (outdated()) return;
        seen = id;
        setLoaded(true);
        if (found) {
          show(found);
          if (!running) void readClients();
        } else {
          stopped = true;
          clearRun();
          if (running) setNotice(t("Provkörningen är inte längre tillgänglig i den här webbläsaren."));
        }
      } catch {
        if (outdated()) return;
        seen = id;
        setUnreachable(true);
      }
    };
    if (!loaded) void read();
    const poll = window.setInterval(() => {
      if (busy.current || stopped) return;
      void read();
      if (running) void readClients();
    }, 2000);
    const clock = window.setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => {
      stopped = true;
      window.clearInterval(poll);
      window.clearInterval(clock);
    };
  }, [initial, loaded, running, show, readClients, clearRun]);

  const elapsed = performance.now() - updated.current;
  const stale = unreachable || (!initial && running && elapsed >= PREVIEW_TIMEOUT);
  const changeClient = (change: PreviewAction) => {
    const run = clientReads.current;
    void act(change, next => {
      if (run !== clientReads.current) return;
      run.shown = ++run.sent;
      setClients(next);
    }, text => { if (run === clientReads.current) setNotice(text); });
  };

  if (state && state.clock.speed !== shownSpeed) {
    setShownSpeed(state.clock.speed);
    setSpeed(String(state.clock.speed));
  }
  const legs = state?.legs ?? [];
  // The chosen leg stays chosen, also when it can no longer be asked for; at first, and when it
  // is gone, the first one that can be.
  const found = legs.find((leg) => leg.departure.id === chosen);
  const selected = found ?? legs.find((leg) => !leg.blocked) ?? null;
  if (!found && selected) setChosen(selected.departure.id);

  const command = (place: string, action: string, payload: Record<string, unknown>, item?: PreviewCase) => {
    if (!state) return;
    const body = {
      protocol: "trainmeet.station/1",
      message_id: commandId(),
      client_id: `prov-${place}`,
      place,
      context: state.context,
      action,
      payload,
      expected_revision: item ? { scope: "case", key: item.id, value: item.revision } : null,
    } as unknown as Command;
    void request(() => provbanan.command(body));
  };

  const start = () => void request(() => provbanan.start(), true);

  // H51. Never substitute the meet shown in the header. It can have the same name.
  const picture = state && practicePicture(state);
  return (
    <div className="prov">
      <section className="kort provhuvud" aria-labelledby="prov-titel">
        <div>
          <p className="tm-overrubrik">{t("Egen provkörning")}</p>
          <h1 id="prov-titel">Provbanan</h1>
          <p className="ingress">{state ? t("Knapparna gäller bara din övning.") : t("Prova Drift med måndagens tio tåg. Du kan öva utan att logga in. Träffen i Drift påverkas inte.")}</p>
          {loaded && !state && (
            <button id="start" type="button" className="primar" onClick={start}>
              {t("Starta provkörning")}
            </button>
          )}
        </div>
        {!state ? (
          <div className="ovningsbana"><PracticeLine /></div>
        ) : (
          <fieldset className="provur" aria-label={t("Provkörningens tid")} disabled={stale}>
            <div className="provtid">
              <output id="run-clock" className="provklocka" aria-label={t("Provkörningens klocka")}>
                {picture ? clockText(picture, stale ? 0 : elapsed) : runClock(state, stale ? 0 : elapsed)}
              </output>
              {stale ? <span>{t("Senast bekräftad tid")}</span> : (
                <span data-running={state.clock.running}>{state.clock.running ? t("Går") : t("Står still")} · ×{state.clock.speed}</span>
              )}
            </div>
            <div className="rad">
              <button id="toggle-clock" className="primar" type="button" onClick={() => void request(() => provbanan.clock({ action: state.clock.running ? "stop" : "start", speed: null, time: null, game_day: null, jump: null }))}>
                {state.clock.running ? t("Stanna klockan") : t("Starta klockan")}
              </button>
              <label>
                {t("Hastighet")} <input id="speed" type="number" min={0.1} max={60} step={0.1} value={speed} onChange={(event) => setSpeed(event.target.value)} />
              </label>
              <button
                id="set-speed"
                type="button"
                onClick={(event) => {
                  const field = event.currentTarget.parentElement?.querySelector<HTMLInputElement>("#speed");
                  if (field && !field.reportValidity()) return;
                  if (speed) void request(() => provbanan.clock({ action: "speed", speed: Number(speed), time: null, game_day: null, jump: null }));
                }}
              >
                {t("Spara hastighet")}
              </button>
            </div>
          </fieldset>
        )}
        <p id="notice" className="meddelande" role="status" aria-live="polite">
          {stale ? t("Kontakten med Hubben bröts. Försöker igen …") : notice}
        </p>
      </section>
      {state && (
        <>
          {picture ? (
            <TrafficLine now={picture} pkg={practice} t={TEXT[LANGUAGE]} language={LANGUAGE} elapsedMs={elapsed} stale={stale} />
          ) : (
            <p className="liten">{t("Banbilden saknas för den här övningen. Följ tågen under Klareringar.")}</p>
          )}
          <fieldset id="run" aria-label={t("Din provkörning")} disabled={stale}>
            <section className="kort" aria-labelledby="prov-tidtabell">
              <h2 id="prov-tidtabell">{t("Tidtabell och klarering")}</h2>
              <p className="ingress">{t("101 från Norrby behöver svar från Åsen. För 102 från Sjövik gäller direktklarering.")}</p>
              <div className="rad">
                <label>
                  {t("Avgång")}{" "}
                  <select id="leg" value={selected?.departure.id ?? ""} onChange={(event) => setChosen(event.target.value)}>
                    {legs.map((leg) => (
                      <option key={leg.departure.id} value={leg.departure.id}>
                        {legLabel(leg, state.places)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  id="request"
                  className="primar"
                  type="button"
                  disabled={!selected || Boolean(selected.blocked)}
                  onClick={() => selected && command(selected.departure.place, "clearance.request", { call: selected.departure.id, section: selected.section, clearance_id: commandId() })}
                >
                  {t("Begär klarering")}
                </button>
              </div>
              <p id="leg-info" className="liten">
                {selected ? legInfo(selected, state) : ""}
              </p>
            </section>
            <section className="kort" aria-labelledby="prov-folj">
              <h2 id="prov-folj">{t("Klareringar")}</h2>
              <ul id="cases" className="lista">
                {state.cases.length ? (
                  shownCases(state.cases).map((item) => (
                    <li key={item.id}>
                      <div className="vem">
                        <b>{t("Tåg {train} · {v} → {v2}", { train: item.train, v: state.places[item.from_place] ?? "", v2: state.places[item.to_place] ?? "" })}</b>
                        <span className="liten">{caseStatus(item)}</span>
                      </div>
                      <div className="kontroller">
                        {caseActions(item, state.places).map((action) => (
                          <button key={action.label} type="button" onClick={() => command(action.place, action.action, action.payload, action.checked ? item : undefined)}>
                            {action.label}
                          </button>
                        ))}
                      </div>
                    </li>
                  ))
                ) : (
                  <li className="tom">{t("Välj en avgång och begär klarering. Då får du nästa val här.")}</li>
                )}
              </ul>
            </section>
            <section className="kort" aria-labelledby="prov-boxar">
              <h2 id="prov-boxar">{t("Boxar")}</h2>
              {stale || !clients ? (
                <p className="ingress">{t("Väntar på besked om boxarna.")}</p>
              ) : (
                <>
                  <p className="ingress">
                    {t("Öppna en box i en ny flik och anslut den med koden")} <strong id="join-code" className="tm-mono">{clients.code}</strong>{t(". Tilldela den sedan en driftplats här. En TKL eller TMBox-appen ansluter med samma kod och godkänns här.")}
                  </p>
                  <p>
                    <a id="box-link" className="tm-knapp" title={t("Öppnas i ny flik")} href={`/provbanan/box#kod=${clients.code}`} target="_blank" rel="noopener">
                      {t("Öppna en box")}
                    </a>
                  </p>
                  <ul id="clients" className="lista">
                    {clients.clients.length ? (
                      clients.clients.map((client) => <PreviewClient key={client.client_id} client={client} state={state} onChange={changeClient} />)
                    ) : (
                      <li className="tom">{t("Inga boxar anslutna ännu.")}</li>
                    )}
                  </ul>
                </>
              )}
            </section>
          </fieldset>
        </>
      )}
      <div className="provfot">
        <p className="liten">{t("Din provkörning sparas i ett dygn i den här webbläsaren.")}</p>
        {state && <button id="restart" type="button" disabled={stale} onClick={start}>{t("Ny provkörning")}</button>}
      </div>
    </div>
  );
}

type PreviewAction =
  | { action: "assign"; client: Client; place: string; side: Client["side"]; language: string }
  | { action: "approve"; client: Client; place: string }
  | { action: "revoke"; client: Client }
  | { action: "track"; client: Client; place: string; answer: CoupleTrack["answer"] }
  | { action: "exit"; client: Client; section: string; exit: string };

async function act(change: PreviewAction, setClients: (clients: PreviewClients) => void, setNotice: (text: string) => void) {
  setNotice("");
  try {
    const id = change.client.client_id;
    if (change.action === "assign") setClients(await provbanan.assign({ client_id: id, places: [change.place], side: change.side, language: change.language as never }));
    if (change.action === "approve") setClients(await provbanan.approve({ client_id: id, places: [change.place] }));
    if (change.action === "revoke") setClients(await provbanan.revoke({ client_id: id }));
    if (change.action === "track") setClients(await provbanan.coupleTrack({ client_id: id, place: change.place, answer: change.answer }));
    if (change.action === "exit") setClients(await provbanan.coupleExit({ client_id: id, section: change.section, exit: change.exit }));
  } catch (error) {
    if (error instanceof Problem) setNotice(error.message);
  }
}

/** A box gets a place, a side and a language; TKL and the TMBox app are approved (H31). */
function PreviewClient({ client, state, onChange }: { client: Client; state: Preview; onChange: (change: PreviewAction) => void }) {
  const places: [string, string][] = state.stations.map((id) => [id, state.places[id] ?? id]);
  const at = client.places ?? [];
  const [place, setPlace] = useState(at[0] ?? places[0]?.[0] ?? "");
  const [side, setSide] = useState<Client["side"]>(client.side);
  const [language, setLanguage] = useState<string>(client.language ?? "sv");
  const named = at.map((id) => state.places[id] ?? id).join(", ");
  if (client.kind === "tmbox_web") {
    const where = at.length ? t("Tilldelad {named}{v}", { named, v: client.side === "both" ? "" : ` · ${SIDES[client.side].toLowerCase()}` }) : t("Väntar på tilldelning");
    const size = client.display ? ` · ${client.display.cols}×${client.display.rows}` : "";
    return (
      <li>
        <div className="vem">
          <b>{client.name}</b>
          <span className="liten">{where + size}</span>
        </div>
        <div className="kontroller">
          <Select label={t("Driftplats för {name}", { name: client.name })} options={places} value={place} onChange={setPlace} />
          {/* Left and right as the box shows the place; both, the default, is the whole place. */}
          <Select label={t("Sida för {name}", { name: client.name })} options={Object.entries(SIDES)} value={side} onChange={(value) => setSide(value as Client["side"])} />
          <Select label={t("Språk för {name}", { name: client.name })} options={Object.entries(LANGUAGES)} value={language} onChange={setLanguage} />
          <button type="button" onClick={() => onChange({ action: "assign", client, place, side, language })}>
            {at.length ? t("Ändra") : t("Tilldela")}
          </button>
        </div>
      </li>
    );
  }
  return (
    <li className={client.status === "waiting" ? "vantar" : undefined}>
      <div className="vem">
        <b>{`${client.name} (${KINDS[client.kind] ?? client.kind})`}</b>
        <span className="liten">{(APPROVAL[client.status] ?? client.status) + (client.status === "approved" ? ` ${named}` : "")}</span>
      </div>
      <div className="kontroller">
        {client.status === "approved" ? (
          <button type="button" className="fara" onClick={() => onChange({ action: "revoke", client })}>
            {t("Återkalla")}
          </button>
        ) : (
          <>
            <Select label={t("Driftplats för {name}", { name: client.name })} options={places} value={place} onChange={setPlace} />
            <button type="button" onClick={() => onChange({ action: "approve", client, place })}>
              {t("Godkänn")}
            </button>
          </>
        )}
      </div>
      <TrackQuestions
        questions={client.track_questions}
        placeName={(place) => state.places[place] ?? place}
        onAnswer={(place, answer) => onChange({ action: "track", client, place, answer })}
      />
      <ExitQuestions client={client} onAnswer={(section, exit) => onChange({ action: "exit", client, section, exit })} />
    </li>
  );
}
