import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Screen } from "./App";
import { groupServices, minutesTo } from "./Tag";
import { type Lok } from "./store";
import { CLOCK, korplan, lokWith, me, offer, presence, services } from "./testdata";

afterEach(() => vi.unstubAllGlobals());

function page(lok: Lok) {
  return renderToStaticMarkup(<Screen lok={lok} state={lok.state} now={lok.clock.seconds()} />);
}

const available = services([offer("2", { start: { time: "07:20", place: "nby", place_name: "Norrby" } })]);

const reality = { reality: true, clearances: false, arrival: false };
const moving = { train: "t101", train_number: "101", place: null, section: "s-asn-mla", state: "on_the_way" as const,
  from_place: "asn", to_place: "mla", delay: null, paper: false };

function onLine() {
  const own = me({ settings: reality });
  const checked = { place: "asn", place_name: "Åsen", track: null, train: "t101", train_number: "101",
    model_time: "06:09", age_seconds: 30, fading: false };
  const you = presence("Kim Ek", { driver: own.driver, me: true, checkin: checked, service_number: "1", train_number: "101" });
  const plan = korplan({ settings: reality, position: moving });
  const lok = lokWith({ route: "forare", me: own, korplan: plan, presence: [you, presence(null, { service_number: "2" })] });
  lok.clock.accept({ ...CLOCK, time: "06:11", seconds: 22260, running: false });
  return lok;
}

it("keeps the driver's check-in at Åsen while the train moves on to Mellanå", () => {
  const lok = onLine();
  const html = page(lok);
  expect(html).toContain("Incheckad i Åsen 06:09");
  expect(html).toContain("Tåg 101 på linjen mot Mellanå");
  expect(html).toContain("enligt stationerna");
  expect(html).toMatch(/>Åsen<.*>Du<.*Tåg 101 på linjen mot Mellanå.*>Mellanå</);
  lok.state.korplan = korplan({ settings: reality, position: {
    ...moving, state: "at", place: "mla", from_place: null, to_place: null, section: null,
  } });
  expect(page(lok)).toMatch(/>Åsen<.*>Du<.*>Mellanå<.*Tåg 101 står i Mellanå/);
  expect(page(lok)).not.toContain("på linjen mot");
});

it("never infers a train from a driver, an old plan or a different service", () => {
  const lok = onLine();
  const own = lok.state.me!;
  const plan = lok.state.korplan!;
  for (const invalid of [
    { position: null }, { position: { ...moving, state: "planned" as const } },
    { settings: { ...reality, reality: false } }, { planRevision: "new" },
    { clock: { ...CLOCK, game_day: 2 } }, { service: offer("2").service },
    { position: { ...moving, train: "other" } }, { position: { ...moving, to_place: "sjv" } },
    { position: { ...moving, to_place: "nby" } },
  ]) {
    lok.state.korplan = { ...plan, ...invalid };
    expect(page(lok)).not.toContain("enligt stationerna");
  }
  lok.state.korplan = plan;
  lok.state.planUnavailable = true;
  expect(page(lok)).not.toContain("enligt stationerna");
  lok.state.planUnavailable = false;
  lok.state.me = { ...own, assignment: "new" };
  expect(page(lok)).not.toContain("enligt stationerna");
  lok.state.me = own;
  lok.state.presence = [presence("Kim Ek", { me: true, service_number: "1", driver: { ...own.driver, state: "pause" } })];
  expect(page(lok)).not.toContain("enligt stationerna");
  expect(page(lok)).toContain("Paus");
});

function atTime(number: string, time: string | null, day_offset = 0) {
  return offer(number, { start: { time, day_offset, place: "nby", place_name: "Norrby" } });
}

it("keeps a late service available without announcing a past, taken, finished or unknown start", () => {
  const late = services([atTime("3", "06:03"), atTime("4", null),
    { ...atTime("5", "06:10"), taken: true }, { ...atTime("6", "06:07"), done: true }]);
  const lok = lokWith({ me: me(), route: "forare", presenceServices: late });
  lok.clock.accept({ ...CLOCK, running: false });
  expect(page(lok)).toContain("Lediga tjänster · nästa börjar 06:03");
  lok.clock.accept({ ...CLOCK, seconds: CLOCK.seconds + 1, running: false });
  expect(page(lok)).toContain(">Lediga tjänster<");
  lok.state.presenceServices = services([]);
  expect(page(lok)).toContain("Inga lediga tjänster just nu.");
});

