// Studio › Dela stationen, Lokal frigivning (TKL44, TKL103, STV-51): the same area picker as the
// parts, the switches that go to the buttons on the modules, the switches locked away from the
// area, the signals, and what TKL suggests from the area. A made-up station; nothing here names
// a real one (RS13).
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Dela, Panel, StationPart, TrackPlan } from "./api";
import { DelaVy } from "./DelaStationen";
import { newPart, type Tool } from "./dela";
import { asArea, clickReleaseSignal, clickReleaseSwitch, missingFrom, newRelease, takeSuggestion, type Release, type ReleaseFound } from "./frigivning";

const line = (piece: string, x1: number, x2: number, y = 2) => ({ piece, track: null, free: false, cells: [[x1, y], [x2, y]] as [number, number][] });
const sw = (number: string, x: number, y = 2) => ({ number, type: "ordinary", node: number, cell: [x, y], label: [x, y - 0.5], laid: true });
const panel = {
  source: "plan",
  width: 20,
  height: 4,
  cell: [30, 30],
  lines: [line("a", 0, 4), line("w", 4, 8), line("x", 8, 12, 3), line("q", 12, 16, 3), line("s", 12, 16, 4)],
  nodes: [{ id: "3", type: "switch", cell: [8, 2] }, { id: "4", type: "switch", cell: [12, 3] }],
  switches: [sw("2", 6), sw("3", 8), sw("4", 12, 3), sw("1", 4)],
  signals: [
    { name: "51", type: "dvsi", node: "P", cell: [14, 3], toward: [-1, 0], symbol: [14, 3], label: [14, 2.4], side: "over" },
    { name: "52", type: "dvsi", node: "R", cell: [14, 4], toward: [-1, 0], symbol: [14, 4], label: [14, 3.4], side: "over" },
  ],
} as unknown as Panel;
const plan = { summary: { station_id: "exb", name: "Exempelby", level: 2, pieces: 5, switches: 4, signals: 2, track_circuits: 0, station_tracks: [], line_exits: [], turntables: 0, plan: true }, checks: { problems: [], notes: [] }, routes: {}, route_list: [], panel } as unknown as TrackPlan;
const sections = { a: ["a"], w: ["w"], x: ["x"], q: ["q"], s: ["s"] };
const found: ReleaseFound = { release: "Växling", edge: ["3"], switches: ["4"], locked: { "2/3": "-" }, levers: { "2/3": ["2", "3"] }, signals: ["51", "52"] };
const release = (more: Partial<Release> = {}): Release => ({ ...newRelease([]), name: "Växling", ...more });

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const props = node.props as { children?: ReactNode };
  if (typeof node.type === "function") return elements((node.type as (p: unknown) => ReactNode)(node.props));
  return [node as ReactElement<Record<string, unknown>>, ...elements(props.children)];
}
const textOf = (node: ReactNode): string => {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
};

const page = (releases: Release[], given: { tool?: Tool; chosen?: number | null; parts?: StationPart[]; checks?: Dela["checks"]; found?: ReleaseFound[] } = {}) => {
  const onReleases = vi.fn<(releases: Release[]) => void>();
  const onChooseRelease = vi.fn<(index: number | null) => void>();
  const onMark = vi.fn();
  const parts = given.parts ?? [];
  const view: Dela = { state: "draft", revision: "start", model_revision: "modell", parts, sections, found: [], releases, releases_found: given.found ?? (releases.length ? [found] : []), checks: given.checks ?? [] };
  const props = {
    plan, view, parts, releases, chosen: null, chosenRelease: given.chosen === undefined ? 0 : given.chosen,
    tool: given.tool ?? ("area" as Tool), side: "right" as const, marked: null, saving: false, saveError: null, busy: false, message: "", problems: [],
    onChoose: vi.fn(), onChooseRelease, onTool: vi.fn(), onSide: vi.fn(), onMark, onDetail: vi.fn(), onChange: vi.fn(), onReleases, onUse: vi.fn(), onForget: vi.fn(), onRetry: vi.fn(),
  };
  const all = elements(DelaVy(props));
  const button = (label: string) => {
    const hit = all.find((e) => e.props["aria-label"] === label || (e.type === "button" && textOf(e.props.children as ReactNode).trim() === label));
    expect(hit, label).toBeTruthy();
    return hit as ReactElement<{ onClick: (e?: unknown) => void; onChange: (e: unknown) => void }>;
  };
  return { all, button, markup: renderToStaticMarkup(<DelaVy {...props} />), onReleases, onChooseRelease, onMark, changed: () => onReleases.mock.calls.at(-1)?.[0]?.[0] as Release };
};

