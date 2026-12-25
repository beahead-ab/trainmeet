import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { full, type CallHere, type Outside, type Snapshot } from "./api";
import { FirstStart, shortId } from "./Forsta";
import { happenings } from "./handelser";
import { Molnet } from "./Installningar";
import { Linjer } from "./Linjer";
import { play, readSounds, saveSounds, soundKey } from "./ljud";
import { blocks, clockAt, driverSaid, revisionOf, trackChoices, trackLabel, trains } from "./niva0";
import { StallverketSida } from "./Stallverk12";
import { Klarering, Stallverket } from "./Stallverket";
import { text } from "./texter";
import { EarlierList, FROM_MODEL, problems, Studio, withTrack } from "./Studio";
import { anyrailHref } from "./LaggTillPlan";

// Åsen in Provbanan, as the hub's snapshot has it: Norrby to the west, Mellanå to the east.
const call = (given: Partial<CallHere> & Pick<CallHere, "call" | "train_number">): CallHere => ({
  train: `t${given.train_number}`,
  train_label: null,
  train_type: null,
  manual: false,
  arrival: null,
  departure: null,
  day_offset: 0,
  planned_track: null,
  track: null,
  from_place: null,
  to_place: null,
  arrival_state: "none",
  departure_state: "planned",
  positioned: false,
  crew_ready: false,
  revision: 0,
  allowed_actions: [],
  paper: false,
  ...given,
});

const base: Snapshot = {
  protocol: "trainmeet.station/1",
  place: { place: "asn", code: "Ån", name: "Åsen", phone: "22" },
  context: { meet_id: "provbanan", version: 1, game_day: 1, epoch: 0 },
  clock: { time: "06:10:00", seconds: 6 * 3600 + 600, running: true, speed: 4, game_day: 1 },
  place_revision: 3,
  sections: [
    { section: "s-nby-asn", other_place: "nby", other_code: "Nby", tracks: "single", clearance_mode: "requested", side: "left", exit: "v", occupied: false, detected: false },
    { section: "s-asn-mla", other_place: "mla", other_code: "Mlå", tracks: "double", clearance_mode: "requested", side: "right", exit: "o", occupied: true, detected: false },
  ],
  calls: [
    call({ call: "t102-asn", train_number: "102", arrival: "06:24", departure: "06:26", planned_track: "2", from_place: "mla", to_place: "nby", arrival_state: "on_the_way", allowed_actions: ["train.arrived", "train.track.change"] }),
    call({ call: "t101-asn", train_number: "101", arrival: "06:08", departure: "06:10", planned_track: "1", track: "1", from_place: "nby", to_place: "mla", arrival_state: "arrived", allowed_actions: ["clearance.request", "line.available.publish", "train.track.change"] }),
    call({ call: "t4501-asn", train_number: "4501", arrival: "06:43", departure: "06:45", planned_track: "1", from_place: "nby", to_place: "mla" }),
  ],
  on_the_way: [{ call: "t102-asn", train_number: "102", train_type: null, section: "s-asn-mla", other_place: "mla", planned_track: "2", departed_at: "06:05", paper: false }],
  have_left: [],
  clearances: [
    { clearance_id: "c-7", call: "t7-nby", train_number: "7", section: "s-nby-asn", from_place: "nby", to_place: "asn", status: "waiting", departed: false, requested_at: "06:06", reminders: 1, revision: 2, paper: false },
  ],
  line_messages: [],
  neighbours: [
    { place: "nby", code: "Nby", name: "Norrby", phone: "21" },
    { place: "mla", code: "Mlå", name: "Mellanå", phone: null },
  ],
  all_places: [
    { place: "nby", code: "Nby", name: "Norrby", phone: "21" },
    { place: "asn", code: "Ån", name: "Åsen", phone: "22" },
    { place: "mla", code: "Mlå", name: "Mellanå", phone: null },
  ],
  automatic: false,
  questions: [],
  driver_messages: [],
};

const calls: CallHere[] = base.calls;

const outside: Outside = {
  format: "trainmeet.station-outside/1",
  station_id: "asen",
  name: "Åsen",
  tracks: [
    { id: "1", label: "Spår 1" },
    { id: "2", label: "Spår 2" },
  ],
  exits: [
    { id: "v", side: "left", name: "Mot Norrby", tracks: [], signals: [] },
    { id: "o", side: "right", name: "Mot Mellanå", tracks: [], signals: [] },
  ],
  sides: [],
};

