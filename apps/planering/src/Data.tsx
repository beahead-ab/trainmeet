import { Fragment, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { callDays } from "@trainmeet/hubben";
import { planning, reviewConflict, type Changes, type Check, type Draft, type Finding, type Version } from "./api";
import {
  CERTAINTY,
  CONTENT,
  Facts,
  KINDS,
  MODES,
  SHOWN,
  SOURCE_KINDS,
  TRACKS,
  byStation,
  callKind,
  days,
  partOf,
  plural,
  areaPlaces,
  mappedExit,
  remoteFrom,
  reportSummary,
  sourceKind,
  sourceType,
  trainName,
  type Call,
  type Duty,
  type Package,
  type Part,
  type Place,
  type Question,
  type RemoteArea,
  type Section,
  type Shunting,
  type Source,
  type Train,
  type TrainTypeRule,
  type Turn,
} from "./data";
import { Fjarromraden } from "./Fjarromraden";
import { byCause, causeText, FragaKort, questionFacts, questionPlaces, Varifran } from "./Fragor";
import { Kolumnfilter, matchesColumns, type ColumnValues } from "./Kolumnfilter";
import { describeWeek, Trafikvecka, weekFrom, weekText } from "./Trafikvecka";
import { defaultsFrom, defaultsText, describeDefaults, StandardTracks, trainTypes } from "./StandardTracks";
import { sectionLabel } from "./karta";
import { marksOf } from "./graf";
import { gave, Underlagsniva } from "./Niva";
import { levelText, number, sourceSize, when } from "./text";
import { Underlag } from "./Underlag";
import { t } from "./i18n";

// Data (S6, PLAN-37): everything in the meet, in blocks, each row with where it comes from and
// how sure it is. Filters for place, source and certainty, and a search. Logged in, one changes
// a place's phone, a section's tracks and clearance mode, and in the grid (PLAN-01) a call's
// times and track and a train's number, days and note, with undo, redo and Spara. Spara carries
// the draft's revision; if someone else saved in between, the new draft is shown with the
// changes on top (PLAN-38). One also answers the import's questions and adds a source (Lägg
// till underlag). Everyone may look (S1).

export type Edit = { kind: VehicleField | "traffic_week" | "place" | "station" | "destinations" | "default_tracks" | "tracks" | "section" | "arrival" | "departure" | "track" | "number" | "note" | "days"; id: string; before: string | null; after: string | null; missing?: boolean; placeCode?: string };

type Leg = NonNullable<Duty["legs"]>[number];
const vehicleFields = ["locomotive", "dcc_address", "consist"] as const;
type VehicleField = typeof vehicleFields[number];
const legKey = (duty: Duty, leg: Leg) => [duty.id, leg.train, leg.from_call, leg.to_call].join("/");
const badAddress = (value: string | null) => value !== null && !/^[0-9]{1,8}$/.test(value);

function uniqueLegs(pkg: Package | null | undefined) {
  const keys = new Set<string>(), repeated = new Set<string>();
  for (const duty of pkg?.duties ?? []) {
    for (const leg of duty.legs ?? []) {
      const key = legKey(duty, leg);
      if (keys.has(key)) repeated.add(key);
      keys.add(key);
    }
  }
  for (const key of repeated) keys.delete(key);
  return keys;
}

// Keep all attempts for undo, send only the final address for each leg.
function latestAddresses(pending: Edit[]) {
  return new Map(pending.filter(edit => edit.kind === "dcc_address").map(edit => [edit.id, edit]));
}

// Place ids cannot contain slashes or commas. Track names are free text.
const trackKey = (place: string, track: string) => place + "/" + track;
const goalsOf = (value: string | null) => value ? value.split(",") : [];

type AnyChange = Changes["changes"][number];
type Days = Extract<AnyChange, { days: unknown }>["days"];
const weekLabels = (): [Days[number], string][] => [
  ["mon", t("Mån")],
  ["tue", t("Tis")],
  ["wed", t("Ons")],
  ["thu", t("Tor")],
  ["fri", t("Fre")],
  ["sat", t("Lör")],
  ["sun", t("Sön")],
];

/** A time as the planner types it, 615, 6.15 or 6:15, as TT:MM. Anything else stays as typed,
 * and Spara says what is wrong. */
export function clockValue(text: string): string {
  const digits = text.replace(/[.:]/g, "");
  if (!/^\d{3,4}$/.test(digits)) return text;
  const padded = digits.padStart(4, "0");
  return `${padded.slice(0, 2)}:${padded.slice(2)}`;
}

type Column<Row> = { name: string; cls?: string; text: (row: Row) => string; cell?: (row: Row) => ReactNode };

type DetailRow = [label: string, value: ReactNode, className?: string];

type Block<Row> = {
  key: string;
  label: string;
  /** What the detail panel calls a chosen row: Vald driftplats, Valt tåg … */
  chosen: string;
  text: string;
  rows: Row[];
  ref: (row: Row) => string;
  /** Tracks share their place's facts and questions, but not its selection. */
  subKey?: (row: Row) => string;
  places: (row: Row) => string[];
  columns: Column<Row>[];
  title: (row: Row) => string;
  detail: (row: Row) => DetailRow[];
  /** Searchable facts in the detail panel that need no extra columns in the grid (S5, T7). */
  more?: (row: Row) => [string, string][];
  /** Rows of one group stand together under a heading: the questions' cause (IMPORT-02). */
  group?: (row: Row) => string | null;
};

type AnyBlock = Block<unknown>;
const block = <Row,>(given: Block<Row>) => given as unknown as AnyBlock;

type FindingFilter = { id: string; revision?: string };
type Filters = { search: string; place: string; source: string; certainty: string; columns: Record<string, ColumnValues>; finding?: FindingFilter };
const NO_FILTERS: Filters = { search: "", place: "", source: "", certainty: "", columns: {}, finding: undefined };

/** The value a field shows: the latest unsaved change, or what the draft has. */
export function shownValue(pending: Edit[], kind: Edit["kind"], id: string, original: string | null): string | null {
  for (let i = pending.length - 1; i >= 0; i--) {
    const change = pending[i];
    if (change && !change.missing && change.kind === kind && change.id === id) return change.after;
  }
  return original;
}

/** The changes Spara sends: a place's phone, a section's tracks or its clearance mode, a
 * call's time or track, a train's number, note or days. */
export function changesOf(pending: Edit[]): AnyChange[] {
  const addresses = latestAddresses(pending);
  const week = pending.filter(e => e.kind === "traffic_week").at(-1);
  const defaults = new Map(pending.filter(e => e.kind === "default_tracks").map(e => [e.id, e]));
  return pending.filter(edit => {
    if (edit.kind === "traffic_week") return edit === week;
    if (edit.kind === "dcc_address") return addresses.get(edit.id) === edit;
    if (edit.kind === "default_tracks") return defaults.get(edit.id) === edit;
    return true;
  }).map((change): AnyChange => {
    switch (change.kind) {
      case "locomotive":
      case "dcc_address":
      case "consist": {
        const [duty, train, from_call, to_call] = change.id.split("/");
        if (!duty || !train || !from_call || !to_call) throw new Error(t("Köruppdragets del saknas."));
        return { duty, train, from_call, to_call, vehicle_field: change.kind, value: change.after };
      }
      case "place":
        return { place: change.id, phone: change.after };
      case "station":
        return { place: change.id, station: change.after };
      case "traffic_week":
        return { traffic_week: weekFrom(change.after) };
      case "default_tracks":
        return { defaults_at: change.id, default_tracks: defaultsFrom(change.after) };
      case "destinations": {
        const split = change.id.indexOf("/");
        return { place: change.id.slice(0, split), track: change.id.slice(split + 1), destinations: goalsOf(change.after) };
      }
      case "tracks":
        return { section: change.id, tracks: change.after as "single" | "double" };
      case "section":
        return { section: change.id, clearance_mode: change.after as "requested" | "direct" | null };
      case "arrival":
      case "departure":
      case "track":
        return { call: change.id, field: change.kind, value: change.after };
      case "number":
      case "note":
        return { train: change.id, field: change.kind, value: change.after };
      case "days":
        return { train: change.id, days: (change.after ?? "").split(",").filter(Boolean) as Days };
    }
  });
}

// PLAN-38: once a target has disappeared, never bind the edit to a reused ID.
// Mark the redo stack too, so undo/redo cannot revive a stale target.
function markMissing(draft: Draft): (edits: Edit[]) => Edit[] {
  const pkg = draft.package;
  const places = new Set(pkg?.places.map((p) => p.id));
  const sections = new Set(pkg?.sections?.map((s) => s.id));
  const trains = new Set(pkg?.trains?.map((t) => t.id));
  const calls = new Set(pkg?.trains?.flatMap((t) => t.calls.map((c) => c.id)));
  const legs = uniqueLegs(pkg);
  const targets = {
    traffic_week: new Set(pkg ? [draft.meet.id] : []),
    locomotive: legs, dcc_address: legs, consist: legs,
    destinations: new Set(pkg?.places.flatMap(p => (p.tracks ?? []).map(t => trackKey(p.id, t.name)))),
    place: places, station: places, default_tracks: places, tracks: sections, section: sections,
    arrival: calls, departure: calls, track: calls, number: trains, note: trains, days: trains,
  };
  const types = new Set(pkg ? trainTypes(pkg) : []);
  return (edits) => edits.map(edit => {
    if (edit.kind === "default_tracks") {
      const place = pkg?.places.find(p => p.id === edit.id);
      const invalid = defaultsFrom(edit.after).some(r =>
        !place?.tracks?.some(t => t.name === r.track) || (r.train_type && !types.has(r.train_type)));
      if (!place || place.code !== edit.placeCode || invalid) return { ...edit, missing: true };
    }
    const lostGoal = edit.kind === "destinations" && goalsOf(edit.after).some(id => !places.has(id));
    return !lostGoal && targets[edit.kind].has(edit.id) ? edit : { ...edit, missing: true };
  });
}

const editLabels: Record<Edit["kind"], string> = {
  get traffic_week() { return t("Trafikvecka"); },
  get locomotive() { return t("Dragfordon"); }, get dcc_address() { return t("DCC-adress"); }, get consist() { return t("Vagnsätt"); },
  get destinations() { return t("Rangeringsmål"); }, get default_tracks() { return t("Standardspår"); },
  get place() { return t("Telefon"); }, station: "Station", get tracks() { return t("Antal spår"); }, get section() { return t("Klarering"); },
  get arrival() { return t("Ankomst"); }, get departure() { return t("Avgång"); }, get track() { return t("Spår"); }, get number() { return t("Tågnummer"); }, get note() { return t("Notering"); }, get days() { return t("Trafikdagar"); },
};

type CurrentField = { label: string; value: string | null };
type Review = { first: Edit; last: Edit; current: CurrentField };

const fieldKey = (edit: Edit) => edit.kind + ":" + edit.id;

// Compare with the saved value, before the grid overlays local edits. Fields on
// different kinds of row can share an id (two fields on a call always do).
function currentField(pkg: Package, { kind, id }: Edit): CurrentField | undefined {
  const placeName = (key: string) => pkg.places.find(p => p.id === key)?.name ?? key;
  switch (kind) {
    case "place":
    case "station": {
      const place = pkg.places.find(p => p.id === id);
      if (place) return { label: place.name, value: (kind === "place" ? place.phone : place.station?.station_id) ?? null };
      break;
    }
    case "traffic_week":
      return { label: pkg.meet.name, value: weekText(pkg.meet.traffic_week) };
    case "default_tracks": {
      const place = pkg.places.find(p => p.id === id);
      if (place) return { label: place.name, value: defaultsText(place.default_tracks) };
      break;
    }
    case "destinations": {
      const place = pkg.places.find(p => p.id === id.split("/", 1)[0]);
      const track = place?.tracks?.find(t => trackKey(place.id, t.name) === id);
      if (place && track) return { label: t("{name} · spår {name2}", { name: place.name, name2: track.name }), value: (track.destinations ?? []).join(",") };
      break;
    }
    case "tracks":
    case "section": {
      const section = pkg.sections?.find(s => s.id === id);
      if (section) return {
        label: placeName(section.place_a) + "–" + placeName(section.place_b),
        value: kind === "tracks" ? section.tracks : section.clearance_mode ?? null,
      };
      break;
    }
    case "number":
    case "days":
    case "note": {
      const train = pkg.trains?.find(t => t.id === id);
      if (train) return { label: trainName(train), value: kind === "days" ? train.days.join(",") : train[kind] ?? null };
      break;
    }
    case "arrival":
    case "departure":
    case "track":
      for (const train of pkg.trains ?? []) {
        const call = train.calls.find(c => c.id === id);
        if (call) return { label: trainName(train) + " · " + placeName(call.place), value: call[kind] ?? null };
      }
      break;
    case "locomotive":
    case "dcc_address":
    case "consist":
      for (const duty of pkg.duties ?? []) {
        const index = duty.legs?.findIndex(leg => legKey(duty, leg) === id) ?? -1;
        const leg = duty.legs?.[index];
        if (leg) return { label: t("{v} · del {v2}", { v: duty.name || duty.id, v2: index + 1 }), value: leg[kind] ?? null };
      }
      break;
  }
}

// The first edit remembers what was on screen. Later edits have the previous
// local value as their 'before'. Compare the two ends of the undo chain only.
export function changedFields(draft: Draft, pending: Edit[]): Review[] {
  if (!draft.package) return [];
  const fields = new Map<string, { first: Edit; last: Edit }>();
  for (const edit of pending) {
    if (edit.missing) continue;
    const key = fieldKey(edit);
    const changes = fields.get(key);
    if (changes) changes.last = edit;
    else fields.set(key, { first: edit, last: edit });
  }
  const reviews: Review[] = [];
  for (const { first, last } of fields.values()) {
    const current = currentField(draft.package, first);
    if (current && current.value !== first.before && current.value !== last.after) {
      reviews.push({ first, last, current });
    }
  }
  return reviews;
}

function describeValue(draft: Draft, { kind, id }: Edit, value: string | null): string {
  if (kind === "section") return value ? MODES[value] ?? value : t("{v} (träffens)", { v: MODES[draft.meet.clearance_mode] ?? "" });
  if (!value) return t("Tomt");
  if (kind === "traffic_week") return describeWeek(weekFrom(value));
  if (kind === "default_tracks") return describeDefaults(value);
  if (kind === "tracks") return TRACKS[value] ?? value;
  if (kind === "days") return days(value.split(","));
  if (kind === "destinations") return goalsOf(value).map(id => draft.package?.places.find(p => p.id === id)?.name ?? id).join(", ");
  if (kind === "station") {
    const pinned = draft.package?.places.find(place => place.id === id)?.station;
    const station = pinned?.station_id === value ? pinned : draft.stations?.find(s => s.outside.station_id === value);
    return station ? `${station.outside.name} · version ${station.version}` : value;
  }
  return value;
}

type Context = {
  facts: Facts;
  showVisits: (source: string) => void;
  draft: Draft;
  pkg: Package;
  admin: boolean;
  meet: string;
  findings: Finding[];
  pending: Edit[];
  selectedRef: string | null;
  edit: (change: Edit) => void;
};

// One Tab stop per table, including tables with hundreds of train visits.
// Leave the keys of a field, link or button inside a row alone.
function rowKey(event: React.KeyboardEvent<HTMLTableSectionElement>) {
  const row = event.target;
  if (!(row instanceof HTMLTableRowElement) || event.altKey || event.ctrlKey || event.metaKey) return;
  // The headings of the groups are read, not chosen.
  const rows = Array.from(event.currentTarget.rows).filter((other) => !other.classList.contains("grupp"));
  let index = rows.indexOf(row);
  switch (event.key) {
    case "ArrowUp": index--; break;
    case "ArrowDown": index++; break;
    case "Home": index = 0; break;
    case "End": index = rows.length - 1; break;
    case "Enter":
    case " ":
      event.preventDefault();
      if (!event.repeat) row.click();
      return;
    default: return;
  }
  event.preventDefault();
  rows[index]?.focus();
}

function makeBlocks(context: Context): AnyBlock[] {
  const { draft, pkg, admin, meet, findings, pending, selectedRef, edit } = context;
  const places = pkg.places;
  const sections = pkg.sections ?? [];
  const value = (kind: Edit["kind"], id: string, original: string | null) => shownValue(pending, kind, id, original);
  // The trains as the grid shows them: with the unsaved changes on top.
  const trains: Train[] = (pkg.trains ?? []).map((train) => ({
    ...train,
    number: value("number", train.id, train.number) ?? train.number,
    note: value("note", train.id, train.note ?? null),
    days: (value("days", train.id, train.days.join(",")) ?? "").split(",").filter(Boolean) as Train["days"],
    calls: train.calls.map((call) => ({
      ...call,
      arrival: value("arrival", call.id, call.arrival ?? null),
      departure: value("departure", call.id, call.departure ?? null),
      track: value("track", call.id, call.track ?? null),
    })),
  }));
  const byId = new Map(places.map(place => [place.id, place]));
  const placeName = (id: string) => byId.get(id)?.name ?? id;
  const namedPlace = (id?: string) => {
    const place = id && byId.get(id);
    return place ? [place.code, place.name].filter(Boolean).join(" · ") : "–";
  };
  type TrackRow = { place: Place; track: NonNullable<Place["tracks"]>[number] };
  const types = trainTypes(pkg);
  const standard = (place: Place): DetailRow[] => {
    const before = value("default_tracks", place.id, defaultsText(place.default_tracks));
    const rules = defaultsFrom(before);
    if (!rules.length && (!admin || !place.tracks?.length)) return [];
    return [[t("Standardspår"), (
      <StandardTracks
        key={JSON.stringify([place.id, place.code, place.tracks?.map(t => t.name), types])}
        place={place} types={types} rules={rules}
        change={admin ? next => edit({
          kind: "default_tracks", id: place.id, placeCode: place.code, before, after: defaultsText(next),
        }) : undefined}
      />
    ), "standard"]];
  };
  const destinations = ({place, track}: TrackRow) =>
    goalsOf(value("destinations", trackKey(place.id, track.name), (track.destinations ?? []).join(",")));
  const goalNames = (row: TrackRow) => destinations(row).map(placeName).join(", ") || "–";
  const goalPicker = (row: TrackRow) => {
    if (!admin || places.length < 2) return goalNames(row);
    const goals = destinations(row);
    return (
      <div className="rangeringsmal" role="group" aria-label={t("Rangeringsmål")}>
        <span className="liten">{t("{goals} av {v} valda", { goals: goals.length, v: places.length - 1 })}</span>
        {places.filter(p => p.id !== row.place.id).map(p => (
          <label key={p.id}>
            <input type="checkbox" checked={goals.includes(p.id)} onChange={event => {
              const next = event.target.checked ? [...goals, p.id] : goals.filter(id => id !== p.id);
              edit({kind:"destinations", id:trackKey(row.place.id, row.track.name), before:goals.join(","), after:next.join(",")});
            }} />
            <span>{p.name}</span>
          </label>
        ))}
      </div>
    );
  };
  const trainLabel = (id: string) => {
    const train = trains.find((item) => item.id === id);
    return train ? trainName(train) : id;
  };
  const trainCalls = (id: string) => trains.find((train) => train.id === id)?.calls ?? [];
  const editableLegs = uniqueLegs(pkg);
  const vehicleText = (duty: Duty) => (duty.legs ?? []).flatMap(leg =>
    vehicleFields.map(kind => value(kind, legKey(duty, leg), leg[kind] ?? null))
  ).filter(Boolean).join(" · ") || "–";
  const vehicles = (duty: Duty) => (
    <div className="uppdragsfordon">
      {admin && !!duty.legs?.length && <p className="liten">{t("Uppgifterna syns för alla som kan läsa träffpaketet. Ange bara det som behövs för körningen. Lämna ägarnamn och andra personuppgifter utanför.")}</p>}
      {(duty.legs ?? []).map((leg, index) => {
        const id = legKey(duty, leg);
        const calls = trainCalls(leg.train);
        const stopName = (call: string) => placeName(calls.find(c => c.id === call)?.place ?? call);
        const canEdit = admin && editableLegs.has(id);
        return (
          <fieldset key={id + "/" + index}>
            <legend>{t("Del {v} · {trainLabel}", { v: index + 1, trainLabel: trainLabel(leg.train) })}</legend>
            <p>{stopName(leg.from_call)} – {stopName(leg.to_call)}</p>
            {admin && !canEdit && <p className="liten">{t("Samma del finns flera gånger. Kontrollera underlaget innan du anger fordon.")}</p>}
            {vehicleFields.map(kind => {
              const shown = value(kind, id, leg[kind] ?? null);
              const address = kind === "dcc_address";
              if (!canEdit) return <div key={kind}>{editLabels[kind]} <b>{shown ?? "–"}</b></div>;
              return (
                <label key={kind}>{editLabels[kind]}
                  <input key={shown ?? ""} defaultValue={shown ?? ""} autoComplete="off"
                    inputMode={address ? "numeric" : "text"} maxLength={address ? undefined : 120}
                    aria-invalid={address && badAddress(shown)}
                    onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
                    onBlur={event => edit({kind, id, before: shown, after: event.currentTarget.value.trim() || null})}
                  />
                </label>
              );
            })}
          </fieldset>
        );
      })}
      {!duty.legs?.length && t("Inga delar i köruppdraget.")}
    </div>
  );
  const via = (section: Section) => {
    const names = (section.parts ?? []).slice(0, -1).map((part) => placeName(part.to_place));
    return names.length ? `via ${names.join(", ")}` : "–";
  };
  const refName = (id: string) => {
    const place = places.find((item) => item.id === id);
    if (place) return place.name;
    const train = trains.find((item) => item.id === id);
    return train ? trainName(train) : id;
  };
  const base = MODES[draft.meet.clearance_mode] ?? draft.meet.clearance_mode;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  // The phone field opens on the chosen row; the others read as text (as in the sketch).
  const phoneCell = (place: Place) => {
    const shown = value("place", place.id, place.phone ?? null);
    if (!admin || selectedRef !== `place:${place.id}`) return shown ?? "–";
    return (
      <input
        key={shown ?? ""}
        className="cell"
        defaultValue={shown ?? ""}
        inputMode="tel"
        maxLength={40}
        aria-label={t("Telefon {name}", { name: place.name })}
        placeholder="–"
        onClick={stop}
        onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
        onBlur={(event) => {
          const next = event.currentTarget.value.trim() || null;
          if (next !== shown) edit({ kind: "place", id: place.id, before: shown, after: next });
        }}
      />
    );
  };
  // Kopplad (PLAN-05): a station's outside among the sources, coupled to the place in advance.
  const stations = draft.stations ?? [];
  const stationName = (id: string | null) => (id ? (stations.find((s) => s.outside.station_id === id)?.outside.name ?? id) : null);
  // A published coupling can pin an older outside than the latest imported one.
  // Follow the same section number in Data and Bana (PLAN-31). Switching
  // stations locally must not lend the old exit map to the new station.
  const stationIsChanging = (place: Place) => {
    const owner = place.part_of ?? place.id;
    const saved = place.station?.station_id ?? null;
    return value("station", owner, saved) !== saved;
  };
  const sectionExits = (section: Section) =>
    [section.place_a, section.place_b].flatMap(id => {
      const place = places.find(p => p.id === id);
      if (!place || stationIsChanging(place)) return [];
      const exit = mappedExit(place.station, section);
      return exit ? [place.name + " · " + (exit.name || exit.id)] : [];
    }).join(" · ") || "–";
  const stationDetails = (place: Place): DetailRow[] => {
    if (place.part_of && stationIsChanging(place)) return [[t("Kopplad"), t("Stationens koppling ändras när du sparar")]];
    const pinned = place.station;
    const id = value("station", place.id, pinned?.station_id ?? null);
    if (!id) return pinned ? [[t("Kopplad"), t("Kopplas loss när du sparar")]] : [];
    const current = pinned?.station_id === id ? pinned : null;
    const station = current ?? stations.find(s => s.outside.station_id === id);
    if (!station) return [[t("Kopplad"), t("Stationens utsida saknas")]];
    const outside = station.outside;
    const side = (value: string) => value === "left" ? t("Vänster") : t("Höger");
    const exits = outside.exits.map(exit => {
      const connected = Object.entries(current?.exit_map ?? {})
        .filter(([, mapped]) => mapped === exit.id)
        .map(([id]) => sections.find(section => section.id === id))
        .filter((section): section is Section => !!section)
        .map(section => sectionLabel(section) || placeName(section.place_a) + "–" + placeName(section.place_b));
      return <div key={exit.id}>{exit.name ?? exit.id} · {side(exit.side)}{connected.length ? <> <span className="kopplad-stracka">→ {connected.join(", ")}</span></> : null}</div>;
    });
    const sides = (outside.sides ?? []).map(item => side(item.side) + " " + item.label);
    return [
      [t("Stationens utsida"), outside.name + " · v" + station.version + (current ? "" : t(" · osparat val")), t("utsida forst")],
      [t("Stationsspår"), outside.tracks.map(track => <span key={track.id} className="sparnamn">{track.label}</span>), "utsida"],
      [t("Utfarter"), exits, "utsida"],
      [t("Sidor"), sides.join(" · ") || "–", t("utsida sist")],
    ];
  };
  const stationCell = (place: Place) => {
    const shown = value("station", place.id, place.station?.station_id ?? null);
    // A part follows its station's coupling (PLAN-34): it is coupled with the station, not here.
    if (place.part_of && stationIsChanging(place)) return <span>{t("Koppling ändras")}</span>;
    if (place.part_of) return <span>{t("{v} · del", { v: stationName(place.station?.station_id ?? null) ?? "–" })}</span>;
    const pinned = shown && place.station?.station_id === shown ? place.station : null;
    if (!admin || !stations.length || selectedRef !== `place:${place.id}`) return shown ? <span>{pinned?.outside.name ?? stationName(shown)}</span> : <span className="svag">–</span>;
    return (
      <select
        className="cell"
        value={shown ?? ""}
        aria-label={t("Station för {name}", { name: place.name })}
        onClick={stop}
        onChange={(event) => {
          const next = event.currentTarget.value || null;
          if (next !== shown) edit({ kind: "station", id: place.id, before: shown, after: next });
        }}
      >
        <option value="">–</option>
        {stations.map((s) => {
          const entry = pinned?.station_id === s.outside.station_id ? pinned : s;
          return <option key={s.outside.station_id} value={s.outside.station_id}>{`${entry.outside.name} · version ${entry.version}`}</option>;
        })}
      </select>
    );
  };
  const tracksCell = (section: Section) => {
    const shown = value("tracks", section.id, section.tracks) ?? section.tracks;
    if (!admin) return TRACKS[shown] ?? shown;
    return (
      <select className="cell" aria-label={t("Spår")} value={shown} onClick={stop} onChange={(event) => edit({ kind: "tracks", id: section.id, before: shown, after: event.target.value })}>
        {Object.entries(TRACKS).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    );
  };
  const modeCell = (section: Section) => {
    const shown = value("section", section.id, section.clearance_mode ?? null);
    if (!admin) return shown ? MODES[shown] : t("{base} (träffens)", { base });
    return (
      <select className="cell" aria-label={t("Klareringsläge")} value={shown ?? ""} onClick={stop} onChange={(event) => edit({ kind: "section", id: section.id, before: shown, after: event.target.value || null })}>
        <option value="">{t("{base} (träffens)", { base })}</option>
        {Object.entries(MODES).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    );
  };

  // Rutnätet (PLAN-01): the chosen row's fields open; the others read as text.
  const open = (ref: string) => admin && selectedRef === ref;
  const textCell = (kind: Edit["kind"], id: string, ref: string, shown: string | null, label: string, time = false) => {
    if (!open(ref)) return shown ?? (time ? "" : "–");
    return (
      <input
        key={shown ?? ""}
        className="cell"
        defaultValue={shown ?? ""}
        size={time ? 5 : kind === "note" ? 24 : 7}
        maxLength={time ? 5 : 200}
        inputMode={time ? "numeric" : undefined}
        placeholder={time ? t("TT:MM") : "–"}
        aria-label={label}
        onClick={stop}
        onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
        onBlur={(event) => {
          const typed = event.currentTarget.value.trim();
          const next = typed ? (time ? clockValue(typed) : typed) : null;
          if (next !== shown) edit({ kind, id, before: shown, after: next });
        }}
      />
    );
  };
  const trackCell = (row: { train: Train; call: Call }) => {
    const shown = row.call.track ?? null;
    const known = places.find((place) => place.id === row.call.place)?.tracks ?? [];
    if (!open(`call:${row.call.id}`) || !known.length) return textCell("track", row.call.id, `call:${row.call.id}`, shown, t("Spår, tåg {trainName} i {placeName}", { trainName: trainName(row.train), placeName: placeName(row.call.place) }));
    return (
      <select className="cell" aria-label={t("Spår, tåg {trainName} i {placeName}", { trainName: trainName(row.train), placeName: placeName(row.call.place) })} value={shown ?? ""} onClick={stop} onChange={(event) => edit({ kind: "track", id: row.call.id, before: shown, after: event.target.value || null })}>
        <option value="">–</option>
        {known.map((track) => (
          <option key={track.name} value={track.name}>
            {track.name}
          </option>
        ))}
      </select>
    );
  };
  const daysCell = (train: Train) => {
    if (!open(`train:${train.id}`)) return days(train.days);
    const shown = train.days.join(",");
    return (
      <span className="dagar" role="group" aria-label={t("Trafikdagar, tåg {trainName}", { trainName: trainName(train) })} onClick={stop}>
        {weekLabels().map(([day, name]) => {
          const on = train.days.includes(day);
          const next = weekLabels().map(([key]) => key).filter((key) => (key === day ? !on : train.days.includes(key)));
          return (
            <button key={day} type="button" aria-pressed={on} disabled={on && next.length === 0} onClick={() => edit({ kind: "days", id: train.id, before: shown, after: next.join(",") })}>
              {name}
            </button>
          );
        })}
      </span>
    );
  };

  const calls = trains.flatMap((train) => train.calls.map((call, index) => ({ train, call, index })));
  const visits = new Map<string, number>();
  for (const { call } of calls) visits.set(call.place, (visits.get(call.place) ?? 0) + 1);
  type CallRow = { train: Train; call: Call; index: number };
  const offsets = new Map(trains.flatMap(train => [...callDays(train)]));
  type TimeField = "arrival" | "departure";
  const timeText = (call: Call | undefined, field: TimeField, empty = "") => {
    const time = call?.[field];
    if (!time) return empty;
    const day = offsets.get(call)?.[field];
    return day ? `${time} +${day}` : time;
  };
  const timeCell = ({ call, train }: CallRow, field: TimeField) => {
    const ref = `call:${call.id}`;
    if (!open(ref)) return timeText(call, field);
    const day = offsets.get(call)?.[field];
    const label = t("{v}, tåg {trainName} i {placeName}", { v: editLabels[field], trainName: trainName(train), placeName: placeName(call.place) });
    const input = textCell(field, call.id, ref, call[field] ?? null, day ? t("{label}, dygn +{day}", { label, day }) : label, true);
    return day ? <span className="tid-dygn">{input} +{day}</span> : input;
  };
  // Keep the selected question visible when another planner's answer arrives (H81).
  const questions = byCause((draft.questions ?? []).filter(question =>
    question.answer === null || selectedRef === `finding:${question.id}`
  ));
  type CheckRow = { id: string; severity: string; message: string; refs: string[]; question?: Question };
  const SEVERITY: Record<string, string> = { conflict: t("Konflikt"), observation: t("Iakttagelse"), question: t("Fråga"), answered: t("Besvarad") };

  return [
    block<Train>({
      key: "trains",
      label: t("Tåg"),
      chosen: t("Valt tåg"),
      text: t("planens tåg, med trafikdagar och första och sista besök"),
      rows: trains,
      ref: (train) => `train:${train.id}`,
      places: (train) => train.calls.map((call) => call.place),
      columns: [
        { name: t("Tåg"), text: trainName, cell: (train) => (open(`train:${train.id}`) ? textCell("number", train.id, `train:${train.id}`, train.number, t("Tågnummer, tåg {trainName}", { trainName: trainName(train) })) : <b>{trainName(train)}</b>) },
        { name: t("Bolag"), text: (train) => train.operator ?? "–" },
        { name: t("Dagar"), text: (train) => days(train.days), cell: daysCell },
        { name: t("Från"), text: (train) => placeName(train.calls[0]?.place ?? "") },
        { name: t("Avg"), text: (train) => timeText(train.calls[0], "departure", "–") },
        { name: t("Till"), text: (train) => placeName(train.calls.at(-1)?.place ?? "") },
        { name: t("Ank"), text: (train) => timeText(train.calls.at(-1), "arrival", "–") },
        { name: t("Besök"), cls: "tal", text: (train) => String(train.calls.length) },
        { name: t("Anmärkning"), text: (train) => train.note ?? "", cell: (train) => (open(`train:${train.id}`) ? textCell("note", train.id, `train:${train.id}`, train.note ?? null, t("Anmärkning, tåg {trainName}", { trainName: trainName(train) })) : <span className="liten">{train.note ?? ""}</span>) },
      ],
      title: trainName,
      detail: (train) => [
        [t("Bolag"), train.operator ?? "–"],
        [t("Dagar"), days(train.days)],
        [t("Anmärkning"), train.note ?? "–"],
        [t("Isärhållning"), train.service_key ?? "–"],
        [
          t("Väg"),
          train.calls
            .filter((call) => call.stops !== false)
            .map((call) => placeName(call.place))
            .join(" – "),
        ],
      ],
    }),
    block<CallRow>({
      key: "calls",
      label: t("Tågbesök"),
      chosen: t("Valt tågbesök"),
      text: t("varje tågs besök i tur och ordning"),
      rows: calls,
      ref: (row) => `call:${row.call.id}`,
      places: (row) => [row.call.place],
      columns: [
        { name: t("Tåg"), text: (row) => trainName(row.train), cell: (row) => <b>{trainName(row.train)}</b> },
        { name: t("Driftplats"), text: (row) => placeName(row.call.place) },
        { name: t("Spår"), text: (row) => row.call.track ?? "–", cell: trackCell },
        { name: t("Ank"), text: row => timeText(row.call, "arrival"), cell: row => timeCell(row, "arrival") },
        { name: t("Avg"), text: row => timeText(row.call, "departure"), cell: row => timeCell(row, "departure") },
        { name: t("Sort"), text: (row) => callKind(row.train, row.call, row.index) },
        { name: t("Anmärkning"), text: (row) => row.call.note ?? "", cell: (row) => <span className="liten">{row.call.note ?? ""}</span> },
      ],
      title: (row) => `${trainName(row.train)} · ${placeName(row.call.place)}`,
      detail: (row) => [
        [t("Tåg"), trainName(row.train)],
        [t("Spår"), row.call.track ?? "–"],
        [t("Ankomst"), timeText(row.call, "arrival", "–")],
        [t("Avgång"), timeText(row.call, "departure", "–")],
        [t("Sort"), callKind(row.train, row.call, row.index)],
        [t("Anmärkning"), row.call.note ?? "–"],
      ],
      // Use neighbouring visits, even if this train returns to the same place.
      more: ({ train, call, index }) => [
        [t("Trafikdagar"), days(train.days) || "–"],
        [t("Från"), namedPlace(train.calls[index - 1]?.place)],
        [t("Till"), namedPlace(train.calls[index + 1]?.place)],
        [t("Sorttid"), timeText(call, call.arrival ? "arrival" : "departure", "–")],
      ],
    }),
    block<Place>({
      key: "places",
      label: t("Driftplatser"),
      chosen: t("Vald driftplats"),
      text: t("planens platser; ett ställverk eller en handbox kopplas när den ansluter"),
      rows: byStation(places),
      ref: (place) => `place:${place.id}`,
      places: (place) => [place.id],
      columns: [
        { name: t("Kod"), text: (place) => place.code, cell: (place) => <span className="kod">{place.code}</span> },
        {
          name: t("Driftplats"),
          text: (place) => [place.name, partOf(place, placeName)].filter(Boolean).join(" · "),
          cell: (place) => (
            <span>
              {place.name}
              {place.part_of && <span className="del-av liten block">{partOf(place, placeName)}</span>}
            </span>
          ),
        },
        {
          name: t("Platstyp"),
          text: (place) => KINDS[place.kind] ?? place.kind,
          cell: (place) => (
            <span>
              {KINDS[place.kind] ?? place.kind}
              {remoteFrom(pkg, place, placeName) && <span className="liten block">{t("från {remoteFrom}", { remoteFrom: remoteFrom(pkg, place, placeName) ?? "" })}</span>}
            </span>
          ),
        },
        { name: t("Telefon"), cls: "telefon", text: (place) => value("place", place.id, place.phone ?? null) ?? "–", cell: phoneCell },
        { name: t("Kopplad"), text: (place) => stationName(value("station", place.id, place.station?.station_id ?? null)) ?? "–", cell: stationCell },
        { name: t("Spår"), cls: "tal", text: (place) => String((place.tracks ?? []).length) },
      ],
      title: (place) => `${place.code} · ${place.name}`,
      detail: (place) => [
        [t("Platstyp"), (KINDS[place.kind] ?? place.kind) + (remoteFrom(pkg, place, placeName) ? t(", från {remoteFrom}", { remoteFrom: remoteFrom(pkg, place, placeName) ?? "" }) : "")],
        ...(place.part_of ? ([[t("Del av"), t("{placeName}, egen driftplats som bemannas för sig", { placeName: placeName(place.part_of) })]] as [string, ReactNode][]) : []),
        [
          t("Telefon"),
          <>
            <strong>{value("place", place.id, place.phone ?? null) ?? "–"}</strong>
            <span className="liten block">{t("Träffens leknummer. Under körningen kan trafikledaren ändra det i Inställningar.")}</span>
          </>,
        ],
        [
          t("Spår"),
          (place.tracks ?? [])
            .map((track) => track.name)
            .join(" ") || "–",
        ],
        ...stationDetails(place),
        ...standard(place),
        [t("Instruktioner"), Object.values((place.instructions ?? {}) as Record<string, string>)[0] ?? "–"],
      ],
      more: place => {
        const fields: [string, string][] = [[t("Tågbesök"), number(visits.get(place.id) ?? 0)]];
        if (place.aliases?.length) fields.push(["Alias", place.aliases.join(", ")]);
        return fields;
      },
    }),
    block<TrackRow>({
      key: "tracks",
      label: t("Spår"),
      chosen: t("Valt spår"),
      text: t("driftplatsernas spår i tidtabellen"),
      rows: places.flatMap((place) => (place.tracks ?? []).map((track) => ({ place, track }))),
      ref: (row) => `place:${row.place.id}`,
      subKey: (row) => row.track.name,
      places: (row) => [row.place.id],
      columns: [
        { name: t("Driftplats"), text: (row) => row.place.name },
        { name: t("Spår"), text: (row) => row.track.name, cell: (row) => <b>{row.track.name}</b> },
        { name: t("Ordning"), cls: "tal", text: (row) => String((row.track.sort_order ?? 0) + 1) },
        { name: t("Rangeringsmål"), text: goalNames },
      ],
      more: ({ place }) => place.part_of ? [[t("Del av"), namedPlace(place.part_of)]] : [],
      title: (row) => t("{name} · spår {name2}", { name: row.place.name, name2: row.track.name }),
      detail: (row) => [
        [t("Driftplats"), row.place.name],
        [t("Spår"), row.track.name],
        [t("Rangeringsmål"), goalPicker(row)],
      ],
    }),
    block<Section>({
      key: "sections",
      label: t("Sträckor"),
      chosen: t("Vald sträcka"),
      text: t("klareringssträckor mellan driftplatser"),
      rows: sections,
      ref: (section) => `section:${section.id}`,
      places: (section) => [section.place_a, section.place_b, ...(section.parts ?? []).map((part) => part.to_place)],
      columns: [
        { name: t("Sträcka"), cls: t("kod stracka"), text: section => sectionLabel(section) || "–" },
        { name: t("Från"), text: (section) => placeName(section.place_a) },
        { name: t("Till"), text: (section) => placeName(section.place_b) },
        { name: t("Delsträckor"), text: via },
        { name: t("Spår"), text: (section) => TRACKS[value("tracks", section.id, section.tracks) ?? section.tracks] ?? "", cell: tracksCell },
        {
          name: t("Klarering"),
          text: (section) => {
            const shown = value("section", section.id, section.clearance_mode ?? null);
            return shown ? (MODES[shown] ?? shown) : t("{base} (träffens)", { base });
          },
          cell: modeCell,
        },
        { name: t("Utfarter"), cls: "utfarter", text: sectionExits },
      ],
      more: section => [[t("Från"), namedPlace(section.place_a)], [t("Till"), namedPlace(section.place_b)]],
      title: (section) => [sectionLabel(section), placeName(section.place_a) + " – " + placeName(section.place_b)].filter(Boolean).join(" · "),
      detail: (section) => [
        [t("Utfarter"), sectionExits(section)],
        [t("Spår"), TRACKS[value("tracks", section.id, section.tracks) ?? section.tracks] ?? "–"],
        [
          t("Delsträckor"),
          (section.parts ?? [])
            .map((part) => `${placeName(part.from_place)} – ${placeName(part.to_place)}`)
            .join(" · ") || "–",
        ],
        [
          t("Driftplatser emellan"),
          (section.parts ?? [])
            .slice(0, -1)
            .map((part) => placeName(part.to_place))
            .join(", ") || "–",
        ],
      ],
    }),
    // Fjärrområden (PLAN-33, FR49): driftplatser in a row, planned to be remote-controlled together.
    block<RemoteArea>({
      key: "remote_areas",
      label: t("Fjärrområden"),
      chosen: t("Valt fjärrområde"),
      text: t("driftplatser som är tänkta att fjärrstyras tillsammans"),
      rows: pkg.remote_areas ?? [],
      ref: (area) => `remote_area:${area.id}`,
      places: (area) => area.places,
      columns: [
        { name: t("Namn"), text: (area) => area.name, cell: (area) => <b>{area.name}</b> },
        { name: t("Driftplatser"), text: (area) => areaPlaces(area, placeName) },
        { name: t("Antal"), cls: "tal", text: (area) => String(area.places.length) },
      ],
      title: (area) => t("Fjärrområdet {name}", { name: area.name }),
      detail: (area) => [
        [t("Driftplatser"), areaPlaces(area, placeName)],
        [t("Förval"), t("Driftplatserna är tänkta att fjärrstyras härifrån, av ett fjärrställverk. På träffen lämnar varje station över själv, och driftformen avgör.")],
      ],
    }),
    block<{ section: Section; part: Part }>({
      key: "parts",
      label: t("Delsträckor"),
      chosen: t("Vald delsträcka"),
      text: t("de fysiska bitarna mellan platserna"),
      rows: sections.flatMap((section) => (section.parts ?? []).map((part) => ({ section, part }))),
      ref: (row) => `part:${row.part.id}`,
      places: (row) => [row.part.from_place, row.part.to_place],
      columns: [
        { name: t("Från"), text: (row) => placeName(row.part.from_place) },
        { name: t("Till"), text: (row) => placeName(row.part.to_place) },
        { name: t("Sträcka"), text: (row) => `${placeName(row.section.place_a)} – ${placeName(row.section.place_b)}` },
      ],
      title: (row) => `${placeName(row.part.from_place)} – ${placeName(row.part.to_place)}`,
      detail: (row) => [[t("Sträcka"), `${placeName(row.section.place_a)} – ${placeName(row.section.place_b)}`]],
    }),
    block<Duty>({
      key: "duties",
      label: t("Köruppdrag"),
      chosen: t("Valt köruppdrag"),
      text: t("förarnas uppdrag, tåg för tåg"),
      rows: pkg.duties ?? [],
      ref: (duty) => `duty:${duty.id}`,
      places: (duty) => (duty.legs ?? []).flatMap((leg) => trainCalls(leg.train).map((call) => call.place)),
      columns: [
        { name: t("Uppdrag"), text: (duty) => duty.name, cell: (duty) => <b>{duty.name}</b> },
        { name: t("Tåg"), text: (duty) => (duty.legs ?? []).map((leg) => trainLabel(leg.train)).join(", ") },
        { name: t("Delar"), cls: "tal", text: (duty) => String((duty.legs ?? []).length) },
        { name: t("Fordon"), text: vehicleText },
      ],
      title: (duty) => t("Köruppdrag {name}", { name: duty.name }),
      detail: (duty) => [[t("Fordon per del"), vehicles(duty)]],
    }),
    block<Turn>({
      key: "turns",
      label: t("Omlopp"),
      chosen: t("Valt omlopp"),
      text: t("fordonens omlopp"),
      rows: pkg.turns ?? [],
      ref: (turn) => `turn:${turn.id}`,
      places: (turn) => (turn.trains ?? []).flatMap((id) => trainCalls(id).map((call) => call.place)),
      columns: [
        { name: t("Omlopp"), text: (turn) => turn.name, cell: (turn) => <b>{turn.name}</b> },
        { name: t("Tåg"), text: (turn) => (turn.trains ?? []).map(trainLabel).join(", ") },
      ],
      title: (turn) => t("Omlopp {name}", { name: turn.name }),
      detail: (turn) => [[t("Tåg"), (turn.trains ?? []).map(trainLabel).join(", ")]],
    }),
    block<Shunting>({
      key: "shunting",
      label: t("Växling"),
      chosen: t("Vald växling"),
      text: t("växlingsuppdrag på driftplatserna"),
      rows: pkg.shunting ?? [],
      ref: (task) => `shunting:${task.id}`,
      places: (task) => [task.place],
      columns: [
        { name: t("Driftplats"), text: (task) => placeName(task.place) },
        { name: t("Uppdrag"), text: (task) => task.name, cell: (task) => <b>{task.name}</b> },
        { name: t("Tid"), text: (task) => task.time ?? "–" },
        { name: t("Beskrivning"), text: (task) => task.description ?? "" },
      ],
      title: (task) => t("Växling {name}", { name: task.name }),
      detail: (task) => [
        [t("Driftplats"), placeName(task.place)],
        [t("Beskrivning"), task.description ?? "–"],
      ],
    }),
    block<TrainTypeRule>({
      key: "types",
      label: t("Tågslag"),
      chosen: t("Valt tågslag"),
      text: t("regelboken: tågslagen och förkortningarna"),
      rows: draft.rulebook?.train_types ?? [],
      ref: (rule) => `train_type:${rule.code}`,
      places: () => [],
      columns: [
        { name: t("Förkortning"), text: (rule) => rule.code, cell: (rule) => <span className="kod">{rule.code}</span> },
        { name: t("Tågslag i underlaget"), text: (rule) => (rule.names ?? []).join(", ") || "–" },
        { name: t("Kör"), text: (rule) => (rule.content ? (CONTENT[rule.content] ?? rule.content) : t("Okänt")), cell: (rule) => (rule.content ? CONTENT[rule.content] : <span className="osaker">{t("Okänt")}</span>) },
      ],
      title: (rule) => t("Tågslaget {code}", { code: rule.code }),
      detail: (rule) => [
        [t("Namn"), (rule.names ?? []).join(", ") || "–"],
        [t("Kör"), rule.content ? (CONTENT[rule.content] ?? rule.content) : t("Okänt")],
      ],
    }),
    block<Source>({
      key: "sources",
      label: t("Underlag"),
      chosen: t("Valt underlag"),
      text: t("filerna träffen bygger på, som de kom"),
      rows: draft.sources ?? [],
      ref: (source) => `source:${source.id}`,
      places: () => [],
      columns: [
        { name: t("Fil"), cls: "kallfil", text: (source) => source.filename, cell: (source) => (admin ? <a href={planning.sourceFile(meet, source.id)}>{source.filename}</a> : source.filename) },
        {
          name: t("Slag"),
          text: ({ kind }) => {
            const { tag, name } = sourceType(kind);
            return `${tag} ${name}`;
          },
          cell: ({ kind }) => {
            const { tag, name } = sourceType(kind);
            return <span className={kind === "station_outside" ? "kalla station" : "kalla"} title={name}>{tag}</span>;
          },
        },
        { name: t("Nivå"), text: (source) => levelText(source.level), cell: (source) => <span className="niva">{levelText(source.level)}</span> },
        { name: t("Storlek"), cls: "tal", text: sourceSize },
        { name: t("Läst"), text: (source) => when(source.added) },
      ],
      title: (source) => source.filename,
      detail: (source) => {
        // Match the same visits as the source filter, once per call even when
        // the file occurs in several fields. A report can belong to another file.
        const count = calls.filter(({ call }) => context.facts.sources(`call:${call.id}`).has(source.id)).length;
        const checks = source.kind === "station_lists" && draft.sources?.some(s => s.kind === "planning_json")
          ? draft.report?.verdicts ?? [] : [];
        const agreed = checks.reduce((total, check) => total + check.agreeing, 0);
        const rows = checks.reduce((total, check) => total + check.rows, 0);
        const file: DetailRow[] = [
          [t("Slag"), sourceType(source.kind).name],
          [t("Nivå"), levelText(source.level)],
          [t("Storlek"), sourceSize(source)],
          [t("Läst"), when(source.added)],
          [t("Läge"), checks.length ? t("Jämförd med planeringsfilen") : t("Inlagd i utkastet")],
        ];
        if (source.pages_read != null) {
          const pdf = source.filename.toLowerCase().endsWith(".zip");
          file.push([pdf ? t("Lästa PDF-sidor") : t("Lästa sidor"), number(source.pages_read)]);
        }
        if (checks.length) file.push([t("Jämförelse"), t("{number} av {number2} rader stämmer.", { number: number(agreed), number2: number(rows) })]);
        file.push([t("Tågbesök"), count ?
          <button type="button" className="lank" onClick={() => context.showVisits(source.id)}>
            {t("Visa {number} tågbesök", { number: number(count) })}
          </button> : t("Inga med filen som källa")]);
        // A check against an existing plan can leave that plan's report in the draft.
        const report = draft.report;
        if (!report?.source || report.source !== source.id) return [...file, [t("Gav"), gave(draft, context.facts, source.id) ??
          (source.kind === "station_outside" ? t("Inget än. Koppla stationen till en driftplats.") : t("Inget eget i utkastet"))]];
        return [
          ...file,
          [t("Gav"), reportSummary(report)],
          [
            t("Reglerna"),
            (report.notes ?? []).length ? (
              <ul className="punkter">
                {(report.notes ?? []).map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            ) : (
              t("Inget särskilt.")
            ),
          ],
          [
            t("Lästes inte"),
            <ul className="punkter">
              {(report.left_out ?? []).map((note) => (
                <li key={note}>{note}</li>
              ))}
              <li>{t("Deltagare, fordonsbidrag och ägare är personuppgifter och läses aldrig.")}</li>
            </ul>,
          ],
        ];
      },
    }),
    block<CheckRow>({
      key: "check",
      label: t("Kontroll"),
      chosen: t("Valt fynd"),
      text: t("trafikkontrollens fynd; de stoppar inte publiceringen"),
      rows: [
        ...findings.map((finding) => ({ id: finding.id, severity: finding.severity, message: finding.message, refs: finding.refs ?? [] })),
        ...questions.map((question) => ({ id: question.id, severity: question.answer === null ? "question" : "answered", message: question.message, refs: questionPlaces(question, pkg), question })),
      ],
      ref: (row) => `finding:${row.id}`,
      places: (row) => row.refs,
      group: (row) => (questions.length ? (row.question ? causeText(row.question.cause) : t("Trafikkontrollen")) : null),
      columns: [
        { name: t("Fynd"), text: (row) => SEVERITY[row.severity] ?? row.severity, cell: (row) => <span className={`pill ${row.severity}`}>{SEVERITY[row.severity]}</span> },
        { name: "", text: (row) => row.message },
      ],
      title: (row) => SEVERITY[row.severity] ?? row.severity,
      detail: (row) => [
        [t("Fynd"), row.message],
        [t("Gäller"), row.refs.map(refName).join(", ") || "–"],
      ],
    }),
  ];
}

export type DataProps = {
  onPending?: (pending: boolean) => void;
  onUnavailable?: () => void;
  admin: boolean;
  meet: string;
  draft: Draft | null;
  findings: Finding[] | null;
  versions: Version[] | null;
  /** For tests: the blocks shown from the start. */
  initialBlocks?: string[];
  /** Visa i rutnätet: the search Data opens with. */
  initialSearch?: string;
  initialFinding?: FindingFilter;
  lineVisits?: Check["line_visits"];
  onDraft?: (draft: Draft) => void;
  onTell?: (text: string, good?: boolean) => void;
  onFail?: (error: unknown) => void;
};

export function DataPage({ admin, onPending, onUnavailable, meet, draft, findings: result, lineVisits, versions, initialBlocks, initialSearch, initialFinding, onDraft, onTell, onFail }: DataProps) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(initialBlocks ?? ["places", "sections"]));
  const [filters, setFilters] = useState<Filters>({ ...NO_FILTERS, search: initialSearch ?? "", finding: initialFinding });
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [selection, setSelected] = useState<{ block: string; ref: string; subKey: string | undefined } | null>(null);
  const [pending, setPending] = useState<Edit[]>([]);
  const [undone, setUndone] = useState<Edit[]>([]);
  const [drawer, setDrawer] = useState(false);
  const [reviewSource, setReviewSource] = useState<{ revision: number; pending?: Source } | null>(null);
  const [savedRevision, setSavedRevision] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const findings = result ?? [];
  const waiting = result === null;
  // Only a current check can select the visits linked from Graf. A train
  // number in a free-text search can match other trains or even a phone.
  const linked = useMemo(() => {
    const filter = filters.finding;
    if (!filter || !result || !draft?.package || String(draft.revision) !== filter.revision) return null;
    const match = result.filter(f => f.id === filter.id);
    if (match.length !== 1) return null;
    const mark = marksOf(draft.package, match, lineVisits)[0];
    if (!mark?.visits?.length) return null;
    return { message: mark.message, section: !!mark.section, refs: new Set(mark.visits.map(id => "call:" + id)) };
  }, [filters.finding, result, draft, lineVisits]);
  useLayoutEffect(() => {
    if (!filters.finding || waiting || document.activeElement !== document.body) return;
    const heading = document.getElementById("graph-visits");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  }, [filters.finding, waiting]);
  // A fresh draft may also arrive when the planner retries the traffic
  // check. Keep edits, including ones entered while the request was in flight.
  useLayoutEffect(() => {
    if (!draft) return;
    const mark = markMissing(draft);
    setPending(list => list.length ? mark(list) : list);
    setUndone(list => list.length ? mark(list) : list);
  }, [draft]);

  const reviews = useMemo(() => draft && admin ? changedFields(draft, pending) : [], [draft, pending, admin]);
  const reviewKey = reviews.length ? JSON.stringify([draft?.revision, ...reviews.map(r => fieldKey(r.first))]) : "";
  useLayoutEffect(() => {
    if (!reviewKey) return;
    const heading = document.getElementById("changed-heading");
    heading?.focus({ preventScroll: true });
    document.querySelector("#changed-fields fieldset")?.scrollIntoView({ block: "center" });
  }, [reviewKey]);

  const chooseValue = ({ first, current }: Review, mine: boolean) => {
    if (saving) return;
    if (mine) {
      // Keep undo history. The next save must still match this revision.
      setPending(list => list.map(edit => edit === first ? { ...edit, before: current.value } : edit));
    } else {
      const other = (edit: Edit) => fieldKey(edit) !== fieldKey(first);
      setPending(list => list.filter(other));
      setUndone(list => list.filter(other));
    }
    if (reviews.length === 1) {
      requestAnimationFrame(() => {
        const next = document.querySelector<HTMLElement>("#data #save:enabled") ?? document.getElementById("row-count");
        next?.focus();
      });
    }
  };

  // The refreshed draft can be rendered later than the failed request.
  // Wait for the notice to be in the actual page before returning focus.
  const compareAgain = reviewSource !== null && reviewSource.revision === draft?.revision && admin;
  useLayoutEffect(() => {
    if (!compareAgain) return;
    const target = reviewSource.pending ? "#source-review" : "#add-source, #add-first";
    document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
    document.getElementById("source-review")?.scrollIntoView({ block: "center" });
  }, [compareAgain, reviewSource]);

  // A change of home must not silently unmount an unsaved grid.
  const dirty = pending.length > 0;
  const pendingFields = new Set(pending.map(fieldKey)).size;
  useLayoutEffect(() => {
    onPending?.(dirty);
    return () => onPending?.(false);
  }, [dirty, onPending]);

  // Unsaved changes are not lost by mistake: the browser asks before leaving.
  useEffect(() => {
    if (!pending.length) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [pending.length]);

  const facts = useMemo(() => new Facts(draft?.facts ?? [], draft?.package), [draft]);
  const edit = (change: Edit) => {
    if (change.before === change.after) return;
    setPending((list) => [...list, change]);
    setUndone([]);
  };

  if (!draft) return <p className="liten">{t("Hämtar träffen …")}</p>;
  const latest = versions?.at(-1);
  const badge = latest ? t("Utkast · bygger på version {number}", { number: latest.number }) : t("Utkast");
  const heading = (
    <div className="sidrubrik">
      <div>
        <p className="overrubrik">{draft.meet.name}</p>
        <h1>Data</h1>
      </div>
      <span className="under">{t("allt i träffen, i block")}</span>
      <span className="fyll" />
      <span id="draft-badge" className="bricka">
        {badge}
      </span>
    </div>
  );
  const applied = (next: Draft) => {
    onDraft?.(next);
    setDrawer(false);
    setSelected(null);
    onTell?.(t("Underlaget är inlagt i utkastet."), true);
  };
  const showLatest = (fresh: Draft) => onDraft?.(fresh);
  const showRows = (key: "calls" | "sources", source: string) => {
    setChosen(new Set([key]));
    setFilters({ ...NO_FILTERS, source });
    setOpened(new Set());
    setSelected(null);
    requestAnimationFrame(() => {
      const first = document.querySelector<HTMLElement>(`[aria-labelledby="block-${key}"] tbody tr[tabindex="0"]`);
      first?.focus({ preventScroll: true });
      first?.scrollIntoView({ block: "center" });
    });
  };
  // A filename can be reused, and another planner may have inserted the
  // same file. Identify its bytes without attributing the write to anyone.
  const attempted = compareAgain && reviewSource.pending;
  const present = attempted && attempted.sha256 && draft.sources?.find(
    source => source.id === attempted.id && source.sha256 === attempted.sha256,
  );
  const sourceNotice = compareAgain && (
    <p id="source-review" className="att-kolla" tabIndex={-1}>
      <b>{attempted ? t("Det gick inte att bekräfta sparningen.") : t("Utkastet har ändrats.")}</b>{" "}{t("Granska revision {revision} här i Data. {v}", { revision: draft.revision, v: present ? t("Samma fil finns i utkastet.") : t("Kontrollera vilka underlag som redan finns innan du väljer igen.") })}
      {attempted && draft.package && !!draft.sources?.length && (
        <button type="button" className="lank" onClick={() => showRows("sources", present ? present.id : "")}>
          {present ? t("Visa filen i Data") : t("Visa underlagen")}
        </button>
      )}
    </p>
  );
  const chooseSource = () => {
    setReviewSource(null);
    setDrawer(true);
  };
  const drawerNode = admin && drawer ? (
    <Underlag meet={meet} onClose={() => setDrawer(false)} onApplied={applied} onFail={onFail}
      onReview={(fresh, pending) => {
        setDrawer(false);
        setSelected(null);
        if (!fresh) {
          onUnavailable?.();
          return;
        }
        showLatest(fresh);
        setReviewSource({ revision: fresh.revision ?? 0, pending });
      }} />
  ) : null;

  const missing = pending.filter((change) => change.missing);
  const invalidAddress = [...latestAddresses(pending).values()].some(edit => !edit.missing && badAddress(edit.after));
  const missingNotice = admin && missing.length > 0 && (
    <section className="att-kolla" role="alert" id="missing-edits">
      <b>{t("En eller flera rader har tagits bort i en annan version.")}</b>
      <p>{t("Kontrollera ändringarna nedan. Ta bort dem eller använd Ångra innan du sparar. Övriga ändringar finns kvar.")}</p>
      <ul>
        {missing.map((edit, index) => (
          <li key={index}>{editLabels[edit.kind]} · {edit.placeCode ?? edit.id} · {edit.kind === "default_tracks"
            ? describeDefaults(edit.after)
            : <>{edit.before ?? "–"} → {edit.after ?? "–"}</>}</li>
        ))}
      </ul>
      <button type="button" onClick={() => setPending((list) => list.filter((edit) => !edit.missing))}>
        {t("Ta bort ändringarna för borttagna rader")}
      </button>
    </section>
  );
  const pkg = draft.package;
  if (!pkg) {
    return (
      <>
        {heading}
        <section className="kort data-kort" id="empty" aria-labelledby="empty-rubrik">
          {missingNotice}
          <h2 id="empty-rubrik">{t("Inget underlag än")}</h2>
          {sourceNotice}
          <p className="liten">{t("Lägg till Tellurians planeringsfil eller stationslistorna. De läses med kod, skannade listor skrivs av med hubbens egna AI, och allt får sitt ursprung och sin säkerhet.")}</p>
          {admin && (
            <div className="rad">
              <button id="add-first" type="button" className="sekundar" aria-describedby={compareAgain ? "source-review" : undefined} onClick={chooseSource}>
                {t("+ Lägg till underlag")}
              </button>
            </div>
          )}
        </section>
        {drawerNode}
      </>
    );
  }

  const showVisits = (source: string) => showRows("calls", source);
  const blocks = makeBlocks({ facts, showVisits, draft, pkg, admin, meet, findings, pending, selectedRef: selection?.subKey === undefined ? selection?.ref ?? null : null, edit });
  // A save or refresh replaces the draft. Resolve the selection against the new rows.
  const selectedBlock = blocks.find((item) => item.key === selection?.block);
  const selectedRow = selectedBlock?.rows.find((row) =>
    selectedBlock.ref(row) === selection?.ref && selectedBlock.subKey?.(row) === selection?.subKey
  );
  const search = filters.search.trim().toLowerCase();
  const matches = (shown: AnyBlock, row: unknown) => {
    const ref = shown.ref(row);
    if (shown.key === "calls" && filters.finding && !linked?.refs.has(ref)) return false;
    if (filters.place && !shown.places(row).includes(filters.place)) return false;
    if (filters.source) {
      const fromSource = shown.key === "sources" ? ref === `source:${filters.source}` : facts.sources(ref).has(filters.source);
      if (!fromSource) return false;
    }
    if (filters.certainty && !facts.certainties(ref).has(filters.certainty)) return false;
    const fields = filters.columns[shown.key];
    if (fields && !matchesColumns(shown, row, fields, facts, draft.sources)) return false;
    if (search && !shown.columns.map(column => column.text(row)).join(" ").toLowerCase().includes(search)
      && !shown.more?.(row).some(([, text]) => text.toLowerCase().includes(search))) return false;
    return true;
  };
  const selected = selection && selectedRow !== undefined &&
    selectedBlock && ((selectedBlock.key !== "sources" && !(selectedBlock.key === "calls" && filters.finding) && !filters.columns[selectedBlock.key]) ||
      (chosen.has(selectedBlock.key) && matches(selectedBlock, selectedRow)))
    ? { ...selection, row: selectedRow } : null;
  const findingsFor = (ref: string) => {
    if (ref.startsWith("call:")) {
      const call = ref.slice(5);
      return findings.filter(f => f.refs?.includes(call) || lineVisits?.[f.id]?.includes(call));
    }
    const id = ref.split(":")[1] ?? "";
    return findings.filter((finding) => (finding.refs ?? []).includes(id));
  };
  const all = blocks.every((item) => chosen.has(item.key));
  const setFilter = (change: Partial<Filters>) => {
    setFilters({ ...filters, ...change });
    setOpened(new Set());
  };
  const filterBlock = (key: string, values: ColumnValues) => {
    const columns = { ...filters.columns };
    if (Object.keys(values).length) columns[key] = values;
    else delete columns[key];
    setFilters({ ...filters, columns });
    const next = new Set(opened);
    next.delete(key);
    setOpened(next);
  };
  let total = 0;
  const tables = blocks
    .filter((item) => chosen.has(item.key))
    .map((item) => {
      const rows = item.rows.filter((row) => matches(item, row));
      total += rows.length;
      const limit = opened.has(item.key) ? rows.length : SHOWN;
      const active = selected?.block === item.key ? rows.indexOf(selected.row) : -1;
      return { item, rows, limit, entry: active >= 0 && active < limit ? active : 0 };
    });

  const review = async (error: unknown) => {
    const problem = await reviewConflict(error, meet, showLatest);
    onFail?.(problem);
  };

  const week = shownValue(pending, "traffic_week", draft.meet.id, weekText(draft.meet.traffic_week));
  const showCheck = () => {
    setFilter(NO_FILTERS);
    setSelected(null);
    setChosen(new Set(["check"]));
    requestAnimationFrame(() => {
      const heading = document.getElementById("block-check");
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "center" });
    });
  };

  const visitFilter = filters.finding && (
    <div id="graph-visits" className={linked ? "grafbesok" : "att-kolla"} tabIndex={-1} role="status">
      <div>
        <b>{t("Tågbesök från Graf")}</b>
        {linked ? (
          <p>{linked.message}{linked.section && t(" Här visas besöken som trafikkontrollen räknar tiderna från.")}</p>
        ) : waiting ? (
          <p>{t("Urvalet kräver en aktuell trafikkontroll.")}</p>
        ) : (
          <p>
            {savedRevision === draft.revision
              ? t("Sparat. Trafikkontrollen har gjorts om.")
              : filters.finding.revision === String(draft.revision)
              ? t("Det går inte att hitta tågbesöken i länken.")
              : t("Länken gäller en annan revision av utkastet.")}{" "}
            {pendingFields > 0 && plural(pendingFields, t("osparad ändring"), t("osparade ändringar")) + ". "}
            <button type="button" className="lank" onClick={showCheck}>{t("Granska fynden i revision {revision}", { revision: draft.revision })}</button>
          </p>
        )}
      </div>
      <button type="button" className="lank" onClick={() => {
        setFilter({ finding: undefined });
        document.getElementById("row-count")?.focus();
      }}>{t("Ta bort urvalet")}</button>
    </div>
  );

  const canSave = !!pending.length && !missing.length && !reviews.length && !saving && !invalidAddress;
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      const next = await planning.change(meet, { revision: draft?.revision ?? 0, changes: changesOf(pending) });
      if (filters.finding) setSavedRevision(next.revision);
      onDraft?.(next);
      onTell?.(pendingFields === 1 ? t("Ändringen är sparad.") : t("{number} ändringar är sparade.", { number: number(pendingFields) }), true);
      // Undo and redo are paused, but new edits can be appended during the request.
      setPending((current) => current.slice(pending.length));
      setUndone([]);
    } catch (error) {
      await review(error);
    } finally {
      setSaving(false);
    }
  };

  const answer = async (question: string, value: string) => {
    if (saving || !admin || !draft || !onDraft) return;
    setSaving(true);
    try {
      onDraft(await planning.answer(meet, { revision: draft.revision ?? 0, question, value }));
      setSelected(current => current?.ref === `finding:${question}` ? null : current);
      onTell?.(t("Svaret är sparat i regelboken."), true);
    } catch (error) {
      await review(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {heading}
      <section className="kort data-kort" id="data" aria-label="Data">
        <div className="chiprad">
          <div id="blocks" className="chips" role="group" aria-label={t("Datablock")}>
            <button type="button" className="chip" aria-pressed={all} onClick={() => setChosen(all ? new Set(["places"]) : new Set(blocks.map((item) => item.key)))}>
              {t("Alla")}
            </button>
            {blocks.map((item) => {
              const count = item.rows.length;
              const extra = item.key === "check" ? (findings.some((finding) => finding.severity === "conflict") ? " fel" : count ? " varning" : "") : "";
              const toggle = () => {
                const next = new Set(chosen);
                if (next.has(item.key) && next.size > 1) next.delete(item.key);
                else next.add(item.key);
                setChosen(next);
              };
              return (
                <button key={item.key} type="button" className={`chip${extra}`} aria-pressed={chosen.has(item.key)} onClick={toggle}>
                  {item.key === "check" ? (
                    <>
                      {`${item.label} `}
                      <b>{waiting ? "…" : number(count)}</b>
                    </>
                  ) : (
                    <>
                      <b>{`${number(count)} `}</b>
                      {item.label}
                    </>
                  )}
                </button>
              );
            })}
          </div>
          {admin && (
            <button id="add-source" type="button" className="sekundar" aria-describedby={compareAgain ? "source-review" : undefined} onClick={chooseSource}>
              {t("+ Lägg till underlag")}
            </button>
          )}
        </div>
        {sourceNotice}
        <div className="filterrad">
          <input id="search" type="search" placeholder={t("Sök i all data")} aria-label={t("Sök i all data")} value={filters.search} onChange={(event) => setFilter({ search: event.target.value })} />
          <select id="filter-place" aria-label={t("Driftplats")} value={filters.place} onChange={(event) => setFilter({ place: event.target.value })}>
            <option value="">{t("Alla driftplatser")}</option>
            {pkg.places.map((place) => (
              <option key={place.id} value={place.id}>{`${place.name} (${place.code})`}</option>
            ))}
          </select>
          <select id="filter-source" aria-label={t("Underlag")} value={filters.source} onChange={(event) => setFilter({ source: event.target.value })}>
            <option value="">{t("Alla underlag")}</option>
            {(draft.sources ?? []).map((source) => (
              <option key={source.id} value={source.id}>
                {source.filename}
              </option>
            ))}
            <option value="planner">{t("Ändrat i Planering")}</option>
            <option value="regelboken">{t("Regelboken")}</option>
          </select>
          <select id="filter-certainty" aria-label={t("Säkerhet")} value={filters.certainty} onChange={(event) => setFilter({ certainty: event.target.value })}>
            <option value="">{t("Alla säkerheter")}</option>
            {Object.entries(CERTAINTY).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <button id="clear" type="button" className="lank" onClick={() => setFilter(NO_FILTERS)}>
            {t("Rensa")}
          </button>
          <span className="fyll" />
          <span id="row-count" tabIndex={-1} className="liten">
            {plural(total, t("rad"), t("rader")) + (pending.length ? ` · ${plural(pendingFields, t("osparad ändring"), t("osparade ändringar"))}` : "")}
          </span>
          {admin && (
            <>
              <button
                id="undo"
                type="button"
                className="ikon"
                title={t("Ångra")}
                aria-label={t("Ångra")}
                disabled={!pending.length || saving}
                onClick={() => {
                  const last = pending.at(-1);
                  if (!last) return;
                  setPending(pending.slice(0, -1));
                  setUndone([...undone, last]);
                }}
              >
                ↶
              </button>
              <button
                id="redo"
                type="button"
                className="ikon"
                title={t("Gör om")}
                aria-label={t("Gör om")}
                disabled={!undone.length || saving}
                onClick={() => {
                  const last = undone.at(-1);
                  if (!last) return;
                  setUndone(undone.slice(0, -1));
                  setPending([...pending, last]);
                }}
              >
                ↷
              </button>
              <button id="save" type="button" className="primar" disabled={!canSave} onClick={() => void save()}>
                {t("Spara")}
              </button>
            </>
          )}
        </div>
        {invalidAddress && <p role="alert" className="att-kolla">{t("Skriv DCC-adressen med en till åtta siffror eller lämna fältet tomt.")}</p>}
        {missingNotice}
        {reviews.length > 0 && (
          <section id="changed-fields" className="att-kolla" aria-labelledby="changed-heading">
            <h2 id="changed-heading" tabIndex={-1}>{t("Samma fält har ändrats")}</h2>
            <p>{t("Granska revision {revision}. Välj ett värde för varje fält innan du sparar.", { revision: draft.revision })}</p>
            {reviews.map(review => {
              const { first, last, current } = review;
              return (
                <fieldset key={fieldKey(first)}>
                  <legend>{editLabels[first.kind]} · {current.label}</legend>
                  <div>
                    <p>{t("Sparat i utkastet")}</p>
                    <strong>{describeValue(draft, first, current.value)}</strong>
                    <button type="button" disabled={saving} onClick={() => chooseValue(review, false)}>{t("Behåll sparat")}</button>
                  </div>
                  <div>
                    <p>{t("Min ändring")}</p>
                    <strong>{describeValue(draft, first, last.after)}</strong>
                    <button type="button" disabled={saving} onClick={() => chooseValue(review, true)}>{t("Använd mitt värde")}</button>
                  </div>
                </fieldset>
              );
            })}
          </section>
        )}
        <div className={"data-yta" + (selected ? " med-vald" : "")}>
          <div id="tables" className="tabeller">
            <p id="grid-keys" className="osynlig">{t("Gå mellan rader med pil upp och pil ned. Välj en rad med Enter.")}</p>
            {tables.map(({ item, rows, limit, entry }) => (
              <section key={item.key} className="block" aria-labelledby={`block-${item.key}`}>
                {item.key === "calls" && visitFilter}
                <Kolumnfilter table={item} fields={filters.columns[item.key] ?? {}} facts={facts}
                  sources={draft.sources} onChange={values => filterBlock(item.key, values)}>
                  <h2 id={`block-${item.key}`} className="blockrubrik" tabIndex={item.key === "check" ? -1 : undefined}>
                    {item.label}
                    <span className="liten">{item.key === "check" && waiting
                      ? t(" · Trafikkontroll saknas för den här revisionen.")
                      : t(" {number} av {number2} · {text}", { number: number(rows.length), number2: number(item.rows.length), text: item.text })}</span>
                  </h2>
                </Kolumnfilter>
                {item.key === "sources" && <Underlagsniva draft={draft} facts={facts} />}
                <div className="rulla" {...(rows.length ? {} : { tabIndex: 0, role: "group", "aria-labelledby": `block-${item.key}` })}>
                  <table className="tabell">
                    <thead>
                      <tr>
                        {item.columns.map((column, index) => (
                          <th key={index} className={column.cls}>
                            {column.name || <span className="osynlig">Text</span>}
                          </th>
                        ))}
                        <th>{t("Källa")}</th>
                        <th>{t("Säkerhet")}</th>
                      </tr>
                    </thead>
                    <tbody onKeyDown={rowKey}>
                      {rows.length ? (
                        rows.slice(0, limit).map((row, position) => {
                          const ref = item.ref(row);
                          const group = item.group?.(row) ?? null;
                          const first = group !== null && (position === 0 || item.group?.(rows[position - 1]) !== group);
                          const inGroup = first ? rows.filter((other) => item.group?.(other) === group).length : 0;
                          const marked = findingsFor(ref).length > 0;
                          const sureness = facts.certainty(ref);
                          const current = selected?.block === item.key && selected.row === row;
                          const key = `${ref}-${item.columns[0]?.text(row) ?? ""}-${item.columns[1]?.text(row) ?? ""}`;
                          return (
                            <Fragment key={key}>
                            {first && (
                              <tr className="grupp">
                                <th colSpan={item.columns.length + 2} scope="rowgroup">
                                  {`${group} · ${group === t("Trafikkontrollen") ? t("{number} fynd", { number: number(inGroup) }) : plural(inGroup, t("fråga"), t("frågor"))}`}
                                </th>
                              </tr>
                            )}
                            <tr
                              className={[current ? "vald-rad" : "", marked ? "markerad" : ""].join(" ").trim() || undefined}
                              tabIndex={position === entry ? 0 : -1}
                              aria-current={current || undefined}
                              aria-describedby="grid-keys"
                              aria-keyshortcuts="ArrowUp ArrowDown Enter Space"
                              onClick={() => setSelected({ block: item.key, ref, subKey: item.subKey?.(row) })}
                            >
                              {item.columns.map((column, index) => (
                                <td key={index} className={column.cls}>
                                  {column.cell ? column.cell(row) : column.text(row)}
                                </td>
                              ))}
                              <td>
                                <Badges facts={facts} ref_={ref} sources={draft.sources} />
                              </td>
                              <td>{sureness ? <span className={`pill ${sureness}`}>{CERTAINTY[sureness]}</span> : <span className="svag">–</span>}</td>
                            </tr>
                            </Fragment>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={item.columns.length + 2} className="tom">
                            {item.key === "check" && waiting && !item.rows.length ? t("Inga kontrollresultat att visa än.")
                              : item.rows.length ? t("Inget som passar filtret.") : t("Inget här än.")}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                {rows.length > limit && (
                  <button type="button" className="lank visa-fler" onClick={() => setOpened(new Set([...opened, item.key]))}>
                    {t("Visa alla {number}", { number: number(rows.length) })}
                  </button>
                )}
              </section>
            ))}
          </div>
          {selected && (
            <Detail
              admin={admin}
              saving={saving}
              block={selectedBlock}
              selected={selected}
              facts={facts}
              draft={draft}
              findings={findingsFor(selected.ref)}
              onClose={() => {
                setSelected(null);
                document.querySelector<HTMLElement>("#tables tr.vald-rad")?.focus();
              }}
              meet={meet}
              onAnswer={(question, value) => void answer(question, value)}
            />
          )}
        </div>
        <p className="forklaring">
          {Object.entries(SOURCE_KINDS).map(([kind, { tag, name }]) => (
            <span key={kind}><span className={kind === "station_outside" ? "kalla station" : "kalla"}>{tag}</span> {name}</span>
          ))}
          <span><span className="kalla andrad">PLAN</span> {t("Ändrat i Planering")}</span>
          <span><span className="kalla regel">{t("REGEL")}</span> {t("Regelboken")}</span>
        </p>
      </section>
      <Trafikvecka draft={draft} value={weekFrom(week)} saving={saving}
        pending={pending.some(e => e.kind === "traffic_week") ? pendingFields : 0}
        onChange={admin ? next => edit({ kind: "traffic_week", id: draft.meet.id, before: week, after: weekText(next) }) : undefined}
        onSave={admin && canSave ? () => void save() : undefined}
      />
      {admin && <Fjarromraden meet={meet} draft={draft} pkg={pkg} onDraft={onDraft} onTell={onTell} onFail={onFail} />}
      {drawerNode}
    </>
  );
}

function Badges({ facts, ref_, sources }: { facts: Facts; ref_: string; sources: Draft["sources"] }) {
  const seen = new Map<string, ReactNode>();
  for (const fact of facts.of(ref_)) {
    for (const origin of fact.origins) {
      const [label, kind, title] = sourceKind(origin, sources);
      if (!seen.has(label))
        seen.set(
          label,
          <span key={label} className={`kalla ${kind}`.trim()} title={title}>
            {label}
          </span>,
        );
    }
  }
  return seen.size ? <>{[...seen.values()]}</> : <span className="svag">–</span>;
}

function Detail({
  admin,
  saving,
  block: shown,
  selected,
  facts,
  draft,
  findings,
  meet,
  onClose,
  onAnswer,
}: {
  admin: boolean;
  meet: string;
  saving: boolean;
  block: AnyBlock | undefined;
  selected: { ref: string; row: unknown };
  facts: Facts;
  draft: Draft;
  findings: Finding[];
  onClose: () => void;
  onAnswer: (question: string, value: string) => void;
}) {
  if (!shown) return null;
  const fact = facts.byRef.get(selected.ref);
  // A question has no facts of its own: its sources are what it is about.
  const itself = draft.questions?.find((question) => selected.ref === `finding:${question.id}`);
  const from = itself ? questionFacts(itself, facts) : facts.of(selected.ref);
  // A station track question refers to the place's station field. It still belongs in the
  // place's detail after another planner has answered it and it has left Kontroll (H81).
  const refs = new Set([selected.ref]);
  if (shown.key === "places") for (const field of from) refs.add(field.ref);
  const asked = (draft.questions ?? []).filter(question =>
    selected.ref === `finding:${question.id}` || question.refs?.some(ref => refs.has(ref))
  );
  return (
    <aside id="detail" className="vald" aria-label={shown.chosen}>
      <header>
        <span className="overrubrik">{shown.chosen}</span>
        {fact && <span className={`pill ${fact.certainty}`}>{CERTAINTY[fact.certainty]}</span>}
        <button type="button" className="ikon" aria-label={t("Stäng")} onClick={onClose}>
          ×
        </button>
      </header>
      <h2>{shown.title(selected.row)}</h2>
      <dl>
        {[...shown.detail(selected.row), ...(shown.more?.(selected.row) ?? [])].map(([name, value, css]) => (
          <div key={name} className={css ? "par " + css : "par"}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {findings.map((finding) => (
        <div key={finding.id} className="att-kolla">
          <b>{finding.severity === "conflict" ? t("▲ Konflikt") : t("Iakttagelse")}</b>
          <p>{finding.message}</p>
        </div>
      ))}
      {asked.map((question) => (
        <FragaKort key={question.id} question={question} admin={admin} saving={saving} meet={meet} sources={draft.sources} onAnswer={onAnswer} />
      ))}
      <Varifran items={from} base={selected.ref} admin={admin} meet={meet} sources={draft.sources} />
    </aside>
  );
}
