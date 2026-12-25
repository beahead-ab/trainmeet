import { tr } from "./i18n";
// Studio › Prova (#85 del c, STUDIO-05, STUDIO-12, STUDIO-21, STUDIO-27): TKL's simulator runs a
// train through every train route and every shunting route, one at a time from a clean state, in
// the background. At level 3 against the pretend LocoNet, at level 1–2 with Kör. The page shows the
// progress, the routes with the failures first, and a click on a route lights it on the panel as
// Spårplan does. When every route has passed the station is Klart and Ställverket opens without
// its note. With LocoNet connected to the layout, Provkör sets each route on the real layout and
// asks the owner. Prova connects only to a preview run in the hub, never to a real meet.
import { useCallback, useEffect, useRef, useState } from "react";
import type { components } from "../../../contracts/tkl";
import { api, call, TKL, type Connection, type Route, type TrackPlan } from "./api";
import "./prova.css";
import { PanelView } from "./Sparplan.tsx";

type Schemas = components["schemas"];
export type ProvaData = Schemas["trainmeet.tkl-1.prova"];
export type ProvaRoute = Schemas["trainmeet.tkl-1.prova.TklProvaRoute"];
export type ProvaWay = Schemas["trainmeet.tkl-1.prova.TklProvaWay"];
export type Provkor = Schemas["trainmeet.tkl-1.prova.TklProvkor"];
export type ProvkorAnswer = Schemas["trainmeet.tkl-1.provkor-answer"]["answer"];
export type Result = ProvaRoute["result"];

const P = `${TKL}/studio/prova`;
const POLL_MS = 500;

/** Every call Prova makes; the tests give their own. */
export type Calls = {
  view: () => Promise<ProvaData>;
  start: () => Promise<ProvaData>;
  stop: () => Promise<ProvaData>;
  provkorStart: () => Promise<ProvaData>;
  provkorAnswer: (answer: ProvkorAnswer, stepId: string) => Promise<ProvaData>;
  provkorStop: () => Promise<ProvaData>;
  plan: () => Promise<TrackPlan | null>;
  connection: () => Promise<Connection>;
  connect: (address: string, code: string) => Promise<Connection>;
};

export const provaCalls: Calls = {
  view: () => call<ProvaData>(P),
  start: () => call<ProvaData>(`${P}/start`, "POST"),
  stop: () => call<ProvaData>(`${P}/stop`, "POST"),
  provkorStart: () => call<ProvaData>(`${P}/provkor/start`, "POST"),
  provkorAnswer: (answer, stepId) => call<ProvaData>(`${P}/provkor/answer`, "POST", { answer, step_id: stepId }),
  provkorStop: () => call<ProvaData>(`${P}/provkor/stop`, "POST"),
  plan: () => api.stationModel(),
  connection: () => api.connection(),
  // Prova's own Anslut: only a preview run in Provbanan, with its code (STUDIO-12).
  connect: (address, code) => call<Connection>(`${TKL}/connection`, "POST", { address, code, prova: true }),
};

export const RESULT_LABEL: Record<Result, string> = { get passed() { return tr("Gick igenom"); }, get failed() { return tr("Gick inte"); }, get skipped() { return tr("Hoppades över"); } };
const RESULT_MARK: Record<Result, string> = { passed: "✓", failed: "✗", skipped: "–" };
const ORDER: Record<Result, number> = { failed: 0, skipped: 1, passed: 2 };

/** The routes that did not pass first, then the rest, each in the engine's order. */
export function failuresFirst<T extends { result: Result }>(routes: T[]): T[] {
  return routes
    .map((route, index) => ({ route, index }))
    .sort((a, b) => ORDER[a.route.result] - ORDER[b.route.result] || a.index - b.index)
    .map(({ route }) => route);
}

export function routeTitle(route: ProvaWay): string {
  return `${route.kind === "train" ? tr("Tågväg") : tr("Växlingsväg")} ${route.start} → ${route.end}`;
}

