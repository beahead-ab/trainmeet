// The last two skins and the turntable (#84 del d): Manöver, the owner's free panel (STV-46), Foto,
// the station from above in its real shape where the trains roll (STV-06), and the turntable in
// every skin. Nothing here names a real station (RS13): the made-up Provby, and a reference
// station picked by what its data has, read from TKL's model files.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../../../contracts/tkl";
import type { FunctionShown, Interlocking, InterlockingAnswer, Manover, Panel, TrackPlan } from "./api";
import { along, ease, fotoScene, gaugeOf, hasRealForm, placeTrain, rollOf, trainKind, trainLength, trainsOf, vehicles, type Pt } from "./foto";
import { Foto } from "./Foto.tsx";
import { cleaned } from "./ManoverInstallningar";
import { nearestRail, softPanel } from "./mjuk";
import { Panelen } from "./Panelen";
import { changeScreen, ownerChoices, readScreen, skinOf, STANDARD, type Screen, type SkinId } from "./skal";
import { Stallverk12 } from "./Stallverk12";
import { drawing, filled, functionCall, lengthOf, NOTHING, routeEnds, tables, type Calls, type Filled } from "./stallverk";
import { text, type Say } from "./texter";

const say: Say = (key, vars) => text("sv", key, vars);

// Provby: the line from V, the entry signal In, switch 1 with track 1 straight on and track 2
// diverging, the exit signal Ut, a buffer stop S, and a turntable T off track 2 with two tracks.
const provby: Panel = {
  source: "engine",
  width: 30,
  height: 9,
  cell: [24, 24],
  angle: "45",
  rows: 2,
  shortened: false,
  fields: [],
  lines: [
    { piece: "a", track: null, cells: [[3, 2], [6, 2]], real: [], free: false },
    { piece: "a2", track: null, cells: [[6, 2], [10, 2]], real: [], free: false },
    { piece: "b", track: "1", cells: [[10, 2], [27, 2]], real: [], free: false },
    { piece: "c", track: "2", cells: [[10, 2], [13, 5], [20, 5]], real: [], free: false },
    { piece: "t1", track: null, cells: [[23, 5], [21, 5]], real: [], free: true },
    { piece: "t2", track: null, cells: [[24, 6], [24, 8]], real: [], free: true },
  ],
  nodes: [
    { id: "V", type: "line_exit", cell: [3, 2], real: null },
    { id: "1", type: "switch", cell: [10, 2], real: null },
    { id: "O", type: "line_exit", cell: [27, 2], real: null },
    { id: "S", type: "buffer_stop", cell: [20, 5], real: null },
    { id: "T", type: "turntable", cell: [24, 5], real: null },
  ],
  switches: [{ number: "1", type: "ordinary", node: "1", cell: [10, 2], real: null, trunk: "a2", straight: "b", diverging: "c", pieces: [], label: [10, 0.9], laid: true }],
  signals: [
    { name: "In", type: "hdvsi", node: "In", cell: [6, 2], toward: [1, 0], symbol: [6, 2], label: [6, 0.9], side: "over", planned: false, real: null, real_toward: null },
    { name: "Ut", type: "hsi", node: "Ut", cell: [24, 2], toward: [1, 0], symbol: [24, 2], label: [24, 0.9], side: "over", planned: false, real: null, real_toward: null },
  ],
  labels: [{ text: "V", kind: "exit", cell: [2.4, 2.35], anchor: "end", real: null }],
  track_names: [
    { name: "1", cell: [18, 1.4], train_number: [18.6, 0.6], real: null },
    { name: "2", cell: [18, 4.4], train_number: [18.6, 3.6], real: null },
  ],
  tables: [{ id: "T", node: "T", cell: [24, 5], radius: 1, real: null, real_radius: null }],
  platforms: [],
  building: null,
  real_box: null,
};

const plan: TrackPlan = {
  model_revision: null,
  summary: { station_id: "provby", name: "Provby", level: 2, pieces: 6, switches: 1, levers: 1, signals: 2, track_circuits: 3, station_tracks: ["Spår 1", "Spår 2"], line_exits: ["V", "O"], turntables: 1, plan: false },
  checks: { problems: [], notes: [] },
  routes: { train: 1, shunting: 0 },
  route_list: [{ kind: "train", start: "In", end: "Ut", pieces: ["a2", "b"], positions: { "1": "+" }, turntable: null }],
  panel: provby,
};

const fn = (name: string, type: FunctionShown["type"], extra: Partial<FunctionShown> = {}): FunctionShown => ({
  name,
  type,
  on: false,
  mode: null,
  modes: [],
  pieces: [],
  signals: [],
  blocked: [],
  switches: [],
  locked: {},
  at: null,
  codes: {},
  note: null,
  ...extra,
});

const turntable = fn("Vändskivan", "turntable", { at: "T", modes: [{ value: "t1", label: "Stall 1" }, { value: "t2", label: "Stall 2" }], codes: {} });
const quiet: Interlocking = {
  station_id: "provby",
  level: 2,
  model: "abc",
  revision: 1,
  problem: null,
  switches: { "1": { position: "+", control: "tkl", routes: [], protection: false, local: false, function: null, state: null, reported: null } },
  levers: { "1": "+" },
  turntables: { T: null },
  routes: [],
  trains: [{ id: 3, number: "41", call: null, section: "Spår 1", exit: null }],
  signals: { In: { aspect: "stop", end: false, blocked: false, state: null, reported: null }, Ut: { aspect: "stop", end: false, blocked: false, state: null, reported: null } },
  pieces: { b: { state: "occupied", route: null } },
  numbers: [{ number: "41", train: 3, colour: "red", section: "Spår 1", exit: null, pieces: ["b"], track: null, route: null, estimated: true }],
  exits: [{ exit: "V", outside: "v", pieces: ["a"], aspect: "stop" }],
  tracks: { "Spår 1": "1", "Spår 2": "2" },
  sections: { "Linje V": ["a"], Vx1: ["a2"], "Spår 1": ["b"], "Spår 2": ["c"] },
  functions: [fn("Signalstopp", "signal_stop", { signals: ["In"] }), turntable],
  events: [],
  last_id: 3,
  field: null,
};
const ends = routeEnds(plan.route_list ?? []);
const page = {
  level: 2,
  view: null,
  hubNote: "TKL är inte ansluten till en träff.",
  outside: null,
  journal: [],
  sounds: { request: false, coming: false, alarm: false },
  busy: false,
  onSend: () => undefined,
  onExit: () => undefined,
  onState: () => undefined,
};
const owners = (extra: Partial<Manover> = {}): Manover => ({ symbols: "85", shown: { track_names: true, switch_numbers: true, signal_ids: true, train_numbers: true, functions: true }, labels: { tracks: {}, signals: {}, switches: {} }, ...extra });
const screen = (skin: SkinId): Screen => ({ view: "all", skin, proportion: 50 });

