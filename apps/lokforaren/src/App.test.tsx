import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Korplan } from "./api";
import type { LokState } from "./store";
import { Screen } from "./App";
import { LANGUAGES, LANGUAGE_NAMES, TEXT } from "./text";
import { CLOCK, korplan, lokWith, me, offer, presence, row, rows, services } from "./testdata";

// The app as the phone draws it, from the hub's answers (LOK-36, LOK-38).

const at = (time: string) => {
  const [h, m, s] = time.split(":").map(Number);
  return (h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-18T09:00:00Z"));
});
afterEach(() => vi.useRealTimers());

function draw(state: Partial<LokState>, time = "06:03:40", clock: Partial<typeof CLOCK> = {}) {
  const lok = lokWith(state);
  lok.clock.accept({ ...CLOCK, ...clock, seconds: at(time) });
  if (lok.state.korplan) lok.marks.note(lok.state.korplan.rows ?? [], at(time));
  return { lok, html: renderToStaticMarkup(<Screen lok={lok} state={lok.state} now={lok.clock.seconds()} />) };
}

const order = (html: string, ...parts: string[]) => parts.map((part) => html.indexOf(part));

describe("The timetable while the current station report is missing (LOK-20, LOK-21)", () => {
  const settings = { reality: true, clearances: true, arrival: true };
  const plan = korplan({
    settings,
    position: { train: "t101", train_number: "101", state: "on_the_way", from_place: "nby", to_place: "asn",
      section: "s-nby-asn", place: null, delay: 2, paper: false },
    rows: [row("t101-nby", null, "06:00", { first_of_train: true,
      real: { passed: true, here: false, arrived: null, departed: "06:02", delay: 2, late_oncoming: [] },
      clearance: { status: "approved", to_place: "asn", track: "2" } }), ...rows().slice(1)],
  });
  const state = { route: "korplan" as const, me: me({ settings }), korplan: plan };

  it("hides an approval as soon as Drift withdraws it, before the next plan gets here", () => {
    const current = me({ settings: { ...settings, clearances: false }, revision: plan.revision + 1 });
    const { html } = draw({ ...state, me: current });
    expect(html).toContain(TEXT.sv.timetableOnly);
    expect(html).not.toContain("lok-klarering approved");
    expect(draw({ ...state, me: current, korplan: { ...plan, revision: current.revision, settings: current.settings } }).html)
      .not.toContain(TEXT.sv.timetableOnly);
  });

  it("withdraws the blue train, reports, estimate and approval even if the clock still answers", () => {
    const { lok, html } = draw(state);
    expect(html).toContain("Tåg 101 på linjen mot Åsen");
    expect(html).toContain("lok-klarering approved");
    const view = () => renderToStaticMarkup(<Screen lok={lok} state={lok.state} now={lok.clock.seconds()} />);
    lok.state.planUnavailable = true;
    const offline = view();
    expect(offline).not.toMatch(/lok-verklighet|lok-klarering|lok-utfart|avg 06:02|2 min sen|enligt stationerna/);
    expect(offline).toContain("06:08");
    expect(offline).toContain("Mellanå");
    expect(offline).toContain("lok-nu");
    expect(offline).not.toContain(TEXT.sv.lostNote);
    expect(offline).toContain(TEXT.sv.planUnavailable);
    expect(offline).toContain(TEXT.sv.timetableOnly);
    expect(offline).not.toContain(TEXT.sv.framme("Åsen"));
    lok.state.sheet = "messages";
    expect(view()).not.toContain(TEXT.sv.between("Norrby", "Åsen"));
    lok.state.sheet = "release";
    expect(view()).toContain(TEXT.sv.releaseMaybe);
    expect(view()).not.toContain("på linjen mot Åsen");
    lok.state.sheet = null;
    expect(lok.state.korplan).toBe(plan);
    lok.state.planUnavailable = false;
    expect(view()).toContain("lok-klarering approved");
    vi.advanceTimersByTime(31_000);
    expect(view()).toContain(TEXT.sv.lostNote);
    expect(view()).not.toMatch(/lok-verklighet|lok-klarering|lok-utfart/);
  });

  it("does not offer to finish the duty or post an arrival from the retained copy", async () => {
    const { lok, html } = draw({ ...state, planUnavailable: true }, "06:32");
    expect(html).not.toContain(TEXT.sv.finish);
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    try {
      expect(await lok.framme("t101-sjv")).toBe(false);
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the five driver languages (ST10)", () => {
  it.each(LANGUAGES)("offers all languages, then reads the matching instructions in %s", language => {
    const join = draw({ phase: "join", language }).html;
    const profile = draw({ me: me(), route: "jag", language }).html;
    expect(join).toContain(TEXT[language].whatsYourName);
    for (const name of Object.values(LANGUAGE_NAMES)) {
      expect(join).toContain(`>${name}</button>`);
      expect(profile).toContain(`>${name}</option>`);
    }
    const text = Object.fromEntries(LANGUAGES.map(code => [code, `Instructions-${code}`]));
    const instructions = draw({ me: me(), language, route: "instruktioner", instructions: { text, pdf: null, filename: null } }).html;
    expect(instructions).toContain(`Instructions-${language}`);
    expect(draw({ me: me(), route: "korplan", language, korplan: korplan() }).html).toContain(TEXT[language].tabs.korplan);
  });
});

describe("an app of its own with the header of every product (LOK-36) and four tabs (LOK-38)", () => {
  it("has the TRAINMEET sign, LOKFÖRAREN in dots, the meet clock and Körplan, Tåg, Förare and Jag", () => {
    const { html } = draw({ me: me(), korplan: korplan(), route: "korplan" });
    expect(html).toContain('alt="TrainMeet"');
    expect(html).toContain('aria-label="Lokföraren"');
    expect(html).toContain("06:03:40");
    expect(html).toContain("GÅR · ×4");
    for (const [route, label] of [["korplan", "Körplan"], ["tag", "Tåg"], ["forare", "Förare"], ["jag", "Jag"]]) {
      expect(html).toContain(`href="/lokforaren/${route}"`);
      expect(html).toContain(`<span>${label}</span>`);
    }
    expect(html).toMatch(/href="\/lokforaren\/korplan" aria-current="page"/);
  });

  it("speaks English too", () => {
    const { html } = draw({ me: me(), korplan: korplan(), route: "korplan", language: "en" });
    expect(html).toContain("<span>Plan</span>");
    expect(html).toContain("<span>Trains</span>");
    expect(html).toContain("Service 1");
    expect(html).toContain("RUNS · ×4");
  });

  it("asks for a name, a language and a level when the phone is not in", () => {
    const { html } = draw({ phase: "join", hub: { id_login: true, name: "Hubben", set_up: true, logged_in: false } as LokState["hub"] });
    expect(html).toContain("Vad heter du?");
    expect(html).toContain("Svenska");
    expect(html).toContain("English");
    expect(html).toContain(">Erfaren<");
    expect(html).toContain("Logga in med TrainMeet ID");
    expect(html).toContain("/api/hub/id/login?next=%2Flokforaren%2F");
    expect(html).not.toContain("tm-bottenmeny");
  });
});

describe("Körplan (LOK-03, LOK-12, LOK-20, LOK-24)", () => {
  it("draws the NU-line in its place on Drift's clock, with the next stop and check-in at the bottom", () => {
    const { html } = draw({ me: me(), korplan: korplan(), route: "korplan" });
    const [norrby, nu, asen] = order(html, "<b>Norrby</b>", 'class="lok-nu"', "<b>Åsen</b>");
    expect(norrby).toBeLessThan(nu!);
    expect(nu).toBeLessThan(asen!);
    expect(html).toContain('aria-label="NU 06:03:40"');
    expect(html).toContain("Ankomst Åsen");
    expect(html).toContain("om 5 min");
    expect(html).toContain("Checka in · Åsen");
    expect(html).not.toContain("Framme");
  });

  it("shows Drift's reality in blue and the clearance's word only when the game has chosen it", () => {
    const real = korplan({
      settings: { reality: true, clearances: true, arrival: false },
      position: { train: "t101", train_number: "101", state: "on_the_way", from_place: "nby", to_place: "asn", section: "s-nby-asn", place: null, delay: 2 },
      rows: [
        row("t101-nby", null, "06:00", { first_of_train: true, real: { passed: true, here: false, arrived: null, departed: "06:02", delay: 2, late_oncoming: [] }, clearance: { status: "approved", to_place: "asn", track: "2" } }),
        ...rows().slice(1),
      ],
    } as Partial<Korplan>);
    const { html } = draw({ me: me(), korplan: real, route: "korplan" });
    expect(html).toContain("avg 06:02");
    expect(html).toContain("Tåg 101 på linjen mot Åsen");
    expect(html).toContain("enligt stationerna");
    expect(html).toContain("101 → Sjövik · 2 min sen");
    expect(html).toContain("Sträckan till Åsen är klar.");
    expect(html).toContain("Tågklareraren i Åsen: 101 tas in på spår 2.");
    const plain = draw({ me: me(), korplan: { ...real, settings: { reality: false, clearances: false, arrival: false } }, route: "korplan" }).html;
    expect(plain).not.toContain("på linjen mot");
    expect(plain).not.toContain("Sträckan till");
  });

  it("shows the exit signal from TKL on the körplan, without giving departure (LOK-08, LOK-11)", () => {
    const plan = korplan({
      rows: [row("t101-nby", null, "06:00", { first_of_train: true, exit_signal: { aspect: "proceed", to_place: "asn" } }), ...rows().slice(1)],
    });
    const { html } = draw({ me: me(), korplan: plan, route: "korplan" });
    expect(html).toContain("Utfartssignalen visar kör.");
    expect(html).toContain(TEXT.sv.departureNote);
    const stopped = draw({
      me: me(),
      korplan: korplan({ rows: [row("t101-nby", null, "06:00", { first_of_train: true, exit_signal: { aspect: "stop", to_place: "asn" } }), ...rows().slice(1)] }),
      route: "korplan",
    }).html;
    expect(stopped).toContain("Utfartssignalen visar stopp.");
  });

  it("marks a change Ändrat for ten game minutes, without acknowledging (LOK-24, LOK-41)", () => {
    const changed = korplan({ rows: [rows()[0]!, row("t101-asn", "06:08", "06:12", { changed: true, track: "2" }), ...rows().slice(2)] });
    const { lok, html } = draw({ me: me(), korplan: changed, route: "korplan" });
    expect(html).toContain('class="lok-andrat">Ändrat<');
    expect(html).toContain("Trafikledningen har ändrat körplanen.");
    vi.advanceTimersByTime(150_000); // ten game minutes at ×4
    lok.clock.accept({ ...CLOCK, seconds: at("06:13:40") });
    const later = renderToStaticMarkup(<Screen lok={lok} state={lok.state} now={lok.clock.seconds()} />);
    expect(later).not.toContain('class="lok-andrat">Ändrat<');
    expect(later).not.toContain("Trafikledningen har ändrat körplanen.");
  });

  it.each(LANGUAGES)("shows the previous values only on the affected rows in %s", language => {
    const text = TEXT[language];
    const changed = row("t101-asn", "06:08", "06:12", { changed: true, track: "3", changes: [
      { field: "track", seconds: at("06:02"), previous: "2" },
      { field: "departure", seconds: at("06:06"), previous: "06:10" },
    ] });
    const state = { me: me(), korplan: korplan({ rows: [rows()[0]!, changed, ...rows().slice(2)] }), route: "korplan" as const, language };
    const { html } = draw(state, "06:07");
    const track = text.previousValue(text.track("3"), text.track("2"));
    const time = text.previousValue("06:12", "06:10");
    expect(html).toContain(text.changedAt("06:06"));
    expect(html.split(track)).toHaveLength(2);
    expect(html.split(time)).toHaveLength(2);
    expect(html.indexOf(track)).toBeLessThan(html.indexOf(time));
    const later = draw(state, "06:12").html;
    expect(later).not.toContain(track);
    expect(later).toContain(time);
    expect(draw(state, "06:16").html).not.toContain(time);
  });

  it("keeps a late departure and its clearance at the station until the train leaves", () => {
    const plan = korplan({
      settings: {reality:true, clearances:true, arrival:false},
      position: {train:"t101", train_number:"101", state:"at", place:"nby", delay:2, section:null, from_place:null, to_place:null, paper:false},
      rows: [{...rows()[0]!, clearance:{status:"approved", to_place:"asn", track:"2"}}, ...rows().slice(1)],
    });
    const { html } = draw({ me: me(), korplan: plan, route: "korplan" }, "06:02:05");
    const panel = html.slice(html.indexOf('class="lok-nasta"'), html.lastIndexOf("</section>"));
    expect(panel).toContain("Checka in · Norrby");
    expect(panel).toContain("Sträckan till Åsen är klar.");
    expect(panel).toContain(TEXT.sv.departureNote);
    expect(panel).not.toContain("Ankomst Åsen");
    expect(html).toContain("06:02:05");
  });

  it("keeps Mellanå's track separate from the intervening stop in Lövhult", () => {
    const calls = rows();
    calls[1] = { ...calls[1]!, clearance: { status:"approved", to_place:"mla", track:"2" } };
    calls[2] = row("t101-lvh", "06:14", "06:15", { track:null });
    const plan = korplan({
      settings: {reality:true, clearances:true, arrival:true},
      position: {train:"t101", train_number:"101", state:"on_the_way", from_place:"asn", to_place:"mla", delay:6, section:"s-asn-mla", place:null, paper:false},
      rows: calls,
    });
    const panel = (time: string) => {
      const {html} = draw({ me: me(), korplan: plan, route: "korplan" }, time);
      return html.slice(html.indexOf('class="lok-nasta"'), html.lastIndexOf("</section>"));
    };
    expect(panel("06:17")).toContain("Ankomst Lövhult");
    expect(panel("06:17")).toContain("Tågklareraren i Mellanå: 101 tas in på spår 2.");
    expect(panel("06:17")).not.toContain("Framme");
    expect(panel("06:23")).toContain("Ankomst Mellanå");
    expect(panel("06:23")).toContain("Tågklareraren i Mellanå: 101 tas in på spår 2.");
  });

  it("does not offer to finish a delayed service while the train is still on the way", () => {
    const plan = korplan({
      settings: {reality:true, clearances:true, arrival:false},
      position: {train:"t101", train_number:"101", state:"on_the_way", from_place:"mla", to_place:"sjv", delay:4, section:"s-mla-sjv", place:null, paper:false},
    });
    const { html } = draw({ me: me(), korplan: plan, route: "korplan" }, "06:31:00");
    expect(html).not.toContain(TEXT.sv.finish);
    expect(html).toContain("Ankomst Sjövik");
    const done = { ...plan, position: { ...plan.position!, state: "done" as const, place: "sjv", from_place: null, to_place: null } };
    expect(draw({me:me(), korplan: done, route:"korplan"}, "06:33:00").html).toContain(TEXT.sv.finish);
    const off = { ...plan, settings: {reality: false, clearances: false, arrival: false} };
    expect(draw({me:me(), korplan: off, route:"korplan"}, "06:31:00").html).toContain(TEXT.sv.finish);
  });

  it("offers Framme only when the game has chosen it, and only where nobody works (LOK-39)", () => {
    const off = draw({ me: me(), korplan: korplan(), route: "korplan" }).html;
    expect(off).not.toContain("Framme i Åsen");
    const on = korplan({ settings: { reality: false, clearances: false, arrival: true } });
    const allowed = draw({ me: me(), korplan: on, route: "korplan" }).html;
    expect(allowed).toContain("Framme i Åsen");
    expect(allowed).not.toContain("obemannad");
    expect(allowed).toContain("hela tåget");
    expect(allowed).toContain('class="lok-bricka">Anmäl själv<');
    for (const language of ["sv", "en", "da", "nb", "de"] as const) {
      const {html} = draw({ me: me(), korplan: on, route: "korplan", language });
      expect(html).not.toMatch(/obemannad|unmanned|ubemandet|ubetjent|unbesetzt/i);
      expect(html).toContain(TEXT[language].framme("Åsen"));
    }
    const manned = korplan({ ...on, rows: [rows()[0]!, row("t101-asn", "06:08", "06:10", { unmanned: false }), ...rows().slice(2)] });
    const there = draw({ me: me(), korplan: manned, route: "korplan" }).html;
    expect(there).not.toContain("Framme i Åsen");
    expect(there).toContain("Checka in · Åsen");
  });

  const before = () => me({ start: { time: "06:30", seconds: at("06:30"), in_game_seconds: 1440, in_real_seconds: 360 } });

  it("does not promise a sound when reminders are off, but still opens the plan (LOK-41)", () => {
    const state = { me: before(), korplan: korplan(), route: "korplan" as const, remindersOn: false };
    const { html } = draw(state, "06:06");
    expect(html).toContain("Körplanen öppnas");
    expect(html).not.toContain("med ljud");
    expect(html).not.toContain("Påminnelse");
    expect(draw(state, "06:20").html).toContain('class="lok-nu"');
  });

  it("distinguishes a stopped clock from lost contact before the start (LOK-12)", () => {
    const state = { me: before(), korplan: korplan(), route: "korplan" as const };
    expect(draw(state, "06:06", { running: false }).html).toContain(TEXT.sv.stoppedClock);
    const { lok } = draw(state, "06:06");
    vi.advanceTimersByTime(31_000);
    const html = renderToStaticMarkup(<Screen lok={lok} state={lok.state} now={lok.clock.seconds()} />);
    expect(html).toContain(TEXT.sv.lostNote);
    expect(html).not.toContain(TEXT.sv.stoppedClock);
    expect(html).not.toContain("min i verklig tid");
  });

  it("shows a train departure on a meet without duties (LOK-02)", () => {
    const service = { kind: "train" as const, id: "t101" };
    const driver = { ...before(), service: offer("101", { service }) };
    const rows = [row("t101-nby", null, "06:30", { first_of_train: true }), row("t101-asn", "06:38", null, { last: true })];
    const { html } = draw({ me: driver, korplan: korplan({ service, rows }), route: "korplan" }, "06:06");
    expect(html).toContain("Tåget avgår 06:30 från Norrby");
    expect(html).toContain("spår 1 · mot Åsen");
    expect(html).not.toContain("Tjänsten börjar");
  });

  it("counts down before the start on the meet clock, with the real time beside it (LOK-41)", () => {
    const later = me({ start: { time: "06:30", seconds: at("06:30"), in_game_seconds: 0, in_real_seconds: null } });
    const plan = korplan({ rows: [row("t101-nby", null, "06:30", { first_of_train: true }), row("t101-asn", "06:38", null, { last: true })] });
    const { html } = draw({ me: later, korplan: plan, route: "korplan" }, "06:06:00");
    expect(html).toContain("Tjänsten börjar 06:30 i Norrby");
    expect(html).toContain("24 min");
    expect(html).toContain("≈ 6 min i verklig tid · klockan går ×4");
    expect(html).toContain("Påminnelse");
    expect(html).toContain("Körplanen öppnas");
    expect(html).toContain("Stå som Inväntar start");
    expect(html).not.toContain('class="lok-nu"');
    const waiting = draw({ me: { ...later, driver: { ...later.driver, state: "waiting_start" } }, korplan: plan, route: "korplan" }, "06:06:00").html;
    expect(waiting).toContain("Du står som Inväntar start");
    // Ten minutes before, the körplan opens by itself.
    expect(draw({ me: later, korplan: plan, route: "korplan" }, "06:21:00").html).toContain('class="lok-nu"');
  });
});

describe("a timetable-only meet after the train has been taken (LOK-17, LOK-31)", () => {
  const service = { kind: "train" as const, id: "t101" };
  const held = offer("101", { service, taken: true, driver: "forare-a", trains: ["101"] });
  const state = {
    me: me({ service: held }), korplan: korplan({ service, number: "101" }),
    services: { ...services([held]), kind: "train" as const },
    presenceServices: { ...services([held]), kind: "train" as const },
    presence: [presence("Anna", { service_number: "101", train_number: "101" })],
  };
  it.each(LANGUAGES)("uses train wording in the plan, handover, profile and driver list in %s", language => {
    for (const route of ["korplan", "jag", "forare", "tag", "instruktioner"] as const) {
      const { html } = draw({ ...state, route, language });
      expect(html).not.toMatch(/tjänst|tjeneste|\bservices?\b|\bdienst/i);
      expect(html).not.toContain("tåg 101 · tåg 101");
    }
    const { html } = draw({ ...state, route:"korplan", sheet:"release", language });
    expect(html).not.toMatch(/tjänst|tjeneste|\bservices?\b|\bdienst/i);
    if (language === "sv") {
      expect(html).toContain("Släpp tåg 101");
      expect(html).toContain("Tar ett annat tåg");
      expect(html).toContain("Trafikledningen får");
    }
  });
  it("explains what can be chosen even before the first train", () => {
    const { html } = draw({ ...state, me: me({service:null}), korplan:null, route:"korplan" });
    expect(html).toContain("Inget tåg valt");
    expect(html).not.toMatch(/tjänst/i);
  });
});

describe("the sheets: the four messages and releasing on the line (LOK-23, LOK-25, LOK-35)", () => {
  it("has the four ready messages", () => {
    const { html } = draw({ me: me(), korplan: korplan(), route: "korplan", sheet: "messages" });
    for (const said of ["Försenad", "Står på linjen", "Behöver hjälp", "Loket krånglar"]) expect(html).toContain(`<b>${said}</b>`);
    expect(html).toContain("Skicka: försenad");
    expect(html).toContain("hos tågklarerarna på sträckan");
  });

  it("shows the reported line only for the current service when positions are enabled", () => {
    const where = "På linjen mellan Norrby och Åsen.";
    const plan = korplan({
      settings: { reality: true, clearances: false, arrival: false },
      position: { train: "t101", train_number: "101", state: "on_the_way", from_place: "nby", to_place: "asn", section: "s-nby-asn", place: null, delay: 0, paper: false },
    });
    const dialog = (p: Korplan) => draw({ me: me(), korplan: p, route: "korplan", sheet: "messages" }).html.split("<dialog")[1];
    expect(dialog(plan)).toContain(where);
    expect(dialog({ ...plan, settings: { ...plan.settings, reality: false } })).not.toContain(where);
    expect(dialog({ ...plan, service: { ...plan.service, id: "another" } })).not.toContain(where);
    expect(dialog({ ...plan, rows: rows().slice(1) })).not.toContain(where);
  });

  it("says that on the line the train stands and the dispatcher gets an alarm at once", () => {
    const onLine = korplan({
      settings: { reality: true, clearances: false, arrival: false },
      position: { train: "t101", train_number: "101", state: "on_the_way", from_place: "nby", to_place: "asn", section: "s-nby-asn", place: null, delay: 0, paper: false },
    });
    const { html } = draw({ me: me(), korplan: onLine, route: "korplan", sheet: "release" });
    expect(html).toContain("Släpp tjänst 1");
    expect(html).toContain("Tåget blir stående på linjen. Trafikledningen får ett larm direkt");
    expect(html).toContain("Paus");
    expect(html).toContain("Tar en annan tjänst");
    expect(html).toContain("Slutar för dagen");
    expect(html).toContain("Släpp tjänsten här");
    // At a station by the stations' word: no alarm to warn of.
    const atStation = { ...onLine, position: { ...onLine.position!, state: "at" as const, place: "asn", from_place: null, to_place: null } };
    expect(draw({ me: me(), korplan: atStation, route: "korplan", sheet: "release" }).html).not.toContain("larm direkt");
    // Without Drift's reality the app says what happens if the train is out, and what the plan says.
    const plain = draw({ me: me(), korplan: korplan(), route: "korplan", sheet: "release" }).html;
    expect(plain).toContain("Enligt körplanen är tåget ute på linjen nu.");
    expect(plain).toContain("Står tåget ute på linjen blir det stående där. Trafikledningen får då ett larm direkt");
  });
});

describe("Tåg (LOK-17, LOK-18, LOK-19, LOK-25, LOK-30)", () => {
  it("includes the first time on level matches and never replaces an operator with a warning", () => {
    const list = services([offer("20", { matches_level: true }), offer("24", { operator:"Green Cargo", level:"experienced" })]);
    const { html } = draw({ me: me({ service: null }), services: list, route: "tag" });
    const rows = html.split('<button type="button" class="lok-tjanst').slice(1).map(row => row.split("</button>")[0]);
    expect(rows[0]).toContain("06:00");
    expect(rows[1]).toContain("Green Cargo");
    expect(rows[1]).toContain("över din nivå");
    expect(rows[1]).toContain("07:34");
  });

  it("offers a train instead of a paper duty on meets with only timetables", () => {
    const train = offer("2231",{ service:{kind:"train",id:"t1"}, level:null, trains:["2231"], exact:true });
    const render = (found:boolean) => draw({
      me: me({ service: null }), services: { ...services(found ? [train] : []), kind:"train" }, query:"2231", route:"tag",
    }).html;
    expect(render(true)).toContain("Ta tåget");
    expect(render(true)).not.toContain("framsidan på ditt papper");
    expect(render(false)).toContain("Inget tåg har numret 2231");
    expect(render(false)).not.toContain('type="file"');
  });

  it("lists the services on the driver's level first, the rest in start order, and who drives", () => {
    const list = services([offer("1", { matches_level: true }), offer("2", { level: "easy", start: { time: "06:05", place: "sjv", place_name: "Sjövik" }, taken: true, driver: "forare-b", driver_name: "Bo" }), offer("3", { level: "experienced", start: { time: "06:35", place: "nby", place_name: "Norrby" } })]);
    const { html } = draw({ me: me({ service: null }), services: list, route: "tag" });
    const [fits, one, all, two, three] = order(html, "Passar din nivå · Medel", ">1</span>", "Alla 3 tjänster i startordning", ">2</span>", ">3</span>");
    expect(fits).toBeLessThan(one!);
    expect(one).toBeLessThan(all!);
    expect(all).toBeLessThan(two!);
    expect(two).toBeLessThan(three!);
    expect(html).toContain("Bo kör");
    expect(html).toContain("till 07:34 · över din nivå");
    expect(html).toContain("Startar 06:35");
  });

  it("shows a hit on the paper's number as a front to compare with the paper", () => {
    const lok = lokWith({ me: me({ service: null }), services: services([offer("5", { exact: true })]), route: "tag", query: "5" });
    lok.clock.accept(CLOCK);
    const html = renderToStaticMarkup(<Screen lok={lok} state={lok.state} now={lok.clock.seconds()} />);
    expect(html).toContain("Träff på numret 5");
    expect(html).toContain("Jämför med framsidan på ditt papper.");
    expect(html).toContain("Det är min tjänst");
    expect(html).toContain("Stämmer inte · leta på starttiden");
  });

  it("keeps the paper pending if the comparison shows a service that is already complete", () => {
    const waiting = me({service:offer("24", {paper:"waiting"})});
    const { html } = draw({ me:waiting, route:"tjanst", selected:offer("1", {done:true}), paper:"24" });
    expect(html).toContain(">Klar<");
    expect(html).toContain("Väntar på trafikledningen");
    expect(html).not.toContain("Pappret släpps");
    expect(html).not.toContain("Ta tjänsten i stället");
  });

  it("puts a service released on the line first, to take over (LOK-25)", () => {
    const list = services([offer("4", { released_on_line: true, level: "easy" }), offer("1")]);
    const { html } = draw({ me: me({ service: null }), services: list, route: "tag" });
    expect(html.indexOf("Står utan förare")).toBeLessThan(html.indexOf("Alla"));
    expect(html).toContain("Ta över och kör vidare");
  });

  it("shows the real section and next stops only while the offer is current and the meet permits it", () => {
    const released = offer("1", { released_on_line:true, handover:{
      train_number:"101", from_name:"Norrby", to_name:"Åsen", released_at:"06:02",
      next_stops:[{place:"asn", place_name:"Åsen", time:"06:08"}, {place:"lvh",place_name:"Lövhult",time:"06:14"}],
    }});
    const card = (reality:boolean, revision:number, query = "") => draw({
      me:me({ service:null, settings:{reality,arrival:false,clearances:false}, revision }),
      services:{...services([{ ...released, exact:!!query }]),revision:8}, query, route:"tag",
    }).html;
    for (const query of ["","1"]) {
      const current = card(true,8,query);
      expect(current).toContain("mellan Norrby och Åsen");
      expect(current).toContain("Släppt 06:02");
      expect(current).toContain("Åsen 06:08");
      expect(current).toContain("Lövhult 06:14");
      expect(current).toContain("Ta över och kör vidare");
      for (const hidden of [card(false,8,query), card(true,9,query)]) {
        expect(hidden).not.toContain("Åsen");
        expect(hidden).not.toContain("Släppt 06:02");
      }
    }
  });

  it("shows a service handed out as given by the dispatcher (LOK-30)", () => {
    const { html } = draw({ me: me({ claimed_by: "dispatcher" }), services: services(), route: "tag" });
    expect(html).toContain("Från trafikledningen");
    expect(html).toContain(">Ta tjänsten<");
    expect(html).toContain(">Inte nu<");
    const seen = draw({ me: me({ claimed_by: "dispatcher" }), services: services(), route: "tag", seen: ["duty:d1"] }).html;
    expect(seen).not.toContain("Från trafikledningen");
  });
});

describe("Förare and Jag (LOK-27, LOK-37)", () => {
  it.each([["pause", "Paus"], ["waiting_start", "Inväntar start"]] as const)(
    "keeps %s off the line with an assigned service and a previous check-in",
    (mode, label) => {
      const onLine = presence("Jon", {
        service_number: "32",
        checkin: { place: "asn", place_name: "Åsen", track: null, train: "t101", train_number: "101",
          model_time: "05:09", age_seconds: 30, fading: false },
      });
      const show = (entry: typeof onLine) => draw({
        me: me(), korplan: korplan(), route: "forare", presence: [entry, presence("Anna", { service_number: "21" })],
      }).html;
      const away = show({ ...onLine, driver: { ...onLine.driver, state: mode } });
      const [active, resting] = away.split("Inte på banan");
      expect(active).not.toContain("Jon");
      expect(active).toContain("Anna");
      expect(resting).toContain("Jon");
      expect(resting).toContain(label + " · tjänst 32");
      expect(resting).not.toContain("05:09");
      expect(show(onLine)).toMatch(/lok-forare-pill[^<]*>.*Jon.*tj 32/);
    },
  );

  it("hides the names and photos when the API gives none, and never shows another's photo it did not give", () => {
    const list = [
      presence("Kim Ek", { me: true, service_number: "1", checkin: { place: "asn", place_name: "Åsen", track: null, train: "t101", train_number: "101", model_time: "06:09", age_seconds: 30, fading: false } }),
      presence(null, { service_number: "2", train_number: "102" }),
      presence(null, { driver: { ...presence(null).driver, id: "forare-c", state: "pause" } }),
    ];
    const { html } = draw({ me: me(), korplan: korplan(), presence: list, presenceServices: services(), route: "forare" });
    expect(html).toContain("3 förare på Provbanan");
    expect(html).toContain("På banan nu · längs din tjänst");
    expect(html).toContain("<b>Förare</b>");
    expect(html).toContain("Paus");
    expect(html).toContain("tjänst 2 · tåg 102");
    expect(html).toContain("Namnen visas på träffens nät eller för den som är inloggad.");
    expect(html).not.toContain("<img class=\"lok-ikon");
    expect(html).toContain("Lediga tjänster · nästa börjar 06:05");
    expect(html).toContain("Checka in · station eller Paus");
  });

  it("shows a photo only where the API gives its address", () => {
    const shown = presence("Bo", { driver: { ...presence("Bo").driver, photo: "/api/drift/1/drivers/photos/forare-b?v=1" }, service_number: "2" });
    const { html } = draw({ me: me(), presence: [shown], services: services(), route: "forare" });
    expect(html).toContain('src="/api/drift/1/drivers/photos/forare-b?v=1"');
  });

  it("opens Hjälp och fel in TrainMeet ID when the driver is logged in with ID (KONTO-06)", () => {
    const guest = draw({ me: me(), route: "jag", hub: { name: "Hubben", set_up: true, logged_in: true, person: null } as LokState["hub"] }).html;
    expect(guest).not.toContain("Hjälp och fel");
    const linked = draw({
      me: me(),
      route: "jag",
      hub: { name: "Hubben", set_up: true, logged_in: true, person: "Kim Ek", help_url: "https://id.example/hjalp" } as LokState["hub"],
    }).html;
    expect(linked).toContain("Hjälp och fel");
    expect(linked).toContain("app=driver");
    expect(linked).toContain("sida=%2Flokforaren%2Fjag");
  });

  it("has the name, the service, Paus or Inväntar start, the reminders, level, language, theme and leaving", () => {
    const { html } = draw({ me: me(), route: "jag", papers: { "duty:d1": "34" } });
    expect(html).toContain("<b>Kim Ek</b>");
    expect(html).toContain("Gäst på träffen · inget konto");
    expect(html).toContain("Tjänst 1 · tåg 101, 104 · 34 på ditt papper");
    expect(html).toContain(">Inväntar start<");
    expect(html).toContain("20 och 10 min före start, med ljud");
    expect(html).toContain(">Min nivå<");
    expect(html).toContain(">Mörkt<");
    expect(html).toContain(">Ljust<");
    expect(html).toContain("Lämna träffen");
  });

  it("shows the general instructions as text and the PDF (LOK-34)", () => {
    const instructions = { text: { sv: "Före start\nHämta ditt köruppdrag hos lokledaren.\n\nPå linjen\nKör aldrig ut utan besked." }, pdf: "/api/drift/1/drivers/instructions.pdf", filename: "instruktioner.pdf" };
    const { html } = draw({ me: me(), route: "instruktioner", instructions });
    expect(html).toContain("<h2>Före start</h2>");
    expect(html).toContain("Hämta ditt köruppdrag hos lokledaren.");
    expect(html).toContain('href="/api/drift/1/drivers/instructions.pdf"');
    expect(html).toContain("Arrangörens PDF · instruktioner.pdf");
  });

  it("keeps the three sections of a Värnamo import with no blank lines (LOK-34)", () => {
    const sv = "## Allmänt\nStart 05:00.\n## Tjänster\n- **Lägg tillbaka** tjänsten.\n- **Fråga** om något är oklart.\n## Tågklarering\n- Läs numret.";
    const instructions = { text: { sv }, pdf: null, filename: null };
    const { html } = draw({ me: me(), route: "instruktioner", instructions });
    expect(html).toContain("<h2>Allmänt</h2><p>Start 05:00.</p>");
    expect(html).toContain("<h2>Tjänster</h2><ul><li><strong>Lägg tillbaka</strong> tjänsten.</li><li><strong>Fråga</strong> om något är oklart.</li></ul>");
    expect(html).toContain("<h2>Tågklarering</h2><ul><li>Läs numret.</li></ul>");
  });

  it("identifies the language of the available instructions to a screen reader", () => {
    const instructions = { text: { de: "## Vor dem Start\r\nFahrplan lesen." }, pdf: null, filename: null };
    const { html } = draw({ me: me(), language: "sv", route: "instruktioner", instructions });
    expect(html).toMatch(/lok-instruktioner" lang="de"><div><h2>Vor dem Start<\/h2><p>Fahrplan lesen\.<\/p>/);
  });
});
