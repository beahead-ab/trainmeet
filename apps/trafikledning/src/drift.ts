// What Trafikledningen says, and the small rules behind it, without React: the same words and
// choices as the old pages (hub/static/drift.js), so they can be tested on their own.
import type { Actor, AutomationPlace, Client, DayStatus, DriftEvent, LastJump, Leg, Now, Package, Refusal, Weekday } from "./api";
import { changeText, type ChangeNow, type DriftChange } from "./changes";
import { dayName } from "@trainmeet/hubben";
import { planChangeText } from "@trainmeet/design";
export { dayName, WEEKDAYS } from "@trainmeet/hubben";

export const STATES: Record<Leg["state"], string> = {
  planned: "Ej begärd",
  requested: "Begärd",
  cleared: "Klar att avgå",
  on_the_way: "På väg",
  arrived: "Framme",
};
export const CASES: Record<string, string> = { waiting: "Väntar på svar", approved: "Klart givet" };
export const KINDS: Record<Client["kind"], string> = {
  tmbox_web: "Webbox",
  tmbox: "TMBox",
  tmbox_app: "TMBox-appen",
  tkl: "TKL",
  dispatch: "Trafikledningen",
  remote: "Fjärrställverk",
  screen: "Skärm",
};
export const APPROVAL: Record<string, string> = { waiting: "Väntar", approved: "Godkänd", refused: "Nekad", revoked: "Återkallad" };
export const SIDES: Record<Client["side"], string> = { both: "Båda sidor", left: "Vänster", right: "Höger" };
export const LANGUAGES: Record<string, string> = { sv: "Svenska", en: "English", da: "Dansk", nb: "Norsk", de: "Deutsch" };
export const SPEEDS = [1, 2, 3, 4, 6, 8, 12];
export const VIEWS: Record<string, string> = { clock: "Klocka, analog", clock_digital: "Klocka, digital", tracks: "Banöversikt", graph: "Tågdiagram", overview: "Översikt" };
export const EVENTS: Record<string, string> = {
  "meet.started": "Träffen startade",
  "leader.taken": "Ledarskapet övertaget",
  "client.approved": "Klienten godkänd",
  "client.revoked": "Klientens behörighet återkallad",
  "client.assigned": "Klientens koppling ändrad",
  "part.ringing": "Delen ringer",
  "part.ring_answered": "Samtalet besvarat",
  "clock.started": "Klockan startade",
  "clock.stopped": "Klockan stoppades",
  "clock.speed": "Ny hastighet",
  "clock.jump": "Tidshopp",
  "clock.jump_undone": "Tidshoppet ångrat",
  "day.changed": "Ny dag",
  "day.settings": "Dygnsskiftet ändrat",
  "station.proposed": "Station föreslagen",
  "station.track_linked": "Spår kopplat",
  "place.phone": "Telefonnumret ändrat",
  "change.made": "Driftändring",
  "change.applied": "Driftändringen gäller nu",
  "change.dropped": "Driftändringen släppt",
  "version.switched": "Ny version",
  "version.waiting": "Versionsbytet väntar på tåg som är ute",
  "version.called_off": "Versionsbytet avbrutet",
  "transition.done": "Drift upplåst",
  "clearance.requested": "Klarering begärd",
  "clearance.cancelled": "Begäran återtagen",
  "clearance.invalidated": "Klareringen blev ogiltig (spårbyte)",
  "clearance.reminded": "Påminnelse",
  "train.departed": "Avgång",
  "train.arrived": "Ankomst",
  "train.moved_here": "Flyttad hit",
  "train.set_aside": "Undanställd",
  "train.track_changed": "Spårbyte",
  "train.positioned": "Uppställd",
  "train.crew_ready": "Föraren på plats",
  "line.available": "Ledig linje",
  "line.acknowledged": "Ledig linje kvitterad",
  "signal.exit": "Utfartssignalen",
  "section.occupancy": "Beläggning",
  "place.manned": "Platsen bemannad",
  "place.left": "Lämnad till automatiken",
  "place.taken_back": "Tagen tillbaka från automatiken",
  // Fjärrstyrning (#36, FR37): every handover, route, local area and automat, with who did it.
  "place.offered": "Stationen erbjuden",
  "place.offer_answered": "Erbjudandet besvarat",
  "place.remote": "Trafikledningen gav stationen för fjärrstyrning",
  "route.requested": "Fjärrtågväg begärd",
  "route.answered": "Svar på fjärrtågvägen",
  "route.cancelled": "Fjärrtågvägen borttagen",
  "route.released": "Fjärrtågvägen upplöst",
  "route.state": "Stationens läge",
  "local_release.requested": "Lokalt område begärt",
  "local_release.answered": "Lokalt område givet",
  "local_release.ended": "Lokalt område slut",
  "automat.set": "Stationsautomat",
  // The parts of a remote-controlled station (#36 del d, FR50, FR51).
  "part.requested": "Delens begäran",
  "part.answered": "Svar på delens begäran",
  "ready.moved": "Klara att skicka flyttat",
  "ready.sent": "Skickat",
  "automation.set": "Automatikens inställningar ändrade",
  // Lokföraren (LOK-07): what the drivers do, and what the game lets them see.
  "service.claimed": "Tjänsten tagen",
  "service.released": "Tjänsten släppt",
  "service.alarm_cleared": "Larmet om tåg utan förare kvitterat",
  "driver.checked_in": "Föraren checkade in",
  "driver.message": "Meddelande från föraren",
  "driver.arrived": "Föraren: Framme",
  "driver.settings": "Förarnas val ändrade",
  // Efter pappret (LOK-13, LOK-29): a duty missing from the plan, read from the driver's photos.
  "paper.created": "Föraren kör efter pappret: tjänsten saknas i planen",
  "paper.approved": "Tjänsten efter pappret godkänd",
  "paper.rejected": "Tjänsten efter pappret avslagen",
};

