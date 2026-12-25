// What Trafikledningen says, and the small rules behind it, without React: the same words and
// choices as the old pages (hub/static/drift.js), so they can be tested on their own.
import type { Actor, AutomationPlace, Client, DayStatus, DriftEvent, LastJump, Leg, Now, Package, Refusal, Weekday } from "./api";
import { changeText, type ChangeNow, type DriftChange } from "./changes";
import { dayName } from "@trainmeet/hubben";
import { planChangeText } from "@trainmeet/design";
import { t } from "./i18n";
export { dayName, weekdayLabels } from "@trainmeet/hubben";

export const STATES: Record<Leg["state"], string> = {
  get planned() { return t("Ej begärd"); },
  get requested() { return t("Begärd"); },
  get cleared() { return t("Klar att avgå"); },
  get on_the_way() { return t("På väg"); },
  get arrived() { return t("Framme"); },
};
export const CASES: Record<string, string> = { get waiting() { return t("Väntar på svar"); }, get approved() { return t("Klart givet"); } };
export const KINDS: Record<Client["kind"], string> = {
  get tmbox_web() { return t("Webbox"); },
  tmbox: "TMBox",
  get tmbox_app() { return t("TMBox-appen"); },
  tkl: "TKL",
  get dispatch() { return t("Trafikledningen"); },
  get remote() { return t("Fjärrställverk"); },
  get screen() { return t("Skärm"); },
};
export const APPROVAL: Record<string, string> = { get waiting() { return t("Väntar"); }, get approved() { return t("Godkänd"); }, get refused() { return t("Nekad"); }, get revoked() { return t("Återkallad"); } };
export const SIDES: Record<Client["side"], string> = { get both() { return t("Båda sidor"); }, get left() { return t("Vänster"); }, get right() { return t("Höger"); } };
export const LANGUAGES: Record<string, string> = { sv: "Svenska", en: "English", da: "Dansk", nb: "Norsk", de: "Deutsch" };
export const SPEEDS = [1, 2, 3, 4, 6, 8, 12];
export const VIEWS: Record<string, string> = { get clock() { return t("Klocka, analog"); }, get clock_digital() { return t("Klocka, digital"); }, get tracks() { return t("Banöversikt"); }, get graph() { return t("Tågdiagram"); }, get overview() { return t("Översikt"); } };
export const EVENTS: Record<string, string> = {
  get "meet.started"() { return t("Träffen startade"); },
  get "leader.taken"() { return t("Ledarskapet övertaget"); },
  get "client.approved"() { return t("Klienten godkänd"); },
  get "client.revoked"() { return t("Klientens behörighet återkallad"); },
  get "client.assigned"() { return t("Klientens koppling ändrad"); },
  get "part.ringing"() { return t("Delen ringer"); },
  get "part.ring_answered"() { return t("Samtalet besvarat"); },
  get "clock.started"() { return t("Klockan startade"); },
  get "clock.stopped"() { return t("Klockan stoppades"); },
  get "clock.speed"() { return t("Ny hastighet"); },
  get "clock.jump"() { return t("Tidshopp"); },
  get "clock.jump_undone"() { return t("Tidshoppet ångrat"); },
  get "day.changed"() { return t("Ny dag"); },
  get "day.settings"() { return t("Dygnsskiftet ändrat"); },
  get "station.proposed"() { return t("Station föreslagen"); },
  get "station.track_linked"() { return t("Spår kopplat"); },
  get "place.phone"() { return t("Telefonnumret ändrat"); },
  get "change.made"() { return t("Driftändring"); },
  get "change.applied"() { return t("Driftändringen gäller nu"); },
  get "change.dropped"() { return t("Driftändringen släppt"); },
  get "version.switched"() { return t("Ny version"); },
  get "version.waiting"() { return t("Versionsbytet väntar på tåg som är ute"); },
  get "version.called_off"() { return t("Versionsbytet avbrutet"); },
  get "transition.done"() { return t("Drift upplåst"); },
  get "clearance.requested"() { return t("Klarering begärd"); },
  get "clearance.cancelled"() { return t("Begäran återtagen"); },
  get "clearance.invalidated"() { return t("Klareringen blev ogiltig (spårbyte)"); },
  get "clearance.reminded"() { return t("Påminnelse"); },
  get "train.departed"() { return t("Avgång"); },
  get "train.arrived"() { return t("Ankomst"); },
  get "train.moved_here"() { return t("Flyttad hit"); },
  get "train.set_aside"() { return t("Undanställd"); },
  get "train.track_changed"() { return t("Spårbyte"); },
  get "train.positioned"() { return t("Uppställd"); },
  get "train.crew_ready"() { return t("Föraren på plats"); },
  get "line.available"() { return t("Ledig linje"); },
  get "line.acknowledged"() { return t("Ledig linje kvitterad"); },
  get "signal.exit"() { return t("Utfartssignalen"); },
  get "section.occupancy"() { return t("Beläggning"); },
  get "place.manned"() { return t("Platsen bemannad"); },
  get "place.left"() { return t("Lämnad till automatiken"); },
  get "place.taken_back"() { return t("Tagen tillbaka från automatiken"); },
  // Fjärrstyrning (#36, FR37): every handover, route, local area and automat, with who did it.
  get "place.offered"() { return t("Stationen erbjuden"); },
  get "place.offer_answered"() { return t("Erbjudandet besvarat"); },
  get "place.remote"() { return t("Trafikledningen gav stationen för fjärrstyrning"); },
  get "route.requested"() { return t("Fjärrtågväg begärd"); },
  get "route.answered"() { return t("Svar på fjärrtågvägen"); },
  get "route.cancelled"() { return t("Fjärrtågvägen borttagen"); },
  get "route.released"() { return t("Fjärrtågvägen upplöst"); },
  get "route.state"() { return t("Stationens läge"); },
  get "local_release.requested"() { return t("Lokalt område begärt"); },
  get "local_release.answered"() { return t("Lokalt område givet"); },
  get "local_release.ended"() { return t("Lokalt område slut"); },
  get "automat.set"() { return t("Stationsautomat"); },
  // The parts of a remote-controlled station (#36 del d, FR50, FR51).
  get "part.requested"() { return t("Delens begäran"); },
  get "part.answered"() { return t("Svar på delens begäran"); },
  get "ready.moved"() { return t("Klara att skicka flyttat"); },
  get "ready.sent"() { return t("Skickat"); },
  get "automation.set"() { return t("Automatikens inställningar ändrade"); },
  // Lokföraren (LOK-07): what the drivers do, and what the game lets them see.
  get "service.claimed"() { return t("Tjänsten tagen"); },
  get "service.released"() { return t("Tjänsten släppt"); },
  get "service.alarm_cleared"() { return t("Larmet om tåg utan förare kvitterat"); },
  get "driver.checked_in"() { return t("Föraren checkade in"); },
  get "driver.message"() { return t("Meddelande från föraren"); },
  get "driver.arrived"() { return t("Föraren: Framme"); },
  get "driver.settings"() { return t("Förarnas val ändrade"); },
  // Efter pappret (LOK-13, LOK-29): a duty missing from the plan, read from the driver's photos.
  get "paper.created"() { return t("Föraren kör efter pappret: tjänsten saknas i planen"); },
  get "paper.approved"() { return t("Tjänsten efter pappret godkänd"); },
  get "paper.rejected"() { return t("Tjänsten efter pappret avslagen"); },
};