/** A route as the panel draws it, as Spårplan does. */
export function asRoute(route: ProvaWay): Route {
  return { kind: route.kind, start: route.start, end: route.end, pieces: route.pieces ?? [], positions: {}, turntable: null };
}

export const sameRoute = (a: ProvaWay | null, b: ProvaWay | null) => !!a && !!b && a.kind === b.kind && a.start === b.start && a.end === b.end;

// A new test may have identical route names. Retain only a result of the same
// session and source, never a simulator result in place of a physical one.
export function keepResult(way: ProvaWay | null, previous: ProvaData | null, next: ProvaData): ProvaWay | null {
  if (!way || !previous || next.invalidated) return null;
  const physical = previous.provkor.routes?.some(route => route === way);
  if (physical) {
    if (previous.provkor.finished !== next.provkor.finished && next.provkor.running) return null;
    if (next.provkor.done < previous.provkor.done) return null;
  } else if (previous.started !== next.started) return null;
  const routes = physical ? next.provkor.routes : next.routes;
  return routes?.find(route => sameRoute(route, way)) ?? null;
}

/** How Prova runs the train, as the page says it. */
export function simulatorText(view: ProvaData): string {
  if (view.simulator === "pretend") return tr("Nivå 3 · låtsas-LocoNet: växlarna återrapporterar och spårledningarna styr tåget");
  if (view.simulator === "kor") return tr("Nivå {0} · ställverket med Kör, sektion för sektion", view.level);
  return tr("Ingen stationsmodell");
}

export function progressText(view: ProvaData): string {
  const failed = view.failed ? tr(" · {0} gick inte", view.failed) : "";
  return tr("Provat {0} av {1} vägar{2}", view.done, view.total, failed);
}

function resultText(view: ProvaData): string {
  return tr("{0} gick igenom · {1} gick inte · {2} vägar", view.passed, view.failed, view.total);
}

export function provkorText(provkor: Provkor): string {
  if (provkor.running) return tr("Provkör: väg {0} av {1}", Math.min(provkor.done + 1, provkor.total), provkor.total);
  return provkor.done ? tr("Provkört {0} vägar", provkor.done) : "";
}

/** What the page's buttons do: each a call to TKL's server, whose answer is the next view. */
export function handlers(calls: Calls, run: (work: () => Promise<ProvaData>) => void, choose: (route: ProvaWay | null) => void): Handlers {
  return {
    onStart: () => run(calls.start),
    onStop: () => run(calls.stop),
    onProvkor: () => run(calls.provkorStart),
    onAnswer: (answer, stepId) => run(() => calls.provkorAnswer(answer, stepId)),
    onProvkorStop: () => run(calls.provkorStop),
    onChoose: choose,
  };
}

export type Handlers = {
  onStart: () => void;
  onStop: () => void;
  onProvkor: () => void;
  onAnswer: (answer: ProvkorAnswer, stepId: string) => void;
  onProvkorStop: () => void;
  onChoose: (route: ProvaWay | null) => void;
};

