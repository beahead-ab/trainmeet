import { locale } from "@trainmeet/design";
import { tr } from "./i18n";
// Ställverket på nivå 0 (TKLAPP 02): the strip that says what level 0 is, and the bottom row
// Tåg · Klarering · Händelser. Every button sends a station command through TKL's server; the
// hub's snapshot that comes back is what the screen shows (old TKL: never act locally). A
// station with a model has the panel at level 1–2 instead (Stallverk12.tsx), with the same
// Klarering and the hub's questions from here (STV-07).
import { useRef, useState } from "react";
import type { Action, CallHere, Clearance, Outside, Question, Snapshot, View } from "./api";
import type { Happening } from "./handelser";
import { SOUND_NAMES, type Sounds } from "./ljud";
import { allows, blocks, DRIVER, driverSaid, exitLabel, nameOf, SIDE, trackChoices, trackLabel, trains } from "./niva0";

export type Send = (action: Action, payload: Record<string, unknown>, call?: CallHere, clearance?: Clearance) => void;

type Props = {
  view: View;
  outside: Outside | null;
  journal: Happening[];
  screen?: number;
  sounds: Sounds;
  busy: boolean;
  onSend: Send;
  onExit: (section: string, exit: string) => void;
};

export function StalePicture({ view }: { view: View }) {
  return (
    <p className="gammal" role="status">
      {view.message || tr("Ingen kontakt med Hubben.")}{" "}
      {view.snapshot ? <>{tr("Det här är det senaste TKL fick")}{view.heard ? ` ${new Date(view.heard).toLocaleTimeString(locale())}` : ""}. </> : null}
      {tr("Vänta på kontakt innan du klarerar.")}
    </p>
  );
}

export function Stallverket({ view, outside, journal, screen, sounds, busy: sending, onSend, onExit }: Props) {
  const busy = sending || view.stale;
  const snapshot = view.snapshot;
  if (!snapshot) {
    return view.stale ? <StalePicture view={view} /> : <p className="tom">{view.message ?? tr("Väntar på hubben …")}</p>;
  }
  const on = (Object.keys(SOUND_NAMES) as (keyof Sounds)[]).filter((s) => sounds[s]).map((s) => SOUND_NAMES[s].toLowerCase());
  const waiting = snapshot.clearances.filter(c => c.to_place === snapshot.place.place && c.status === "waiting").length;
  return (
    <div className="nollvy">
      <div className="niva">
        <strong className="niva-plats">{snapshot.place.name}</strong>
        <span className="niva-chip">{tr("Nivå 0")}</span>
        <span>{tr("Klarering utan spårplan.")}</span>
        <span className="liten">{tr("Spårplanen läggs till i Studio. Nivå 1 spårplan · 2 signaler och spårledningar · 3 LocoNet.")}</span>
        <span className="liten ljudval">{screen && tr("Skärm {0} · ", screen)}{on.length ? tr("Ljud på för {0}", on.join(", ")) : tr("Ljudet är av på den här skärmen")}</span>
      </div>
      {view.stale ? <StalePicture view={view} /> : null}
      {snapshot.automatic ? (
        <p className="gammal" role="status">
          {tr("Automatiken sköter")} {snapshot.place.name} {tr("just nu. Trafikledningen kan ge platsen tillbaka i Nu.")}
        </p>
      ) : null}
      <Questions questions={snapshot.questions} busy={busy} onExit={onExit} />
      <nav className="niva-genvagar" aria-label={tr("På stationen")}>
        <a href="#kol-tag">{tr("Tåg")}</a>
        <a href="#kol-klarering" aria-label={waiting ? tr("Klarering, {0} väntar på svar", waiting) : undefined}>
          {tr("Klarering")}{waiting > 0 && <> <span>{waiting}</span></>}
        </a>
        <a href="#kol-handelser">{tr("Händelser")}</a>
      </nav>
      <div className="kolumner">
        <Tag snapshot={snapshot} outside={outside} busy={busy} stale={view.stale} onSend={onSend} />
        <Klarering snapshot={snapshot} outside={outside} busy={busy} stale={view.stale} onSend={onSend} />
        <Handelser journal={journal} />
      </div>
    </div>
  );
}

