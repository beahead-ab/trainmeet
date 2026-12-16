import type { Package } from "@trainmeet/hubben";
import type { ServiceOffer } from "./api";
import { partsOf } from "./tjanst";
import type { Text } from "./text";

// The rest of the service (LOK-28, LF15): the vehicles and the yards, from the package the
// phone already reads for Topologi. A turn is the trains one set of vehicles runs. A yard is a
// shadow yard, a part of a station (PLAN-34), or any place with planned yard destinations
// (LF27). Printed addresses and consists belong to one duty leg only (LF25).

export type ServiceTrain = {
  id: string;
  number: string;
  trainType: string | null;
  operator: string | null;
  note: string | null;
};

export type Consist = { id: string; name: string; trains: ServiceTrain[] };

export type YardKind = "shadow_yard" | "part" | "planned";
export type Yard = {
  id: string;
  name: string;
  code: string;
  kind: YardKind;
  station: string | null;
  tracks: string[];
  places: string[];
  destinations: { track: string; names: string[] }[];
};

/** The trains the service runs: the duty's legs, the train itself, or the numbers it names. */
export function serviceTrainIds(pkg: Package, offer: ServiceOffer): string[] {
  return [...new Set(partsOf(pkg, offer).map(part => part.train.id))];
}

function asTrain(pkg: Package, id: string): ServiceTrain | null {
  const train = (pkg.trains ?? []).find((found) => found.id === id);
  if (!train) return null;
  return { id: train.id, number: train.number, trainType: train.train_type, operator: train.operator, note: train.note };
}

/** The turns that include a train of the service, each with its trains in the plan's order,
 * and the service's trains that belong to no turn. */
export function consistsOf(pkg: Package, offer: ServiceOffer): { turns: Consist[]; loose: ServiceTrain[] } {
  const mine = new Set(serviceTrainIds(pkg, offer));
  const turns = (pkg.turns ?? [])
    .filter((turn) => (turn.trains ?? []).some((id) => mine.has(id)))
    .map((turn) => ({ id: turn.id, name: turn.name, trains: (turn.trains ?? []).flatMap((id) => { const train = asTrain(pkg, id); return train ? [train] : []; }) }));
  const inTurn = new Set(turns.flatMap((turn) => turn.trains.map((train) => train.id)));
  const loose: ServiceTrain[] = [];
  for (const id of mine) {
    if (inTurn.has(id)) continue;
    const train = asTrain(pkg, id);
    if (train) loose.push(train);
  }
  return { turns, loose };
}

function neighbours(pkg: Package): Map<string, string[]> {
  const near = new Map<string, string[]>();
  const link = (left: string, right: string) => {
    if (left === right) return;
    const add = (from: string, to: string) => {
      const row = near.get(from) ?? [];
      if (!row.includes(to)) row.push(to);
      near.set(from, row);
    };
    add(left, right);
    add(right, left);
  };
  for (const section of pkg.sections ?? []) {
    const parts = section.parts ?? [];
    if (parts.length) {
      const chain = [parts[0]!.from_place, ...parts.map((part) => part.to_place)];
      for (let i = 1; i < chain.length; i += 1) link(chain[i - 1]!, chain[i]!);
    } else link(section.place_a, section.place_b);
  }
  return near;
}

/** A connected place is not necessarily a destination of any track. Only the
 * organiser's explicit assignments belong in the list of destinations. */
export function yardsOf(pkg: Package): Yard[] {
  const byId = new Map(pkg.places.map((place) => [place.id, place]));
  const near = neighbours(pkg);
  const yards: Yard[] = [];
  for (const place of pkg.places) {
    const destinations = (place.tracks ?? []).flatMap(track => {
      const names = (track.destinations ?? []).flatMap(id => {
        const found = byId.get(id);
        return found && id !== place.id ? [found.name] : [];
      });
      return names.length ? [{ track: track.name, names }] : [];
    });
    const tracks = (place.tracks ?? []).filter(track => !track.destinations?.length).map(track => track.name);
    const parent = place.part_of ? byId.get(place.part_of) : undefined;
    if (parent && parent.id !== place.id) {
      yards.push({ id: place.id, name: place.name, code: place.code, kind: "part", station: parent.name, tracks, places: [parent.name], destinations });
    } else if (place.kind === "shadow_yard") {
      const joined = (near.get(place.id) ?? []).flatMap((id) => { const found = byId.get(id); return found ? [found.name] : []; });
      yards.push({ id: place.id, name: place.name, code: place.code, kind: "shadow_yard", station: null, tracks, places: joined, destinations });
    } else if (destinations.length) {
      yards.push({ id: place.id, name: place.name, code: place.code, kind: "planned", station: null, tracks: [], places: [], destinations });
    }
  }
  return yards;
}

