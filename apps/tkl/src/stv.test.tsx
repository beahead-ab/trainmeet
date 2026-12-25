import { describe, expect, it } from "vitest";
import { SKIN_FOTO, SKIN_ORDER, STANDARD, readScreen, skinOf } from "./skal";
import { TEXTS } from "./texter";

describe("Ställverkets skal mot de beslutade kraven", () => {
  it("has the five skins, opens in 85, and has no model 68 (STV-12, STV-39, STV-41, STV-45)", () => {
    expect(SKIN_ORDER).toEqual(["85", "95", "59", "manover", "foto"]);
    expect(readScreen(1, null).skin).toBe("85");
    expect(Object.keys(STANDARD).sort()).toEqual(["59", "85", "95"]);
    expect(SKIN_ORDER).not.toContain("68");
    expect(SKIN_ORDER).not.toContain("plan");
    expect(SKIN_ORDER).not.toContain("landskap");
  });

  it("keeps the track width with the skin (STV-12)", () => {
    expect(skinOf("85").width).toBe(skinOf("85").stateWidth);
    expect(skinOf("95").stateWidth).toBeGreaterThan(skinOf("95").width);
    expect(skinOf("59").width).toBe(skinOf("59").stateWidth);
    expect(skinOf("85").width).not.toBe(skinOf("95").width);
    expect(skinOf("59").width).not.toBe(skinOf("85").width);
  });

  it("paints every skin but Foto on a black ground (STV-42)", () => {
    expect(skinOf("85").ground).toBe("#000000");
    expect(skinOf("95").ground).toBe("#000000");
    expect(skinOf("manover", "85").ground).toBe("#000000");
    expect(skinOf("manover", "95").ground).toBe("#000000");
    // Model 59's front is the illuminated plan's black (skins document: #0C0D0D).
    expect(skinOf("59").ground.toLowerCase()).toBe("#0c0d0d");
    expect(skinOf("manover", "59").ground.toLowerCase()).toBe("#0c0d0d");
    expect(SKIN_FOTO.ground).not.toBe("#000000");
    expect(SKIN_FOTO.ground).not.toBe("#0c0d0d");
  });

  it("shows a combined signal in shunt with the dwarf proceeding and the main at stop (STV-24)", () => {
    for (const skin of ["85", "95"] as const) {
      const look = skinOf(skin).signal({ type: "hdvsi", aspect: "shunt", end: false, blocked: false });
      const [dwarf, main] = look.shapes;
      expect(dwarf?.fill ?? dwarf?.stroke).toBe(skinOf(skin).tracks.train);
      expect(main?.stroke).toBe(skin === "85" ? "#969696" : "#b5babf");
    }
  });

  it("does not use the word Drift in TKL's own texts (STV-35)", () => {
    for (const [key, pair] of Object.entries(TEXTS)) {
      expect(pair.sv, key).not.toMatch(/\bDrift\b/);
      expect(pair.en, key).not.toMatch(/\bDrift\b/);
    }
  });
});