/** The drivers' ready-made messages (LOK-23), as Trafikledningen reads them. */
export const DRIVER_MESSAGES: Record<string, string> = {
  delayed: "Försenad",
  stopped_on_line: "Står på linjen",
  needs_help: "Behöver hjälp",
  engine_trouble: "Loket krånglar",
};

// Automatiken (F14): the place's mode, who left it, and the choices (F15, H42). The operating form
// (driftform, FR5) adds Erbjuden and Fjärrstyrd (#36).
export const MODES: Record<string, string> = { manned: "Bemannad", offered: "Erbjuden", remote: "Fjärrstyrd", no_contact: "Kontakt saknas", automatic: "Automatiken" };
export const LEFT_BY: Record<string, string> = {
  dispatcher: "lämnad av trafikledningen",
  operator: "lämnad av boxen eller TKL",
  lost_contact: "tog över efter Kontakt saknas",
};
/** What the automation waits with as it should is not listed: only what may need someone. */
export const ORDINARY = new Set(["Väntar på föregående ankomst", "På väg"]);
export const LOST: [0 | 2 | 5 | 10, string][] = [
  [0, "Aldrig"],
  [2, "2 min"],
  [5, "5 min"],
  [10, "10 min"],
];
export const DISTURBANCES: Record<string, string> = { off: "Av", normal: "Normal", disrupted: "Störd trafik" };
export const WHERE: Record<string, string> = { both: "Station och linje", station: "Bara station", line: "Bara linje" };

export const placeName = (now: Now | null, id: string) => now?.places.find((place) => place.place === id)?.name ?? id;
export const placeCode = (now: Now | null, id: string) => now?.places.find((place) => place.place === id)?.code ?? id;
/** The station's place when the place is a part of it that is its own driftplats (PLAN-34). */
export const stationOf = (now: Now | null, id: string) => now?.places.find((place) => place.place === id)?.part_of ?? null;
/** A part's mark: del av and its station's name. */
export const partText = (now: Now | null, station: string | null | undefined) => (station ? `del av ${placeName(now, station)}` : null);

/** The rows in order with each part right after its station (TRAFIK-35). */
export function byStation<Row>(rows: Row[], id: (row: Row) => string, partOf: (row: Row) => string | null | undefined): Row[] {
  const known = new Set(rows.map(id));
  const isPart = (row: Row) => {
    const station = partOf(row);
    return Boolean(station && station !== id(row) && known.has(station));
  };
  return rows.filter((row) => !isPart(row)).flatMap((row) => [row, ...rows.filter((part) => isPart(part) && partOf(part) === id(row))]);
}

