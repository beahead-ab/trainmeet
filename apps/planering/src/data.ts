import { one, tr } from "./i18n";
// Data's words and rules without React: the facts behind each row (source and certainty), the
// trains' days and the import's report. The same as the old page (hub/static/planering.js).
import type { Draft, ImportPreview } from "./api";
import { number } from "./text";

export type Package = NonNullable<Draft["package"]>;
export type Place = NonNullable<Package["places"]>[number];
export type Section = NonNullable<Package["sections"]>[number];
/** Only the pinned outside can resolve the meet's exit id. A side by itself
 * is not enough to name the exit. */
export function mappedExit(station: Place["station"] | undefined, section: Section) {
  const id = station?.exit_map?.[section.id];
  return id ? station?.outside.exits.find(exit => exit.id === id) : undefined;
}

export type Part = NonNullable<Section["parts"]>[number];
export type Train = NonNullable<Package["trains"]>[number];
export type Call = Train["calls"][number];
export type Duty = NonNullable<Package["duties"]>[number];
export type Turn = NonNullable<Package["turns"]>[number];
export type Shunting = NonNullable<Package["shunting"]>[number];
export type RemoteArea = NonNullable<Package["remote_areas"]>[number];
export type TrainTypeRule = NonNullable<NonNullable<Draft["rulebook"]>["train_types"]>[number];
export type Source = NonNullable<Draft["sources"]>[number];
export type Fact = NonNullable<Draft["facts"]>[number];
export type Origin = Fact["origins"][number];
export type Question = NonNullable<Draft["questions"]>[number];

export const KINDS: Record<string, string> = { get manned() { return tr("Bemannad"); }, get remote() { return tr("Fjärrstyrd"); }, get unmanned() { return tr("Obemannad"); }, get shadow_yard() { return tr("Skuggbangård"); }, get halt() { return tr("Industri/hållplats"); } };
export const KINDS_MANY: Record<string, string> = { get manned() { return tr("bemannade"); }, get remote() { return tr("fjärrstyrda"); }, get unmanned() { return tr("obemannade"); }, get shadow_yard() { return tr("skuggbangårdar"); }, get halt() { return tr("industrier/hållplatser"); } };
export const CERTAINTY: Record<string, string> = { get sure() { return tr("säker"); }, get likely() { return tr("trolig"); }, get unsure() { return tr("osäker"); }, get confirmed() { return tr("bekräftad"); } };
export const CONTENT: Record<string, string> = { get passengers() { return tr("Resande"); }, get goods() { return tr("Gods"); }, get service() { return tr("Tjänst"); } };
export const MODES: Record<string, string> = { get requested() { return tr("Begärd"); }, get direct() { return tr("Direkt"); } };
export const TRACKS: Record<string, string> = { get single() { return tr("Enkel"); }, get double() { return tr("Dubbel"); } };
export const levels = (): [number, string][] => [
  [1, "ST"],
  [2, tr("+ BILD")],
  [3, tr("+ GRAF")],
  [4, "JSON"],
];
/** Rows shown per block before Visa alla. */
export const SHOWN = 300;

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const dayNames = () => [tr("Mån"), tr("Tis"), tr("Ons"), tr("Tor"), tr("Fre"), tr("Lör"), tr("Sön")];

export const plural = (count: number, one: string, many: string) => `${number(count)} ${count === 1 ? one : many}`;

/** A train's days: Dagl, a run such as Mån–Fre, or the days one by one. */
export function days(list: readonly string[]): string {
  if (list.length === 7) return tr("Dagl");
  const indexes = list.map((day) => DAYS.indexOf(day));
  const run = indexes.every((value, i) => i === 0 || value === (indexes[i - 1] ?? -2) + 1);
  if (run && indexes.length > 2) return `${dayNames()[indexes[0] ?? 0]}–${dayNames()[indexes[indexes.length - 1] ?? 0]}`;
  return indexes.map((i) => dayNames()[i]).join(", ");
}

export const trainName = (train: Train) => [train.train_type, train.number].filter(Boolean).join(" ");

/** The places with each part of a station right after the station's own (PLAN-34): a part that
 * is its own driftplats stands next to its station, wherever the plan has it. */
export function byStation<Row extends { id: string; part_of?: string | null }>(places: Row[]): Row[] {
  const known = new Set(places.map((place) => place.id));
  const isPart = (place: Row) => Boolean(place.part_of && place.part_of !== place.id && known.has(place.part_of));
  return places.filter((place) => !isPart(place)).flatMap((place) => [place, ...places.filter((part) => isPart(part) && part.part_of === place.id)]);
}

/** A part's mark: Del av and its station's name. */
export const partOf = (place: { part_of?: string | null }, name: (id: string) => string) => (place.part_of ? tr("del av {0}", name(place.part_of)) : null);

