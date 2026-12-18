import { afterEach, describe, expect, it, vi } from "vitest";
import { legacyArrivalKey, reported } from "./korplan";
import { CLOCK, hub, korplan, lokWith, me } from "./testdata";

const call = "t101-asn";
const root = "/api/drift/1/drivers";
const first = korplan({ arrivals: { context: "first", counted: [] } });
const later = { ...CLOCK, game_day: 8 };
const next = korplan({ clock: later, arrivals: { context: "next", counted: [] } });

afterEach(() => vi.unstubAllGlobals());

describe("Framme for this visit on this game day", () => {
  it("drops a timetable reply which spent the entire contact timeout in flight", async () => {
    vi.useFakeTimers();
    try {
      const lok = lokWith({ me: me(), korplan: first });
      let reply!: (r: Response) => void;
      vi.stubGlobal("fetch", () => new Promise<Response>(accept => { reply = accept; }));
      const reading = lok.loadKorplan();
      vi.advanceTimersByTime(31_000);
      reply(Response.json(korplan({ revision: 12 })));
      await reading;
      expect(lok.state.korplan).toBe(first);
      expect(lok.planOutdated()).toBe(true);
      expect(lok.clock.mode()).toBe("none");
    } finally {
      vi.useRealTimers();
    }
  });

  it("never replaces a newer set of reports or permission changes with an older copy", async () => {
    const recent = korplan({ revision: 7 });
    const lok = lokWith({ me: me(), korplan: recent });
    hub({ [`GET ${root}/korplan`]: { body: first } });
    await lok.loadKorplan();
    expect(lok.state.korplan).toBe(recent);
    expect(lok.planOutdated()).toBe(true);
    const restricted = me({ revision: 9, settings: { reality: false, clearances: false, arrival: false } });
    hub({
      [`GET ${root}/me`]: { body: restricted },
      [`GET ${root}/korplan`]: { body: recent },
    });
    await lok.refresh();
    expect(lok.planOutdated()).toBe(true);
    hub({ [`GET ${root}/korplan`]: { body: korplan({ revision: 9, settings: restricted.settings }) } });
    await lok.loadKorplan();
    expect(lok.planOutdated()).toBe(false);
  });

  it("does not let the last clock poll turn back the day after the next plan arrived", async () => {
    const lok = lokWith({ me: me(), korplan: first });
    let reply!: (r: Response) => void;
    const pending = new Promise<Response>(accept => { reply = accept; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/clock")) return pending;
      return Response.json(url.endsWith("/me") ? me({ clock: later }) : next);
    }));
    const poll = lok.readClock();
    await lok.refresh();
    reply(Response.json({ clock: CLOCK }));
    await poll;
    expect(lok.clock.gameDay()).toBe(later.game_day);
    expect(lok.planOutdated()).toBe(false);
  });

  it.each([true, false])("requires a new plan after contact was lost, even if the clock recovers (tick %s)", async tick => {
    vi.useFakeTimers();
    try {
      const lok = lokWith({ me: me() });
      const { calls } = hub({
        [`GET ${root}/korplan`]: { body: first },
        [`GET ${root}/clock`]: { body: { clock: CLOCK } },
      });
      await lok.loadKorplan();
      vi.advanceTimersByTime(31_000);
      if (tick) lok.tick();
      expect(lok.planOutdated()).toBe(true);
      await lok.readClock();
      expect(lok.clock.mode()).not.toBe("lost");
      expect(lok.planOutdated()).toBe(true);
      expect(await lok.framme(call)).toBe(false);
      expect(calls.map(c => c.method)).toEqual(["GET", "GET"]);
      await lok.loadKorplan();
      expect(lok.planOutdated()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the new day on the clock when a plan from the previous day arrives late", async () => {
    const lok = lokWith({ me: me(), korplan: first });
    lok.clock.accept(CLOCK);
    let reply!: (r: Response) => void;
    const pending = new Promise<Response>(accept => { reply = accept; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/korplan")) return pending;
      return Response.json({ clock: later });
    }));
    const refresh = lok.loadKorplan();
    await lok.readClock();
    expect(lok.planOutdated()).toBe(true);
    reply(Response.json(first));
    await refresh;
    expect(lok.clock.gameDay()).toBe(later.game_day);
    expect(lok.planOutdated()).toBe(true);
    expect(lok.state.korplan).toBe(first);
    hub({
      [`GET ${root}/me`]: { body: me({ clock: later }) },
      [`GET ${root}/korplan`]: { body: next },
    });
    await lok.refresh();
    expect(lok.planOutdated()).toBe(false);
    expect(lok.state.korplan?.arrivals?.context).toBe("next");
  });

  it("uses only the driver's counted reports, even with a legacy mark on the phone", async () => {
    const lok = lokWith({ me: me(), korplan: first, framme: [call, legacyArrivalKey(first, call)] });
    const {calls} = hub({
      [`POST ${root}/framme`]: { body: me() },
      [`GET ${root}/korplan`]: { body: first },
    });
    expect(await lok.framme(call)).toBe(true);
    expect(calls[0]?.body).toEqual({ call, context: "first" });
    expect(reported(lok.state.korplan!, lok.state.framme, call)).toBe(false);
    const counted = korplan({ arrivals: { context: "first", counted: [call] } });
    expect(reported(counted, [], call)).toBe(true);
    expect(reported(next, lok.state.framme, call)).toBe(false);
  });

  it("never applies yesterday's delayed response to a new day with the same service", async () => {
    const lok = lokWith({ phase:"app", me: me(), korplan: first });
    const today = me({ clock: later });
    let reply!: (r: Response) => void;
    const pending = new Promise<Response>(accept => { reply = accept; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/framme")) return pending;
      return Response.json(url.endsWith("/me") ? today : next);
    }));
    const sent = lok.framme(call);
    await lok.refresh();
    expect(lok.state.korplan?.arrivals?.context).toBe("next");
    reply(Response.json(me({ service: null })));
    await sent;
    expect(lok.state.me?.clock.game_day).toBe(8);
    expect(lok.state.me?.service).not.toBeNull();
    expect(reported(lok.state.korplan!, lok.state.framme, call)).toBe(false);
  });

  it("uses only call on the wire and scopes local marks to one day on an older hub", async () => {
    const plan = korplan();
    const lok = lokWith({ me: me(), korplan: plan, framme: [call] });
    const {calls} = hub({
      [`POST ${root}/framme`]: { body: me() },
      [`GET ${root}/korplan`]: { body: plan },
    });
    expect(reported(plan, lok.state.framme, call)).toBe(false);
    await lok.framme(call);
    expect(calls[0]?.body).toEqual({call});
    expect(reported(plan, lok.state.framme, call)).toBe(true);
    expect(reported(korplan({clock:later}), lok.state.framme, call)).toBe(false);
  });
});