/** The drivers' ready-made messages (LOK-23), as Trafikledningen reads them. */
export const DRIVER_MESSAGES: Record<string, string> = {
  get delayed() { return t("Försenad"); },
  get stopped_on_line() { return t("Står på linjen"); },
  get needs_help() { return t("Behöver hjälp"); },
  get engine_trouble() { return t("Loket krånglar"); },
};

// Automatiken (F14): the place's mode, who left it, and the choices (F15, H42). The operating form
// (driftform, FR5) adds Erbjuden and Fjärrstyrd (#36).
export const MODES: Record<string, string> = { get manned() { return t("Bemannad"); }, get offered() { return t("Erbjuden"); }, get remote() { return t("Fjärrstyrd"); }, get no_contact() { return t("Kontakt saknas"); }, get automatic() { return t("Automatiken"); } };
export const LEFT_BY: Record<string, string> = {
  get dispatcher() { return t("lämnad av trafikledningen"); },
  get operator() { return t("lämnad av boxen eller TKL"); },
  get lost_contact() { return t("tog över efter Kontakt saknas"); },
};
/** What the automation waits with as it should is not listed: only what may need someone. */
export const ordinaryReason = (reason: string) => reason === t("Väntar på föregående ankomst") || reason === t("På väg");
export const lostLabels = (): [0 | 2 | 5 | 10, string][] => [
  [0, t("Aldrig")],
  [2, "2 min"],
  [5, "5 min"],
  [10, "10 min"],
];
export const DISTURBANCES: Record<string, string> = { get off() { return t("Av"); }, normal: "Normal", get disrupted() { return t("Störd trafik"); } };
export const WHERE: Record<string, string> = { get both() { return t("Station och linje"); }, get station() { return t("Bara station"); }, get line() { return t("Bara linje"); } };

