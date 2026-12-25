import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Now } from "./api";
import { Sidhuvud, type HeaderProps } from "./Sidhuvud";
import { meetChoices } from "./traff";

const now = {
  meet_id: "provbanan",
  name: "Provbanan",
  version: 1,
  traffic_day: "mon",
  game_day: 1,
  clock: { time: "06:00", seconds: 21600, running: false, speed: 4, game_day: 1 },
  places: [{ place: "nby", code: "Nby", name: "Norrby" }],
  legs: [],
  clearances: [],
} as unknown as Now;
const go = () => undefined;

const header = (change: Partial<HeaderProps> = {}) =>
  renderToStaticMarkup(
    <Sidhuvud current="/drift" hubName="Hubben <i>Väst</i>" admin={false} now={now} elapsedMs={0} waiting={0} choices={meetChoices([])} asked={null} menu={null} joining={null} joinedAt={0} navigate={go} onMenu={go} onStart={go} onLogOut={go} {...change} />,
  );

describe("the header (S2, TRAFIK-12)", () => {
  it("speaks the visitor's language on the participant page, including the clock and its state", () => {
    const en = header({ current: "/", language: "en" });
    for (const label of ["Settings", "Log in", "Skip to content", "Planning", "Meets", "Operations",
      "Now", "Clients", "Log", "Drivers", "Mon · ×4", "Meet clock", "The clock is stopped."]) expect(en).toContain(label);
    expect(en).not.toMatch(/Inställningar|Logga in|Klienter|Klockan står|Träffar|mån/);
    const meet = header({ language: "en", now: { ...now, meet_id: "vardag", clock: { ...now.clock, running: true } } });
    expect(meet).toContain('href="/planering/vardag/bana">Layout</a>');
    expect(meet).toContain('href="/planering/vardag/forarna">For drivers</a>');
    expect(meet).toContain('href="/drift/forare">Drivers</a>');
    expect(meet).toContain("The clock is running.");
    expect(header({ language: "en", now: null })).toContain("No meet is running.");
  });

  it("does not claim that a disconnected clock is running or paused", () => {
    const lost = header({ nowStatus: "stale" });
    expect(lost).toContain("Återansluter");
    expect(lost).toContain("<b>06:00</b>");
    expect(lost).not.toContain("Klockan står");
    expect(lost).not.toContain("Klockan går");
  });

  it("shows everyone the meet and its clock, and only the administrator the buttons (S1)", () => {
    const looking = header();
    expect(looking).toContain('id="clock"');
    expect(looking).toContain("<b>06:00</b>");
    expect(looking).not.toContain('id="connect"');
    expect(looking).not.toContain('id="waiting"');
    expect(looking).not.toContain("Byt träff");
    expect(looking).toContain('href="/#deltagare-login">Logga in</a>');
    expect(header({ current: "/", firstStart: true })).not.toContain("Logga in");
    expect(header({ current: "/deltagare" })).toContain('href="/deltagare#deltagare-login">Logga in</a>');
    expect(looking).toContain('id="gear" class="hknapp kugge" href="/installningar" aria-label="Inställningar"');
    const running = header({ admin: true, waiting: 2 });
    for (const part of ['id="connect"', 'id="waiting"', 'id="logout"', "Byt träff", 'id="waiting-count">2<']) expect(running).toContain(part);
    expect(running).toContain('class="hknapp har"');
  });

  it("keeps live actions and the running clock out of an archived log even for the owner", () => {
    const saved = header({ archive: true, owner: true, admin: true, menu: "anslut" });
    expect(saved).toContain("Loggarkiv");
    expect(saved).toContain('id="logout"');
    for (const part of ["clock", "change-meet", "connect", "connect-panel", "waiting"]) {
      expect(saved).not.toContain('id="' + part + '"');
    }
  });

  it("shows who is logged in with TrainMeet ID, and Logga ut, without the dispatcher's buttons (#78, S1)", () => {
    const person = header({ admin: false, owner: false, loggedIn: true, person: "Provare Ett" });
    expect(person).toContain('id="logout"');
    expect(person).toContain('title="Inloggad som Provare Ett"');
    expect(person).toContain("Provare Ett · </span>Logga ut");
    expect(person).not.toContain('id="connect"');
    expect(person).not.toContain('class="tm-knapp primar loggain"');
    expect(person).not.toContain('id="tokens"');
    const paying = header({ admin: false, owner: false, loggedIn: true, person: "Provare Ett", tokens: 1176, tokensUrl: "https://id.example/tokens" });
    // Saldot (TOKEN-01), with the way to Tokens in ID.
    expect(paying).toMatch(/<a id="tokens" class="hknapp" href="https:\/\/id.example\/tokens"[^>]*>1.176 tokens<\/a>/);
    const helped = header({ admin: false, owner: false, loggedIn: true, person: "Provare Ett", helpUrl: "https://id.example/hjalp", build: "0.1.0 · abcdef1" });
    expect(helped).toContain('id="hjalp"');
    expect(helped).toContain("Hjälp och fel");
    expect(helped).toContain("app=hub");
    expect(helped).toContain("sida=%2Fdrift");
    expect(header({ admin: true, owner: true, loggedIn: true })).not.toContain("Hjälp och fel");
  });

  it("gives someone let in with a one-time code the meet that runs, but not Byt träff (H56)", () => {
    const dispatcher = header({ admin: true, owner: false });
    for (const part of ['id="connect"', 'id="waiting"', 'id="logout"']) expect(dispatcher).toContain(part);
    expect(dispatcher).not.toContain("Byt träff");
    expect(dispatcher).toContain('id="meet-name"');
  });

  it("marks the page in the tabs, and has Planering and Drift side by side", () => {
    for (const path of ["/drift", "/drift/klienter", "/drift/logg", "/drift/forare"]) {
      expect(header({ current: path })).toContain(`<a href="${path}" aria-current="page">`);
    }
    expect(header({ current: "/installningar" })).toMatch(/id="gear"[^>]*aria-current="page"/);
    expect(header()).toContain('<span class="grupp">Planering</span><a href="/planering">Träffar</a>');
    const meet = header({ now: { ...now, meet_id: "grimslov", name: "Grimslöv 2027", version: 6 } });
    expect(meet).toContain('<a href="/planering/grimslov/versioner">Versioner</a>');
    // Förare in Drift and Förarna in Planering came with Lokföraren (TRAFIK-14, H77).
    expect(meet).toContain('<a href="/planering/grimslov/forarna">Förarna</a>');
    expect(meet).toContain('<a href="/planering/grimslov/klockan">Klockan</a>');
    expect(meet).toContain('<a href="/drift/forare">Förare</a>');
    expect(meet).toContain("Grimslöv 2027 · version 6");
    // In Planering the tabs are for the meet in view, and its page is marked.
    const viewed = header({ viewed: "mellby", current: "/planering/mellby/versioner" });
    expect(viewed).toContain('<a href="/planering/mellby/versioner" aria-current="page">Versioner</a>');
  });

  it("never draws the hub's name as markup", () => {
    expect(header({ now: null })).toContain("Hubben &lt;i&gt;Väst&lt;/i&gt;");
  });

  it("opens Byt träff with the meets, the one Drift runs marked, and the one asked for chosen", () => {
    const choices = meetChoices([{ meet: { id: "grimslov", name: "Grimslöv 2027" }, versions: [{ number: 1 }] }] as never);
    const html = header({ admin: true, menu: "byt", choices, asked: "grimslov:1" });
    expect(html).toContain('role="dialog" aria-label="Byt träff"');
    expect(html).toContain('<button type="button" class="traff vald"><span class="vad"><b>Grimslöv 2027</b><span>version 1</span>');
    expect(html).toContain('aria-current="true" disabled=""><span class="vad"><b>Provbanan</b>');
    expect(html).toContain("Drift kör");
    expect(html).toContain("Börja om med samma träff");
  });

  it("leaves a withdrawn version out of Byt träff (PLAN-18)", () => {
    const choices = meetChoices([{ meet: { id: "grimslov", name: "Grimslöv 2027" }, versions: [{ number: 1 }, { number: 2, withdrawn: "2026-11-16T10:00:00Z" }] }] as never);
    expect(choices.map((choice) => choice.value)).toEqual(["grimslov:1", "provbanan:1"]);
  });

  it("waits for the run's QR image before rendering its code and addresses", () => {
    const html = header({ admin: true, menu: "anslut", joining: { run: "test-run", code: "123456", url: "https://hub.example/box#kod=123456" }, joinedAt: 7 });
    expect(html).toContain("Hämtar kod och QR");
    expect(html).not.toContain("123456");
    expect(html).not.toContain("hub.example");
    expect(html).toContain('src="/api/drift/1/connect.svg?7&amp;run=test-run"');
  });
});

