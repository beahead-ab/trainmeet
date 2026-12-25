// Händelser (KLAR-05): what happens at the station, latest first. The hub sends no history to a
// station, so TKL writes its own journal from what changes between two snapshots, as the old TKL
// did (trainmeet-clearance, journal rows from a poll). The time is the meet's clock.
import { planChangeText } from "@trainmeet/design";
import type { Snapshot } from "./api";
import { DRIVER, nameOf } from "./niva0";
import { t } from "./i18n";

export type Happening = { id: string; time: string; text: string; sound?: Sound };
export type Sound = "request" | "coming" | "alarm";

const key = (...parts: (string | number)[]) => parts.join(":");

/** What happened between before and now. None the first time: the journal starts empty. */
export function happenings(before: Snapshot | null, now: Snapshot): Happening[] {
  if (!before) return [];
  const time = now.clock.time.slice(0, 5);
  const here = now.place.place;
  const found: Happening[] = [];
  const add = (id: string, text: string, sound?: Sound) => found.push({ id: key(id, now.place_revision), time, text, sound });

  if (before.clock.running !== now.clock.running) {
    add("clock", now.clock.running ? t("Trafikledningen startade klockan") : t("Trafikledningen stoppade klockan"));
  }
  const old = new Map(before.clearances.map((c) => [c.clearance_id, c]));
  for (const c of now.clearances) {
    const was = old.get(c.clearance_id);
    const from = nameOf(now, c.from_place);
    const to = nameOf(now, c.to_place);
    if (!was) {
      if (c.to_place === here && c.status === "waiting") add(key("req", c.clearance_id), t("{from} begär klart för {train_number} hit", { from, train_number: c.train_number }), "request");
      if (c.to_place === here && c.status === "approved") add(key("direct", c.clearance_id), t("{from} fick klart för {train_number} hit (direkt)", { from, train_number: c.train_number }));
      if (c.from_place === here) add(key("ask", c.clearance_id), t("Du begärde klart för {train_number} mot {to}", { train_number: c.train_number, to }));
      continue;
    }
    if (was.status !== c.status) {
      if (c.from_place === here && c.status === "approved") add(key("ok", c.clearance_id), t("{to} gav klart för {train_number}", { to, train_number: c.train_number }));
      if (c.from_place === here && c.status === "rejected") add(key("no", c.clearance_id), t("{to} nekade {train_number}", { to, train_number: c.train_number }), "alarm");
      if (c.to_place === here && c.status === "approved") add(key("gave", c.clearance_id), t("Du gav klart för {train_number} från {from}", { train_number: c.train_number, from }));
      if (c.to_place === here && c.status === "rejected") add(key("refused", c.clearance_id), t("Du nekade {train_number} från {from}", { train_number: c.train_number, from }));
      if (c.status === "cancelled") add(key("cancel", c.clearance_id), t("Klareringen för {train_number} återtogs", { train_number: c.train_number }));
      if (c.status === "invalidated") add(key("invalid", c.clearance_id), t("Klareringen för {train_number} gäller inte längre (spårbyte)", { train_number: c.train_number }), "alarm");
    }
    if (c.reminders > was.reminders && c.status === "waiting") {
      const who = c.to_place === here ? t("{from} väntar på svar för {train_number}", { from, train_number: c.train_number }) : t("{to} har inte svarat för {train_number}", { to, train_number: c.train_number });
      add(key("remind", c.clearance_id, c.reminders), t("Påminnelse: {who}", { who }), "alarm");
    }
  }
  const coming = new Set(before.on_the_way.map((train) => train.call));
  for (const train of now.on_the_way) {
    if (!coming.has(train.call)) {
      const track = train.planned_track ? t(" mot spår {planned_track}", { planned_track: train.planned_track }) : "";
      add(key("coming", train.call), t("{train_number} avgick från {nameOf}{track}", { train_number: train.train_number, nameOf: nameOf(now, train.other_place), track }), "coming");
    }
  }
  const left = new Set(before.have_left.map((train) => train.call));
  for (const train of now.have_left) {
    if (!left.has(train.call)) add(key("left", train.call), t("{train_number} avgick mot {nameOf}", { train_number: train.train_number, nameOf: nameOf(now, train.other_place) }));
  }
  const calls = new Map(before.calls.map((c) => [c.call, c]));
  // F5. A changed plan is not a movement, even when the station now displays a new track.
  const corrected = new Map<string, NonNullable<Snapshot["corrections"]>[number]>();
  const oldContext = before.context;
  if (before.place.place === here && oldContext.meet_id === now.context.meet_id &&
      oldContext.game_day === now.context.game_day && oldContext.epoch === now.context.epoch &&
      oldContext.version !== now.context.version) {
    for (const row of now.corrections ?? []) {
      if (row.place !== here) continue;
      const text = planChangeText(row.before, row.after);
      if (!text) continue;
      corrected.set(row.call, row);
      add(key("plan", now.context.version, row.call), t("Plan v{version} · tåg {train_number} · {text}", { version: now.context.version, train_number: row.train_number, text }));
    }
  }
  for (const c of now.calls) {
    const was = calls.get(c.call);
    if (!was) continue;
    if (was.arrival_state !== "arrived" && c.arrival_state === "arrived") {
      add(key("in", c.call), t("{train_number} ankom{v} (knapp)", { train_number: c.train_number, v: c.track ? t(" spår {track}", { track: c.track }) : "" }));
    } else if (was.track !== c.track && c.track) {
      const change = corrected.get(c.call);
      if (change && change.before.track !== change.after.track && c.track === change.after.track &&
          c.planned_track === c.track && (!was.track || was.track === change.before.track)) continue;
      add(key("track", c.call), t("{train_number} till spår {track}", { train_number: c.train_number, track: c.track }));
    }
  }
  const said = new Set(before.driver_messages.map((m) => m.seq));
  for (const m of [...now.driver_messages].sort((a, b) => a.seq - b.seq)) {
    if (!said.has(m.seq)) add(key("driver", m.seq), t("Föraren på {v}: {v2}", { v: m.train_number ?? t("ett tåg"), v2: DRIVER[m.kind] }));
  }
  const lines = new Set(before.line_messages.map((m) => m.message_id));
  for (const m of now.line_messages) {
    if (!lines.has(m.message_id) && !m.acknowledged) add(key("line", m.message_id), t("{nameOf}: linjen ledig", { nameOf: nameOf(now, m.from_place) }), "request");
  }
  return found.reverse();
}
