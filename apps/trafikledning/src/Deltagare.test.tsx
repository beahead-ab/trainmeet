import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Now, Package, Participant } from "@trainmeet/hubben";
import { startLanguage } from "@trainmeet/design";
import provbanan from "../../../contracts/examples/provbanan.meet.json";
import { Connect, DeltagarePage, ParticipantReads, Share, TEXT } from "./Deltagare";

const now = {
  meet_id: "provbanan",
  name: "Provbanan",
  version: 1,
  traffic_day: "sat",
  game_day: 2,
  clock: { time: "06:00", seconds: 21600, running: true, speed: 4, game_day: 2 },
  places: [],
  legs: [
    { leg: "l1", train: "t101", train_number: "101", from_place: "nby", to_place: "asn", section: "nby-asn", state: "planned", departure: "06:05", arrival: "06:12" },
  ],
  clearances: [],
  changes: [],
} as unknown as Now;
const pkg = provbanan as unknown as Package;
const outside: Participant = { full: false, logged_in: false, wifi: null, link: null };
const onSite: Participant = { full: true, logged_in: false, wifi: { name: "TrainMeet-Grimslöv", open: false, password: "lokforare27" }, link: null };
const page = (participant: Participant, language: "sv" | "en" = "sv") =>
  renderToStaticMarkup(<DeltagarePage now={now} elapsedMs={0} message="" language={language} initial={{ participant, pkg }} onLogIn={() => undefined} />);