export function callKind(train: Train, call: Call, index: number): string {
  if (index === 0) return tr("Utgångsstation");
  if (index === train.calls.length - 1) return tr("Slutstation");
  if (call.stops === false) return tr("Ej uppehåll");
  if (call.exchange === false) return tr("Inget utbyte");
  return tr("Uppehåll");
}

/** The facts by ref, and grouped by the thing they are about (place:p5 and place:p5.phone). */
export class Facts {
  readonly byRef: Map<string, Fact>;
  readonly grouped = new Map<string, Fact[]>();

  constructor(facts: readonly Fact[], pkg?: Draft["package"]) {
    // Ids can contain dots. Look up the longest actual row before treating a
    // suffix as a field: call:v.2.track must not also become a source of call:v.
    const dotted = new Set<string>();
    const remember = (kind: string, id: string) => {
      if (id.includes(".")) dotted.add(`${kind}:${id}`);
    };
    for (const train of pkg?.trains ?? []) {
      remember("train", train.id);
      for (const call of train.calls) remember("call", call.id);
    }
    for (const place of pkg?.places ?? []) remember("place", place.id);
    for (const section of pkg?.sections ?? []) {
      remember("section", section.id);
      for (const part of section.parts ?? []) remember("part", part.id);
    }
    for (const area of pkg?.remote_areas ?? []) remember("remote_area", area.id);
    for (const duty of pkg?.duties ?? []) remember("duty", duty.id);
    for (const turn of pkg?.turns ?? []) remember("turn", turn.id);
    for (const task of pkg?.shunting ?? []) remember("shunting", task.id);
    this.byRef = new Map(facts.map((fact) => [fact.ref, fact]));
    for (const fact of facts) {
      let base = fact.ref;
      while (!dotted.has(base) && base.includes(".")) base = base.slice(0, base.lastIndexOf("."));
      const list = this.grouped.get(base) ?? [];
      list.push(fact);
      this.grouped.set(base, list);
    }
  }

  /** The facts for a thing and its fields. */
  of(ref: string): Fact[] {
    return this.grouped.get(ref) ?? [];
  }

  sources(ref: string): Set<string> {
    return new Set(this.of(ref).flatMap((fact) => fact.origins.map((origin) => origin.source)));
  }

  certainties(ref: string): Set<string> {
    return new Set(this.of(ref).map((fact) => fact.certainty));
  }

  /** The row's certainty: its own, or confirmed when one of its fields has been confirmed. */
  certainty(ref: string): string | null {
    const fact = this.byRef.get(ref);
    if (!fact) return null;
    const fields = this.of(ref).filter((item) => item !== fact);
    return fields.some((item) => item.certainty === "confirmed") ? "confirmed" : fact.certainty;
  }
}

/** A filename cannot distinguish e.g. a JSON plan from a station or an assembly. */
export const SOURCE_KINDS = {
  planning_json: { tag: "JSON", get name() { return tr("Tellurians planeringsfil"); } },
  station_lists: { tag: "ST", get name() { return tr("Stationslistor"); } },
  track_picture: { get tag() { return tr("BILD"); }, get name() { return tr("Banbild"); } },
  graph_picture: { get tag() { return tr("GRAF"); }, get name() { return tr("Graf"); } },
  station_outside: { tag: "STN", get name() { return tr("Stationens utsida"); } },
  cad_assembly: { tag: "CAD", get name() { return tr("Anläggning från CAD"); } },
} satisfies Record<Source["kind"], { tag: string; name: string }>;

export function sourceType(kind: Source["kind"]) {
  return SOURCE_KINDS[kind] ?? { tag: "?", name: tr("Okänt underlag") };
}

export function sourceKind(origin: Origin, sources: Draft["sources"]): [label: string, kind: string, title: string] {
  if (origin.source === "planner") return ["PLAN", "andrad", tr("Ändrat i Planering")];
  if (origin.source === "regelboken") return [tr("REGEL"), "regel", tr("Regelboken")];
  const source = (sources ?? []).find((item) => item.id === origin.source);
  if (!source) return ["?", "", tr("Underlaget saknas i utkastet")];
  return [sourceType(source.kind).tag, source.kind === "station_outside" ? "station" : "", source.filename];
}

/** What the import gave, in one line. */
export function reportSummary(report: NonNullable<Draft["report"]>): string {
  const places = report.places ?? {};
  const count = Object.values(places).reduce((sum, value) => sum + value, 0);
  const kinds = Object.entries(places)
    .map(([kind, n]) => `${n} ${(n === 1 ? KINDS[kind]?.toLowerCase() : KINDS_MANY[kind]) ?? kind}`)
    .join(", ");
  return (
    `${plural(count, tr("driftplats"), tr("driftplatser"))}${kinds ? ` (${kinds})` : ""}, ` +
    `${plural(report.sections, tr("klareringssträcka"), tr("klareringssträckor"))}, ` +
    tr("{0} med {1}, ", plural(report.trains, one("tåg"), tr("tåg")), plural(report.calls, one("besök"), tr("besök"))) +
    `${plural(report.duties, one("köruppdrag"), tr("köruppdrag"))}, ${plural(report.turns, one("omlopp"), tr("omlopp"))}, ` +
    `${plural(report.shunting ?? 0, one("växlingsuppdrag"), tr("växlingsuppdrag"))}`
  );
}