describe("a local release", () => {
  it("is a panel function from the catalogue with a name of its own", () => {
    const first = newRelease([]);
    expect([first.type, first.name]).toEqual(["local_release", "Lokal frigivning"]);
    expect(newRelease([first]).name).toBe("Lokal frigivning 2");
    const { button, onReleases, onChooseRelease } = page([], { chosen: null });
    button("+ Ny lokal frigivning").props.onClick();
    expect(onReleases).toHaveBeenCalledWith([first]);
    expect(onChooseRelease).toHaveBeenCalledWith(0);
  });

  it("is drawn with the same area picker as a part, section by section", () => {
    const { all, changed, markup } = page([release({ pieces: ["x"] })], { parts: [{ ...newPart([]), id: "lok", name: "Lokstallet", pieces: ["s"] }] });
    expect(markup).toContain('aria-label="Området för Växling på panelen"');
    const piece = (id: string) => all.find((e) => e.props["data-piece"] === id) as ReactElement<{ onClick: () => void; className: string }>;
    expect(piece("x").props.className).toContain("dela-i");
    expect(piece("s").props.className).toContain("dela-annan");
    piece("q").props.onClick();
    expect(changed().pieces).toEqual(["x", "q"]);
    piece("x").props.onClick();
    expect(changed().pieces).toEqual([]);
  });

  it("marks the local switches and those locked, every switch on the lever", () => {
    const area = asArea(release({ switches: ["4"], locked: { "2/3": "-" }, signals: ["51"] }), found, "frigivning");
    expect(area.switches).toEqual(["4"]);
    expect(area.border).toEqual([{ switch: "2", owner: "station", towards_part: "-" }, { switch: "3", owner: "station", towards_part: "-" }]);
    const { markup } = page([release({ switches: ["4"], locked: { "2/3": "-" } })], { tool: "switches" });
    expect(markup).toContain("Växel 4 · läggs med knappen på modulen");
    expect(markup).toContain("Växel 3 · låst i −");
    expect(markup).not.toContain("delens egen");
  });

  it("takes a clicked switch as local or locked, never both, and a lever as a whole", () => {
    const local = clickReleaseSwitch(release({ locked: { "2/3": "-" } }), "3", "switches", found);
    expect([local.switches, local.locked]).toEqual([["3"], {}]);
    const locked = clickReleaseSwitch(release({ switches: ["2", "4"] }), "3", "border", found);
    expect([locked.switches, locked.locked]).toEqual([["4"], { "2/3": "-" }]);
    expect(clickReleaseSwitch(locked, "2", "border", found).locked).toEqual({});
    // A switch nothing is suggested for is locked straight, by its own number.
    expect(clickReleaseSwitch(release(), "1", "border", found).locked).toEqual({ "1": "+" });
    expect(clickReleaseSwitch(release({ switches: ["4"] }), "4", "switches", found).switches).toEqual([]);
    expect(clickReleaseSignal(release(), "51").signals).toEqual(["51"]);
    expect(clickReleaseSignal(release({ signals: ["51"] }), "51").signals).toEqual([]);
  });

  it("offers what the area suggests until it is taken", () => {
    const bare = release({ pieces: ["x", "q", "s"] });
    expect(missingFrom(bare, found)).toEqual({ switches: ["4"], locked: { "2/3": "-" }, signals: ["51", "52"], any: true });
    const full = takeSuggestion(bare, found);
    expect(full).toMatchObject({ switches: ["4"], locked: { "2/3": "-" }, signals: ["51", "52"], pieces: ["x", "q", "s"] });
    expect(missingFrom(full, found).any).toBe(false);
    // Locked by one of the lever's switches is locked, whatever the key is called.
    expect(missingFrom({ ...full, locked: { "3": "-" } }, { ...found, levers: { ...found.levers, "3": ["2", "3"] } }).any).toBe(false);
    const { button, changed, markup } = page([bare]);
    expect(markup).toContain("TKL föreslår ur området");
    button("Ta med förslaget").props.onClick();
    expect(changed()).toEqual(full);
    expect(page([full]).markup).not.toContain("Ta med förslaget");
  });

  it("is named, noted, its lock changed and taken away in the lists", () => {
    const full = takeSuggestion(release({ pieces: ["x", "q", "s"] }), found);
    const { button, changed, onReleases, onChooseRelease } = page([full]);
    button("Den lokala frigivningens namn").props.onChange({ target: { value: "Växling vid kajen" } });
    expect(changed().name).toBe("Växling vid kajen");
    button("Läge för 2/3 medan området är frigivet").props.onChange({ target: { value: "+" } });
    expect(changed().locked).toEqual({ "2/3": "+" });
    button("Ta bort skyddsväxel 2/3").props.onClick();
    expect(changed().locked).toEqual({});
    button("Ta bort den lokala frigivningen").props.onClick();
    expect(onReleases).toHaveBeenLastCalledWith([]);
    expect(onChooseRelease).toHaveBeenLastCalledWith(null);
  });

  it("opens from a check that is about it", () => {
    const checks: Dela["checks"] = [{ text: "Växling: växel 9 finns inte.", problem: true, part: null, release: "Växling", kind: "switch", id: "9" }];
    const { all, onChooseRelease, onMark } = page([release()], { chosen: null, checks });
    const check = all.find((e) => e.props["data-check"] === "switch:9") as ReactElement<{ onClick: () => void }>;
    expect(textOf(check)).toContain("Växling: växel 9 finns inte.");
    check.props.onClick();
    expect(onChooseRelease).toHaveBeenCalledWith(0);
    expect(onMark).toHaveBeenCalledWith({ kind: "switch", id: "9" });
  });

  it("has no streets, no routes out and no rules at a border: those are a part's", () => {
    const { markup } = page([release({ pieces: ["x"] })]);
    for (const part of ["Växelgator", "Vägar ut", "Regler vid gränsen", "Egen driftplats i Hubben", "Gränssignaler"]) expect(markup).not.toContain(part);
    for (const own of ["Lokala växlar", "Skyddsväxlar", "Signaler som visar växling"]) expect(markup).toContain(own);
  });
});
