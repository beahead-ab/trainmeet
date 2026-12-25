import { api, Problem, type Client, type Command, type DriftEvent, type Now, type Package, type Refusal } from "./api";
import { actorName, csv, describeInRun, eventRows, logLocation, logTime, placeName, refusalRows, shown } from "./drift";
import { LOCALE, t } from "./i18n";

export const groups = {
  all: t("Allt"),
  clearance: t("Klarering och påminnelser"),
  train: t("Avgång, ankomst, undanställt"),
  change: t("Driftändringar"),
  clock: t("Klockan"),
  client: t("Klienter och bemanning"),
  version: t("Version och ledare"),
  refused: t("Avvisat"),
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
 * A refusal has no train id, so never attribute a refusal to a specific train. */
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
    guarded(train ? Promise.resolve([]) : api.refusals(value => { headers.refusals = value; }, previous?.refusalCursor)),
  ]);
  if (!log.ok) throw log.error;
  if (!rejected.ok) throw rejected.error;
  const events = log.value, refusals = rejected.value;
  const run = headers.events?.get("X-TrainMeet-Run");
  // Even a matching pair may be from another run of the same meet and version.
  if (!run || (expectedRun && run !== expectedRun) || (!train && run !== headers.refusals?.get("X-TrainMeet-Run"))) {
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
    refusals: train && previous?.run === run && !previous.refusals.length ? previous.refusals :
      combine(headers.refusals, previous?.refusalCursor, previous?.refusals, refusals.filter(r => !place || r.place === place)),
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
  "clearance.reminded": t("Påminnelse"), "train.departed": t("Avgång"), "train.arrived": t("Ankomst"),
  "train.set_aside": t("Undanställt"), "train.track_changed": t("Spårbyte"), "driver.arrived": t("Framme"),
  "clock.jump": t("Tidshopp"), "clock.jump_undone": t("Ångrat"), "day.changed": t("Ny dag"),
  "leader.taken": t("Ledare"),
};
const groupLabels = {
  clearance: t("Klarering"), train: t("Tåg"), change: t("Driftändring"), clock: t("Klocka"),
  client: t("Klienter"), version: "Version", refused: t("Avvisat"),
};

// A refused station command names an attempted action. An event label like
// "Klart givet" would imply that it took effect. Keep other text (box keys,
// older log entries and unknown actions) and the original export fields.
const stationCommands = new Map(Object.entries({
  "train.lookup": t("Sök tåg"),
  "train.track.change": t("Spårbyte"),
  "train.departed": t("Avgång"),
  "train.arrived": t("Ankomst"),
  "train.position.set": t("Uppställning"),
  "train.crew_ready.set": t("Föraren på plats"),
  "train.set_aside": t("Ställ undan tåg"),
  "clearance.request": t("Begäran om klarering"),
  "clearance.response": t("Svar på klarering"),
  "clearance.cancel": t("Ta tillbaka begäran om klarering"),
  "line.available.publish": t("Anmäl ledig linje"),
  "line.available.acknowledge": t("Kvittera ledig linje"),
  "section.occupancy": t("Beläggning"),
  "signal.exit": t("Utfartssignal"),
  "place.leave": t("Lämna till automatiken"),
  "place.take_back": t("Ta tillbaka stationen"),
  "place.offer": t("Erbjud fjärrstyrning"),
  "place.offer.answer": t("Svar på erbjudande om fjärrstyrning"),
  "route.request": t("Begäran om tågväg"),
  "route.cancel": t("Ta bort tågväg"),
  "route.response": t("Svar på begäran om tågväg"),
  "route.state": t("Stationens läge"),
  "automat.set": t("Ändra stationsautomat"),
  "local_release.request": t("Begäran om lokalt område"),
  "local_release.response": t("Svar på begäran om lokalt område"),
  "local_release.end": t("Avsluta lokalt område"),
  "part.answer": t("Svar på delens begäran"),
  "part.ring_answer": t("Svara när en del ringer"),
  "ready.move": t("Flytta tåg i Klara att skicka"),
  "ready.sent": t("Markera tåg som skickat"),
} satisfies Record<Command["action"], string>));

const wallClock = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
function wallTime(value: string) {
  const at = Date.parse(value);
  return Number.isFinite(at) ? wallClock.format(at) : "–";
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
        train: "", who: refusal.client_id,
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
