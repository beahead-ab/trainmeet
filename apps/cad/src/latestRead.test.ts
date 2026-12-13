import { describe, expect, it, vi } from "vitest";
import { LatestRead } from "./latestRead";

describe("CAD · module and history reads (#538)", () => {
  it("discards a response started before saving or leaving the module", async () => {
    const reads = new LatestRead<number>();
    const show = vi.fn();
    const before = reads.read(Promise.resolve(1), show);
    reads.cancel();
    await before;
    expect(show).not.toHaveBeenCalled();
  });

  it("allows an older version to be opened deliberately and ignores any late failure", async () => {
    const reads = new LatestRead<number>();
    const show = vi.fn();
    const failed = vi.fn();
    const recent = reads.read(Promise.resolve(3), show);
    const stale = reads.read(Promise.reject(new Error("sen")), show, failed);
    await reads.read(Promise.resolve(1), show);
    await Promise.all([recent, stale]);
    expect(show.mock.calls).toEqual([[1]]);
    expect(failed).not.toHaveBeenCalled();
    await reads.read(Promise.reject(new Error("aktuell")), show, failed);
    expect(failed).toHaveBeenCalledOnce();
  });
});
