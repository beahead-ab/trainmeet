import { locale } from "@trainmeet/design";
import { tr } from "./i18n";
// Studio › Koppla in (#85, STUDIO-04, STUDIO-11, STUDIO-17, STUDIO-18, STUDIO-24): connect to
// LocoNet through a LocoBuffer USB, a BTLocoBridge or the pretend LocoNet, see the MGP cards with
// module and channel, and learn every object by touching the layout. Each switch, signal and
// track circuit is grey, yellow, green or Utan adress; the learning questions come as the layout
// answers ("Givaren 73 slog till. Är det Spår 3?"). Level 3 is turned on here. Felsök › Lyssna
// shows the last messages in Swedish. A track circuit's Ändra also sets its släpptid, for an IR
// sensor that is free between the wagons (STUDIO-35, #274). While connected the page asks the
// server every second, so that a question comes as soon as a sensor reports.
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { api, type TrackPlan } from "./api";
import { Kopplingsplan, type Selection } from "./Kopplingsplan";
import "./kopplain.css";
import {
  addressNumber,
  addressText,
  attempt,
  changeOf,
  connectAsk,
  counts,
  editOf,
  FEEDBACK_LABEL,
  heardAt,
  KIND_TITLE,
  KINDS,
  kopplaIn,
  learnLabel,
  seconds,
  STATE_CLASS,
  STATE_LABEL,
  TYPE_LABEL,
  where,
  type Answer,
  type Calls,
  type Card,
  type Edit,
  type FeedbackType,
  type KopplaIn as View,
  type KopplaObject,
  type Listen,
  type LoconetType,
  type ObjectKind,
  type Port,
  type Question,
} from "./kopplain";

const POLL_MS = 1000;

export function KopplaIn({ calls = kopplaIn, onProgress }: { calls?: Calls; onProgress?: (label: string) => void }) {
  const [view, setView] = useState<View | null>(null);
  const [ports, setPorts] = useState<Port[]>([]);
  const [listen, setListen] = useState<Listen | null>(null);
  const [error, setError] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const [disconnected, setDisconnected] = useState(false);
  const [plan, setPlan] = useState<TrackPlan | null>(null);
  const [planError, setPlanError] = useState("");
  const [reload, setReload] = useState(0);
  const generation = useRef(0);

  const run = useCallback(
    async (work: () => Promise<View>) => {
      const current = ++generation.current;
      setBusy(true);
      setError("");
      setProblems([]);
      const done = await attempt(work);
      if (current !== generation.current) return;
      if ("done" in done) {
        setView(done.done);
        setDisconnected(false);
      } else {
        if (done.refresh) {
          const fresh = await attempt(calls.view);
          if (current !== generation.current) return;
          if ("done" in fresh) setView(fresh.done);
          setDisconnected(!("done" in fresh));
        }
        setError(done.error);
        setProblems(done.problems);
      }
      setBusy(false);
    },
    [calls],
  );

  useEffect(() => {
    void run(calls.view);
    calls.ports().then(setPorts).catch(() => setPorts([]));
  }, [calls, run]);

  // The drawing is larger than the live answers. Fetch it once per model,
  // never mixing new wiring with a panel from an earlier station.
  const revision = view?.model_revision;
  useEffect(() => {
    let active = true;
    setPlanError("");
    if (!revision) return;
    api.stationModel().then((result) => {
      if (!active) return;
      if (result?.model_revision === revision) setPlan(result);
      else setPlanError(tr("Stationen har ändrats. Läs in den nya spårplanen."));
    }).catch(() => {
      if (active) setPlanError(tr("Det gick inte att hämta spårplanen."));
    });
    return () => { active = false; };
  }, [revision, reload]);

  const connected = view?.loconet.connected ?? false;
  const confirmed = view?.objects?.filter((item) => item.state === "green").length ?? 0;
  const total = view?.objects?.length ?? 0;
  useEffect(() => {
    onProgress?.(total && !disconnected ? `${confirmed}/${total}` : "");
  }, [confirmed, total, disconnected, onProgress]);
  useEffect(() => () => onProgress?.(""), [onProgress]);
  const listening = listen !== null;
  useEffect(() => {
    if (!listening) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const messages = await calls.listen();
        if (active) setListen(messages);
      } catch {
        if (active) setListen({ connected: false, messages: [] });
      }
      if (active && connected) timer = setTimeout(read, POLL_MS);
    };
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [calls, listening, connected]);

  // Keep the live read independent of Lyssna. A pending GET must never
  // restore an older question or connection after a command has started.
  useEffect(() => {
    if (!connected || busy) return;
    const current = generation.current;
    let active = true;
    let pending = false;
    const valid = () => active && generation.current === current;
    const every = setInterval(async () => {
      if (pending || !valid()) return;
      pending = true;
      try {
        const fresh = await calls.view();
        if (!valid()) return;
        setDisconnected(false);
        setView(fresh);
      } catch {
        if (valid()) setDisconnected(true);
      } finally {
        pending = false;
      }
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(every);
    };
  }, [calls, connected, busy]);

  if (!view) return <p className="tom">{error || tr("Läser Koppla in …")} {error ? <button type="button" onClick={() => void run(calls.view)}>{tr("Försök igen")}</button> : null}</p>;
  return (
    <KopplaInView
      view={view}
      plan={plan}
      planError={planError}
      onReload={() => { setReload((n) => n + 1); void run(calls.view); }}
      ports={ports}
      listen={listen}
      error={error}
      offline={disconnected}
      onRetry={() => void run(calls.view)}
      problems={problems}
      busy={busy}
      {...handlers(calls, (work) => void run(work), setError, setListen, view.model_revision)}
    />
  );
}

