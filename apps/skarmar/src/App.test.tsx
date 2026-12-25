import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { join, joinOutput, outputJoinFrom, type Package, type ScreenPicture } from "./api";
import { clockText, outputName, RefreshGenerations, Screen } from "./App";
import { Skarmlas } from "./Las";
import { clockSeconds, handAngles, hands, minuteBounce, type ClockFace } from "./Klocka";
import { rowsOf } from "./Diagram";
import { nextHappenings, numbers } from "./Oversikt";
import { lines, outputOf, trafficOf, type Package as HubPackage } from "@trainmeet/hubben";
import provbanan from "../../../contracts/examples/provbanan.meet.json";

const picture = (change: Partial<ScreenPicture> = {}): ScreenPicture => ({
  name: "TV vid entrén",
  view: "clock",
  meet: "Provbanan",
  traffic_day: "mon",
  clock: { time: "06:00", seconds: 6 * 3600, running: true, speed: 4, game_day: 1 },
  now: null,
  package: null,
  share: null,
  ...change,
});

describe("a meet screen (SKARM-14)", () => {
  it("joins with the meet's code, which a link can fill in", () => {
    const html = renderToStaticMarkup(<Screen picture={null} fetchedAt={0} now={0} message="" code="482915" />);
    expect(html).toContain('id="login-form"');
    expect(html).toContain('pattern="[0-9]{6}"');
    expect(html).toContain('value="482915"');
  });

  it("waits under Väntar until the dispatcher gives it a view", () => {
    const html = renderToStaticMarkup(<Screen picture={picture({ view: null })} fetchedAt={0} now={0} message="" code="" />);
    expect(html).toContain("Väntar på en vy");
    expect(html).toContain("TV vid entrén");
  });

  it("has the QR codes for the Wi-Fi and the meet in the corner, or one code without the Wi-Fi (SKARM-18)", () => {
    const both = renderToStaticMarkup(<Screen picture={picture({ share: { wifi: true, link: "http://trainmeet.local/" } })} fetchedAt={0} now={0} message="" code="" />);
    expect(both).toContain('id="qr-koder"');
    expect(both).toContain('src="/api/deltagare/wifi.svg"');
    expect(both).toContain("1 · Wi-Fi");
    expect(both).toContain(`src="/api/deltagare/traffen.svg?address=${encodeURIComponent("http://trainmeet.local/")}"`);
    expect(both).toContain("2 · Träffen");
    const share = { wifi: true, link: "http://trainmeet.local/", wifi_qr_revision: "2a".repeat(12) };
    const updated = renderToStaticMarkup(<Screen picture={picture({ share })} fetchedAt={0} now={0} message="" code="" />);
    expect(updated).toContain(`src="/api/deltagare/wifi.svg?v=${share.wifi_qr_revision}"`);
    const one = renderToStaticMarkup(<Screen picture={picture({ share: { wifi: false, link: "https://test.hub.trainmeet.app/" } })} fetchedAt={0} now={0} message="" code="" />);
    expect(one).not.toContain("wifi.svg");
    expect(one).toContain("Skanna – allt om träffen");
    const none = renderToStaticMarkup(<Screen picture={picture()} fetchedAt={0} now={0} message="" code="" />);
    expect(none).not.toContain('id="qr-koder"');
  });

  it("keeps the meet link but never the Wi-Fi code when the screen loses the Hub (S8)", () => {
    const share = { wifi: true, link: "http://trainmeet.local/", wifi_qr_revision: "2a".repeat(12) };
    for (const view of ["clock", "clock_digital"] as const) {
      const props = { fetchedAt: 0, now: 9000, message: "", code: "" };
      const lost = renderToStaticMarkup(<Screen picture={picture({ view, share })} offline {...props} />);
      expect(lost).toContain("Kontakt saknas");
      expect(lost).toContain("traffen.svg");
      expect(lost).not.toContain("wifi.svg");
      expect(lost).not.toContain(share.wifi_qr_revision);
      // The local Hub may still confirm the network when its leader is silent.
      const here = renderToStaticMarkup(<Screen picture={picture({ view, share, leader_silent: true })} {...props} />);
      expect(here).toContain("Inga nya besked");
      expect(here).toContain("wifi.svg");
    }
  });

  it("shows the meet clock, analog or digital, running on at its speed between the hub's answers (SKARM-23)", () => {
    const html = renderToStaticMarkup(<Screen picture={picture()} fetchedAt={0} now={0} message="" code="" />);
    expect(html).toContain('id="clock-view" class="klocka morkt gar analog"');
    expect(html).toContain('<h1 id="meet">Provbanan</h1><p id="day">Måndag · dag 1 · ×4</p>');
    expect(html).toContain('class="urtavla"');
    expect(html).toContain("Klockan går i 4×");
    const digital = renderToStaticMarkup(<Screen picture={picture({ view: "clock_digital" })} fetchedAt={0} now={0} message="" code="" />);
    expect(digital).toContain('<p id="time" class="tid">06:00</p>');
    expect(digital).not.toContain("urtavla");
    expect(hands(3 * 3600 + 30 * 60)).toEqual({ hour: 105, minute: 180, second: 0 });
    expect(clockSeconds(picture(), 0, 2_500)).toBe(6 * 3600 + 10);
    // A new reading may arrive before the app's next one-second update.
    expect(clockSeconds(picture(), 990, 0)).toBe(6 * 3600);
    expect(clockText(picture(), 0, 30_000)).toBe("06:02"); // 30 s at 4× is two minutes
    expect(clockText(picture({ clock: { ...picture().clock, running: false } }), 0, 30_000)).toBe("06:00");
    expect(clockText(picture({ clock: { ...picture().clock, seconds: 23 * 3600 + 59 * 60 } }), 0, 60_000)).toBe("00:03");
  });

  it("shows a clock pack, custom:<id>, in light and in dark (H75)", () => {
    const face: ClockFace = {
      id: "mitt-ur",
      name: "Mitt ur",
      motion: { minute: "jump", second: "tick" },
      layers: { dial: "data:image/svg+xml,light", hour: "data:image/svg+xml,hand" },
      dark: { dial: "data:image/svg+xml,dark" },
    };
    const dark = renderToStaticMarkup(<Screen picture={picture()} face={face} theme="morkt" fetchedAt={0} now={0} message="" code="" />);
    expect(dark).toContain('class="klocka morkt gar egen"');
    expect(dark).toContain('data-face="mitt-ur"');
    expect(dark).toContain('href="data:image/svg+xml,dark"');
    expect(dark).toContain("urtavla-egen");
    expect(dark).not.toContain("data:image/svg+xml,light");
    const light = renderToStaticMarkup(<Screen picture={picture()} face={face} theme="ljust" fetchedAt={0} now={0} message="" code="" />);
    expect(light).toContain('class="klocka ljust gar egen"');
    expect(light).toContain('href="data:image/svg+xml,light"');
    const at = 10 * 3600 + 30 * 60 + 15;
    expect(handAngles(at, { minute: "jump", second: "tick" })).toEqual({ hour: 315.125, minute: 180, second: 90 });
    expect(handAngles(58.5, { second: "sweep", sweep_seconds: 58.5 }).second).toBe(360);
  });

  it("waits at twelve, jumps over midnight and settles in real time", () => {
    const motion = { minute: "jump", minute_bounce: true, second: "sweep", sweep_seconds: 58.5 };
    expect(handAngles(86399.9, motion).second).toBe(360);
    expect(handAngles(86400, motion).minute).toBe(0);
    expect(handAngles(86400.125, motion).second).toBeGreaterThan(0);
    expect(handAngles(86400.125, { second: "tick" }).second).toBe(0);
    expect(minuteBounce(0)).toBe(0);
    expect(minuteBounce(30)).toBeGreaterThan(0);
    expect(minuteBounce(90)).toBeLessThan(0);
    expect(Math.abs(minuteBounce(280))).toBeLessThan(minuteBounce(30));
    expect(minuteBounce(800)).toBe(0);
    expect(handAngles(0, motion, minuteBounce(30)).minute).toBe(minuteBounce(30));
    expect(handAngles(0, {}, minuteBounce(30)).minute).toBe(0);
  });

  it("says when the clock stands still", () => {
    const html = renderToStaticMarkup(<Screen picture={picture({ clock: { ...picture().clock, running: false } })} fetchedAt={0} now={0} message="" code="" />);
    expect(html).toContain("klocka morkt star");
    expect(html).toContain("Klockan står still");
    expect(html).not.toContain("stopporsak");
  });

  it("only shows the current pause reason when stopped, including on the digital clock", () => {
    for (const view of ["clock", "clock_digital"] as const) {
      const render = (running: boolean, stop_reason: string) => renderToStaticMarkup(
        <Screen picture={picture({ view, clock: { ...picture().clock, running }, stop_reason })} fetchedAt={0} now={0} message="" code="" />,
      );
      expect(render(false, " Lunch & fika ")).toContain('class="stopporsak">Lunch &amp; fika</span>');
      expect(render(false, "  ")).not.toContain("stopporsak");
      expect(render(true, "Lunch")).not.toContain("Lunch");
    }
  });

  it("tells a scheduled release from the actual release at the final stop (H41, SKARM-21)", () => {
    const render = (arrived_at: string | null, stabling_at: string | null, set_aside = false) => {
      const legs = [{ leg: "t101-mla", train: "t101", train_number: "101", section: "s-mla-sjv",
        from_place: "mla", to_place: "sjv", departure: "05:49", arrival: "05:58", state: "arrived", track: "2",
        terminus: { arrived_at, stabling_at, set_aside } }];
      const seen = { clock: picture().clock, legs, clearances: [] };
      const shown = picture({ view: "tracks", now: seen as unknown as ScreenPicture["now"], package: "k1" });
      return renderToStaticMarkup(<Screen picture={shown} pkg={provbanan as unknown as Package} fetchedAt={0} now={0} message="" code="" />);
    };
    expect(render("05:59", "06:04")).toContain("ställs undan 06:04");
    expect(render("05:59", null)).toContain("ankom 05:59");
    expect(render(null, null)).toContain("planerad ankomst 05:58");
    const after = render("05:59", null, true);
    expect(after).toContain("0 slutar här");
    expect(after).not.toContain("Sjövik spår 2");
  });

  it("shows all eight trains on the line, with their routes, in both lists (SKARM-18, SKARM-21)", () => {
    const trains = ["92", "101", "102", "115", "2011", "2012", "3309", "54206"];
    const legs = trains.map(number => ({
      leg: number, train: "t" + number, train_number: number, from_place: "mla", to_place: "sjv",
      section: "s-mla-sjv", departure: "05:58", arrival: "06:05", state: "on_the_way",
    }));
    const seen = { clock: picture().clock, legs, clearances: [] };
    for (const view of ["tracks", "overview"] as const) {
      const shown = picture({ view, now: seen as unknown as ScreenPicture["now"], package: "k1" });
      const html = renderToStaticMarkup(<Screen picture={shown} pkg={provbanan as unknown as Package} fetchedAt={0} now={0} message="" code="" />);
      const list = html.split(view === "tracks" ? 'aria-label="På linjen"' : 'id="online"')[1]!.split("</ul>")[0]!;
      for (const number of trains) expect(list).toContain(`>${number}<`);
      expect(list.match(/Mellanå → Sjövik/g)).toHaveLength(8);
      expect(list.match(/ankomst 06:05/g)).toHaveLength(8);
      expect(list).not.toContain(" till");
      if (view === "tracks") {
        for (const title of ["Klart, inte avgått", "Väntar på svar", "Slutar här"]) expect(html).toContain(`aria-label="${title}"`);
      }
    }
  });

  it("draws Banöversikten with the trains, the clock and the four lists (SKARM-21)", () => {
    const pkg = provbanan as unknown as Package;
    const legs = [{ leg: "t101-nby", train: "t101", train_number: "101", section: "s-nby-asn", from_place: "nby", to_place: "asn", departure: "06:00", arrival: "06:08", state: "on_the_way", clearance_id: null, track: "1" }];
    const seen = { meet_id: "provbanan", name: "Provbanan", version: 1, traffic_day: "mon", game_day: 1, clock: picture().clock, places: [], legs, clearances: [], changes: [] };
    const shown = picture({ view: "tracks", now: seen as unknown as ScreenPicture["now"], package: "k1" });
    const html = renderToStaticMarkup(<Screen picture={shown} pkg={pkg} fetchedAt={0} now={0} message="" code="" />);
    expect(html).toContain('id="tracks-view"');
    expect(html).toContain("Banöversikt · 1 tåg på linjen · 0 klart, inte avgått · 0 väntar på svar · 0 slutar här");
    expect(html).toContain('class="banoversikt"');
    expect(html).toContain(">Norrby</text>");
    expect(html).toContain("101 ▶");
    expect(html).toContain("Norrby → Åsen");
    expect(renderToStaticMarkup(<Screen picture={shown} pkg={null} fetchedAt={0} now={0} message="" code="" />)).toContain("Hämtar banan");
  });

  it("uses only Drift's reminders for real waiting, also across midnight, a stop and a reload", () => {
    const render = (speed: number, time: string, reminders: number, running = true, answered = false) => {
      const request = { clearance_id: "c1", requested_at: "23:56", reminders, status: answered ? "approved" : "waiting" };
      const clock = { ...picture().clock, time, speed, running, seconds: Number(time.slice(-2)) * 60 };
      const legs = [{ leg: "l", train: "t101", train_number: "101", section: "s-nby-asn", from_place: "nby", to_place: "asn",
        state: answered ? "cleared" : "requested", clearance_id: "c1" }];
      const seen = { clock, legs, clearances: [request] };
      const shown = picture({ view: "tracks", now: seen as unknown as ScreenPicture["now"], clock, package: "k1" });
      return renderToStaticMarkup(<Screen picture={shown} pkg={provbanan as unknown as Package} fetchedAt={0} now={900000} message="" code="" />);
    };
    const first = render(4, "00:08", 1);
    expect(first).not.toContain("väntat 12 min");
    expect(first).toContain("minst 3 min i verklig tid");
    expect(first).toContain("≥3 min i verklig tid");
    expect(render(4, "00:08", 1, false)).toContain("≥3 min i verklig tid");
    expect(render(1, "00:02", 2)).toContain("minst 6 min i verklig tid");
    expect(render(4, "00:20", 2)).toContain("minst 6 min i verklig tid");
    const waiting = render(4, "00:07", 0);
    expect(waiting).toContain("begärt 23:56 (speltid)");
    expect(waiting).not.toContain("min i verklig tid");
    expect(render(4, "00:09", 1, true, true)).not.toContain("min i verklig tid");
  });

  it("draws Tågdiagrammet: three hours of the main line, run, planned and now (SKARM-18)", () => {
    const pkg = provbanan as unknown as Package;
    const line = lines(pkg as unknown as HubPackage)[0];
    const rows = rowsOf(pkg as unknown as HubPackage, line!);
    expect([...rows.values()][0]).toBe(0);
    expect([...rows.values()].at(-1)).toBe(1);
    const legs = [{ leg: "t101-nby", train: "t101", train_number: "101", section: "s-nby-asn", from_place: "nby", to_place: "asn", departure: "06:00", arrival: "06:08", state: "on_the_way", clearance_id: null, track: "1" }];
    const seen = { meet_id: "provbanan", name: "Provbanan", version: 1, traffic_day: "mon", game_day: 1, clock: { ...picture().clock, time: "06:04" }, places: [], legs, clearances: [], changes: [] };
    const shown = picture({ view: "graph", clock: { ...picture().clock, seconds: 6 * 3600 + 4 * 60 }, now: seen as unknown as ScreenPicture["now"], package: "k1" });
    const html = renderToStaticMarkup(<Screen picture={shown} pkg={pkg} fetchedAt={0} now={0} message="" code="" />);
    expect(html).toContain('id="graph-view"');
    expect(html).toContain("tre timmar från 05:34");
    expect(html).toContain('class="tagnr kort">101<');
    expect(html).toContain("1 tåg på linjen");
  });

  it("shows Översikt: the clock, four numbers, the line, the next things and the trains on it (SKARM-18)", () => {
    const pkg = provbanan as unknown as Package;
    const legs = [
      { leg: "t101-nby", train: "t101", train_number: "101", section: "s-nby-asn", from_place: "nby", to_place: "asn", departure: "06:00", arrival: "06:08", state: "on_the_way", clearance_id: null, track: "1" },
      { leg: "t102-sjv", train: "t102", train_number: "102", section: "s-mla-sjv", from_place: "sjv", to_place: "mla", departure: "06:05", arrival: "06:13", state: "requested", clearance_id: null, track: "2" },
      { leg: "t103-nby", train: "t103", train_number: "103", section: "s-nby-asn", from_place: "nby", to_place: "asn", departure: "07:00", arrival: "07:08", state: "planned", clearance_id: null, track: "1" },
    ];
    const seen = { meet_id: "provbanan", name: "Provbanan", version: 1, traffic_day: "mon", game_day: 1, clock: { ...picture().clock, time: "06:04" }, places: [], legs, clearances: [], changes: [] } as unknown as NonNullable<ScreenPicture["now"]>;
    const names = new Map(pkg.places.map((place) => [place.id, place.name]));
    expect(nextHappenings(seen, names).map((item) => `${item.number} ${item.text} · ${item.note}`)).toEqual([
      "102 avgår Sjövik mot Mellanå · väntar på svar",
      "101 ankommer Åsen spår 1 · om 4 min",
      "103 avgår Norrby mot Åsen · om 56 min",
    ]);
    expect(numbers(trafficOf(pkg as unknown as HubPackage, seen as never)).map(([count]) => count)).toEqual([1, 1, 1, 0]);
    const html = renderToStaticMarkup(<Screen picture={picture({ view: "overview", now: seen, package: "k1" })} pkg={pkg} fetchedAt={0} now={0} message="" code="" />);
    expect(html).toContain('id="overview-view"');
    expect(html).toContain("Måndag · dag 1 av 1");
    expect(html).toContain("tåg inne på driftplatserna");
    expect(html).toContain('class="banoversikt"');
    expect(html).toContain("Nästa händelser");
    expect(html).toContain('class="vad">Norrby → Åsen</span>');
    expect(html).not.toContain("s-nby-asn ·");
    const named = { ...pkg, sections: pkg.sections?.map(s =>
      s.id === "s-nby-asn" ? { ...s, source_ids: { planning_json: "C" } } : s
    ) };
    const offline = renderToStaticMarkup(
      <Screen picture={picture({ view: "overview", now: seen, package: "k1" })} pkg={named} fetchedAt={0} now={0} offline message="" code="" />,
    );
    expect(offline).toContain("På linjen vid senaste kontakt");
    expect(offline).toContain('class="vad">C · Norrby → Åsen</span>');
  });
});

