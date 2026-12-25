import { describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { atStation, stationPdf } from "./stationPdf";
import { api, Problem, type DriftEvent, type Now, type Refusal } from "./api";
import { canUndo, entries, exportText, readLog, selectEntries } from "./logEntries";

const now = {
  meet_id: "m", jump: { seq: 3 },
  places: [{ place: "oby", name: "Östby" }], legs: [{ train: "a", train_number: "116" }],
} as unknown as Now;
const event = (seq: number, kind: string) => ({
  seq, kind, meet_id: "m", train: "a", place: "oby", actor: { kind: "dispatcher" }, data: {},
  model_time: seq === 3 ? "06:00" : "15:00", wall_time: "2026-12-12T10:00:0" + seq + "Z",
}) as unknown as DriftEvent;
const refusal = {
  model_time: "15:00", wall_time: "2026-12-12T10:00:02Z", place: "oby",
  what: "Avgång", reason: "no_clearance", message: "Vänta på klarering.", client_id: "box1",
} as Refusal;

describe("Logg (TRAFIK-07, TRAFIK-20)", () => {
  it("finds a denied station command by its Swedish name and its original action, without inventing a train", () => {
    const denied = { ...refusal, what: "train.departed" };
    const rows = entries({ events: [event(1, "train.departed")], refusals: [denied] }, now, [], null);
    const { counts, selected } = selectEntries(rows, "Östby AVGÅNG", "refused");
    expect(counts).toMatchObject({ all: 2, train: 1, refused: 1 });
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ label: "Avvisat", detail: "Avgång: Vänta på klarering.", train: "", refusal: denied });
    expect(selectEntries(rows, "train.departed no_clearance", "all").selected).toEqual(selected);
    expect(JSON.parse(exportText(selected, "json", now, [], null))).toEqual([denied]);
    for (const list of [rows, selected]) expect(exportText(list, "csv", now, [], null)).toContain("train.departed");
  });

  it("distinguishes station actions from button presses, older wording and unknown commands", () => {
    const commands = ["clearance.request", "train.track.change", "knapp 4", "Avgång", "future.unknown", "constructor"];
    const rows = entries({ events: [], refusals: commands.map(what => ({ ...refusal, what })) }, now, [], null);
    expect(rows.map(r => r.detail.split(":")[0])).toEqual(["Begäran om klarering", "Spårbyte", ...commands.slice(2)]);
  });

  it.each([null, "101"])("matches both full and train-filtered logs to Nu (%s)", async train => {
    const marker = new Headers({ "X-TrainMeet-Run": "second" });
    vi.spyOn(api, "log").mockImplementation(async (_place, _number, identify) => {
      identify?.(marker);
      return [event(1, "meet.started")];
    });
    vi.spyOn(api, "refusals").mockImplementation(async identify => {
      identify?.(marker);
      return [];
    });
    try {
      await expect(readLog(null, train, undefined, "first")).rejects.toMatchObject({ status: 409 });
      expect((await readLog(null, train, undefined, "second")).run).toBe("second");
    } finally { vi.restoreAllMocks(); }
  });

  it("clears access even when the network fails on the other request first", async () => {
    vi.spyOn(api, "log").mockRejectedValue(new Problem("Avbrott", 0));
    vi.spyOn(api, "refusals").mockImplementation(async () => {
      await Promise.resolve();
      throw new Problem("Nekad", 403);
    });
    try { await expect(readLog(null, null)).rejects.toMatchObject({ status: 403 }); }
    finally { vi.restoreAllMocks(); }
  });

  it("only appends a confirmed continuation of this run and handles older hubs", async () => {
    let run = "same", after = "1";
    const first = event(1, "clock.started");
    const second = event(2, "clock.jump");
    const previous = { run, events: [first], eventCursor: "1", refusals: [refusal] };
    vi.spyOn(api, "log").mockImplementation(async (_place, _number, identify) => {
      const headers = new Headers({ "X-TrainMeet-Run": run });
      if (after) {
        headers.set("X-TrainMeet-Cursor", "2");
        headers.set("X-TrainMeet-After", after);
      }
      identify?.(headers);
      return [second];
    });
    vi.spyOn(api, "refusals").mockImplementation(async identify => {
      identify?.(new Headers({ "X-TrainMeet-Run": run }));
      return [refusal];
    });
    try {
      const next = await readLog(null, "41", previous);
      expect(next.events).toEqual([second, first]);
      expect(next.refusals).toEqual([]);
      expect(previous.events).toEqual([first]);
      run = "other";
      await expect(readLog(null, "41", previous)).rejects.toMatchObject({ status: 409 });
      run = "same";
      after = "wrong";
      await expect(readLog(null, "41", previous)).rejects.toMatchObject({ status: 409 });
      after = "";
      expect((await readLog(null, "41", previous)).events).toEqual([second]);
    } finally { vi.restoreAllMocks(); }
  });

  it("preserves sequence across jumps and keeps unknown seconds distinct from zero", () => {
    const events = [{ ...event(3, "clock.started"), model_second: 4 }, { ...event(2, "clock.started"), model_second: 0 }, event(1, "clock.started")];
    const refusals = [{ ...refusal, model_second: 9 }, refusal];
    const rows = entries({ events, refusals }, now, [], null);
    expect(selectEntries(rows, "15:00:00", "all").selected.map(r => r.event?.seq)).toEqual([2]);
    expect(selectEntries(rows, "15:00:09", "refused").selected).toHaveLength(1);
    expect(exportText(rows, "csv", now, [], null)).toContain(";06:00:04;");
    expect(exportText(rows.filter(r => r.refusal), "csv", now, [], null)).toContain("15:00:09;");
    expect(exportText(rows.filter(r => r.event), "csv", now, [], null)).toMatch(/;15:00;[\s\S]*;15:00:00;[\s\S]*;06:00:04;/);
    expect(JSON.parse(exportText(rows, "json", now, [], null)).filter((r: DriftEvent) => r.seq)).toEqual([...events].reverse());
  });

  it("counts the matches across categories and recomputes when a new reminder arrives", () => {
    const numbered = (seq: number, kind: string) => ({ ...event(seq, kind), data: { train_number: "116" } });
    const events = ["clearance.requested", "train.arrived", "change.dropped", "client.approved", "clock.started", "version.switched"]
      .map((kind, i) => numbered(9 - i, kind));
    const list = () => entries({ events, refusals: [refusal] }, now, [], null);
    expect(selectEntries(list(), "", "all").counts).toEqual({ all: 7, clearance: 1, train: 1, change: 1, client: 1, clock: 1, version: 1, refused: 1 });
    events.unshift(numbered(10, "clearance.reminded"));
    const result = selectEntries(list(), " öSTbY   116 ", "clearance");
    expect(result.counts).toMatchObject({ all: 7, clearance: 2, refused: 0 });
    expect(result.selected.map((r) => r.event?.seq)).toEqual([10, 9]);
    expect(selectEntries(list(), "VÄNTA", "refused").selected[0]?.refusal).toBe(refusal);
    expect(selectEntries(list(), "ankomst 116", "train").selected).toHaveLength(1);
  });

  it("shows and exports the train a refused command named, and a dash when it is not known (#372)", () => {
    const named = { ...refusal, train_number: "9715" };
    const rows = entries({ events: [event(1, "train.departed")], refusals: [named, refusal] }, now, [], null);
    expect(rows.filter(r => r.refusal).map(r => r.train)).toEqual(["9715", ""]);
    expect(selectEntries(rows, "9715", "all").selected.map(r => r.refusal)).toEqual([named]);
    const alone = exportText(rows.filter(r => r.refusal), "csv", now, [], null).split("\r\n");
    expect(alone[0]).toContain("Tid;Vad;Svar;Tåg;Driftplats;");
    expect(alone[1]).toContain(";;Östby;");
    expect(alone[2]).toContain(";9715;Östby;");
    expect(exportText(rows, "csv", now, [], null)).toContain(";;9715;Östby;box1;");
  });

  it("lets Drift decide both ends of a leg and never guesses a train for a refusal", async () => {
    const arrival = event(1, "train.arrived");
    const named = { ...refusal, train_number: "9715" };
    const marker = new Headers({ "X-TrainMeet-Run": "one" });
    const log = vi.spyOn(api, "log").mockImplementation(async (_place, _train, identify) => {
      identify?.(marker);
      return [arrival, event(2, "route.state")];
    });
    const refused = vi.spyOn(api, "refusals").mockImplementation(async (identify) => {
      identify?.(marker);
      return [refusal, named];
    });
    try {
      expect(await readLog("other", "a")).toEqual({ run: "one", events: [arrival], refusals: [] });
      expect(log).toHaveBeenCalledWith("other", "a", expect.any(Function), undefined);
      // Two trains at one place: only the refusal that names the train follows its filter.
      expect((await readLog("oby", "9715")).refusals).toEqual([named]);
      expect((await readLog("oby", "41")).refusals).toEqual([]);
      expect((await readLog("other", null)).refusals).toEqual([]);
      expect((await readLog("oby", null)).refusals).toEqual([refusal, named]);
      log.mockImplementation(async (_place, _train, identify) => {
        identify?.(new Headers({ "X-TrainMeet-Run": "two" }));
        return [];
      });
      await expect(readLog("oby", null)).rejects.toMatchObject({ status: 409 });
      refused.mockResolvedValue([]);
      await expect(readLog(null, null)).rejects.toMatchObject({ status: 409 });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("merges by wall clock, keeps the sequence across jumps and exports oldest first", () => {
    const jump = event(3, "clock.jump");
    const first = event(1, "meet.started");
    const rows = entries({ events: [jump, first], refusals: [refusal] }, now, [], null);
    expect(rows.map((r) => r.group)).toEqual(["clock", "refused", "version"]);
    expect(rows[0]?.wall).toMatch(/^\d\d:\d\d:\d\d$/);
    expect(JSON.parse(exportText(rows, "json", now, [], null))).toEqual([first, refusal, jump]);
    const csv = exportText(rows, "csv", now, [], null).split("\r\n");
    expect(csv[1]).toContain("Träffen startade");
    expect(csv[2]).toContain("Vänta på klarering");
    expect(csv[3]).toContain("Tidshopp");
    expect(rows[0]?.event).toBe(jump);
  });

  it("offers only the latest reversible jump, on the hub that leads the same meet", () => {
    const jump = event(3, "clock.jump");
    expect(canUndo(now, jump)).toBe(true);
    expect(canUndo(now, event(2, "clock.jump"))).toBe(false);
    expect(canUndo(now, event(3, "version.switched"))).toBe(false);
    for (const change of [{ leader: {} }, { external_clock: {} }, { locked: "jump" }, { meet_id: "other" }, { jump: null }]) {
      expect(canUndo({ ...now, ...change } as Now, jump)).toBe(false);
    }
  });
});

describe("Logg per driftplats", () => {
  it("keeps the other end of the leg and unlocated commands out of a multi-page PDF", async () => {
    const events = Array.from({ length: 85 }, (_, i) => event(85 - i, "train.arrived"));
    const other = { ...event(86, "train.departed"), place: "other" };
    const rows = entries({ events: [other, ...events], refusals: [refusal, { ...refusal, place: null }] }, now, [], null);
    const local = atStation(rows, "oby");
    expect(local).toHaveLength(86);
    expect(local.every((r) => (r.event ?? r.refusal).place === "oby")).toBe(true);
    const bytes = await stationPdf(rows, "oby", "Östby", "Årets träff");
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getTitle()).toContain("Östby · Årets träff");
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    await expect(stationPdf(rows, "absent", "Okänd", "Träff")).rejects.toThrow("Inga egna händelser");
  });
});

describe("Historiska sträckor och spår (#373)", () => {
  it("uses the same names and numbers for search, display and CSV after a version switch", () => {
    const leg_at_event = { from_place: "vby", to_place: "oby", departure: "Västby", arrival: "Mellby", train_number: "41", section: "s1", label: "B", ends_here: true };
    const events = [
      { ...event(3, "train.set_aside"), version: 1, data: { leg_at_event, track: "5b" } },
      { ...event(2, "train.arrived"), version: 1, data: { leg_at_event, track: "3" } },
      { ...event(1, "clearance.reminded"), version: 1, data: { leg_at_event, count: 2, interval_seconds: 191 } },
    ];
    const next = { ...now, version: 2 };
    const rows = entries({ events, refusals: [] }, next, [], null);
    expect(rows.map((row) => row.train)).toEqual(["41", "41", "41"]);
    expect(rows.every((row) => row.place === "Mellby")).toBe(true);
    expect(selectEntries(rows, "Mellby 41 Västby", "clearance").selected[0]?.detail)
      .toBe("Påminnelse 2 efter 3 min 11 s utan svar. Västby → Mellby, sträcka B.");
    expect(rows[1]?.detail).toContain("Ankomst spår 3. Västby → Mellby, sträcka B. Tåget slutar här.");
    expect(rows[0]?.detail).toContain("spår 5b");
    const csv = exportText(rows, "csv", next, [], null);
    for (const row of rows) expect(csv).toContain(row.detail);
    expect(csv).not.toContain("Östby");
    expect(JSON.parse(exportText(rows, "json", next, [], null))[0].data.leg_at_event).toEqual(leg_at_event);
  });

  it("does not guess an old station or track from the current timetable", () => {
    const old = { ...event(1, "train.set_aside"), version: 1 };
    const rows = entries({ events: [old], refusals: [] }, { ...now, version: 2 }, [], null);
    expect(rows[0]).toMatchObject({ train: "", place: "oby", detail: "Undanställd" });
  });
});
