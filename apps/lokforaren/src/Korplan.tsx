import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MESSAGE_KINDS, rowsOf, trainsOf, UNKNOWN_PLACE, type Korplan, type KorplanRow, type MessageKind, type TrainPosition } from "./api";
import { clockText, DAY, timeSeconds } from "./clock";
import { activeDeparture, axisNow, countdown, frammeAllowed, frammeRow, momentsOf, nextStop, nuPosition, onAxis, onLineByPlan, reported, wholeMinutes, type Moment, type NextStop } from "./korplan";
import { PaperBanner, RejectedCard, runningPaper } from "./Papper";
import type { Lok, LokState, Then } from "./store";
import { GivenCard } from "./Tag";
import { speedText, type Text } from "./text";
import { driverText } from "./trainText";
import { chooseWithArrow, Icon, PageHead, Problem, Sheet, TrainMark } from "./ui";

// Körplan (LOK-03, LOK-12, LOK-20–LOK-24, LOK-38, LOK-39, LOK-41): before the start the
// countdown on the meet clock with the real time beside it (fore-start.jpg); then the plan as a
// time axis with the NU-line in yellow on Drift's clock, Drift's reality in blue when the game
// shows it, the clearance's word, Ändrat, and the next stop with check-in at the bottom
// (korplan-*.jpg). The app never gives departure (LOK-11). After the paper (LOK-13, LOK-29,
// papper.jpg) the körplan is the timetable as read from the photos, marked so, with where it
// stands with Trafikledningen; a time that could not be read is shown as unknown, never guessed.

const OPENS_BEFORE = 10 * 60;

const messageIcons: Record<MessageKind, ReactNode> = {
  delayed: Icon.clock,
  stopped_on_line: Icon.stopped,
  needs_help: Icon.help,
  engine_trouble: Icon.wrench,
};

const hhmm = (seconds: number) => clockText(seconds, false);

/** The rows of a körplan after the paper whose times could not be read (KorplanRow.unreadable,
 * LOK-29): shown as unknown, never guessed. */
export function unreadableRows(korplan: Korplan | null): (index: number) => boolean {
  if (!korplan?.paper) return () => false;
  const rows = rowsOf(korplan);
  return (index) => Boolean(rows[index]?.unreadable);
}

/** The körplan's moments, with the unknown times of a paper kept in their place. */
export function momentsFor(state: LokState): Moment[] {
  const korplan = state.korplan;
  if (!korplan) return [];
  const moments = momentsOf(rowsOf(korplan), unreadableRows(korplan));
  // A duty can begin on a train's second day. Its first arrival may be on
  // the previous evening and is not part of this driver's running order.
  const offset = state.me?.service?.start.day_offset ?? 0;
  if (offset) for (const moment of moments) moment.t += offset * DAY;
  return moments;
}

function planNow(state: LokState, moments: Moment[], seconds: number): number {
  // Only an unanchored paper or older plan needs the nearest-day estimate.
  return state.me?.start && !state.korplan?.paper ? seconds : axisNow(moments, seconds);
}

/** – oläslig: a time on the paper that could not be read (LOK-29). */
function Unknown({ text }: { text: Text }) {
  return (
    <>
      –<small className="lok-olaslig">{text.unreadable}</small>
    </>
  );
}

/** What the head says under the service's number: the trains and the way, or with Drift's
 * reality the train, where it goes and how late. */
export function headLine(korplan: Korplan | null, text: Text): string {
  if (!korplan || !rowsOf(korplan).length) return "";
  const trains = [...new Set(rowsOf(korplan).map((row) => row.train_number))].join(", ");
  const first = rowsOf(korplan)[0]!;
  const last = rowsOf(korplan)[rowsOf(korplan).length - 1]!;
  const position = korplan.settings.reality ? korplan.position : null;
  if (position && position.delay) return `${position.train_number} → ${last.place_name} · ${text.late(position.delay)}`;
  const route = `${first.place_name} → ${last.place_name}`;
  return korplan.service.kind === "train" ? route : `${trains} · ${route}`;
}

/** Where the blue train mark goes: before the moment at this index (LOK-38). */
export function markIndex(moments: Moment[], position: TrainPosition | null | undefined): number | null {
  if (!position) return null;
  const ofTrain = (moment: Moment) => moment.row.train === position.train;
  if (position.state === "on_the_way") {
    const from = activeDeparture(moments, position);
    return from === -1 ? null : from + 1;
  }
  if (position.state === "done") {
    const at = moments.map((m, i) => (ofTrain(m) && m.row.place === position.place ? i : -1)).filter((i) => i >= 0);
    return at.length ? at[at.length - 1]! + 1 : null;
  }
  const here = moments.map((m, i) => (ofTrain(m) && m.row.place === position.place ? i : -1)).filter((i) => i >= 0);
  if (!here.length) return null;
  if (position.state === "planned") return here[0]! + 1;
  // Standing at a stop: between its arrival and departure, or after the place's one moment.
  const departure = activeDeparture(moments, position);
  if (departure < 0) return here[here.length - 1]! + 1;
  return moments[departure - 1]?.row.call === moments[departure]!.row.call ? departure : departure + 1;
}