describe("Utan adress på panelen (TKL26, STV-17)", () => {
  const manual = { ...quiet.switches!["1"]!, position: null, control: "manual", state: "without" } as const;
  const virtual = { ...quiet.signals!.In!, state: "without" } as const;
  const state: Interlocking = {
    ...quiet, level: 3,
    switches: { "1": manual, "3": { ...manual, control: "planned" }, "4": { ...manual, control: "not_laid" } },
    signals: { In: virtual, Ut: { ...virtual, state: "yellow" } },
  };
  const render = (s: Interlocking, skin: SkinId = "95", language: "sv" | "en" = "sv", manover?: Manover) =>
    renderToStaticMarkup(<Stallverk12 {...page} level={s.level} plan={plan} panel={provby} state={s}
      initial={{ plan, state: s, screen: screen(skin), language, manover }} />);

  it("shows only the manual switch and virtual signal, also with the bus disconnected", () => {
    for (const skin of ["95", "85", "59", "manover", "foto"] as const) {
      const html = render(state, skin);
      expect(html).toContain("Utan adress");
      expect(html).toContain("Manuell växel 1<");
      expect(html).toContain("Virtuell signal In<");
      expect(html).not.toContain("Okänd beläggning");
      expect(html).not.toContain("Virtuell signal Ut");
      expect(render(quiet, skin)).not.toContain("Utan adress");
    }
  });

  it("keeps a manual derailer separate from the switches", () => {
    const panel: Panel = { ...provby, derailers: [
      { number: "D1", node: "D", cell: [16, 5], real: null, label: [16, 5.45], laid: false },
    ] };
    const withStop = { ...state, switches: { ...state.switches, D1: manual } };
    const html = renderToStaticMarkup(
      <Stallverk12 {...page} level={3} plan={plan} panel={panel} state={withStop} initial={{ plan, state: withStop }} />
    );
    expect(html).toContain("Manuell spårspärr D1<");
    expect(html).toContain("Manuell växel 1<");
  });

  it("distinguishes the owner's names from the identifiers and from a missing report", () => {
    const active: Interlocking = { ...state, field: {
      mode: "pretend", since: "2026-12-17T10:00:00Z", sections: { "Spår A": null },
    } };
    const html = render(active, "manover", "en", owners({ labels: {
      tracks: {}, switches: { "1": "Norra" }, signals: { In: "23" },
    } }));
    expect(html).toContain("Without address");
    expect(html).toContain("Manual switch Norra (1)");
    expect(html).toContain("Virtual signal 23 (In)");
    expect(html).toContain("Occupancy unknown</strong> Spår A");
    expect(render(active, "85")).toContain("Manuell växel 1<");
  });

  it("omits unassigned and unconfirmed addresses, and keeps the full list behind a summary", () => {
    for (const status of ["grey", "yellow", "green", null] as const) {
      expect(render({ ...quiet, level: 3, signals: { In: { ...virtual, state: status } } })).not.toContain("Utan adress");
    }
    const signals = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["S" + (i + 1), virtual]));
    const html = render({ ...state, switches: {}, signals });
    expect(html).toMatch(/<summary>[^<]*Utan adress[^<]*20[^<]*<\/summary>/);
    expect(html).toContain("Virtuella signaler S1, S2, S3,");
    expect(html).toContain(", S19, S20<");
    expect(html).not.toContain("Manuell växel");
  });
});

describe("Givare på nivå 3 (STV-29)", () => {
  it("names only the circuits whose occupancy is unknown, on every screen", () => {
    const state: Interlocking = { ...quiet, level: 3, field: {
      mode: "pretend", since: "2026-12-17T10:00:00Z",
      sections: { "Vx1": false, "Spår A": null, "Spår B": true },
    } };
    for (const skin of ["95", "85", "59", "manover", "foto"] as const) {
      const render = (s: Interlocking) => renderToStaticMarkup(
        <Stallverk12 {...page} plan={plan} panel={provby} state={s} initial={{plan, state:s, screen:screen(skin)}} />
      );
      expect(render(state)).toContain("Okänd beläggning</strong> Spår A</p>");
      expect(render({ ...state, field: null })).not.toContain("Okänd beläggning");
      expect(render({ ...state, field: { ...state.field!, sections: { "Spår A": false } } })).not.toContain("Okänd beläggning");
    }
  });
});

describe("Fel på växel eller signal på nivå 3 (SD15)", () => {
  it("stands over the panel in the station's own words until it is right again", () => {
    const text = "Signal In visar kör, men ska visa stopp.";
    const state: Interlocking = { ...quiet, level: 3, field: {
      mode: "loconet", since: "2026-12-17T10:00:00Z", sections: { "Vx1": false },
      faults: [{ kind: "signal", name: "In", text, since: "2026-12-17T10:01:00Z" }],
    } };
    const render = (s: Interlocking) => renderToStaticMarkup(
      <Stallverk12 {...page} plan={plan} panel={provby} state={s} initial={{plan, state:s, screen:screen("85")}} />
    );
    expect(render(state)).toContain(`<p class="stv-fel" role="alert"><strong>Fel</strong> ${text}</p>`);
    expect(render({ ...state, field: { ...state.field!, faults: [] } })).not.toContain("stv-fel");
  });
});