describe("Tåg (KLAR-03, H22, H32)", () => {
  it("on its way here, at the station and next by the timetable", () => {
    const seen = trains(base);
    expect(seen.coming.map((c) => [c.train.train_number, c.from, c.exit, c.call?.call])).toEqual([["102", "Mellanå", "o", "t102-asn"]]);
    expect(seen.atStation.map((a) => [a.call.train_number, a.to])).toEqual([["101", "Mellanå"]]);
    expect(seen.next.map((n) => [n.time, n.kind, n.call.train_number, n.other])).toEqual([["06:43", "Ank", "4501", "Norrby"]]);
  });

  it("sends the plan's names and shows the station's names too (H27)", () => {
    const named = { ...outside, tracks: [{ id: "v", label: "Västra" }, { id: "o", label: "Östra" }] };
    const snapshot = { ...base, track_map: { "1": "v", "2": "o" } };
    expect(trackChoices(snapshot, named)).toEqual(["1", "2"]);
    const html = renderToStaticMarkup(
      <Stallverket view={{ snapshot, stale: false, heard: null, message: null }} outside={named} journal={[]} sounds={readSounds("screen", null)} busy={false} onSend={() => undefined} onExit={() => undefined} />,
    );
    expect(html).toContain("Spår 1 (Västra)");
    expect(html).toContain("Spår 2 (Östra)");
    expect(html).toContain("planerat spår 2 (Östra)");
    expect(trackLabel({ ...base, track_map: { "1": "1" } }, outside, "1")).toBe("1");
    expect(trackChoices(base, named)).toEqual(["v", "o"]); // earlier hub
  });

  it("keeps an unanswered plan track away from the track changer (H27)", () => {
    const question = { station_id: "asen", place: "asn", track: "2", reference: "ref", alternatives: outside.tracks, suggested: null, missing_track: null };
    const snapshot = { ...base, track_questions: [question] };
    expect(trackChoices(snapshot, outside)).toEqual([]);
    expect(trackChoices({ ...snapshot, track_map: { L: "2" } }, outside)).toEqual(["L"]);
    expect(trackChoices({ ...snapshot, track_map: { L: "gone" } }, outside)).toEqual([]);
    expect(trackChoices(snapshot, null)).toEqual([]);
  });

  it("draws Ankommit, the track and the clearance view (TKLAPP 02)", () => {
    const html = renderToStaticMarkup(
      <Stallverket view={{ snapshot: base, stale: false, heard: null, message: null }} outside={outside} journal={[]} sounds={readSounds("screen", null)} busy={false} onSend={() => undefined} onExit={() => undefined} />,
    );
    expect(html).toContain("Nivå 0");
    expect(html).toContain("Klarering utan spårplan.");
    expect(html).toContain("Ljud på för begäran, tåg på väg hit, larm");
    expect(html).toContain("På väg hit · 1");
    expect(html).toContain("På stationen · 1");
    expect(html).toContain("Har lämnat · 0");
    expect(html).toContain('aria-label="Klarering, 1 väntar på svar">Klarering <span>1</span>');
    expect(html).toContain("<time>06:06</time>");
    expect(html).toContain(">Ankommit<");
    expect(html).toContain("planerat spår 2");
    expect(html).toContain('aria-label="Spår 2, byt spår för 102"');
    expect(html).toContain("Norrby begär klart för <b class=\"tm-mono\">7</b> hit");
    expect(html).toContain("▲ Påminnelse");
    expect(html).toContain(">Ge klart<");
    expect(html).toContain(">Neka<");
    expect(html).toContain("Norrby · Mot Norrby · enkelspår · väster");
    expect(html).toContain("tel 21");
    expect(html).toContain("Linjen har ett tåg på sig.");
    expect(html).toContain(">Linjen ledig<");
    expect(html).toContain("Inget har hänt sedan sidan öppnades.");
  });

  it("reads exit names from the station on incoming and outgoing trains and requests (#927)", () => {
    const named: Outside = { ...outside, exits: [
      { ...outside.exits[0]!, id: "Vast-1", name: "Väst 1" },
      { ...outside.exits[0]!, id: "Vast-2", name: "Väst 2" },
      { ...outside.exits[1]!, id: "Ost-1", name: "Öst 1" },
    ] };
    const snapshot: Snapshot = {
      ...base,
      sections: [{ ...base.sections[0]!, exit: "Vast-2" }, { ...base.sections[1]!, exit: "Ost-1" }],
      have_left: [{ ...base.on_the_way[0]!, call: "ut", train_number: "8042", section: "s-nby-asn", other_place: "nby" }],
    };
    const html = renderToStaticMarkup(
      <Stallverket view={{ snapshot, stale: false, heard: null, message: null }} outside={named} journal={[]} sounds={readSounds("screen", null)} busy={false} onSend={() => undefined} onExit={() => undefined} />,
    );
    expect(html).toContain("från Mellanå · Öst 1");
    expect(html).toContain("mot Norrby · Väst 2");
    expect(html).toContain("Norrby · Väst 2 · enkelspår · väster");
    expect(html).toContain("På Väst 2.");
    expect(html).not.toMatch(/Vast-2|Ost-1|Väst 1/);
    // The ids that go to the server and the question about which exit to use have not changed.
    expect(blocks(snapshot, named)[0]?.section.exit).toBe("Vast-2");
    expect(trains(snapshot).coming[0]?.exit).toBe("Ost-1");
    expect(trains(snapshot).left[0]?.exit).toBe("Vast-2");
  });

  it("keeps a missing name readable and says Enkelspår just once per heading or line (#927)", () => {
    const named: Outside = { ...outside, exits: [{ ...outside.exits[0]!, name: "Enkelspår" }, { ...outside.exits[1]!, name: "  " }] };
    const [west, east] = blocks(base, named);
    expect(west?.heading).toBe("Norrby · Enkelspår · väster");
    expect(east?.heading).toBe("Mellanå · o · dubbelspår · öster");
    expect(blocks(base, null)[0]?.heading).toBe("Norrby · v · enkelspår");
    const lines = renderToStaticMarkup(<Linjer snapshot={base} outside={named} say={(k, v) => text("sv", k, v)} />);
    expect(lines.match(/enkelspår/gi)).toHaveLength(1);
    expect(lines).toContain("Dubbelspår · o");
  });

  it("is level 0's page as before for a station without a model, never the panel (#84)", () => {
    const view = { snapshot: base, stale: false, heard: null, message: null };
    const props = { view, outside, journal: [], sounds: readSounds("screen", null), busy: false, onSend: () => undefined, onExit: () => undefined };
    const plain = renderToStaticMarkup(<Stallverket {...props} />);
    expect(plain).toContain("Klarering utan spårplan.");
    expect(plain).not.toContain("Stationen har en spårplan");
    expect(renderToStaticMarkup(<StallverketSida level={0} {...props} />)).toBe(plain);
    const noModel = renderToStaticMarkup(<StallverketSida level={2} {...props} initial={{ plan: null, state: null }} />);
    expect(noModel).toBe(plain);
    expect(noModel).not.toContain("stv-panel");
  });

  it("counts only unanswered requests to this station and keeps the model time from the hub", () => {
    const incoming = base.clearances[0]!;
    const approved = { ...incoming, status: "approved" as const };
    const sent = { ...incoming, from_place: "asn", to_place: "mla", section: "s-asn-mla", clearance_id: "c-10", requested_at: "05:52" };
    const snapshot = { ...base, clearances: [approved, sent] };
    const html = renderToStaticMarkup(
      <Stallverket view={{ snapshot, stale: false, heard: null, message: null }} outside={outside} journal={[]} screen={3}
        sounds={{ request: false, alarm: false, coming: false }} busy={false} onSend={() => undefined} onExit={() => undefined} />,
    );
    expect(html).toContain("Skärm 3 · Ljudet är av på den här skärmen");
    expect(html).not.toContain('aria-label="Klarering,');
    expect(html).toContain("<time>05:52</time>");
    expect(html).not.toContain(">Ge klart<");
  });

  it("asks for the line for the train at the station, when it may", () => {
    const free = { ...base, sections: base.sections.map((s) => ({ ...s, occupied: false })), on_the_way: [], clearances: [] };
    const [toNorrby, toMellana] = blocks(free, outside);
    expect(toNorrby?.canAsk).toBeUndefined();
    expect(toMellana?.canAsk?.train_number).toBe("101");
    expect(toMellana?.free).toBe(true);
  });

  it("says the hub could not be reached and keeps the last good picture", () => {
    const html = renderToStaticMarkup(
      <Stallverket view={{ snapshot: base, stale: true, heard: null, message: "Ingen kontakt med hubben." }} outside={outside} journal={[]} sounds={readSounds("screen", null)} busy={false} onSend={() => undefined} onExit={() => undefined} />,
    );
    expect(html).toContain("Ingen kontakt med hubben. Det här är det senaste TKL fick");
    expect(html).toContain("Vänta på kontakt innan du klarerar.");
    for (const label of ["Ge klart", "Neka", "Ankommit"]) {
      expect(html).toMatch(new RegExp(`<button[^>]*disabled[^>]*>${label}<`));
    }
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-label="Spår 2, byt spår för 102"/);
  });

  it("shows Hubbens question about an exit with the station's exits (H26)", () => {
    const asked: Snapshot = {
      ...base,
      questions: [{ station_id: "mellana", place: "mla", section: "s-asn-mla", other_place: "asn", other_name: "Åsen", side: "left", alternatives: [{ exit: "AU", side: "left", name: "Åsen uppspår" }, { exit: "AN", side: "left", name: null }] }],
    };
    const html = renderToStaticMarkup(
      <Stallverket view={{ snapshot: asked, stale: false, heard: null, message: null }} outside={outside} journal={[]} sounds={readSounds("screen", null)} busy={false} onSend={() => undefined} onExit={() => undefined} />,
    );
    expect(html).toContain("Vilken utfart går mot Åsen?");
    expect(html).toContain(">AU · Åsen uppspår<");
    expect(html).toContain(">AN<");
  });
});