export const placeName = (now: Now | null, id: string) => now?.places.find((place) => place.place === id)?.name ?? id;
export const placeCode = (now: Now | null, id: string) => now?.places.find((place) => place.place === id)?.code ?? id;
/** The station's place when the place is a part of it that is its own driftplats (PLAN-34). */
export const stationOf = (now: Now | null, id: string) => now?.places.find((place) => place.place === id)?.part_of ?? null;
/** A part's mark: del av and its station's name. */
export const partText = (now: Now | null, station: string | null | undefined) => (station ? t("del av {station}", { station: placeName(now, station) }) : null);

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
export const WANTED: Record<string, string> = { get waiting() { return t("Väntar"); }, get approved() { return t("Godkänd"); }, get refused() { return t("Nekad"); }, get revoked() { return t("Återkallad"); } };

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
  if (client.kind === "screen") details[1] = client.view ? t("Visar {view}", { view: VIEWS[client.view] ?? client.view }) : t("Väntar på en vy");
  const where = (client.places ?? []).map((place) => placeName(now, place)).join(", ");
  if (client.kind === "remote") {
    // Fjärrställverket (TKL47, TRAFIK-34): its remote area, which it may only receive (FR4).
    const area = (client.wanted ?? []).map((row) => placeName(now, row.place)).join(", ") || where;
    if (area) details.push(t("Fjärrområde {area}", { area }));
  } else if (where) details.push(where + (client.side !== "both" ? ` · ${SIDES[client.side].toLowerCase()}` : ""));
  // What it remote-controls now: a remote interlocking, or a TKL that controls a neighbour (FR3).
  if (client.controls?.length) details.push(t("Fjärrstyr {places}", { places: client.controls.map((place) => placeName(now, place)).join(", ") }));
  if (client.display) details.push(`${client.display.cols}×${client.display.rows}`);
  if (client.language && client.kind.startsWith("tmbox")) details.push(LANGUAGES[client.language] ?? client.language);
  return details.join(" · ");
}

// Only an observed loss of contact goes in the filter. Older Hubs and clients
// not heard since a restart have no observation yet.
export const lostContact = (client: Client) => client.status === "approved" && client.in_contact === false;

export function contactAge(client: Client): string {
  const seconds = client.contact_seconds;
  if (seconds == null) return t("Okänt");
  if (seconds < 5) return t("nu");
  if (seconds < 60) return t("{seconds} s sedan", { seconds });
  if (seconds < 3600) return t("{minutes} min sedan", { minutes: Math.floor(seconds / 60) });
  return t("{hours} tim sedan", { hours: Math.floor(seconds / 3600) });
}

export type ClientGroup = "all" | "boxes" | "stations" | "screens" | "phones" | "lost";
export const clientGroups = (): [ClientGroup, string, (client: Client) => boolean][] => [
  ["all", t("Alla"), () => true],
  ["boxes", t("Boxar"), (client) => client.kind === "tmbox" || client.kind === "tmbox_web"],
  ["stations", "TKL", (client) => client.kind === "tkl" || client.kind === "remote"],
  ["screens", t("Skärmar"), (client) => client.kind === "screen"],
  ["phones", t("Telefoner"), (client) => client.kind === "tmbox_app"],
  ["lost", t("Kontakt saknas"), lostContact],
];