describe("Manöver: the owner's free panel (STV-46)", () => {
  it("draws with each of the three standard skins' symbols, their very entries", () => {
    for (const symbols of ["85", "95", "59"] as const) {
      const html = renderToStaticMarkup(<Stallverk12 {...page} plan={plan} panel={provby} state={quiet} initial={{ plan, state: quiet, screen: screen("manover"), manover: owners({ symbols }) }} />);
      expect(html).toContain(`class="stv-panel skal-${symbols} skal-manover" data-symbols="${symbols}"`);
      expect(skinOf("manover", symbols)).toBe(STANDARD[symbols]);
      // Everything shown and no labels: the same drawing as the standard skin, but for its class.
      const drawn = drawing(provby, filled(quiet), new Set(), ends);
      const standard = renderToStaticMarkup(<Panelen panel={provby} drawn={drawn} skin={STANDARD[symbols]} say={say} title="Provby" />);
      const manover = renderToStaticMarkup(<Panelen panel={provby} drawn={drawn} skin={skinOf("manover", symbols)} say={say} title="Provby" owner={ownerChoices(owners({ symbols }))} />);
      expect(manover.replaceAll(" skal-manover", "").replace(` data-symbols="${symbols}"`, "")).toBe(standard);
    }
    const in59 = renderToStaticMarkup(<Stallverk12 {...page} plan={plan} panel={provby} state={quiet} initial={{ plan, state: quiet, screen: screen("manover"), manover: owners({ symbols: "59" }) }} />);
    expect(in59).toContain("data-lamp=");
    expect(in59).toContain("Manöver · stationens egen panel med symboler och färger ur 59");
    expect(in59).toContain('title="Manöver · ägarens fria panel, symboler ur 59. Ändras i Studio › Spårplan."');
  });

  it("hides what the owner turned off", () => {
    const all = renderToStaticMarkup(<Stallverk12 {...page} plan={plan} panel={provby} state={quiet} initial={{ plan, state: quiet, screen: screen("manover"), manover: owners() }} />);
    for (const shown of ['data-track-name="2"', 'data-switch-number="1"', 'data-signal-id="In"', "Panelens knappar"]) expect(all).toContain(shown);
    expect(all).not.toContain('class="tagnummer" display="none"');
    const none = owners({ shown: { track_names: false, switch_numbers: false, signal_ids: false, train_numbers: false, functions: false } });
    const html = renderToStaticMarkup(<Stallverk12 {...page} plan={plan} panel={provby} state={quiet} initial={{ plan, state: quiet, screen: screen("manover"), manover: none }} />);
    for (const hidden of ["data-track-name=", "data-switch-number=", "data-signal-id=", "Panelens knappar"]) expect(html).not.toContain(hidden);
    expect(html).toContain('class="tagnummer" display="none"');
    // The symbols and the click targets stay: the panel still works.
    expect(html).toContain('data-signal="In"');
    expect(html).toContain('aria-label="Signal In"');
    // In 85 nothing is hidden: the owner's choices are Manöver's alone.
    const in85 = renderToStaticMarkup(<Stallverk12 {...page} plan={plan} panel={provby} state={quiet} initial={{ plan, state: quiet, screen: screen("85"), manover: none }} />);
    expect(in85).toContain('data-signal-id="In"');
    expect(in85).toContain("Panelens knappar");
  });

  it("shows the owner's labels while the ids stay as they are", () => {
    const labels = { tracks: { "2": "Godsspåret" }, signals: { In: "Infart" }, switches: { "1": "V1" } };
    const html = renderToStaticMarkup(<Stallverk12 {...page} plan={plan} panel={provby} state={quiet} initial={{ plan, state: quiet, screen: screen("manover"), manover: owners({ labels }) }} />);
    expect(html).toMatch(/data-signal-id="In"[^>]*>Infart</);
    expect(html).toMatch(/data-switch-number="1"[^>]*>V1</);
    expect(html).toMatch(/data-track-name="2"[^>]*>Godsspåret</);
    expect(html).toContain('data-signal="In"');
    expect(html).toContain('aria-label="Signal Infart"');
    expect(html).toContain('aria-label="Växel V1"');
    // The interlocking's names are untouched: the drawing in logical terms is the same.
    expect(drawing(provby, filled(quiet), new Set(), ends).signals.map((s) => s.name)).toEqual(["In", "Ut"]);
    // What the settings page sends: trimmed, without empty labels or labels that repeat the id.
    expect(cleaned(owners({ labels: { tracks: { "1": " ", "2": " Godsspåret " }, signals: { In: "In" }, switches: {} } })).labels).toEqual({ tracks: { "2": "Godsspåret" }, signals: {}, switches: {} });
  });
});

describe("Track names and the numbers actually shown in each view (STV-46, STV-57)", () => {
  const here = { ...quiet.numbers![0]!, track: "1", estimated: false };
  const ahead = { ...here, colour: "green" as const, track: "2", section: "Spår 2", pieces: ["c"] };
  const state = filled({ ...quiet, numbers: [here, ahead] });
  const drawn = drawing(provby, state, new Set(), ends);
  const one = 'data-track-name="1"';
  const two = 'data-track-name="2"';

  it("keeps the name of the expected track in 59 without affecting the other skins", () => {
    for (const id of ["85", "59", "95"] as const) {
      const html = renderToStaticMarkup(<Panelen panel={provby} drawn={drawn} skin={skinOf(id)} say={say} />);
      expect(html).not.toContain(one);
      expect(html.includes(two)).toBe(id === "59");
      expect(html.includes('data-colour="green"')).toBe(id !== "59");
    }
  });

  it.each(["59", "85", "95"] as const)("honours the owner's names with symbols from %s", (symbols) => {
    const custom = ownerChoices(owners({ labels: { tracks: { "1": "Lastspår", "2": "Godsspåret" }, switches: {}, signals: {} } }));
    const render = (track_names: boolean, train_numbers: boolean) => renderToStaticMarkup(
      <Panelen panel={provby} drawn={drawn} skin={skinOf("manover", symbols)} say={say}
        owner={{ ...custom, shown: { ...custom.shown, track_names, train_numbers } }} />
    );
    const names = render(true, false);
    expect(names).toMatch(symbols === "59" ? /data-track-name="1"[^>]*>LASTSPÅR</ : /data-track-name="1"[^>]*>Lastspår</);
    expect(names).toMatch(symbols === "59" ? /data-track-name="2"[^>]*>GODSSPÅRET</ : /data-track-name="2"[^>]*>Godsspåret</);
    expect(render(false, false)).not.toContain("data-track-name=");
    expect(render(true, true)).not.toContain(one);
    expect(render(true, true).includes(two)).toBe(symbols === "59");
  });

  it("keeps the Foto sign until a numbered train can be drawn there and restores it after departure", () => {
    const p: Panel = {
      ...provby,
      real_box: [0, 0, 1200, 300],
      lines: provby.lines.map(l => l.track ? { ...l, real: [[0, +l.track * 100], [1200, +l.track * 100]] } : l),
      track_names: provby.track_names!.map(t => ({ ...t, real: [600, +t.name * 100] })),
    };
    const render = (...numbers: Filled["numbers"]) => {
      const now = filled({ ...quiet, numbers });
      return renderToStaticMarkup(<Foto panel={p} drawn={drawing(p, now, new Set(), ends)} state={now} skin={skinOf("foto")} say={say} />);
    };
    expect(render(here, ahead)).not.toContain(one);
    expect(render(here, ahead)).toContain(two);
    const arrived = render({ ...ahead, colour: "red" });
    expect(arrived).toContain(one);
    expect(arrived).not.toContain(two);
    expect(render({ ...here, pieces: [] })).toContain(one);
    expect(render({ ...here, number: null })).toContain(one);
    expect(render()).toContain(two);
  });
});

// --- Foto ----------------------------------------------------------------------------------------

type Model = components["schemas"]["trainmeet.station-model-1"];
const MODELS = import.meta.glob<Model>("../../../tkl/referens/*.tkl.json", { eager: true, import: "default" });

/** A panel for Foto from a model: its pieces in their real shape, the nodes, the signals and the
 * switches where the drawing has them. Foto reads only the real shape, so the grid is a stand-in. */
