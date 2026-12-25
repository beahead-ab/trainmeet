// Delställverk (#87, TKL97–TKL103): what the box at the top of Ställverket and a part's own screen
// show, without React. The interlocking decides everything (STV-43); this only puts its state in
// order for the two screens.
import type { Interlocking, Panel, PartPlace, PartRequest, PartRouteOut, PartShown, PartSide, PartWay, Ready } from "./api";
import type { Area } from "./Panelen";
import { t } from "./i18n";

export type Asking = { part: PartShown; request: PartRequest };
export type Box = { asking: Asking[]; ringing: PartShown[]; fika: PartShown[]; ready: Ready[] };

/** What the station sees at the top of Ställverket: the parts' waiting requests, the parts that
 * ring or have fika, and the list Klara att skicka in the station's order (TKL108). */
export function boxOf(state: Interlocking): Box {
  const parts = state.parts ?? [];
  return {
    asking: parts.flatMap((part) => (part.requests ?? []).filter((r) => r.state === "waiting").map((request) => ({ part, request }))),
    ringing: parts.filter((p) => !!p.rings),
    fika: parts.filter((p) => !!p.fika),
    ready: state.ready ?? [],
  };
}

/** What calls for the station's attention: a request, a ring or a train ready to send. A new one
 * rings in Ställverket (TKL98). */
export function attention(state: Interlocking): Set<string> {
  const box = boxOf(state);
  return new Set([...box.asking.map((a) => `begaran:${a.request.id}`), ...box.ringing.map((p) => `ring:${p.id}:${p.rings ?? ""}`), ...box.ready.map((r) => `klar:${r.number}`)]);
}

/** Whether something new calls for attention since the last time: never the first time. */
export function rings(before: Set<string> | null, now: Set<string>): boolean {
  if (!before) return false;
  for (const key of now) if (!before.has(key)) return true;
  return false;
}

/** How long Visa i panelen marks the route (SD16). */
export const POINTED_MS = 12000;

/** The request a Stream Deck has just asked every panel to show (SD16, Visa i panelen): its time
 * has changed since the last picture. The first picture points at nothing. */
export function shownNow(before: Interlocking | null, now: Interlocking): PartRequest | null {
  if (!before) return null;
  const seen = new Map((before.parts ?? []).flatMap((p) => p.requests ?? []).map((r) => [r.id, r.shown ?? null]));
  return boxOf(now).asking.find(({ request }) => !!request.shown && request.shown !== seen.get(request.id))?.request ?? null;
}

/** The request pointed at, while it still waits for its answer. */
export function pointedAt(state: Interlocking, id: number | null): PartRequest | null {
  return boxOf(state).asking.find(({ request }) => request.id === id)?.request ?? null;
}

/** A part by its id in the interlocking's state. */
export function partOf(state: Interlocking, id: string): PartShown | null {
  return (state.parts ?? []).find((p) => p.id === id) ?? null;
}

/** The streets or routes out at an end (TKL122): those of the end and those of neither. */
export function atEnd<T extends { side?: PartSide | null }>(items: T[], side: PartSide): T[] {
  return items.filter((item) => !item.side || item.side === side);
}

/** The ways inside the area at an end of the yard (RANG-01). The yard's tracks have a switch
 * street at each end: a way is at the end where it goes in on one or out from it. A dead end, as
 * a load track, has one street, and its ways are at that end. Any other way is at the end it lies
 * towards, and one the panel can't place is at both. The ways in come first, then the ways out. */
export function waysAt(part: PartShown, panel: Panel, side: PartSide): PartWay[] {
  const streets = part.streets ?? [];
  const has = (track: string | null | undefined, end: PartSide) => streets.some((street) => street.track === track && street.side === end);
  const yard = new Set(streets.map((street) => street.track).filter((track) => has(track, "left") && has(track, "right")));
  const deadEnd = (track: string | null | undefined): PartSide | null => (has(track, "left") === has(track, "right") ? null : has(track, "left") ? "left" : "right");
  const column = new Map([...panel.nodes.map((n) => [n.id, n.cell[0]] as const), ...(panel.signals ?? []).map((s) => [s.name, s.cell[0]] as const)]);
  const signals = new Map((panel.signals ?? []).map((s) => [s.name, s.toward[0]] as const));
  const columns = panel.lines.filter((line) => line.track && yard.has(line.track)).flatMap((line) => line.cells.map(([x]) => x));
  const middle = (Math.min(...columns) + Math.max(...columns)) / 2;
  const sideOf = (way: PartWay): PartSide | null => {
    const only = deadEnd(way.from_track) ?? deadEnd(way.to_track);
    if (only) return only;
    // The signals say which way the train runs; two ends without one, where they stand.
    const [start, end] = [column.get(way.start) ?? Number.NaN, column.get(way.end) ?? Number.NaN];
    const along = signals.get(way.start) || signals.get(way.end) || end - start;
    if (!along) return null;
    const east = along > 0;
    if (way.to_track && yard.has(way.to_track)) return east ? "left" : "right";
    if (way.from_track && yard.has(way.from_track)) return east ? "right" : "left";
    const at = [start, end].filter((x) => !Number.isNaN(x));
    if (!columns.length || !at.length) return null;
    return at.reduce((sum, x) => sum + x, 0) / at.length < middle ? "left" : "right";
  };
  const order = (way: PartWay) => (way.to_track && yard.has(way.to_track) ? 0 : way.from_track && yard.has(way.from_track) ? 1 : 2);
  return (part.ways ?? []).filter((way) => (sideOf(way) ?? side) === side).sort((a, b) => order(a) - order(b));
}

