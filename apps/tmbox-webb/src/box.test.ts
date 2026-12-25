import { afterEach, describe, expect, it, vi } from "vitest";
import type { Frame } from "./api";
import { fetchFrame, follow, logIn, parseEvents, sendKeys, type KeyPress } from "./api";
import { columnsOf, displayLines, guardNewView, KeyReply, keyFor, labels, press, shownLines } from "./box";

const frame = (change: Partial<Frame> = {}): Frame =>
  ({
    profile: "terminal16",
    device_id: "box-1",
    station: "Norrby",
    station_code: "Nb",
    rows: 2,
    cols: 16,
    lines: ["Norrby          ", "A:Begär  C:Kö   "],
    lcd: {},
    attention: { epoch: "e1", seq: 1, kind: null },
    view_token: "v1",
    revision: 1,
    view_revision: 1,
    input_guard_ms: 500,
    language: "sv",
    keys: { A: { label: "Begär", short: "Begär", acts: true }, C: { label: "Kö", short: "Kö", acts: false } },
    entry: { context: "train", max_length: 5, lines: ["Tåg:            ", "#:OK   *:Avbryt "], lcd: {}, row: 0, column: 5, commit: "#", cancel: "*", erase: "B", shortcut: "A", labels: { "#": "OK", "*": "Avbryt" } },
    ...change,
  }) as Frame;

describe("replies to this box (BOXWEB-05)", () => {
  const session = { client_id: "box-1", session_key: "test", name: "Box 1" };
  const key: KeyPress = { command_id: "k1", view_token: "v1", key: "A", boot: null, train_number: null, entry_context: null };
  const ack = { command_id: "k1", status: "accepted", message: "", frame: frame() };
  afterEach(() => { vi.unstubAllGlobals(); });

  it("requires a matching command, a known outcome and a picture for this box", async () => {
    for (const change of [
      { command_id: "other" }, { status: "unknown" }, { frame: null }, { frame: frame({ device_id: "box-2" }) },
      { frame: frame({ lines: [] }) }, { frame: frame({ revision: -1 }) }, { frame: { ...frame(), entry: null } },
      { frame: frame({ view_token: "" }) }, { frame: { ...frame(), keys: { "#": null } } },
    ]) {
      const request = vi.fn().mockResolvedValue(Response.json({ ...ack, ...change }));
      vi.stubGlobal("fetch", request);
      expect(await sendKeys(session, key)).toBe("unconfirmed");
      expect(request).toHaveBeenCalledTimes(1);
    }
    for (const status of ["accepted", "duplicate", "rejected"]) {
      const answer = { ...ack, status, message: status === "rejected" ? "Läget ändrades" : "" };
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(answer)));
      expect(await sendKeys(session, key)).toEqual({ ack: answer });
    }
  });

  it("preserves a denial but never promises that a lost reply will be retried", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ detail: "Gränsen är nådd." }, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockResolvedValueOnce(new Response('{"status":'))
      .mockRejectedValueOnce(new Error("timeout"));
    vi.stubGlobal("fetch", request);
    expect(await sendKeys(session, key)).toEqual({ problem: "Gränsen är nådd." });
    expect(await sendKeys(session, key)).toBe("gone");
    for (let i = 0; i < 3; i++) expect(await sendKeys(session, key)).toBe("unconfirmed");
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("distinguishes a refused login from an interrupted registration without retry", async () => {
    const login = { name: "Åsen", code: "000042", display: null };
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ detail: "Fel kod." }, { status: 404 }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockResolvedValueOnce(new Response('{"client_id":', { status: 201 }))
      .mockResolvedValueOnce(Response.json({ ...session, session_key: " " }, { status: 201 }))
      .mockResolvedValueOnce(Response.json(session, { status: 201 }))
      .mockResolvedValueOnce(Response.json(session, { status: 201 }));
    vi.stubGlobal("fetch", request);
    expect(await logIn(login)).toEqual({ problem: "Fel kod." });
    for (let i = 0; i < 4; i++) expect(await logIn(login)).toHaveProperty("unconfirmed", true);
    const expired = new AbortController();
    expired.abort();
    expect(await logIn(login, expired.signal)).toHaveProperty("unconfirmed", true);
    expect(await logIn(login)).toEqual({ session });
    expect(request).toHaveBeenCalledTimes(7);
  });

  it("ignores a broken picture and reads the next usable event", async () => {
    const events = [null, frame({ device_id: "box-2" }), frame()].map(picture => "event: frame\ndata: " + JSON.stringify(picture) + "\n\n");
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ session_key: "test" }))
      .mockResolvedValueOnce(new Response('{"device_id":'))
      .mockResolvedValueOnce(Response.json(frame({ device_id: "box-2" })))
      .mockResolvedValueOnce(new Response(events.join(""))));
    expect(await logIn({ name: session.name, code: "123456", display: null })).toHaveProperty("problem");
    expect(await fetchFrame(session)).toBeNull();
    expect(await fetchFrame(session)).toBeNull();
    const show = vi.fn();
    expect(await follow(session, new AbortController().signal, show)).toBe("ended");
    expect(show).toHaveBeenCalledExactlyOnceWith(frame());
  });
});