function realPanel(model: Model): Panel {
  const at = new Map<string, Pt>();
  for (const p of model.pieces) {
    const g = (p.geometry ?? []) as Pt[];
    if (g.length < 2) continue;
    at.set(p.start, g[0] as Pt);
    at.set(p.end, g[g.length - 1] as Pt);
  }
  const all = model.pieces.flatMap((p) => (p.geometry ?? []) as Pt[]);
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const box: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const toward = (piece: string, node: string): [number, number] | null => {
    const p = model.pieces.find((x) => x.id === piece);
    const g = (p?.geometry ?? []) as Pt[];
    if (!p || g.length < 2) return null;
    const [a, b] = p.end === node ? [g[g.length - 2] as Pt, g[g.length - 1] as Pt] : [g[1] as Pt, g[0] as Pt];
    const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / n, (b[1] - a[1]) / n];
  };
  return {
    source: "engine",
    width: 10,
    height: 4,
    cell: [24, 24],
    angle: "45",
    rows: 1,
    shortened: false,
    fields: [],
    lines: model.pieces.map((p) => ({ piece: p.id, track: p.track ?? null, cells: [[0, 0], [1, 0]], real: (p.geometry ?? []) as Pt[], free: false })),
    nodes: model.nodes.map((n) => ({ id: n.id, type: n.type, cell: [0, 0], real: at.get(n.id) ?? null })),
    switches: (model.switches ?? []).map((s) => ({ number: s.number, type: s.type, node: s.node, cell: [0, 0], real: at.get(s.node) ?? null, trunk: s.trunk ?? null, straight: s.straight ?? null, diverging: s.diverging ?? null, pieces: [], label: [0, -1], laid: true })),
    signals: (model.signals ?? []).map((s) => ({ name: s.name, type: s.type, node: s.node, cell: [0, 0], toward: [1, 0], symbol: [0, 0], label: [0, -1], side: "over", planned: s.planned ?? false, real: at.get(s.node) ?? null, real_toward: toward(s.approach, s.node) })),
    labels: [],
    track_names: [],
    tables: [],
    platforms: [],
    building: null,
    real_box: box,
  };
}

/** The reference station drawn by the engine, with track circuits and the largest real shape. */
function referenceStation(): Model {
  const found = Object.values(MODELS).filter((m) => !m.panel && (m.track_circuits ?? []).length > 0 && m.pieces.every((p) => (p.geometry ?? []).length > 1));
  const width = (m: Model) => {
    const xs = m.pieces.flatMap((p) => (p.geometry ?? []).map((q) => q[0]));
    return Math.max(...xs) - Math.min(...xs);
  };
  const best = found.sort((a, b) => width(b) - width(a))[0];
  if (!best) throw new Error("no reference station drawn by the engine with track circuits");
  return best;
}

/** A track's pieces in the order they lie, from one end: by the nodes they share. */
function ordered(model: Model, ids: string[]): string[] {
  const pieces = model.pieces.filter((p) => ids.includes(p.id));
  const count = (node: string) => pieces.filter((p) => p.start === node || p.end === node).length;
  let here = pieces.find((p) => count(p.start) === 1 || count(p.end) === 1) ?? pieces[0];
  if (!here) return [];
  let node = count(here.start) === 1 ? here.end : here.start;
  const found = [here.id];
  for (;;) {
    const next = pieces.find((p) => !found.includes(p.id) && (p.start === node || p.end === node));
    if (!next) return found;
    found.push(next.id);
    node = next.start === node ? next.end : next.start;
    here = next;
  }
}

/** A train route over a station track's pieces, split in two sections, with train 41 in the
 * first and goods train 9103 on another track. */
function onTheRoute(model: Model, at: 0 | 1): Interlocking {
  const [track, other] = (model.station_tracks ?? []).filter((t) => (t.pieces ?? []).length >= 2) as [NonNullable<Model["station_tracks"]>[number], NonNullable<Model["station_tracks"]>[number]];
  const pieces = ordered(model, track.pieces ?? []);
  const half = Math.ceil(pieces.length / 2);
  const sections = [
    { section: "Först", pieces: pieces.slice(0, half), released: at > 0 },
    { section: "Sist", pieces: pieces.slice(half), released: false },
  ];
  const here = sections[at] as (typeof sections)[number];
  return {
    ...quiet,
    station_id: model.station_id,
    switches: {},
    turntables: {},
    routes: [{ id: 7, kind: "train", start: "A", end: "B", chain: null, sections, positions: {}, locked: {}, protection: [], crossings: [], turntable: null, train: 3, at, aspect: "proceed", held: null, passed: [], leaves: null, enters: null, set_at: "2026-11-18T12:00:00Z", waiting: [], waiting_since: null, came_from: null, part: null, request: null }],
    trains: [
      { id: 3, number: "41", call: null, section: here.section, exit: null },
      { id: 4, number: "9103", call: null, section: "Gods", exit: null },
    ],
    signals: {},
    pieces: Object.fromEntries([...pieces.map((p) => [p, { state: "train", route: 7 }] as const), ...here.pieces.map((p) => [p, { state: "occupied", route: 7 }] as const)]),
    numbers: [
      { number: "41", train: 3, colour: "red", section: here.section, exit: null, pieces: here.pieces, track: null, route: 7, estimated: true },
      { number: "9103", train: 4, colour: "red", section: "Gods", exit: null, pieces: other.pieces ?? [], track: null, route: null, estimated: true },
    ],
    exits: [],
    functions: [],
  };
}