function TrainLine({ position, korplan, text }: { position: TrainPosition; korplan: Korplan; text: Text }) {
  const name = (place: string | null | undefined) => rowsOf(korplan).find((row) => row.place === place)?.place_name ?? place ?? "";
  const said =
    position.state === "on_the_way"
      ? text.trainOnWay(position.train_number, name(position.to_place))
      : position.state === "planned"
        ? text.trainPlanned(position.train_number, name(position.place))
        : position.state === "done"
          ? text.trainDone(position.train_number, name(position.place))
          : text.trainAt(position.train_number, name(position.place));
  return (
    <li className="lok-moment lok-verklighet">
      <span className="lok-tid" />
      <span className="lok-axel">
        <TrainMark />
      </span>
      <span className="lok-innehall">
        <b>{said}</b>
        <span>
          {text.byStations}
          {position.delay ? ` · ${text.late(position.delay)}` : ""}
        </span>
      </span>
    </li>
  );
}

function readSection(selector: ".lok-nasta" | ".lok-nu") {
  const section = document.querySelector<HTMLElement>(selector);
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: selector === ".lok-nu" ? "center" : "start" });
}

function NuLine({ now, fraction, text }: { now: number; fraction: number; text: Text }) {
  return (
    <li className="lok-nu" tabIndex={-1} aria-label={`NU ${clockText(now)}`} data-fraction={fraction.toFixed(2)}>
      <span className="lok-nu-tid tm-mono">{clockText(now)}</span>
      <span className="lok-nu-linje" aria-hidden="true" />
      <button type="button" className="lok-lank lok-till-nasta" onClick={() => readSection(".lok-nasta")}>{text.next}</button>
    </li>
  );
}

