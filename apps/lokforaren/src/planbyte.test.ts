import { afterEach, describe, expect, it, vi } from "vitest";
import { korplan, lokWith, me, offer } from "./testdata";

const instructions = { text: { sv: "Använd spår 7" }, pdf: "/old.pdf", filename: "Gammal.pdf" };
function answer(body: unknown, revision: string) {
  return Response.json(body, { headers: { "X-TrainMeet-Revision": revision } });
}
afterEach(() => vi.unstubAllGlobals());

describe("anvisningar och körplan vid versionsbyte", () => {
  it("forgets the open duty when the dispatcher takes it back, but keeps a different preview", async () => {
    const before = me({ planRevision: "one", assignment: "own" });
    const other = offer("4");
    for (const selected of [before.service, other]) {
      const lok = lokWith({ me: before, selected, route: "banan", korplan: korplan() });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(answer(me({ service: null, revision: 5 }), "one")));
      await lok.refresh();
      expect(lok.state.korplan).toBeNull();
      expect(lok.state.selected).toEqual(selected === other ? other : null);
    }
  });

  it("keeps a readable timetable during a disconnect but waits for a new train report", async () => {
    const lok = lokWith({ me: me({ planRevision: "one" }), korplan: korplan() });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(answer(korplan(), "one"))
      .mockResolvedValueOnce(Response.json({}, { status: 401 })));
    await lok.loadKorplan();
    expect(lok.state.planUnavailable).toBe(true);
    expect(lok.state.korplan?.rows?.length).toBeGreaterThan(0);
    await lok.loadKorplan();
    expect(lok.state.planUnavailable).toBe(false);
    expect(lok.state.korplan?.planRevision).toBe("one");
    await lok.loadKorplan();
    expect(lok.state.korplan).toBeNull();
  });

  it("stops presenting a live position if only the clock still answers", async () => {
    vi.useFakeTimers();
    try {
      const lok = lokWith({ me: me({ planRevision: "one" }) });
      let send!: (response: Response) => void;
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(answer(korplan(), "one"))
        .mockReturnValueOnce(new Promise<Response>(resolve => { send = resolve; }))
        .mockResolvedValueOnce(answer(korplan(), "one")));
      await lok.loadKorplan();
      vi.advanceTimersByTime(30_000);
      const pending = lok.loadKorplan();
      lok.clock.accept(me().clock);
      lok.tick();
      expect(lok.state.planUnavailable).toBe(false);
      vi.advanceTimersByTime(11_000);
      lok.tick();
      expect(lok.clock.mode()).not.toBe("lost");
      expect(lok.state.planUnavailable).toBe(true);
      expect(lok.state.korplan?.rows?.length).toBeGreaterThan(0);
      await lok.loadKorplan();
      expect(lok.state.planUnavailable).toBe(false);
      send(Response.json({}, { status: 503 }));
      await pending;
      expect(lok.state.planUnavailable).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the previous instructions and rows before a new körplan arrives", async () => {
    const lok = lokWith({ me: me({ planRevision: "one" }), instructions, korplan: korplan(), sheet: "checkin" });
    const observed: string[] = [];
    lok.subscribe(() => {
      if (lok.state.me?.planRevision !== "two") return;
      if (lok.state.instructions?.pdf) observed.push("gammal PDF");
      if (lok.state.korplan?.rows?.length) observed.push("tidigare körplan");
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(answer(me(), "two")).mockRejectedValueOnce(new Error("offline")));
    await lok.refresh();
    expect(observed).toEqual([]);
    expect(lok.state.sheet).toBeNull();
  });

  it("distinguishes a failed read from a confirmed empty document on an older hub", async () => {
    const lok = lokWith({ me: me() });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ text: { sv: [42] }, pdf: null }))
      .mockResolvedValueOnce(Response.json({ text: {}, pdf: null, filename: null })));
    for (let attempt = 0; attempt < 2; attempt++) {
      await lok.loadInstructions();
      expect(lok.state.instructionsUnavailable).toBe(true);
      expect(lok.state.instructions).toBeNull();
    }
    await lok.loadInstructions();
    expect(lok.state.instructionsUnavailable).toBe(false);
    expect(lok.state.instructions?.text).toEqual({});
  });

  it("never shows an earlier answer or a future plan with a reused service id", async () => {
    const lok = lokWith({ me: me({ planRevision: "one" }) });
    let send!: (res: Response) => void;
    const old = new Promise<Response>(resolve => { send = resolve; });
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(old)
      .mockResolvedValueOnce(answer(me(), "two"))
      .mockResolvedValueOnce(answer(korplan({ number: "3" }), "three"))
      .mockResolvedValueOnce(answer({ text: { sv: "Använd spår 1" }, pdf: null }, "two")));
    const inFlight = lok.loadInstructions();
    await lok.refresh();
    await lok.loadInstructions();
    send(answer(instructions, "one"));
    await inFlight;
    expect(lok.state.instructions?.text?.sv).toBe("Använd spår 1");
    expect(lok.state.korplan).toBeNull();
  });
});