it("never promises a departure without a current clock for the same game day", () => {
  const lok = lokWith({ me: me(), route: "forare", presenceServices: available });
  expect(page(lok)).toContain(">Lediga tjänster<");
  lok.clock.accept({ ...CLOCK, game_day: 2 });
  expect(page(lok)).toContain(">Lediga tjänster<");
  lok.clock.accept({ ...CLOCK, running: false });
  expect(page(lok)).toContain("nästa börjar 07:20");
  vi.spyOn(lok.clock, "mode").mockReturnValue("lost");
  expect(page(lok)).toContain(">Lediga tjänster<");
});

it.each([
  ["sv", "Lediga tåg · nästa avgår"],
  ["da", "Ledige tog · næste afgang"],
  ["nb", "Ledige tog · neste avgang"],
  ["en", "Available trains · next departure"],
  ["de", "Freie Züge · nächste Abfahrt"],
] as const)("gives the next departure after midnight without a duty in %s", (language, message) => {
  const trains = [atTime("1", "00:07"), atTime("2", "00:07", 1), atTime("3", "00:26", 1)];
  const lok = lokWith({ language, me: me({ service: null, start: null }), route: "forare",
    presenceServices: { ...services(trains), kind: "train" } });
  lok.clock.accept({ ...CLOCK, seconds: 23 * 3600, running: false });
  expect(page(lok)).toContain(message + " 00:07 +1");
  lok.clock.accept({ ...CLOCK, seconds: 86400 + 8 * 60, running: false });
  expect(page(lok)).toContain(message + " 00:26 +1");
});

it("orders and filters services by their actual start, even with repeated times", () => {
  const first = atTime("1", "00:07");
  const next = atTime("2", "00:07", 1);
  const list = [next, atTime("3", "23:55"), first];
  expect(groupServices(list).rest.map(g => g.start)).toEqual(["00:07", "23:55", "00:07 +1"]);
  expect(minutesTo(first.start, 23 * 3600)).toEqual(0);
  expect(minutesTo(next.start, 23 * 3600)).toEqual(67);
  const lok = lokWith({ me: me({ service: null, start: null }), route: "tag",
    services: services(list), serviceFilters: { from: "00:07 +1" } });
  lok.clock.accept({ ...CLOCK, seconds: 23 * 3600, running: false });
  const html = page(lok);
  expect(html).toContain('value="00:07 +1" selected=""');
  expect(html.indexOf('value="23:55"')).toBeLessThan(html.indexOf('value="00:07 +1"'));
  expect(html.match(/class="lok-nummer tm-mono">[^<]+/g)).toEqual(['class="lok-nummer tm-mono">2']);
});

it("reads all departures on Förare without replacing the search in Tåg", async () => {
  const match = services([offer("1", { taken: true })]);
  const lok = lokWith({ me: me(), route: "forare", query: "1", services: match });
  lok.clock.accept(CLOCK);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/list")) return Response.json([presence("Bo")]);
    if (url.endsWith("/services")) return Response.json(available);
    throw new Error("Unexpected request");
  });
  await lok.loadPresence();
  expect(page(lok)).toContain("Lediga tjänster · nästa börjar 07:20");
  lok.navigate("tag");
  expect(lok.state.query).toBe("1");
  expect(lok.state.services).toEqual(match);
});

it("does not restore a name from a previous read when the latest list is anonymous", async () => {
  const lok = lokWith({ me: me(), route: "forare" });
  let answer!: (r: Response) => void;
  const slow = new Promise<Response>(resolve => { answer = resolve; });
  let reads = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/list")) return reads++ ? Response.json([presence(null)]) : slow;
    return Response.json({ ...available, revision: 6 });
  });
  const first = lok.loadPresence();
  await lok.loadPresence();
  expect(lok.state.presence?.[0]?.driver.name).toBeNull();
  answer(Response.json([presence("Jon")]));
  await first;
  expect(lok.state.presence?.[0]?.driver.name).toBeNull();
  expect(page(lok)).not.toContain("Jon");
});