describe("Spårens form (STD-12, TKL42)", () => {
  const p = realPanel(referenceStation());
  const frame = (panel: Panel, settings: Screen, language: "sv" | "en" = "sv") => renderToStaticMarkup(
    <Stallverk12 {...page} plan={plan} panel={panel} state={quiet}
      initial={{ plan, state: quiet, screen: settings, language }} />,
  );

  it("offers the grid's own fields even at normal cell spacing, only on the schematic panel (#979)", () => {
    const wide = { ...p, fields: [
      { name: "Fält 1", start: 0, end: 72 },
      { name: "Fält 2", start: 72, end: 134 },
      { name: "Depån", start: 134, end: 163 },
    ] };
    const saved = structuredClone(wide);
    for (const skin of ["85", "95", "59", "manover"] as const) {
      const normal = frame(wide, screen(skin));
      expect(normal).toContain(">Fält 1</button>");
      expect(normal).toContain(">Fält 2</button>");
      expect(normal).toContain(">Depån</button>");
      expect(normal).toContain("Närbild");
      expect(normal).toContain('aria-pressed="true">Hela stationen');
      expect(frame(wide, { ...screen(skin), form: "soft" })).not.toContain(">Fält 1</button>");
    }
    expect(frame(wide, screen("95"), "en")).toContain(">Field 2</button>");
    expect(frame(wide, screen("foto"))).not.toContain(">Fält 1</button>");
    expect(frame(p, screen("95"))).not.toContain(">Fält 1</button>");
    expect(wide).toEqual(saved);
  });

  it.each(["85", "95", "59", "manover"] as const)("uses the grid first and shows the drawing in %s", skin => {
    const normal = frame(p, screen(skin));
    expect(normal).toContain('aria-pressed="true">Schematisk');
    expect(normal).toContain('data-form="schematic"');
    const soft = frame(p, { ...screen(skin), form: "soft" });
    expect(soft).toContain('data-form="soft"');
    expect(soft).toContain('aria-pressed="true">Mjuk');
    expect(soft).toContain('Hela stationen');
    expect(soft).toContain('Närbild');
    expect(soft).not.toContain("NaN");
    expect(soft).not.toContain("Infinity");
    expect(soft.match(/data-signal-id=/g)).toHaveLength(p.signals!.length);
  });

  it("uses the measured curve and retains train colours, sections and owner choices without changing the model", () => {
    const saved = structuredClone(p);
    const soft = softPanel(p)!;
    const [x, y] = p.real_box!;
    const scale = gaugeOf(p) * 1.2;
    for (const line of soft.panel.lines) {
      expect(line.cells).toEqual(line.real!.map(([a, b]) => [(a - x) / scale, (b - y) / scale]));
    }
    const state = filled(onTheRoute(referenceStation(), 0));
    const route = new Set<string>();
    const actual = drawing(soft.panel, state, route, ends);
    const original = drawing(p, state, route, ends);
    expect(actual.lines.map(l => [l.piece, l.state])).toEqual(original.lines.map(l => [l.piece, l.state]));
    expect(actual.numbers.map(n => [n.number, n.colour])).toEqual([["41", "red"], ["9103", "red"]]);
    const first = p.signals![0]!.name;
    const owner = owners({ symbols: "95", labels: { ...owners().labels, signals: { [first]: "Syd" } } });
    owner.shown = { ...owners().shown!, train_numbers: false, switch_numbers: false };
    const html = renderToStaticMarkup(<Panelen panel={soft.panel} soft={soft} drawn={actual} skin={skinOf("95")} say={say} owner={ownerChoices(owner)} />);
    expect(html).toContain("Syd");
    expect(html).not.toContain("data-jump-train=");
    expect(html).not.toContain("data-number=");
    expect(html).not.toContain("data-switch-number=");
    expect(p).toEqual(saved);
  });

  it("offers only current, visible numbers, in the skin's notation, even when the goal has a number", () => {
    const soft = softPanel(p)!;
    const state = filled(onTheRoute(referenceStation(), 0));
    const red = state.numbers[0]!;
    const other = state.numbers[1]!;
    const frame = (skin: "85" | "95" | "59" | "foto", numbers = state.numbers) => {
      const current = { ...state, numbers };
      const drawn = drawing(soft.panel, current, new Set(), ends);
      const props = { panel: soft.panel, skin: skinOf(skin), say, drawn };
      return renderToStaticMarkup(skin === "foto" ? <Foto {...props} state={current} /> : <Panelen {...props} soft={soft} />);
    };
    for (const skin of ["85", "95", "59", "foto"] as const) {
      const both = frame(skin, [{ ...other, colour: "green" }, red, other]);
      expect(both.match(/data-jump-train=/g)).toHaveLength(2);
      expect(both).toContain(skin === "85" ? "Visa tåg 00041 i närbild" : "Visa tåg 41 i närbild");
      expect(frame(skin, [{ ...red, colour: "green" }, { ...other, number: null }])).not.toContain("data-jump-train=");
      expect(frame(skin, [])).not.toContain("data-jump-train=");
    }
  });

  it("shows one inert overview of the track and its current states in a close-up only", () => {
    const state = filled(onTheRoute(referenceStation(), 0));
    const drawn = drawing(p, state, new Set(), ends);
    const photo = (zoom: "near" | "whole") => renderToStaticMarkup(<Foto panel={p} state={state} zoom={zoom} drawn={drawn} skin={skinOf("foto")} say={say} />);
    const near = photo("near");
    expect(near.match(/aria-label="Översikt av hela stationen"/g)).toHaveLength(1);
    expect(near).toContain('data-mini-state="occupied"');
    expect(near).toContain('data-mini-state="train"');
    expect(near.match(/data-mini-state=/g)).toHaveLength(p.lines.length);
    expect(photo("whole")).not.toContain('data-mini-state=');
    expect(frame(p, { ...screen("95"), form: "soft" })).not.toContain('data-mini-state=');
  });

  it("centres on the track in a bend and avoids showing an incomplete control panel", () => {
    const line = p.lines[0]!;
    expect(nearestRail([{ ...line, cells: [[1, 5], [2, 7], [22, 7], [23, 5]] }], [12, 3])).toEqual([12, 7]);
    expect(softPanel({ ...p, nodes: p.nodes.map(n => ({ ...n, real: null })) })).toBeNull();
    const flat: Panel = { ...p, lines: [{ ...line, real: [[0, 0], [0, 0]] }, ...p.lines.slice(1)] };
    expect(softPanel(flat)?.missing.has(line.piece)).toBe(true);
    expect(frame(flat, { ...screen("95"), form: "soft" })).toContain("Utan egen längd");
  });

  it("keeps the choice local to a screen and recognises old settings", () => {
    const kept = new Map<string, string>();
    const local = { setItem: (k: string, v: string) => kept.set(k, v), getItem: (k: string) => kept.get(k) ?? null };
    changeScreen(1, screen("85"), { form: "soft" }, local);
    expect(readScreen(1, local).form).toBe("soft");
    expect(readScreen(2, local).form).toBeUndefined();
    expect(readScreen(1, { getItem: () => '{"form":"unknown"}' }).form).toBeUndefined();
    expect(frame(p, screen("foto"))).not.toContain(">Schematisk<");
    const noDrawing = frame(provby, { ...screen("95"), form: "soft" });
    expect(noDrawing).toContain('data-form="schematic"');
    expect(noDrawing).toContain("Mjuk kräver en ritning");
    expect(frame(p, { ...screen("59"), form: "soft" }, "en")).toContain("Schematic");
  });
});

