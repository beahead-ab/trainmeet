import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGE_KINDS } from "./api";
import { Memory, memoryStorage } from "./memory";
import { Lok } from "./store";
import { guessLanguage, LANGUAGES, languageOf, TEXT } from "./text";
import { CLOCK, hub, korplan, lokWith, me, notifier, offer, services } from "./testdata";

// What the driver does, against a fetch that answers like the hub (hub/driver_api.py).

const NOW = { meet_id: "provbanan", name: "Provbanan", clock: CLOCK, places: [{ place: "nby", code: "Nby", name: "Norrby" }] };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-18T09:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the driver's map choice (LF14, LOK-27)", () => {
  const choice = (shown: boolean) => me({ service: null, assignment: "forare-a", show_on_map: shown });
  const path = "/api/drift/1/drivers/me";

  it("ignores a late read from before a confirmed change even at the same event number", async () => {
    const lok = lokWith({ me: choice(true) });
    let deliver!: () => void;
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      if (init.method === "GET") {
        await new Promise<void>(resolve => { deliver = resolve; });
        return Response.json(choice(true));
      }
      return Response.json(choice(false));
    });
    const reading = lok.refresh();
    expect(await lok.profile({ show_on_map: false })).toBe(true);
    deliver();
    await reading;
    expect(lok.state.me?.show_on_map).toBe(false);
  });

  it("checks the saved choice after a lost answer without sending another change", async () => {
    const lok = lokWith({ me: choice(false) });
    const { calls } = hub({
      ["POST " + path]: { status: 503 },
      ["GET " + path]: { body: choice(true) },
    });
    expect(await lok.profile({ show_on_map: true })).toBe(false);
    expect(lok.state.me?.show_on_map).toBe(true);
    expect(calls.filter(c => c.method === "POST")).toHaveLength(1);
  });

  it.each([true, false])("reads the choice back after a truncated success when setting %s", async shown => {
    const lok = lokWith({ me: choice(!shown) });
    const fetch = vi.fn(async (_: string, init: RequestInit) => init.method === "POST"
      ? new Response('{"driver":', { headers: { "X-TrainMeet-Assignment": "forare-a" } })
      : Response.json(choice(shown)));
    vi.stubGlobal("fetch", fetch);
    expect(await lok.profile({ show_on_map: shown })).toBe(false);
    expect(fetch.mock.calls.map(([, req]) => req.method)).toEqual(["POST", "GET"]);
    expect(lok.state.me?.show_on_map).toBe(shown);
    expect(lok.state.mapFeedback).toBe("reread");
    expect(lok.state.problem).toBeNull();
  });

  it("does not treat a missing choice or two broken replies as proof that sharing is off", async () => {
    const lok = lokWith({ me: choice(false) });
    let readable = false;
    const { calls } = hub({
      ["POST " + path]: { body: me({ assignment: "forare-a" }) },
      ["GET " + path]: () => ({ body: readable ? choice(true) : {} }),
    });
    expect(await lok.profile({ show_on_map: true })).toBe(false);
    expect(lok.state.mapFeedback).toBe("unknown");
    expect(lok.state.problem).toBeNull();
    expect(lok.state.busy).toBe(false);
    expect(await lok.profile({ show_on_map: true })).toBe(false);
    expect(calls.map(c => c.method)).toEqual(["POST", "GET"]);
    readable = true;
    await lok.readMapChoice();
    expect(lok.state.me?.show_on_map).toBe(true);
    expect(lok.state.mapFeedback).toBe("reread");
    expect(lok.state.problem).toBeNull();
    expect(calls.map(c => c.method)).toEqual(["POST", "GET", "GET"]);
  });

  it.each(["wrong-driver", "wrong-value", "no-assignment"])(
    "checks a mismatched confirmation and waits for a complete answer (%s)", async mode => {
      const lok = lokWith({ me: choice(true) });
      const answer = choice(mode === "wrong-value");
      if (mode === "wrong-driver") answer.driver.id = "other";
      if (mode === "no-assignment") delete answer.assignment;
      const incomplete = choice(false);
      delete incomplete.assignment;
      const { calls } = hub({
        ["POST " + path]: { body: answer },
        ["GET " + path]: { body: incomplete },
      });
      expect(await lok.profile({ show_on_map: false })).toBe(false);
      expect(lok.state.mapFeedback).toBe("unknown");
      expect(lok.state.me?.driver.id).toBe("forare-a");
      expect(calls.map(c => c.method)).toEqual(["POST", "GET"]);
    },
  );

  it("limits both the write and its one re-read when the network goes silent", async () => {
    const lok = lokWith({ me: choice(true) });
    const requests: string[] = [];
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => new Promise((_, reject) => {
      requests.push(init.method!);
      init.signal?.addEventListener("abort", () => reject(new DOMException("Timeout", "AbortError")));
    }));
    const answer = lok.profile({ show_on_map: false });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(requests).toEqual(["POST"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toEqual(["POST", "GET"]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await answer).toBe(false);
    expect(lok.state.busy).toBe(false);
    expect(lok.state.mapFeedback).toBe("unknown");
    expect(lok.state.problem).toBeNull();
    expect(requests).toEqual(["POST", "GET"]);
  });

  it("does not submit a choice for a driver without a current assignment marker", async () => {
    const lok = lokWith({ me: me({ show_on_map: false }) });
    const { calls } = hub({});
    expect(await lok.profile({ show_on_map: true })).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe("language on the phone (ST10)", () => {
  it("honours the first supported language, Norwegian variants and an explicit choice on return", () => {
    vi.stubGlobal("navigator", { languages: ["fr", "da-DK"], language: "fr" });
    expect(guessLanguage()).toBe("da");
    for (const tag of ["no", "nb-NO", "nn-NO"]) expect(languageOf(tag)).toBe("nb");
    expect(languageOf("de-AT")).toBe("de");
    expect(languageOf("en_GB")).toBe("en");
    const memory = new Memory(memoryStorage());
    const phone = new Lok({ memory });
    expect(phone.state.language).toBe("da");
    phone.setLanguage("de");
    expect(new Lok({ memory }).state.language).toBe("de");
  });

  it.each(LANGUAGES)("keeps the driver messages and reminder values in %s", language => {
    const words = TEXT[language];
    expect(words.lang).toBe(language);
    expect(words.reasons.service_taken).toBe(words.taken);
    if (language !== "sv") expect(Object.keys(words.reasons).sort()).toEqual(Object.keys(TEXT.en.reasons).sort());
    const reminder = words.remind(20, "AB12", "06:00", words.remindReal(5));
    for (const part of ["20", "AB12", "06:00", "≈ 5"]) expect(reminder).toContain(part);
    expect(words.pagesPrice(2, 15)).toMatch(/2 .+ · 15 /);
  });
});

describe("coming in (LOK-01, LOK-16, LOK-32)", () => {
  it("reads a personal card before Kom in and serialises changes against its revision", async () => {
    const lok = lokWith({ phase: "loading" });
    const profile = { name: "Kim Ek", level: "medium", language: "de", photo_base64: null };
    const driver = { ...me().driver, linked: true };
    let revision = 1;
    const { calls } = hub({
      "GET /api/hub": { body: { person: "Kim" } },
      "GET /api/drift/1/now": { body: NOW },
      "GET /api/drift/1/drivers/me": { status: 401 },
      "GET /api/drift/1/drivers/id-profile": { body: { profile_key: "v1", profile } },
    });
    await lok.start();
    expect(lok.state.phase).toBe("join");
    expect(lok.state.language).toBe("de");
    expect(lok.state.card?.profile).toEqual(profile);
    expect(calls.filter(c => c.path.endsWith("id-profile"))).toHaveLength(1);
    const loggedIn = { body: me({ driver, service: null }) };
    const joined = hub({
      "POST /api/drift/1/drivers/join": { status: 201, body: { driver, key: "secret" } },
      "GET /api/drift/1/drivers/me": loggedIn,
      "POST /api/drift/1/drivers/id-profile": () => ({ body: { profile_key: "v" + ++revision, profile } }),
      "POST /api/drift/1/drivers/me": loggedIn,
      "POST /api/drift/1/drivers/me/photo/remove": loggedIn,
      "POST /api/drift/1/drivers/leave": { status: 204 },
    });
    expect(await lok.join("Kim Ek", "medium", "de", null)).toBe(true);
    expect(joined.calls[0]?.body).toMatchObject({ name: "Kim Ek", profile_key: "v1" });
    await lok.profile({ state: "pause" });
    await Promise.all([lok.changeLanguage("da"), lok.changeLanguage("nb")]);
    await lok.removePhoto();
    const writes = joined.calls.filter(c => c.path.endsWith("id-profile")).map(c => c.body);
    expect(writes).toEqual(["v1", "v2", "v3", "v4"].map((key, index) => ({
      profile_key: key, driver: driver.id, language: index === 0 ? "de" : "nb", photo_changed: index === 3,
    })));
    await lok.leave();
    await lok.again();
    expect(lok.state.phase).toBe("left");
    expect(lok.state.hub).toBeNull();
    expect(lok.state.card).toBeNull();
  });

  it("keeps local edits when a newer card exists, without replaying them on another account", async () => {
    const driver = { ...me().driver, linked: true };
    const lok = lokWith({ me: me({ driver }), card: { profile_key: "old", profile: null } });
    const { calls } = hub({
      "POST /api/drift/1/drivers/me": { body: me({ driver: { ...driver, name: "Lokal" } }) },
      "POST /api/drift/1/drivers/id-profile": { status: 409 },
    });
    expect(await lok.profile({ name: "Lokal" })).toBe(true);
    expect(lok.state.me?.driver.name).toBe("Lokal");
    expect(lok.state.cardError).toBe(true);
    await lok.changeLanguage("en");
    expect(calls.filter(c => c.path.endsWith("id-profile"))).toHaveLength(1);
  });

  it("never looks for an ID profile for a guest", async () => {
    const lok = lokWith({ phase: "loading" });
    const { calls } = hub({
      "GET /api/hub": { body: { person: null, id_login: true } },
      "GET /api/drift/1/now": { body: NOW },
      "GET /api/drift/1/drivers/me": { status: 401 },
    });
    await lok.start();
    expect(lok.state.phase).toBe("join");
    expect(lok.state.cardError).toBe(false);
    expect(calls.some(c => c.path.endsWith("id-profile"))).toBe(false);
  });

  it("joins with the QR code's code, the name and the level, and the cookie does the rest", async () => {
    const lok = lokWith({ phase: "join" });
    lok.readCode("#kod=482915");
    const { calls } = hub({
      "POST /api/drift/1/drivers/join": { status: 201, body: { driver: me().driver, key: "telefonens-nyckel" } },
      "GET /api/drift/1/drivers/me": { body: me({ service: null, start: null }) },
    });
    expect(await lok.join(" Kim Ek ", "medium", "sv", null)).toBe(true);
    expect(calls[0]).toEqual({ method: "POST", path: "/api/drift/1/drivers/join", body: { name: "Kim Ek", level: "medium", code: "482915" } });
    expect(lok.state.phase).toBe("app");
    expect(lok.state.route).toBe("tag");
    expect(JSON.stringify(lok.state)).not.toContain("telefonens-nyckel");
  });

  it.each(["jag", "instruktioner", "forare"] as const)("keeps %s if chosen before the first reply about the driver", async route => {
    const lok = lokWith({ phase: "join" });
    let reply!: (r: Response) => void;
    const pending = new Promise<Response>(resolve => { reply = resolve; });
    const requested = new Promise<void>(resolve => {
      vi.stubGlobal("fetch", vi.fn()
        .mockResolvedValueOnce(Response.json({ driver: me().driver }, { status: 201 }))
        .mockImplementationOnce(() => { resolve(); return pending; }));
    });
    const joining = lok.join("Kim", "medium", "sv", null);
    await requested;
    expect(lok.state.phase).toBe("app");
    expect(lok.state.route).toBe("tag");
    lok.navigate(route);
    reply(Response.json(me({ service: null, start: null })));
    expect(await joining).toBe(true);
    expect(lok.state.me?.driver.id).toBe(me().driver.id);
    expect(lok.state.route).toBe(route);
  });

  it("asks for the code when the hub wants it, off the meet's network", async () => {
    const lok = lokWith({ phase: "join", code: null });
    hub({ "POST /api/drift/1/drivers/join": { status: 422, body: { detail: "Skanna QR-koden på träffen, eller skriv koden." } } });
    expect(await lok.join("Kim", "easy", "sv", null)).toBe(false);
    expect(lok.state.needsCode).toBe(true);
    expect(lok.state.problem).toBe("Skanna QR-koden på träffen, eller skriv koden.");
  });

  it("joins again when the session is lost", async () => {
    const lok = lokWith({ me: me() });
    hub({ "GET /api/drift/1/drivers/me": { status: 401, body: { detail: "Kom in med QR-koden på träffen först." } }, "GET /api/drift/1/now": { body: NOW } });
    await lok.refresh();
    expect(lok.state.phase).toBe("join");
    expect(lok.state.sessionLost).toBe(true);
    expect(lok.state.me).toBeNull();
  });
});

describe("the list and the search (LOK-17, LOK-18, LOK-32)", () => {
  it("discards previous hits immediately and ignores the first reply after 1, 2, 1", async () => {
    const lok = lokWith({me:me({service:null}), services:{...services(),kind:"train"}});
    const pending: ((res: Response) => void)[] = [];
    vi.stubGlobal("fetch", () => new Promise(resolve => pending.push(resolve)));
    const first = lok.loadServices("1");
    const second = lok.loadServices("2");
    const again = lok.loadServices("1");
    expect(lok.state.services?.kind).toBe("train");
    expect(lok.state.services?.services).toEqual([]);
    pending[2]!(Response.json(services([offer("1", {exact:true, taken:true})])));
    await again;
    pending[0]!(Response.json(services([offer("1", {exact:true})])));
    pending[1]!(Response.json({}, {status:503}));
    await Promise.all([first,second]);
    expect(lok.state.problem).toBeNull();
    expect(lok.state.services?.services?.[0]?.taken).toBe(true);
    const clear = lok.loadServices("");
    expect(lok.state.services?.services).toEqual([]);
    pending[3]!(Response.json({}, {status:503}));
    await clear;
    expect(lok.state.problem).toBeTruthy();
    expect(lok.state.services?.services).toEqual([]);
  });

  it("keeps local filters for a card and a refresh but clears them on number, plan or day changes", async () => {
    const filter = {from:"06:05", station:"sjv", level:"easy"} as const;
    for (const change of ["search", "version", "day"]) {
      const current = me({ service:null });
      const lok = lokWith({ me:current, route:"tag" });
      lok.filterServices(filter);
      lok.select(offer("2"));
      lok.navigate("tag");
      const { calls } = hub({
        "GET /api/drift/1/drivers/services": { body:services() },
        "GET /api/drift/1/drivers/me": { body:{...current,clock:{...current.clock,game_day:current.clock.game_day+1}} },
      });
      await lok.loadServices();
      expect(lok.state.serviceFilters).toEqual(filter);
      expect(calls).toHaveLength(1);
      if (change === "search") await lok.loadServices("1");
      else {
        if (change === "version") {
          lok.state.me = {...current, planRevision:"previous"};
          hub({"GET /api/drift/1/drivers/me":{body:current}});
        }
        await lok.refresh();
      }
      expect(lok.state.serviceFilters).toEqual({});
    }
  });

  it("reads the list, and searches on the paper's number", async () => {
    const lok = lokWith({ me: me({ service: null }) });
    const { calls } = hub({
      "GET /api/drift/1/drivers/services": { body: services() },
      "GET /api/drift/1/drivers/services?q=5": { body: services([offer("5", { exact: true })]) },
    });
    await lok.loadServices("");
    expect(lok.state.services?.services?.map((s) => s.number)).toEqual(["1", "5", "2", "3"]);
    await lok.loadServices("5");
    expect(calls.at(-1)?.path).toBe("/api/drift/1/drivers/services?q=5");
    expect(lok.state.services?.services?.map((s) => [s.number, s.exact])).toEqual([["5", true]]);
  });

  it("keeps the paper's number beside the plan's when they differ (LOK-19)", async () => {
    const lok = lokWith({ me: me({ service: null }) });
    hub({
      "POST /api/drift/1/drivers/claim": { body: me({ service: offer("2", { taken: true }) }) },
      "GET /api/drift/1/drivers/korplan": { body: korplan({ number: "2" }) },
    });
    lok.paperHint("34");
    expect(await lok.claim(offer("2"), lok.state.paper)).toBe(true);
    expect(lok.paperOf(offer("2"))).toBe("34");
    expect(lok.state.route).toBe("korplan");
  });
});

describe("the first one gets the service (LOK-40)", () => {
  it("updates a service that another driver takes while the card or its instructions are open", async () => {
    for (const route of ["tjanst", "banan", "instruktioner"] as const) {
      const driver = me({ service: null });
      const lok = lokWith({ me: driver, selected: offer("1"), route: "tjanst" });
      lok.navigate(route);
      const { calls } = hub({
        "GET /api/drift/1/drivers/me": { body: driver },
        "GET /api/drift/1/drivers/services": { body: services([offer("1", { taken: true, driver_name: "Bo" })]) },
      });
      await lok.again();
      expect(lok.state.route).toBe(route);
      expect(lok.state.selected?.driver_name).toBe("Bo");
      expect(calls.every(c => c.method === "GET")).toBe(true);
    }
  });

  it("refreshes the open service card after a late claim from the paper comparison", async () => {
    const waiting = me({ service:offer("24", {paper:"waiting"}) });
    const selected = offer("1");
    const lok = lokWith({ me:waiting, route:"tjanst", selected, paper:"24" });
    hub({
      "POST /api/drift/1/drivers/claim": { status:409, reason:"service_done", body:{ detail:"Tjänsten är redan avslutad i dag." } },
      "GET /api/drift/1/drivers/services": { body:services([offer("1", {done:true})]) },
    });
    expect(await lok.claim(selected, "24")).toBe(false);
    expect(lok.state.selected?.done).toBe(true);
    expect(lok.state.problem).toBe("Tjänsten är redan avslutad i dag.");
    expect(lok.state.me?.service?.paper).toBe("waiting");
    expect(lok.state.paper).toBe("24");
  });

  it("says it is taken when someone else was first, and reads the list again", async () => {
    const lok = lokWith({ me: me({ service: null }) });
    const { calls } = hub({
      "POST /api/drift/1/drivers/claim": { status: 409, reason: "service_taken", body: { detail: "Tjänsten är tagen." } },
      "GET /api/drift/1/drivers/services": { body: services([offer("1", { taken: true, driver: "forare-b", driver_name: "Bo" })]) },
    });
    expect(await lok.claim(offer("1"))).toBe(false);
    expect(lok.state.problem).toBe("Tjänsten är tagen. Någon annan hann före.");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /api/drift/1/drivers/claim", "GET /api/drift/1/drivers/services"]);
    expect(lok.state.services?.services?.[0]?.driver_name).toBe("Bo");
    lok.setLanguage("en");
    await lok.claim(offer("1"));
    expect(lok.state.problem).toBe("The service is taken. Someone else was first.");
  });
});

describe("the four messages (LOK-23)", () => {
  it("sends Försenad, Står på linjen, Behöver hjälp and Loket krånglar", async () => {
    const lok = lokWith({ me: me() });
    const { calls } = hub({
      "POST /api/drift/1/drivers/messages": (_url, init) => ({
        status: 201,
        body: { seq: 9, kind: JSON.parse(String(init.body)).kind, driver: "forare-a", model_time: "06:04", wall_time: "2026-11-18T09:00:00Z" },
      }),
    });
    for (const kind of MESSAGE_KINDS) expect(await lok.send(kind)).toBe(true);
    expect(calls.map((c) => c.body)).toEqual([{ kind: "delayed" }, { kind: "stopped_on_line" }, { kind: "needs_help" }, { kind: "engine_trouble" }]);
    expect(lok.state.notice).toBe("Skickat 06:04 · Loket krånglar");
    lok.setLanguage("de");
    expect(lok.state.notice).toBe("Gesendet um 06:04 · Lokstörung");
    lok.dismiss();
    lok.setLanguage("nb");
    expect(lok.state.notice).toBeNull();
  });
});

describe("the reminders 20 and 10 game minutes before the start (LOK-41)", () => {
  const starting = () => me({ start: { time: "06:30", seconds: 6 * 3600 + 30 * 60, in_game_seconds: 0, in_real_seconds: null } });

  it("come as a banner in the app when notifications are not allowed, each once", () => {
    const lok = lokWith({ me: starting() });
    lok.clock.accept({ ...CLOCK, seconds: 6 * 3600 + 9 * 60 + 50 }); // 20 min 10 s to go
    lok.tick();
    expect(lok.state.notice).toBeNull();
    vi.advanceTimersByTime(5_000); // ×4: 20 game seconds later, 19 min 50 s to go
    lok.tick();
    expect(lok.state.notice).toBe("20 min kvar till tjänst 1 · börjar 06:30 (≈ 5 min i verklig tid)");
    lok.dismiss();
    lok.tick();
    expect(lok.state.notice).toBeNull();
    lok.clock.accept({ ...CLOCK, seconds: 6 * 3600 + 20 * 60 + 5 });
    lok.tick();
    expect(lok.state.notice).toBe("10 min kvar till tjänst 1 · börjar 06:30 (≈ 3 min i verklig tid) Körplanen öppnas.");
  });

  it("names the train in reminders on a meet without duties", () => {
    const service = offer("101", { service: { kind: "train", id: "t101" } });
    const lok = lokWith({ me: { ...starting(), service } });
    lok.clock.accept({ ...CLOCK, seconds: 6 * 3600 + 10 * 60 });
    lok.tick();
    expect(lok.state.notice).toBe("20 min kvar till tåg 101 · avgår 06:30 (≈ 5 min i verklig tid)");
  });

  it("come as a notification when the phone allows it", () => {
    const told = notifier(true);
    const lok = lokWith({ me: starting() }, { notifier: told });
    lok.clock.accept({ ...CLOCK, seconds: 6 * 3600 + 10 * 60 + 30 });
    lok.tick();
    expect(told.shown).toEqual(["20 min kvar till tjänst 1 · börjar 06:30 (≈ 5 min i verklig tid)"]);
    expect(lok.state.notice).toBeNull();
  });

  it("stay quiet when the driver has turned them off, or the clock stands", () => {
    const lok = lokWith({ me: starting(), remindersOn: false });
    lok.clock.accept({ ...CLOCK, seconds: 6 * 3600 + 10 * 60 + 30 });
    lok.tick();
    expect(lok.state.notice).toBeNull();
    const stopped = lokWith({ me: starting() });
    stopped.clock.accept({ ...CLOCK, seconds: 6 * 3600 + 10 * 60 + 30, running: false });
    stopped.tick();
    expect(stopped.state.notice).toBeNull();
  });
});

describe("releasing and leaving (LOK-25, LOK-41)", () => {
  it("releases, stands as Paus, and leaves the meet", async () => {
    const lok = lokWith({ me: me(), korplan: korplan() });
    const { calls } = hub({
      "POST /api/drift/1/drivers/release": { body: me({ service: null }) },
      "POST /api/drift/1/drivers/me": { body: me({ service: null, driver: { ...me().driver, state: "pause" } }) },
      "POST /api/drift/1/drivers/leave": { status: 204 },
    });
    expect(await lok.release("pause")).toBe(true);
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ["/api/drift/1/drivers/release", {}],
      ["/api/drift/1/drivers/me", { state: "pause" }],
    ]);
    expect(lok.state.me?.driver.state).toBe("pause");
    expect(lok.state.route).toBe("forare");
    expect(await lok.leave()).toBe(true);
    expect(lok.state.phase).toBe("join");
    expect(lok.state.me).toBeNull();
  });
});
