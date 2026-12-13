import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PhotoPage } from "./Foto";
import { dimensions } from "./FotomattBild";
import { compared, withMeasurement } from "./fotomatt";
import { CURVE } from "./testdata";
import { CONSENT, DONE, PHOTOGRAPHED as station } from "./testphoto";

const move = { gable: "B", track: 3, offset: 380.2 } as const;
const preview = (module = station, job = DONE) => renderToStaticMarkup(
  <PhotoPage module={module} job={job} view="kontroll" consent={CONSENT} />,
);

describe("Gavel B, spår 3", () => {
  it("uses the preceding track on the same end from each source", () => {
    const second = { ...DONE.measures!.at(-1)!, key: "gavel.b.2", track: 2, owner: 295, photo: 300 };
    const html = preview(station, { ...DONE, measures: [...DONE.measures!, second] });
    expect(html).toContain("80,2 mm i fotot");
    expect(html).toContain("50 mm enligt dina mått");
    expect(preview()).not.toContain("85,2 mm i fotot");
  });

  it("does not claim that a photo was read by AI or that a missing layer exists", () => {
    const html = preview(station, { ...DONE, ai: null, preview: null, measure: null, questions: [] });
    expect(html).not.toMatch(/AI-förslag|Med AI-spåren|Mätbilden finns kvar|Fotot under|Bara fotot/);
    expect(html).toContain("Originalfotot är borttaget");
    const plain = preview(station, { ...DONE, ai: null, questions: [] });
    expect(plain).toContain("Fotot med spåren");
    expect(plain).not.toMatch(/AI-förslag|Med AI-spåren|AI:ns spår/);
  });

  it("moves only the chosen track and never duplicates it or modifies a stale version", () => {
    const change = withMeasurement(station, move)!;
    expect(change.gables[1]!.tracks).toEqual([245, 295, 380.2]);
    expect(change.gables[0]!.profile).toEqual(station.gables[0]!.profile);
    expect(station.gables[1]!.tracks).toEqual([245, 295, 345]);
    for (const offset of [0, 295, 345, 700, NaN]) expect(withMeasurement(station, { ...move, offset })).toBeNull();
    for (const module of [{ ...station, latest: 3 }, { ...station, may_edit: false }]) {
      expect(withMeasurement(module, move)).toBeNull();
      expect(preview(module)).not.toMatch(/>Mät om<|>Använd 380|>Byt gavel A och B</);
    }
    const removed = { ...station, version: 3, latest: 3, gables: station.gables.map(g => ({ ...g, tracks: g.tracks.slice(0, 2) })) };
    expect(compared(removed, DONE).at(-1)?.owner).toBeNull();
    expect(preview(removed)).not.toContain("Behåll 345");
  });

  it("uses the correct corner on a shifted trapezoid and separates labels without moving track ends", () => {
    const shape = { kind: "trapezoid", length: 685, width_a: 480, width_b: 365, offset: 131.5 } as const;
    const module = { ...station, shape };
    expect(withMeasurement(module, move)).toBeNull();
    const marks = dimensions(module, DONE.measures!, "B", 15).labels;
    expect(marks.map(m => m.at[1])).toEqual([376.5, 426.5, 476.5, 511.7]);
    for (let i = 1; i < marks.length; i++) expect(marks[i]!.y - marks[i - 1]!.y).toBeGreaterThanOrEqual(47.99);
    const curve = dimensions(CURVE, [], "B", 10);
    for (const mark of curve.labels) {
      expect(Math.hypot(mark.at[0] - curve.line.corner[0], mark.at[1] - curve.line.corner[1])).toBeCloseTo(mark.owner!);
    }
  });
});