describe("Foto: the station from above in its real shape (STV-06, STV-18)", () => {
  const model = referenceStation();
  const panel = realPanel(model);

  it.each([null, 16.5])("gives each switch at a common joint its own numbered key, gauge %s", (gauge) => {
    const sample = panel.switches![0]!;
    const at: Pt = [300, 160];
    const alone: Pt = [460, 160];
    const switches = ["172", "174", "173", "7"].map((number, i) => ({
      ...sample, number, real: i === 3 ? alone : at,
    }));
    const state = filled(quiet);
    const positions = (reverse: boolean) => {
      const p = { ...panel, switches: reverse ? [...switches].reverse() : switches };
      const drawn = drawing(p, state, new Set(), new Set());
      const scene = fotoScene(p, drawn, state, { gauge, boards: [] })!;
      const keys = scene.switches.filter((s) => s.number !== "7");
      expect(keys).toHaveLength(3);
      const u = scene.u;
      for (const s of keys) {
        expect(s.at).toEqual(at);
        expect(Math.hypot(s.label[0] - at[0], s.label[1] - at[1])).toBeGreaterThan(20 * u);
        for (const other of keys) {
          if (other !== s) expect(Math.abs(s.label[0] - other.label[0])).toBeGreaterThan(30 * u);
        }
      }
      const html = renderToStaticMarkup(<Foto panel={p} drawn={drawn} state={state} skin={skinOf("foto")} say={say} />);
      expect(html.match(/data-switch-joint=/g)).toHaveLength(1);
      expect(html.match(/data-switch-key=/g)).toHaveLength(3);
      expect(html).toContain('aria-label="Växel 7"');
      expect(html).not.toContain('data-switch-key="7"');
      return Object.fromEntries(keys.map((s) => [s.number, s.label]));
    };
    expect(positions(true)).toEqual(positions(false));
  });

  it.each([null, 16.5])("leaves room for white signs, lamps and exits with gauge %s", (gauge) => {
    const sample = panel.signals![0]!;
    const end: Panel = {
      ...panel,
      signals: [134, 184, 236].flatMap((y, i) => [
        { ...sample, type: "hsi" as const, name: "A" + (2 + i), real: [0, y], real_toward: [1, 0] },
        { ...sample, type: "hsi" as const, name: "UtA" + (2 + i), real: [0, y], real_toward: [-1, 0] },
      ]),
      labels: [134, 184, 236].map((y, i) => ({ text: "A" + (2 + i), kind: "exit", anchor: "end", cell: [0, 0], real: [-62, y] })),
    };
    for (const p of [end, ...Object.values(MODELS).map(realPanel)]) {
      const state = filled(quiet);
      const drawn = drawing(p, state, new Set(), new Set());
      const { signals, labels, u } = fotoScene(p, drawn, state, { gauge, boards: [] })!;
      const rects: { name: string; at: Pt; w: number; h: number }[] = [];
      const add = (name: string, at: Pt, w: number, h: number) => {
        for (const r of rects) {
          const x = Math.abs(at[0] - r.at[0]) / u - (w + r.w) / 2;
          const y = Math.abs(at[1] - r.at[1]) / u - (h + r.h) / 2;
          expect(Math.max(x, y), name + " / " + r.name).toBeGreaterThan(0);
        }
        rects.push({ name, at, w, h });
      };
      for (const s of signals) {
        const [dx, dy] = s.heading;
        const lamp = (at: Pt, w: number, h: number) => add("Lamp " + s.name, at, w * Math.abs(dx) + h * Math.abs(dy), h * Math.abs(dx) + w * Math.abs(dy));
        add(s.name, s.sign, 6 * s.name.length + 7, 11);
        if (s.type !== "dvsi") lamp(s.post, 9, 6);
        if (s.type === "dvsi" || s.type === "hdvsi") lamp([s.post[0] - 12 * u * dx, s.post[1] - 12 * u * dy], 6, 5);
      }
      for (const l of labels) if (l.kind === "exit") add(l.text, l.at, 6.2 * l.text.length + 12, 15);
    }
  });

  it("keeps every signal reachable even where two pieces have zero length in the drawing", () => {
    const state = filled(quiet);
    for (const m of Object.values(MODELS)) {
      const p = realPanel(m);
      const drawn = drawing(p, state, new Set(), new Set());
      const { signals, switches, points, u, box: [x, y, w, h] } = fotoScene(p, drawn, state)!;
      for (const s of signals) {
        expect(s.track).toEqual(p.signals!.find(t => t.name === s.name)!.real);
        const [bx, by] = s.button;
        expect(Math.min(bx - x, x + w - bx, by - y, y + h - by)).toBeGreaterThanOrEqual(13 * u);
        for (const other of signals) {
          if (s === other) continue;
          expect(Math.hypot(bx - other.button[0], by - other.button[1]), s.name + " / " + other.name).toBeGreaterThan(26 * u);
        }
        for (const { at } of [...switches, ...points]) {
          expect(Math.hypot(bx - at[0], by - at[1]), s.name).toBeGreaterThan(13 * u);
        }
      }
    }
  });

  it.each([[1, 0], [0, 1], [0.6, -0.8]])("selects the visible signal of an opposing pair along (%s, %s)", (x, y) => {
    const signal = panel.signals![0]!;
    const p: Panel = {
      ...panel,
      signals: [
        { ...signal, name: "A7", real: [500, 500], real_toward: [x, y] },
        { ...signal, name: "UtA7", real: [500, 500], real_toward: [-x, -y] },
      ],
    };
    const state = filled(quiet);
    const drawn = drawing(p, state, new Set(), new Set());
    const u = fotoScene(p, drawn, state)!.u;
    const target = { end: "UtA7", kind: "train" as const, via: [], pieces: [], possible: true, reason: null, route: null };
    const html = renderToStaticMarkup(
      <Foto panel={p} drawn={drawn} state={state} skin={skinOf("foto")} say={say}
        choice={{ start: "A7", kind: "train", kinds: ["train"], targets: [target] }} chosen={{ id: 1, start: "UtA7" }} />,
    );
    const centre = (element: string) => {
      const match = html.slice(html.indexOf(element)).match(/cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/);
      expect(html).toContain(element);
      return match!.slice(1).map(Number) as [number, number, number];
    };
    for (const [name, direction] of [["A7", 1], ["UtA7", -1]] as const) {
      const [cx, cy, radius] = centre(`aria-label="Signal ${name}"`);
      // The lamp and sign are on this side of the track, the other signal is opposite.
      for (const offset of [11, 20]) {
        const dx = direction * (9 * x + offset * y) * u;
        const dy = direction * (9 * y - offset * x) * u;
        expect(Math.hypot(cx - 500 - dx, cy - 500 - dy)).toBeLessThan(radius);
        expect(Math.hypot(cx - 500 + dx, cy - 500 + dy)).toBeGreaterThan(radius);
      }
      for (const mark of name === "A7" ? ["start"] : ["goal", "chosen"]) {
        expect(centre(`data-${mark}="${name}"`).slice(0, 2)).toEqual([cx, cy]);
      }
    }
  });

  it("fits the whole station to the available height without shrinking the pannable close-up", () => {
    const state = filled(quiet);
    const drawn = drawing(panel, state, new Set(), new Set());
    const show = (zoom: "near" | "whole") => renderToStaticMarkup(
      <Foto panel={panel} state={state} drawn={drawn} skin={skinOf("foto")} say={say} height="30vh" zoom={zoom} />
    ).match(/<svg class="stv-panel skal-foto"[^>]+>/)?.[0];
    expect(show("whole")).toContain("max-height:calc(30vh - 2px)");
    expect(show("whole")).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(show("near")).not.toContain("max-height");
    expect(show("near")).toContain("max-width:none");
  });

  it("keeps the entire pit in frame even when its centre is at the edge of the track drawing", () => {
    const [x, y, w, h] = panel.real_box!;
    const p: Panel = {
      ...panel,
      tables: [{ id: "T", node: "T", cell: [0, 0], radius: 2, real: [x + w, y], real_radius: 200 }],
    };
    const state = filled(quiet);
    const drawn = drawing(p, state, new Set(), new Set());
    const [left, top, width, height] = fotoScene(p, drawn, state)!.box;
    expect(top).toBeLessThan(y - 200);
    expect(left + width).toBeGreaterThan(x + w + 200);
    expect(left).toBeLessThan(x);
    expect(top + height).toBeGreaterThan(y + h);
  });

  it("draws rails, sleepers and ballast from the real geometry, at the station's own gauge", () => {
    expect(hasRealForm(panel)).toBe(true);
    // H0: parallel tracks about 56 mm apart give the 16.5 mm gauge (the reference pages' FOTO_G).
    expect(gaugeOf(panel)).toBeGreaterThan(15);
    expect(gaugeOf(panel)).toBeLessThan(18);
    const state = filled(onTheRoute(model, 0));
    const html = renderToStaticMarkup(<Foto panel={panel} drawn={drawing(panel, state, new Set(), new Set())} state={state} skin={skinOf("foto")} say={say} />);
    expect(html).toContain('class="stv-panel skal-foto"');
    expect(html.match(/class="ral"/g)?.length).toBe(2 * model.pieces.length);
    expect(html).toContain('stroke="#bdb8ad"');
    expect(html).toContain('fill="url(#foto-gras)"');
    // The glow and the band: green for the train route, red where the train is.
    expect(html).toMatch(/data-state="train"[^>]*stroke="#3ee07a"/);
    expect(html).toMatch(/data-state="occupied"[^>]*stroke="#ff4b3e"/);
    // The signals from above with their names on white signs; red at stop.
    expect(html).toContain(`data-signal-id="${model.signals?.[0]?.name}"`);
    expect(html).toContain('fill="#ff3b30"');
  });

  it("draws the trains on their sections, a passenger train short and rounded, a goods train longer and square, the number on the roof", () => {
    expect([trainKind("41"), trainKind("9103"), trainKind("3795"), trainKind(null)]).toEqual(["passenger", "goods", "passenger", "shunt"]);
    expect(vehicles("passenger")).toHaveLength(3);
    expect(vehicles("goods")).toHaveLength(6);
    expect(trainLength("goods")).toBeGreaterThan(trainLength("passenger"));
    const state = filled(onTheRoute(model, 0));
    const html = renderToStaticMarkup(<Foto panel={panel} drawn={drawing(panel, state, new Set(), new Set())} state={state} skin={skinOf("foto")} say={say} />);
    const train = html.slice(html.indexOf('data-train="41"'), html.indexOf('data-train="9103"'));
    expect(train).toContain(">41</text>");
    expect(train).toContain('fill="#ebeae5"');
    expect(train.match(/fill="#b3262b"/g)?.length).toBe(6);
    const goods = html.slice(html.indexOf('data-train="9103"'));
    expect(goods).toContain(">9103</text>");
    expect(goods).toContain('fill="#d0471f"');
    // On its section: the train's centre lies on the section's real geometry.
    const [shown] = trainsOf(panel, state);
    expect(shown?.number).toBe("41");
    const centre = along(shown?.path ?? [], shown?.at ?? 0).at;
    const first = onTheRoute(model, 0).numbers?.[0]?.pieces ?? [];
    const near = Math.min(...first.flatMap((p) => (panel.lines.find((l) => l.piece === p)?.real ?? []) as Pt[]).map((q) => Math.hypot(q[0] - centre[0], q[1] - centre[1])));
    expect(near).toBeLessThan(gaugeOf(panel) * 10);
  });

  it("rolls the train with Kör from the section it was on to the next, along the route's pieces", () => {
    const u = gaugeOf(panel) / 8.6;
    const before = trainsOf(panel, filled(onTheRoute(model, 0))).find((t) => t.number === "41");
    const after = trainsOf(panel, filled(onTheRoute(model, 1))).find((t) => t.number === "41");
    if (!before || !after) throw new Error("no train 41");
    const start = along(before.path, before.at).at;
    const end = along(after.path, after.at).at;
    expect(Math.hypot(end[0] - start[0], end[1] - start[1])).toBeGreaterThan(50);
    const roll = rollOf(before, after, u);
    if (!roll) throw new Error("no roll");
    expect(roll.to).toBeGreaterThan(roll.from);
    const from = along(roll.path, roll.from).at;
    const to = along(roll.path, roll.to).at;
    expect(Math.hypot(from[0] - start[0], from[1] - start[1])).toBeLessThan(1);
    expect(Math.hypot(to[0] - end[0], to[1] - end[1])).toBeLessThan(1);
    // Halfway in time, halfway along the way, on the route's pieces.
    const mid = roll.from + (roll.to - roll.from) * ease(0.5);
    expect(mid).toBeCloseTo((roll.from + roll.to) / 2);
    const cars = placeTrain("passenger", roll.path, mid, u);
    expect(cars).toHaveLength(3);
    expect(lengthOf(roll.path)).toBeGreaterThan(roll.to - roll.from);
    expect([ease(0), ease(1)]).toEqual([0, 1]);
  });

  it("greys Foto for a station without the real shape, with the reason, and sends nothing", () => {
    expect(hasRealForm(provby)).toBe(false);
    const html = renderToStaticMarkup(<Stallverk12 {...page} plan={plan} panel={provby} state={quiet} initial={{ plan, state: quiet, screen: screen("foto") }} />);
    expect(html).toContain("Foto kräver stationens verkliga form (från CAD)");
    expect(html).toContain('class="stv-ram skal-foto gratt"');
    expect(html).not.toContain("<svg class=\"stv-panel");
    expect(fotoScene(provby, drawing(provby, filled(quiet), new Set(), ends), filled(quiet))).toBeNull();
    // The rest of the page is there, as in every skin.
    expect(html).toContain('id="kol-klarering"');
    expect(html).toContain("Panelens knappar");
  });
});

