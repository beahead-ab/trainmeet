import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TrackQuestions } from "@trainmeet/design";

const question = {
  place: "mla",
  track: "1",
  station_id: "mellana",
  reference: "ref",
  alternatives: [{ id: "v", label: "Västra" }, { id: "o", label: "Östra" }],
};

describe("Linking the plan's tracks at the station or in Klienter (H27)", () => {
  const draw = (questions: Parameters<typeof TrackQuestions>[0]["questions"]) =>
    renderToStaticMarkup(<TrackQuestions questions={questions} placeName={() => "Mellanå"} onAnswer={() => undefined} />);

  it("explains the suggestion but needs a fresh choice", () => {
    const html = draw([{ ...question, suggested: "v" }]);
    expect(html).toContain("Mellanå · planens spår 1");
    expect(html).toContain("Förra gången valdes Västra (v)");
    expect(html).toContain("aria-describedby=");
    expect(html).toMatch(/<option value="" selected="">Välj spår i stationen/);
    expect(html).toMatch(/<button[^>]+disabled/);
    expect(draw([{ ...question, suggested: "gone" }])).not.toContain("Förra gången");
    expect(draw([])).toBe("");
  });

  it("explains a missing track from another version and never offers to replace it", () => {
    const html = draw([{ ...question, missing_track: "3a" }]);
    expect(html).toContain("Kopplat till 3a i träffen");
    expect(html).not.toContain("<select");
    expect(html).not.toContain("<button");
  });
});