it.each([["old", "5"], ["new", "4"]])("keeps plan %s and event %s separate from newer services", async (plan, event) => {
  const lok = lokWith({ me: me({ planRevision: "new" }), route: "forare" });
  vi.stubGlobal("fetch", async (url: string) => {
    const list = url.endsWith("/list");
    return Response.json(list ? [presence("Jon")] : { ...available, revision: 5 }, {
      headers: { "X-TrainMeet-Revision": list ? plan : "new", "X-TrainMeet-Driver-Revision": event },
    });
  });
  await lok.loadPresence();
  expect(page(lok)).not.toContain("Jon");
});

it("discards a delayed old list even when the game day changes with the same plan", async () => {
  const lok = lokWith({ me: me({ service: null }), route: "forare", presence: [presence("Bo")] });
  let answer!: (r: Response) => void;
  const slow = new Promise<Response>(resolve => { answer = resolve; });
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/me")) return Response.json(me({ service: null, clock: { ...CLOCK, game_day: 2 } }));
    return url.endsWith("/list") ? slow : Response.json(available);
  });
  const read = lok.loadPresence();
  await lok.refresh();
  answer(Response.json([presence("Jon")]));
  await read;
  expect(lok.state.me?.clock.game_day).toBe(2);
  expect(lok.state.presence).toBeNull();
  expect(page(lok)).not.toContain("Inga lediga tjänster");
});

it("clears previous names if the new list is refused", async () => {
  const lok = lokWith({ me: me(), route: "forare", presence: [presence("Jon")], presenceServices: available });
  lok.clock.accept(CLOCK);
  vi.stubGlobal("fetch", async (url: string) => url.endsWith("/list")
    ? Response.json({detail: "Nekad"}, {status: 403}) : Response.json(available));
  await lok.loadPresence();
  expect(page(lok)).not.toContain("Jon");
  expect(page(lok)).not.toContain("07:20");
  expect(page(lok)).toContain("Försök igen");
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/list") ? [presence("Bo")] : available));
  await lok.loadPresence();
  expect(page(lok)).toContain("Bo");
  expect(page(lok)).toContain("07:20");
  expect(lok.state.presenceProblem).toBeNull();
});

it("retries a mismatched pair once and opens the complete list from the explicit link", async () => {
  const lok = lokWith({ me: me({ planRevision: "same" }), route: "forare",
    query: "1", serviceFilters: { station: "asn" }, services: services([]) });
  let reads = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    const list = url.endsWith("/list");
    if (list) reads++;
    return Response.json(list ? [presence(reads === 1 ? "Jon" : "Bo")] : { ...available, revision: 6 }, {
      headers: { "X-TrainMeet-Revision": "same", "X-TrainMeet-Driver-Revision": reads === 1 ? "5" : "6" },
    });
  });
  await lok.loadPresence();
  expect(reads).toBe(2);
  expect(page(lok)).toContain("Bo");
  expect(page(lok)).not.toContain("Jon");
  lok.showAvailable();
  expect(lok.state).toMatchObject({ query: "", route: "tag", serviceFilters: {}, services: available, presence: null });
});

it("will not keep a stale roster if the meet changed while the phone was on Förare", async () => {
  const lok = lokWith({ me: me({ planRevision: "old" }), route: "forare",
    presence: [presence("Jon")], presenceServices: available });
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/list") ? [presence("Bo")] : available,
    { headers: { "X-TrainMeet-Revision": "new" } }));
  await lok.loadPresence();
  expect(lok.state.presence).toBeNull();
  expect(lok.state.presenceServices).toBeNull();
});

it("drops a cached response older than the last full list, even while Tåg has a search", async () => {
  const lok = lokWith({ me: me(), route: "forare", query: "2", presence: [presence(null)],
    presenceServices: { ...available, revision: 7 }, services: { ...services([]), revision: 4 } });
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/list")
    ? [presence("Jon")] : { ...available, revision: 6 }));
  await lok.loadPresence();
  expect(page(lok)).not.toContain("Jon");
});
