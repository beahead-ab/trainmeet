import { uncovered } from "@trainmeet/design";
import { describe, expect, it } from "vitest";
import { en } from "./engelska";
import { TEXTS } from "./texter";

describe("TKL in Swedish and English (ST10)", () => {
  it("has an English text with the same values for every text", () => {
    expect(uncovered(en)).toEqual([]);
    expect(uncovered(Object.fromEntries(Object.values(TEXTS).map((text) => [text.sv, text.en])))).toEqual([]);
  });
});
