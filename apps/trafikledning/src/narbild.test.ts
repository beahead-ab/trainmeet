import { describe, expect, it } from "vitest";
import { closeUp, panBy } from "./narbild";

describe("Hela banan · 2011 from Spiten to Rise", () => {
  const first = { x: 0, y: 0, w: 176, h: 135 };
  const last = { x: 0, y: 294, w: 176, h: 81 };
  it.each([228, 299, 409, 596])("keeps both names around the train in %i px", height => {
    const room = { width: 761, height };
    const bounds = closeUp(last, first, room);
    expect(bounds).toEqual(closeUp(first, last, room));
    const scale = Math.min(bounds.scale, 1);
    const offset = panBy(215 * scale, height, 0, bounds.bottom * scale);
    expect(6 * scale - offset).toBeGreaterThanOrEqual(0);
    expect(320 * scale - offset).toBeLessThanOrEqual(height);
    expect(215 * scale - offset).toBeGreaterThan(0);
    expect(215 * scale - offset).toBeLessThan(height);
    if (height >= 409) expect(bounds.bottom).toBe(375);
  });
  it("keeps the train in the middle on a long stretch or where both stations fit", () => {
    expect(panBy(500, 800, 212, 810)).toBe(100);
    expect(panBy(500, 800, -5, 1410)).toBe(100);
  });
});
