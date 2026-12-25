import { uncovered } from "@trainmeet/design";
import { describe, expect, it } from "vitest";
import { en } from "./engelska";

describe("Trafikledningen in Swedish and English (ST10)", () => {
  it("has an English text with the same values for every text", () => {
    expect(uncovered(en)).toEqual([]);
  });
});
