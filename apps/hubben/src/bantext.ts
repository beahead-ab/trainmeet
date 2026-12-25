import { plural, type Drawing, type OnSection, type OnTrack, type Traffic } from "./bana";

// When several numbers share one track field, its outline follows a request
// or clearance first. An approaching train never displaces one at the station.
const priority: Record<OnTrack["state"], number> = { requested: 0, cleared: 1, here: 2, ends: 3, coming: 4 };
export function orderedTrack(entries: OnTrack[]) {
  return entries.length < 2 ? entries : [...entries].sort((a, b) => priority[a.state] - priority[b.state]);
}

// The destination field is a forecast. Only Drift knows whether a train at
// its final station is due to be put away. Arrival + a default is not a time.
export function trackTiming(entry: OnTrack, en: boolean): string | null {
  if (entry.state === "coming") {
    return (en ? "inbound" : "på väg hit") + (entry.at ? " · " + entry.at : "");
  }
  if (entry.state !== "ends") return null;
  const label = en ? "terminates here" : "slutar här";
  return entry.stabling ? label + (en ? " · stabling " : " · ställs undan ") + entry.stabling : label;
}

export function trackNote(entry: OnTrack, name: (id: string) => string, en: boolean) {
  if (entry.state === "coming") return (en ? "inbound" : "väntas in") + (entry.at ? " " + entry.at : "");
  if (entry.state === "ends") return trackTiming(entry, en);
  const way = entry.toward ? (en ? "to " : "mot ") + name(entry.toward) : "";
  if (entry.state === "requested") return [way, en ? "awaiting reply" : "väntar på svar"].filter(Boolean).join(", ");
  if (entry.state === "cleared") return [way, en ? "clearance granted" : "klart"].filter(Boolean).join(", ");
  return way || (en ? "at station" : "inne");
}

/** A fiddle yard has a count instead of a blue field for each train on its way. */
export function yardLabel(traffic: Traffic, place: string, en: boolean) {
  const count = traffic.yards.get(place) ?? 0;
  const here = en ? plural(count, "train", "trains") : count + " tåg";
  const incoming = traffic.online.filter(leg => leg.to_place === place).length;
  return incoming ? `${here} · ${incoming} ${en ? "inbound" : "på väg"}` : here;
}

/** Index along the drawn link, including when the line is folded back. */
export function fieldAt(entry: OnSection, start: string, count: number) {
  const fraction = entry.from === start ? entry.progress : 1 - entry.progress;
  return Math.min(count - 1, Math.floor(fraction * count));
}

/** A description on the image itself. Never infer a train's direction from a
 * left/right arrow, or its status from the colour of a track. */
export function describeLine(
  drawn: Drawing,
  traffic: Traffic,
  name: (id: string) => string,
  waited: (entry: OnSection) => number,
  en: boolean,
) {
  const lines: string[] = [];
  const train = en ? "Train" : "Tåg";
  const direction = (to: string) => (en ? " to " : " mot ") + name(to);
  for (const { section, a, b } of drawn.links) {
    if (!section) {
      lines.push(`${name(a)}–${name(b)} ${en ? "without clearance" : "utan klarering"}.`);
      continue;
    }
    for (const entry of traffic.sections.get(section.id) ?? []) {
      const trip = en
        ? `Train ${entry.number} from ${name(entry.from)} to ${name(entry.to)}`
        : `Tåg ${entry.number} från ${name(entry.from)} mot ${name(entry.to)}`;
      if (entry.state === "requested") {
        const minutes = waited(entry);
        if (!minutes) lines.push(trip + (en ? " is waiting for a reply." : " väntar på svar."));
        else lines.push(en
          ? `${trip} has been waiting for a reply for at least ${minutes} real minutes.`
          : `${trip} väntar på svar sedan minst ${minutes} minuter i verklig tid.`);
      } else if (entry.state === "cleared") {
        lines.push(trip + (en ? " has clearance." : " har fått klart."));
      } else {
        const parts = section.parts;
        const k = fieldAt(entry, a, parts?.length || 1);
        const part = parts && parts.length > 1 && parts[section.place_a === a ? k : parts.length - 1 - k];
        if (!part) {
          lines.push(trip + (en ? " is on the line." : " är på linjen."));
          continue;
        }
        const forward = entry.from === section.place_a;
        const from = name(forward ? part.from_place : part.to_place);
        const to = name(forward ? part.to_place : part.from_place);
        lines.push(en ? `${trip}, between ${from} and ${to}.` : `${trip}, mellan ${from} och ${to}.`);
      }
    }
  }
  const atStation = (entry: OnTrack) => {
    const number = train + " " + entry.number;
    if (entry.state === "coming") {
      const expected = number + (en ? " is expected." : " väntas in.");
      return entry.at ? expected + (en ? " Scheduled arrival " : " Planerad ankomst ") + entry.at + "." : expected;
    }
    if (entry.state === "ends") {
      const arrived = number + (en ? " has arrived." : " har kommit fram.");
      return entry.stabling ? arrived + (en ? " Stabling " : " Ställs undan ") + entry.stabling + "." : arrived;
    }
    return number + (entry.toward ? direction(entry.toward) : "") + ".";
  };
  for (const { place, tracks } of drawn.boxes.values()) {
    if (place.kind === "shadow_yard") {
      lines.push(place.name + ", " + yardLabel(traffic, place.id, en) + ".");
      continue;
    }
    const occupied = traffic.tracks.get(place.id);
    for (const track of tracks) {
      const entries = occupied?.get(track);
      if (!entries?.length) continue;
      const location = track ? place.name + (en ? ", track " : ", spår ") + track : place.name;
      lines.push(location + ". " + entries.map(atStation).join(" "));
    }
  }
  return lines.join(" ");
}
