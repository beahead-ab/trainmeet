import { rowsOf, UNKNOWN_PLACE, type Presence } from "./api";
import { serviceSeconds, serviceTime } from "./clock";
import { stationReport } from "./korplan";
import type { Lok, LokState } from "./store";
import { type Text } from "./text";
import { driverText } from "./trainText";
import { Avatar, Icon, PageHead, Problem, TrainMark } from "./ui";

// Förare (LOK-27, forare.jpg): who drives along my service, by their own check-ins; who is on
// Paus or waits for the start; and which services are free. Names and photos only as the API
// gives them (LOK-37): over the internet without logging in, a driver is no name and no photo.

/** The name the others may see, or the word Förare. */
export const nameOf = (presence: Presence, text: Text) => presence.driver.name ?? text.driver;

function Pill({ presence, text, paper }: { presence: Presence; text: Text; paper: boolean }) {
  return (
    <span className={`lok-forare-pill${presence.me ? " jag" : ""}${presence.checkin?.fading ? " tonar" : ""}`}>
      {presence.me ? <TrainMark /> : <Avatar driver={presence.driver} />}
      <b>{presence.me ? text.youShort : nameOf(presence, text)}</b>
      {presence.service_number && <span>{text.serviceShort(presence.service_number)}</span>}
      {presence.me && presence.checkin && <>
        <span className="lok-dold">{text.checkedIn(presence.checkin.place_name, presence.checkin.model_time)}</span>
        <span aria-hidden="true">{presence.checkin.model_time}</span>
      </>}
      {paper && <span className="lok-papper liten">{text.afterPaper}</span>}
    </span>
  );
}

/** paper: the driver's own service is run after the paper (LOK-13). The list says it only of
 * the driver's own: it has no mark for the others'. */
function DriverRow({ presence, text, paper }: { presence: Presence; text: Text; paper: boolean }) {
  // On a timetable-only meet the assignment and the train have the same number.
  const said = [...new Set([
    presence.driver.state ? text.states[presence.driver.state] : text.levels[presence.driver.level],
    presence.service_number ? text.serviceOf(presence.service_number) : null,
    paper ? text.afterPaper.toLowerCase() : null,
    presence.train_number ? text.trains(presence.train_number) : null,
    !presence.driver.state && presence.checkin ? text.checkedIn(presence.checkin.place_name, presence.checkin.model_time) : null,
  ])]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className={`lok-forare-rad${presence.me ? " jag" : ""}`}>
      <Avatar driver={presence.driver} size="stor" />
      <span>
        <b>
          {nameOf(presence, text)}
          {presence.me && <span className="lok-du">{text.youShort}</span>}
        </b>
        <span>{said}</span>
      </span>
    </li>
  );
}

// Keep the driver's last check-in at its station. The blue train belongs
// to the service, never to a guessed location of the person carrying it.
function trainAlong(lok: Lok, state: LokState, route: [string, string][], text: Text) {
  const { me, korplan } = state;
  const mode = lok.clock.mode();
  if (!me || !korplan || state.planUnavailable || (mode !== "running" && mode !== "stopped") ||
      lok.clock.gameDay() !== me.clock.game_day) return null;
  const own = state.presence?.find(p => p.me);
  const report = stationReport(me, korplan);
  if (!report || !own || own.driver.state || me.driver.state || own.driver.id !== me.driver.id ||
      own.service_number !== korplan.number || (own.train_number && own.train_number !== report.train_number)) return null;
  const calls = rowsOf(korplan).filter(row => row.stops);
  const matches = (call: typeof calls[number]) => call.train === report.train && call.train_number === report.train_number;
  const number = report.train_number;
  if (report.state === "on_the_way") {
    const { from_place: from, to_place: to } = report;
    // Förare lists each station once. After a turn or loop the displayed
    // neighbours need not be the ones in this particular train's route.
    const i = route.findIndex(([place]) => place === from);
    const next = route[i + 1];
    if (i < 0 || !next || next[0] !== to ||
        !calls.some((call, k) => {
          const end = calls[k + 1];
          return call.place === from && matches(call) && end && !end.first_of_train && end.place === to && matches(end);
        })) return null;
    return { place: from, moving: true, label: text.trainOnWay(number, next[1]) };
  }
  const stop = calls.find(call => call.place === report.place && matches(call));
  if (!stop) return null;
  return { place: stop.place, moving: false,
    label: report.state === "done" ? text.trainDone(number, stop.place_name) : text.trainAt(number, stop.place_name) };
}

