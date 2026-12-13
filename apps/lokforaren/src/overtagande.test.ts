import { afterEach, expect, it, vi } from "vitest";
import { lokWith, me, offer, services } from "./testdata";

afterEach(() => vi.unstubAllGlobals());

it.each(["services", "presence"])("does not restore a released train from an older %s response", async source => {
  const lok = lokWith({me:me({service:null})});
  let answer!: (response: Response) => void;
  const slow = new Promise<Response>(accept => { answer = accept; });
  let reads = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/list")) return Response.json([]);
    if (!reads++) return slow;
    return Response.json({ ...services([offer("1", {taken:true})]), revision:12 });
  });
  const delayed = source === "services" ? lok.loadServices() : lok.loadPresence();
  await lok.loadServices();
  answer(Response.json({ ...services([offer("1", {released_on_line:true})]), revision:11 }));
  await delayed;
  expect(lok.state.services?.services?.[0]?.taken).toBe(true);
  expect(lok.state.services?.revision).toBe(12);
});