describe("screen polling (SKARM-01, SKARM-02, SKARM-09, SKARM-15)", () => {
  it("keeps the meet's clock visible while waiting for the correct map, including a lost leader", () => {
    for (const view of ["tracks", "graph", "overview"] as const) {
      const current = picture({ view, package: "new", meet: "Nya träffen" });
      const show = (shown: ScreenPicture, offline = false) => renderToStaticMarkup(
        <Screen picture={shown} fetchedAt={0} now={30000} offline={offline} message="" code="" />,
      );
      const live = show(current);
      expect(live).toContain("Nya träffen");
      expect(live).toContain("Hämtar");
      expect(live).toContain(">06:02<");
      expect(live).toContain("Klockan går");
      const paused = show({ ...current, clock: { ...current.clock, running: false } });
      expect(paused).toContain("Klockan står still");
      expect(paused).toContain(">06:00<");
      const silent = show({ ...current, leader_silent: true });
      expect(silent).toContain("Inga nya besked");
      const lost = show(current, true);
      expect(lost).toContain("Kontakt saknas");
      for (const last of [silent, lost]) {
        expect(last).toContain("Senast");
        expect(last).toContain(">06:00<");
        expect(last).not.toMatch(/06:02|Klockan går|Klockan står still|Hämtar/);
      }
    }
  });

  it("keeps the last reading through either break without changing the running clock", () => {
    const last = picture({ view: "clock_digital" });
    const show = (shown: ScreenPicture, offline = false) => renderToStaticMarkup(
      <Screen picture={shown} fetchedAt={0} now={30000} offline={offline} message="" code="" />,
    );
    const silent = { ...last, leader_silent: true };
    expect(show(silent)).toContain("Inga nya besked · senast 06:00");
    for (const shown of [last, silent]) {
      const html = show(shown, true);
      expect(html).toContain("Kontakt saknas · senast 06:00");
      expect(html).not.toMatch(/06:02|Klockan går|Klockan står still|lage stopp/);
    }
    expect(last.clock.running).toBe(true);
    expect(show(last)).toContain(">06:02<");
    expect(show(last)).toContain("Klockan går");
    expect(show({ ...last, view: null }, true)).toContain("väntar på kontakt");
    expect(show({ ...last, view: "clock", leader_silent: true })).toContain('aria-label="Senast 06:00"');
    const stopped = { ...last, clock: { ...last.clock, running: false }, stop_reason: "Lunch" };
    expect(show(stopped, true)).not.toMatch(/Lunch|Klockan står still/);
    expect(show(stopped)).toContain("Lunch");
  });

  it("treats a lost or unusable registration reply differently from a rejected code", async () => {
    const signal = new AbortController().signal;
    const login = { name: "Torget", code: "123456" };
    const reply = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", reply);
    try {
      for (const body of ["{", "null", "{}", '{"session_key":42}', '{"session_key":" "}']) {
        reply.mockImplementation(async () => new Response(body, { status: 201 }));
        expect(await join(login, signal)).toBeNull();
        expect(await joinOutput(2, signal)).toEqual({ retry: "Hubben svarar inte." });
      }
      reply.mockResolvedValueOnce(new Response("", { status: 502 }));
      expect(await join(login, signal)).toBeNull();
      reply.mockResolvedValueOnce(Response.json({ detail: "Koden finns inte." }, { status: 404 }));
      expect(await join(login, signal)).toEqual({ problem: "Koden finns inte." });
      reply.mockResolvedValueOnce(new Response("", { status: 403 }));
      expect(await joinOutput(1, signal)).toEqual({ form: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("releases a stalled map or image decode, giving each layer four intervals", async () => {
    vi.useFakeTimers();
    try {
      const loads = new RefreshGenerations();
      const current = loads.start();
      const slowLayer = () => loads.read(() => new Promise<string>(resolve => setTimeout(() => resolve("dial"), 6500)));
      const dial = slowLayer();
      await vi.advanceTimersByTimeAsync(6500);
      expect(await dial).toBe("dial");
      const minute = slowLayer();
      await vi.advanceTimersByTimeAsync(6500);
      expect(await minute).toBe("dial");
      const abort = vi.fn();
      const stuck = loads.read(signal => {
        signal.addEventListener("abort", abort);
        return new Promise<string>(() => {});
      });
      await vi.advanceTimersByTimeAsync(7999);
      expect(abort).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(abort).toHaveBeenCalledOnce();
      expect(await stuck).toBeNull();
      expect(current()).toBe(true);
      const old = loads.read(() => new Promise<string>(() => {}));
      loads.start();
      expect(await old).toBeNull();
      expect(current()).toBe(false);
      expect(await loads.read(async () => "new map")).toBe("new map");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores delayed A after newer B and invalidates B on disconnect", async () => {
    const refreshes = new RefreshGenerations();
    const aIsCurrent = refreshes.start();
    const bIsCurrent = refreshes.start();
    let answerA!: (value: string) => void;
    let answerB!: (value: string) => void;
    const a = new Promise<string>((resolve) => {
      answerA = resolve;
    });
    const b = new Promise<string>((resolve) => {
      answerB = resolve;
    });
    const committed: string[] = [];
    const commit = async (answer: Promise<string>, current: () => boolean) => {
      const value = await answer;
      if (current()) committed.push(value);
    };
    const aDone = commit(a, aIsCurrent);
    const bDone = commit(b, bIsCurrent);
    answerB("B");
    await bDone;
    answerA("A");
    await aDone;
    expect(committed).toEqual(["B"]);
    refreshes.cancel();
    expect(bIsCurrent()).toBe(false);
  });
});

describe("the screen lock on the Pi's outputs (S4, SKARM-03, SKARM-10)", () => {
  const lock = (change: Partial<Parameters<typeof Skarmlas>[0]> = {}) => renderToStaticMarkup(<Skarmlas output={1} setUp joined onReconnect={() => undefined} {...change} />);

  it("knows the Pi's two outputs by the address, and a screen elsewhere has none (SKARM-14)", () => {
    expect(outputOf("?utgang=1")).toBe(1);
    expect(outputOf("?utgang=2")).toBe(2);
    for (const other of ["", "?utgang=3", "?utgang=0", "?utgang=x", "?kod=482915"]) expect(outputOf(other)).toBeNull();
    const html = renderToStaticMarkup(<Screen picture={null} fetchedAt={0} now={0} message="" code="" name={outputName(2)} />);
    expect(html).toContain('value="Pi:ns skärm 2"');
  });

  it("joins the hub on the Pi by itself and waits, and asks for the code anywhere else (SKARM-10)", () => {
    const joining = renderToStaticMarkup(<Screen picture={null} fetchedAt={0} now={0} message="" code="" name={outputName(1)} connecting />);
    expect(joining).toContain("Ansluter");
    expect(joining).toContain("Pi:ns skärm 1 väntar på hubben.");
    expect(joining).not.toContain('id="login-form"');
    const waiting = renderToStaticMarkup(<Screen picture={null} fetchedAt={0} now={0} message="Ingen träff körs än." code="" name={outputName(1)} connecting />);
    expect(waiting).toContain("Ingen träff körs än.");
    expect(outputJoinFrom(201, "nyckeln")).toEqual({ key: "nyckeln" });
    expect(outputJoinFrom(403, undefined)).toEqual({ form: true });
    expect(outputJoinFrom(404, undefined, "Ingen träff körs än.")).toEqual({ retry: "Ingen träff körs än." });
    expect(outputJoinFrom(0, undefined)).toEqual({ retry: "Hubben svarar inte." });
  });

  it("shows nothing over the view while locked, and asks for the hub's PIN on a key or a click", () => {
    expect(lock()).toBe("");
    const asking = lock({ initial: "asking" });
    expect(asking).toContain('role="dialog"');
    expect(asking).toContain("Skärmen är låst");
    expect(asking).toContain("hubbens PIN-kod");
    expect(asking).toContain('id="unlock-pin" type="password" inputMode="numeric" autoComplete="off"');
    expect(asking).toMatch(/<button type="submit" disabled="">Lås upp<\/button>/);
  });

  it("unlocked, opens the hub's pages, joins again or locks, and says it locks again by itself", () => {
    const open = lock({ initial: "open" });
    expect(open).toContain("Skärm 1 är upplåst");
    expect(open).toContain("efter två minuter");
    for (const button of ['id="to-hub"', 'id="reconnect"', 'id="lock"']) expect(open).toContain(button);
    expect(lock({ initial: "open", joined: false })).not.toContain('id="reconnect"');
  });

  it("has no lock before the hub has its PIN, and leads to Första start", () => {
    const none = lock({ setUp: false, initial: "asking" });
    expect(none).toContain("ingen PIN-kod än");
    expect(none).toContain('href="/"');
    expect(none).not.toContain('role="dialog"');
  });
});
