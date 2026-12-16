import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { provbanan, type Now, type Preview, type PreviewCase } from "./api";
import { caseActions, caseStatus, legInfo, legLabel, practicePicture, ProvbananPage, runClock, shownCases } from "./Provbanan";

const places = { nby: "Norrby", asn: "Åsen" };
const leg = (change: Record<string, unknown> = {}) =>
  ({ train: "101", section: "nby-asn", departure: { id: "t101-nby", place: "nby", departure: "06:00" }, arrival: { id: "t101-asn", place: "asn", track: "2" }, blocked: null, complete: false, ...change }) as unknown as Preview["legs"][number];
const item = (change: Partial<PreviewCase> = {}) =>
  ({ id: "c1", train: "101", departure: "t101-nby", arrival: "t101-asn", from_place: "nby", to_place: "asn", status: "waiting", departed: false, arrived: false, revision: 1, ...change }) as PreviewCase;
const state = {
  revision: 3,
  context: { meet_id: "provbanan", version: 1, game_day: 1, epoch: 0 },
  traffic_day: "mon",
  places,
  stations: ["nby", "asn"],
  sections: { "nby-asn": "requested" },
  clock: { seconds: 23 * 3600 + 59 * 60, time: "23:59", speed: 4, running: true },
  legs: [leg()],
  cases: [item()],
} as unknown as Preview;

describe("A private run belongs to the browser for a day (H51)", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("distinguishes a missing run from a broken reply and reads the same run again", async () => {
    const get = vi.fn()
      .mockResolvedValueOnce(Response.json({}, { status: 404 }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response("{"))
      .mockResolvedValueOnce(Response.json({ ...state, clock: {} }))
      .mockResolvedValueOnce(Response.json(state));
    vi.stubGlobal("fetch", get);
    await expect(provbanan.state()).resolves.toBeNull();
    for (let n = 0; n < 3; n++) await expect(provbanan.state()).rejects.toMatchObject({ status: 0 });
    await expect(provbanan.state()).resolves.toEqual(state);
    expect(get.mock.calls.map(([path, options]) => [path, options.method])).toEqual(
      Array(5).fill(["/api/provbanan", "GET"]),
    );
  });

  it("never invents a join link or a new run on a missing box list or lost POST reply", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ clients: [] }))
      .mockResolvedValueOnce(Response.json({}, { status: 404 }))
      .mockResolvedValueOnce(new Response(""));
    vi.stubGlobal("fetch", fetch);
    await expect(provbanan.clients()).rejects.toMatchObject({ status: 0 });
    await expect(provbanan.clients()).rejects.toMatchObject({ status: 404 });
    await expect(provbanan.start()).rejects.toMatchObject({ status: 0 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe("The practice map (H47, H51)", () => {
  const picture = {
    meet_id: "provbanan", name: "Provbanan", version: 1, game_day: 1, traffic_day: state.traffic_day,
    clock: { ...state.clock, game_day: 1 }, places: [], clearances: [],
    legs: [{ leg: "t101-nby", train: "t101", train_number: "101", from_place: "nby", to_place: "asn", section: "s-nby-asn", state: "on_the_way" }],
  } as unknown as Now;
  const draw = (snapshot: Preview) => renderToStaticMarkup(<ProvbananPage initial={{ state: snapshot, clients: null }} />);

  it("shows the train on the line only after departure in this exercise", () => {
    const html = draw({ ...state, picture, cases: [item({ status: "approved", departed: true })] });
    expect(html).toContain('data-leg="t101-nby"');
    expect(html).toContain("Hela banan");
    expect(html).toContain("Visa tåg 101");
    expect(html).toContain("Åsen: Ankom");
    expect(html).not.toContain("Dela träffen");
    expect(html).not.toContain('id="join-code"');
  });

  it("leaves the controls available on an older hub without borrowing the public map", () => {
    const html = draw(state);
    expect(html).toContain("Banbilden saknas");
    expect(html).not.toContain("Hela banan");
    expect(html).toContain("Åsen: Ge klart");
    for (const different of [
      { run_key: "delad" }, { version: 2 }, { meet_id: "annan" }, { game_day: 2 },
      { clock: { ...picture.clock, running: !picture.clock.running } },
      { clock: { ...picture.clock, seconds: 1 } },
    ]) {
      expect(practicePicture({ ...state, picture: { ...picture, ...different } })).toBeNull();
    }
  });
});

describe("Provbanan (steg 2)", () => {
  it("names a leg and says how it is cleared, where it arrives and why it cannot be asked for", () => {
    expect(legLabel(leg(), places)).toBe("06:00 · tåg 101 · Norrby → Åsen");
    expect(legLabel(leg({ departure: { id: "x", place: "nby", departure: null } }), places)).toBe("Utan avgångstid · tåg 101 · Norrby → Åsen");
    expect(legInfo(leg(), state)).toBe("Begärd klarering · planerat ankomstspår 2");
    expect(legInfo(leg({ blocked: "channel_occupied" }), { ...state, sections: { "nby-asn": "direct" } })).toBe("Direktklarering · planerat ankomstspår 2 · Sträckan är upptagen.");
  });

  it("lets each place do what it can with a case, and only that", () => {
    const labels = (change: Partial<PreviewCase>) => caseActions(item(change), places).map((action) => action.label);
    expect(labels({})).toEqual(["Åsen: Ge klart", "Åsen: Neka", "Norrby: Återkalla"]);
    expect(labels({ status: "approved" })).toEqual(["Norrby: Återkalla", "Norrby: Avgå"]);
    expect(labels({ status: "approved", departed: true })).toEqual(["Åsen: Ankom"]);
    expect(labels({ status: "approved", departed: true, arrived: true })).toEqual([]);
    expect(caseStatus(item({ status: "approved", departed: true }))).toBe("På väg");
    expect(caseStatus(item({ arrived: true }))).toBe("Ankommen");
  });

  it("shows the cases going on first, then the last five finished, newest first", () => {
    const done = [1, 2, 3, 4, 5, 6].map((n) => item({ id: `d${n}`, status: "rejected" }));
    expect(shownCases([...done.slice(0, 3), item({ id: "a" }), ...done.slice(3)]).map((c) => c.id)).toEqual(["a", "d6", "d5", "d4", "d3", "d2"]);
  });

  it("runs the clock on over midnight at the run's speed", () => {
    expect(runClock(state, 0)).toBe("23:59");
    expect(runClock(state, 15_000)).toBe("00:00");
  });

  it("asks to start a run first, and then shows the run with its code and its boxes", () => {
    expect(renderToStaticMarkup(<ProvbananPage initial={{ state: null, clients: null }} />)).toContain('id="start"');
    const clients = { code: "123456", clients: [{ client_id: "b1", name: "Box 12", kind: "tmbox_web", status: "waiting", places: [], side: "both" }] } as never;
    const html = renderToStaticMarkup(<ProvbananPage initial={{ state, clients }} />);
    expect(html).not.toContain('id="start"');
    expect(html).toContain('id="join-code" class="tm-mono">123456<');
    expect(html).toContain('href="/provbanan/box#kod=123456"');
    expect(html).toContain("Box 12");
    expect(html).toContain("Väntar på tilldelning");
    expect(html).toContain(">Åsen: Ge klart<");
    expect(html).toContain(">Stanna klockan<");
  });
});
