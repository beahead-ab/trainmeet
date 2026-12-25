// Studio › Inställningar › Stream Deck (#86 del c): what the page does with the owner's changes,
// without React. The owner's changes are deviations from the default per size (SD32, SD40), in
// stable ids: a key by what it is, a page by its kind and name, a cell only as where a key goes.
// Every change here only adds a deviation; TKL's server lays them on the default, makes them the
// fewest that give the same profile, says Att kolla for what cannot be laid on, and refuses with
// the reason what may not be changed: colours, symbols and what a gesture means (SD3, SD43).
import type { DeckAction, DeckButton, DeckChange, DeckChecks, DeckDeviation, DeckKey, DeckMode, DeckModelId, DeckPage, DeckPageRef, DeckProfile, DeckSettings, DeckStatus, DeckSuggestion, DeckToCheck } from "./api";
import { t } from "./i18n";

export type KeyType = DeckKey["type"];
export type Tab = "sidor" | "deck" | "prova";
export type Look = Pick<DeckKey, "text" | "under" | "press" | "hold" | "number" | "dim" | "confirm">;
/** What is dragged onto a cell: a row of Knappar, or a key from another cell of the page. */
export type Dragged = { from: "list"; index: number } | { from: "cell"; cell: number };

export const SIZES: DeckModelId[] = ["mini", "neo", "15", "xl", "plus", "plus-xl", "studio", "pedal"];
export const MODE_NAMES: Record<DeckMode, string> = {
  get tagen() { return t("Tågen"); },
  get platser() { return t("Platser"); },
  get sparplan() { return t("Spårplan"); },
  get bangard() { return t("Bangård"); },
  get fjarr() { return t("Fjärr"); },
};
/** A part's deck, the shunter's (#87 del d): the pedal has none (TKL122). */
export const YARD_SIZES: DeckModelId[] = SIZES.filter((s) => s !== "pedal");
export const ACTION_NAMES: Record<DeckAction, string> = {
  get los() { return t("Lös ut"); },
  get ankommit() { return t("Ankommit"); },
  get kor() { return t("Kör"); },
  get avbryt() { return t("Avbryt"); },
  get tillbaka() { return t("Tillbaka"); },
  get las() { return t("Lås"); },
  get lagg() { return t("Lägg vägen"); },
  get "los-vagen"() { return t("Lös ut vägen"); },
  get "los-alla"() { return t("Lös ut alla"); },
  get noll() { return t("Noll"); },
  get nodutlosning() { return t("Nödutlösning"); },
  get ingenting() { return t("Ingenting"); },
  get lamna() { return t("Lämna"); },
  get klart() { return t("Klart"); },
  get ring() { return t("Ring"); },
  get grindar() { return t("Grindar"); },
  get tuta() { return t("Tuta"); },
  get fika() { return t("Fika"); },
  get klocka() { return t("Klocka"); },
  get begaran() { return t("Begär"); },
};
export const TYPE_NAMES: Record<KeyType, string> = {
  get train() { return t("Tågknapp"); },
  get line() { return t("Linjeknapp"); },
  get alarm() { return t("Larm och klocka"); },
  get track() { return t("Spårknapp"); },
  get place() { return t("Plats"); },
  get part() { return t("Del"); },
  signal: "Signal",
  get daily() { return t("Dagens väg"); },
  get favourite() { return t("Favorit"); },
  get tile() { return t("Spårplanens bit"); },
  get cell() { return t("Utsnittets ruta"); },
  get pan() { return t("Panorering"); },
  get mode() { return t("Läge"); },
  get next() { return t("Nästa sida"); },
  get page() { return t("Nästa sida"); },
  get action() { return t("Funktion"); },
  get panel() { return t("Panelfunktion"); },
  get route() { return t("Snabbväg"); },
  get ande() { return t("Ände"); },
  get gata() { return t("Spår"); },
  get begar() { return t("Väg ut"); },
  get "klart-tag"() { return t("Tågknapp, klart att skicka"); },
  get fjarrvag() { return t("Fjärrväg"); },
  get erbjudande() { return t("Erbjudande"); },
};
/** What a press and a hold may do, per type: the fixed list (SD43), as TKL's server has it.
 * Lös ut alla, Noll and Nödutlösning are holds, never a press (SD29). */
