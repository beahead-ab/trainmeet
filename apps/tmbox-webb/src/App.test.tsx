import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Frame } from "./api";
import { BoxPage, onProvbanan, SessionFrames, type BoxPageProps, type FrameVisit } from "./App";

const session = { client_id: "c1", session_key: "k".repeat(40), name: "Box 12" };
const frame = { station: "Norrby", lines: ["Norrby          ", "1:Begär         "], keys: { "1": { label: "Begär", short: "Begär", acts: true } }, view_token: "v1", revision: 1, view_revision: 1, attention: { epoch: "e", seq: 1, kind: null }, entry: { context: "e:nby", lines: [], labels: {} }, status: "Ingen klarering", requests: { label: "1 begäran väntar", count: 1 } } as unknown as Frame;

const frameAt = (context: string, revision: number, viewRevision: number, text: string) => ({
  ...frame,
  lines: [text.padEnd(16), frame.lines[1]],
  revision,
  view_revision: viewRevision,
  entry: { ...frame.entry, context },
}) as Frame;

const render = (change: Partial<BoxPageProps> = {}) =>
  renderToStaticMarkup(<BoxPage provbanan={false} hubName="Testhubben" session={null} frame={null} entry={null} message="" loginError="" code="" {...change} />);

describe("TMBox web (BOXWEB-01, BOXWEB-10)", () => {
  it("says where the code comes from: Anslut on /box, Boxar on /provbanan/box", () => {
    const meet = render();
    expect(meet).toContain('<a href="/">← Hubben</a>');
    expect(meet).toContain("under Anslut");
    expect(meet).toContain('pattern="[0-9]{6}"');
    const trial = render({ provbanan: true, code: "123456" });
    expect(trial).toContain('<a href="/provbanan">← Provbanan</a>');
    expect(trial).toContain("under Boxar");
    expect(trial).toContain('value="123456"');
    expect(onProvbanan("/provbanan/box")).toBe(true);
    expect(onProvbanan("/box")).toBe(false);
  });

  it("keeps a newer SSE frame over delayed HTTP and expires every answer on rejoin", async () => {
    const sessions = new SessionFrames();
    const first = sessions.begin();
    let answerHttp!: (value: Frame) => void;
    const delayedHttp = new Promise<Frame>((resolve) => {
      answerHttp = resolve;
    });
    let shown = "";
    const show = (visit: FrameVisit, next: Frame) => {
      if (visit.accept(next)) shown = next.lines[0]?.trim() ?? "";
    };
    const httpDone = delayedHttp.then((next) => show(first, next));

    show(first, frameAt("e:nby", 12, 2, "NY SSE REV 12"));
    answerHttp(frameAt("e:nby", 10, 0, "GAMMAL REV 10"));
    await httpDone;
    expect(shown).toBe("NY SSE REV 12");
    expect(first.accept(frameAt("e:nby", 12, 1, "GAMMAL ACK"))).toBe(false);

    const second = sessions.begin();
    expect(first.current()).toBe(false);
    expect(second.accept(frameAt("e:nby", 1, 0, "NY SESSION"))).toBe(true);
    expect(first.accept(frameAt("e:nby", 99, 0, "SEN GAMMAL"))).toBe(false);
    let left = false;
    if (first.current()) left = true;
    expect(left).toBe(false);
    second.cancel();
    expect(second.current()).toBe(false);
  });

  it("uses the entry context for legacy pictures without a box identity", () => {
    const visit = new SessionFrames().begin();
    expect(visit.accept(frameAt("e:nby", 12, 2, "NORRBY"))).toBe(true);
    expect(visit.accept(frameAt("e:nby", 11, 9, "GAMMAL"))).toBe(false);
    expect(visit.accept(frameAt("e:asn", 1, 0, "ÅSEN"))).toBe(true);
  });

  it("drops delayed answers after a place change but accepts a new run", () => {
    const visit = new SessionFrames().begin();
    const place = (id: string, rev: number, view: number, epoch = "a") => ({
      ...frameAt(epoch + ":" + id, rev, view, id), device_id: "box1",
      attention: { ...frame.attention, epoch },
    });
    expect(visit.accept(place("nby", 10, 1))).toBe(true);
    expect(visit.accept(place("asn", 11, 3))).toBe(true);
    expect(visit.accept(place("nby", 10, 2))).toBe(false);
    expect(visit.accept(place("nby", 11, 2))).toBe(false);
    expect(visit.accept(place("nby", 11, 4))).toBe(true);
    expect(visit.accept(place("asn", 0, 0, "b"))).toBe(true);
  });

  it("never carries timetable data into a waiting tab or infers missing data on older hubs", () => {
    const web = { side: "right", running: false, speed: 4, upcoming: [
      { kind: "arrival", time: "07:45", number: "4525", other: "Väster", track: null },
    ] };
    const assigned = { ...frame, web_time: "07:44:00", web };
    const html = render({ session, frame: assigned });
    expect(html).toContain("höger sida");
    expect(html).toContain("från Väster");
    expect(html).toContain("Paus");
    expect(html).not.toContain("spår null");
    for (const hidden of [frame, { ...assigned, waiting: true }, { ...assigned, web: { ...web, upcoming: [null] } }]) {
      expect(render({ session, frame: hidden })).not.toMatch(/4525|07:44:00|boxtabell/);
    }
  });

  it("waits as bild web-vantar: the name to show, the box's own display and the three steps, but no keys", () => {
    const waiting = { ...frame, station: "Box 12", lines: ["KOPPLA BOXEN    ", "Box 12          "], keys: {}, waiting: true, status: "Box 12 väntar på att trafikledningen tilldelar en driftplats.", requests: undefined } as unknown as Frame;
    const html = render({ session, frame: waiting });
    expect(html).toContain("Väntar på station");
    expect(html).toContain('<strong id="box-name">Box 12</strong>');
    expect(html).toContain("Testhubben · i webbläsaren");
    expect(html).toContain('aria-label="KOPPLA BOXEN    . Box 12          "');
    expect(html).toContain("Anslut din TMBox i tre steg");
    expect(html).not.toContain('id="keypad"');
    expect(html).toContain("Koppla från");
    expect(render({ session, frame: waiting, stale: true })).toContain("Hubben svarar inte");
    // The run on Provbanan has no trafikledning: the places are given on its own page.
    expect(render({ provbanan: true, session, frame: waiting })).toContain("under Boxar på Provbanan");
    // The steps are gone once the box has its place.
    expect(render({ session, frame })).not.toContain("tre steg");
  });

  it("shows the same head and steps before the box is connected", () => {
    const html = render();
    expect(html).toContain("TMBox web");
    expect(html).toContain("Testhubben · i webbläsaren");
    expect(html).toContain("Anslut din TMBox i tre steg");
    expect(html).not.toContain("Väntar på station");
  });

  it("keeps every LCD cell including trailing spaces and the arrows (BOXWEB-13)", () => {
    for (const [rows, cols] of [[2, 16], [4, 20]] as const) {
      const lines = [" Ån → 34", "56 ← Öa", "Ää ö", "B: Åter"].slice(0, rows).map(text => text.padEnd(cols));
      const picture = { ...frame, rows, cols, lines: lines.map(text => text.normalize("NFD")) };
      const html = render({ session, frame: picture });
      const cells = [...html.matchAll(/<span class="lcd-cell"[^>]*>([^<]*)<\/span>/g)].map(cell => cell[1]);
      expect(cells).toEqual([...lines.join("")]);
      expect((html.match(/class="lcd-row"/g) ?? []).length).toBe(rows);
    }
  });

  it("is built as the old web box: tmbox-case > lcd-frame > lcd, and 16 keys with A–D as function keys", () => {
    const html = render({ session, frame });
    expect(html).toContain('<div class="tmbox-case"><div class="lcd-frame"><div id="lcd" class="lcd" role="img"');
    expect((html.match(/class="lcd-row"/g) ?? []).length).toBe(2);
    expect((html.match(/class="lcd-cell"/g) ?? []).length).toBe(32);
    expect((html.match(/class="key( function)?"/g) ?? []).length).toBe(16);
    expect((html.match(/class="key function"/g) ?? []).length).toBe(4);
    expect(html).toContain('aria-label="1 · Begär"');
    expect(html).toContain("Box 12 · Norrby");
    expect(html).toContain("Ingen klarering");
    expect(html).toContain('class="boxko vantar"');
  });
});
