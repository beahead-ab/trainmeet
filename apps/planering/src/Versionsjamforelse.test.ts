import { describe, expect, it } from "vitest";
import type { VersionComparison } from "./api";
import { readableChanges } from "./Versionsjamforelse";

const answer: VersionComparison = {
  meet: "grimslov", number: 3, checksum: "1".repeat(64), revision: 5,
  times: 2, tracks: 0, places: { added: 0, changed: 0, removed: 0 }, sections: { added: 2, changed: 0, removed: 0 },
  added_trains: ["535"], removed_trains: [], other_trains: [],
  phones: ["Tjärby"], other: [],
};

describe("Versioner · sammanställning mot körande version (H83)", () => {
  it("accepts empty groups and omitted counters inside a group", () => {
    expect(readableChanges(answer)).toBe(true);
    const defaults = { ...answer, places: {}, sections: { added: 2 } };
    expect(readableChanges(defaults as VersionComparison)).toBe(true);
  });

  it.each([
    ["times", undefined], ["times", "5"], ["tracks", -1], ["tracks", 1.5],
    ["places", undefined], ["places", []], ["sections", null], ["sections", { added: -1 }],
    ["sections", { changed: null }], ["sections", { removed: "3" }],
    ["added_trains", {}], ["removed_trains", null], ["other_trains", undefined],
    ["phones", [42]], ["other", [" "]], ["other", [{}]],
  ] as const)("rejects broken %s (%j)", (key, value) => {
    expect(readableChanges({ ...answer, [key]: value })).toBe(false);
  });
});