/** Who did it: the client's name if it is still connected, else its id; the hub itself. */
export function actorName(who: Actor | null | undefined, clients: Client[]): string {
  if (!who || who.kind === "system") return t("Hubben");
  if (who.kind === "automation") return t("Automatiken");
  if (who.kind === "dispatcher") return t("Trafikledningen");
  if (who.kind === "loco_lead") return t("Lokledaren");
  if (who.kind === "driver") return t("Förare {number}", { number: who.id ?? "" }).trim();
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
const clearances = (count: number) => (count === 1 ? t("1 klarering") : t("{count} klareringar", { count }));
/** What a jump will do, said before it is made. */
export function jumpNote(open: number): string {
  if (!open) return t("Tågen ställs där tidtabellen har dem. Hoppet kan ångras.");
  if (open === 1) return t("Den öppna klareringen stängs, och tågen ställs där tidtabellen har dem. Hoppet kan ångras.");
  return t("De {open} öppna klareringarna stängs, och tågen ställs där tidtabellen har dem. Hoppet kan ångras.", { open });
}
const closedAfter = (count: number) => (count ? ` · ${t("{clearances} stängdes", { clearances: clearances(count) })}` : "");
/** The latest jump or new day, as Nu offers to undo it. */
export function jumpText(jump: Pick<LastJump, "from_time" | "to_time" | "closed"> & Partial<LastJump>): string {
  if (jump.kind === "day" && jump.game_day && jump.traffic_day) return t("{day} startade kl. {time}", { day: dayTitle(jump.game_day, jump.traffic_day), time: jump.to_time }) + closedAfter(jump.closed);
  return t("Tidshopp från {from} till {to}", { from: jump.from_time, to: jump.to_time }) + closedAfter(jump.closed);
}

// Dygnsskiftet (F7, TRAFIK-22, DRIFT-45): the next game day and its traffic day.
export const dayTitle = (gameDay: number, day: Weekday) => t("Dag {number} · {day}", { number: gameDay, day: dayName(day) });
/** When the next day starts, and who starts it. */
export function dayNote(day: DayStatus): string {
  const next = { number: day.next_game_day, day: dayName(day.next_traffic_day) };
  const starts = { time: day.time, first: day.first ?? "" };
  let when = t("Dygnsskiftet kl. {time}.", starts);
  if (!day.fixed) {
    if (!day.first) when = t("Dygnsskiftet kl. {time}, dagen har inga tåg.", starts);
    else if (day.first < "01:00") when = t("Dygnsskiftet kl. {time}. Första tåget kl. {first}.", starts);
    else when = t("Dygnsskiftet kl. {time}, en timme före första tåget {first}.", starts);
  }
  const who = day.mode === "automatic" ? t("Dagen startar av sig själv.") : t("Trafikledningen startar dagen.");
  return `${t("Nästa: dag {number} · {day}.", next)} ${when} ${who}`;
}
/** Said when the time of the change has passed: by hand it is time, automatic it waits. */
export function dayDue(day: DayStatus): string | null {
  if (day.waiting) return t("Dygnsskiftet väntar på tåg som är ute, högst 30 minuter.");
  if (day.due) return t("Klockan har passerat dygnsskiftet. Starta dag {number} när dagens tåg är inne.", { number: day.next_game_day });
  return null;
}

const ROUTE_REASONS: Record<string, string> = {
  get conflicting_route() { return t("en fientlig väg är lagd"); },
  get switch_not_in_control() { return t("växlarna ligger inte i kontroll"); },
  get area_released() { return t("området är lokalt frigivet"); },
  get track_occupied() { return t("spåret är upptaget"); },
  get station_not_answering() { return t("stationen svarade inte"); },
};
const BY_WHOM: Record<string, string> = { get remote() { return t("från fjärr"); }, get station() { return t("på platsen"); }, get automat() { return t("av sig själv"); } };

/** Fjärrstyrning in Logg (#36, FR37): who the station was handed to, the route and its answer. */
function remoteText(event: DriftEvent, clients: Client[]): string | null {
  const data = event.data ?? {};
  const who = (id: unknown) => (typeof id === "string" ? actorName({ kind: "client", id }, clients) : "");
  const code = String(data["code"]);
  const actor = who(event.actor?.id);
  const train = String(data["train_number"]);
  switch (event.kind) {
    case "place.offered":
      return t("Stationen erbjuden till {who}", { who: who(data["to"]) });
    case "place.offer_answered": {
      const to = { who: who(data["to"]) };
      if (data["accepted"]) return t("{who} tog emot stationen: fjärrstyrd", to);
      if (data["expired"]) return t("Erbjudandet till {who} gick ut efter en minut", to);
      if (data["withdrawn"]) return t("Stationen tog tillbaka erbjudandet till {who}", to);
      return t("{who} avböjde stationen", to);
    }
    case "place.remote":
      return t("Trafikledningen gav stationen till {who}: fjärrstyrd", { who: who(data["controller"]) });
    case "place.taken_back":
      return data["controller"] ? t("Tagen tillbaka från {who}: bemannad", { who: who(data["controller"]) }) : null;
    case "place.left": {
      if (!data["controller"]) return null;
      const from = { who: who(data["controller"]) };
      return data["by"] === "lost_contact" ? t("Togs över från {who} efter Kontakt saknas", from) : t("Togs över från {who}", from);
    }
    case "route.requested":
      return t("Fjärrtågväg {route} begärd", { route: String(data["route"]) });
    case "route.answered": {
      if (data["locked"]) return t("Fjärrtågvägen låst i stationens ställverk");
      const reason = typeof data["reason"] === "string" ? (ROUTE_REASONS[data["reason"]] ?? data["reason"]) : null;
      return t("Fjärrtågvägen nekad") + (reason ? `: ${reason}` : "");
    }
    case "route.released":
      return t("Fjärrtågväg {route} upplöst", { route: String(data["route"]) });
    case "automat.set": {
      const by = typeof data["by"] === "string" ? ` ${BY_WHOM[data["by"]] ?? ""}`.trimEnd() : "";
      return (data["on"] ? t("Stationsautomat {code} inkopplad", { code }) : t("Stationsautomat {code} urkopplad", { code })) + by;
    }
    case "local_release.requested":
      return data["all_day"] ? t("Lokalt område {code} begärt för hela dagen", { code }) : t("Lokalt område {code} begärt", { code });
    case "local_release.answered":
      return data["given"] === false ? t("Lokalt område {code} nekat", { code }) : t("Lokalt område {code} givet", { code });
    case "local_release.ended":
      return t("Lokalt område {code} slut", { code });
    case "part.requested":
      return t("Vidare från stationen: {text}", { text: String(data["text"]) });
    case "part.answered": {
      if (data["approve"]) return t("{who} godkände delens begäran", { who: actor });
      return t("{who} nekade delens begäran", { who: actor }) + (typeof data["reason"] === "string" ? `: ${data["reason"]}` : "");
    }
    case "ready.moved":
      return t("{who} flyttade tåg {train} till plats {number} i Klara att skicka", { who: actor, train, number: Number(data["to"] ?? 0) + 1 });
    case "ready.sent":
      return t("{who}: tåg {train} skickat", { who: actor, train });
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

/** forward: the plan's arrival was moved forward, said in the same sentence. */
function movement(event: DriftEvent, forward: string): string | null {
  const leg = recordedLeg(event);
  const track = event.data?.["track"];
  const known = typeof track === "string" && track ? track : null;
  if (event.kind === "train.track_changed" && known) return t("Spårbyte till spår {track}", { track: known });
  if (event.kind === "train.positioned" && event.data?.["value"] === false) return t("Beskedet ”Uppställt” återtaget");
  if (event.kind === "train.crew_ready" && event.data?.["value"] === false) return t("Beskedet ”Föraren på plats” återtaget");
  if (event.kind === "train.set_aside" && known) return t("Undanställd. Tåget lämnade spår {track}.", { track: known });
  if (!leg) return null;
  const way = leg.departure + " → " + leg.arrival;
  const route = leg.section ? t("{way}, sträcka {section}", { way, section: leg.section }) : way;
  switch (event.kind) {
    case "clearance.requested": return t("Klarering begärd {route}", { route });
    case "clearance.answered": return (event.data?.["approved"] ? t("Klart givet {route}", { route }) : t("Begäran nekad {route}", { route })) + forward;
    case "clearance.reminded": {
      const elapsed = event.data?.["interval_seconds"];
      const count = String(event.data?.["count"]);
      const reminder = typeof elapsed === "number" && elapsed >= 60
        ? t("Påminnelse {count} efter {time} utan svar.", { count, time: `${Math.floor(elapsed / 60)} min${elapsed % 60 ? ` ${elapsed % 60} s` : ""}` })
        : t("Påminnelse {count}.", { count });
      return `${reminder} ${route}.`;
    }
    case "train.departed": return t("Avgång {route}", { route });
    case "train.arrived":
    case "train.moved_here": {
      const action = event.kind === "train.arrived"
        ? known ? t("Ankomst spår {track}", { track: known }) : t("Ankomst")
        : known ? t("Flyttad hit spår {track}", { track: known }) : t("Flyttad hit");
      return `${action}${forward}. ${route}.${leg.end ? ` ${t("Tåget slutar här.")}` : ""}`;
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
      : "train" in change ? t("med okänt nummer") : null;
    const copied = typeof data["copied_number"] === "string" ? data["copied_number"] : null;
    const text = changeText(change, pkg, {
      train_number: number, copied_number: copied, names: data["names"] as ChangeNow["names"],
    });
    return t("Driftändring: {text}", { text }) + (data["waiting"] ? t(", väntar på tåget") : "") + (data["forced"] ? t(", tvingad igenom") : "");
  }
  if (event.kind === "version.switched" && typeof data["version"] === "number") {
    const version = data["version"];
    if (data["small"]) {
      const visits = correctedVisits(event);
      if (!visits.length) return t("Version {version} togs direkt: små rättelser av tider och spår", { version });
      const lines = visits.map(row => t("Tåg {number} i {place}, {change}", { number: row.train_number, place: row.place_name, change: planChangeText(row.before, row.after) }));
      return `${t("Version {version} togs direkt.", { version })} ${lines.join(". ")}`;
    }
    return t("Version {version} körs nu", { version }) + (data["forced"] ? t(", tvingad igenom") : "");
  }
  if (event.kind === "version.called_off" && typeof data["incompatible_version"] === "number") {
    return t("Bytet till version {version} avbröts för att behålla en driftändring", { version: data["incompatible_version"] });
  }
  if (event.kind === "version.called_off" && typeof data["withdrawn_version"] === "number") {
    return t("Bytet till version {version} avbröts när Planeringen drog tillbaka den", { version: data["withdrawn_version"] });
  }
  if (event.kind === "version.waiting" && typeof data["version"] === "number") return t("Byte till version {version} väntar på tåg som är ute", { version: data["version"] });
  if (event.kind === "change.applied") return t("Driftändringen gäller nu") + (data["forced"] ? t(", tvingad igenom") : "");
  const forward = data["forward"] ? t(", flyttat fram") : "";
  const traffic = movement(event, forward);
  if (traffic) return traffic;
  const closed = Array.isArray(data["closed"]) ? data["closed"].length : 0;
  const closing = !closed ? "" : closed === 1 ? t(", 1 klarering stängd") : t(", {count} klareringar stängda", { count: closed });
  if (event.kind === "clock.jump" && typeof data["seconds"] === "number") return t("Tidshopp till {time}", { time: hhmm(data["seconds"]) }) + closing;
  if (event.kind === "clock.jump_undone" && typeof data["seconds"] === "number") {
    const time = { time: hhmm(data["seconds"]) };
    return data["kind"] === "day" ? t("Nya dagen ångrad, klockan åter {time}", time) : t("Tidshoppet ångrat, klockan åter {time}", time);
  }
  if (event.kind === "day.changed" && typeof data["game_day"] === "number") {
    const day = { day: dayTitle(data["game_day"], data["traffic_day"] as Weekday) };
    return (data["automatic"] ? t("{day} startade av sig själv", day) : t("{day} startade", day)) + closing;
  }
  if (event.kind === "station.proposed") {
    const station = data["outside"] as { name?: string } | undefined;
    return t("{station} föreslogs till nästa version för {place}", { station: station?.name ?? t("Stationen"), place: String(data["place_name"]) });
  }
  if (event.kind === "station.track_linked")
    return t("Planens spår {track} är spår {id} i {station}.", { track: String(data["track"]), id: String(data["track_id"]), station: String(data["station_id"]) });
  if (event.kind === "place.phone") return typeof data["phone"] === "string" ? t("Telefonnumret {phone}", { phone: data["phone"] }) : t("Telefonnumret borttaget");
  if (event.kind === "day.settings") {
    const automatic = data["mode"] === "automatic";
    if (typeof data["time"] === "string") return automatic ? t("Dygnsskiftet automatiskt, kl. {time}", { time: data["time"] }) : t("Dygnsskiftet manuellt, kl. {time}", { time: data["time"] });
    return automatic ? t("Dygnsskiftet automatiskt, en timme före första tåget") : t("Dygnsskiftet manuellt, en timme före första tåget");
  }
  if (event.kind === "clearance.answered") return (data["approved"] ? t("Klart givet") : t("Begäran nekad")) + forward;
  if (event.kind === "clock.speed") return t("Ny hastighet {speed}×", { speed: String(data["speed"]) });
  if (event.kind === "section.occupancy" && typeof data["section"] === "string") {
    const section = { section: data["section"] };
    return data["occupied"] ? t("Sträckan {section} belagd enligt detekteringen", section) : t("Sträckan {section} ledig enligt detekteringen", section);
  }
  if (event.kind === "clearance.reminded" && data["count"]) return t("Påminnelse {count}, obesvarad begäran", { count: String(data["count"]) });
  if (event.kind === "train.arrived") return (data["track"] ? t("Ankomst spår {track}", { track: String(data["track"]) }) : t("Ankomst")) + forward;
  if (event.kind === "driver.message" && typeof data["kind"] === "string") return t("Föraren: {text}", { text: DRIVER_MESSAGES[data["kind"]] ?? data["kind"] });
  if (event.kind === "service.released") {
    if (data["done"]) return t("Tjänsten klar: Framme vid slutet");
    return data["on_line"] ? t("Tjänsten släppt på linjen: tåget står utan förare") : t("Tjänsten släppt");
  }
  if (event.kind === "driver.arrived") return data["counted"] ? t("Föraren: Framme, räknas som ankomst") : t("Föraren: Framme");
  if (event.kind === "paper.approved" && typeof data["train_number"] === "string") return t("Tjänsten efter pappret godkänd: tåg {number}, märkt Efter pappret", { number: data["train_number"] });
  if (event.kind === "paper.rejected" && typeof data["reason"] === "string") return t("Tjänsten efter pappret avslagen: {reason}", { reason: data["reason"] });
  return EVENTS[event.kind] ?? event.kind;
}

export const trainId = (now: Now | null, number: string) => now?.legs.find((leg) => leg.train_number === number)?.train ?? number;

export function modeText(place: AutomationPlace, clientName: (id: string) => string): string {
  let text = MODES[place.mode] ?? place.mode;
  if (place.mode === "automatic" && place.left_by) text += ` · ${LEFT_BY[place.left_by]}`;
  if (place.takes_over_in !== null && place.takes_over_in !== undefined) {
    text += ` · ${t("automatiken tar över om {minutes} min", { minutes: Math.ceil(place.takes_over_in / 60) })}`;
  }
  // Who controls it (FR5): from afar, or the one it is offered to.
  if (place.controller) text += ` · ${t("styrs av {who}", { who: clientName(place.controller) })}`;
  else if (place.operator && place.mode !== "automatic") text += ` · ${clientName(place.operator)}`;
  if (place.offered_to) text += ` · ${t("till {who}", { who: clientName(place.offered_to) })}`;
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
    [t("Nr"), t("Speldygn"), t("Tid"), t("Händelse"), t("Tåg"), t("Driftplats"), t("Vem"), t("Klockslag")],
    ...oldest.map((event) => {
      const { train, place } = logLocation(event, now);
      return [String(event.seq), String(event.game_day), logTime(event), describeInRun(event, now, clients, pkg), train, place, actorName(event.actor, clients), event.wall_time];
    }),
  ];
}

export function refusalRows(refusals: Refusal[], now: Now | null): string[][] {
  return [
    [t("Tid"), t("Vad"), t("Svar"), t("Tåg"), t("Driftplats"), t("Klient"), t("Klockslag")],
    ...[...refusals].reverse().map((refusal) => [logTime(refusal), refusal.what, refusal.message, refusal.train_number ?? "", refusal.place ? placeName(now, refusal.place) : "", refusal.client_id, refusal.wall_time]),
  ];
}

/** The file's name: the meet, the game day and the date. */
export const logFile = (now: Now | null, what: "logg" | "nekade", ending: "csv" | "json", today: Date = new Date()) =>
  `${what}-${now?.meet_id ?? "traffen"}-dag${now?.game_day ?? 1}-${today.toISOString().slice(0, 10)}.${ending}`;

/** Påbörjat och klart (DRIFT-47) are for Drift's own record: Logg shows only Lås upp. The
 * station's whole route.state is kept for a restart; Logg shows what changed in it (#36). */
export const shown = (event: DriftEvent) =>
  event.kind !== "transition.begun" && event.kind !== "route.state" && (event.kind !== "transition.done" || Boolean((event.data ?? {})["unlocked"]));