export type Wanted = NonNullable<Client["wanted"]>[number];
/** What each driftplats a TKL wants says in Klienter: Väntar, Godkänd, Nekad or Återkallad. */
export const WANTED: Record<string, string> = { waiting: "Väntar", approved: "Godkänd", refused: "Nekad", revoked: "Återkallad" };

/** Godkännande per driftplats (TRAFIK-35): each place the client wants is its own row, a part
 * after its station and marked with it. Waiting, it may be approved or refused; refused, it may
 * be approved after all. Each answer is for that place alone. */
export function wantedRows(client: Client, now: Now | null) {
  const wanted = byStation(client.wanted ?? [], (row) => row.place, (row) => row.part_of);
  return wanted.map((row: Wanted) => ({
    place: row.place,
    name: placeName(now, row.place),
    status: row.status,
    said: WANTED[row.status] ?? row.status,
    part: partText(now, row.part_of),
    approve: row.status === "waiting" || row.status === "refused" ? { action: "approve" as const, client_id: client.client_id, places: [row.place] } : null,
    refuse: row.status === "waiting" ? { action: "refuse" as const, client_id: client.client_id, places: [row.place] } : null,
  }));
}

export { waits } from "@trainmeet/hubben";

/** What a client row says about the client, after its name. */
export function clientDetails(client: Client, now: Now | null): string {
  const details = [KINDS[client.kind] ?? client.kind, APPROVAL[client.status] ?? client.status];
  if (client.kind === "screen") details[1] = client.view ? `Visar ${VIEWS[client.view] ?? client.view}` : "Väntar på en vy";
  const where = (client.places ?? []).map((place) => placeName(now, place)).join(", ");
  if (client.kind === "remote") {
    // Fjärrställverket (TKL47, TRAFIK-34): its remote area, which it may only receive (FR4).
    const area = (client.wanted ?? []).map((row) => placeName(now, row.place)).join(", ") || where;
    if (area) details.push(`Fjärrområde ${area}`);
  } else if (where) details.push(where + (client.side !== "both" ? ` · ${SIDES[client.side].toLowerCase()}` : ""));
  // What it remote-controls now: a remote interlocking, or a TKL that controls a neighbour (FR3).
  if (client.controls?.length) details.push(`Fjärrstyr ${client.controls.map((place) => placeName(now, place)).join(", ")}`);
  if (client.display) details.push(`${client.display.cols}×${client.display.rows}`);
  if (client.language && client.kind.startsWith("tmbox")) details.push(LANGUAGES[client.language] ?? client.language);
  return details.join(" · ");
}

// Only an observed loss of contact goes in the filter. Older Hubs and clients
// not heard since a restart have no observation yet.
export const lostContact = (client: Client) => client.status === "approved" && client.in_contact === false;

