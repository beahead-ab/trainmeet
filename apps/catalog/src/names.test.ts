import { describe, expect, it } from "vitest";
import { vehicleName } from "./names";

const name = (litt: string, number: string) => vehicleName({ litt, number });

describe("a vehicle's name in the lists and headings", () => {
  it("is the litt and the running number when the whole EVN is painted", () => {
    expect(name("Hbis", "21 74 245 2 253-0")).toBe("Hbis 2253");
    expect(name("Rc6", "91 74 0001 340-0")).toBe("Rc6 1340");
    expect(name("Zans", "33 74 785 0 412-5")).toBe("Zans 0412"); // the zero stays
    expect(name("Hbis", "21 74 245 2 253")).toBe("Hbis 2253"); // eleven digits, no check digit
  });

  it("is a coach's three digits, since the fourth belongs to the type and the speed", () => {
    expect(name("B7", "50 74 20-37 518-4")).toBe("B7 518");
  });

  it("is what stands on the vehicle for every other number", () => {
    expect(name("Rc6", "1340")).toBe("Rc6 1340");
    expect(name("Gbs", "393 3 013-7")).toBe("Gbs 393 3 013-7");
    expect(name("X60", "6018 035-3")).toBe("X60 6018 035-3");
    expect(name("Hbis", "")).toBe("Hbis");
    expect(name("", "")).toBe("");
  });

  it("keeps a whole EVN that has no litt beside it", () => {
    expect(name("", "21 74 245 2 253-0")).toBe("21 74 245 2 253-0");
  });
});
