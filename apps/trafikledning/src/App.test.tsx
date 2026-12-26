import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import provbanan from "../../../contracts/examples/provbanan.meet.json";
import type { Package, Automation, Client, HubInfo, Now, Version } from "./api";
import { isOwn, pageOf } from "./App";
import { meetChoices } from "@trainmeet/hubben";
import { heaps, Klockan, LINKED, Molnet, Natet, newSeed, SettingsPage, TellurianDispatch, Uppdatering } from "./Installningar";
import { KlienterPage } from "./Klienter";
import { LoggPage, TellurianLog } from "./Logg";
import { NuPage } from "./Nu";
import { builtText, StartPage } from "./StartPage";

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

describe("Nu, Klienter and Logg (S6)", () => {
  it("draws the shared line only for the current authorized package (SKARM-21)", () => {
    const pkg = provbanan as unknown as Package;
    const show = (admin: boolean, meet: string, lineFailed = false) => renderToStaticMarkup(
      <NuPage admin={admin} now={{ ...now, meet_id: meet }} pkg={lineFailed ? null : pkg} lineFailed={lineFailed}
        clients={[]} choices={meetChoices([])} asked={null} automation={null} />
    );
    const html = show(true, "provbanan");
    expect(html).toContain("Banan just nu");
    expect(html).toContain('class="banoversikt"');
    expect(html).toContain("Norrby");
    expect(show(false, "provbanan")).not.toContain("Banan just nu");
    expect(show(true, "annan")).not.toContain("Banan just nu");
    const retry = "Det gick inte att hämta banan. Sidan försöker igen.";
    expect(show(true, "provbanan", true)).toContain(retry);
    expect(show(false, "provbanan", true)).not.toContain(retry);
    expect(html).not.toContain(retry);
  });

  it("shows a followed map to traffic control without unlocking the controls (#501)", () => {
    const leader = { hub_name: "Pi:n hemma", heard: "2026-11-16T05:00:00Z", silent: 0 };
    const show = (admin: boolean, meet: string) => renderToStaticMarkup(
      <NuPage admin={admin} owner={admin} now={{ ...now, leader, meet_id: meet }} pkg={provbanan as unknown as Package}
        clients={[]} choices={meetChoices([])} asked={null} automation={null} />
    );
    const view = show(true, "provbanan");
    expect(view).toContain("Banan just nu");
    expect(view).toContain('class="banoversikt"');
    expect(view).not.toContain('id="clock-toggle"');
    expect(view).not.toContain("Ny driftändring");
    expect(show(false, "provbanan")).not.toContain("Banan just nu");
    expect(show(true, "annan")).not.toContain("Banan just nu");
  });

  it("freezes a lost leader's time without blocking a deliberate takeover (#900)", () => {
    const quiet = { ...now, clock: { ...now.clock, running: true },
      leader: { hub_name: "Pi:n hemma", heard: "2026-11-16T05:00:00Z", silent: 45 } };
    const read = (stale: boolean) => renderToStaticMarkup(<NuPage admin stale={stale} elapsedMs={60000}
      now={quiet} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    const html = read(false);
    expect(html).toContain("senast bekräftad tid");
    expect(html).toContain('dateTime="06:00"');
    expect(html).toContain("Kontakt saknas med Pi:n hemma");
    expect(html).toContain('id="take-over-name"');
    expect(html).not.toMatch(/klockan går|Går ·|clock-toggle/);
    expect(read(true)).not.toContain('id="take-over-name"');
  });

  it("shows everyone Nu, and the administrator the clock's buttons", () => {
    const looking = renderToStaticMarkup(<NuPage admin={false} now={now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(looking).toContain("Trafikdag måndag · dag 1 · klockan står still");
    expect(looking).not.toContain('id="clock-toggle"');
    const running = renderToStaticMarkup(<NuPage admin now={now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    const following = renderToStaticMarkup(<NuPage admin now={{ ...now, leader: { hub_name: "Pi:n hemma", heard: "2026-11-16T05:00:00Z", silent: 1 } } as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(following).toContain("Följer Pi:n hemma live");
    expect(following).not.toContain('id="clock-controls"');
    expect(running).toContain('id="clock-toggle"');
    expect(running).toContain(">Starta klockan<");
    expect(running).toContain('aria-pressed="true">4×</button>');
    // Tidshopp (TRAFIK-01): the slider starts at the clock, and Ångra comes after a jump (F6).
    expect(looking).not.toContain('id="jump"');
    expect(running).toContain('id="jump-slider"');
    expect(running).toContain(">Hoppa till 06:00<");
    expect(running).not.toContain('id="undo-jump"');
    const jumped = { ...now, jump: { seq: 9, from_time: "06:00", to_time: "08:00", closed: 1, wall_time: "2026-11-16T09:00:00Z" } } as Now;
    const after = renderToStaticMarkup(<NuPage admin now={jumped} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(after).toContain("Tidshopp från 06:00 till 08:00 · 1 klarering stängdes");
    expect(after).toContain(">Ångra hoppet<");
    // Dygnsskiftet (F7): Starta ny dag, and Nu says when it is time.
    const day = { mode: "manual", time: "05:00", fixed: false, next_game_day: 2, next_traffic_day: "tue", suggested: "05:00", due: true, waiting: false };
    const due = renderToStaticMarkup(<NuPage admin now={{ ...now, day } as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(due).toContain(">Starta dag 2 · tisdag<");
    expect(due).toContain("Klockan har passerat dygnsskiftet. Starta dag 2 när dagens tåg är inne.");
    expect(due).toContain('id="new-day-time"');
    expect(renderToStaticMarkup(<NuPage admin={false} now={{ ...now, day } as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />)).not.toContain('id="new-day"');
  });

  it("shows a locked run before the clock, with the traffic still readable (DRIFT-47)", () => {
    const changes = [
      { change_id: "c1", change: { kind: "cancel", train: "t43" }, status: "waiting", forced: false, train_number: "43", made: "06:10", waiting_for: ["43"] },
    ];
    const saved = { ...now, changes, locked: "jump" } as Now;
    const show = (admin = true, stale = false) => renderToStaticMarkup(
      <NuPage admin={admin} now={saved} stale={stale} clients={[]} choices={meetChoices([])} asked={null} automation={null} />
    );
    const html = show();
    expect(html).toContain('id="locked"');
    expect(html.indexOf('id="locked"')).toBeLessThan(html.indexOf('id="nu-clock"'));
    expect(html).toContain("Drift är spärrad");
    expect(html).toContain('id="unlock"');
    expect(html).toContain("Inställt tåg 43");
    expect(html).toContain('id="cases"');
    for (const id of ["clock-toggle", "jump", "new-change", "change-panel", "force-note"]) {
      expect(html).not.toContain(`id="${id}"`);
    }
    expect(html).not.toContain("Tvinga igenom");
    expect(html).not.toContain(">Släpp<");
    expect(show(false)).not.toContain('id="unlock"');
    expect(show(true, true)).not.toContain('id="unlock"');
  });

  it("lists the driftändringar with Släpp, and Tvinga igenom for one that waits (TRAFIK-02, H38)", () => {
    const changes = [
      { change_id: "c1", change: { kind: "cancel", train: "t43" }, status: "waiting", forced: false, train_number: "43", made: "06:10", waiting_for: ["43"] },
      { change_id: "c2", change: { kind: "number", train: "t44", number: "144" }, status: "dropped", forced: false, train_number: "44", made: "06:12", waiting_for: [] },
    ];
    const html = renderToStaticMarkup(<NuPage admin now={{ ...now, changes } as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(html).toContain('id="change-count" class="antal">1</span>');
    expect(html).toContain(">Ny driftändring<");
    expect(html).toContain("<b>Inställt tåg 43</b>");
    expect(html).toContain("Väntar på tåg 43 · gjord 06:10");
    expect(html).toContain(">Tvinga igenom<");
    expect(html).toContain("<b>Tåg 44 får nummer 144</b>");
    expect(html).toContain("Släppt · gjord 06:12");
    const empty = renderToStaticMarkup(<NuPage admin now={now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(empty).toContain("Inga driftändringar. Tidtabellen körs som versionen säger.");
    expect(renderToStaticMarkup(<NuPage admin={false} now={{ ...now, changes } as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />)).not.toContain('id="changes"');
  });

  it("offers the requested version and its traffic day when nothing is running", () => {
    const choices = meetChoices([{ meet: { id: "plan", name: "Övning" },
      versions: [{ number: 1 }, { number: 2 }], start_days: { "1": "fri", "2": "sat" } }] as never);
    const html = renderToStaticMarkup(<NuPage admin now={null} clients={[]} choices={choices} asked="plan:1" automation={null} />);
    expect(html).toContain('value="plan:1" selected=""');
    expect(html).toContain('value="fri" selected=""');
    expect(html).not.toContain('value="sat" selected=""');
  });

  it("asks to start a meet when none runs, and to log in first when looking", () => {
    const html = renderToStaticMarkup(<NuPage admin now={null} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(html).toContain("Ingen träff är startad");
    expect(html).toContain('id="start-meet"');
    expect(renderToStaticMarkup(<NuPage admin={false} now={null} clients={[]} choices={[]} asked={null} automation={null} />)).toContain("Logga in för att starta en träff.");
  });

  it("asks for the login on Klienter and Logg", () => {
    for (const html of [renderToStaticMarkup(<KlienterPage admin={false} now={now} clients={[]} navigate={go} />), renderToStaticMarkup(<LoggPage admin={false} now={now} clients={[]} navigate={go} />)]) {
      expect(html).toContain("Logga in med hubbens PIN-kod");
      expect(html).not.toContain('id="clients"');
      expect(html).not.toContain('id="log"');
    }
  });

  it("puts the new clients under Väntar with the right buttons for each kind", () => {
    const clients = [
      { client_id: "b1", name: "Box 12", kind: "tmbox_web", status: "waiting", places: [], side: "both" },
      { client_id: "t1", name: "TKL Fy", kind: "tkl", status: "waiting", places: ["nby"], side: "both" },
      { client_id: "t2", name: "TKL Sjv", kind: "tkl", status: "approved", places: ["nby"], side: "both" },
      { client_id: "s1", name: "Skärm 1", kind: "screen", status: "approved", places: [], side: "both" },
    ] as unknown as Client[];
    const html = renderToStaticMarkup(<KlienterPage admin now={now} clients={clients} navigate={go} />);
    expect(html).toContain('Väntar <span>2</span>');
    expect(html.indexOf('id="waiting-clients"')).toBeLessThan(html.indexOf('aria-label="Visa"'));
    expect(html).toContain('aria-pressed="true">Alla<span class="antal">2</span>');
    expect(html).toContain(">Tilldela<");
    expect(html).toContain(">Godkänn<");
    expect(html).toContain('class="fara">Återkalla<');
    expect(html).toContain(">Visa<");
    expect(html).toContain('<li class="vantar">');
    const screens = renderToStaticMarkup(<KlienterPage admin now={now} clients={clients} navigate={go} group="screens" />);
    expect(screens).toContain("Box 12");
    expect(screens).toContain("Skärm 1");
    expect(screens).not.toContain("TKL Sjv");
    expect(screens.match(/<b>TKL Fy<\/b>/g)).toHaveLength(1);
    const assigned = clients.map((c) => ({ ...c, status: "approved" as const }));
    const done = renderToStaticMarkup(<KlienterPage admin now={now} clients={assigned} navigate={go} />);
    expect(done).not.toContain('id="waiting-clients"');
    expect(done.match(/<b>Box 12<\/b>/g)).toHaveLength(1);
  });

  it("lists what happened and what the clients were told no to", () => {
    const events = [{ seq: 3, model_time: "06:02", kind: "clearance.requested", place: "nby", train: null, actor: { kind: "dispatcher", id: null }, data: {} }] as never;
    const html = renderToStaticMarkup(<LoggPage admin now={now} clients={[]} navigate={go} rows={{ kind: "events", events }} />);
    for (const value of ["06:02", "Norrby", "Klarering begärd", "Trafikledningen"]) expect(html).toContain("<td>" + value + "</td>");
    expect(html).toContain('aria-label="Sök i loggen"');
    expect(html).toContain('data-kind="clearance.requested">Klarering</span>');
    expect(html).toContain('<th scope="col">Verklig</th>');
    expect(html).not.toContain(">Ångra</button>");
    const refusals = [{ wall_time: "x", model_time: "06:03", client_id: "box-1", place: "nby", what: "knapp #", reason: null, message: "Läget ändrades." }] as never;
    const told = renderToStaticMarkup(<LoggPage admin now={now} clients={[]} navigate={go} rows={{ kind: "refusals", refusals }} />);
    expect(told).toContain("knapp #: Läget ändrades.");
    expect(renderToStaticMarkup(<LoggPage admin now={now} clients={[]} navigate={go} rows={{ kind: "events", events: [] }} />)).toContain("Inget har hänt här än.");
    // The export needs a verified live run. Examples alone cannot be exported (#355).
    expect(html).toContain('id="export-csv" type="button" disabled="">Exportera CSV</button>');
    expect(html).toContain('id="export-json" type="button" disabled="">Exportera JSON</button>');
  });
});

describe("the start page (S1, H52)", () => {
  const info = (change: Partial<HubInfo>) => ({ name: "Testhubben", set_up: true, logged_in: false, ...change }) as HubInfo;
  const deployed = { product: "TrainMeet Hub", version: "0.1.0", hub_name: "Testhubben", commit: "29b7bb260a50b27c29f5147bcb43ccd469f41431", pr: 3, title: "Grundstommen", built: "2026-11-06T07:12:00+00:00", pr_url: "https://github.com/beahead-ab/trainmeet/pull/3", commit_url: "https://github.com/beahead-ab/trainmeet/commit/29b7bb260a50b27c29f5147bcb43ccd469f41431" } as Version;
  const page = (hub: HubInfo, version: Version | null = deployed) => renderToStaticMarkup(<StartPage info={hub} version={version} message="" navigate={go} />);

  it("asks a new hub for a name and a PIN, then for the login, then leads to the meet", () => {
    expect(page(info({ set_up: false }))).toContain('id="setup-form"');
    expect(page(info({}))).toContain('id="login-form"');
    expect(page(info({}))).toContain('href="/drift">Se träffen');
    const logged = page(info({ logged_in: true, admin: true }));
    expect(logged).toContain('href="/drift">Kör träffen');
    expect(logged).toContain('href="/planering">Planera en träff');
    expect(logged).toContain(">Logga ut<");
    expect(logged).toContain('href="/provbanan">Öppna Provbanan');
  });

  it("keeps the PIN and name in one form and offers a separate practice run (SYNK-01, H51)", () => {
    const html = page(info({ set_up: false }));
    expect(html.match(/<form /g)).toHaveLength(1);
    expect(html.match(/Ruta [123] av 3/g)).toEqual(["Ruta 1 av 3", "Ruta 2 av 3", "Ruta 3 av 3"]);
    expect(html).toMatch(/id="pin".*id="pin-again".*id="hub-name".*Spara och logga in.*href="\/provbanan"/s);
    expect(html).toContain('<h2 id="namn-rubrik">Hubbens namn</h2>');
    expect(html).toContain("välja nät under kugghjulet");
    expect(html).toContain("Övningen hör till din webbläsare");
    expect(html).toContain("Starta provkörning");
    expect(html).not.toContain('id="start"');
    expect(html).not.toContain("Provbanan är igång");
    const line = html.split('class="prov-linje"')[1]?.split("</ol>")[0] ?? "";
    expect(line).toMatch(/Norrby.*Åsen.*hallplats.*Lövhult.*Mellanå.*Sjövik/);
    expect(html).not.toContain("Logga ut");
  });

  it("logs in with a one-time code from the dispatchers, and says what it gives (H56)", () => {
    const login = renderToStaticMarkup(<StartPage info={info({})} version={null} message="" navigate={go} onLogIn={() => undefined} onLogInWithCode={() => undefined} />);
    expect(login).toContain("eller med en engångskod från trafikledningen");
    expect(login).toContain('id="kodval" type="button" class="tm-knapp">Jag har en engångskod<');
    const dispatcher = page(info({ logged_in: true, admin: false, meet_role: "dispatcher" }));
    expect(dispatcher).toContain("Du är insläppt som trafikledare med en engångskod.");
    expect(dispatcher).toContain("högst sju dygn");
    expect(dispatcher).toContain('href="/drift">Kör träffen');
    expect(dispatcher).not.toContain("Planera en träff");
  });

  it("logs in with TrainMeet ID when the hub has it, and says who one is (#78)", () => {
    expect(page(info({}))).not.toContain('id="id-login"');
    const offered = page(info({ id_login: true }));
    expect(offered).toContain('id="id-login" class="tm-knapp primar" href="/api/hub/id/login?next=%2F&amp;lang=sv">Logga in med TrainMeet ID<');
    const person = page(info({ logged_in: true, person: "Provare Ett", id_login: true }));
    expect(person).toContain("Du är inloggad med TrainMeet ID som Provare Ett.");
    expect(person).not.toContain("Planera en träff");
    expect(person).toContain('href="/drift">Se träffen');
    expect(person).not.toContain("Kör träffen");
  });

  it("keeps the hub's own settings to the one with the PIN (H18, H56)", () => {
    const html = renderToStaticMarkup(<SettingsPage admin owner={false} now={null} hubName="Testhubben" version={null} automation={null} />);
    expect(html).toContain("Logga in med hubbens PIN-kod för att se AI-tjänsten.");
    expect(html).not.toContain('id="ai-connect"');
    expect(html).not.toContain("Byt PIN");
  });

  it("shows the version and the change that runs, or that it is a local build", () => {
    const html = page(info({}));
    expect(html).toContain("<dd>0.1.0</dd>");
    expect(html).toContain('href="https://github.com/beahead-ab/trainmeet/pull/3">#3 Grundstommen</a>');
    expect(html).toContain(">29b7bb2</a>");
    expect(html).toContain("2026-11-06 07:12 UTC");
    expect(page(info({}), { ...deployed, commit: null, pr: null, commit_url: null, pr_url: null })).toContain("Lokalt bygge");
    expect(builtText("inte en tid")).toBe("–");
  });

  it("never draws a title from the pull request as markup", () => {
    expect(page(info({}), { ...deployed, title: "<script>alert(1)</script>" })).toContain("&lt;script&gt;");
  });
});

describe("the addresses", () => {
  it("draws /, Provbanan and Drift's pages, and leaves Planering and the boxes to their own", () => {
    expect([pageOf("/"), pageOf("/provbanan"), pageOf("/drift"), pageOf("/drift/"), pageOf("/drift/klienter"), pageOf("/drift/logg")]).toEqual(["start", "provbanan", "nu", "nu", "klienter", "logg"]);
    expect(isOwn("/drift/logg")).toBe(true);
    expect(isOwn("/provbanan")).toBe(true);
    expect(pageOf("/installningar")).toBe("installningar");
    expect(isOwn("/installningar")).toBe(true);
    expect(isOwn("/planering")).toBe(false);
    expect(isOwn("/provbanan/box")).toBe(false);
  });
});

describe("Uppdatering under the gear (SYNK-19, SYNK-23)", () => {
  it("updates a Pi on the button, but never during a meet", () => {
    const idle = renderToStaticMarkup(<Uppdatering admin initial={{ available: true, build: "abc123def456", state: "done", message: "Hubben kör version abc123def456", at: null, meet_running: false } as never} />);
    expect(idle).toContain("abc123def456");
    expect(idle).toContain("Sök och installera");
    expect(idle).not.toContain('disabled=""');
    const during = renderToStaticMarkup(<Uppdatering admin initial={{ available: true, build: "abc123def456", state: null, meet_running: true } as never} />);
    expect(during).toContain("En träff pågår");
    expect(during).toContain('disabled=""');
  });
  it("says until when the meet goes on, while the clock stands", () => {
    const night = renderToStaticMarkup(<Uppdatering admin initial={{ available: true, build: "abc123def456", state: null, meet_running: true, meet_until: "2026-11-15" } as never} />);
    expect(night).toContain("Träffen pågår till och med 15 november. Uppdatera när den är slut.");
    expect(night).toContain('disabled=""');
  });
  it("shows Ny version finns when pi-senaste holds another change", () => {
    const base = { available: true, build: "abc123def456", state: null, meet_running: false };
    const newer = renderToStaticMarkup(<Uppdatering admin initial={{ ...base, latest: "fedcba987654", newer: true, checked: "2026-11-17T06:00:00Z" } as never} />);
    expect(newer).toContain("Ny version finns.");
    expect(newer).toContain("fedcba987654");
    expect(newer).toContain("Uppdatera nu");
    const same = renderToStaticMarkup(<Uppdatering admin initial={{ ...base, latest: "abc123def456", newer: false, checked: "2026-11-17T06:00:00Z" } as never} />);
    expect(same).not.toContain("Ny version finns");
    expect(same).toContain("Sök och installera");
    const offline = renderToStaticMarkup(<Uppdatering admin initial={{ ...base, latest: null, newer: false, checked: null } as never} />);
    expect(offline).toContain("Har den internet?");
  });
  it("says that the hub in the cloud is updated by its deploy", () => {
    const html = renderToStaticMarkup(<Uppdatering admin initial={{ available: false, reason: "Hubben i molnet uppdateras när en ändring läggs ut. Uppdateringen här gäller en Pi." } as never} />);
    expect(html).toContain("Hubben i molnet");
    expect(html).not.toContain("Sök och installera");
  });
});

describe("Pi:ns nät under the gear (SYNK-26, H45)", () => {
  const status = {
    supported: true,
    reason: null,
    profiles: [
      { uuid: "11111111-1111-4111-8111-111111111111", ssid: "Hemma", security: "wpa2", hidden: false, priority: 10, autoconnect: true, active: true, editable: true },
      { uuid: "22222222-2222-4222-8222-222222222222", ssid: "Träffens nät", security: "wpa3", hidden: false, priority: 0, autoconnect: true, active: false, editable: true },
    ],
    devices: [{ interface: "wlan0", state: 100, uuid: "11111111-1111-4111-8111-111111111111", addresses: ["192.168.1.20"] }],
    nearby: [{ ssid: "Klubblokalen", security: ["wpa2"], signal: 80, interface: "wlan0" }],
    radio_enabled: true,
    recovering: false,
    trial: null,
    can_manage: true,
  } as never;
  it("lists the Pi's nets, with Anslut nu only for one that is not on, and never a password", () => {
    const html = renderToStaticMarkup(<Natet admin initial={status} />);
    expect(html).toContain("Hemma");
    expect(html).toContain("anslutet nu");
    expect(html.match(/>Anslut nu<\/button>/g)?.length).toBe(1);
    expect(html).toContain("Spara nätet");
    expect(html).toContain("Klubblokalen");
    expect(html).not.toContain("private");
  });
  it("only reads over plain HTTP, and says where to change it", () => {
    const html = renderToStaticMarkup(<Natet admin initial={{ ...(status as object), can_manage: false } as never} />);
    expect(html).toContain("över HTTPS");
    expect(html).not.toContain("Spara nätet");
  });
  it("says so on a hub without the Pi's network service", () => {
    const html = renderToStaticMarkup(<Natet admin initial={{ supported: false, reason: "Pi:ns nät ställs in på en Raspberry Pi med TrainMeets nätverkstjänst." } as never} />);
    expect(html).toContain("Raspberry Pi");
  });
  it("asks to keep a net on trial within its seconds", () => {
    const trial = { ...(status as object), trial: { uuid: "22222222-2222-4222-8222-222222222222", interface: "wlan0", remaining: 74, token: "abc" } } as never;
    const html = renderToStaticMarkup(<Natet admin initial={trial} />);
    expect(html).toContain("Provar Träffens nät.");
    expect(html).toContain("74 sekunder");
    expect(html).toContain("Behåll anslutningen");
    expect(html).toContain("Återställ nu");
  });
});

describe("Namn och PIN under the gear (SYNK-07, H46)", () => {
  it("lets the administrator rename the hub and change the PIN, and tells how a forgotten one is set", () => {
    const html = renderToStaticMarkup(<SettingsPage admin now={null} hubName="Testhubben" version={null} automation={null} />);
    expect(html).toContain('id="hub-name"');
    expect(html).toContain('value="Testhubben"');
    expect(html).toContain("Spara namnet");
    expect(html).toContain('id="pin-now"');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain("Byt PIN");
    expect(html).toContain("trainmeet-ny-pin.txt");
  });
  it("shows only the name to the one who is not logged in", () => {
    const html = renderToStaticMarkup(<SettingsPage admin={false} now={null} hubName="Testhubben" version={null} automation={null} />);
    expect(html).toContain("Testhubben");
    expect(html).not.toContain('id="hub-name"');
    expect(html).not.toContain("Byt PIN");
  });
});

describe("FastClock as the meet's clock (F12, IMPORT-35)", () => {
  const external = { source: "fastclock", name: "Träffen", available: true, can_control: false, warning: null, reason: null, message: "Vi börjar 13:00", completed: false, weekday: "sat", session: null };
  const following = { ...now, external_clock: external } as Now;

  it("shows a FastClock session only while current and leaves the traffic day alone", () => {
    const show = (session: number | null, available = true) => renderToStaticMarkup(
      <NuPage admin now={{ ...following, external_clock: { ...external, weekday: null, session, available } } as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />
    );
    expect(show(3)).toContain("FastClock säger pass 3");
    expect(show(3, false)).not.toContain("FastClock säger");
    expect(show(null)).not.toContain("FastClock säger");
  });

  it("says in Nu that the clock follows FastClock, and leaves the time and speed to it", () => {
    const html = renderToStaticMarkup(<NuPage admin now={following} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(html).toContain("Klockan följer FastClock · Träffen");
    expect(html).toContain("FastClock säger lördag · Vi börjar 13:00");
    expect(html).not.toContain('id="clock-controls"');
    expect(html).not.toContain('id="jump-slider"');
    const steering = renderToStaticMarkup(<NuPage admin now={{ ...following, external_clock: { ...external, can_control: true } } as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(steering).toContain('id="clock-toggle"');
    expect(steering).not.toContain(">4×</button>");
    expect(steering).toContain("Start och stopp går till FastClock.");
    // Without an answer the last time stands, with a warning.
    const lost = renderToStaticMarkup(<NuPage admin={false} now={{ ...following, external_clock: { ...external, available: false, warning: "Väntar på FastClock. Senast mottagna tid visas." } } as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(lost).toContain('role="alert"');
    expect(lost).toContain("Väntar på FastClock. Senast mottagna tid visas.");
  });

  it("sets the clock under Inställningar, and never shows the password", () => {
    const saved = { meet: "provbanan", source: "fastclock", clock_name: "Träffen", url: "https://fastclock.azurewebsites.net", user: "Trafikledare", has_password: true, poll_interval: 2 } as const;
    const html = renderToStaticMarkup(<Klockan admin now={following} initial={saved} />);
    expect(html).toContain('value="Träffen"');
    expect(html).toContain('placeholder="oförändrat"');
    expect(html).toContain("Följer FastClock · Träffen.");
    expect(renderToStaticMarkup(<Klockan admin={false} now={now} />)).toContain("Logga in som trafikledare för att byta klocka.");
    expect(heaps(now)[1]?.items.map(([id]) => id)).toContain("klockan");
  });
});

describe("Tellurian Dispatch i skugga (IMPORT-06, IMPORT-34)", () => {
  const shadow = {
    contact: "ok",
    simulated: true,
    heard: "2026-11-18T05:00:00Z",
    problem: null,
    sections: [
      { from_code: "Nby", to_code: "Ån", section: "nby-asn", train: "Pt 101", train_number: "101", state: "Accepted", drift: "approved", differs: false, note: null },
      { from_code: "Ån", to_code: "Mlå", section: "asn-mla", train: "Pt 103", train_number: "103", state: "Requested", drift: "approved", differs: true, note: "Annan trafikledning: begärd, Drift: klar." },
    ],
    differences: 1,
    unmatched: ["Sjv"],
  };
  const shadowed = { ...now, tellurian: shadow } as Now;

  it("shows Tellurian's clearances beside Drift's in Nu, with what differs marked", () => {
    const html = renderToStaticMarkup(<NuPage admin={false} now={shadowed} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(html).toContain("Annan trafikledning i skugga · simulerad");
    expect(html).toContain("TrainMeet klarerar. Den andra trafikledningen läses bredvid · 1 skillnad mot Drift.");
    expect(html).toMatch(/<tr class="skiljer"><td>103<\/td><td>Ån–Mlå<\/td><td>begärd<\/td><td>klar<span class="liten"> · Annan trafikledning: begärd, Drift: klar.<\/span><\/td><\/tr>/);
    expect(html).toContain("Saknas i den andra trafikledningen: Sjv.");
    const lost = renderToStaticMarkup(<NuPage admin={false} now={{ ...shadowed, tellurian: { ...shadow, contact: "lost", problem: "Den andra trafikledningen svarar inte." } } as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(lost).toContain("ingen kontakt sedan");
    expect(lost).toContain("Den andra trafikledningen svarar inte.");
    expect(renderToStaticMarkup(<NuPage admin={false} now={now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />)).not.toContain("Annan trafikledning");
  });

  it("is off by default, and offers the simulator in the test environment", () => {
    const settings = { meet: "provbanan", mode: "off", address: "", test_instance: false, simulator: "http://127.0.0.1:8765" } as const;
    const html = renderToStaticMarkup(<TellurianDispatch admin now={now} initial={settings} />);
    expect(html.match(/<input[^>]*value="off"[^>]*>/)?.[0]).toContain('checked=""');
    expect(heaps(now)[1]?.items.map(([id]) => id)).toContain("tellurian");
    const on = renderToStaticMarkup(<TellurianDispatch admin now={now} initial={{ ...settings, mode: "shadow", address: "http://127.0.0.1:8765", test_instance: true }} />);
    expect(heaps(now)[1]?.items).toContainEqual(["tellurian", "Annan trafikledning"]);
    expect(on).toContain("Annan trafikledning");
    expect(on).toContain("Ingen klarering skickas tillbaka.");
    expect(on).not.toContain("Tellurian");
    expect(on).toContain("Använd simulatorn i testmiljön");
    expect(on).toContain('value="http://127.0.0.1:8765"');
  });

  it("marks a section occupied by detection from a station at level 3 (DRIFT-16)", () => {
    const places = [
      { place: "nby", code: "Nby", name: "Norrby" },
      { place: "asn", code: "Ån", name: "Åsen" },
    ];
    const leg = { leg: "t101-nby", train: "t101", train_number: "101", section: "s-nby-asn", from_place: "nby", to_place: "asn", departure: "06:00", arrival: "06:08", state: "on_the_way", track: "1" };
    const later = { ...leg, leg: "t103-nby", train: "t103", train_number: "103", departure: "07:00", arrival: "07:08", state: "planned" };
    const detected = [{ section: "s-nby-asn", place_a: "nby", place_b: "asn", by: ["asn"] }];
    const html = renderToStaticMarkup(<NuPage admin={false} now={{ ...now, places, legs: [leg, later], detected } as unknown as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />);
    expect(html).toContain('<p id="belagda" class="liten">Belagt enligt detekteringen: <span><span class="belagd">Nby–Ån</span></span> · stoppar direktklarering och automatiken där.</p>');
    expect(html.match(/class="belagd" title="Belagd enligt detekteringen"/g)?.length).toBe(1);
    expect(html).toContain('Norrby → Åsen<span class="belagd" title="Belagd enligt detekteringen"> belagd</span>');
    expect(renderToStaticMarkup(<NuPage admin={false} now={{ ...now, places, legs: [leg] } as unknown as Now} clients={[]} choices={meetChoices([])} asked={null} automation={null} />)).not.toContain("belagd");
  });

  it("lists what Tellurian changed in Logg, beside Drift's own log", () => {
    const html = renderToStaticMarkup(<TellurianLog entries={[{ at: "2026-11-18T05:00:00Z", clock: "06:12", text: "103 Ån–Mlå: begärd", differs: true }]} />);
    expect(html).toContain("Annan trafikledning i skugga");
    expect(html).toContain('<tr class="skiljer"><td>06:12</td><td>103 Ån–Mlå: begärd</td></tr>');
  });
});

describe("Inställningar under the gear (TRAFIK-30, TRAFIK-31)", () => {
  const automation = {
    settings: { enabled: true, lost_contact_minutes: 0, disturbance: "off", where: "both", seed: "", stabling: true, stabling_minutes: 5, late_stop_minutes: 2, answer_seconds: 3 },
    places: [],
    trains: [],
  } as never;
  const settings = (admin: boolean, running: Now | null) =>
    renderToStaticMarkup(<SettingsPage admin={admin} now={running} hubName="Testhubben" version={null} automation={admin ? automation : null} />);

  it("shows the three heaps inside a meet, and only Den här hubben outside one", () => {
    expect(heaps(now).map((heap) => heap.label)).toEqual(["I paketet", "Under träffen", "Den här hubben"]);
    expect(heaps(null).map((heap) => heap.label)).toEqual(["Den här hubben"]);
    const outside = settings(true, null);
    expect(outside).toContain("Namn och version");
    expect(outside).not.toContain('id="automatik"');
    expect(outside).toContain('value="Testhubben"');
    expect(settings(false, null)).toContain("<dd>Testhubben</dd>");
  });

  it("links the Pi to the cloud by logging in, or with a code, and shows how the synk goes (SYNK-02, F16)", () => {
    const cloud = { address: "https://test.hub.trainmeet.app", meet: "varnamo", meet_name: "Värnamo Moduldagar", cloud_name: "Testhubben", linked: "2026-11-16T04:00:00Z", heard: "2026-11-16T04:01:00Z", versions: 2, problem: "Molnhubben svarar inte.", home_here: false, home_pending: false, same_build: true };
    const linked = renderToStaticMarkup(<Molnet admin initial={[cloud]} />);
    expect(linked).toContain("<b>Värnamo Moduldagar</b>");
    expect(linked).toContain("Testhubben · https://test.hub.trainmeet.app · 2 versioner");
    expect(linked).toContain("Molnhubben svarar inte.");
    // The same version on both during a meet (#348): only a known difference is told.
    const differ = "De ska köra samma under en träff.";
    expect(linked).not.toContain(differ);
    expect(renderToStaticMarkup(<Molnet admin initial={[{ ...cloud, same_build: null }]} />)).not.toContain(differ);
    expect(renderToStaticMarkup(<Molnet admin initial={[{ ...cloud, same_build: false }]} />)).toContain(differ);
    expect(linked).toContain("Koppla bort");
    expect(linked).toContain('id="cloud-connect" type="button" disabled=""');
    // Logga in och välj träff (F16) first, the code as the reserve.
    expect(linked).toContain('id="cloud-login" class="tm-knapp primar" href="/api/hub/cloud/login?address=https%3A%2F%2Fhub.trainmeet.se">Logga in och välj träff</a>');
    expect(linked.indexOf("cloud-login")).toBeLessThan(linked.indexOf("cloud-code"));
    expect(renderToStaticMarkup(<Molnet admin initial={[]} initialSaid={LINKED.kopplad} />)).toContain("Pi:n är kopplad och följer träffen.");
    expect(renderToStaticMarkup(<Molnet admin initial={[]} initialSaid={LINKED["ingen-traff"]} />)).toContain("Ingen träff valdes i molnet.");
    expect(renderToStaticMarkup(<Molnet admin={false} initial={[]} />)).toContain("Logga in med hubbens PIN-kod för att koppla Pi:n till molnet.");
    expect(linked).toContain("Ta hem träffen hit");
    expect(linked).toContain("Träffens hem är Testhubben: där planeras och publiceras den.");
    const home = renderToStaticMarkup(<Molnet admin initial={[{ ...cloud, home_here: true }]} />);
    expect(home).toContain("Lämna tillbaka");
    expect(home).not.toContain("Koppla bort");
    for (const home_here of [false, true]) {
      const waiting = renderToStaticMarkup(<Molnet admin initial={[{ ...cloud, home_here, home_pending: true }]} />);
      expect(waiting).toContain("Flytten är inte bekräftad");
      expect(waiting).toContain(home_here ? "Lämna tillbaka" : "Ta hem träffen hit");
      expect(waiting).not.toContain("Koppla bort");
      expect(waiting).not.toContain("Träffens hem är");
      expect(waiting).not.toContain("planera och publicera här");
    }
  });

  it("connects own AI under Den här hubben, and never shows the key (H58, H70)", () => {
    expect(heaps(null)[0]?.items.map(([id]) => id)).toEqual(["hubben", "natet", "traffens-wifi", "uppdatering", "molnet", "ai"]);
    const none = renderToStaticMarkup(<SettingsPage admin now={null} hubName="Testhubben" version={null} automation={null} ai={null} />);
    expect(none).toContain("Ingen egen AI är inkopplad");
    expect(none).toContain('id="ai-connect" type="button" class="primar" disabled=""');
    expect(none).toContain("Koppla in och prova");
    expect(none).not.toContain('id="ai-off"');
    const ai = { format: "claude", address: "https://api.anthropic.com", model: "en-modell", key_set: true, checked: "2026-11-16T03:00:00Z" } as const;
    const set = renderToStaticMarkup(<SettingsPage admin now={null} hubName="Testhubben" version={null} automation={null} ai={ai} />);
    expect(set).toContain("Inkopplad · en-modell");
    expect(set).toContain('placeholder="Sparad"');
    expect(set).toContain('id="ai-key" type="password"');
    expect(set).toContain('id="ai-off"');
    expect(set).toContain('id="ai-connect" type="button" class="primar">Spara och prova');
    expect(renderToStaticMarkup(<SettingsPage admin={false} now={null} hubName="Testhubben" version={null} automation={null} />)).toContain("Logga in med hubbens PIN-kod för att se AI-tjänsten.");
  });

  it("explains the lock at each affected setting without hiding the values (DRIFT-47)", () => {
    const saved = { ...now, locked: "jump", day: { mode: "manual", fixed: true, time: "04:30" } } as Now;
    const html = renderToStaticMarkup(<SettingsPage admin now={saved} hubName="Testhubben" version={null} automation={automation} phones={[{ place: "nby", phone: "101" }]} />);
    expect(html.match(/Drift är spärrad/g)).toHaveLength(3);
    expect(html.match(/href="\/drift#locked"/g)).toHaveLength(3);
    expect(html).toContain('id="set-lost"');
    expect(html).toContain('value="04:30"');
    expect(html).toContain('value="101"');
    expect(settings(true, now)).not.toContain("Drift är spärrad");
  });

  it("lets the administrator change Automatiken and save it whole, and asks others to log in", () => {
    const html = settings(true, now);
    expect(html).toContain('id="traffen"');
    expect(html).toContain("<dd>Provbanan, för prov</dd>");
    expect(html).toContain('id="set-lost"');
    expect(html).toContain("Inget ändrat");
    expect(html).toContain('id="settings-save" type="button" class="primar" disabled=""');
    expect(settings(false, now)).toContain("Logga in med hubbens PIN-kod för att se och ändra automatiken.");
  });

  it("lets the administrator change the places' numbers, and asks others to log in (TRAFIK-06)", () => {
    expect(heaps(now)[1]?.items.map(([id]) => id)).toContain("telefon");
    const phones = [{ place: "nby", phone: "101" }];
    const html = renderToStaticMarkup(<SettingsPage admin now={now} hubName="Testhubben" version={null} automation={automation} phones={phones} />);
    expect(html).toContain('<label for="phone-nby" class="etikett">Norrby (Nby)</label>');
    expect(html).toContain('value="101"');
    expect(html).toContain('id="phone-save" type="button" class="primar" disabled=""');
    expect(settings(false, now)).toContain("Logga in med hubbens PIN-kod för att se och ändra telefonnumren.");
  });

  it("lets the administrator choose the day change by hand or automatic, and its time (F7)", () => {
    const day = { mode: "automatic", time: "04:30", fixed: true, next_game_day: 2, next_traffic_day: "tue", suggested: "04:30", due: false, waiting: false };
    expect(heaps(now)[1]?.items.map(([id]) => id)).toEqual(["klockan", "tellurian", "automatik", "dygnsskifte", "telefon", "traffens-wifi"]);
    const html = settings(true, { ...now, day } as Now);
    expect(html).toContain('id="dygnsskifte"');
    expect(html).toContain('aria-pressed="true">Automatiskt</button>');
    expect(html).toContain('id="set-day-time" type="time" step="60" value="04:30"');
    expect(html).toContain('id="day-save" type="button" class="primar" disabled=""');
    expect(settings(false, { ...now, day } as Now)).toContain("Logga in med hubbens PIN-kod för att se och ändra dygnsskiftet.");
  });

  it("makes a new scenario key of two groups of four", () => {
    expect(newSeed()).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(newSeed(() => 0)).toBe("AAAA-AAAA");
  });

  it("leaves Automatiken's settings out of Nu and points to the gear", () => {
    const html = renderToStaticMarkup(<NuPage admin now={now} clients={[]} choices={meetChoices([])} asked={null} automation={automation} />);
    expect(html).toContain('href="/installningar#automatik"');
    expect(html).not.toContain('id="auto-save"');
  });
});

describe("Logga in igen på träffens Pi utan internet (KONTO-11, KONTO-37)", () => {
  it("offers the ticket's owner to log in again, and still the login with internet", () => {
    const html = renderToStaticMarkup(<StartPage info={{ name: "Pi:n", set_up: true, logged_in: false, id_login: true, ticket_name: "Provare Ett" } as HubInfo} version={null} message="" navigate={() => undefined} onLogInAgain={() => undefined} />);
    expect(html).toContain('id="id-again" type="button" class="tm-knapp primar">Logga in igen som Provare Ett<');
    expect(html).toContain("biljetten från TrainMeet ID gäller i 30 dagar");
    expect(html).toContain("gäller här tills biljetten går ut eller Pi:n får internet");
    expect(html).toContain('id="id-login" class="tm-knapp"');
  });
});

describe("Nu: en del av en station som egen driftplats (TRAFIK-35, PLAN-34)", () => {
  const lekby = {
    ...now,
    places: [
      { place: "lokstall", code: "Lls", name: "Lekby lokstall", part_of: "p4" },
      { place: "p5", code: "Gdö", name: "Gårdsjö", part_of: null },
      { place: "p4", code: "Lek", name: "Lekby", part_of: null },
    ],
  } as unknown as Now;
  const automation = {
    settings: { enabled: true, lost_contact_minutes: 0, disturbance: "off", where: "both", seed: "", stabling: true, stabling_minutes: 5, late_stop_minutes: 2, answer_seconds: 3 },
    places: [
      { place: "lokstall", name: "Lekby lokstall", code: "Lls", mode: "manned", operator: "tkl-lekby", present: ["tkl-lekby"] },
      { place: "p5", name: "Gårdsjö", code: "Gdö", mode: "automatic", present: [] },
      { place: "p4", name: "Lekby", code: "Lek", mode: "manned", operator: "tkl-lekby", present: ["tkl-lekby"] },
    ],
    trains: [],
  } as unknown as Automation;

  it("explains the track markings and the local automatic stabling delay in Nu (H41, H47)", () => {
    const show = (minutes: number, enabled = true, stabling = true, stale = false) => renderToStaticMarkup(
      <NuPage admin now={now} pkg={provbanan as unknown as Package} stale={stale}
        clients={[]} choices={meetChoices([])} asked={null}
        automation={{ ...automation, settings: { ...automation.settings, enabled, stabling, stabling_minutes: minutes } }} />
    );
    const html = show(7);
    for (const label of ["klart", "belagt", "begärt", "på väg hit", "slutar här"]) expect(html).toContain(`>${label}</span>`);
    expect(html).toContain("Automatisk undanställning efter 7 spelminuter.");
    expect(show(1)).toContain("efter 1 spelminut.");
    expect(show(5, false)).not.toContain("Automatisk undanställning efter");
    expect(show(5, true, false)).not.toContain("Automatisk undanställning efter");
    expect(show(5, true, true, true)).not.toContain("Automatisk undanställning efter");
  });

  it("shows the part as its own row, right after its station and marked with it", () => {
    const html = renderToStaticMarkup(<NuPage admin now={lekby} clients={[]} choices={meetChoices([])} asked={null} automation={automation} />);
    const rows = html.slice(html.indexOf('id="auto-places"'));
    expect(rows).toContain('<tr class="del"><td>Lekby lokstall (Lls)<span class="liten block">del av Lekby</span></td>');
    expect(rows.indexOf("Gårdsjö (Gdö)")).toBeLessThan(rows.indexOf("Lekby (Lek)"));
    expect(rows.indexOf("Lekby (Lek)")).toBeLessThan(rows.indexOf("Lekby lokstall (Lls)"));
  });

  it("keeps station modes visible but withholds handovers while locked", () => {
    const html = renderToStaticMarkup(<NuPage admin now={{ ...lekby, locked: "day" }} clients={[]} choices={meetChoices([])} asked={null} automation={automation} />);
    expect(html).toContain("Lekby lokstall");
    expect(html).not.toContain("Lämna till automatiken");
  });
});
