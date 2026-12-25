import { api, Problem, type Client, type Command, type DriftEvent, type Now, type Package, type Refusal } from "./api";
import { actorName, csv, describeInRun, eventRows, logLocation, logTime, placeName, refusalRows, shown } from "./drift";
import { LANGUAGE, t } from "./i18n";

export const groups = {
  get all() { return t("Allt"); },
  get clearance() { return t("Klarering och påminnelser"); },
  get train() { return t("Avgång, ankomst, undanställt"); },
  get change() { return t("Driftändringar"); },
  get clock() { return t("Klockan"); },
  get client() { return t("Klienter och bemanning"); },
  get version() { return t("Version och ledare"); },
  get refused() { return t("Avvisat"); },
};
export type Group = keyof typeof groups;
export type Journal = { run?: string; events: DriftEvent[]; refusals: Refusal[]; eventCursor?: string; refusalCursor?: string };
export type LogEntry = {
  group: Exclude<Group, "all">;
  label: string;
  detail: string;
  place: string;
  train: string;
  who: string;
  wall: string;
} & ({ event: DriftEvent; refusal?: never } | { refusal: Refusal; event?: never });

/** Keep Drift's place filter: a leg can touch the selected station at either end.
 * A refusal follows a train's filter only when the hub says which train it was for (#372);
 * never guess it from the place or the time. */
export async function readLog(place: string | null, train: string | null, previous?: Journal, expectedRun?: string | null): Promise<Journal> {
  const headers: { events?: Headers; refusals?: Headers } = {};
  // An ordinary network error on one request must never hide an access denial
  // or a change of run on the other one.
  const guarded = async <T>(request: Promise<T>) => {
    try { return { ok: true as const, value: await request }; }
    catch (error) {
      if (error instanceof Problem && [401, 403, 409].includes(error.status)) throw error;
      return { ok: false as const, error };
    }
  };
  const [log, rejected] = await Promise.all([
    guarded(api.log(place, train, value => { headers.events = value; }, previous?.eventCursor)),
    guarded(api.refusals(value => { headers.refusals = value; }, previous?.refusalCursor)),
  ]);
  if (!log.ok) throw log.error;
  if (!rejected.ok) throw rejected.error;
  const events = log.value, refusals = rejected.value;
  const run = headers.events?.get("X-TrainMeet-Run");
  // Even a matching pair may be from another run of the same meet and version.
  if (!run || (expectedRun && run !== expectedRun) || run !== headers.refusals?.get("X-TrainMeet-Run")) {
    throw new Problem(t("Körningen har bytts eller kan inte verifieras. Läs om loggen."), 409);
  }
  // Only continue when the hub confirms the exact cursor. Older hubs and changed
  // selections send a full replacement. Refusals have their own bounded history.
  function combine<T>(response: Headers | undefined, cursor: string | undefined, old: T[] | undefined, incoming: T[]) {
    const after = response?.get("X-TrainMeet-After");
    if (!after) return incoming;
    if (after !== cursor || previous?.run !== run || !old || !response?.has("X-TrainMeet-Cursor")) {
      throw new Problem(t("Loggens läsposition har ändrats. Läs om loggen."), 409);
    }
    return incoming.length ? [...incoming, ...old] : old;
  }
  const next = {
    run,
    eventCursor: headers.events?.get("X-TrainMeet-Cursor") ?? undefined,
    refusalCursor: headers.refusals?.get("X-TrainMeet-Cursor") ?? undefined,
    events: combine(headers.events, previous?.eventCursor, previous?.events, events.filter(shown)),
    refusals: combine(headers.refusals, previous?.refusalCursor, previous?.refusals,
      refusals.filter(r => (!place || r.place === place) && (!train || r.train_number === train))),
  };
  if (previous && next.events === previous.events && next.refusals === previous.refusals &&
      next.eventCursor === previous.eventCursor && next.refusalCursor === previous.refusalCursor) return previous;
  return next;
}