describe("Förarnas meddelanden (KLAR-27, LF10)", () => {
  const told: Snapshot = {
    ...base,
    driver_messages: [
      { kind: "delayed", train: "t102", train_number: "102", model_time: "06:07", seq: 41 },
      { kind: "needs_help", train: "t102", train_number: "102", model_time: "06:11", seq: 44 },
      { kind: "engine_trouble", train: "t101", train_number: "101", model_time: "06:09", seq: 43 },
    ],
  };

  it("shows the driver's latest word on the train's card, here and on its way here", () => {
    expect(driverSaid(told, "102")?.kind).toBe("needs_help");
    expect(driverSaid(told, "101")?.kind).toBe("engine_trouble");
    expect(driverSaid(told, "4501")).toBeUndefined();
    expect(driverSaid(told, null)).toBeUndefined();
    const html = renderToStaticMarkup(
      <Stallverket view={{ snapshot: told, stale: false, heard: null, message: null }} outside={outside} journal={[]} sounds={readSounds("screen", null)} busy={false} onSend={() => undefined} onExit={() => undefined} />,
    );
    expect(html).toContain(">Föraren 06:11: Behöver hjälp<");
    expect(html).toContain(">Föraren 06:09: Loket krånglar<");
    expect(html).toContain('title="Från Lokföraren via Hubben"');
    expect(html).not.toMatch(/\bDrift\b/); // TKL17, STV-35
    expect(html).not.toContain("Försenad");
    const plain = renderToStaticMarkup(
      <Stallverket view={{ snapshot: base, stale: false, heard: null, message: null }} outside={outside} journal={[]} sounds={readSounds("screen", null)} busy={false} onSend={() => undefined} onExit={() => undefined} />,
    );
    expect(plain).not.toContain("Föraren");
  });

  it("writes each new message once in Händelser, without a sound of its own", () => {
    const first = happenings(base, { ...told, driver_messages: told.driver_messages.slice(0, 1) });
    expect(first.map((h) => [h.text, h.sound])).toEqual([["Föraren på 102: Försenad", undefined]]);
    const more = happenings({ ...told, driver_messages: told.driver_messages.slice(0, 1) }, told);
    expect(more.map((h) => h.text)).toEqual(["Föraren på 102: Behöver hjälp", "Föraren på 101: Loket krånglar"]);
    expect(happenings(told, told)).toEqual([]);
  });
});

