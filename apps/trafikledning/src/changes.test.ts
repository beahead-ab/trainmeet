import { describe as group, expect, it } from "vitest";
import type { DriftEvent, Now } from "./api";
import { busyTrains, buildChange, changeText, emptyDraft, changeLabels, statusText, type ChangeNow, type DriftChange, type Package } from "./changes";
import { describe, describeInRun, logLocation } from "./drift";

const call = (id: string, place: string, arrival: string | null, departure: string | null) => ({ id, place, arrival, departure, track: "1", day_offset: 0, stops: true, exchange: true, note: null });
const pkg = {
  places: [
    { id: "nby", code: "Nby", name: "Norrby", kind: "manned", tracks: [{ name: "1" }, { name: "2" }] },
    { id: "lvh", code: "Lvh", name: "Lövhult", kind: "halt", tracks: [] },
    { id: "asn", code: "Asn", name: "Åsen", kind: "manned", tracks: [{ name: "1" }] },
  ],
  sections: [{ id: "s1", place_a: "nby", place_b: "asn" }],
  trains: [
    { id: "t102", number: "102", days: ["mon"], calls: [call("t102-asn", "asn", null, "06:20"), call("t102-nby", "nby", "06:30", null)] },
    { id: "t101", number: "101", days: ["mon"], calls: [call("t101-nby", "nby", null, "06:00"), call("t101-lvh", "lvh", "06:04", "06:04"), call("t101-asn", "asn", "06:08", null)] },
  ],
} as unknown as Package;
const now = { traffic_day: "mon", clock: { time: "07:00" }, clearances: [{ train_number: "101", section: "s1" }] } as unknown as Now;