describe("Lås skärmen on the Pi's output (S4)", () => {
  it("is there only when the hub's pages were opened from an unlocked output", () => {
    expect(header({ admin: true })).not.toContain('id="lock-output"');
    const kept = new Map([["trainmeet-utgang", "2"]]);
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: () => undefined, removeItem: () => undefined };
    Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true });
    try {
      expect(header({ admin: true })).toContain('id="lock-output" type="button" class="hknapp"');
      kept.set("trainmeet-utgang", "7");
      expect(header({ admin: true })).not.toContain('id="lock-output"');
    } finally {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });
});


describe("the planning and operations menus (ST10)", () => {
  const account = { language: "en", owner: true, admin: true, nowStatus: "ready" } as const;

  it("explains how to change the meet without changing names, days, or the value sent", () => {
    const html = header({ ...account, menu: "byt" });
    for (const word of ["Change meet", "All meets", "Provbanan", "Monday", 'value="mon"',
      "Restart the same meet", "Running"]) expect(html).toContain(word);
    expect(html).not.toMatch(/Byt träff|Trafikdag|Måndag|Börja om/);
    const unavailable = header({ ...account, menu: "byt", retryMeets: go, choices: [] });
    expect(unavailable).toContain("Reload meets");
  });

  it("distinguishes the meet network from an internet connection in English", () => {
    const html = header({ ...account, menu: "anslut", waiting: 2 });
    for (const word of ["Connect to Provbanan", "On the meet network", "Online and on phones",
      "Hubben &lt;i&gt;Väst&lt;/i&gt;", "Physical TMBox", "TKL and TMBox iPhone", "Lokföraren", "Waiting 2", 'aria-label="Close"']) expect(html).toContain(word);
    expect(html).not.toMatch(/På träffnätet|Anslut till|Förare|Väntar/);
  });
});