/** What a new source changes in the draft, before it is put in (Lägg till underlag). */
export function describePreview(preview: ImportPreview): string {
  if (preview.source.kind === "station_outside") {
    return preview.report.notes?.[0] ?? tr("Stationens utsida granskas i Data.");
  }
  const things: [keyof ImportPreview, string, string][] = [
    ["trains", one("tåg"), tr("tåg")],
    ["places", tr("driftplats"), tr("driftplatser")],
    ["sections", tr("sträcka"), tr("sträckor")],
    ["lines", tr("linje i grafen"), tr("linjer i grafen")],
  ];
  const diff = (key: keyof ImportPreview) => (preview[key] ?? { added: 0, removed: 0, changed: 0 }) as { added?: number; removed?: number; changed?: number };
  if (preview.first) {
    return (
      tr("Allt är nytt: ") +
      things
        .filter(([key]) => diff(key).added)
        .map(([key, one, many]) => plural(diff(key).added ?? 0, one, many))
        .join(", ") +
      "."
    );
  }
  const parts: string[] = [];
  for (const [key, one, many] of things) {
    const { added = 0, removed = 0, changed = 0 } = diff(key);
    if (added) parts.push(tr("{0} nya", plural(added, one, many)));
    if (removed) parts.push(tr("{0} borta", plural(removed, one, many)));
    if (changed) parts.push(tr("{0} ändrade", plural(changed, one, many)));
  }
  if (preview.times) parts.push(tr("{0} ändrade", plural(preview.times, tr("tid"), tr("tider"))));
  if (preview.tracks) parts.push(tr("{0} ändrade", plural(preview.tracks, one("spår"), tr("spår"))));
  if (preview.lengths) parts.push(tr("{0} får längd ur anläggningen", plural(preview.lengths, tr("sträcka"), tr("sträckor"))));
  if (preview.questions) parts.push(plural(preview.questions, tr("fråga"), tr("frågor")));
  let text = parts.length ? `${parts.join(" · ")}.` : tr("Inga ändringar i trafikplanen.");
  if (preview.kept) text += tr(" {0} från Planering står kvar.", plural(preview.kept, tr("ändring"), tr("ändringar")));
  return text;
}

// Fjärrområden (PLAN-04, PLAN-33, FR49, TKL87): the plan holds remote areas, a name and a row of
// driftplatser that hangs together along the line. A place in an area is planned as
// remote-controlled from it; only the default, as the operating form during the meet decides.

/** Where a place planned as remote-controlled is controlled from: its remote area, or the place
 * an older plan named. */
export function remoteFrom(pkg: Package, place: Place, name: (id: string) => string): string | null {
  if (place.remote_area) {
    const area = (pkg.remote_areas ?? []).find((item) => item.id === place.remote_area);
    return tr("fjärrområdet {0}", area?.name ?? place.remote_area);
  }
  return place.remote_from ? name(place.remote_from) : null;
}

/** An area's driftplatser as one line along the line: Åby – Bby – Cby. */
export const areaPlaces = (area: RemoteArea, name: (id: string) => string) => area.places.map(name).join(" – ");

/** The places an area may hold: the driftplatser with clearance, never a halt. */
export const areaChoices = (pkg: Package) => pkg.places.filter((place) => place.kind !== "halt");

/** A new area's id from its name, unlike the ids already there. */
export function areaId(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "fjarromrade";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** The change Spara sends for an area: its places in the plan's order; no name takes it away. */
export function areaChange(pkg: Package, id: string, name: string | null, chosen: readonly string[]) {
  const places = pkg.places.map((place) => place.id).filter((place) => chosen.includes(place));
  return { remote_area: id, name: name?.trim() || null, places: name?.trim() ? places : [] };
}

// Längden i Bana (CAD-11): a section's length along the track in the model, from CAD's assembly,
// and as far in the prototype at the assembly's scale.

/** 4,52 m or 830 mm, as Swedish writes it. */
export function modelLength(mm: number): string {
  if (mm < 1000) return `${Math.round(mm)} mm`;
  return `${(mm / 1000).toFixed(2).replace(".", ",")} m`;
}

/** 393 m or 1,2 km in the prototype. */
export function prototypeLength(metres: number): string {
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(1).replace(".", ",")} km`;
}