group("Driftändringar (DRIFT-41, TRAFIK-02)", () => {
  it("has the ten kinds of the prototype", () => {
    expect(changeLabels().map(([kind]) => kind)).toEqual(["cancel", "extra", "times", "place", "track", "tracks", "days", "number", "no_stop", "note"]);
  });

  it("says what each change does", () => {
    const text = (change: unknown, number: string | null = null) => changeText(change as DriftChange, pkg, { train_number: number });
    expect(text({ kind: "cancel", train: "t101" })).toBe("Inställt tåg 101");
    expect(text({ kind: "cancel", train: "t9" }, "43")).toBe("Inställt tåg 43");
    expect(text({ kind: "extra", number: "9101", departure: "07:30", copy_of: "t101" })).toBe("Extratåg 9101, kopia av 101 kl. 07:30");
    expect(text({ kind: "extra", number: "9801", departure: "10:00", copy_of: null, from_place: "nby", to_place: "asn" })).toBe("Extratåg 9801 Norrby–Åsen kl. 10:00");
    expect(text({ kind: "times", train: "t101", minutes: 10, from_call: "t101-asn", calls: [] })).toBe("Tåg 101: +10 min från Åsen");
    expect(text({ kind: "times", train: "t101", minutes: -5, from_call: null, calls: [] })).toBe("Tåg 101: −5 min");
    expect(text({ kind: "place", section: "s1", closed: true })).toBe("Sträckan Nby–Asn stängd");
    expect(text({ kind: "place", section: "s1", closed: null, clearance_mode: "direct" })).toBe("Sträckan Nby–Asn klareras direkt");
    expect(text({ kind: "place", section: null, place: "asn", place_kind: "unmanned" })).toBe("Åsen obemannad, sköts av automatiken");
    expect(text({ kind: "track", call: "t101-asn", track: "2" }, "101")).toBe("Tåg 101 i Åsen: spår 2");
    expect(text({ kind: "tracks", section: "s1", tracks: "double" })).toBe("Sträckan Nby–Asn dubbelspårig");
    expect(text({ kind: "days", train: "t101", days: ["sat", "sun"] })).toBe("Tåg 101 går lördag, söndag");
    expect(text({ kind: "number", train: "t101", number: "111" }, "101")).toBe("Tåg 101 får nummer 111");
    expect(text({ kind: "no_stop", call: "t101-asn", stops: false }, "101")).toBe("Tåg 101 passerar utan uppehåll Åsen");
    expect(text({ kind: "note", train: "t101", text: "Ånglok" })).toBe("Anmärkning på tåg 101: Ånglok");
  });

  it("uses the recorded names before a package arrives and after ids are reused (#722)", () => {
    const row = { train_number: "4103", names: {
      origin: "Nättelund", destination: "Rotebro", place: "Lekby", section: "Nät–Rot",
    } };
    for (const plan of [null, pkg]) {
      const text = (change: object) => changeText(change as DriftChange, plan, row);
      const trip = { kind: "extra", number: "90125", departure: "18:28", from_place: "nby", to_place: "asn" };
      expect(text(trip)).toBe("Extratåg 90125 Nättelund–Rotebro kl. 18:28");
      expect(text({ ...trip, paper: "x", calls: [{ place: "nby" }, { place: "asn" }] })).toContain("efter pappret Nättelund–Rotebro");
      expect(text({ kind: "times", train: "t101", from_call: "t101-nby", minutes: -2 })).toContain("−2 min från Lekby");
      expect(text({ kind: "place", section: "s1", closed: true })).toBe("Sträckan Nät–Rot stängd");
      expect(text({ kind: "place", place: "nby", place_kind: "manned" })).toBe("Lekby bemannad");
      expect(text({ kind: "tracks", section: "s1", tracks: "single" })).toBe("Sträckan Nät–Rot enkelspårig");
      expect(text({ kind: "track", call: "t101-nby", track: "3" })).toBe("Tåg 4103 i Lekby: spår 3");
      expect(text({ kind: "no_stop", call: "t101-nby", stops: false })).toBe("Tåg 4103 passerar utan uppehåll Lekby");
      expect(text({ kind: "note", train: "t101", call: "t101-nby", text: "Ring" })).toContain("4103 i Lekby");
      const copy = { kind: "extra", number: "90124", departure: "18:14", copy_of: "t101" } as DriftChange;
      expect(changeText(copy, plan, { copied_number: "4103" })).toContain("kopia av 4103");
      expect(describe({ kind: "change.made", data: { change: trip, names: row.names } } as unknown as DriftEvent, plan)).toContain("90125 Nättelund–Rotebro");
    }
  });

  it("never substitutes internal keys for unavailable train or place names", () => {
    const text = (change: object) => changeText(change as DriftChange, null);
    expect(text({ kind: "track", call: "c1177", track: "2" })).not.toContain("c1177");
    expect(text({ kind: "tracks", section: "d7", tracks: "double" })).not.toContain("d7");
    expect(text({ kind: "extra", number: "90125", departure: "18:28", copy_of: "t207" })).not.toContain("t207");
    expect(text({ kind: "extra", number: "90125", departure: "18:28", from_place: "p8", to_place: "p7" })).not.toMatch(/p8|p7/);
    const old = { kind: "change.made", version: 1, meet_id: "a",
      data: { change: { kind: "track", call: "t101-nby", track: "2" } } } as unknown as DriftEvent;
    const plan = { ...pkg, meet: { id: "a" } } as Package;
    const state = { ...now, version: 1, meet_id: "a" };
    expect(describeInRun(old, state, [], plan)).toContain("Norrby");
    expect(describeInRun(old, { ...state, version: 2 }, [], plan)).not.toContain("Norrby");
    expect(describeInRun(old, { ...state, meet_id: "b" }, [], plan)).not.toContain("Norrby");
    expect(describeInRun(old, null, [], plan)).not.toContain("Norrby");
  });

  it("uses only the location of that change in the log and CSV (#722)", () => {
    const data = { change: { kind: "place", place: "p8", place_kind: "unmanned" } };
    const made = { kind: "change.made", version: 1, meet_id: "a", place: "p8", data } as unknown as DriftEvent;
    const state = { ...now, version: 1, meet_id: "a", places: [{ place: "p8", name: "Åsen", code: "Ås" }] } as Now;
    expect(logLocation(made, state).place).toBe("Åsen");
    expect(logLocation(made, null).place).toBe("");
    expect(logLocation(made, { ...state, version: 2 }).place).toBe("");
    expect(logLocation(made, { ...state, meet_id: "b" }).place).toBe("");
    const named = { ...made, data: { ...data, names: { place: "Nättelund" } } };
    expect(logLocation(named, null).place).toBe("Nättelund");
    expect(logLocation(named, state).place).toBe("Nättelund");
    expect(logLocation(named, { ...state, version: 2 }).place).toBe("Nättelund");
  });

  it("says where a change stands", () => {
    const change = (part: Partial<ChangeNow>) => ({ status: "applied", forced: false, waiting_for: [], ...part }) as ChangeNow;
    expect(statusText(change({}))).toBe("Gäller");
    expect(statusText(change({ forced: true }))).toBe("Gäller, tvingad igenom");
    expect(statusText(change({ status: "waiting", waiting_for: ["101"] }))).toBe("Väntar på tåg 101");
    expect(statusText(change({ status: "dropped" }))).toBe("Släppt");
    expect(statusText(change({ proposal: "waiting" }))).toBe("Gäller · förslaget väntar i Planering");
    expect(statusText(change({ proposal: "taken" }))).toBe("Gäller · planeraren valde Ta med");
    expect(statusText(change({ status: "dropped", proposal: "withdrawn" }))).toBe("Släppt · förslaget återtaget");
  });

  it("turns the form into a change, or says what is missing", () => {
    const draft = (kind: Parameters<typeof emptyDraft>[0], part: object = {}) => ({ ...emptyDraft(kind, now), ...part });
    expect(buildChange(draft("cancel"))).toBe("Välj ett tåg.");
    expect(buildChange(draft("cancel", { train: "t101" }))).toEqual({ kind: "cancel", train: "t101" });
    expect(buildChange(draft("extra", { number: "9101", copyOf: "t101" }))).toEqual({ kind: "extra", number: "9101", departure: "07:00", copy_of: "t101", from_place: null, to_place: null, days: ["mon"], calls: [], paper: null });
    expect(buildChange(draft("extra", { number: "9", copy: false, from: "nby", to: "nby" }))).toBe("Från och till är samma driftplats.");
    expect(buildChange(draft("times", { train: "t101", minutes: "x" }))).toBe("Skriv hur många minuter, till exempel 10 eller −5.");
    expect(buildChange(draft("times", { train: "t101", minutes: "-5", call: "t101-asn" }))).toEqual({ kind: "times", train: "t101", minutes: -5, from_call: "t101-asn", calls: [] });
    expect(buildChange(draft("place", { section: "s1", sectionChange: "direct" }))).toEqual({ kind: "place", section: "s1", closed: null, clearance_mode: "direct", place: null, place_kind: null });
    expect(buildChange(draft("place", { onSection: false, place: "asn" }))).toEqual({ kind: "place", section: null, closed: null, clearance_mode: null, place: "asn", place_kind: "unmanned" });
    expect(buildChange(draft("days", { train: "t101", days: [] }))).toBe("Välj minst en dag.");
    expect(buildChange(draft("note", { train: "t101", text: " " }))).toEqual({ kind: "note", train: "t101", call: null, text: null });
  });

  it("says when the change will wait for a train that is out", () => {
    expect(busyTrains({ ...emptyDraft("cancel", now), train: "t101" }, pkg, now)).toEqual(["101"]);
    expect(busyTrains({ ...emptyDraft("cancel", now), train: "t102" }, pkg, now)).toEqual([]);
    expect(busyTrains({ ...emptyDraft("tracks", now), section: "s1" }, pkg, now)).toEqual(["101"]);
    expect(busyTrains({ ...emptyDraft("note", now), train: "t101" }, pkg, now)).toEqual([]);
  });

  it("tells Logg what was done", () => {
    const event = (kind: string, data: object) => ({ kind, data }) as unknown as DriftEvent;
    const offer = { place_name: "Lekby", outside: { name: "Lekby bangård" } };
    expect(describe(event("station.proposed", offer), pkg)).toBe("Lekby bangård föreslogs till nästa version för Lekby");
    expect(describe(event("change.made", { change: { kind: "cancel", train: "t9" }, train_number: "43", waiting: true }), pkg)).toBe("Driftändring: Inställt tåg 43, väntar på tåget");
    const copy = { kind: "extra", number: "90123", copy_of: "t101", departure: "18:20" };
    const made = (data: object) => describe(event("change.made", data), pkg);
    expect(made({ change: copy, copied_number: "41" })).toContain("Extratåg 90123, kopia av 41 kl. 18:20");
    expect(made({ change: copy })).toBe("Driftändring: Extratåg 90123, kopia kl. 18:20");
    expect(made({ change: { kind: "cancel", train: "t101" } })).not.toContain("101");
    const late = { kind: "times", train: "t101", minutes: 5 };
    expect(made({ change: late })).toBe("Driftändring: Tåg med okänt nummer: +5 min");
    expect(made({ change: late, train_number: "41" })).toBe("Driftändring: Tåg 41: +5 min");
    expect(describe(event("change.applied", { change_id: "c1", forced: true }))).toBe("Driftändringen gäller nu, tvingad igenom");
    expect(describe(event("change.dropped", { change_id: "c1" }))).toBe("Driftändringen släppt");
  });
});
