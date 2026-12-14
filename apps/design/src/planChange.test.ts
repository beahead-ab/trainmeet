import { expect, it } from "vitest";
import { planChangeText } from "./planChange";

const visit = { arrival: "23:55", departure: "23:57", day_offset: 0, track: "4" };

it("keeps the day, a missing time and an unassigned track separate", () => {
  expect(planChangeText(visit, { ...visit, arrival: null, departure: "00:07", day_offset: 1, track: null }))
    .toBe("ankomst 23:55 borttagen, avgång 23:57 till 00:07 (+1 dygn), spår 4 till ej angivet");
  expect(planChangeText({ ...visit, arrival: null, track: null }, visit))
    .toBe("ny ankomst 23:55, nytt spår 4");
  expect(planChangeText(visit, { ...visit, day_offset: 1 }))
    .toBe("ankomst 23:55 till 23:55 (+1 dygn), avgång 23:57 till 23:57 (+1 dygn)");
  expect(planChangeText(visit, { ...visit, track: "5" })).toBe("kl. 23:55, spår 4 till 5");
  expect(planChangeText(visit, visit)).toBe("");
});