describe("Händelser (KLAR-05) and the sounds (TKL33)", () => {
  it("writes what changed between two snapshots, latest first, with its sound", () => {
    expect(happenings(null, base)).toEqual([]);
    const later: Snapshot = {
      ...base,
      clock: { ...base.clock, time: "06:12:00" },
      place_revision: 4,
      clearances: [
        { ...base.clearances[0]!, status: "waiting", reminders: 2 },
        { clearance_id: "c-9", call: "t9-mla", train_number: "9", section: "s-asn-mla", from_place: "mla", to_place: "asn", status: "waiting", departed: false, requested_at: "06:11", reminders: 0, revision: 1, paper: false },
      ],
      calls: calls.map((c) => (c.call === "t102-asn" ? call({ ...c, arrival_state: "arrived", track: "2" }) : c)),
      on_the_way: [],
    };
    const found = happenings(base, later);
    expect(found.map((h) => [h.time, h.text, h.sound])).toEqual([
      ["06:12", "102 ankom spår 2 (knapp)", undefined],
      ["06:12", "Mellanå begär klart för 9 hit", "request"],
      ["06:12", "Påminnelse: Norrby väntar på svar för 7", "alarm"],
    ]);
    const coming = happenings({ ...base, on_the_way: [] }, base);
    expect(coming.map((h) => [h.text, h.sound])).toEqual([["102 avgick från Mellanå mot spår 2", "coming"]]);
  });

  it("keeps each screen's sounds, all on to begin with", () => {
    expect(readSounds("screen", null)).toEqual({ request: true, coming: true, alarm: true });
    expect(readSounds("screen", { getItem: () => '{"request":false,"alarm":0,"coming":"false"}' })).toEqual({ request: false, coming: true, alarm: true });
    expect(readSounds("screen", { getItem: () => { throw new Error("blocked"); } }).alarm).toBe(true);
    expect(readSounds("screen", { getItem: () => JSON.stringify({ coming: false }) })).toEqual({ request: true, coming: false, alarm: true });
    expect(readSounds("screen", { getItem: () => "inte json" })).toEqual({ request: true, coming: true, alarm: true });
  });

  it("uses the old sound choices as each station and screen's independent defaults", () => {
    const data = new Map([["tkl-ljud", '{"alarm":false}']]);
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    };
    const key = soundKey("asen", 1);
    const previous = readSounds(key, storage);
    expect(previous).toEqual({ request: true, coming: true, alarm: false });
    const changed = { request: false, coming: false, alarm: true };
    saveSounds(key, changed, storage);
    expect(readSounds(key, storage)).toEqual(changed);
    expect(readSounds(soundKey("asen", 2), storage)).toEqual(previous);
    expect(readSounds(soundKey("mellana", 1), storage)).toEqual(previous);
    expect(() => saveSounds(key, changed, { setItem: () => { throw new Error("quota"); } })).not.toThrow();
  });

  it("plays only the sounds that are on for this screen (KLAR-07)", () => {
    const started: number[] = [];
    class FakeContext {
      currentTime = 0;
      createGain() {
        return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
      }
      createOscillator() {
        const tone = {
          frequency: { value: 0 },
          connect() {
            return tone;
          },
          start() {
            started.push(tone.frequency.value);
          },
          stop() {},
        };
        return tone;
      }
    }
    const previous = globalThis.AudioContext;
    globalThis.AudioContext = FakeContext as unknown as typeof AudioContext;
    try {
      play("coming", { request: true, coming: false, alarm: true });
      expect(started).toEqual([]);
      play("request", { request: true, coming: false, alarm: true });
      expect(started).toEqual([660, 880]);
      play("alarm", { request: false, coming: false, alarm: false });
      expect(started).toEqual([660, 880]);
      play("alarm", { request: true, coming: true, alarm: true });
      expect(started).toEqual([660, 880, 540, 540, 540]);
    } finally {
      globalThis.AudioContext = previous;
    }
  });
});

