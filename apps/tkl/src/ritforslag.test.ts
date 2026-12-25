import { expect, it, vi } from "vitest";
import { confirmAll, proposed, type FullDrawing } from "./rita";
import { provby } from "./ritaprov";

// ST10. Run Studio in English, with the original metadata supplied by
// tkl/studio/rita.py. A proposal must remain visible until it is confirmed.
vi.mock("./i18n", async importOriginal => {
  const { texts } = await import("@trainmeet/design");
  const { en } = await import("./engelska");
  return { ...await importOriginal<typeof import("./i18n")>(), t: texts(en, "en") };
});

it.each(["Förslag ur en uppladdad ritning", "Förslag ur TrainMeet CAD"])(
  "counts and confirms the server proposal in English (%s)", note => {
    const original = provby();
    const origin = { source: "assumed" as const, confirmed: false, ref: null, note };
    const pieces = original.model.pieces.map(p => ({ ...p, origin }));
    const drawing: FullDrawing = { ...original, model: { ...original.model, pieces } };
    expect(pieces.length).toBeGreaterThan(0);
    expect(proposed(drawing.model)).toBe(pieces.length);
    const confirmed = confirmAll(drawing);
    expect(proposed(confirmed.model)).toBe(0);
    expect(confirmed.model.pieces[0]!.origin).toEqual({ ...origin, confirmed: true });
    expect(drawing.model.pieces[0]!.origin?.confirmed).toBe(false);
  },
);
