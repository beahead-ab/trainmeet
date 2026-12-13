import { afterEach, describe, expect, it, vi } from "vitest";
import { korplan, lokWith, me, offer } from "./testdata";

const mark = "X-TrainMeet-Assignment";
const first = me({ revision: 5 });
const other = me({ revision: 7, service: offer("2") });
const plan = korplan();
const answer = (body: unknown, key: string) => Response.json(body, { headers: { [mark]: key } });

afterEach(() => vi.unstubAllGlobals());

describe("A command belongs to one assignment", () => {
  it.each(["messages", "release", "checkin"] as const)("closes %s and clears old rows before the next plan arrives", async sheet => {
    const lok = lokWith({phase:"app", me:first, korplan:plan, sheet});
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/me")) return answer(other, "two");
      throw new Error("offline");
    });
    await lok.refresh();
    expect(lok.state.me?.service?.number).toBe("2");
    expect(lok.state.sheet).toBeNull();
    expect(lok.state.korplan).toBeNull();
  });

  it("closes Släpp even if the same duty was given out again", async () => {
    const lok = lokWith({phase:"app", me:{ ...first, assignment:"one" }, korplan:plan, sheet:"release"});
    vi.stubGlobal("fetch", async (url: string) => url.endsWith("/me")
      ? answer(me({ revision: 7 }), "again")
      : Response.json(plan)); // This response still belongs to the old assignment.
    await lok.refresh();
    expect(lok.state.me?.assignment).toBe("again");
    expect(lok.state.sheet).toBeNull();
    expect(lok.state.korplan).toBeNull();
  });

  it("leaves directly so there is no gap between release and leaving", async () => {
    const lok = lokWith({phase:"app", me:{...first, assignment:"one"}, korplan:plan});
    const writes: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get(mark)).toBe("one");
      writes.push(url.split("/").at(-1)!);
      return new Response(null, {status:204});
    });
    expect(await lok.release("leave")).toBe(true);
    expect(writes).toEqual(["leave"]);
  });

  it("uses the current assignment and refreshes on conflict without resending", async () => {
    const lok = lokWith({ phase:"app" });
    const sent: (string | null)[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init.method === "POST") {
        sent.push(new Headers(init.headers).get(mark));
        return Response.json({detail:"Tilldelningen ändrades"}, {status:409, headers:{"X-Reason":"stale_revision"}});
      }
      if (url.endsWith("/me")) return sent.length ? answer(other,"two") : answer(first,"one");
      return Response.json(plan);
    });
    await lok.refresh();
    lok.open("messages");
    expect(await lok.send("needs_help")).toBe(false);
    expect(sent).toEqual(["one"]);
    expect(lok.state.me?.service?.number).toBe("2");
    expect(lok.state.sent).toBeNull();
    expect(lok.state.sheet).toBeNull();
  });

  it("drops a late reply to Släpp, including the follow-up Paus", async () => {
    const lok = lokWith({ phase:"app", me:first, korplan:plan });
    let reply!: (r: Response) => void;
    const pending = new Promise<Response>(accept => { reply = accept; });
    const writes: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init.method === "POST") {
        writes.push(url.split("/").at(-1)!);
        return pending;
      }
      return url.endsWith("/me") ? answer(other, "two") : Response.json(plan);
    });
    const released = lok.release("pause");
    await lok.refresh();
    reply(answer(me({ service:null, revision:6 }), "vacant"));
    await released;
    expect(writes).toEqual(["release"]);
    expect(lok.state.me?.service?.number).toBe("2");
    expect(lok.state.busy).toBe(false);
  });
});