export function ForareTab({ lok, state, now }: { lok: Lok; state: LokState; now: number | null }) {
  const list = state.presenceServices;
  const text = driverText(state, list?.kind);
  const presence = state.presence ?? [];
  const korplan = state.korplan;
  const route = korplan ? [...new Map(rowsOf(korplan).filter((row) => row.stops && row.place !== UNKNOWN_PLACE).map((row) => [row.place, row.place_name])).entries()] : [];
  // A service run after the paper is marked so wherever it shows (LOK-13): here the driver's own.
  const paper = (p: Presence) => p.me && Boolean(state.me?.service?.paper);
  const along = new Map<string, Presence[]>(route.map(([place]) => [place, []]));
  const train = trainAlong(lok, state, route, text);
  const driving: Presence[] = [];
  const resting: Presence[] = [];
  for (const p of presence) {
    // Paus and Inväntar start are explicit choices. They can coexist with
    // an assignment and a check-in from before the driver changed mode.
    const stop = p.checkin && along.get(p.checkin.place);
    if (p.driver.state) resting.push(p);
    else if (stop) stop.push(p);
    else if (p.service_number) driving.push(p);
    else resting.push(p);
  }
  const free = (list?.services ?? []).filter((offer) => !offer.taken && !offer.done);
  let nextFree: string | null = null;
  let earliest = Infinity;
  for (const { start } of free) {
    const at = serviceSeconds(start);
    if (now !== null && at !== null && at >= now && at < earliest) {
      earliest = at;
      nextFree = serviceTime(start);
    }
  }
  const hidden = presence.some((p) => !p.me && p.driver.name === null);
  return (
    <main className="lok-sida lok-forarsida" id="innehall">
      <PageHead title={text.driversTitle} sub={state.presence ? text.driversOn(presence.length, state.meetName ?? "") : state.meetName} />
      <Problem text={state.presenceProblem ?? state.problem} />
      {state.presenceProblem && (
        <button type="button" className="lok-knapp" onClick={() => void lok.loadPresence()}>{text.tryAgain}</button>
      )}
      {route.length > 0 && (
        <section className="lok-kort lok-langs">
          <h2 className="lok-avsnitt">{text.alongService}</h2>
          <ol>
            {route.map(([place, name]) => (
              <li key={place}>
                {train?.place === place && !train.moving ? <TrainMark /> : <span className="lok-ring" aria-hidden="true" />}
                <b>{name}</b>
                <span className="lok-pills">
                  {along.get(place)?.map((p) => (
                    <Pill key={p.driver.id} presence={p} text={text} paper={paper(p)} />
                  ))}
                </span>
                {train?.place === place && (
                  <span className="lok-forartag">
                    {train.moving && <TrainMark />}
                    <b>{train.label}</b>
                    <span>{text.byStations}</span>
                  </span>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {driving.length > 0 && (
        <section className="lok-kort">
          <h2 className="lok-avsnitt">{text.onTrack}</h2>
          <ul className="lok-forare">
            {driving.map((p) => (
              <DriverRow key={p.driver.id} presence={p} text={text} paper={paper(p)} />
            ))}
          </ul>
        </section>
      )}
      {resting.length > 0 && (
        <section className="lok-kort">
          <h2 className="lok-avsnitt">{text.notOnTrack}</h2>
          <ul className="lok-forare">
            {resting.map((p) => (
              <DriverRow key={p.driver.id} presence={p} text={text} paper={paper(p)} />
            ))}
          </ul>
        </section>
      )}
      {state.presence && !presence.some(p => !p.me) && <p className="lok-not">{text.noDrivers}</p>}
      {hidden && <p className="lok-not">{text.namesHidden}</p>}
      {list && <ul className="lok-lankar">
        <li>
          <button type="button" onClick={() => lok.showAvailable()}>
            <span>{free.length ? text.freeServices(nextFree) : text.noFree}</span>
            {Icon.chevron}
          </button>
        </li>
      </ul>}
      <button type="button" className="lok-knapp incheckning stor" onClick={() => lok.open("checkin")}>
        <TrainMark /> {text.checkInOrPause}
      </button>
    </main>
  );
}
