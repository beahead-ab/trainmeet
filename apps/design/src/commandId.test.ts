import { afterEach, expect, it, vi } from "vitest";
import { commandId } from "./commandId";

afterEach(() => vi.unstubAllGlobals());

it("uses the browser UUID on localhost and HTTPS", () => {
  const id = "39b68df2-b775-491a-b560-7ee6c44be71b";
  vi.stubGlobal("crypto", { randomUUID: () => id });
  expect(commandId()).toBe(id);
});

it("uses fresh random bytes per command and sets the version and variant on HTTP", () => {
  const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(255))
    .mockImplementationOnce((bytes: Uint8Array) => bytes.fill(0));
  vi.stubGlobal("crypto", { getRandomValues });
  expect(commandId()).toBe("00000000-0000-4000-8000-000000000000");
  expect(commandId()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  expect(getRandomValues).toHaveBeenCalledTimes(2);
});