describe("terminal16 reply timing (H15, BOXWEB-07)", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("keeps one key in flight, waits 1.5 seconds and shows a lost reply for three seconds", () => {
    vi.useFakeTimers();
    const draw = vi.fn();
    const answer = new KeyReply(draw);
    answer.begin("k1", false);
    expect(answer.permits({ entry: null, send: { key: "A" } })).toBe(false);
    expect(answer.permits({ entry: "1" })).toBe(false);
    vi.advanceTimersByTime(1499);
    expect(draw).not.toHaveBeenCalledWith("waiting");
    vi.advanceTimersByTime(1);
    expect(draw).toHaveBeenLastCalledWith("waiting");
    expect(answer.finish("earlier", false)).toBe(false);
    expect(answer.permits({ entry: null, send: { key: "A" } })).toBe(false);
    expect(answer.finish("k1", true)).toBe(true);
    vi.advanceTimersByTime(2999);
    expect(draw).toHaveBeenLastCalledWith("missing");
    vi.advanceTimersByTime(1);
    expect(draw).toHaveBeenLastCalledWith(null);
    expect(answer.permits({ entry: null, send: { key: "A" } })).toBe(true);
  });

  it("never overwrites a new station, a later command or a fast answer", () => {
    vi.useFakeTimers();
    const draw = vi.fn();
    const answer = new KeyReply(draw);
    answer.begin("one", false);
    answer.finish("one", false);
    vi.advanceTimersByTime(2000);
    expect(draw).not.toHaveBeenCalledWith("waiting");
    answer.begin("two", false);
    answer.finish("two", true);
    answer.begin("three", true);
    expect(answer.permits({ entry: "4" })).toBe(true);
    expect(answer.permits({ entry: null, send: { key: "D" } })).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(draw).toHaveBeenLastCalledWith("waiting");
    answer.clear();
    expect(answer.finish("three", true)).toBe(false);
    expect(draw).toHaveBeenLastCalledWith(null);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("only replaces the last LCD line and restores the actual picture", () => {
    for (const [language, wait, no] of [
      ["sv", "VÄNTAR PÅ SVAR", "INGET SVAR"], ["en", "AWAITING REPLY", "NO REPLY"],
      ["da", "AFVENTER SVAR", "INTET SVAR"], ["nb", "VENTER PÅ SVAR", "INGEN SVAR"],
      ["de", "WARTE AUF ANTW.", "KEINE ANTWORT"], ["other", "VÄNTAR PÅ SVAR", "INGET SVAR"],
    ] as const) {
      for (const cols of [16, 20] as const) {
        const rows = cols === 16 ? 2 : 4;
        const lines = Array.from({ length: rows }, (_, index) => String(index).padEnd(cols));
        const input = frame({ language, rows, cols, lines: [...lines] });
        expect(displayLines(input, null, "waiting")).toEqual([...lines.slice(0, -1), wait.padEnd(cols)]);
        expect(displayLines(input, null, "missing")).toEqual([...lines.slice(0, -1), no.padEnd(cols)]);
        expect(displayLines(input, null, null)).toEqual(lines);
      }
    }
  });

  it("guards a key that lacks the old navigation flag", () => {
    const old = { ...frame(), keys: { "#": { label: "Ge klart" } } } as unknown as Frame;
    expect(press(old, null, "#", 499).send).toBeUndefined();
    expect(press(old, null, "#", 500).send).toEqual({ key: "#" });
  });
});

describe("the box's keys (BOXWEB-03)", () => {
  it("only keeps the guard's start for an identical view with a later revision", () => {
    const first = frame();
    const later = frame({revision:2, view_token:"v2"});
    expect(guardNewView(null, first)).toBe(true);
    expect(guardNewView(first, later)).toBe(false);
    expect(guardNewView(later, first)).toBe(true);
    expect(guardNewView({ ...first, web_time: "05:33:20" }, { ...later, web_time: "05:33:21" })).toBe(false);
    for (const change of [
      { web: { side: "left" } }, { requests: { count: 1 } }, { view_revision: 2 }, { device_id: "other" }, { language: "de" },
      { lines: ["Tåg 201"] }, { keys: {} }, { status: "Tåg på väg" },
      { entry: { ...later.entry, context:"new" } },
      { attention: { ...later.attention, seq: 2 } }, { attention: { ...later.attention, epoch:"e2" } },
    ]) expect(guardNewView(first, { ...later, ...change })).toBe(true);
    expect(press(first, null, "A", 499).send).toBeUndefined();
    expect(press(first, null, "A", 500).send).toEqual({key:"A"});
  });

  it("counts a letter with its ring as one LCD cell when entering the number", () => {
    for (const [rows, cols] of [[2, 16], [4, 20]] as const) {
      const first = "TÅG: _____  →".padEnd(cols);
      const rest = Array<string>(rows - 1).fill("ÅÄÖ åäö ←".padEnd(cols));
      const lines = [first, ...rest].map(line => line.normalize("NFD"));
      const input = frame({ rows, cols, entry: { ...frame().entry!, lines } });
      expect(shownLines(input, "413")).toEqual(["TÅG: 413__  →".padEnd(cols), ...rest]);
      expect(columnsOf(shownLines(input, "413"))).toBe(cols);
      expect(lines[0]).toBe(first.normalize("NFD"));
    }
  });

  it("keeps the typed train number until #, and sends it with the entry's context", () => {
    let entry: string | null = null;
    for (const key of ["4", "7", "1"] as const) entry = press(frame(), entry, key, 9999).entry;
    expect(entry).toBe("471");
    expect(shownLines(frame(), entry)[0]).toBe("Tåg: 471__      ");
    expect(press(frame(), entry, "B", 9999).entry).toBe("47");
    expect(press(frame(), entry, "*", 9999)).toEqual({ entry: null });
    expect(press(frame(), entry, "#", 9999)).toEqual({ entry: null, send: { key: "#", train_number: "471", entry_context: "train" } });
    expect(press(frame(), "", "#", 9999)).toEqual({ entry: null });
    expect(press(frame(), "12345", "6", 9999).entry).toBe("12345"); // at most max_length
  });

  it("sends a key that does something, and waits a moment after a new picture", () => {
    expect(press(frame(), null, "A", 9999).send).toEqual({ key: "A" });
    expect(press(frame(), null, "A", 100).send).toBeUndefined(); // input_guard_ms
    expect(press(frame(), null, "1", 9999)).toEqual({ entry: "1" }); // a digit always types the number
    expect(press(frame(), null, "C", 100).send).toEqual({ key: "C" }); // does not change the traffic
    expect(press(frame(), null, "D", 9999).send).toBeUndefined(); // does nothing now
    expect(press(frame({ waiting: true }), null, "A", 9999)).toEqual({ entry: null });
  });

  it("names what the keys do, and maps the keyboard to the keypad", () => {
    expect(labels(frame(), null)).toEqual({ A: "Begär", C: "Kö" });
    expect(labels(frame(), "4")).toEqual({ "#": "OK", "*": "Avbryt" });
    expect(labels(frame({ waiting: true }), null)).toEqual({});
    expect([keyFor("Enter"), keyFor("Backspace"), keyFor("Escape"), keyFor("a"), keyFor("x")]).toEqual(["#", "B", "*", "A", null]);
  });

  it("draws 16 cells, or as many as a 20×4 box announced", () => {
    expect(columnsOf(frame().lines)).toBe(16);
    expect(columnsOf(["Norrby              ", "", "", ""])).toBe(20);
  });

  it("reads the hub's events from the stream, also when a chunk is cut in two", () => {
    const first = parseEvents('event: frame\ndata: {"a":1}\n\nevent: fr');
    expect(first.events).toEqual([{ event: "frame", data: '{"a":1}' }]);
    const second = parseEvents(first.rest + "ame\ndata: {}\n\n: vänta\n\nevent: gone\ndata: {}\n\n");
    expect(second.events.map((e) => e.event)).toEqual(["frame", "message", "gone"]);
  });
});
