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
