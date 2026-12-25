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
import { LOCALE, t } from "./i18n";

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
      {view.message || t("Ingen kontakt med Hubben.")}{" "}
      {view.snapshot ? <>{t("Det här är det senaste TKL fick{v}.", { v: view.heard ? ` ${new Date(view.heard).toLocaleTimeString(LOCALE)}` : "" })} </> : null}
      {t("Vänta på kontakt innan du klarerar.")}
    </p>
  );
}

export function Stallverket({ view, outside, journal, screen, sounds, busy: sending, onSend, onExit }: Props) {
  const busy = sending || view.stale;
  const snapshot = view.snapshot;
  if (!snapshot) {
    return view.stale ? <StalePicture view={view} /> : <p className="tom">{view.message ?? t("Väntar på hubben …")}</p>;
  }
  const on = (Object.keys(SOUND_NAMES) as (keyof Sounds)[]).filter((s) => sounds[s]).map((s) => SOUND_NAMES[s].toLowerCase());
  const waiting = snapshot.clearances.filter(c => c.to_place === snapshot.place.place && c.status === "waiting").length;
  return (
    <div className="nollvy">
      <div className="niva">
        <strong className="niva-plats">{snapshot.place.name}</strong>
        <span className="niva-chip">{t("Nivå 0")}</span>
        <span>{t("Klarering utan spårplan.")}</span>
        <span className="liten">{t("Spårplanen läggs till i Studio. Nivå 1 spårplan · 2 signaler och spårledningar · 3 LocoNet.")}</span>
        <span className="liten ljudval">{screen && t("Skärm {screen} · ", { screen })}{on.length ? t("Ljud på för {v}", { v: on.join(", ") }) : t("Ljudet är av på den här skärmen")}</span>
      </div>
      {view.stale ? <StalePicture view={view} /> : null}
      {snapshot.automatic ? (
        <p className="gammal" role="status">
          {t("Automatiken sköter {name} just nu. Trafikledningen kan ge platsen tillbaka i Nu.", { name: snapshot.place.name })}
        </p>
      ) : null}
      <Questions questions={snapshot.questions} busy={busy} onExit={onExit} />
      <nav className="niva-genvagar" aria-label={t("På stationen")}>
        <a href="#kol-tag">{t("Tåg")}</a>
        <a href="#kol-klarering" aria-label={waiting ? t("Klarering, {waiting} väntar på svar", { waiting }) : undefined}>
          {t("Klarering")}{waiting > 0 && <> <span>{waiting}</span></>}
        </a>
        <a href="#kol-handelser">{t("Händelser")}</a>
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
    <section className="fragor" aria-label={t("Hubben frågar")}>
      {questions.map((q) => (
        <div key={q.section} className="fraga">
          <p>
            <b>{t("Hubben frågar:")}</b> {t("Vilken utfart går mot {other_name}?", { other_name: q.other_name })}
            {q.side ? <span className="liten">{t(" Sträckan ligger åt {v}.", { v: SIDE[q.side]?.toLowerCase() ?? "" })}</span> : null}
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
      <p className="liten">{t("Trafikledningen ser samma fråga i Klienter. Det första svaret gäller hela träffen.")}</p>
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
  const label = shown ? t("Spår {trackLabel}", { trackLabel: trackLabel(snapshot, outside, shown) }) : t("Spår?");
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
      <button type="button" ref={trigger} disabled={busy} className="chip knapp-chip" aria-label={t("{label}, byt spår för {train_number}", { label, train_number: call.train_number })}
        aria-expanded={open} onClick={() => setOpen(!open)}>
        {label} ▾
      </button>
      {open && (
        <span className="spar-val" role="group" aria-label={t("Välj spår för {train_number}", { train_number: call.train_number })}>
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
      <span className="chip gul" title={t("Från Lokföraren via Hubben")}>
        {t("Föraren {model_time}: {v}", { model_time: said.model_time, v: DRIVER[said.kind] })}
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
        {t("Tåg")} {stale ? <span className="chip gul">{t("Gammal bild")}</span> : <span className="liten">{t("från Hubben")}</span>}
      </h2>
      <h3>{t("På väg hit · {coming}", { coming: coming.length })}</h3>
      {coming.length ? (
        coming.map(({ train, call, from, exit }) => (
          <div key={train.call} className="kort kommer">
            <div className="rad">
              <b className="tm-mono">{train.train_number}</b> {t("från {from}{v}", { from, v: exit ? ` · ${exitLabel(outside, exit)}` : "" })}
              <span className="tm-fyll" />
              {call ? <TrackChoice call={call} snapshot={snapshot} outside={outside} busy={busy} onSend={onSend} /> : null}
            </div>
            <DriverSaid snapshot={snapshot} trainNumber={train.train_number} />
            <p className="liten">
              {t("Avgick {v}{v2}", { v: train.departed_at.slice(0, 5), v2: call?.arrival ? t(" · ankomst enligt plan {v}", { v: call.arrival.slice(0, 5) }) : "" })}
              {train.planned_track ? <span className="planerat"> {t("· planerat spår {trackLabel}", { trackLabel: trackLabel(snapshot, outside, train.planned_track) })}</span> : null}
            </p>
            <button
              type="button"
              className="primar"
              disabled={busy || !allows(call, "train.arrived")}
              onClick={() => onSend("train.arrived", { call: train.call, track: call?.track ?? null }, call)}
            >
              {t("Ankommit")}
            </button>
            <span className="liten"> {stale ? t("Vänta på kontakt.") : t("Tryck när tåget står inne.")}</span>
          </div>
        ))
      ) : (
        <p className="tom">{t("Inga tåg på väg hit.")}</p>
      )}
      <h3>{t("På stationen · {atStation}", { atStation: atStation.length })}</h3>
      {atStation.length ? (
        atStation.map(({ call, to, waitingFor }) => (
          <div key={call.call} className="kort">
            <div className="rad">
              <b className="tm-mono">{call.train_number}</b>
              {to ? t(" · mot {to}", { to }) : t(" · slutstation")}
              <span className="tm-fyll" />
              <TrackChoice call={call} snapshot={snapshot} outside={outside} busy={busy} onSend={onSend} />
            </div>
            <DriverSaid snapshot={snapshot} trainNumber={call.train_number} />
            <p className="liten">
              {call.departure ? t("Avgår {v} enligt tidtabellen", { v: call.departure.slice(0, 5) }) : t("Tåget slutar här")}
              {call.departure_state === "requested" ? <span className="chip gul">{t("Klarering begärd")}</span> : null}
              {call.departure_state === "cleared" ? <span className="chip gron">{t("Klart")}</span> : null}
            </p>
            {call.to_place ? (
              <>
                <button type="button" className="primar" disabled={busy || !allows(call, "train.departed")} onClick={() => onSend("train.departed", { call: call.call }, call)}>
                  {t("Avgått")}
                </button>
                {waitingFor ? <span className="liten"> {t("Väntar på klart från {waitingFor}.", { waitingFor })}</span> : null}
                {allows(call, "line.available.publish") && call.arrival_state === "arrived" && call.from_place ? (
                  <LineFreeButton call={call} snapshot={snapshot} busy={busy} onSend={onSend} />
                ) : null}
              </>
            ) : allows(call, "train.set_aside") ? (
              <button type="button" disabled={busy} onClick={() => onSend("train.set_aside", { call: call.call }, call)}>
                {t("Ställ undan")}
              </button>
            ) : null}
          </div>
        ))
      ) : (
        <p className="tom">{t("Inga tåg på stationen.")}</p>
      )}
      <h3>{t("Har lämnat · {left}", { left: left.length })}</h3>
      {left.length ? (
        left.map(({ train, to, exit }) => (
          <div key={train.call} className="kort">
            <div className="rad">
              <b className="tm-mono">{train.train_number}</b> {t("mot {to}{v}", { to, v: exit ? ` · ${exitLabel(outside, exit)}` : "" })}
              <span className="tm-fyll" />
              <span className="chip">{t("På linjen")}</span>
            </div>
            <DriverSaid snapshot={snapshot} trainNumber={train.train_number} />
            <p className="liten">{t("Avgick {v} · försvinner härifrån när {to} tagit emot det.", { v: train.departed_at.slice(0, 5), to })}</p>
          </div>
        ))
      ) : (
        <p className="tom">{t("Inga tåg på linjen härifrån.")}</p>
      )}
      <h3>{t("Härnäst enligt tidtabellen")}</h3>
      {next.length ? (
        <ul className="harnast">
          {next.map(({ call, time, kind, other }) => (
            <li key={call.call}>
              <span className="tm-mono">{time.slice(0, 5)}</span> <span>{kind === "Ank" ? t("Ank") : t("Avg")} <b className="tm-mono">{call.train_number}</b> {kind === "Ank" ? t("från") : t("mot")} {other}</span>
              {call.planned_track ? <span className="liten"> {t("· spår {trackLabel}", { trackLabel: trackLabel(snapshot, outside, call.planned_track) })}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="tom">{t("Inget mer i dag.")}</p>
      )}
      <p className="liten fot">{t("Tågnummer, planerat spår, tidtabell och tåg på väg hit kommer från Hubben. Utan spårplan följer tågnumret knapparna.")}</p>
    </section>
  );
}

function LineFreeButton({ call, snapshot, busy, onSend }: { call: CallHere; snapshot: Snapshot; busy: boolean; onSend: Send }) {
  const section = snapshot.sections.find((s) => s.other_place === call.from_place);
  if (!section) return null;
  return (
    <button type="button" disabled={busy} onClick={() => onSend("line.available.publish", { call: call.call, section: section.section }, call)}>
      {t("Linjen ledig")}
    </button>
  );
}

export function Klarering({ snapshot, outside, busy, stale, onSend }: TrafficProps) {
  const [showAll, setShowAll] = useState(false);
  const here = snapshot.place.name;
  return (
    <section className="kolumn" aria-labelledby="kol-klarering">
      <h2 id="kol-klarering" tabIndex={-1}>
        {t("Klarering")} {stale ? <span className="chip gul">{t("Gammal bild")}</span> : <span className="liten">{t("begäran och svar")}</span>}
      </h2>
      {blocks(snapshot, outside).map((block) => (
        <div key={block.section.section} className="block">
          <h3>
            {block.heading}
            {block.neighbour?.phone ? <span className="liten tm-mono">tel {block.neighbour.phone}</span> : null}
          </h3>
          {block.incoming.map((c) => {
            const call = snapshot.calls.find((x) => x.train_number === c.train_number && x.from_place === c.from_place);
            return (
              <div key={c.clearance_id} className="kort begaran">
                {c.reminders ? <p className="paminn">{t("▲ Påminnelse · obesvarad sedan {v}", { v: c.requested_at.slice(0, 5) })}</p> : null}
                <p className="arende">
                  <b className="marke">{t("Begäran")}</b>
                  <span>{t("{nameOf} begär klart för", { nameOf: nameOf(snapshot, c.from_place) })} <b className="tm-mono">{c.train_number}</b> {t("hit")}</span>
                  <time>{c.requested_at}</time>
                </p>
                <p className="liten">
                  {block.exitName ? t("På {exitName}", { exitName: block.exitName }) : t("Från {nameOf}", { nameOf: nameOf(snapshot, c.from_place) })}
                  {call?.planned_track ? t(", planerat spår {trackLabel}.", { trackLabel: trackLabel(snapshot, outside, call.planned_track) }) : "."}
                </p>
                <button type="button" className="primar" disabled={busy} onClick={() => onSend("clearance.response", { clearance_id: c.clearance_id, approved: true }, undefined, c)}>
                  {t("Ge klart")}
                </button>{" "}
                <button type="button" className="fara" disabled={busy} onClick={() => onSend("clearance.response", { clearance_id: c.clearance_id, approved: false }, undefined, c)}>
                  {t("Neka")}
                </button>
                <span className="liten"> {stale ? t("Vänta på kontakt.") : t("Trafikledningen ser den.")}</span>
              </div>
            );
          })}
          {block.asked.map((c) => (
            <div key={c.clearance_id} className="kort">
              <p className="arende">
                <span>{t("Du begärde klart för")} <b className="tm-mono">{c.train_number}</b></span>
                <time>{c.requested_at}</time>
              </p>
              <span className="chip gul">{t("Väntar på svar")}</span>{" "}
              {c.reminders ? <p className="liten">{t("{nameOf} har påmints {reminders} gång{v}.", { nameOf: nameOf(snapshot, c.to_place), reminders: c.reminders, v: c.reminders === 1 ? "" : "er" })}</p> : null}
              <button type="button" disabled={busy} onClick={() => onSend("clearance.cancel", { clearance_id: c.clearance_id }, undefined, c)}>
                {t("Återta")}
              </button>
            </div>
          ))}
          {block.cleared.map((c) => (
            <div key={c.clearance_id} className="kort klart">
              <p>
                {t("Klart för")} <b className="tm-mono">{c.train_number}</b> {t("mot {nameOf}", { nameOf: nameOf(snapshot, c.to_place) })} <span className="chip gron">{t("Klart")}</span>
              </p>
              <button type="button" disabled={busy} onClick={() => onSend("clearance.cancel", { clearance_id: c.clearance_id }, undefined, c)}>
                {t("Återta")}
              </button>
            </div>
          ))}
          {block.clearedIn.map((c) => (
            <div key={c.clearance_id} className="kort">
              <p>
                {t("{nameOf} har klart för", { nameOf: nameOf(snapshot, c.from_place) })} <b className="tm-mono">{c.train_number}</b> {t("hit")} {stale ? <span className="chip gul">{t("Senaste besked")}</span> : <span className="chip gron">{t("Klart")}</span>}
              </p>
              {block.section.clearance_mode === "direct" ? <p className="liten">{t("Direkt klarering: Hubben gav klart när linjen var fri.")}</p> : null}
            </div>
          ))}
          {block.lineFree.map((id) => (
            <div key={id} className="kort">
              <p>{t("{nameOf}: linjen ledig", { nameOf: nameOf(snapshot, block.section.other_place) })}</p>
              <button type="button" disabled={busy} onClick={() => onSend("line.available.acknowledge", { message_id: id })}>
                {t("Kvittera")}
              </button>
            </div>
          ))}
          {block.free && !block.incoming.length && !block.clearedIn.length ? (
            <div className="rad fri">
              {stale ? <span className="chip gul">{t("Läget är okänt")}</span> : (
                <span className={block.section.detected ? "chip gul" : "chip gron"}>{block.section.detected ? t("Linjen belagd enligt detekteringen") : t("Linjen fri")}</span>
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
                  {t("Begär klart för {train_number}", { train_number: block.canAsk.train_number })}
                </button>
              ) : null}
            </div>
          ) : block.section.occupied && !block.asked.length && !block.cleared.length && !block.incoming.length && !block.clearedIn.length ? (
            <p className="liten">{t("Linjen har ett tåg på sig.")}</p>
          ) : null}
        </div>
      ))}
      <div className="block telefon">
        <h3>{t("Telefon · från Hubben")}</h3>
        <ul>
          {(showAll ? snapshot.all_places : snapshot.neighbours).map((n) => (
            <li key={n.place}>
              {n.name} <span className="liten">{n.place === snapshot.place.place ? t("här") : snapshot.neighbours.some((x) => x.place === n.place) ? t("granne") : n.code}</span>
              <span className="tm-mono">{n.phone ?? "–"}</span>
            </li>
          ))}
        </ul>
        <p className="liten">
          {t("Numren slås upp i Hubben, för {here}s grannar och alla stationer.", { here })}{" "}
          <button type="button" className="lank" onClick={() => setShowAll(!showAll)}>
            {showAll ? t("Bara grannarna") : t("Alla stationer ›")}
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
        {t("Händelser")} <span className="liten">{t("senaste först")}</span>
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
        <p className="tom">{t("Inget har hänt sedan sidan öppnades.")}</p>
      )}
    </section>
  );
}