describe("The clock and the revisions", () => {
  it("runs the hub's clock on between snapshots at the meet's speed", () => {
    expect(clockAt(base, 0, 0)).toBe("06:10");
    expect(clockAt(base, 0, 30_000)).toBe("06:12");
    expect(clockAt({ ...base, clock: { ...base.clock, running: false } }, 0, 30_000)).toBe("06:10");
  });

  it("sends the call's or the clearance's own revision (v2 §5)", () => {
    expect(revisionOf("clearance.response", undefined, base.clearances[0])).toEqual({ scope: "case", key: "c-7", value: 2 });
    expect(revisionOf("train.arrived", base.calls[0], undefined)).toEqual({ scope: "call", key: "t102-asn", value: 0 });
  });
});

describe("Första start and Studio (KLAR-01, TKL18, TKL21)", () => {
  it("makes the station's id from its short name", () => {
    expect(shortId("Åsen")).toBe("asen");
    expect(shortId("Exempelby Norra 2")).toBe("exempelby-norra-2");
    const html = renderToStaticMarkup(<FirstStart cloud={false} onSetUp={async () => undefined} />);
    expect(html).toContain("Första start · tre rutor");
    expect(html).toContain("Lås med PIN och starta");
    expect(html).toContain("Minst fyra siffror.");
  });

  it("says what is wrong with the list", () => {
    expect(problems(outside)).toEqual([]);
    expect(problems({ ...outside, tracks: [] })).toEqual(["Stationen behöver minst ett spår."]);
    expect(problems({ ...outside, exits: [...outside.exits, { id: "v", side: "right", name: null, tracks: [], signals: [] }] })).toEqual(["Två utfarter har samma id."]);
    expect(problems({ ...outside, tracks: [{ id: "spår 3", label: "Spår 3" }] })).toEqual(['"spår 3" går inte som id: bokstäver, siffror, punkt, kolon eller bindestreck.']);
  });
});