function groupOf(kind: string): LogEntry["group"] {
  if (/^(clearance|line|section|signal|route)\./.test(kind)) return "clearance";
  if (kind === "train.crew_ready") return "client";
  if (kind.startsWith("train.") || kind === "driver.arrived") return "train";
  if (kind.startsWith("change.")) return "change";
  if (/^(clock|day)\./.test(kind)) return "clock";
  if (/^(meet|version|leader|transition)\./.test(kind)) return "version";
  return "client";
}

const labels: Record<string, string> = {
  get "clearance.reminded"() { return t("Påminnelse"); }, get "train.departed"() { return t("Avgång"); }, get "train.arrived"() { return t("Ankomst"); },
  get "train.set_aside"() { return t("Undanställt"); }, get "train.track_changed"() { return t("Spårbyte"); }, get "driver.arrived"() { return t("Framme"); },
  get "clock.jump"() { return t("Tidshopp"); }, get "clock.jump_undone"() { return t("Ångrat"); }, get "day.changed"() { return t("Ny dag"); },
  get "leader.taken"() { return t("Ledare"); },
};
const groupLabels = {
  get clearance() { return t("Klarering"); }, get train() { return t("Tåg"); }, get change() { return t("Driftändring"); }, get clock() { return t("Klocka"); },
  get client() { return t("Klienter"); }, version: "Version", get refused() { return t("Avvisat"); },
};

// A refused station command names an attempted action. An event label like
// "Klart givet" would imply that it took effect. Keep other text (box keys,
// older log entries and unknown actions) and the original export fields.
const stationCommands = new Map(Object.entries({
  get "train.lookup"() { return t("Sök tåg"); },
  get "train.track.change"() { return t("Spårbyte"); },
  get "train.departed"() { return t("Avgång"); },
  get "train.arrived"() { return t("Ankomst"); },
  get "train.position.set"() { return t("Uppställning"); },
  get "train.crew_ready.set"() { return t("Föraren på plats"); },
  get "train.set_aside"() { return t("Ställ undan tåg"); },
  get "clearance.request"() { return t("Begäran om klarering"); },
  get "clearance.response"() { return t("Svar på klarering"); },
  get "clearance.cancel"() { return t("Ta tillbaka begäran om klarering"); },
  get "line.available.publish"() { return t("Anmäl ledig linje"); },
  get "line.available.acknowledge"() { return t("Kvittera ledig linje"); },
  get "section.occupancy"() { return t("Beläggning"); },
  get "signal.exit"() { return t("Utfartssignal"); },
  get "place.leave"() { return t("Lämna till automatiken"); },
  get "place.take_back"() { return t("Ta tillbaka stationen"); },
  get "place.offer"() { return t("Erbjud fjärrstyrning"); },
  get "place.offer.answer"() { return t("Svar på erbjudande om fjärrstyrning"); },
  get "route.request"() { return t("Begäran om tågväg"); },
  get "route.cancel"() { return t("Ta bort tågväg"); },
  get "route.response"() { return t("Svar på begäran om tågväg"); },
  get "route.state"() { return t("Stationens läge"); },
  get "automat.set"() { return t("Ändra stationsautomat"); },
  get "local_release.request"() { return t("Begäran om lokalt område"); },
  get "local_release.response"() { return t("Svar på begäran om lokalt område"); },
  get "local_release.end"() { return t("Avsluta lokalt område"); },
  get "part.answer"() { return t("Svar på delens begäran"); },
  get "part.ring_answer"() { return t("Svara när en del ringer"); },
  get "ready.move"() { return t("Flytta tåg i Klara att skicka"); },
  get "ready.sent"() { return t("Markera tåg som skickat"); },
} satisfies Record<Command["action"], string>));

