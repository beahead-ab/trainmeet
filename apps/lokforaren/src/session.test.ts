import { afterEach, describe, expect, it, vi } from "vitest";
import { api, Problem, type DriverMe, type Korplan, type Presence } from "./api";
import { Memory, memoryStorage } from "./memory";
import { Lok } from "./store";
import { CLOCK, korplan, lokWith, me, notifier, offer, presence, services } from "./testdata";

function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const second = () => me({ driver: { ...me().driver, id: "forare-b", name: "Bo" }, service: null, start: null });

afterEach(() => vi.restoreAllMocks());

describe("one participation at a time (LOK-25, LOK-40)", () => {
  it("drops the old service and late results after a plan change with reused ids", async () => {
    const old = { ...services(), planRevision: "old" };
    const lok = lokWith({
      me: me({ planRevision: "old", service: null }), services: old, selected: offer("1"), route: "tjanst",
    });
    const delayed = pending<typeof old>();
    vi.spyOn(api, "services").mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(old);
    vi.spyOn(api, "list").mockResolvedValue({ drivers: [], planRevision: null, revision: null });
    vi.spyOn(api, "me").mockResolvedValue(me({ planRevision: "new", service: null }));
    const reading = lok.loadServices();
    await lok.refresh();
    delayed.resolve(old);
    await reading;
    await lok.loadPresence();
    expect(lok.state).toMatchObject({ services: null, selected: null });
    const fresh = { ...services([offer("2")]), planRevision: "new" };
    vi.mocked(api.services).mockResolvedValueOnce(fresh);
    await lok.loadServices();
    expect(lok.state.services).toEqual(fresh);
  });

  it("keeps the unfinished form mounted when the tab returns, unless the meet ended", async () => {
    const lok = lokWith({ phase: "join", needsCode: true, problem: "Kod behövs", sessionLost: true });
    const phases: string[] = [];
    lok.subscribe(() => phases.push(lok.state.phase));
    vi.spyOn(api, "me").mockRejectedValue(new Problem("Kom in", 401));
    vi.spyOn(api, "now").mockRejectedValueOnce(new Problem("offline", 0)).mockRejectedValueOnce(new Problem("Slut", 404));
    await lok.again();
    expect(phases.every(phase => phase === "join")).toBe(true);
    expect(lok.state).toMatchObject({ phase: "join", needsCode: true, problem: "Kod behövs", sessionLost: true });
    await lok.again();
    expect(lok.state.phase).toBe("nomeet");
  });

  it("does not interrupt a submitted join with a visibility check", async () => {
    const lok = lokWith({ phase: "join" });
    const read = vi.spyOn(api, "me").mockResolvedValue(second());
    vi.spyOn(api, "join").mockResolvedValue({ driver: second().driver, key: "synthetic" });
    const joining = lok.join("Bo", "medium", "sv", null);
    await Promise.all([joining, lok.again()]);
    expect(read).toHaveBeenCalledOnce();
    expect(lok.state).toMatchObject({ phase: "app", me: second(), busy: false });
  });

  it("does not restore the driver or send another request after leaving", async () => {
    const lok = lokWith({ me: me(), korplan: korplan(), services: services(), route: "forare", notice: "Gammalt" });
    const answer = pending<DriverMe>();
    vi.spyOn(api, "me").mockReturnValue(answer.promise);
    vi.spyOn(api, "leave").mockResolvedValue();
    const plan = vi.spyOn(api, "korplan").mockResolvedValue(korplan());
    const list = vi.spyOn(api, "list").mockResolvedValue({ drivers: [], planRevision: null, revision: null });
    const read = lok.again();
    expect(await lok.leave()).toBe(true);
    answer.resolve(me());
    await read;
    expect(lok.state).toMatchObject({ phase: "join", me: null, korplan: null, services: null, presence: null, notice: null, busy: false });
    expect(plan).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it("ignores an old 401, a profile, a photo and a presence list after a new join", async () => {
    const lok = lokWith({ me: me() });
    const old = pending<DriverMe>();
    const update = pending<DriverMe>();
    const list = pending<Presence[]>();
    const picture = pending<Blob>();
    vi.spyOn(api, "me").mockReturnValueOnce(old.promise).mockResolvedValue(second());
    vi.spyOn(api, "profile").mockReturnValue(update.promise);
    vi.spyOn(api, "removePhoto").mockReturnValue(update.promise);
    const photo = vi.spyOn(api, "photo");
    vi.spyOn(api, "list").mockImplementation(async () => ({ drivers: await list.promise, planRevision: null, revision: null }));
    vi.spyOn(api, "services").mockResolvedValue(services());
    vi.spyOn(api, "leave").mockResolvedValue();
    vi.spyOn(api, "join").mockResolvedValue({ driver: second().driver, key: "synthetic" });
    const reads = [lok.refresh(), lok.loadPresence()];
    const actions = [lok.profile({ name: "Kim" }), lok.removePhoto(), lok.photo(picture.promise)];
    await lok.leave();
    expect(await lok.join("Bo", "medium", "sv", null)).toBe(true);
    old.reject(new Problem("Gammal nyckel", 401));
    update.resolve(me());
    list.resolve([presence("Kim")]);
    picture.resolve(new Blob());
    await Promise.all(reads);
    expect(await Promise.all(actions)).toEqual([false, false, false]);
    expect(photo).not.toHaveBeenCalled();
    expect(lok.state).toMatchObject({ phase: "app", me: second(), problem: null, presence: null, services: null, sessionLost: false });
  });

  it("drops the old plan and clock when the phone loses its key during a read", async () => {
    const lok = lokWith({ me: me(), korplan: korplan(), paper: "34" });
    const plan = pending<Korplan>();
    vi.spyOn(api, "korplan").mockReturnValue(plan.promise);
    vi.spyOn(api, "me").mockRejectedValue(new Problem("Kom in", 401));
    vi.spyOn(api, "now").mockResolvedValue({
      name: "Nästa träff", meet_id: "b", version: 1, traffic_day: "mon", game_day: 1,
      run_key: "b".repeat(64), run_started: "2026-12-14T06:00:00Z",
      places: [], legs: [], clearances: [], clock: { ...CLOCK, seconds: 123, running: false },
      jump: null, day: null, switch: null, locked: null, switch_revision: null, withdrawn_switch: null, incompatible_switch: null, withdrawn: false, leader: null, external_clock: null, tellurian: null,
    });
    const old = lok.loadKorplan();
    await lok.refresh();
    plan.resolve(korplan());
    await old;
    expect(lok.state).toMatchObject({ phase: "join", meetName: "Nästa träff", me: null, korplan: null, paper: null, sessionLost: true });
    expect(lok.clock.seconds()).toBe(123);
  });

  it("keeps the newer driver if two reads finish in reverse order", async () => {
    const lok = lokWith({ me: me(), selected: offer("2") });
    const old = pending<DriverMe>();
    vi.spyOn(api, "me").mockReturnValueOnce(old.promise).mockResolvedValue(second());
    vi.spyOn(api, "now").mockRejectedValue(new Problem("offline", 0));
    const read = lok.refresh();
    await lok.refresh();
    old.resolve(me());
    await read;
    expect(lok.state).toMatchObject({ phase: "app", me: second(), selected: null });
  });
});

describe("20 and 10 minute reminders (LOK-41)", () => {
  it("remembers a reload but not another driver, day or meet with the same duty", async () => {
    const memory = new Memory(memoryStorage());
    const sound = vi.fn();
    const phone = (id: string, day = 1) => {
      const lok = new Lok({ memory, sound, notifier: notifier(), monotonic: () => 0 });
      lok.state = { ...lok.state, phase: "app", me: me({ driver: { ...me().driver, id } }) };
      for (const minutes of [20, 10]) {
        lok.clock.accept({ ...CLOCK, game_day: day, seconds: 21600 - 60 * minutes });
        lok.tick();
        lok.tick();
      }
      return lok;
    };
    phone("a");
    phone("a");
    expect(sound).toHaveBeenCalledTimes(2);
    phone("b");
    expect(sound).toHaveBeenCalledTimes(4);
    const later = phone("b", 2);
    expect(sound).toHaveBeenCalledTimes(6);
    vi.spyOn(api, "leave").mockResolvedValue();
    await later.leave();
    expect(memory.get("aviserat", null)).toBeNull();
    phone("b", 2);
    expect(sound).toHaveBeenCalledTimes(8);
  });

  it("does not repeat a reminder on every tick without local storage", () => {
    const sound = vi.fn();
    const lok = new Lok({ memory: new Memory(null), sound, notifier: notifier(), monotonic: () => 0 });
    lok.state = { ...lok.state, phase: "app", me: me() };
    lok.clock.accept({ ...CLOCK, seconds: 21600 - 600 });
    lok.tick();
    lok.tick();
    expect(sound).toHaveBeenCalledOnce();
  });
});