describe("Studio with a station model (STD-08, TKL92)", () => {
  // The outside as TKL derives it from a model: ids folded from the owner's text, the text kept
  // as the exit's name, and the tracks that reach each exit.
  const derived: Outside = {
    ...outside,
    tracks: [
      { id: "1", label: "Spår 1" },
      { id: "2", label: "Spår 2" },
    ],
    exits: [
      { id: "Vast-1", side: "left", name: "Väst 1", tracks: ["1", "2"], signals: ["51", "42"] },
      { id: "Ost-1", side: "right", name: "Öst 1 mot Mellanå", tracks: ["2"], signals: [] },
    ],
  };
  const studio = { draft: derived, versions: [], changed: true };
  const draw = (stationModel: boolean) =>
    renderToStaticMarkup(<Studio navigate={() => {}} initial={{ ...studio, station_model: stationModel, revision: "start" }} />);

  it("does not offer to save on an older server without the revision", () => {
    const html = renderToStaticMarkup(<Studio initial={{ ...studio, station_model: false, revision: null }} />);
    expect(html).toContain("Uppdatera TKL");
    expect(html).toMatch(/<fieldset[^>]*disabled/);
  });

  it("compares the old tracks and exits by id and never claims a failed read is a removal", () => {
    const next: Outside = {
      ...derived,
      tracks: [{ id: "2", label: "Spår 2" }, { id: "1", label: "Lastkajen" }],
      exits: [{ ...derived.exits[1]!, side: "left" }, { ...derived.exits[0]!, id: "A" }],
    };
    const html = renderToStaticMarkup(<EarlierList copy={derived} shown={next} />);
    expect(html).toContain("1 · Spår 1</span><strong>Nu · Lastkajen");
    expect(html).not.toContain("Nu · Spår 2");
    expect(html).toContain("Nu · Väster · Öst 1 mot Mellanå");
    expect(html).toContain("Saknas på stationen");
    expect(html).toContain("A · Saknas i min lista");
    expect(renderToStaticMarkup(<EarlierList copy={derived} />)).not.toContain("Saknas");
  });

  it("shows the outside derived from the model, read-only, with the line saying where it comes from", () => {
    const html = draw(true);
    expect(html).toContain("Åsen – utsidan ur spårplanen");
    expect(html).toContain(FROM_MODEL);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<select");
    expect(html).not.toContain("+ Lägg till");
    expect(html).not.toContain("Spara på datorn");
    expect(html).toContain('<td data-label="Utfart" class="tm-mono">Vast-1</td><td data-label="Sida">Väster</td><td data-label="Namn">Väst 1</td><td data-label="Spår dit">1, 2</td><td data-label="Signaler">51, 42</td>');
    expect(html).toContain('<td data-label="Utfart" class="tm-mono">Ost-1</td><td data-label="Sida">Öster</td><td data-label="Namn">Öst 1 mot Mellanå</td><td data-label="Spår dit">2</td><td data-label="Signaler">–</td>');
    expect(html).toContain("stationsmodellen följer med versionen");
    expect(html).toContain(">Ny version av utsidan<");
  });

  it("is an editable list again without the model", () => {
    const html = draw(false);
    expect(html).not.toContain(FROM_MODEL);
    expect(html).toContain("Åsen på nivå 0");
    expect(html).toContain("Bara klarering");
    expect(html).toContain('aria-label="Spår 1, id"');
    expect(html).toContain('aria-label="Utfart 1, id"');
    expect(html).toContain('value="Vast-1"');
    expect(html).toContain('value="Väst 1"');
    expect(html).toContain(">+ Lägg till spår<");
    expect(html).toContain(">Spara på datorn<");
  });

  it("shows the four levels and the ways to add a plan only with the editable list", () => {
    const list = draw(false);
    expect(list).toContain('aria-label="Stationens nivåer"');
    expect(list).toContain('aria-current="step"><span>0</span>');
    for (const text of ["Klarering", "Spårplan", "Signaler och spårledningar", "Kopplad till LocoNet",
      "Rita en spårplan", "Ladda upp ritning", "Hämta från CAD", "AnyRail, via CAD"]) {
      expect(list).toContain(text);
    }
    expect(list).toMatch(/disabled="" aria-label="Hämta från CAD"/);
    expect(list).not.toContain('href="https://');
    expect(draw(true)).not.toContain("Lägg till spårplan");
  });

  it("links to the matching public CAD site only", () => {
    expect(anyrailHref("tkl.trainmeet.se")).toBe("https://cad.trainmeet.se/moduler/ny/anyrail");
    for (const host of ["localhost", "tkl.local", "test.tkl.trainmeet.app", "tkl.trainmeet.se.local", "pi.trainmeet.se"]) {
      expect(anyrailHref(host)).toBeNull();
    }
  });

  it("keeps the exits' tracks in step when a track is renamed or removed", () => {
    const renamed = withTrack(derived, 1, "2a");
    expect(renamed.tracks.map((t) => t.id)).toEqual(["1", "2a"]);
    expect(renamed.exits.map((e) => e.tracks)).toEqual([["1", "2a"], ["2a"]]);
    expect(problems(renamed)).toEqual([]);
    const removed = withTrack(derived, 0, null);
    expect(removed.tracks.map((t) => t.id)).toEqual(["2"]);
    expect(removed.exits.map((e) => e.tracks)).toEqual([["2"], ["2"]]);
    expect(problems({ ...derived, tracks: [{ id: "1", label: "Spår 1" }] })).toEqual(["Utfarten Vast-1 pekar på spår som inte finns: 2.", "Utfarten Ost-1 pekar på spår som inte finns: 2."]);
  });
});

