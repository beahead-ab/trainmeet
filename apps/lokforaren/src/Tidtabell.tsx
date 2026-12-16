import { callDays } from "@trainmeet/hubben";
import type { PaperRow, PaperService, ServiceOffer } from "./api";
import type { Text } from "./text";
import { partsOf, type DayPlan } from "./tjanst";

type Visit = Pick<PaperRow, "place_name" | "arrival" | "departure" | "track" | "note" | "stops"> & {
  day?: { arrival: number; departure: number };
  unreadable?: boolean;
};
type Trip = { number: string | null; calls: Visit[] };

export function timetable(pkg: DayPlan | null, offer: ServiceOffer, paper?: PaperService | null): Trip[] {
  if (offer.service.kind === "paper") {
    if (paper?.service.id !== offer.service.id || !paper.rows?.length) return [];
    return [{ number: paper.train_number, calls: paper.rows }];
  }
  if (!pkg) return [];
  const names = new Map(pkg.places.map(place => [place.id, place.name]));
  return partsOf(pkg, offer).filter(part => part.calls.length).map(({ train, calls }) => {
    const offsets = callDays(train);
    return {
      number: train.number,
      calls: calls.map(call => ({ ...call, place_name: names.get(call.place) ?? call.place, day: offsets.get(call) })),
    };
  });
}

/** One time for a pass. At a stop, keep both times but only print the note once. */
function Times({ visit, text }: { visit: Visit; text: Text }) {
  const pass = visit.stops === false;
  const arrival = { label: text.arrival, time: visit.arrival, day: visit.day?.arrival };
  const departure = { label: text.departure, time: visit.departure, day: visit.day?.departure };
  const times = pass ? [{ ...(visit.departure ? departure : arrival), label: "" }] :
    [arrival, departure].filter(value => value.time);
  if (!times.length) times.push({ label: "", time: null, day: undefined });
  const note = [visit.note, visit.unreadable && text.unreadableTime].filter(Boolean).join(" · ");
  return <>
    {times.map(({ label, time, day }, index) => (
      <tr key={index}>
        <td className="lok-tidslag" aria-label={label || undefined}>
          {label && (label === text.arrival ? text.arrivalShort : text.departureShort)}
        </td>
        <td><b>{visit.place_name}</b>{pass && <span> · {text.passes}</span>}</td>
        <td>{visit.track && <span className="lok-spartext" aria-hidden="true">{text.trackHeading} </span>}{visit.track}</td>
        <td className="tm-mono">{time ? <time>{time}</time> : "–"}
          {!!day && <small>+{day}</small>}
        </td>
      </tr>
    ))}
    {note && <tr className="lok-besoksnot"><td colSpan={4}>{note}</td></tr>}
  </>;
}

/** Planned times from the duty. Live clearance and station reports remain in Körplan. */
export function Tidtabell({ pkg, offer, paper, text }: {
  pkg: DayPlan | null; offer: ServiceOffer; paper?: PaperService | null; text: Text;
}) {
  const trips = timetable(pkg, offer, paper);
  if (!trips.length) return null;
  return (
    <section className="lok-kort lok-tidtabell" aria-labelledby="lok-tidtabell-rubrik">
      <h2 className="lok-overrubrik" id="lok-tidtabell-rubrik">{text.timetable}</h2>
      {trips.map(({ number, calls }, index) => (
        <table key={index}>
          <caption>{number ? text.trainNumber(number) : text.timetable}</caption>
          <thead><tr>
            <th scope="col" aria-label={text.arrival + " / " + text.departure}></th>
            <th scope="col">{text.place}</th>
            <th scope="col">{text.trackHeading}</th>
            <th scope="col">{text.timeHeading}</th>
          </tr></thead>
          <tbody>{calls.map((visit, i) => <Times key={i} visit={visit} text={text} />)}</tbody>
        </table>
      ))}
    </section>
  );
}