describe("Deltagarna: what everyone sees without logging in (DELT-01, S1)", () => {
  it("can open the count of trains at stations, only on a current picture with trains inside", () => {
    // The button is named by what it shows, wide and in the phone (WCAG 2.5.3, label in name).
    const button = (html: string) => /<button[^>]*aria-controls="deltagare-inne"[^>]*>.*?<\/button>/.exec(html)?.[0] ?? "";
    expect(button(page(outside))).not.toContain("aria-label");
    expect(button(page(outside))).toContain('<span class="tal-hela">tåg inne på driftplatserna</span>');
    expect(button(page(outside))).toContain('inne<span class="osynlig"> på driftplatserna</span></span>');
    expect(button(page(outside, "en"))).toContain("<b>1</b> train at a station");
    const show = (data: Now, stale = false) => renderToStaticMarkup(
      <DeltagarePage now={data} elapsedMs={0} message="" language="sv" initial={{ participant: outside, pkg }}
        nowStatus={stale ? "stale" : "ready"} onLogIn={() => undefined} />);
    expect(show(now, true)).not.toContain('aria-controls="deltagare-inne"');
    const moving = { ...now, legs: [{ ...now.legs[0], state: "on_the_way" }] } as Now;
    expect(show(moving)).not.toContain('aria-controls="deltagare-inne"');
  });

  it("uses names from the live traffic while the matching line is missing", () => {
    const data: Now = { ...now, places: [
      { place: "nby", name: "Norrby", code: "Nby", part_of: null },
      { place: "asn", name: "Åsen", code: "Ås", part_of: null },
    ] };
    const draw = (language: "sv" | "en") => renderToStaticMarkup(
      <DeltagarePage now={data} elapsedMs={0} message="" language={language} initial={{ participant: outside, pkg: null }} onLogIn={() => undefined} />
    );
    expect(draw("sv")).toContain("avgår Norrby mot Åsen");
    expect(draw("en")).toContain("leaves Norrby for Åsen");
    expect(draw("sv")).not.toContain("class=\"banoversikt\"");
  });

  it("names the trains sharing a track without relying on hover, colour or a sign-in", () => {
    const shared = { ...now, legs: [
      { ...now.legs[0], leg: "t106-sjv", train: "t106", train_number: "106", from_place: "sjv", to_place: "mla", section: "s-mla-sjv", track: "2", state: "on_the_way" },
      { ...now.legs[0], leg: "t104-mla", train: "t104", train_number: "104", from_place: "mla", to_place: "asn", section: "s-asn-mla", state: "cleared" },
    ] } as Now;
    const show = (language: "sv" | "en") => renderToStaticMarkup(
      <DeltagarePage now={shared} elapsedMs={0} message="" language={language} initial={{ participant: outside, pkg }} onLogIn={() => undefined} />);
    expect(show("sv")).toContain("<dt>Mellanå · spår 2</dt>");
    expect(show("sv")).toContain("<b>104</b> mot Åsen, klart");
    expect(show("sv")).toContain("<b>106</b> väntas in");
    expect(show("en")).toContain("<dt>Mellanå · track 2</dt>");
    expect(show("en")).toContain("<b>104</b> to Åsen, clearance granted");
    expect(show("en")).toContain("<b>106</b> inbound");
    expect(page(outside)).not.toContain("delade-spar");
  });

  it("shows the clock, the line and the next events, in that order, telephone first", () => {
    const html = page(onSite);
    expect(html).toContain('<h1 id="deltagare-traff">Provbanan</h1>');
    expect(html).toContain(">06:00<");
    expect(html).toContain('data-running="true">Går · ×4</span> Lördag · dag 2');
    expect(html).toContain('class="banoversikt"');
    expect(html).toContain("tåg på linjen");
    expect(html).toContain("avgår Norrby mot Åsen");
    const order = ["deltagare-traff", "deltagare-bana", "deltagare-handelser", "anslut-box"].map((id) => html.indexOf(`id="${id}"`));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("over the internet, without logging in, shows only the traffic (S8)", () => {
    const html = page(outside);
    expect(html).toContain('id="bara-trafiken"');
    expect(html).toContain("Du ser trafiken. Namn, foton och träffens Wi-Fi visas på träffens nät eller när du är inloggad.");
    expect(html).not.toContain('id="dela-traffen"');
    expect(html).not.toContain('id="anslut-box"');
    expect(html).toContain('id="deltagare-logga-in"');
    expect(html).toContain("avgår Norrby mot Åsen");
  });

  it("on the meet's network, shares the meet and connects a box (DELT-02, DELT-03)", () => {
    const html = page(onSite);
    expect(html).toContain('id="dela-traffen"');
    expect(html).toContain('id="anslut-box"');
    expect(html).not.toContain('id="bara-trafiken"');
  });

  it("says when no meet runs", () => {
    const html = renderToStaticMarkup(<DeltagarePage now={null} elapsedMs={0} message="" language="sv" initial={{ participant: outside, pkg: null }} onLogIn={() => undefined} />);
    expect(html).toContain("Ingen träff körs just nu.");
    expect(html).not.toContain("Live");
  });

  it("shows only the last confirmed time when the leader falls silent, even on the first visit (#900)", () => {
    const read = (silent: number) => renderToStaticMarkup(
      <DeltagarePage now={{ ...now, leader: { hub_name: "Pi:n hemma", heard: "2026-11-16T05:00:00Z", silent } }}
        elapsedMs={60000} message="" language="sv" initial={{ participant: outside, pkg }} onLogIn={() => undefined} />);
    const fresh = read(44);
    expect(fresh).toContain(">06:04<");
    expect(fresh).toContain("Live");
    const quiet = read(45);
    expect(quiet).toContain(">06:00<");
    expect(quiet).toContain(TEXT.sv.last);
    expect(quiet).toContain(TEXT.sv.pausedUpdates);
    expect(quiet).toContain("Banan kl. 06:00");
    expect(quiet).toContain("Planerat från 06:00");
    expect(quiet).toContain("avgår Norrby mot Åsen");
    expect(quiet).not.toMatch(/Pi:n hemma|Live|Går ·|Står still|Återansluter|På banan nu|om 5 min/);
  });

  it("distinguishes the first read and a failed read from a confirmed empty meet", () => {
    for (const nowStatus of ["loading", "stale"] as const) {
      const html = renderToStaticMarkup(<DeltagarePage now={null} nowStatus={nowStatus} elapsedMs={0} message="" language="en" initial={{ participant: outside, pkg: null }} onLogIn={() => undefined} />);
      expect(html).toContain(nowStatus === "loading" ? "Loading the meet" : "Reconnecting");
      expect(html).not.toContain("No meet");
      expect(html).not.toContain("Live");
    }
  });
});

describe("Anslut din TMBox: three steps, in this order (DELT-03)", () => {
  it("gives the network and password as text, since a box cannot scan", () => {
    const html = renderToStaticMarkup(<Connect participant={onSite} t={TEXT.sv} />);
    expect(html).toContain("Koppla boxen till träffens Wi-Fi");
    expect(html).toContain("Nätverk TrainMeet-Grimslöv · lösenord lokforare27");
    expect(html).toContain("Boxen hittar hubben själv");
    expect(html).toContain("Trafikledaren tilldelar driftplats");
    expect(html).toContain('href="/box"');
    expect(html).not.toContain("<img");
    const open = renderToStaticMarkup(<Connect participant={{ ...onSite, wifi: { name: "Öppet", open: true, password: null } }} t={TEXT.sv} />);
    expect(open).toContain("Nätverk Öppet · öppet nät, inget lösenord");
    const none = renderToStaticMarkup(<Connect participant={{ ...onSite, wifi: null }} t={TEXT.sv} />);
    expect(none).toContain("Fråga trafikledningen om träffens Wi-Fi.");
  });
});

describe("Dela träffen: QR 1 · Wi-Fi and 2 · Träffen (DELT-02)", () => {
  it("draws the Wi-Fi code from the hub and the meet's link", () => {
    const html = renderToStaticMarkup(<Share participant={onSite} t={TEXT.sv} origin="http://trainmeet.local" />);
    expect(html).toContain('src="/api/deltagare/wifi.svg"');
    const wifi = { name: "Hall B", open: false, password: "test-only:new", qr_revision: "2b".repeat(12) };
    const changed = renderToStaticMarkup(<Share participant={{ ...onSite, wifi }} t={TEXT.sv} origin="http://trainmeet.local" />);
    expect(changed).toContain(`src="/api/deltagare/wifi.svg?v=${wifi.qr_revision}"`);
    expect(changed).not.toContain(wifi.password);
    expect(html).toContain(`src="/api/deltagare/traffen.svg?address=${encodeURIComponent("http://trainmeet.local/")}"`);
    expect(html).toContain("Länken fungerar på träffens nät.");
    const cloud = renderToStaticMarkup(<Share participant={{ ...onSite, link: "https://test.hub.trainmeet.app" }} t={TEXT.sv} origin="http://trainmeet.local" />);
    expect(cloud).toContain(">https://test.hub.trainmeet.app<");
    expect(cloud).toContain("Länken fungerar på träffnätet och via internet.");
    const none = renderToStaticMarkup(<Share participant={{ ...onSite, wifi: null }} t={TEXT.sv} origin="http://trainmeet.local" />);
    expect(none).toContain("Träffens Wi-Fi har inte lagts in ännu.");
    expect(none).not.toContain("wifi.svg");
  });
});

describe("Swedish and English first (DELT-14)", () => {
  it("speaks Swedish to a Swedish browser and English to the rest", () => {
    expect(startLanguage(null, ["sv-SE", "en"])).toBe("sv");
    expect(startLanguage(null, ["en-GB", "sv"])).toBe("sv");
    expect(startLanguage(null, ["de-DE"])).toBe("en");
    const html = page(outside, "en");
    expect(html).toContain('data-running="true">Running · ×4</span> Saturday · day 2');
    expect(html).toContain("You see the traffic.");
    expect(html).toContain("leaves Norrby for Åsen");
    expect(html).toContain("4 stations and 3 sections");
    expect(html).toContain("staffed");
    expect(html).toContain("Section Norrby–Åsen");
    expect(html).not.toMatch(/bemannad|begärd|driftplatser och/);
  });

  it("translates the labels and the minimum wait while retaining the places and train number", () => {
    const changed = {
      ...pkg,
      places: pkg.places.map(p => p.id === "mla" ? { ...p, kind: "remote", remote_from: "asn" } : p.id === "sjv" ? { ...p, kind: "shadow_yard" } : p),
    } as Package;
    const waiting = {
      ...now,
      legs: [{ ...now.legs[0], state: "requested", clearance_id: "c1", section: "s-nby-asn" }],
      clearances: [{ clearance_id: "c1", reminders: 1, requested_at: "05:48" }],
    } as Now;
    const draw = (language: "sv" | "en") => renderToStaticMarkup(
      <DeltagarePage now={waiting} elapsedMs={0} message="" language={language} initial={{ participant: outside, pkg: changed }} onLogIn={() => undefined} />
    );
    const en = draw("en");
    for (const word of ["on request", "101 to Åsen · pending", "≥3 min real time", "controlled from Åsen", "fiddle yard", "0 trains"]) expect(en).toContain(word);
    const sv = draw("sv");
    for (const word of ["begärd", "101 begärt mot Åsen", "≥3 min i verklig tid", "styrs från Åsen", "skuggbangård", "0 tåg"]) expect(sv).toContain(word);
  });
});


describe("Deltagarna: access changes without stale answers (#488, DELT-05)", () => {
  it("drops the old network while a reply is stuck, even if it eventually arrives (S8)", async () => {
    vi.useFakeTimers();
    try {
      const reads = new ParticipantReads();
      const seen: (Participant | null)[] = [];
      const write = (value: Participant) => seen.push(value);
      const hide = () => seen.push(null);
      let finish!: (value: Participant) => void;
      let signal!: AbortSignal;
      const slow = reads.read(s => {
        signal = s;
        return new Promise(resolve => { finish = resolve; });
      }, write, hide);
      await vi.advanceTimersByTimeAsync(5000);
      expect(signal.aborted).toBe(true);
      expect(seen).toEqual([null]);
      await reads.read(async () => outside, write, hide);
      finish(onSite);
      await slow;
      expect(seen).toEqual([null, outside]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("discards errors from an old request but clears the sheet on a current error", async () => {
    const reads = new ParticipantReads();
    const seen: (Participant | null)[] = [];
    const fail = async () => { throw new Error("offline"); };
    const show = (value: Participant) => seen.push(value);
    const hide = () => seen.push(null);
    const first = reads.read(fail, show, hide);
    await reads.read(async () => onSite, show, hide);
    await first;
    expect(seen).toEqual([onSite]);
    await reads.read(fail, show, hide);
    expect(seen).toEqual([onSite, null]);
    const last = reads.read(async () => onSite, show, hide);
    reads.cancel();
    await last;
    expect(seen).toEqual([onSite, null]);
  });

  it.each([null, {}, { full: "false" }, { full: 1 }])("hides private details if access is unclear: %j", async answer => {
    const reads = new ParticipantReads();
    const seen: (Participant | null)[] = [];
    await reads.read(async () => answer as unknown as Participant, value => seen.push(value), () => seen.push(null));
    expect(seen).toEqual([null]);
    expect(reads.busy).toBe(false);
  });

  it("uses the newest participant answer after login", async () => {
    const reads = new ParticipantReads();
    let firstResolve: ((value: Participant) => void) | undefined;
    let secondResolve: ((value: Participant) => void) | undefined;
    const first = new Promise<Participant>((resolve) => {
      firstResolve = resolve;
    });
    const second = new Promise<Participant>((resolve) => {
      secondResolve = resolve;
    });
    const seen: Participant[] = [];

    const oldRead = reads.read(() => first, (value) => seen.push(value));
    const newRead = reads.read(() => second, (value) => seen.push(value));
    secondResolve?.(onSite);
    await newRead;
    firstResolve?.(outside);
    await oldRead;

    expect(seen).toEqual([onSite]);
  });
});