export function Questions({ questions, busy, onExit }: { questions: Question[]; busy: boolean; onExit: (section: string, exit: string) => void }) {
  if (!questions.length) return null;
  return (
    <section className="fragor" aria-label={tr("Hubben frågar")}>
      {questions.map((q) => (
        <div key={q.section} className="fraga">
          <p>
            <b>{tr("Hubben frågar:")}</b> {tr("Vilken utfart går mot {0}?", q.other_name)}
            {q.side ? <span className="liten">{tr(" Sträckan ligger åt {0}.", SIDE[q.side]?.toLowerCase())}</span> : null}
          </p>
          <div className="knappar">
            {q.alternatives.map((a) => (
              <button key={a.exit} type="button" disabled={busy} onClick={() => onExit(q.section, a.exit)}>
                {a.name ? `${a.exit} · ${a.name}` : a.exit}
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="liten">{tr("Trafikledningen ser samma fråga i Klienter. Det första svaret gäller hela träffen.")}</p>
    </section>
  );
}

function TrackChoice({ call, snapshot, outside, busy, onSend }: { call: CallHere; snapshot: Snapshot; outside: Outside | null; busy: boolean; onSend: Send }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const shown = call.track ?? call.planned_track;
  const label = shown ? tr("Spår {0}", trackLabel(snapshot, outside, shown)) : tr("Spår?");
  const choices = trackChoices(snapshot, outside);
  if (!allows(call, "train.track.change") || !choices.length) {
    return <span className="chip">{label}</span>;
  }
  return (
    <span className="sparbyte" onKeyDown={event => {
      if (open && event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    }}>
      <button type="button" ref={trigger} disabled={busy} className="chip knapp-chip" aria-label={tr("{0}, byt spår för {1}", label, call.train_number)}
        aria-expanded={open} onClick={() => setOpen(!open)}>
        {label} ▾
      </button>
      {open && (
        <span className="spar-val" role="group" aria-label={tr("Välj spår för {0}", call.train_number)}>
          {choices.map((name) => (
            <button key={name} type="button" disabled={busy} aria-pressed={name === shown} onClick={() => {
              close();
              if (name !== shown) onSend("train.track.change", { call: call.call, track: name }, call);
            }}>
              {trackLabel(snapshot, outside, name)}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** The driver's latest word about the train (KLAR-27, LF10): from Drift, never from TMBox. */
function DriverSaid({ snapshot, trainNumber }: { snapshot: Snapshot; trainNumber: string | null | undefined }) {
  const said = driverSaid(snapshot, trainNumber);
  if (!said) return null;
  return (
    <p className="forare">
      <span className="chip gul" title={tr("Från Lokföraren via Hubben")}>
        {tr("Föraren")} {said.model_time}: {DRIVER[said.kind]}
      </span>
    </p>
  );
}

type TrafficProps = { snapshot: Snapshot; outside: Outside | null; busy: boolean; stale?: boolean; onSend: Send };

export function Tag({ snapshot, outside, busy, stale, onSend }: TrafficProps) {
  const { coming, atStation, left, next } = trains(snapshot);
  return (
    <section className="kolumn" aria-labelledby="kol-tag">
      <h2 id="kol-tag" tabIndex={-1}>
        {tr("Tåg")} {stale ? <span className="chip gul">{tr("Gammal bild")}</span> : <span className="liten">{tr("från Hubben")}</span>}
      </h2>
      <h3>{tr("På väg hit ·")} {coming.length}</h3>
      {coming.length ? (
        coming.map(({ train, call, from, exit }) => (
          <div key={train.call} className="kort kommer">
            <div className="rad">
              <b className="tm-mono">{train.train_number}</b> {tr("från")} {from}
              {exit ? ` · ${exitLabel(outside, exit)}` : ""}
              <span className="tm-fyll" />
              {call ? <TrackChoice call={call} snapshot={snapshot} outside={outside} busy={busy} onSend={onSend} /> : null}
            </div>
            <DriverSaid snapshot={snapshot} trainNumber={train.train_number} />
            <p className="liten">
              {tr("Avgick")} {train.departed_at.slice(0, 5)}
              {call?.arrival ? tr(" · ankomst enligt plan {0}", call.arrival.slice(0, 5)) : ""}
              {train.planned_track ? <span className="planerat"> {tr("· planerat spår")} {trackLabel(snapshot, outside, train.planned_track)}</span> : null}
            </p>
            <button
              type="button"
              className="primar"
              disabled={busy || !allows(call, "train.arrived")}
              onClick={() => onSend("train.arrived", { call: train.call, track: call?.track ?? null }, call)}
            >
              {tr("Ankommit")}
            </button>
            <span className="liten"> {stale ? tr("Vänta på kontakt.") : tr("Tryck när tåget står inne.")}</span>
          </div>
        ))
      ) : (
        <p className="tom">{tr("Inga tåg på väg hit.")}</p>
      )}
      <h3>{tr("På stationen ·")} {atStation.length}</h3>
      {atStation.length ? (
        atStation.map(({ call, to, waitingFor }) => (
          <div key={call.call} className="kort">
            <div className="rad">
              <b className="tm-mono">{call.train_number}</b>
              {to ? tr(" · mot {0}", to) : tr(" · slutstation")}
              <span className="tm-fyll" />
              <TrackChoice call={call} snapshot={snapshot} outside={outside} busy={busy} onSend={onSend} />
            </div>
            <DriverSaid snapshot={snapshot} trainNumber={call.train_number} />
            <p className="liten">
              {call.departure ? tr("Avgår {0} enligt tidtabellen", call.departure.slice(0, 5)) : tr("Tåget slutar här")}
              {call.departure_state === "requested" ? <span className="chip gul">{tr("Klarering begärd")}</span> : null}
              {call.departure_state === "cleared" ? <span className="chip gron">{tr("Klart")}</span> : null}
            </p>
            {call.to_place ? (
              <>
                <button type="button" className="primar" disabled={busy || !allows(call, "train.departed")} onClick={() => onSend("train.departed", { call: call.call }, call)}>
                  {tr("Avgått")}
                </button>
                {waitingFor ? <span className="liten"> {tr("Väntar på klart från")} {waitingFor}.</span> : null}
                {allows(call, "line.available.publish") && call.arrival_state === "arrived" && call.from_place ? (
                  <LineFreeButton call={call} snapshot={snapshot} busy={busy} onSend={onSend} />
                ) : null}
              </>
            ) : allows(call, "train.set_aside") ? (
              <button type="button" disabled={busy} onClick={() => onSend("train.set_aside", { call: call.call }, call)}>
                {tr("Ställ undan")}
              </button>
            ) : null}
          </div>
        ))
      ) : (
        <p className="tom">{tr("Inga tåg på stationen.")}</p>
      )}
      <h3>{tr("Har lämnat ·")} {left.length}</h3>
      {left.length ? (
        left.map(({ train, to, exit }) => (
          <div key={train.call} className="kort">
            <div className="rad">
              <b className="tm-mono">{train.train_number}</b> {tr("mot")} {to}
              {exit ? ` · ${exitLabel(outside, exit)}` : ""}
              <span className="tm-fyll" />
              <span className="chip">{tr("På linjen")}</span>
            </div>
            <DriverSaid snapshot={snapshot} trainNumber={train.train_number} />
            <p className="liten">{tr("Avgick")} {train.departed_at.slice(0, 5)} {tr("· försvinner härifrån när")} {to} {tr("tagit emot det.")}</p>
          </div>
        ))
      ) : (
        <p className="tom">{tr("Inga tåg på linjen härifrån.")}</p>
      )}
      <h3>{tr("Härnäst enligt tidtabellen")}</h3>
      {next.length ? (
        <ul className="harnast">
          {next.map(({ call, time, kind, other }) => (
            <li key={call.call}>
              <span className="tm-mono">{time.slice(0, 5)}</span> <span>{tr(kind)} <b className="tm-mono">{call.train_number}</b> {kind === "Ank" ? tr("från") : tr("mot")} {other}</span>
              {call.planned_track ? <span className="liten"> {tr("· spår")} {trackLabel(snapshot, outside, call.planned_track)}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="tom">{tr("Inget mer i dag.")}</p>
      )}
      <p className="liten fot">{tr("Tågnummer, planerat spår, tidtabell och tåg på väg hit kommer från Hubben. Utan spårplan följer tågnumret knapparna.")}</p>
    </section>
  );
}

function LineFreeButton({ call, snapshot, busy, onSend }: { call: CallHere; snapshot: Snapshot; busy: boolean; onSend: Send }) {
  const section = snapshot.sections.find((s) => s.other_place === call.from_place);
  if (!section) return null;
  return (
    <button type="button" disabled={busy} onClick={() => onSend("line.available.publish", { call: call.call, section: section.section }, call)}>
      {tr("Linjen ledig")}
    </button>
  );
}

export function Klarering({ snapshot, outside, busy, stale, onSend }: TrafficProps) {
  const [showAll, setShowAll] = useState(false);
  const here = snapshot.place.name;
  return (
    <section className="kolumn" aria-labelledby="kol-klarering">
      <h2 id="kol-klarering" tabIndex={-1}>
        {tr("Klarering")} {stale ? <span className="chip gul">{tr("Gammal bild")}</span> : <span className="liten">{tr("begäran och svar")}</span>}
      </h2>
      {blocks(snapshot, outside).map((block) => (
        <div key={block.section.section} className="block">
          <h3>
            {block.heading}
            {block.neighbour?.phone ? <span className="liten tm-mono">{tr("tel")} {block.neighbour.phone}</span> : null}
          </h3>
          {block.incoming.map((c) => {
            const call = snapshot.calls.find((x) => x.train_number === c.train_number && x.from_place === c.from_place);
            return (
              <div key={c.clearance_id} className="kort begaran">
                {c.reminders ? <p className="paminn">{tr("▲ Påminnelse · obesvarad sedan")} {c.requested_at.slice(0, 5)}</p> : null}
                <p className="arende">
                  <b className="marke">{tr("Begäran")}</b>
                  <span>{nameOf(snapshot, c.from_place)} {tr("begär klart för")} <b className="tm-mono">{c.train_number}</b> {tr("hit")}</span>
                  <time>{c.requested_at}</time>
                </p>
                <p className="liten">
                  {block.exitName ? tr("På {0}", block.exitName) : tr("Från {0}", nameOf(snapshot, c.from_place))}
                  {call?.planned_track ? tr(", planerat spår {0}.", trackLabel(snapshot, outside, call.planned_track)) : "."}
                </p>
                <button type="button" className="primar" disabled={busy} onClick={() => onSend("clearance.response", { clearance_id: c.clearance_id, approved: true }, undefined, c)}>
                  {tr("Ge klart")}
                </button>{" "}
                <button type="button" className="fara" disabled={busy} onClick={() => onSend("clearance.response", { clearance_id: c.clearance_id, approved: false }, undefined, c)}>
                  {tr("Neka")}
                </button>
                <span className="liten"> {stale ? tr("Vänta på kontakt.") : tr("Trafikledningen ser den.")}</span>
              </div>
            );
          })}
          {block.asked.map((c) => (
            <div key={c.clearance_id} className="kort">
              <p className="arende">
                <span>{tr("Du begärde klart för")} <b className="tm-mono">{c.train_number}</b></span>
                <time>{c.requested_at}</time>
              </p>
              <span className="chip gul">{tr("Väntar på svar")}</span>{" "}
              {c.reminders ? <p className="liten">{c.reminders === 1
                ? tr("{0} har påmints 1 gång.", nameOf(snapshot, c.to_place))
                : tr("{0} har påmints {1} gånger.", nameOf(snapshot, c.to_place), c.reminders)}</p> : null}
              <button type="button" disabled={busy} onClick={() => onSend("clearance.cancel", { clearance_id: c.clearance_id }, undefined, c)}>
                {tr("Återta")}
              </button>
            </div>
          ))}
          {block.cleared.map((c) => (
            <div key={c.clearance_id} className="kort klart">
              <p>
                {tr("Klart för")} <b className="tm-mono">{c.train_number}</b> {tr("mot")} {nameOf(snapshot, c.to_place)} <span className="chip gron">{tr("Klart")}</span>
              </p>
              <button type="button" disabled={busy} onClick={() => onSend("clearance.cancel", { clearance_id: c.clearance_id }, undefined, c)}>
                {tr("Återta")}
              </button>
            </div>
          ))}
          {block.clearedIn.map((c) => (
            <div key={c.clearance_id} className="kort">
              <p>
                {nameOf(snapshot, c.from_place)} {tr("har klart för")} <b className="tm-mono">{c.train_number}</b> {tr("hit")} {stale ? <span className="chip gul">{tr("Senaste besked")}</span> : <span className="chip gron">{tr("Klart")}</span>}
              </p>
              {block.section.clearance_mode === "direct" ? <p className="liten">{tr("Direkt klarering: Hubben gav klart när linjen var fri.")}</p> : null}
            </div>
          ))}
          {block.lineFree.map((id) => (
            <div key={id} className="kort">
              <p>{nameOf(snapshot, block.section.other_place)}{tr(": linjen ledig")}</p>
              <button type="button" disabled={busy} onClick={() => onSend("line.available.acknowledge", { message_id: id })}>
                {tr("Kvittera")}
              </button>
            </div>
          ))}
          {block.free && !block.incoming.length && !block.clearedIn.length ? (
            <div className="rad fri">
              {stale ? <span className="chip gul">{tr("Läget är okänt")}</span> : (
                <span className={block.section.detected ? "chip gul" : "chip gron"}>{block.section.detected ? tr("Linjen belagd enligt detekteringen") : tr("Linjen fri")}</span>
              )}
              <span className="tm-fyll" />
              {block.canAsk ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    block.canAsk &&
                    onSend(
                      "clearance.request",
                      { call: block.canAsk.call, section: block.section.section, clearance_id: `tkl-${Date.now().toString(36)}-${block.canAsk.call}`.slice(0, 80) },
                      block.canAsk,
                    )
                  }
                >
                  {tr("Begär klart för")} {block.canAsk.train_number}
                </button>
              ) : null}
            </div>
          ) : block.section.occupied && !block.asked.length && !block.cleared.length && !block.incoming.length && !block.clearedIn.length ? (
            <p className="liten">{tr("Linjen har ett tåg på sig.")}</p>
          ) : null}
        </div>
      ))}
      <div className="block telefon">
        <h3>{tr("Telefon · från Hubben")}</h3>
        <ul>
          {(showAll ? snapshot.all_places : snapshot.neighbours).map((n) => (
            <li key={n.place}>
              {n.name} <span className="liten">{n.place === snapshot.place.place ? tr("här") : snapshot.neighbours.some((x) => x.place === n.place) ? tr("granne") : n.code}</span>
              <span className="tm-mono">{n.phone ?? "–"}</span>
            </li>
          ))}
        </ul>
        <p className="liten">
          {tr("Numren slås upp i Hubben, för")} {here}{tr("s grannar och alla stationer.")}{" "}
          <button type="button" className="lank" onClick={() => setShowAll(!showAll)}>
            {showAll ? tr("Bara grannarna") : tr("Alla stationer ›")}
          </button>
        </p>
      </div>
    </section>
  );
}

export function Handelser({ journal }: { journal: Happening[] }) {
  return (
    <section className="kolumn" aria-labelledby="kol-handelser">
      <h2 id="kol-handelser" tabIndex={-1}>
        {tr("Händelser")} <span className="liten">{tr("senaste först")}</span>
      </h2>
      {journal.length ? (
        <ul className="handelser">
          {journal.map((h) => (
            <li key={h.id} data-sound={h.sound}>
              <span className="tm-mono">{h.time}</span> <span>{h.text}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="tom">{tr("Inget har hänt sedan sidan öppnades.")}</p>
      )}
    </section>
  );
}