export const PRESS: Partial<Record<KeyType, DeckAction[]>> = {
  route: ["lagg", "kor", "ingenting"],
  action: ["los", "ankommit", "kor", "avbryt", "tillbaka", "las", "ingenting"],
  panel: ["ingenting"],
};
export const HOLD: Partial<Record<KeyType, DeckAction[]>> = {
  route: ["los-vagen", "ingenting"],
  action: ["los", "los-alla", "noll", "nodutlosning", "avbryt", "ingenting"],
  panel: ["ingenting"],
};
/** What a press and a hold do when the owner has chosen nothing: the catalogue's. */
export const defaultGestures = (): Partial<Record<KeyType, [string, string]>> => ({
  route: [t("Lägg vägen"), t("Lös ut vägen")],
  action: [t("Funktionen"), t("Lös ut: alla")],
  panel: [t("Slå på eller av"), t("Ingenting")],
});
/** Never on a pedal (SD55). */
export const NOT_ON_A_PEDAL: DeckAction[] = ["los-alla", "noll", "nodutlosning"];
export const PEDAL_ACTIONS: DeckAction[] = ["los", "ankommit", "kor", "avbryt"];
export const suggestionLabels = (): [DeckSuggestion, string][] => [
  ["geografiskt", t("Geografiskt")],
  ["dagens", t("Dagens vägar")],
  ["mest-anvanda", t("Mest använda")],
];
export const holdLabels = (): [NonNullable<DeckSettings["hold"]>, string][] => [
  ["kort", t("Kort · 0,4 sekunder")],
  ["normal", t("Normal · 0,6 sekunder")],
  ["lang", t("Lång · 1 sekund")],
];
export const sleepLabels = (): [number, string][] => [
  [0, t("Aldrig")],
  [5, t("Efter 5 minuter utan tryck")],
  [10, t("Efter 10 minuter utan tryck")],
  [30, t("Efter 30 minuter utan tryck")],
  [60, t("Efter en timme utan tryck")],
];
export const groupLabels = (): [DeckButton["group"], string][] => [
  ["trafiken", t("Trafiken")],
  ["tagvagar", t("Tågvägar")],
  ["vaxlingsvagar", t("Växlingsvägar")],
  ["platser", t("Platser")],
  ["signaler", t("Signaler")],
  ["bangard-spar", t("Delens spår")],
  ["bangard-vagar-ut", t("Vägar ut")],
  ["fjarrvagar", t("Fjärrvägar")],
  ["funktioner", t("Funktioner")],
];
const IDENTITY = ["type", "slot", "point", "place", "part", "dx", "dy", "rect", "pan", "action", "function", "route", "track", "side", "remote"] as const;
const LOOK = ["text", "under", "press", "hold", "number", "dim", "confirm"] as const;
const ARROW = "→";

/** What a key is: the same fields as TKL's server finds it by. */
export function keyId(key: DeckKey | null | undefined): string {
  if (!key) return "";
  const found: [string, unknown][] = [];
  for (const name of [...IDENTITY].sort()) {
    const value = key[name];
    if (value === null || value === undefined) continue;
    found.push([name, name === "route" && key.route ? [key.route.start, key.route.end, key.route.kind] : value]);
  }
  return JSON.stringify(found);
}

/** A key with every field, as the contract has it: nothing given is nothing. */
export function fullKey(given: Partial<DeckKey> & Pick<DeckKey, "type">): DeckKey {
  return {
    slot: null,
    point: null,
    place: null,
    part: null,
    page: null,
    dx: null,
    dy: null,
    rect: null,
    pan: null,
    action: null,
    function: null,
    route: null,
    track: null,
    side: null,
    remote: null,
    text: "",
    under: "",
    press: null,
    hold: null,
    number: null,
    dim: null,
    confirm: null,
    ...given,
  };
}

/** A key by what it is, without the owner's text and the rest. */
export function bare(key: DeckKey): DeckKey {
  const found: Partial<DeckKey> = {};
  for (const name of IDENTITY) {
    const value = key[name];
    if (value !== null && value !== undefined) Object.assign(found, { [name]: value });
  }
  return fullKey({ ...found, type: key.type });
}

type Given = Partial<DeckDeviation> & Pick<DeckDeviation, "change">;

/** A deviation with every field: nothing given changes nothing. */
export function deviation(given: Given): DeckDeviation {
  return { page: null, key: null, cell: null, text: null, under: null, press: null, hold: null, number: null, dim: null, confirm: null, mode: null, order: [], pedal: null, ...given };
}