/** A way as its button says it: the tracks it goes between, or its ends where it has none. */
export function wayName(way: PartWay): string {
  if (way.from_track && way.to_track) return `${way.from_track} → ${way.to_track}`;
  if (way.to_track) return `In ${way.to_track}`;
  if (way.from_track) return t("{from_track} ut", { from_track: way.from_track });
  return `${way.start} → ${way.end}`;
}

/** What a press on a way does (RANG-01): it is laid at once, without asking; a laid one is
 * released after Lämna, else the screen says how. */
export type WayPress = { kind: "lay"; start: string; end: string } | { kind: "release"; route: number } | { kind: "say"; text: string };

export function wayPress(way: PartWay, giving: boolean): WayPress {
  if (way.route == null) return { kind: "lay", start: way.start, end: way.end };
  return giving ? { kind: "release", route: way.route } : { kind: "say", text: t("{wayName} ligger. Tryck Lämna för att lösa ut den.", { wayName: wayName(way) }) };
}

/** The part's approved requests: what Lämna gives back. */
export function approvedOf(part: PartShown): PartRequest[] {
  return (part.requests ?? []).filter((r) => r.state === "approved");
}

/** The part's area on the panel: its pieces, its signals, and its own and border switches. */
export function areaOf(part: PartShown): Area {
  return {
    pieces: new Set(part.pieces ?? []),
    signals: new Set(part.signals ?? []),
    switches: new Set([...(part.switches ?? []), ...(part.border ?? []).map((b) => b.switch)]),
  };
}

/** Where a train moved in Klara att skicka lands: from its place, by `step`, inside the list. */
export function stepTo(ready: Ready[], number: string, step: number): number | null {
  const at = ready.findIndex((r) => r.number === number);
  if (at < 0) return null;
  const to = at + step;
  return to < 0 || to >= ready.length ? null : to;
}

/** A train in Klara att skicka as the list says it: the part, its track and its planned time. */
export function readyLine(r: Ready, track: (name: string) => string): string {
  return [r.part_name, r.track ? track(r.track) : null].filter(Boolean).join(", ") + (r.departure ? ` · ${r.departure}` : "");
}

/** What a press on a route out does (RANG-03, RANG-09): a free one is requested; a waiting one is
 * taken back; an approved one is given back after Lämna, else the screen says how. */
export type OutPress = { kind: "request"; id: string } | { kind: "return"; request: number } | { kind: "say"; text: string };

export function outPress(out: PartRouteOut, giving: boolean): OutPress {
  if (out.request && out.state === "approved") {
    return giving ? { kind: "return", request: out.request } : { kind: "say", text: t("{name} ligger. Tryck Lämna för att lämna tillbaka den.", { name: out.name }) };
  }
  if (out.request) return { kind: "return", request: out.request };
  return { kind: "request", id: out.id };
}

/** What Lämna does: the one approved request is given back, or the one laid way released, at
 * once; with several, the next press on one chooses it (SD61). */
export type GivePress = { kind: "return"; request: number } | { kind: "release"; route: number } | { kind: "choose" } | { kind: "none" };

export function givePress(part: PartShown): GivePress {
  const found: GivePress[] = [
    ...approvedOf(part).map((r) => ({ kind: "return" as const, request: r.id })),
    ...(part.ways ?? []).flatMap((w) => (w.route == null ? [] : [{ kind: "release" as const, route: w.route }])),
  ];
  return found.length > 1 ? { kind: "choose" } : (found[0] ?? { kind: "none" });
}

/** A part's driftplats in Hubben as a small line says it (#87 del b, TKL101, TRAFIK-35): what
 * the dispatcher answered for it. None for a part that is no driftplats of its own, or while
 * TKL is not connected. */
export function placeLine(part: { id: string; name: string; own_place?: boolean | null }, places: PartPlace[] | null | undefined, connected: boolean): string | null {
  if (!part.own_place || !connected) return null;
  const found = (places ?? []).find((p) => p.part === part.id);
  if (!found) return t("{name} i Hubben: inte begärd. Anslut igen för att begära delens driftplats.", { name: part.name });
  const said: Record<string, string> = {
    waiting: t("väntar på trafikledningen"),
    approved: t("godkänd"),
    refused: t("nekad"),
    revoked: t("återkallad"),
  };
  return t("{name} i Hubben ({place}): {v}.", { name: part.name, place: found.place, v: said[found.status] ?? found.status });
}