/** What the page's buttons do: each a call to TKL's server, whose answer is the next view. */
export function handlers(calls: Calls, run: (work: () => Promise<View>) => void, fail: (message: string) => void, shown: (listen: Listen | null) => void, revision: string | null): Handlers {
  return {
    onConnect: (type, port, channel) => run(() => calls.connect(type, port, channel)),
    onDisconnect: () => run(calls.disconnect),
    onDiscover: () => run(calls.discover),
    onModule: (card, module) => run(() => calls.module(card, module)),
    onChange: (object, edit) => {
      const made = changeOf(object, edit);
      if ("error" in made) {
        fail(made.error);
        return false;
      }
      run(() => calls.change(made.change, edit.revision));
      return true;
    },
    onLearn: (kind, name) => run(() => calls.learn(kind, name, revision)),
    onAnswer: (question, answer, other) => run(() => calls.answer(question, answer, other, revision)),
    onLevel: (level) => run(() => calls.level(level, revision)),
    onWagon: (name, occupied, sensor) => run(() => sensor === undefined
      ? calls.wagon(name, occupied) : calls.wagon(name, occupied, sensor, revision)),
    onListen: (open) => shown(open ? { connected: false, messages: [] } : null),
    onError: fail,
  };
}

export type Handlers = {
  onConnect: (type: LoconetType, port: string | null, channel: number) => void;
  onDisconnect: () => void;
  onDiscover: () => void;
  onModule: (card: number, module: string | null) => void;
  onChange: (object: KopplaObject, edit: Edit) => boolean;
  onLearn: (kind: ObjectKind, name: string) => void;
  onAnswer: (question: number, answer: Answer, other: string | null) => void;
  onLevel: (level: number) => void;
  onWagon: (name: string, occupied: boolean, sensor?: number) => void;
  onListen: (open: boolean) => void;
  onError: (message: string) => void;
};