export const refOf = (page: Pick<DeckPage, "kind" | "name">): DeckPageRef => ({ kind: page.kind, name: page.name });
export const sameRef = (a: DeckPageRef | null | undefined, b: DeckPageRef | null | undefined) => !!a && !!b && a.kind === b.kind && a.name === b.name;

/** A key dropped on a cell: one from the same page moves there, and what stood there takes its
 * place; one from Knappar is added, and what stood there goes (SD41). The fixed row is not
 * changed here (SD27). */
export function dropped(deviations: DeckDeviation[], page: DeckPage, fixed: number[], key: DeckKey, cell: number): DeckDeviation[] {
  if (fixed.includes(cell)) return deviations;
  const ref = refOf(page);
  const id = keyId(key);
  const here = page.keys.findIndex((k) => keyId(k) === id);
  if (here === cell) return deviations;
  if (here >= 0) return [...deviations, deviation({ change: "flytta", page: ref, key: bare(key), cell })];
  const occupant = page.keys[cell];
  const out = occupant ? [deviation({ change: "ta-bort", page: ref, key: bare(occupant) })] : [];
  return [...deviations, ...out, deviation({ change: "lagg-till", page: ref, key: fullKey(key), cell })];
}

export function removed(deviations: DeckDeviation[], page: DeckPage, key: DeckKey): DeckDeviation[] {
  return [...deviations, deviation({ change: "ta-bort", page: refOf(page), key: bare(key) })];
}

/** The owner's text, line under, press, hold and what the key shows (SD43). */
export function edited(deviations: DeckDeviation[], page: DeckPage, key: DeckKey, change: Partial<Look>): DeckDeviation[] {
  const kept = Object.fromEntries(Object.entries(change).filter(([name]) => (LOOK as readonly string[]).includes(name))) as Partial<Look>;
  return [...deviations, deviation({ change: "andra", page: refOf(page), key: bare(key), ...kept })];
}

export function pageAdded(deviations: DeckDeviation[], name: string, mode: DeckMode): DeckDeviation[] {
  return [...deviations, deviation({ change: "ny-sida", page: { kind: "egen", name }, mode })];
}

export function pageRemoved(deviations: DeckDeviation[], page: DeckPage): DeckDeviation[] {
  return [...deviations, deviation({ change: "ta-bort-sida", page: refOf(page) })];
}

/** A page one step back or forth among its mode's pages. */
export function pageMoved(deviations: DeckDeviation[], profile: DeckProfile, page: DeckPage, step: -1 | 1): DeckDeviation[] {
  const listed = (profile.pages ?? []).filter((p) => p.mode === page.mode && (p.listed ?? true));
  const at = listed.findIndex((p) => sameRef(refOf(p), refOf(page)));
  const to = at + step;
  if (at < 0 || to < 0 || to >= listed.length) return deviations;
  const order = listed.map(refOf);
  [order[at], order[to]] = [order[to] as DeckPageRef, order[at] as DeckPageRef];
  return [...deviations, deviation({ change: "ordning", order })];
}

export function pedalChosen(deviations: DeckDeviation[], pedal: number, key: DeckKey | null): DeckDeviation[] {
  return [...deviations.filter((d) => !(d.change === "pedal" && d.pedal === pedal)), deviation({ change: "pedal", pedal, key })];
}

/** Återställ sidan: the page as the default has it; a page of the owner's own goes. */
export function pageReset(deviations: DeckDeviation[], ref: DeckPageRef): DeckDeviation[] {
  return deviations.filter((d) => !sameRef(d.page, ref) && !(d.change === "ordning" && (d.order ?? []).some((r) => sameRef(r, ref))));
}

/** A snabbväg from the start and the goal clicked in the miniature (SD42): a train route when
 * the station has one, else a shunting route. */
export function routeKey(buttons: DeckButton[], start: string, end: string): DeckKey | null {
  const found = buttons.filter((b) => b.key.type === "route" && b.key.route?.start === start && b.key.route?.end === end);
  const best = found.find((b) => b.key.route?.kind === "train") ?? found[0];
  return best ? best.key : null;
}

/** The first cell of a page a new key can go to: not the fixed row, and empty. */
export function freeCell(page: DeckPage, fixed: number[]): number | null {
  const at = page.keys.findIndex((k, i) => !k && !fixed.includes(i));
  return at >= 0 ? at : null;
}

/** The cell of a key on a page, for Att kolla and the checks to point at. */
export function cellOf(page: DeckPage | undefined, key: DeckKey | null | undefined): number | null {
  if (!page || !key) return null;
  const id = keyId(key);
  const at = page.keys.findIndex((k) => keyId(k) === id);
  return at >= 0 ? at : null;
}