function Moments({ lok, state, korplan, moments, now, text }: { lok: Lok; state: LokState; korplan: Korplan; moments: Moment[]; now: number; text: Text }) {
  const nu = nuPosition(moments, now);
  const active = runningPaper(state);
  const paper = active && korplan.paper && korplan.service.kind === "paper" && korplan.service.id === active.paper ? active : null;
  const start = paper?.start;
  const first = moments[0];
  const seconds = start && !start.unreadable ? timeSeconds(start.time) : null;
  const begins = first && !first.unknown && seconds !== null ? onAxis(seconds, first.t) : null;
  // A start on the cover can precede the first call (also across midnight).
  // This is not a call: no check-in, departure or change to NÄSTA.
  const started = begins !== null && begins <= now;
  const preparation = start && first && begins !== null && begins < first.t ? (
    <li key="start" className={`lok-moment lok-forbered${started ? " passerad" : ""}`}>
      <span className="lok-tid tm-mono">{start.time}</span>
      <span className="lok-axel"><span className="lok-prick" /></span>
      <span className="lok-innehall">
        <b>{text.serviceBegins}</b>
        <span className="lok-vad">{start.place_name}</span>
      </span>
    </li>
  ) : null;
  const reality = korplan.settings.reality;
  const position = reality ? korplan.position : null;
  const mark = markIndex(moments, position);
  const checkin = korplan.checkin;
  const lineRef = useRef<HTMLDivElement>(null);
  // Follow the NU-line when it passes a moment, unless the driver has just scrolled.
  const touched = useRef(0);
  useEffect(() => {
    const axis = lineRef.current;
    if (!axis) return;
    const panel = axis.closest("main")?.querySelector(".lok-nasta");
    // The first observation follows NU. If the font changes how many lines
    // fit, NÄSTA can subsequently go from a plain section to a sticky panel.
    const follow = () => {
      if (Date.now() - touched.current < 8000) return;
      const line = axis.querySelector(".lok-nu");
      if (!line || document.querySelector("dialog[open]") || panel === document.activeElement) return;
      const header = line.closest(".lok")?.querySelector(".tm-sidhuvud");
      const top = header?.getBoundingClientRect().bottom ?? 0;
      const bottom = Math.min(innerHeight, panel?.getBoundingClientRect().top ?? innerHeight);
      if (bottom <= top || (panel?.contains(document.activeElement) && getComputedStyle(panel).position === "static")) return;
      // Keep the heading in view when the next pair of moments already fits.
      const next = line.nextElementSibling;
      const last = next?.nextElementSibling ?? next ?? line;
      const y = line.getBoundingClientRect().top;
      // Before the first call the driver needs the approval status and photo
      // button above NU. Don't scroll them out of view to show later calls.
      if (paper && nu.index === 0 && y >= top) {
        const banner = line.closest("main")?.querySelector(".lok-papper-banner");
        const room = (banner?.getBoundingClientRect().top ?? top) - top;
        const shift = Math.min(room, line.getBoundingClientRect().bottom + 4 - bottom);
        if (shift > 0) window.scrollBy({ top: shift, behavior: "instant" });
        return;
      }
      if (y >= top && last.getBoundingClientRect().bottom + 8 <= bottom) return;
      const offset = y - top - (bottom - top) * 0.4;
      if (offset > 0 || y < top) window.scrollBy({
        top: offset, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
    };
    // Observing the time axis as well would produce a resize loop when
    // the "Next" shortcut on that axis appears or disappears.
    if (!panel) return follow();
    const observer = new ResizeObserver(follow);
    observer.observe(panel);
    window.addEventListener("resize", follow);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", follow);
    };
  }, [nu.index, started, paper?.paper]);
  const items: ReactNode[] = [];
  const extra = (index: number) => {
    if (index === 0 && started) items.push(preparation);
    if (nu.index === index) items.push(<NuLine key={`nu-${index}`} now={now} fraction={nu.fraction} text={text} />);
    if (index === 0 && !started) items.push(preparation);
    if (mark === index && position) items.push(<TrainLine key={`tag-${index}`} position={position} korplan={korplan} text={text} />);
  };
  const severalTrains = moments.some(moment => moment.row.train !== moments[0]?.row.train);
  moments.forEach((moment, index) => {
    extra(index);
    const row = moment.row;
    const firstOfRow = index === 0 || moments[index - 1]!.row.call !== row.call;
    if ((severalTrains || (paper && row.train_number)) && row.first_of_train && firstOfRow) {
      const ofTrain = rowsOf(korplan).filter((r) => r.train === row.train);
      items.push(
        <li key={`train-${row.call}`} className="lok-moment lok-tagbricka">
          <span className="lok-tid" />
          <span className="lok-axel" />
          <span className="lok-innehall">
            <span className="lok-tagnummer tm-mono">{row.train_number}</span> {ofTrain[0]?.place_name} → {ofTrain[ofTrain.length - 1]?.place_name}
          </span>
        </li>,
      );
    }
    items.push(<MomentRow key={`${row.call}-${moment.kind}`} lok={lok} state={state} korplan={korplan} moment={moment} firstOfRow={firstOfRow} passed={moment.t <= now} now={now} delay={position?.train === row.train ? (position?.delay ?? 0) : 0} checkedHere={Boolean(checkin && firstOfRow && checkin.place === row.place && (!checkin.train || checkin.train === row.train))} text={text} />);
  });
  extra(moments.length);
  return (
    <div className="lok-tidsaxel" ref={lineRef} onTouchStart={() => (touched.current = Date.now())} onWheel={() => (touched.current = Date.now())}>
      <ol>{items}</ol>
    </div>
  );
}

function MomentRow({ lok, state, korplan, moment, firstOfRow, passed, now, delay, checkedHere, text }: { lok: Lok; state: LokState; korplan: Korplan; moment: Moment; firstOfRow: boolean; passed: boolean; now: number; delay: number; checkedHere: boolean; text: Text }) {
  const row = moment.row;
  const arrived = moment.kind === "arrival" && reported(korplan, state.framme, row.call);
  const real = row.real;
  const changed = lok.marks.shows(row, now);
  const planned = moment.unknown ? null : moment.kind === "arrival" ? row.arrival ?? row.departure : row.departure ?? row.arrival;
  let reality: string | null = null;
  if (real && moment.kind === "arrival" && real.arrived) reality = text.arrived(real.arrived);
  else if (real && moment.kind === "departure" && real.departed) reality = text.departed(real.departed);
  else if (real && moment.kind === "departure" && real.here && passed) reality = text.standsStill;
  else if (korplan.settings.reality && !passed && delay > 0 && planned) reality = text.about(hhmm((timeSeconds(planned) ?? 0) + delay * 60));
  const time = moment.unknown ? <Unknown text={text} /> : planned;
  const checkin = checkedHere ? korplan.checkin : null;
  if (moment.kind === "pass") {
    return (
      <li className={`lok-moment lok-passage${passed ? " passerad" : ""}${moment.unknown ? " okand" : ""}`}>
        <span className="lok-tid tm-mono">
          {time}
          {reality && <small className="lok-verklig">{reality}</small>}
        </span>
        <span className="lok-axel">
          <span className="lok-prick liten" />
        </span>
        <span className="lok-innehall">
          <span>
            <b>{row.place_name}</b> · {text.passes}
            {row.place === UNKNOWN_PLACE && ` · ${text.notInMeet}`}
          </span>
          {changed && <Changed text={text} lok={lok} moment={moment} first={firstOfRow} now={now} />}
        </span>
      </li>
    );
  }
  const what = moment.kind === "arrival" ? text.arrival : text.departure;
  return (
    <li className={`lok-moment${passed ? " passerad" : ""}${row.real?.here ? " har" : ""}${moment.unknown ? " okand" : ""}`}>
      <span className="lok-tid tm-mono">
        {time}
        {reality && <small className="lok-verklig">{reality}</small>}
      </span>
      <span className="lok-axel">
        <span className={`lok-prick${checkin ? " incheckad" : ""}`}>{checkin ? Icon.tag : null}</span>
      </span>
      <span className="lok-innehall">
        {firstOfRow && (
          <span className="lok-plats">
            <b>{row.place_name}</b>
            {row.place === UNKNOWN_PLACE && <span className="lok-bricka">{text.notInMeet}</span>}
            {korplan.settings.arrival && row.unmanned && moment.kind === "arrival" && !arrived && <span className="lok-bricka">{text.unmanned}</span>}
            {checkin && <span className="lok-du">{text.you(checkin.model_time)}</span>}
          </span>
        )}
        <span className="lok-vad">
          {what}
          {row.track ? ` · ${text.track(row.track)}` : ""}
          {moment.unknown ? ` · ${text.unreadableTime}` : ""}
        </span>
        {changed && <Changed text={text} lok={lok} moment={moment} first={firstOfRow} now={now} />}
        {firstOfRow && row.note && <span className="lok-anmarkning">{row.note}</span>}
        {moment.kind === "departure" &&
          (row.real?.late_oncoming ?? []).map((late) => (
            <span key={late.train} className="lok-sen">
              {text.lateOncoming(late.train_number, late.delay)}
            </span>
          ))}
        {moment.kind === "arrival" && row.last && <span className="lok-anmarkning">{text.serviceEnds}</span>}
        {arrived && <span className="lok-du">{text.framme(row.place_name)}</span>}
      </span>
    </li>
  );
}

function Changed({ text, lok, moment, first, now }: { text: Text; lok: Lok; moment: Moment; first: boolean; now: number }) {
  const { row, kind } = moment;
  const badge = <span className="lok-andrat">{text.changed}</span>;
  if (!row.changes?.length) return badge;
  const changes = lok.marks.details(row, now).filter(({ field }) => {
    if (field === "arrival" || field === "departure") {
      return kind === "pass" || field === kind || (!row[field] && first);
    }
    return first;
  });
  if (!changes.length) return null;
  const labels = changes.flatMap(({ field, previous }) => {
    if (field === "other") return [];
    const current = row[field];
    if (!current) return [];
    const label = (value: string) => field === "track" ? text.track(value) : value;
    return previous ? [text.previousValue(label(current), label(previous))] : [label(current)];
  });
  return <span className="lok-andrade-varden">{badge}{labels.join(" · ")}</span>;
}

/** Utfartssignalens besked for the departure the driver is waiting for (LOK-08). */
export function exitSignalFor(moments: Moment[], next: NextStop, position?: TrainPosition | null): NonNullable<KorplanRow["exit_signal"]> | null {
  if (position?.state === "on_the_way") {
    const from = moments[activeDeparture(moments, position)]?.row;
    return from?.exit_signal && from.exit_signal.to_place === position.to_place ? from.exit_signal : null;
  }
  if (next.moment.kind === "departure") return next.moment.row.exit_signal ?? null;
  const index = moments.indexOf(next.moment);
  for (let i = index - 1; i >= 0; i -= 1) {
    const moment = moments[i]!;
    if (moment.row.train !== next.moment.row.train) break;
    if (moment.kind === "departure") return moment.row.exit_signal?.to_place === next.moment.row.place ? moment.row.exit_signal : null;
  }
  return null;
}

/** Tågklareringens besked for the next stop (LOK-21): for a departure its own, for an arrival
 * the one for the section into it; with the row it was asked from. */
export function clearanceFor(moments: Moment[], next: NextStop, position?: TrainPosition | null): { said: NonNullable<KorplanRow["clearance"]>; from: KorplanRow } | null {
  // A halt inside the section has its own times but no clearance of its own.
  if (position?.state === "on_the_way") {
    const from = moments[activeDeparture(moments, position)]?.row;
    return from?.clearance && from.clearance.to_place === position.to_place ? { said: from.clearance, from } : null;
  }
  if (next.moment.kind === "departure") return next.moment.row.clearance ? { said: next.moment.row.clearance, from: next.moment.row } : null;
  const index = moments.indexOf(next.moment);
  for (let i = index - 1; i >= 0; i -= 1) {
    const moment = moments[i]!;
    if (moment.row.train !== next.moment.row.train) break;
    if (moment.kind === "departure") return moment.row.clearance?.to_place === next.moment.row.place ? { said: moment.row.clearance, from: moment.row } : null;
  }
  return null;
}

/** NÄSTA at the bottom (korplan-plan.jpg): the next stop, its track, what is passed on the way,
 * the clearance's word, check-in, Framme where it may be said, and the four messages. */
export function NextPanel({ lok, state, korplan, moments, now }: { lok: Lok; state: LokState; korplan: Korplan; moments: Moment[]; now: number }) {
  const panel = useRef<HTMLElement>(null);
  // At large text sizes a sticky panel can hide the entire running order.
  // Let it scroll with the page and offer shortcuts in both directions.
  useLayoutEffect(() => {
    const element = panel.current!;
    const fit = () => element.toggleAttribute("data-long", element.offsetHeight > innerHeight * 0.38);
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    window.addEventListener("resize", fit);
    fit();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, []);
  const text = driverText(state);
  const position = korplan.settings.reality ? korplan.position : null;
  const next = nextStop(moments, now, position);
  const trackChanged = next && lok.marks.details(next.moment.row, now).some(c => c.field === "track");
  const delay = next && position?.train === next.moment.row.train ? (position.delay ?? 0) : 0;
  const framme = frammeRow(moments, now, position);
  const mayFramme = frammeAllowed(framme, korplan.settings.arrival) && framme !== null && !reported(korplan, state.framme, framme.call);
  const lastRow = rowsOf(korplan)[rowsOf(korplan).length - 1];
  const inProgress = position?.state === "on_the_way" || position?.state === "at";
  const finishing = !state.planUnavailable && !inProgress && !mayFramme && lastRow && (framme?.call === lastRow.call || !next);
  const place = next?.moment.row ?? lastRow;
  const clearance = next && korplan.settings.clearances ? clearanceFor(moments, next, position) : null;
  const exitSignal = next ? exitSignalFor(moments, next, position) : null;
  const placeName = (id: string) => rowsOf(korplan).find((row) => row.place === id)?.place_name ?? id;
  const towards = next?.moment.kind === "departure" ? moments.slice(moments.indexOf(next.moment) + 1).find((m) => m.kind !== "pass")?.row.place_name : null;
  const minutes = next ? wholeMinutes(next.moment.t + delay * 60 - now) : 0;
  const unknown = Boolean(next?.moment.unknown);
  const paper = runningPaper(state);
  // A place on the paper the meet does not have cannot be checked in at: choose one instead.
  const checkInHere = !state.planUnavailable && place && place.place !== UNKNOWN_PLACE ? place : null;
  return (
    <section className="lok-nasta" ref={panel} tabIndex={-1} aria-label={text.next}>
      {next ? (
        <>
          <div className="lok-nasta-rad">
            {state.planUnavailable ? (
              <span className="lok-overrubrik lok-enligt-plan">{text.timetableOnly}</span>
            ) : (
              <span className="lok-overrubrik">{next.moment.kind === "departure" ? text.departure : text.next}</span>
            )}
            <span className={delay > 0 ? "lok-sen" : undefined}>{unknown ? text.unreadableTime : delay > 0 && next.moment.kind === "departure" ? text.late(delay) : text.inMinutes(minutes)}</span>
          </div>
          <div className="lok-nasta-rad stor">
            <b>{next.moment.kind === "arrival" ? text.arrivalAt(next.moment.row.place_name) : next.moment.row.place_name}</b>
            <b className="tm-mono">{unknown ? "–" : hhmm(next.moment.t + (next.moment.kind === "arrival" ? delay * 60 : 0))}</b>
          </div>
          <div className="lok-chips">
            {next.moment.row.track && <span className={`lok-chip-liten${trackChanged ? " andrat" : ""}`}>{text.track(next.moment.row.track)}</span>}
            {towards && <span className="lok-chip-liten">{text.towards(towards)}</span>}
            {next.passes.map((pass) => (
              <span key={pass.row.call} className="lok-chip-liten gra">
                {text.passesWithout(pass.row.place_name)}
              </span>
            ))}
            {delay > 0 && next.moment.kind === "arrival" && <span className="lok-chip-liten sen">{text.plusMinutes(delay)}</span>}
            {lok.marks.shows(next.moment.row, now) && <span className="lok-chip-liten andrat">{text.changed}</span>}
          </div>
          {clearance && (
            <p className={`lok-klarering ${clearance.said.status}`}>
              {clearance.said.status === "waiting" ? Icon.clock : Icon.pin}
              <span>
                {clearance.said.status === "approved" ? (
                  <b>{text.clearApproved(placeName(clearance.said.to_place))}</b>
                ) : clearance.said.status === "waiting" ? (
                  text.clearWaiting(clearance.from.place_name, placeName(clearance.said.to_place))
                ) : (
                  text.clearRejected(clearance.from.place_name, placeName(clearance.said.to_place))
                )}
                {clearance.said.status === "approved" && clearance.said.track ? ` ${text.clearTrack(placeName(clearance.said.to_place), next.moment.row.train_number, clearance.said.track)}` : ""}
              </span>
            </p>
          )}
          {exitSignal && (
            <p className={`lok-utfart ${exitSignal.aspect}`}>{text.exitSignal(exitSignal.aspect)}</p>
          )}
          {((next.moment.kind === "departure" && korplan.settings.clearances) || exitSignal) && <p className="lok-not">{text.departureNote}</p>}
        </>
      ) : (
        <div className="lok-nasta-rad stor">
          {state.planUnavailable ? <b className="lok-enligt-plan">{text.timetableOnly}</b> : <b>{text.serviceEnds}</b>}
        </div>
      )}
      {mayFramme && framme && <p className="lok-not">{text.frammeNote(framme.place_name)}</p>}
      {finishing && <p className="lok-not">{text.finishNote}</p>}
      {korplan.checkin && <p className={`lok-incheckad${korplan.checkin.fading ? " tonar" : ""}`}>{text.checkedIn(korplan.checkin.place_name, korplan.checkin.model_time)}</p>}
      <Problem text={state.problem} />
      <div className="lok-nasta-knappar">
        {mayFramme && framme ? (
          <button type="button" className="lok-knapp gron" disabled={state.busy} onClick={() => void lok.framme(framme.call)}>
            {Icon.check} {text.framme(framme.place_name)}
          </button>
        ) : finishing && lastRow ? (
          <button type="button" className="lok-knapp gron" disabled={state.busy} onClick={() => void lok.framme(lastRow.call)}>
            {Icon.check} {text.finish}
          </button>
        ) : checkInHere ? (
          <button type="button" className="lok-knapp incheckning" disabled={state.busy} onClick={() => void lok.checkIn(checkInHere.place, checkInHere.track ?? null)}>
            <TrainMark /> {text.checkIn(checkInHere.place_name)}
          </button>
        ) : (
          place && (
            <button type="button" className="lok-knapp incheckning" disabled={state.busy} onClick={() => lok.open("checkin")}>
              <TrainMark /> {text.checkInTitle}
            </button>
          )
        )}
        <button type="button" className="lok-knapp ikon" aria-label={text.sayToDispatch} onClick={() => lok.open("messages")}>
          {Icon.message}
        </button>
        {paper ? (
          <button type="button" className="lok-knapp ikon" aria-label={text.paperPhotos} onClick={() => lok.navigate("papper")}>
            {Icon.camera}
          </button>
        ) : (
          <button type="button" className="lok-knapp ikon" aria-label={text.wholeService} onClick={() => lok.select(state.me?.service ?? null)}>
            {Icon.paper}
          </button>
        )}
      </div>
    </section>
  );
}

/** Before the start (fore-start.jpg): the countdown on the meet clock and the real time beside
 * it, the reminders, and Inväntar start. */
export function ForeStart({ lok, state, now, moments }: { lok: Lok; state: LokState; now: number; moments: Moment[] }) {
  const text = driverText(state);
  const me = state.me!;
  const start = me.start!;
  const speed = lok.clock.speed();
  const mode = lok.clock.mode();
  const left = countdown(start, now, speed, mode === "running");
  const train = me.service?.service.kind === "train";
  const place = me.service?.start.place_name ?? "";
  const day = Math.floor(start.seconds / DAY);
  const begins = day ? `${start.time} +${day}` : start.time;
  const first = moments.find((moment) => moment.kind === "departure" && !moment.unknown) ?? moments.find((moment) => !moment.unknown);
  const toward = first ? moments.slice(moments.indexOf(first) + 1).find((m) => m.kind !== "pass") : undefined;
  const state_ = me.driver.state;
  const events: { time: number; title: string; note: string; kind?: string }[] = [];
  if (state.remindersOn && left.game > 20 * 60) events.push({ time: start.seconds - 20 * 60, title: text.reminder, note: text.reminderNote(20) });
  if (left.game > OPENS_BEFORE) events.push({ time: start.seconds - OPENS_BEFORE, title: text.opens, note: text.opensNote });
  const startNote = first?.index === 0 && first.row.place === me.service?.start.place ? first.row.note : null;
  const direction = [first?.row.track ? text.track(first.row.track) : null, toward ? text.towards(toward.row.place_name) : null].filter(Boolean).join(" · ");
  if (train && first?.t === start.seconds) {
    events.push({ time: start.seconds, title: text.departureAt(place), note: [direction, startNote].filter(Boolean).join(" · "), kind: "verklig" });
  } else {
    events.push({ time: start.seconds, title: train ? text.trainNumber(me.service!.number) : text.serviceBegins, note: startNote || place });
    if (first && first.t !== start.seconds) events.push({ time: first.t, title: text.departureAt(first.row.place_name), note: direction, kind: "verklig" });
  }
  return (
    <section className="lok-fore">
      <p className="lok-fore-rubrik">{train ? text.trainDeparts(begins, place) : text.beginsAt(begins, place)}</p>
      <p className="lok-nedrakning">{text.minutesLeft(wholeMinutes(left.game))}</p>
      <p className="lok-fore-ord">{text.leftOnClock}</p>
      {left.real !== null && <p className="lok-not">{text.realTime(wholeMinutes(left.real), speedText(speed))}</p>}
      {mode === "stopped" && <p className="lok-not">{text.stoppedClock}</p>}
      <div className="lok-kort">
        <h2 className="lok-avsnitt">{text.whatHappens}</h2>
        <ol className="lok-handelser">
          <li className="nu">
            <span className="tm-mono">{hhmm(now)}</span>
            <span className="lok-ring" aria-hidden="true" />
            <span>
              <b>{text.now}</b>
              <span>{state_ ? text.youAre(text.states[state_]) : text.noState}</span>
            </span>
          </li>
          {events.map((event) => (
            <li key={`${event.time}-${event.title}`} className={event.kind}>
              <span className="tm-mono">{hhmm(event.time)}</span>
              <span className="lok-ring" aria-hidden="true" />
              <span>
                <b>{event.title}</b>
                <span>{event.note}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>
      <div className="lok-knappar">
        <button type="button" className="lok-knapp mjuk stor" onClick={() => lok.seeKorplan()}>
          {text.showKorplan}
        </button>
        <button type="button" className="lok-knapp stor" onClick={() => lok.open("release")}>
          {text.release}
        </button>
      </div>
      {!state_ && (
        <button type="button" className="lok-knapp" disabled={state.busy} onClick={() => void lok.profile({ state: "waiting_start" })}>
          {text.standWaiting}
        </button>
      )}
      {state.remindersOn && lok.notificationsAskable() && (
        <button type="button" className="lok-knapp" onClick={() => void lok.askNotifications()}>
          {Icon.bell} {text.allowNotifications}
        </button>
      )}
    </section>
  );
}

export function KorplanTab({ lok, state, now }: { lok: Lok; state: LokState; now: number | null }) {
  const text = driverText(state);
  const me = state.me;
  const korplan = state.korplan;
  if (!me?.service) {
    return (
      <main className="lok-sida" id="innehall">
        <PageHead title={text.tabs.korplan} sub={text.noService} />
        <GivenCard lok={lok} state={state} now={now} />
        <RejectedCard lok={lok} state={state} />
        <section className="lok-kort">
          <p>{text.noServiceNote}</p>
          <button type="button" className="lok-knapp primar" onClick={() => lok.navigate("tag")}>
            {text.toTrains}
          </button>
        </section>
      </main>
    );
  }
  const moments = momentsFor(state);
  const at = now === null ? null : planNow(state, moments, now);
  const trains = me.service.service.kind === "train";
  const paper = lok.paperOf(me.service);
  const afterPaper = Boolean(me.service.paper || korplan?.paper);
  const before = me.start && now !== null ? countdown(me.start, now, lok.clock.speed(), true).game : 0;
  const foreStart = before > OPENS_BEFORE && !state.showKorplan;
  const changedRows = at === null ? [] : rowsOf(korplan).filter(row => lok.marks.shows(row, at));
  const stamps = at === null ? [] : changedRows.flatMap(row => lok.marks.details(row, at).map(c => c.seconds));
  return (
    <main className="lok-sida lok-korplan" id="innehall">
      <PageHead title={trains ? text.trainNumber(me.service.number) : text.serviceNumber(me.service.number)} chip={afterPaper ? text.afterPaper : paper && paper !== me.service.number ? text.paperChip(paper) : null} sub={headLine(korplan, text)} />
      <PaperBanner state={state} />
      <GivenCard lok={lok} state={state} now={now} />
      {changedRows.length > 0 && (
        <p className="lok-andrat-banner" role="status">
          {Icon.bell}
          <span>{stamps.length ? text.changedAt(hhmm(Math.max(...stamps))) : text.changedBanner}</span>
        </p>
      )}
      {korplan && now !== null && foreStart && <ForeStart lok={lok} state={state} now={now} moments={moments} />}
      {korplan && at !== null && !foreStart && (
        <>
          <Moments lok={lok} state={state} korplan={korplan} moments={moments} now={at} text={text} />
          <p className="lok-slapp-rad">
            <button type="button" className="lok-lank" onClick={() => lok.open("release")}>
              {text.release}
            </button>
          </p>
          <NextPanel lok={lok} state={state} korplan={korplan} moments={moments} now={at} />
          <button type="button" className="lok-lank lok-till-nu" onClick={() => readSection(".lok-nu")}>{text.toKorplan}</button>
        </>
      )}
    </main>
  );
}

// --- The sheets ----------------------------------------------------------------------------

/** Säg till trafikledningen (LOK-23, meddela.jpg): four ready messages, one tap and Skicka. */
export function MessageSheet({ lok, state }: { lok: Lok; state: LokState }) {
  const text = driverText(state);
  const [kind, setKind] = useState<MessageKind>("delayed");
  const service = state.me?.service;
  const plan = state.korplan;
  const position = plan?.settings.reality && plan.service.kind === service?.service.kind && plan.service.id === service.service.id
    ? plan.position : null;
  const station = (id?: string | null) => id ? rowsOf(plan).find(row => row.place === id)?.place_name : null;
  const from = station(position?.from_place);
  const to = station(position?.to_place);
  const line = position?.state === "on_the_way" && from && to ? text.between(from, to) : null;
  const sub = service ? [service.service.kind === "train" ? text.trainNumber(service.number) : text.serviceNumber(service.number), trainsOf(service).length && service.service.kind !== "train" ? text.trains(trainsOf(service).join(", ")) : null].filter(Boolean).join(" · ") : null;
  return (
    <Sheet title={text.messageTitle} onClose={() => lok.open(null)} text={text}>
      {sub && <p className="lok-ark-under">{sub}{line && <span> · {line}</span>}</p>}
      <div className="lok-meddelanden" role="radiogroup" aria-label={text.messageTitle} onKeyDown={chooseWithArrow}>
        {MESSAGE_KINDS.map((choice) => (
          <button key={choice} type="button" role="radio" tabIndex={kind === choice ? 0 : -1} aria-checked={kind === choice} className="lok-meddelande" onClick={() => setKind(choice)}>
            {messageIcons[choice]}
            <b>{text.kinds[choice]}</b>
            <span>{text.kindNotes[choice]}</span>
          </button>
        ))}
      </div>
      <p className="lok-not">{text.messageNote}</p>
      <Problem text={state.problem} />
      <button type="button" className="lok-knapp primar stor" disabled={state.busy} onClick={() => void lok.send(kind)}>
        {text.sendKind(text.kinds[kind])}
      </button>
    </Sheet>
  );
}

/** Släpp tjänsten (LOK-25, LOK-35, slapp.jpg): released on the line, the train stands and the
 * dispatcher gets the alarm at once; the driver says what comes next. */
export function ReleaseSheet({ lok, state, now }: { lok: Lok; state: LokState; now: number | null }) {
  const text = driverText(state);
  const [then, setThen] = useState<Then>("pause");
  const korplan = state.korplan;
  const service = state.me?.service;
  const position = korplan?.settings.reality ? korplan.position : null;
  const moments = momentsFor(state);
  const byPlan = now !== null && moments.length > 0 && onLineByPlan(moments, planNow(state, moments, now));
  const name = (place: string | null | undefined) => rowsOf(korplan).find((row) => row.place === place)?.place_name ?? place ?? "";
  let warning: ReactNode = null;
  if (position) {
    if (position.state === "on_the_way") warning = text.releaseOnLine;
  } else if (korplan) {
    warning = (
      <>
        {byPlan && <b>{text.releaseOnLineByPlan} </b>}
        {text.releaseMaybe}
      </>
    );
  }
  return (
    <Sheet title={text.releaseTitle(service?.number ?? "")} onClose={() => lok.open(null)} text={text}>
      <p className="lok-ark-under">{text.releaseNote}</p>
      {position && (
        <div className="lok-lage">
          <TrainMark />
          <span>
            <b>{position.state === "on_the_way" ? text.trainOnWay(position.train_number, name(position.to_place)) : text.trainAt(position.train_number, name(position.place))}</b>
            <span>{text.byStations}</span>
          </span>
        </div>
      )}
      {warning && (
        <p className="lok-varning">
          {Icon.warning}
          <span>{warning}</span>
        </p>
      )}
      <h3 className="lok-avsnitt">{text.whatThen}</h3>
      <div className="lok-alternativ" role="radiogroup" aria-label={text.whatThen} onKeyDown={chooseWithArrow}>
        {(
          [
            ["pause", text.thenPause, text.thenPauseNote],
            ["other", text.thenOther, text.thenOtherNote],
            ["leave", text.thenLeave, text.thenLeaveNote],
          ] as [Then, string, string][]
        ).map(([value, title, note]) => (
          <button key={value} type="button" role="radio" tabIndex={then === value ? 0 : -1} aria-checked={then === value} className="lok-alternativ-val" onClick={() => setThen(value)}>
            <span className="lok-radio" aria-hidden="true" />
            <span>
              <b>{title}</b>
              <span>{note}</span>
            </span>
          </button>
        ))}
      </div>
      <Problem text={state.problem} />
      <button type="button" className="lok-knapp primar stor" disabled={state.busy} onClick={() => void lok.release(then)}>
        {text.releaseHere}
      </button>
    </Sheet>
  );
}

/** Checka in (LOK-22): a place and a track if the driver likes, or Paus. It controls nothing. */
export function CheckInSheet({ lok, state }: { lok: Lok; state: LokState }) {
  const text = driverText(state);
  const fromPlan = state.korplan ? [...new Map(rowsOf(state.korplan).filter((row) => row.stops && row.place !== UNKNOWN_PLACE).map((row) => [row.place, { place: row.place, name: row.place_name }])).values()] : [];
  const places = fromPlan.length ? fromPlan : state.places.map((p) => ({ place: p.place, name: p.name }));
  const [place, setPlace] = useState(places[0]?.place ?? "");
  const [track, setTrack] = useState("");
  return (
    <Sheet title={text.checkInTitle} onClose={() => lok.open(null)} text={text}>
      <p className="lok-ark-under">{text.checkInNote}</p>
      <label className="lok-falt">
        <span>{text.place}</span>
        <select value={place} onChange={(event) => setPlace(event.target.value)}>
          {places.map((p) => (
            <option key={p.place} value={p.place}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="lok-falt">
        <span>{text.trackOptional}</span>
        <input value={track} onChange={(event) => setTrack(event.target.value)} maxLength={12} />
      </label>
      <Problem text={state.problem} />
      <button type="button" className="lok-knapp primar stor" disabled={state.busy || !place} onClick={() => void lok.checkIn(place, track || null)}>
        {text.doCheckIn}
      </button>
      <button
        type="button"
        className="lok-knapp stor"
        disabled={state.busy}
        onClick={() => {
          void lok.profile({ state: "pause" }).then((done) => done && lok.open(null));
        }}
      >
        {text.orPause}
      </button>
    </Sheet>
  );
}

export function Sheets({ lok, state, now }: { lok: Lok; state: LokState; now: number | null }) {
  return (
    <Fragment>
      {state.sheet === "messages" && <MessageSheet lok={lok} state={state} />}
      {state.sheet === "release" && <ReleaseSheet lok={lok} state={state} now={now} />}
      {state.sheet === "checkin" && <CheckInSheet lok={lok} state={state} />}
    </Fragment>
  );
}