export function contactAge(client: Client): string {
  const seconds = client.contact_seconds;
  if (seconds == null) return "Okänt";
  if (seconds < 5) return "nu";
  if (seconds < 60) return `${seconds} s sedan`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min sedan`;
  return `${Math.floor(seconds / 3600)} tim sedan`;
}

export type ClientGroup = "all" | "boxes" | "stations" | "screens" | "phones" | "lost";
export const CLIENT_GROUPS: [ClientGroup, string, (client: Client) => boolean][] = [
  ["all", "Alla", () => true],
  ["boxes", "Boxar", (client) => client.kind === "tmbox" || client.kind === "tmbox_web"],
  ["stations", "TKL", (client) => client.kind === "tkl" || client.kind === "remote"],
  ["screens", "Skärmar", (client) => client.kind === "screen"],
  ["phones", "Telefoner", (client) => client.kind === "tmbox_app"],
  ["lost", "Kontakt saknas", lostContact],
];

/** Who did it: the client's name if it is still connected, else its id; the hub itself. */
export function actorName(who: Actor | null | undefined, clients: Client[]): string {
  if (!who || who.kind === "system") return "Hubben";
  if (who.kind === "automation") return "Automatiken";
  if (who.kind === "dispatcher") return "Trafikledningen";
  if (who.kind === "loco_lead") return "Lokledaren";
  if (who.kind === "driver") return `Förare ${who.id ?? ""}`.trim();
  const known = clients.find((client) => client.client_id === who.id);
  return known ? known.name : (who.id ?? who.kind);
}

// Tidshopp (TRAFIK-01, H37, F6): a minute of the game day on the slider, and what it does.
const pad = (value: number) => String(value).padStart(2, "0");
/** The clock time of a minute or a second count of the game day, as HH:MM. */
export const clockAt = (minutes: number) => `${pad(Math.floor(minutes / 60) % 24)}:${pad(Math.floor(minutes) % 60)}`;
export const hhmm = (seconds: number) => clockAt(Math.floor(seconds / 60));
export function minuteOf(time: string): number | null {
  const found = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!found) return null;
  const [hours, minutes] = [Number(found[1]), Number(found[2])];
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}
const clearances = (count: number) => (count === 1 ? "1 klarering" : `${count} klareringar`);
/** What a jump will do, said before it is made. */
export function jumpNote(open: number): string {
  const closing = open ? `${open === 1 ? "Den öppna klareringen" : `De ${open} öppna klareringarna`} stängs, och tågen` : "Tågen";
  return `${closing} ställs där tidtabellen har dem. Hoppet kan ångras.`;
}
const closedAfter = (count: number) => (count ? ` · ${clearances(count)} stängdes` : "");
/** The latest jump or new day, as Nu offers to undo it. */
export function jumpText(jump: Pick<LastJump, "from_time" | "to_time" | "closed"> & Partial<LastJump>): string {
  if (jump.kind === "day" && jump.game_day && jump.traffic_day) return `${dayTitle(jump.game_day, jump.traffic_day)} startade kl. ${jump.to_time}` + closedAfter(jump.closed);
  return `Tidshopp från ${jump.from_time} till ${jump.to_time}` + closedAfter(jump.closed);
}

// Dygnsskiftet (F7, TRAFIK-22, DRIFT-45): the next game day and its traffic day.
export const dayTitle = (gameDay: number, day: Weekday) => `Dag ${gameDay} · ${dayName(day)}`;
/** When the next day starts, and who starts it. */
export function dayNote(day: DayStatus): string {
  let reason = "";
  if (!day.fixed) {
    if (!day.first) reason = ", dagen har inga tåg";
    else if (day.first < "01:00") reason = `. Första tåget kl. ${day.first}`;
    else reason = `, en timme före första tåget ${day.first}`;
  }
  const when = `Dygnsskiftet kl. ${day.time}${reason}`;
  const who = day.mode === "automatic" ? "Dagen startar av sig själv." : "Trafikledningen startar dagen.";
  return `Nästa: ${dayTitle(day.next_game_day, day.next_traffic_day).toLowerCase()}. ${when}. ${who}`;
}
/** Said when the time of the change has passed: by hand it is time, automatic it waits. */
export function dayDue(day: DayStatus): string | null {
  if (day.waiting) return "Dygnsskiftet väntar på tåg som är ute, högst 30 minuter.";
  if (day.due) return `Klockan har passerat dygnsskiftet. Starta dag ${day.next_game_day} när dagens tåg är inne.`;
  return null;
}

const ROUTE_REASONS: Record<string, string> = {
  conflicting_route: "en fientlig väg är lagd",
  switch_not_in_control: "växlarna ligger inte i kontroll",
  area_released: "området är lokalt frigivet",
  track_occupied: "spåret är upptaget",
  station_not_answering: "stationen svarade inte",
};
const BY_WHOM: Record<string, string> = { remote: "från fjärr", station: "på platsen", automat: "av sig själv" };

/** Fjärrstyrning in Logg (#36, FR37): who the station was handed to, the route and its answer. */
function remoteText(event: DriftEvent, clients: Client[]): string | null {
  const data = event.data ?? {};
  const who = (id: unknown) => (typeof id === "string" ? actorName({ kind: "client", id }, clients) : "");
  switch (event.kind) {
    case "place.offered":
      return `Stationen erbjuden till ${who(data["to"])}`;
    case "place.offer_answered":
      if (data["accepted"]) return `${who(data["to"])} tog emot stationen: fjärrstyrd`;
      if (data["expired"]) return `Erbjudandet till ${who(data["to"])} gick ut efter en minut`;
      if (data["withdrawn"]) return `Stationen tog tillbaka erbjudandet till ${who(data["to"])}`;
      return `${who(data["to"])} avböjde stationen`;
    case "place.remote":
      return `Trafikledningen gav stationen till ${who(data["controller"])}: fjärrstyrd`;
    case "place.taken_back":
      return data["controller"] ? `Tagen tillbaka från ${who(data["controller"])}: bemannad` : null;
    case "place.left":
      return data["controller"] ? `Togs över från ${who(data["controller"])}` + (data["by"] === "lost_contact" ? " efter Kontakt saknas" : "") : null;
    case "route.requested":
      return `Fjärrtågväg ${String(data["route"])} begärd`;
    case "route.answered": {
      if (data["locked"]) return "Fjärrtågvägen låst i stationens ställverk";
      const reason = typeof data["reason"] === "string" ? (ROUTE_REASONS[data["reason"]] ?? data["reason"]) : null;
      return "Fjärrtågvägen nekad" + (reason ? `: ${reason}` : "");
    }
    case "route.released":
      return `Fjärrtågväg ${String(data["route"])} upplöst`;
    case "automat.set": {
      const by = typeof data["by"] === "string" ? ` ${BY_WHOM[data["by"]] ?? ""}`.trimEnd() : "";
      return `Stationsautomat ${String(data["code"])} ${data["on"] ? "inkopplad" : "urkopplad"}${by}`;
    }
    case "local_release.requested":
      return `Lokalt område ${String(data["code"])} begärt` + (data["all_day"] ? " för hela dagen" : "");
    case "local_release.answered":
      return `Lokalt område ${String(data["code"])} ${data["given"] === false ? "nekat" : "givet"}`;
    case "local_release.ended":
      return `Lokalt område ${String(data["code"])} slut`;
    case "part.requested":
      return `Vidare från stationen: ${String(data["text"])}`;
    case "part.answered": {
      const verb = data["approve"] ? "godkände" : "nekade";
      const why = typeof data["reason"] === "string" && !data["approve"] ? `: ${data["reason"]}` : "";
      return `${who(event.actor?.id)} ${verb} delens begäran${why}`;
    }
    case "ready.moved":
      return `${who(event.actor?.id)} flyttade tåg ${String(data["train_number"])} till plats ${Number(data["to"] ?? 0) + 1} i Klara att skicka`;
    case "ready.sent":
      return `${who(event.actor?.id)}: tåg ${String(data["train_number"])} skickat`;
    default:
      return null;
  }
}

/** Use the leg recorded by Drift (#373). A newer plan can give the same id to another train. */
function recordedLeg(event: DriftEvent) {
  const value = event.data?.["leg_at_event"];
  if (!value || typeof value !== "object") return null;
  const leg = value as Record<string, unknown>;
  if (typeof leg["departure"] !== "string" || typeof leg["arrival"] !== "string") return null;
  return {
    from: leg["from_place"], to: leg["to_place"], departure: leg["departure"], arrival: leg["arrival"],
    number: typeof leg["train_number"] === "string" ? leg["train_number"] : "",
    section: typeof leg["label"] === "string" ? leg["label"] : "",
    end: leg["ends_here"] === true,
  };
}

/** Historical names and times belong to the version event, even after another switch. */
export function correctedVisits(event: DriftEvent): NonNullable<Now["corrections"]> {
  const rows = event.data?.["corrections"];
  if (event.kind !== "version.switched" || !event.data?.["small"] || !Array.isArray(rows)) return [];
  return rows.filter(row => row?.before && row.after && row.place_name && row.train_number);
}

/** Number at the time of the event, also used in the filter and CSV (#524).
 * A change of number belongs under the old number. Only an extra train is
 * introduced by the change itself. Never use the number of its template. */
export function numberAtEvent(event: DriftEvent): string {
  const change = event.kind === "change.made" ? event.data?.["change"] as DriftChange | undefined : undefined;
  const number = change?.kind === "extra" ? change.number : event.data?.["train_number"];
  return typeof number === "string" ? number : "";
}

export function logLocation(event: DriftEvent, now: Now | null) {
  const rows = correctedVisits(event);
  if (rows.length) {
    const trains = new Set(rows.map(row => row.train_number));
    const places = new Set(rows.map(row => row.place));
    return {
      train: trains.size === 1 ? rows[0]!.train_number : "",
      place: places.size === 1 ? rows[0]!.place_name : "",
    };
  }
  const leg = recordedLeg(event);
  const sameVersion = !event.version || !now?.version || (event.version === now.version && event.meet_id === now.meet_id);
  const station = event.place;
  if (event.kind === "change.made") {
    const names = event.data?.["names"] as ChangeNow["names"];
    const current = now && event.version === now.version && event.meet_id === now.meet_id
      ? now.places?.find((p) => p.place === station)?.name : undefined;
    const place = station ? names?.place ?? names?.origin ?? current ?? "" : "";
    return { place, train: numberAtEvent(event) };
  }
  const name = event.kind === "train.track_changed" ? event.data?.["place_name"] : undefined;
  const place = !station ? "" : leg?.from === station ? leg.departure : leg?.to === station ? leg.arrival
    : typeof name === "string" ? name : sameVersion ? placeName(now, station) : station;
  const train = leg?.number || numberAtEvent(event);
  return { place, train };
}

function movement(event: DriftEvent, forward: string): string | null {
  const leg = recordedLeg(event);
  const track = event.data?.["track"];
  if (event.kind === "train.track_changed" && typeof track === "string" && track) return `Spårbyte till spår ${track}`;
  if (event.kind === "train.positioned" && event.data?.["value"] === false) return "Beskedet ”Uppställt” återtaget";
  if (event.kind === "train.crew_ready" && event.data?.["value"] === false) return "Beskedet ”Föraren på plats” återtaget";
  if (event.kind === "train.set_aside" && typeof track === "string" && track) return `Undanställd. Tåget lämnade spår ${track}.`;
  if (!leg) return null;
  const route = leg.departure + " → " + leg.arrival + (leg.section ? ", sträcka " + leg.section : "");
  switch (event.kind) {
    case "clearance.requested": return "Klarering begärd " + route;
    case "clearance.answered": return (event.data?.["approved"] ? "Klart givet " : "Begäran nekad ") + route + forward;
    case "clearance.reminded": {
      const elapsed = event.data?.["interval_seconds"];
      const wait = typeof elapsed === "number" && elapsed >= 60
        ? ` efter ${Math.floor(elapsed / 60)} min${elapsed % 60 ? " " + elapsed % 60 + " s" : ""} utan svar`
        : "";
      return `Påminnelse ${String(event.data?.["count"])}${wait}. ${route}.`;
    }
    case "train.departed": return "Avgång " + route;
    case "train.arrived":
    case "train.moved_here": {
      const action = event.kind === "train.arrived" ? "Ankomst" : "Flyttad hit";
      const onTrack = typeof track === "string" && track ? " spår " + track : "";
      return action + onTrack + forward + ". " + route + "." + (leg.end ? " Tåget slutar här." : "");
    }
    default: return null;
  }
}

/** Never use this morning's station names for an earlier version or another meet. */
export function describeInRun(event: DriftEvent, now: Now | null, clients: Client[], pkg: Package | null) {
  const matching = event.version === now?.version && event.meet_id === now?.meet_id && event.meet_id === pkg?.meet?.id;
  return describe(event, matching ? pkg : null, clients);
}

/** If available, pkg must be the package for this event. */
export function describe(event: DriftEvent, pkg: Package | null = null, clients: Client[] = []): string {
  const data = event.data ?? {};
  const remote = remoteText(event, clients);
  if (remote) return remote;
  if (event.kind === "change.made" && data["change"]) {
    const change = data["change"] as DriftChange;
    // A current train with the same id need not have the same number.
    const number = typeof data["train_number"] === "string"
      ? data["train_number"]
      : "train" in change ? "med okänt nummer" : null;
    const copied = typeof data["copied_number"] === "string" ? data["copied_number"] : null;
    const text = changeText(change, pkg, {
      train_number: number, copied_number: copied, names: data["names"] as ChangeNow["names"],
    });
    return `Driftändring: ${text}` + (data["waiting"] ? ", väntar på tåget" : "") + (data["forced"] ? ", tvingad igenom" : "");
  }
  if (event.kind === "version.switched" && typeof data["version"] === "number") {
    if (data["small"]) {
      const visits = correctedVisits(event);
      if (!visits.length) return `Version ${data["version"]} togs direkt: små rättelser av tider och spår`;
      const lines = visits.map(row => `Tåg ${row.train_number} i ${row.place_name}, ${planChangeText(row.before, row.after)}`);
      return `Version ${data["version"]} togs direkt. ${lines.join(". ")}`;
    }
    return `Version ${data["version"]} körs nu` + (data["forced"] ? ", tvingad igenom" : "");
  }
  if (event.kind === "version.called_off" && typeof data["incompatible_version"] === "number") {
    return `Bytet till version ${data["incompatible_version"]} avbröts för att behålla en driftändring`;
  }
  if (event.kind === "version.called_off" && typeof data["withdrawn_version"] === "number") {
    return `Bytet till version ${data["withdrawn_version"]} avbröts när Planeringen drog tillbaka den`;
  }
  if (event.kind === "version.waiting" && typeof data["version"] === "number") return `Byte till version ${data["version"]} väntar på tåg som är ute`;
  if (event.kind === "change.applied") return "Driftändringen gäller nu" + (data["forced"] ? ", tvingad igenom" : "");
  const forward = data["forward"] ? ", flyttat fram" : "";
  const traffic = movement(event, forward);
  if (traffic) return traffic;
  if (event.kind === "clock.jump" && typeof data["seconds"] === "number") {
    const closed = Array.isArray(data["closed"]) ? data["closed"].length : 0;
    return `Tidshopp till ${hhmm(data["seconds"])}` + (closed ? `, ${clearances(closed)} stängd${closed === 1 ? "" : "a"}` : "");
  }
  if (event.kind === "clock.jump_undone" && typeof data["seconds"] === "number") return `${data["kind"] === "day" ? "Nya dagen ångrad" : "Tidshoppet ångrat"}, klockan åter ${hhmm(data["seconds"])}`;
  if (event.kind === "day.changed" && typeof data["game_day"] === "number") {
    const closed = Array.isArray(data["closed"]) ? data["closed"].length : 0;
    return `${dayTitle(data["game_day"], data["traffic_day"] as Weekday)} startade` + (data["automatic"] ? " av sig själv" : "") + (closed ? `, ${clearances(closed)} stängd${closed === 1 ? "" : "a"}` : "");
  }
  if (event.kind === "station.proposed") {
    const station = data["outside"] as { name?: string } | undefined;
    return `${station?.name ?? "Stationen"} föreslogs till nästa version för ${data["place_name"]}`;
  }
  if (event.kind === "station.track_linked")
    return `Planens spår ${data["track"]} är spår ${data["track_id"]} i ${data["station_id"]}.`;
  if (event.kind === "place.phone") return typeof data["phone"] === "string" ? `Telefonnumret ${data["phone"]}` : "Telefonnumret borttaget";
  if (event.kind === "day.settings") {
    const how = data["mode"] === "automatic" ? "automatiskt" : "manuellt";
    return `Dygnsskiftet ${how}, ` + (typeof data["time"] === "string" ? `kl. ${data["time"]}` : "en timme före första tåget");
  }
  if (event.kind === "clearance.answered") return (data["approved"] ? "Klart givet" : "Begäran nekad") + forward;
  if (event.kind === "clock.speed") return `Ny hastighet ${String(data["speed"])}×`;
  if (event.kind === "section.occupancy" && typeof data["section"] === "string") return `Sträckan ${data["section"]} ${data["occupied"] ? "belagd" : "ledig"} enligt detekteringen`;
  if (event.kind === "clearance.reminded" && data["count"]) return `Påminnelse ${String(data["count"])}, obesvarad begäran`;
  if (event.kind === "train.arrived") return (data["track"] ? `Ankomst spår ${String(data["track"])}` : "Ankomst") + forward;
  if (event.kind === "driver.message" && typeof data["kind"] === "string") return `Föraren: ${DRIVER_MESSAGES[data["kind"]] ?? data["kind"]}`;
  if (event.kind === "service.released") {
    if (data["done"]) return "Tjänsten klar: Framme vid slutet";
    return data["on_line"] ? "Tjänsten släppt på linjen: tåget står utan förare" : "Tjänsten släppt";
  }
  if (event.kind === "driver.arrived") return data["counted"] ? "Föraren: Framme, räknas som ankomst" : "Föraren: Framme";
  if (event.kind === "paper.approved" && typeof data["train_number"] === "string") return `Tjänsten efter pappret godkänd: tåg ${data["train_number"]}, märkt Efter pappret`;
  if (event.kind === "paper.rejected" && typeof data["reason"] === "string") return `Tjänsten efter pappret avslagen: ${data["reason"]}`;
  return EVENTS[event.kind] ?? event.kind;
}

export const trainId = (now: Now | null, number: string) => now?.legs.find((leg) => leg.train_number === number)?.train ?? number;

export function modeText(place: AutomationPlace, clientName: (id: string) => string): string {
  let text = MODES[place.mode] ?? place.mode;
  if (place.mode === "automatic" && place.left_by) text += ` · ${LEFT_BY[place.left_by]}`;
  if (place.takes_over_in !== null && place.takes_over_in !== undefined) {
    text += ` · automatiken tar över om ${Math.ceil(place.takes_over_in / 60)} min`;
  }
  // Who controls it (FR5): from afar, or the one it is offered to.
  if (place.controller) text += ` · styrs av ${clientName(place.controller)}`;
  else if (place.operator && place.mode !== "automatic") text += ` · ${clientName(place.operator)}`;
  if (place.offered_to) text += ` · till ${clientName(place.offered_to)}`;
  return text;
}

// The log as a file (TRAFIK-20, F27): what Logg shows, oldest first, as CSV for a spreadsheet
// or as JSON. Semicolons and a byte order mark, so that a Swedish spreadsheet opens it as it is.
const cell = (value: string) => {
  // A cell a spreadsheet could take for a formula is written as text (CSV injection).
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const csv = (rows: string[][]) => "\uFEFF" + rows.map((row) => row.map(cell).join(";")).join("\r\n") + "\r\n";

/** Older log entries know only the minute. A recorded zero is a real second. */
export function logTime({ model_time, model_second }: DriftEvent | Refusal) {
  return model_second == null ? model_time : model_time + ":" + String(model_second).padStart(2, "0");
}

export function eventRows(events: DriftEvent[], now: Now | null, clients: Client[], pkg: Package | null = null): string[][] {
  const oldest = [...events].sort((a, b) => a.seq - b.seq);
  return [
    ["Nr", "Speldygn", "Tid", "Händelse", "Tåg", "Driftplats", "Vem", "Klockslag"],
    ...oldest.map((event) => {
      const { train, place } = logLocation(event, now);
      return [String(event.seq), String(event.game_day), logTime(event), describeInRun(event, now, clients, pkg), train, place, actorName(event.actor, clients), event.wall_time];
    }),
  ];
}

export function refusalRows(refusals: Refusal[], now: Now | null): string[][] {
  return [
    ["Tid", "Vad", "Svar", "Driftplats", "Klient", "Klockslag"],
    ...[...refusals].reverse().map((refusal) => [logTime(refusal), refusal.what, refusal.message, refusal.place ? placeName(now, refusal.place) : "", refusal.client_id, refusal.wall_time]),
  ];
}

/** The file's name: the meet, the game day and the date. */
export const logFile = (now: Now | null, what: "logg" | "nekade", ending: "csv" | "json", today: Date = new Date()) =>
  `${what}-${now?.meet_id ?? "traffen"}-dag${now?.game_day ?? 1}-${today.toISOString().slice(0, 10)}.${ending}`;

/** Påbörjat och klart (DRIFT-47) are for Drift's own record: Logg shows only Lås upp. The
 * station's whole route.state is kept for a restart; Logg shows what changed in it (#36). */
export const shown = (event: DriftEvent) =>
  event.kind !== "transition.begun" && event.kind !== "route.state" && (event.kind !== "transition.done" || Boolean((event.data ?? {})["unlocked"]));