export function KopplaInView({
  view,
  plan = null,
  planError,
  onReload,
  ports,
  listen,
  offline = false,
  onRetry,
  error = "",
  problems = [],
  busy = false,
  ...on
}: { view: View; plan?: TrackPlan | null; planError?: string; onReload?: () => void; ports: Port[]; listen: Listen | null; error?: string; offline?: boolean; onRetry?: () => void; problems?: string[]; busy?: boolean } & Handlers) {
  const loconet = view.loconet;
  const pretend = loconet.connected && loconet.type === "pretend";
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) notice.current?.focus();
  }, [error]);
  const [picked, setPicked] = useState<Selection>({});
  const [alternative, setAlternative] = useState<{ id: number; name: string } | null>(null);
  const [filter, setFilter] = useState<ObjectKind | null>(null);
  const select = (kind: ObjectKind, name: string) => setPicked((old) => ({ ...old, [kind]: name }));
  const current = view.question?.kind ?? view.learning?.kind;
  const question = view.question;
  const other = question && alternative?.id === question.id && question.choices?.includes(alternative.name) ? alternative.name : "";
  const setOther = (name: string) => setAlternative(question && name ? { id: question.id, name } : null);
  const item = other || (question ? question.object : view.learning?.name);
  const chosen: Selection = current && item ? { ...picked, [current]: item } : picked;
  const kinds: ObjectKind[] = ["track_circuit", "switch", "signal"];
  const objects = view.objects ?? [];
  const learning = view.learning;
  const inputs = objects.find((o) => o.kind === "track_circuit" && o.name === learning?.name)?.sensors ?? [];
  const cards = useRef<HTMLDivElement>(null);
  const prompt = view.question?.id ?? view.learning?.name;
  const ready = !!plan?.model_revision && plan.model_revision === view.model_revision;
  useEffect(() => {
    if (!prompt || error || document.activeElement?.matches("input, select, textarea")) return;
    const target = cards.current?.querySelector<HTMLElement>(".fraga, .lar");
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest" });
  }, [prompt, ready, error]);
  function fromPlan(kind: ObjectKind, name: string) {
    if (kind === current) {
      if (!question?.choices?.includes(name)) return;
      setOther(name);
      cards.current?.querySelector<HTMLSelectElement>(".fraga select")?.focus();
    } else {
      select(kind, name);
      cards.current?.querySelector<HTMLSelectElement>(`[data-slag="${kind}"] select`)?.focus();
    }
  }
  const answer: Handlers["onAnswer"] = (id, value, alternative) => {
    const name = alternative ?? question?.object;
    if (question && value !== "no" && name && !cards.current?.querySelector(`[data-slag="${question.kind}"] .redigering`)) {
      select(question.kind, name);
    }
    on.onAnswer(id, value, alternative);
  };
  return (
    <div className="koppla-in">
      <header>
        <div className="overrad">{tr("Studio · Steg 2 av 3 · Nivå")} {view.level}</div>
        <h1>{tr("Koppla in")}</h1>
        <p>{tr("Ställ en vagn, lägg om en växel eller skicka kör. TKL frågar vad som hände på banan.")}</p>
      </header>
      {offline ? (
        <p className="fel" role="alert">
          {tr("Kontakten med TKL bröts. Du ser det senaste svaret.")} <button type="button" disabled={busy} onClick={onRetry}>{tr("Läs in igen")}</button>
        </p>
      ) : null}
      {error ? (
        <div ref={notice} tabIndex={-1} className="fel" role="alert">
          <p>{error}</p>
          {problems.length ? (
            <ul>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {view.message && !error ? (
        <p className="notis" role="status">
          {view.message}
        </p>
      ) : null}
      <Connection loconet={loconet} cards={view.cards ?? []} ports={ports} busy={busy} on={on} />
      {planError ? <p className="notis" role="status">{planError} <button type="button" disabled={busy} onClick={onReload}>{tr("Läs in igen")}</button></p> : null}
      {objects.length || view.model_revision ? (
        <Kopplingsplan view={view} plan={plan} failed={!!planError} chosen={chosen} filter={filter} onFilter={setFilter} onPick={fromPlan} />
      ) : null}
      <div className="koppla-kort" ref={cards}>
        {question ? (
          <Asking key={question.id} question={question} busy={busy || offline} onAnswer={answer} other={other} setOther={setOther} />
        ) : learning ? (
          <section className="ruta lar" role="status" tabIndex={-1}>
            <p className="overrad">{tr("Spårledning · TKL lyssnar")}</p>
            <p>{learning.text} {inputs.length > 1
              ? tr("Koppla in lyssnar efter en givare som ändrar läge.")
              : tr("Koppla in lyssnar efter givaren som slår till.")}</p>
            {inputs.length > 1 ? (
              <div className="koppla-givare">
                {inputs.map((s) => (
                  <div key={s.address} className="rad">
                    <span className={`lage ${s.confirmed ? "gron" : "gul"}`}>
                      {s.address}{s.reversed ? tr(" · omvänd") : ""} · {s.confirmed ? tr("bekräftad") : tr("ej bekräftad")}
                    </span>
                    {pretend && <div className="rad">
                      <button type="button" disabled={busy || offline} onClick={() => on.onWagon(learning.name, true, s.address)}>
                        {tr("Vagn på")} {s.address}
                      </button>
                      <button type="button" className="lank" disabled={busy || offline} onClick={() => on.onWagon(learning.name, false, s.address)}>
                        {tr("Lyft av")} {s.address}
                      </button>
                    </div>}
                  </div>
                ))}
              </div>
            ) : pretend ? (
              <button type="button" className="primar" disabled={busy || offline} onClick={() => on.onWagon(learning.name, true)}>
                {tr("Ställ en vagn (låtsas)")}
              </button>
            ) : null}
          </section>
        ) : null}
        {kinds.map((kind) => {
          const options = objects.filter((o) => o.kind === kind);
          if (!options.length) return null;
          const object = options.find((o) => o.name === picked[kind]) ?? options.find((o) => o.state === "yellow") ?? options.find((o) => o.state === "grey") ?? options[0]!;
          return <ObjectCard key={kind} object={object} options={options} revision={view.model_revision} busy={busy || offline}
            background={current === kind || (filter !== null && filter !== kind)}
            connected={loconet.connected && !view.question} on={on} onPick={select} />;
        })}
      </div>
      <Lyssna listen={listen} connected={loconet.connected} on={on} />
      <Level view={view} busy={busy} on={on} />
      {loconet.connected || view.cards?.length ? <Cards view={view} busy={busy} connected={loconet.connected} on={on} /> : null}
      <Objects view={view} busy={busy} connected={loconet.connected} pretend={pretend} on={on} />
    </div>
  );
}

function Connection({ loconet, cards, ports, busy, on }: { loconet: View["loconet"]; cards: Card[]; ports: Port[]; busy: boolean; on: Handlers }) {
  const [type, setType] = useState<LoconetType>(ports.find((p) => p.type !== "pretend")?.type ?? "pretend");
  const [port, setPort] = useState("");
  const [channel, setChannel] = useState(1);
  if (!loconet.available) {
    return (
      <section className="ruta" aria-label="LocoNet">
        <h2>LocoNet</h2>
        <p>{loconet.reason}</p>
      </section>
    );
  }
  if (loconet.connected) {
    const localBus = (loconet.label ?? "").startsWith("Lokal provbuss");
    const hardware = (loconet.type === "locobuffer" || loconet.type === "btlocobridge") && !localBus;
    return (
      <section className="ruta buss" aria-label="LocoNet">
        <div className="rad">
          <strong className="overrad">{tr("Banan")}</strong>
          <span className={`tm-chip ${hardware ? "gron" : "gul"}`}>{loconet.label}</span>
          {cards.length ? <span className="kort-svar">{tr("Kort som svarat")} {cards.map((card) => <a key={card.address} href={`#mgp-${card.address}`} title={card.name}>MGP {card.address}</a>)}</span> : null}
          <span className="tm-fyll" />
          <button type="button" onClick={() => {
            const help = document.querySelector<HTMLDetailsElement>("#felsok");
            if (help) {
              help.open = true;
              help.querySelector("summary")?.focus();
              help.scrollIntoView({ block: "start" });
            }
          }}>{tr("Felsök")}</button>
          <button type="button" disabled={busy} onClick={on.onDiscover}>
            Discover
          </button>
          <button type="button" disabled={busy} onClick={on.onDisconnect}>
            {tr("Koppla från")}
          </button>
        </div>
      </section>
    );
  }
  const listed = ports.filter((p) => p.type === type && p.type !== "pretend");
  const connect = () => {
    const asked = connectAsk(type, port, channel);
    if ("error" in asked) on.onError(asked.error);
    else on.onConnect(type, asked.port, asked.channel);
  };
  return (
    <section className="ruta" aria-label="LocoNet">
      <h2>LocoNet</h2>
      <p className="liten">{tr("LocoNet finns bara i en lokal TKL, på stationens dator eller en Raspberry Pi. Para BTLocoBridgen i datorn först.")}</p>
      <div className="anslut">
        <fieldset className="typer">
          <legend>{tr("Anslutning")}</legend>
          {(["locobuffer", "btlocobridge", "pretend"] as LoconetType[]).map((t) => (
            <label key={t} className="kryss">
              <input type="radio" name="loconet-typ" checked={type === t} onChange={() => setType(t)} />
              {TYPE_LABEL[t]}
            </label>
          ))}
        </fieldset>
        {type === "pretend" ? (
          <p className="liten">{tr("Låtsas-LocoNet svarar som banan skulle, med stationens adresser. Det är läget Prova använder.")}</p>
        ) : (
          <div>
            <label>
              {type === "locobuffer" ? "Port" : tr("Adress eller parad port")}
              <input list="loconet-portar" value={port} placeholder={type === "locobuffer" ? "/dev/ttyACM0" : "AA:BB:CC:DD:EE:FF"} onChange={(e) => setPort(e.target.value)} />
              <datalist id="loconet-portar">
                {listed.map((p) => (
                  <option key={p.port} value={p.port}>
                    {p.label}
                  </option>
                ))}
              </datalist>
            </label>
            {type === "btlocobridge" ? (
              <label>
                {tr("Kanal")}
                <input type="number" min={1} max={30} value={channel} className="kort-falt" onChange={(e) => setChannel(Number(e.target.value))} />
              </label>
            ) : null}
            {listed.length ? (
              <p className="liten">
                {tr("Portar:")} {listed.map((p) => p.label).join(", ")}
              </p>
            ) : (
              <p className="liten">{tr("Ingen port hittades. Sätt i LocoBuffern eller para BTLocoBridgen och läs in sidan igen.")}</p>
            )}
          </div>
        )}
      </div>
      <div className="rad">
        <button type="button" className="primar" disabled={busy} onClick={connect}>
          {tr("Anslut")}
        </button>
        {loconet.error ? <span className="fel">{loconet.error}</span> : null}
      </div>
    </section>
  );
}

function ObjectCard({ object, options, revision, busy, connected, on, onPick, background }: {
  object: KopplaObject;
  options: KopplaObject[];
  revision: string | null;
  busy: boolean;
  connected: boolean;
  on: Handlers;
  onPick: (kind: ObjectKind, name: string) => void;
  background: boolean;
}) {
  const { kind, name, state } = object;
  // Keep the address being entered if a sensor interrupts the owner.
  const [draft, setDraft] = useState<{ name: string; edit: Edit } | null>(null);
  const editing = draft?.name === name ? draft.edit : null;
  const setEditing = (edit: Edit | null) => setDraft(edit ? { name, edit } : null);
  if (background && !editing) return null;
  const title = kind === "switch" ? tr("Växel") : kind === "signal" ? "Signal" : tr("Spårledning");
  return (
    <section className="ruta koppla-objekt" data-slag={kind} aria-label={title}>
      <div className="rad">
        <select aria-label={tr("Välj {0}", title.toLowerCase())} value={name} onChange={(e) => onPick(kind, e.target.value)}>
          {options.map((item) => <option value={item.name} key={item.name}>{kind === "track_circuit" ? item.name : `${title} ${item.name}`}</option>)}
        </select>
        <span className={`lage ${STATE_CLASS[state]}`}>{STATE_LABEL[state].split(" · ").at(-1)}</span>
      </div>
      <dl>
        {kind === "track_circuit" && object.sensors && object.sensors.length > 1 ? (
          <>
            {object.sensors.map((s) => (
              <Fragment key={s.address}>
                <dt>{tr("Givare")} {s.address}</dt>
                <dd className="koppla-ingang">
                  {s.reversed ? tr("Omvänd") : "Normal"}
                  <span className={`lage ${s.confirmed ? "gron" : "gul"}`}>
                    {s.confirmed ? tr("bekräftad") : tr("ej bekräftad")}
                  </span>
                </dd>
              </Fragment>
            ))}
            <dt>{tr("Släpptid")}</dt><dd>{seconds(object.drop_delay ?? 0)} s</dd>
          </>
        ) : (
          <><dt>{kind === "track_circuit" ? tr("Givare") : tr("LocoNet-adress")}</dt><dd>{addressText(object)}</dd></>
        )}
        {where(object) ? <><dt>{tr("Kort och kanal")}</dt><dd>{where(object)}</dd></> : null}
        {kind === "switch" && state !== "without" ? <><dt>{tr("Återrapport")}</dt><dd>{object.feedback ? FEEDBACK_LABEL[object.feedback] : tr("ej vald")}</dd></> : null}
      </dl>
      {object.note ? <p className="liten">{object.note}</p> : null}
      <div className="rad val">
        {!editing && object.state !== "without" ? (
          <button type="button" disabled={busy || !connected || (kind !== "track_circuit" && object.address == null)}
            onClick={() => { onPick(kind, name); on.onLearn(kind, name); }}>{learnLabel(kind)}</button>
        ) : null}
        <button type="button" aria-expanded={!!editing} onClick={() => {
          onPick(kind, name);
          setEditing(editing ? null : editOf(object, revision));
        }}>{editing ? tr("Stäng") : tr("Ändra adress")}</button>
      </div>
      {editing ? <AddressForm object={object} revision={revision} busy={busy} on={on} editing={editing} setEditing={setEditing} /> : null}
    </section>
  );
}

function Asking({ question, busy, onAnswer, other, setOther }: {
  question: Question; busy: boolean; onAnswer: Handlers["onAnswer"]; other: string; setOther: (name: string) => void;
}) {
  const choices = question.choices ?? [];
  return (
    <section className="ruta fraga" aria-label={tr("Fråga")} aria-describedby="koppla-fraga" role="alertdialog" tabIndex={-1}>
      <p className="overrad">{question.kind === "track_circuit" ? tr("Spårledning") : question.kind === "switch" ? tr("Växel") : "Signal"} {tr("· TKL lyssnar")}</p>
      <h2 id="koppla-fraga">{question.text}</h2>
      {question.kind === "track_circuit" && question.object ? (
        <p className="liten">{tr("Bekräfta bara om det var")} {question.object}.{choices.length ? tr(" Du kan också välja en annan spårledning.") : ""}</p>
      ) : null}
      {question.seen ? <p className="liten">{question.seen}</p> : null}
      <div className="rad">
        {question.answers.filter((a) => question.object || a.value === "no").map((a) => (
          <button key={a.value} type="button" className={a.value === "yes" && !other ? "primar" : undefined} disabled={busy || (!!other && a.value !== "no")} onClick={() => onAnswer(question.id, a.value, null)}>
            {a.label}
          </button>
        ))}
      </div>
      {choices.length ? (
        <div className="rad annan">
          <label className="kryss">
            {question.object ? tr("Nej, det är") : tr("Det är")}
            <select value={other} onChange={(e) => setOther(e.target.value)} aria-label={tr("Spårledningen givaren hör till")}>
              <option value="">{tr("Välj …")}</option>
              {choices.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className={other ? "primar" : undefined} disabled={busy || !other} onClick={() => onAnswer(question.id, "yes", other)}>
            {tr("Bekräfta")}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function Level({ view, busy, on }: { view: View; busy: boolean; on: Handlers }) {
  const level = view.level_3;
  return (
    <section className="ruta" aria-label={tr("Nivå 3")}>
      <h2>
        {tr("Nivå 3")} <span className={`chip ${level.on ? "gron" : ""}`}>{level.on ? tr("På") : tr("Av")}</span>
      </h2>
      <p className="liten">
        {level.on
          ? tr("Med LocoNet ansluten väntar ställverket på växlarnas återrapport, spårledningarna flyttar tågnumren och bara gröna objekt och Utan adress körs.")
          : tr("Nivå 3 är till för lokal TKL med LocoNet. Ange unika adresser och välj återrapport per växel.")}
      </p>
      {level.reason ? <p>{level.reason}</p> : null}
      {level.problems?.length ? (
        <details className="hinder" open={level.problems.length <= 3}>
          <summary>{tr("Att rätta för nivå 3 (")}{level.problems.length})</summary>
          <ul className="fel">
            {level.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {level.on ? (
        <button type="button" disabled={busy} onClick={() => on.onLevel(2)}>
          {tr("Slå av nivå 3")}
        </button>
      ) : (
        <button type="button" className="primar" disabled={busy || !level.possible} onClick={() => on.onLevel(3)}>
          {tr("Slå på nivå 3")}
        </button>
      )}
    </section>
  );
}

function Cards({ view, busy, connected, on }: { view: View; busy: boolean; connected: boolean; on: Handlers }) {
  const cards = view.cards ?? [];
  return (
    <section className="ruta" id="mgp-kort" aria-label={tr("MGP-korten")}>
      <h2>{tr("Korten")}</h2>
      {!cards.length ? (
        <p className="liten">{connected ? tr("Tryck Discover så svarar korten med sin identitet.") : tr("Inga kort.")}</p>
      ) : (
        <table className="tabell">
          <thead>
            <tr>
              <th>{tr("Kort")}</th>
              <th>{tr("Typ")}</th>
              <th>{tr("Serienummer")}</th>
              <th>{tr("Modul")}</th>
              <th>{tr("Kanaler")}</th>
            </tr>
          </thead>
          <tbody>
            {cards.map((c) => (
              <CardRow key={c.address} card={c} busy={busy} on={on} />
            ))}
          </tbody>
        </table>
      )}
      {view.discovered ? <p className="liten">{tr("Senaste Discover")} {new Date(view.discovered).toLocaleString(locale())}.</p> : null}
    </section>
  );
}

function CardRow({ card, busy, on }: { card: Card; busy: boolean; on: Handlers }) {
  const [module, setModule] = useState(card.module ?? "");
  const channels = card.channels ?? [];
  return (
    <tr id={`mgp-${card.address}`} tabIndex={-1}>
      <td data-etikett={tr("Kort")} className="tm-mono">{card.address}</td>
      <td>{card.name}</td>
      <td data-etikett={tr("Serienummer")} className="tm-mono">{card.serial}</td>
      <td>
        <span className="rad">
          <input className="kort-falt" value={module} placeholder={tr("Modul")} aria-label={tr("Modulen kort {0} sitter i", card.address)} onChange={(e) => setModule(e.target.value)} />
          <button type="button" disabled={busy || module === (card.module ?? "")} onClick={() => on.onModule(card.address, module.trim() || null)}>
            {tr("Spara")}
          </button>
        </span>
      </td>
      <td className="kanaler" data-etikett={tr("Kanaler")}>
        {channels.length
          ? channels.map((ch) => (
              <span key={ch.channel} className="kanal">
                <span className="tm-mono">
                  {ch.channel}:{ch.address}
                </span>{" "}
                {ch.objects?.length ? ch.objects.join(", ") : "–"}
              </span>
            ))
          : card.base
            ? tr("Basadress {0}", card.base)
            : tr("Basadressen kunde inte läsas.")}
      </td>
    </tr>
  );
}

function Objects({ view, busy, connected, pretend, on }: { view: View; busy: boolean; connected: boolean; pretend: boolean; on: Handlers }) {
  const objects = view.objects ?? [];
  if (!objects.length) {
    return (
      <section className="ruta">
        <h2>{tr("Objekten")}</h2>
        <p className="tom">{view.model_revision
          ? tr("Det finns inga växlar, signaler eller spårledningar att koppla in.")
          : tr("Stationen har ingen stationsmodell. Rita den eller importera den i Spårplan först.")}</p>
      </section>
    );
  }
  return (
    <section className="ruta" aria-label={tr("Objekten")}>
      <h2>{tr("Objekten")}</h2>
      <p className="lagen">
        {counts(objects).map(([state, n]) => (
          <span key={state} className={`lage ${STATE_CLASS[state]}`}>
            {STATE_LABEL[state]}: {n}
          </span>
        ))}
      </p>
      {KINDS.map((kind) => {
        const rows = objects.filter((o) => o.kind === kind);
        if (!rows.length) return null;
        return (
          <details key={kind} className="slag">
            <summary>{KIND_TITLE[kind]} ({rows.length})</summary>
            <table className="tabell">
              <thead>
                <tr>
                  <th>{tr("Namn")}</th>
                  <th>{tr("Läge")}</th>
                  <th>{tr("Adress")}</th>
                  {kind === "switch" ? <th>{tr("Återrapport")}</th> : null}
                  <th>{tr("Kort")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <ObjectRow key={o.name} object={o} revision={view.model_revision} busy={busy} connected={connected} pretend={pretend} on={on} />
                ))}
              </tbody>
            </table>
          </details>
        );
      })}
    </section>
  );
}

function ObjectRow({ object, revision, busy, connected, pretend, on }: { object: KopplaObject; revision: string | null; busy: boolean; connected: boolean; pretend: boolean; on: Handlers }) {
  const [editing, setEditing] = useState<Edit | null>(null);
  const kind = object.kind;
  const without = object.state === "without";
  return (
    <>
      <tr className={`objekt ${STATE_CLASS[object.state]}`}>
        <td>
          <strong>{object.name}</strong>
          {object.note ? <div className="liten">{object.note}</div> : null}
        </td>
        <td>
          <span className={`lage ${STATE_CLASS[object.state]}`}>{STATE_LABEL[object.state]}</span>
        </td>
        <td className="tm-mono" data-etikett={tr("Adress")}>{addressText(object)}</td>
        {kind === "switch" ? (
          <td data-etikett={tr("Återrapport")}>
            {object.feedback ? FEEDBACK_LABEL[object.feedback] : without ? "–" : tr("ej vald")}
            {object.feedback === "sensors" ? <span className="liten tm-mono"> {object.straight ?? "?"}/{object.diverging ?? "?"}</span> : null}
          </td>
        ) : null}
        <td className="liten">{where(object)}</td>
        <td className="atgarder">
          {!without ? (
            <button type="button" disabled={busy || !connected || (kind !== "track_circuit" && object.address == null)} onClick={() => on.onLearn(kind, object.name)}>
              {learnLabel(kind)}
            </button>
          ) : null}
          {pretend && kind === "track_circuit" && !without ? (
            <button type="button" className="lank" disabled={busy} onClick={() => on.onWagon(object.name, true)}>
              {tr("Vagn på")}
            </button>
          ) : null}
          {pretend && kind === "track_circuit" && !without ? (
            <button type="button" className="lank" disabled={busy} onClick={() => on.onWagon(object.name, false)}>
              {tr("Vagn av")}
            </button>
          ) : null}
          <button type="button" className="lank" aria-expanded={!!editing} onClick={() => setEditing(editing ? null : editOf(object, revision))}>
            {editing ? tr("Stäng") : tr("Ändra")}
          </button>
        </td>
      </tr>
      {editing ? (
        <tr className="redigera">
          <td colSpan={kind === "switch" ? 6 : 5}>
            <AddressForm object={object} revision={revision} busy={busy} on={on} editing={editing} setEditing={setEditing} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function SensorRows({ object, edit, onEdit }: {
  object: KopplaObject; edit: Edit; onEdit: (next: Edit) => void;
}) {
  const rows = edit.sensors ?? [];
  if (edit.without || !rows.length) {
    return <p className="liten">{tr("När du sparar tas alla givare bort från")} {object.name}.</p>;
  }
  const update = (i: number, patch: { address?: string; reversed?: boolean }) =>
    onEdit({ ...edit, sensors: rows.map((row, index) => index === i ? { ...row, ...patch } : row) });

  return (
    <div className="koppla-givare" role="group" aria-label={tr("Givare på {0}", object.name)}>
      {rows.map((s, i) => {
        const address = addressNumber(s.address);
        const known = object.sensors?.some((a) =>
          a.address === address && a.reversed === s.reversed && a.confirmed);
        return (
          <div className="rad" key={i}>
            <label>
              {tr("Givare")} {i + 1}
              <input className="kort-falt" inputMode="numeric" value={s.address}
                onChange={(e) => update(i, { address: e.target.value })} />
            </label>
            <label className="kryss">
              <input type="checkbox" checked={s.reversed} aria-label={tr("Omvänd polaritet för givare {0}", i + 1)}
                onChange={(e) => update(i, { reversed: e.target.checked })} />
              {tr("Omvänd")}
            </label>
            <span className="liten">{known ? tr("Bekräftad") : tr("Ej bekräftad")}</span>
            <button type="button" className="lank" aria-label={tr("Ta bort givare {0}", i + 1)}
              onClick={() => onEdit({ ...edit, sensors: rows.filter((_, k) => i !== k) })}>
              {tr("Ta bort")}
            </button>
          </div>
        );
      })}
      <p className="liten">{tr("Släpptiden gäller hela spårledningen. Bekräfta varje givare för sig med Lär in.")}</p>
    </div>
  );
}

function AddressForm({ object, revision, busy, on, editing: edit, setEditing: onEdit }: {
  object: KopplaObject; revision: string | null; busy: boolean; on: Handlers;
  editing: Edit;
  setEditing: (edit: Edit | null) => void;
}) {
  if (edit.revision !== revision) return (
    <p role="alert">
      {tr("Stationen har ändrats. Granska den nya raden ovan.")}
      {" "}<button type="button" onClick={() => onEdit(editOf(object, revision))}>{tr("Utgå från den nya raden")}</button>
    </p>
  );
  const onSave = () => {
    if (on.onChange(object, edit)) onEdit(null);
  };
  const switchRow = object.kind === "switch";
  return (
    <div className="rad redigering">
      {edit.sensors === null ? (
        <>
          <label>
            {tr("Adress")}
            <input className="kort-falt" inputMode="numeric" value={edit.address} disabled={edit.without} onChange={(e) => onEdit({ ...edit, address: e.target.value })} />
          </label>
          <label className="kryss">
            <input type="checkbox" checked={edit.reversed} disabled={edit.without} onChange={(e) => onEdit({ ...edit, reversed: e.target.checked })} />
            {tr("Omvänd polaritet")}
          </label>
        </>
      ) : (
        <SensorRows object={object} edit={edit} onEdit={onEdit} />
      )}
      {object.kind === "track_circuit" && object.sensors && !edit.without && (
        <button type="button" onClick={() => onEdit({
          ...edit,
          sensors: [...(edit.sensors ?? [{ address: edit.address, reversed: edit.reversed }]), { address: "", reversed: false }],
        })}>
          {tr("Lägg till givare")}
        </button>
      )}
      <label className="kryss">
        <input type="checkbox" checked={edit.without} onChange={(e) => onEdit({ ...edit, without: e.target.checked })} />
        {tr("Utan adress")}{switchRow ? tr(" (manuell växel)") : object.kind === "signal" ? tr(" (virtuell signal)") : tr(" (ingen givare)")}
      </label>
      {switchRow && !edit.without ? (
        <label>
          {tr("Återrapport")}
          <select value={edit.feedback} onChange={(e) => onEdit({ ...edit, feedback: e.target.value as FeedbackType | "" })}>
            <option value="">{tr("Välj …")}</option>
            {(Object.keys(FEEDBACK_LABEL) as FeedbackType[]).map((f) => (
              <option key={f} value={f}>
                {FEEDBACK_LABEL[f]}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {object.kind === "track_circuit" && !edit.without ? (
        <label title={tr("Spårledningen räknas som belagd tills alla givare har varit fria så länge.")}>
          {tr("Släpptid (sekunder)")}
          <input className="kort-falt" inputMode="decimal" placeholder="0" value={edit.dropDelay} onChange={(e) => onEdit({ ...edit, dropDelay: e.target.value })} />
        </label>
      ) : null}
      {switchRow && edit.feedback === "sensors" && !edit.without ? (
        <>
          <label>
            {tr("Givare rakt")}
            <input className="kort-falt" value={edit.straight} onChange={(e) => onEdit({ ...edit, straight: e.target.value })} />
          </label>
          <label>
            {tr("Givare avvikande")}
            <input className="kort-falt" value={edit.diverging} onChange={(e) => onEdit({ ...edit, diverging: e.target.value })} />
          </label>
        </>
      ) : null}
      <button type="button" className="primar" disabled={busy} onClick={onSave}>
        {tr("Spara")}
      </button>
    </div>
  );
}

function Lyssna({ listen, connected, on }: { listen: Listen | null; connected: boolean; on: Handlers }) {
  return (
    <details id="felsok" className="ruta felsok" open={listen !== null} onToggle={(e) => on.onListen((e.target as HTMLDetailsElement).open)}>
      <summary>{tr("Felsök › Lyssna")}</summary>
      {listen === null ? (
        <p className="liten">{tr("Öppna för att se de senaste LocoNet-meddelandena, avkodade.")}</p>
      ) : !listen.messages?.length ? (
        <p className="tom">{connected ? tr("Inga meddelanden än.") : tr("LocoNet är inte anslutet.")}</p>
      ) : (
        <table className="tabell lyssna">
          <thead>
            <tr>
              <th>{tr("Tid")}</th>
              <th />
              <th>Bytes</th>
              <th>{tr("Betyder")}</th>
            </tr>
          </thead>
          <tbody>
            {listen.messages.map((m, i) => (
              <tr key={`${m.at}-${i}`}>
                <td className="tm-mono">{heardAt(m)}</td>
                <td>{m.direction === "out" ? tr("ut") : "in"}</td>
                <td className="tm-mono">{m.hex}</td>
                <td>
                  {m.text}
                  {m.objects?.length ? <div className="liten">{m.objects.join(" · ")}</div> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}
