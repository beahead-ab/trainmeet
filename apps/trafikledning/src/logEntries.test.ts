import { describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { atStation, stationPdf } from "./stationPdf";
import { api, type DriftEvent, type Now, type Refusal } from "./api";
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
  it("counts the matches across categories and recomputes when a new reminder arrives", () => {
    const events = ["clearance.requested", "train.arrived", "change.dropped", "client.approved", "clock.started", "version.switched"]
      .map((kind, i) => event(9 - i, kind));
    const list = () => entries({ events, refusals: [refusal] }, now, [], null);
    expect(selectEntries(list(), "", "all").counts).toEqual({ all: 7, clearance: 1, train: 1, change: 1, client: 1, clock: 1, version: 1, refused: 1 });
    events.unshift(event(10, "clearance.reminded"));
    const result = selectEntries(list(), " öSTbY   116 ", "clearance");
    expect(result.counts).toMatchObject({ all: 7, clearance: 2, refused: 0 });
    expect(result.selected.map((r) => r.event?.seq)).toEqual([10, 9]);
    expect(selectEntries(list(), "VÄNTA", "refused").selected[0]?.refusal).toBe(refusal);
    expect(selectEntries(list(), "ankomst 116", "train").selected).toHaveLength(1);
  });

  it("lets Drift decide both ends of a leg and never guesses a train for a refusal", async () => {
    const arrival = event(1, "train.arrived");
    const marker = new Headers({ "X-TrainMeet-Run": "one" });
    const log = vi.spyOn(api, "log").mockImplementation(async (_place, _train, identify) => {
      identify?.(marker);
      return [arrival, event(2, "route.state")];
    });
    const refused = vi.spyOn(api, "refusals").mockImplementation(async (identify) => {
      identify?.(marker);
      return [refusal];
    });
    try {
      expect(await readLog("other", "a")).toEqual({ run: "one", events: [arrival], refusals: [] });
      expect(log).toHaveBeenCalledWith("other", "a", expect.any(Function));
      expect(refused).not.toHaveBeenCalled();
      expect((await readLog("other", null)).refusals).toEqual([]);
      expect((await readLog("oby", null)).refusals).toEqual([refusal]);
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