describe("TrainMeet ID och molnet (TKL18, SYNK-30, H71)", () => {
  it("offers the login with ID, and then Spara i molnet with what is where", () => {
    const out = renderToStaticMarkup(<Molnet initial={{ available: true, person: null, cloud: "https://moln.example.test", saved: null, local: 2, revision: null, bound: false, changed: false, help_url: null }} />);
    expect(out).toContain('id="id-login" class="knapp primar" href="/api/tkl/1/id/login">Logga in med TrainMeet ID<');
    const inside = renderToStaticMarkup(<Molnet initial={{ available: true, person: "Tomas Ek", cloud: "https://moln.example.test", saved: 1, local: 2, revision: "val-1", bound: false, changed: false, help_url: "https://id.example.test/hjalp" }} />);
    expect(inside).toContain("Hjälp och fel");
    expect(inside).toContain("Inloggad som <b>Tomas Ek</b>.");
    expect(inside).toContain("Utsidan på datorn har version 2. Den här datorn sparade senast version 1 i molnet.");
    expect(inside).toContain('id="spara-i-molnet"');
  });

  it("says when this TKL has no login with ID", () => {
    const html = renderToStaticMarkup(<Molnet initial={{ available: false, person: null, cloud: null, saved: null, local: null, revision: null, bound: false, changed: false, help_url: null }} />);
    expect(html).toContain("Den här TKL har ingen inloggning med TrainMeet ID.");
  });
});