function TrainLine({ train }: { train: ServiceTrain }) {
  const detail = [train.trainType, train.operator].filter(Boolean).join(" · ");
  return (
    <li>
      <b className="tm-mono">{train.number}</b>
      {detail && <span>{detail}</span>}
      {train.note && <span className="lok-anmarkning">{train.note}</span>}
    </li>
  );
}

/** Fordon och vagnsätt: the turns the service's trains belong to, and trains with no turn. */
/** The first leg of the selected duty on the traffic day. Never use another
 * leg's address as a fallback, even for the same train number. */
export function ForstaLok({ pkg, offer, text }: { pkg: Package | null; offer: ServiceOffer; text: Text }) {
  if (!pkg || offer.service.kind !== "duty") return null;
  const part = partsOf(pkg, offer)[0];
  const leg = part?.leg;
  const first = part?.calls[0];
  if (!part || !first || (!leg?.locomotive && !leg?.dcc_address)) return null;
  const place = pkg.places.find(p => p.id === first.place);
  return (
    <section className="lok-forstalok" aria-labelledby="lok-startlok">
      <div>
        <h2 id="lok-startlok" className="lok-overrubrik">{text.locomotive}</h2>
        {leg.locomotive && <b>{leg.locomotive}</b>}
        <p>{[text.trainNumber(part.train.number), place?.name, first.track && text.track(first.track)].filter(Boolean).join(" · ")}</p>
      </div>
      {leg.dcc_address && <div className="lok-startadress">
        <span>{text.dccAddress}</span>
        <b className="tm-mono">{leg.dcc_address}</b>
      </div>}
    </section>
  );
}

export function Fordon({ pkg, offer, text }: { pkg: Package | null; offer: ServiceOffer; text: Text }) {
  if (!pkg) return null;
  const { turns, loose } = consistsOf(pkg, offer);
  if (!turns.length && !loose.length) return null;
  const places = new Map(pkg.places.map(place => [place.id, place.name]));
  const vehicleParts = partsOf(pkg, offer).map(({train, calls, leg}, index) => {
    if (!leg?.locomotive && !leg?.dcc_address && !leg?.consist) return null;
    const first = calls[0], last = calls.at(-1);
    if (!first || !last) return null;
    return (
      <div key={index} className="lok-dragfordon">
        <h3>{text.train} {train.number} · {places.get(first.place)} – {places.get(last.place)}</h3>
        <dl>
          {leg.locomotive && <><dt>{text.locomotive}</dt><dd>{leg.locomotive}</dd></>}
          {leg.dcc_address && <><dt>{text.dccAddress}</dt><dd className="lok-adress">{leg.dcc_address}</dd></>}
          {leg.consist && <><dt>{text.consist}</dt><dd>{leg.consist}</dd></>}
        </dl>
      </div>
    );
  });
  return (
    <section className="lok-kort lok-fordon" aria-labelledby="lok-fordon-rubrik">
      <h2 id="lok-fordon-rubrik" className="lok-overrubrik">
        {text.vehicles}
      </h2>
      {vehicleParts}
      {turns.map((turn) => (
        <div key={turn.id}>
          <h3>{text.turnName(turn.name)}</h3>
          <ul className="lok-uppgifter">
            {turn.trains.map((train) => (
              <TrainLine key={train.id} train={train} />
            ))}
          </ul>
        </div>
      ))}
      {loose.length > 0 && (
        <ul className="lok-uppgifter">
          {loose.map((train) => (
            <TrainLine key={train.id} train={train} />
          ))}
        </ul>
      )}
      {turns.length === 0 && <p className="lok-not">{text.noTurn}</p>}
    </section>
  );
}

/** Bangårdar: shadow yards and parts of a station, as the package has them. */
export function Bangardar({ pkg, text }: { pkg: Package | null; text: Text }) {
  if (!pkg) return null;
  const yards = yardsOf(pkg);
  return (
    <section className="lok-kort lok-bangardar" aria-labelledby="lok-bangardar-rubrik">
      <h2 id="lok-bangardar-rubrik" className="lok-overrubrik">
        {text.yards}
      </h2>
      {yards.length === 0 ? (
        <p className="lok-not">{text.noYards}</p>
      ) : (
        <ul className="lok-uppgifter">
          {yards.map((yard) => (
            <li key={yard.id}>
              <b>{yard.name}</b>
              {yard.kind === "part" && <span>{text.partOfStation(yard.station ?? "")}</span>}
              {yard.kind === "shadow_yard" && <span>{text.shadowYard}</span>}
              {yard.destinations.map(({track, names}) => (
                <span key={track} className="lok-rangeringsmal">{text.trackDestinations(track, names.join(", "))}</span>
              ))}
              {yard.tracks.length > 0 && <span>{text.yardTracks(yard.tracks.join(", "))}</span>}
              {yard.kind === "shadow_yard" && yard.places.length > 0 && (
                <span className="lok-anslutningar">{text.joinedTo} {yard.places.join(", ")}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