/** Where an Att kolla points: its page and the key's cell there, when they still exist. */
export function whereToCheck(profile: DeckProfile, check: DeckToCheck): { page: number; cell: number | null } | null {
  const page = (profile.pages ?? []).findIndex((p) => sameRef(refOf(p), check.page));
  if (page < 0) return null;
  return { page, cell: cellOf(profile.pages?.[page], check.key) };
}

/** The checks in words (SD44): every route reached, how many by a snabbväg, and the problems. */
export function checkText(checks: DeckChecks): { ok: boolean; text: string } {
  const unreached = checks.routes - checks.reached;
  if (unreached > 0) return { ok: false, text: t("{unreached} av {routes} vägar nås inte från decket", { unreached, routes: checks.routes }) };
  return { ok: true, text: t("Alla {routes} vägar nås · {v} som snabbväg", { routes: checks.routes, v: checks.quick ?? 0 }) };
}

export function changesText(count: number): string {
  if (!count) return t("Förval ur stationen");
  return t("Förval ur stationen · {count} {v}", { count, v: count === 1 ? t("egen ändring") : t("egna ändringar") });
}

/** The key in words, as the properties show it. */
export function keyWords(key: DeckKey): string {
  switch (key.type) {
    case "route":
      return key.route ? `${key.route.start} ${ARROW} ${key.route.end} · ${key.route.kind === "train" ? t("tågväg") : t("växlingsväg")}` : "";
    case "signal":
      return `Signal ${key.point ?? ""}`;
    case "place":
    case "track":
      return t("Plats {v}", { v: key.place ?? "" });
    case "action":
      return key.action ? ACTION_NAMES[key.action] : "";
    case "panel":
      return key.function ?? "";
    case "gata":
    case "begar":
      return `${key.type === "gata" ? t("Spår") : t("Väg ut till")} ${key.track ?? ""}${key.side ? t(" från {v}", { v: key.side === "left" ? t("vänster") : t("höger") }) : ""}`;
    default:
      return key.slot ? `${TYPE_NAMES[key.type]} ${key.slot}` : TYPE_NAMES[key.type];
  }
}

/** A pedal's choice as one value for a select: an action, a snabbväg or a panel function. */
export function pedalValue(key: DeckKey | null | undefined): string {
  if (!key) return "";
  if (key.type === "action" && key.action) return `action:${key.action}`;
  if (key.type === "route" && key.route) return `route:${key.route.kind}:${key.route.start}:${key.route.end}`;
  if (key.type === "panel" && key.function) return `panel:${key.function}`;
  return "";
}

export function pedalKey(value: string): DeckKey | null {
  const [kind, ...rest] = value.split(":");
  if (kind === "action" && rest[0]) return fullKey({ type: "action", action: rest[0] as DeckAction });
  if (kind === "route" && rest.length === 3) return fullKey({ type: "route", route: { kind: rest[0] as "train" | "shunting", start: rest[1] as string, end: rest[2] as string } });
  if (kind === "panel" && rest.length) return fullKey({ type: "panel", function: rest.join(":") });
  return null;
}

export const CONNECTION: Record<string, string> = {
  get usb() { return t("Inkopplat över USB"); },
  get "network-dock"() { return t("Inkopplat genom Network Dock"); },
  get webhid() { return t("Inkopplat med WebHID"); },
  get skarm() { return t("Visas i ställverket"); },
};

/** A deck's connection in words, and whether it is there now. */
export function connectionText(deck: Pick<DeckStatus, "connection">): { on: boolean; text: string } {
  return deck.connection ? { on: true, text: CONNECTION[deck.connection] ?? deck.connection } : { on: false, text: t("Inte inkopplat") };
}

/** The size whose profile a deck gets (SD54). */
export function sizeOfModel(model: DeckModelId | null | undefined): DeckModelId | null {
  if (!model) return null;
  if (model === "module-6") return "mini";
  if (model === "module-15") return "15";
  if (model === "module-32") return "xl";
  return model;
}

/** What Studio, Deck changes for one deck: what is not given stays as it is (SD46). */
export function deckChange(given: Partial<DeckChange>): DeckChange {
  return { name: null, brightness: null, hold: null, sleep: null, lock_key: null, opens_in: null, opens_on: null, workplace: null, role: null, ...given };
}