const wallClock = {
  sv: new Intl.DateTimeFormat("sv-SE", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
  en: new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
};
function wallTime(value: string) {
  const at = Date.parse(value);
  return Number.isFinite(at) ? wallClock[LANGUAGE].format(at) : "–";
}

/** Both streams come newest first. Merge by real time while preserving Drift's sequence
 * even if the game clock jumps backwards or the hub's wall clock is adjusted. */
export function entries({ events, refusals }: Journal, now: Now | null, clients: Client[], pkg: Package | null): LogEntry[] {
  const rows: LogEntry[] = [];
  let i = 0;
  function refusedBefore(time: number) {
    while (i < refusals.length) {
      const refusal = refusals[i]!;
      if (Date.parse(refusal.wall_time) <= time) break;
      rows.push({
        refusal, group: "refused", label: t("Avvisat"), wall: wallTime(refusal.wall_time),
        detail: (stationCommands.get(refusal.what) ?? refusal.what) + ": " + refusal.message,
        place: refusal.place ? placeName(now, refusal.place) : "",
        train: refusal.train_number ?? "", who: refusal.client_id,
      });
      i++;
    }
  }
  for (const event of events) {
    refusedBefore(Date.parse(event.wall_time));
    const group = groupOf(event.kind);
    rows.push({
      event, group, label: labels[event.kind] ?? groupLabels[group], wall: wallTime(event.wall_time),
      detail: describeInRun(event, now, clients, pkg), ...logLocation(event, now), who: actorName(event.actor, clients),
    });
  }
  refusedBefore(-Infinity);
  return rows;
}

export function selectEntries(rows: LogEntry[], search: string, group: Group) {
  const words = search.toLocaleLowerCase("sv").trim().split(/\s+/).filter(Boolean);
  const counts: Record<Group, number> = { all: 0, clearance: 0, train: 0, change: 0, clock: 0, client: 0, version: 0, refused: 0 };
  const selected = rows.filter((row) => {
    if (words.length) {
      const text = [row.train, row.place, row.label, row.detail, row.who, row.wall,
        logTime(row.event ?? row.refusal), row.refusal?.what, row.refusal?.reason]
        .join(" ").toLocaleLowerCase("sv");
      if (!words.every((word) => text.includes(word))) return false;
    }
    counts.all++;
    counts[row.group]++;
    return group === "all" || group === row.group;
  });
  return { counts, selected };
}

export function canUndo(now: Now | null, event: DriftEvent | undefined) {
  return !!(now && !now.leader && !now.external_clock && !now.locked && event && now.meet_id === event.meet_id &&
    (event.kind === "clock.jump" || event.kind === "day.changed") && now.jump?.seq === event.seq);
}

/** Keep the original file formats for events alone or refusals alone. A combined CSV
 * has a separate column for refusals so an unsuccessful command cannot look like traffic. */
export function exportText(rows: LogEntry[], format: "csv" | "json", now: Now | null, clients: Client[], pkg: Package | null) {
  const oldest = [...rows].reverse();
  if (format === "json") return JSON.stringify(oldest.map((r) => r.event ?? r.refusal), null, 2);
  if (rows.every((r) => r.event)) return csv(eventRows(rows.map((r) => r.event!), now, clients, pkg));
  if (rows.every((r) => r.refusal)) return csv(refusalRows(rows.map((r) => r.refusal!), now));
  return csv([
    [t("Nr"), t("Speldygn"), t("Tid"), t("Händelse"), t("Tåg"), t("Driftplats"), t("Vem"), t("Klockslag"), t("Avvisat"), t("Skäl")],
    ...oldest.map((r) => {
      const raw = r.event ?? r.refusal;
      return [String(r.event?.seq ?? ""), String(r.event?.game_day ?? ""), logTime(raw), r.event ? r.detail : "",
        r.train, r.place, r.who, raw.wall_time, r.refusal?.what ?? "", r.refusal?.message ?? ""];
    }),
  ]);
}