// A slow read must not disable the buttons. One outstanding read per resource,
// and discard any observation made before a command (also if the command failed).
function useObservation<T>(read: () => Promise<T>, show: (next: T) => void, failed: (reason: unknown) => void, period = 1000) {
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const change = useRef(0);
  useEffect(() => {
    if (busy) return;
    let active = true;
    let pending = false;
    async function refresh() {
      if (pending || writing.current) return;
      const before = change.current;
      pending = true;
      try {
        const next = await read();
        if (active && before === change.current) show(next);
      } catch (reason) {
        if (active && before === change.current) failed(reason);
      } finally {
        pending = false;
      }
    }
    void refresh();
    const every = setInterval(refresh, period);
    return () => {
      active = false;
      clearInterval(every);
    };
  }, [read, show, failed, period, busy]);

  async function send(work: () => Promise<T>, report: (message: string) => void) {
    if (writing.current) return;
    writing.current = true;
    change.current++;
    setBusy(true);
    report("");
    try {
      show(await work());
    } catch (reason) {
      report(reason instanceof Error ? reason.message : tr("Det gick inte."));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return { busy, send };
}

export function Prova({ calls = provaCalls, onChanged, onOpen }: { calls?: Calls; onChanged?: () => void; onOpen?: () => void }) {
  const [view, setView] = useState<ProvaData | null>(null);
  const [plan, setPlan] = useState<TrackPlan | null>(null);
  const [chosen, setChosen] = useState<ProvaWay | null>(null);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const tried = useRef<boolean | null>(null);
  const latest = useRef<ProvaData | null>(null);

  const show = useCallback(
    (next: ProvaData) => {
      const previous = latest.current;
      latest.current = next;
      setView(next);
      setChosen((old) => keepResult(old, previous, next));
      setReadError("");
      if (tried.current !== null && tried.current !== next.tried) onChanged?.();
      tried.current = next.tried;
    },
    [onChanged],
  );

  // A second screen can also start, stop or invalidate Prova.
  const moving = !!view && (view.running || view.provkor.running);
  const failed = useCallback((e: unknown) => setReadError(e instanceof Error ? e.message : tr("Kunde inte läsa provet.")), []);
  const test = useObservation(calls.view, show, failed, moving ? POLL_MS : 1000);
  useObservation(calls.plan, setPlan, useCallback(() => setPlan(null), []));
  const link = useObservation(calls.connection, setConnection, useCallback(() => setConnection(null), []));

  if (!view) return <p className="tom">{readError || tr("Läser Prova …")}</p>;
  return (
    <ProvaView
      view={view}
      plan={plan}
      onOpen={onOpen}
      chosen={chosen}
      connection={connection}
      error={error || readError}
      stale={!!readError}
      busy={test.busy}
      connecting={link.busy}
      onConnect={(address, code) => void link.send(() => calls.connect(address, code), setError)}
      {...handlers(calls, (work) => void test.send(work, setError), setChosen)}
    />
  );
}

export function ProvaView({
  view,
  plan,
  chosen,
  connection,
  error = "",
  busy = false,
  connecting = false,
  stale = false,
  onConnect,
  onOpen,
  ...on
}: {
  view: ProvaData;
  plan: TrackPlan | null;
  chosen: ProvaWay | null;
  connection: Connection | null;
  error?: string;
  busy?: boolean;
  connecting?: boolean;
  stale?: boolean;
  onOpen?: () => void;
  onConnect: (address: string, code: string) => void;
} & Handlers) {
  const routes = failuresFirst(view.routes ?? []);
  const panel = plan?.panel ?? null;
  const noModel = view.simulator === null;
  const onLayout = view.provkor.running;
  const [zoom, setZoom] = useState(false);
  const live = stale ? null : onLayout ? view.provkor.route : view.running ? view.route : null;
  const selected = view.invalidated ? null : chosen;
  const lit = selected ?? live;
  const layoutTest = (
    <ProvkorPart
      provkor={view.provkor}
      busy={busy}
      stale={stale}
      error={onLayout ? error : ""}
      chosen={selected}
      on={on}
      onOpen={view.tried && !onLayout && !stale ? onOpen : undefined}
    />
  );
  return (
    <div className={"prova" + (onLayout ? " pa-banan" : "")}>
      <section className="prova-status" aria-label={tr("Provet")}>
        <div className="prov-titel">
          <div>
            <p className="overrad">{tr("Studio · Steg 3 av 3")}</p>
            <h1>{tr("Prova")}</h1>
          </div>
          <div className="rad">
            {stale ? (
              <strong className="prov-lage bana">{tr("Senaste svar · läget är okänt")}</strong>
            ) : onLayout ? (
              <strong className="prov-lage bana">{tr("Provkör på banan")}</strong>
            ) : !noModel ? (
              <span className="prov-lage">{tr("Prova · simulator")}</span>
            ) : null}
            {view.running ? (
              <button type="button" disabled={busy} onClick={on.onStop}>
                {tr("Avbryt")}
              </button>
            ) : (
              <button type="button" className="primar" disabled={busy || stale || noModel} onClick={on.onStart}>
                {routes.length ? tr("Prova igen") : tr("Starta Prova")}
              </button>
            )}
          </div>
        </div>
        <p className="liten prov-beskrivning">
          {onLayout
            ? tr("Provkör lägger vägar på banan. Starta Prova kör ett separat prov i simulatorn.")
            : tr("Simulatorn kör ett tåg genom varje tågväg och växlingsväg, en väg i taget.")}
        </p>
        {error && !onLayout ? <p className="fel" role="alert">{error}</p> : null}
        <div className="prov-kort">
          <div className="prov-rubrik">
            {stale ? (
              <strong>{tr("Väntar på nytt besked från TKL")}</strong>
            ) : live ? (
              <span><strong>{onLayout ? tr("På banan") : tr("Provas nu")} · {routeTitle(live)}</strong></span>
            ) : view.tried ? (
              <p className="prova-klart" role="status">
                <strong>{tr("Klart")}</strong> {tr("· Varje väg gick igenom. Stationen kan öppnas i Ställverket.")}
              </p>
            ) : view.message && !view.running ? (
              <p className={view.invalidated || view.failed ? "notis varning" : "notis"} role="status">
                {view.message}
              </p>
            ) : (
              <strong>{view.running ? tr("Prova pågår") : tr("Simulatorn")}</strong>
            )}
            <div className="rad">
              <span className="liten">{stale ? tr("Senaste kända läge") : onLayout ? tr("Nivå 3 · LocoNet på banan") : simulatorText(view)}</span>
              {panel && (
                <button type="button" className="lank" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
                  {zoom ? tr("Visa hela panelen") : tr("Förstora panelen")}
                </button>
              )}
            </div>
          </div>
          {panel ? (
            <section className={zoom ? "panel-ruta forstorad" : "panel-ruta"} aria-label={tr("Panelen")} tabIndex={zoom ? 0 : undefined}>
              <PanelView panel={panel} form="schematic" route={lit ? asRoute(lit) : null} />
            </section>
          ) : null}
          <div className="prov-botten">
            {panel && (
              <div className="prov-val">
                {selected ? (
                  <span>
                    {tr("Visar valt resultat ·")} {routeTitle(selected)}{" "}
                    <button type="button" className="lank" onClick={() => on.onChoose(null)}>{tr("Släck")}</button>
                  </span>
                ) : live ? (
                  <span className="prov-tecken"><span>{tr("Tågväg")}</span><span>{tr("Växlingsväg")}</span></span>
                ) : (
                  <span className="liten">{tr("Välj ett resultat nedanför för att se vägen på panelen.")}</span>
                )}
              </div>
            )}
            <div className="prova-framsteg">
              {onLayout ? (
                <>
                  <span>{view.provkor.done} {tr("av")} {view.provkor.total} {tr("provkörda på banan")}</span>
                  <progress max={view.provkor.total || 1} value={view.provkor.done} aria-label={tr("Provkör")} />
                </>
              ) : (
                <>
                  <span>{view.running ? progressText(view) + " …" : resultText(view)}</span>
                  <progress max={view.total || 1} value={view.done} aria-label={tr("Prova")} />
                </>
              )}
            </div>
          </div>
        </div>
      </section>
      {onLayout ? layoutTest : null}
      <WayList
        key={view.started ?? "start"}
        summary={onLayout ? (view.running ? progressText(view) : resultText(view)) : undefined}
        routes={routes}
        current={!stale && view.running ? view.route : null}
        pending={view.pending ?? []}
        running={!!view.running}
        chosen={view.provkor.routes?.some(route => route === selected) ? null : selected}
        onChoose={on.onChoose}
      />
      {onLayout ? null : layoutTest}
      <Provkorning connecting={connecting} connection={connection} onConnect={onConnect} />
    </div>
  );
}

function WayList({ routes, current, pending, running, chosen, onChoose, summary }: {
  summary?: string;
  routes: ProvaRoute[];
  current: ProvaWay | null;
  pending: ProvaWay[];
  running: boolean;
  chosen: ProvaWay | null;
  onChoose: Handlers["onChoose"];
}) {
  const [kind, setKind] = useState<ProvaWay["kind"] | "all">("all");
  const ways = [...routes, ...pending, ...(current ? [current] : [])];
  const trains = ways.filter(way => way.kind === "train").length;
  const visible = (way: ProvaWay) => kind === "all" || way.kind === kind;
  const shown = routes.filter(visible);
  const waiting = pending.filter(visible);
  const now = current && visible(current) ? current : null;
  const options = [
    ["all", tr("Alla"), ways.length],
    ["train", tr("Tågvägar"), trains],
    ["shunting", tr("Växlingsvägar"), ways.length - trains],
  ] as const;
  return (
    <section className="prov-kort prov-resultat" aria-label={tr("Vägarna")}>
      {summary && <p className="prov-simulator"><strong>{tr("Vägar i simulatorn")}</strong> · {summary}</p>}
      <div className="prov-grupper" role="group" aria-label={tr("Visa vägar")}>
        {options.map(([value, name, count]) => (
          <button type="button" key={value} aria-pressed={kind === value} onClick={() => {
            if (value !== "all" && chosen && chosen.kind !== value) onChoose(null);
            setKind(value);
          }}>
            {name} <span>{count}</span>
          </button>
        ))}
      </div>
      {now || shown.length || waiting.length ? (
        <ul className="prova-vagar" aria-label={tr("Provordning och resultat")} tabIndex={0}>
          {now && (
            <li className="prov-nu" aria-current="step">
              <span className="prova-namn">{routeTitle(now)}</span><span>{tr("Provas")}</span>
            </li>
          )}
          {shown.map(route => (
            <RouteRow key={JSON.stringify([route.kind, route.start, route.end])} route={route} chosen={sameRoute(route, chosen)} onChoose={onChoose} />
          ))}
          {waiting.map(way => (
            <li className="prov-vantar" key={JSON.stringify([way.kind, way.start, way.end])}>
              <span className="prova-namn">{routeTitle(way)}</span><span>{running ? tr("Väntar") : tr("Inte provad")}</span>
            </li>
          ))}
        </ul>
      ) : <p className="liten">{tr("Inga resultat att visa ännu.")}</p>}
    </section>
  );
}

function RouteRow({ route, chosen, onChoose }: { route: ProvaRoute; chosen: boolean; onChoose: (route: ProvaWay | null) => void }) {
  return (
    <li>
      <button type="button" className={`prova-vag ${route.result}`} aria-pressed={chosen} onClick={() => onChoose(chosen ? null : route)}>
        <span className="prova-markering" aria-label={RESULT_LABEL[route.result]}>
          {RESULT_MARK[route.result]}
        </span>
        <span className="prova-namn">{routeTitle(route)}</span>
        {route.reason ? <span className="prova-skal">{route.reason}</span> : null}
      </button>
    </li>
  );
}

/** Provkör (STUDIO-05, STUDIO-27): each route on the real layout, with the owner. */
function ProvkorPart({ provkor, busy, stale, error, chosen, on, onOpen }: {
  provkor: Provkor;
  busy: boolean;
  stale: boolean;
  error: string;
  chosen: ProvaWay | null;
  on: Handlers;
  onOpen?: () => void;
}) {
  const routes = failuresFirst(provkor.routes ?? []);
  const step = provkor.step_id;
  const unavailable = busy || stale || !step;
  function answer(choice: ProvkorAnswer) {
    if (!unavailable && step) on.onAnswer(choice, step);
  }
  return (
    <section className="ruta provkor" aria-label={tr("Provkör")}>
      <h2>{tr("Provkör på banan")}</h2>
      {error && <p className="fel" role="alert">{error}</p>}
      {onOpen && <button type="button" className="oppna-stallverk" onClick={onOpen}>{tr("Öppna Ställverket")}</button>}
      <p className="liten">{tr("Med LocoNet lägger TKL vägarna en i taget. Kontrollera signal och växlar på banan efter återrapporten.")}</p>
      {!provkor.available && !provkor.running ? <p className="liten">{provkor.reason}</p> : null}
      {provkor.running && provkor.route ? (
        <div key={step} className="prova-fraga" role="alertdialog" aria-label={tr("Provkör")}>
          <p className="overrad">{provkorText(provkor)}</p>
          <h3>{routeTitle(provkor.route)}</h3>
          {stale ? (
            <p className="notis varning">{tr("Vänta på ett nytt besked från TKL innan du svarar.")}</p>
          ) : !step ? (
            <p className="notis varning">{tr("Uppdatera TKL och läs om Studio innan du svarar.")}</p>
          ) : null}
          {provkor.question ? <p>{provkor.question}</p> : <p className="liten">{provkor.waiting ?? tr("Lägger vägen …")}</p>}
          <div className="rad">
            <button type="button" className="primar" disabled={unavailable || !provkor.question} onClick={() => answer("right")}>
              {tr("Ja, det stämmer")}
            </button>
            <button type="button" disabled={unavailable || !provkor.question} onClick={() => answer("wrong")}>
              {tr("Nej, fel")}
            </button>
            <button type="button" disabled={unavailable} onClick={() => answer("skip")}>
              {tr("Hoppa över")}
            </button>
            <button type="button" className="lank" disabled={busy} onClick={on.onProvkorStop}>
              {tr("Avsluta Provkör")}
            </button>
          </div>
        </div>
      ) : (
        <div className="rad">
          <button type="button" disabled={busy || stale || !provkor.available} onClick={on.onProvkor}>
            {tr("Starta Provkör")}
          </button>
          {provkor.done ? <span className="liten">{provkorText(provkor)}</span> : null}
        </div>
      )}
      {routes.length ? (
        <ul className="prova-vagar">
          {routes.map((route) => (
            <RouteRow key={JSON.stringify([route.kind, route.start, route.end])} route={route} chosen={chosen === route} onChoose={on.onChoose} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Prova with a preview run in the hub, Provbanan with its code; never a real meet (STUDIO-12). */
function Provkorning({ connecting, connection, onConnect }: { connecting: boolean; connection: Connection | null; onConnect: (address: string, code: string) => void }) {
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  return (
    <section className="ruta prov-hubb" aria-label={tr("Provkörning i hubben")}>
      <h2>{tr("Med en provkörning i hubben")}</h2>
      <p className="liten">{tr("Prova kan kopplas till en provkörning i Provbanan, med provkörningens kod. Aldrig till en riktig träff: hubben och TKL säger nej.")}</p>
      {connection?.connected ? (
        <p className={connection.preview ? "notis" : "notis varning"} role="status">
          {connection.preview
            ? tr("Ansluten till en provkörning på {0} · {1}.", connection.hub_name ?? connection.address ?? tr("hubben"), connection.status === "approved" ? tr("godkänd") : tr("väntar på godkännande"))
            : tr("TKL är ansluten till en riktig träff. Koppla från den i Inställningar innan Prova kopplas till en provkörning.")}
        </p>
      ) : (
        <form
          className="rad"
          onSubmit={(event) => {
            event.preventDefault();
            onConnect(address.trim(), code.trim());
          }}
        >
          <label>
            {tr("Hubbens adress")}
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="http://trainmeet.local" />
          </label>
          <label>
            {tr("Provkörningens kod")}
            <input value={code} inputMode="numeric" onChange={(e) => setCode(e.target.value)} />
          </label>
          <button type="submit" disabled={connecting || !address.trim() || !code.trim()}>
            {tr("Koppla Prova till provkörningen")}
          </button>
        </form>
      )}
    </section>
  );
}