describe("A skin change sends nothing (STV-18)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("changes only this screen's settings, in every skin, and the drawing stays the same", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const kept = new Map<string, string>();
    const storage = { setItem: (k: string, v: string) => void kept.set(k, v) };
    let settings: Screen = screen("85");
    const before = drawing(provby, filled(quiet), new Set(), ends);
    for (const skin of ["manover", "foto", "95", "59", "85"] as const) {
      settings = changeScreen(1, settings, { skin }, storage);
      expect(settings.skin).toBe(skin);
      expect(JSON.parse(kept.get("tkl.skarm.1") ?? "{}").skin).toBe(skin);
      renderToStaticMarkup(<Stallverk12 {...page} plan={plan} panel={provby} state={quiet} initial={{ plan, state: quiet, screen: settings, manover: owners() }} />);
      expect(drawing(provby, filled(quiet), new Set(), ends)).toEqual(before);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("The turntable in the panel (RS4, STV-04)", () => {
  const turned = (piece: string | null): Filled => filled({ ...quiet, turntables: { T: piece } });

  it.each([-1, 1])("keeps names apart on a fan of stall tracks on side %s", (side) => {
    const stops: Pt[] = [0.12, 0.4, 0.62, 0.86].map(a => [24 + side * 2.5 * Math.cos(a), 5 + 2.5 * Math.sin(a)]);
    const panel: Panel = {
      ...provby,
      source: "engine",
      lines: [...provby.lines, ...stops.map((at, i) => ({ piece: "s" + i, track: null, cells: [[24, 5] as Pt, at], free: true }))],
      nodes: [...provby.nodes, ...stops.map((cell, i) => ({ id: "Stall" + i, type: "buffer_stop" as const, cell, real: null }))],
      labels: stops.map(([x, y], i) => ({ kind: "point", text: "Stall" + i, cell: [x + 0.8 * side, y + 0.3], anchor: side < 0 ? "end" : "start", real: null })),
    };
    const saved = JSON.stringify(panel);
    const drawn = drawing(panel, turned(null), new Set(), ends);
    const names = (id: SkinId) => {
      const html = renderToStaticMarkup(<Panelen panel={panel} drawn={drawn} skin={skinOf(id)} say={say} />);
      return Array.from(html.matchAll(/<text [^>]* y="([.0-9]+)"[^>]*>Stall(\d)<\/text>/gi), m => Number(m[1]));
    };
    for (const skin of ["85", "95", "59"] as const) {
      const rows = names(skin);
      expect(rows).toHaveLength(stops.length);
      for (let i = 1; i < rows.length; i++) expect(rows[i]! - rows[i - 1]!).toBeGreaterThan(0.9 * panel.cell[1]);
    }
    expect(JSON.stringify(panel)).toEqual(saved);
  });

  it("selects the turntable by its route name at its own node, in both directions and in Foto", () => {
    const panel: Panel = {
      ...provby,
      lines: provby.lines.map((l) => l.piece === "t1" ? { ...l, real: [[800, 250], [1100, 250]] } : l),
      real_box: [0, 0, 1500, 500],
      tables: [{ id: "Vändskivan", node: "T", cell: [24, 5], radius: 1, real: [1200, 250], real_radius: 100 }],
    };
    const state = filled({ ...quiet, turntables: { Vändskivan: "t1" } });
    for (const [start, end] of [["S", "Vändskivan"], ["Vändskivan", "S"]] as const) {
      const drawn = drawing(panel, state, new Set(), routeEnds([{ start, end }]));
      expect(drawn.points.map((p) => p.name)).toEqual(["S", "Vändskivan"]);
      expect(drawn.points[1]?.cell).toEqual([24, 5]);
      expect(fotoScene(panel, drawn, state)?.points).toEqual([{ name: "Vändskivan", at: [1200, 250] }]);
      const schematics = renderToStaticMarkup(<Panelen panel={panel} drawn={drawn} skin={skinOf("95")} say={say} onTable={() => undefined} />);
      const foto = renderToStaticMarkup(<Foto panel={panel} drawn={drawn} state={state} skin={skinOf("foto")} say={say} onTable={() => undefined} />);
      for (const html of [schematics, foto]) {
        expect(html.match(/aria-label="Mål Vändskivan"/g)).toHaveLength(1);
        expect(html).not.toContain('aria-label="Mål T"');
        expect(html).toContain('aria-label="Vrid Vändskivan mot Stall 1"');
      }
    }
    // A bridge that only carries a through route can still turn, but is not a route end.
    const through = drawing(panel, state, new Set(), ends);
    expect(through.points).toEqual([]);
    expect(through.tables[0]?.function).toBe("Vändskivan");
    const same = drawing(provby, turned("t1"), new Set(), new Set(["T"]));
    expect(same.points.map((p) => p.name)).toEqual(["T"]);
  });

  it("draws the pit and the bridge at the angle of the track it points at, in every skin", () => {
    const [toStall1] = tables(provby, turned("t1"));
    const [toStall2] = tables(provby, turned("t2"));
    const [unknown] = tables(provby, turned(null));
    expect(toStall1).toMatchObject({ id: "T", piece: "t1", known: true, toward: [-1, 0], function: "Vändskivan" });
    expect(toStall2).toMatchObject({ piece: "t2", known: true, toward: [0, 1] });
    expect(unknown).toMatchObject({ piece: null, known: false, toward: [-1, 0] });
    for (const id of ["85", "95", "59"] as const) {
      const html = renderToStaticMarkup(<Panelen panel={provby} drawn={drawing(provby, turned("t2"), new Set(), ends)} skin={skinOf(id)} say={say} onTable={() => undefined} />);
      expect(html).toContain('data-turntable="T" data-bridge="t2" data-angle="270"');
      expect(html).toMatch(/<circle cx="576" cy="120" r="24"/);
      expect(html).toContain('aria-label="Vrid Vändskivan mot Stall 1"');
      expect(html).toContain('aria-label="Vrid Vändskivan mot Stall 2"');
    }
    const first = renderToStaticMarkup(<Panelen panel={provby} drawn={drawing(provby, turned("t1"), new Set(), ends)} skin={skinOf("85")} say={say} />);
    expect(first).toContain('data-bridge="t1" data-angle="180"');
    const dashed = renderToStaticMarkup(<Panelen panel={provby} drawn={drawing(provby, turned(null), new Set(), ends)} skin={skinOf("85")} say={say} />);
    expect(dashed).toMatch(/class="brygga"[^>]*stroke-dasharray=/);
    // A set route over the turntable holds the bridge, in the route's colour.
    const held = filled({ ...quiet, turntables: { T: "t1" }, routes: [{ id: 9, kind: "shunting", start: "In", end: "S", chain: null, sections: [{ section: "Spår 2", pieces: ["c", "t1"], released: false }], positions: {}, locked: {}, protection: [], crossings: [], turntable: "t1", train: null, at: -1, aspect: "shunt", held: null, passed: [], leaves: null, enters: null, set_at: "2026-11-18T12:00:00Z", waiting: [], waiting_since: null, came_from: null, part: null, request: null }] });
    expect(tables(provby, held)[0]?.held).toBe("shunting");
    expect(renderToStaticMarkup(<Panelen panel={provby} drawn={drawing(provby, held, new Set(), ends)} skin={skinOf("85")} say={say} />)).toMatch(/class="brygga"[^>]*stroke="#feff00"/);
  });

  it("turns the bridge through the turntable's function when a track at it is clicked", async () => {
    const asked: unknown[] = [];
    const state = turned("t2");
    const answer: InterlockingAnswer = { accepted: true, message: "Vändskivan vriden mot Stall 1.", route: null, state: { ...quiet, revision: 2, turntables: { T: "t1" } }, reports: [] };
    const calls = { panelFunction: (ask: unknown) => (asked.push(ask), Promise.resolve(answer)) } as unknown as Calls;
    // The page turns it the way a click on a track at the turntable asks (Stallverk12's turn).
    const [table] = tables(provby, state);
    const track = table?.tracks.find((k) => k.label === "Stall 1");
    const done = await functionCall(NOTHING, { function: table?.function ?? "", action: "set", value: track?.piece ?? "", confirm: false }, calls);
    expect(asked).toEqual([{ function: "Vändskivan", action: "set", value: "t1", confirm: false }]);
    expect(done.valet.said?.text).toBe("Vändskivan vriden mot Stall 1.");
    expect(tables(provby, filled(done.state ?? quiet))[0]).toMatchObject({ piece: "t1", toward: [-1, 0] });
  });
});