describe("the line summary on a station panel", () => {
  const lines = (snapshot: Snapshot) => renderToStaticMarkup(
    <Linjer snapshot={snapshot} outside={null} say={(key, args) => text("sv", key, args)} />,
  );
  it("uses each section's traffic without treating a request as a moving train", () => {
    const html = lines(base);
    expect(html).toContain("Begäran för tåg 7");
    expect(html).toContain("Tåg 102 på väg hit · Spår 2");
    expect(html).not.toContain("Linjen fri");
    expect(html).not.toContain("<button");
  });
  it("keeps a clearance separate from a departure and identifies the exit", () => {
    const snapshot = { ...base, clearances: base.clearances.map(c => ({ ...c, status: "approved" as const })) };
    const html = renderToStaticMarkup(<Linjer snapshot={snapshot} outside={outside} say={(key, args) => text("sv", key, args)} />);
    expect(html).toContain("Mot Norrby");
    expect(html).toContain("Klart för tåg 7");
    expect(html).not.toContain("Tåg 7 på väg hit");
  });
  it("keeps the detection warning in the clearance view even when manual actions are allowed", () => {
    const snapshot = { ...base, clearances: [], on_the_way: [], sections: [{ ...base.sections[1]!, occupied: false, detected: true }] };
    const html = renderToStaticMarkup(<Klarering snapshot={snapshot} outside={outside} busy={false} onSend={() => undefined} />);
    expect(html).toContain("Linjen belagd enligt detekteringen");
    expect(html).not.toContain("Linjen fri");
    expect(html).toContain("Begär klart för 101");
  });
  it("does not declare a detected line free or invent a train", () => {
    const html = lines({ ...base, on_the_way: [], clearances: [],
      sections: base.sections.map((s, i) => ({ ...s, occupied: false, detected: i === 1 })) });
    expect(html.match(/Linjen fri/g)).toHaveLength(1);
    expect(html).toContain("Linjen belagd");
    expect(html).not.toContain("102");
  });
});

it("reports only this station's automatic plan corrections, once per version", () => {
  const before = { arrival: "06:43", departure: "06:45", day_offset: 0, track: "1" };
  const after = { ...before, arrival: "06:53", departure: "06:55", track: "2" };
  const correction: NonNullable<Snapshot["corrections"]>[number] = {
    train: "t4501", train_number: "4501", call: "t4501-asn",
    place: "asn", place_name: "Åsen", days: ["mon"], before, after,
  };
  const next = full({
    ...base, context: { ...base.context, version: 3 }, place_revision: 20,
    calls: base.calls.map(c => c.call !== correction.call ? c : { ...c, ...after, planned_track: "2" }),
    corrections: [correction, { ...correction, call: "t4501-nby", place: "nby", place_name: "Norrby" }],
  });
  const text = happenings(base, next).map(row => row.text);
  expect(text).toEqual(["Plan v3 · tåg 4501 · ankomst 06:43 till 06:53, avgång 06:45 till 06:55, spår 1 till 2"]);
  expect(happenings(next, next)).toEqual([]);
  expect(happenings(null, next)).toEqual([]);
  // The actual assigned track can still change independently of the corrected plan.
  const assigned = full({ ...next, calls: next.calls.map(c => c.call !== correction.call ? c : { ...c, track: "4" }) });
  expect(happenings(base, assigned).map(h => h.text)).toContain("4501 till spår 4");
  const onlyTime = { ...next, calls: base.calls, corrections: [{ ...correction, after: { ...before, departure: "06:49" } }] };
  expect(happenings(base, onlyTime).map(h => h.text)).toEqual(["Plan v3 · tåg 4501 · avgång 06:45 till 06:49"]);
  for (const context of [{ meet_id: "annan" }, { game_day: 2 }, { epoch: 5 }]) {
    expect(happenings(base, { ...onlyTime, context: { ...next.context, ...context } })).toEqual([]);
  }
});
