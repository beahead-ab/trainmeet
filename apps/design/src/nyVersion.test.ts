import { afterEach, describe, expect, it, vi } from "vitest";
import { otherBuild, watchBuild } from "./nyVersion";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

/** The parts of the browser the watch uses, with the page from one change and the server's answers. */
function browser(page: string | null, answers: unknown[]) {
  const listeners = new Map<string, () => void>();
  const on = { addEventListener: (kind: string, run: () => void) => void listeners.set(kind, run), removeEventListener: (kind: string) => void listeners.delete(kind) };
  const fetched = vi.fn(async () => {
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next));
  });
  vi.useFakeTimers();
  vi.stubGlobal("window", on);
  vi.stubGlobal("document", { ...on, visibilityState: "visible", querySelector: () => (page === null ? null : { content: page }) });
  vi.stubGlobal("fetch", fetched);
  return { listeners, fetched };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a page from another version (#348)", () => {
  it("tells only when both say what they are, however long", () => {
    expect(otherBuild(OLD, { commit: NEW })).toBe(NEW);
    expect(otherBuild(OLD, { commit: OLD })).toBeNull();
    expect(otherBuild(OLD, { commit: OLD.slice(0, 12) })).toBeNull();
    expect(otherBuild(OLD, { commit: null })).toBeNull();
    expect(otherBuild(null, { commit: NEW })).toBeNull();
    for (const odd of [null, "x", { commit: 7 }, { commit: "inte en ändring" }]) expect(otherBuild(OLD, odd)).toBeNull();
  });

  it("asks now and then, hears of the update once and then stops asking", async () => {
    const seen = browser(OLD, [{ commit: OLD }, new Error("borta"), { commit: NEW }]);
    const heard = vi.fn();
    watchBuild(heard);
    expect(seen.fetched).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(seen.fetched).toHaveBeenCalledTimes(2);
    expect(heard).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(heard).toHaveBeenCalledExactlyOnceWith(NEW);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(seen.fetched).toHaveBeenCalledTimes(3);
    expect(seen.listeners.size).toBe(0);
  });

  it("asks at once when the page comes back, but not over and over", async () => {
    const seen = browser(OLD, [{ commit: OLD }]);
    const stop = watchBuild(() => undefined);
    seen.listeners.get("visibilitychange")?.();
    seen.listeners.get("online")?.();
    seen.listeners.get("pageshow")?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen.fetched).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(31_000);
    seen.listeners.get("online")?.();
    expect(seen.fetched).toHaveBeenCalledTimes(2);
    stop();
    expect(seen.listeners.size).toBe(0);
  });

  it("asks nothing for a page from a local build", async () => {
    const seen = browser(null, [{ commit: NEW }]);
    watchBuild(() => undefined);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(seen.fetched).not.toHaveBeenCalled();
    expect(seen.listeners.size).toBe(0);
  });
});
