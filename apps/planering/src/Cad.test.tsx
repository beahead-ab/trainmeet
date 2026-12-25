import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { planning, type CadAssemblies, type Draft, type ImportPreview } from "./api";
import { BanaPage } from "./Bana";
import { describePreview, modelLength, prototypeLength, sourceKind, type Package } from "./data";
import { FranCad, Underlag, readLine } from "./Underlag";

// Anläggning från CAD (#89 del d3, CAD-11, K4): the planner's assemblies in TrainMeet CAD in Lägg
// till underlag, grey with the reason without CAD or a login with ID; one read like a file; and
// Bana with the sections' lengths from CAD, with their origin.

const go = () => undefined;

const listed: CadAssemblies = {
  available: true,
  reason: null,
  assemblies: [{ id: "00000000-0000-4000-8000-0000000000aa", name: "Provträffens anläggning", scale: "H0", modules: 6, revision: 3, problems: 0, owner: "Planeraren", changed_at: "2026-11-20T10:00:00Z" }],
};

const preview = {
  review: { revision: 8, fingerprint: "a".repeat(64) },
  source: { id: "u-cad", kind: "cad_assembly", filename: "Provträffens anläggning, revision 3.json", size: 10, sha256: "c".repeat(64), level: 2, added: "2026-11-20T10:00:00Z" },
  report: { source: "u-cad", level: 4, notes: ["Anläggningen Provträffens anläggning, revision 3: 6 moduler, 3 platser. 3 driftplatser i planen finns i anläggningen, och 2 sträckor får sin längd ur den."], places: {}, sections: 0, trains: 0, calls: 0, duties: 0, turns: 0 },
  first: false,
  places: { added: 0, removed: 0, changed: 0 },
  sections: { added: 0, removed: 0, changed: 0 },
  trains: { added: 0, removed: 0, changed: 0 },
  lengths: 2,
  questions: 1,
} as unknown as ImportPreview;

afterEach(() => vi.unstubAllGlobals());

describe("Lägg till underlag: Anläggning från CAD (CAD-11)", () => {
  it("is grey with the reason without CAD or a login with ID", () => {
    const grey = renderToStaticMarkup(<FranCad meet="m" busy={false} onRead={go} initial={{ available: false, reason: "Logga in med TrainMeet ID för att hämta dina anläggningar från CAD.", assemblies: [] }} />);
    expect(grey).toContain('class="fran-cad gra"');
    expect(grey).toContain('id="cad-grey"');
    expect(grey).toContain("Logga in med TrainMeet ID för att hämta dina anläggningar från CAD.");
    expect(grey).not.toContain("Läs");
  });

  it("lists the planner's assemblies, each to read like a file", () => {
    const html = renderToStaticMarkup(<Underlag meet="m" onClose={go} onApplied={go} cad={listed} />);
    expect(html).toContain("Anläggning från CAD");
    expect(html).toContain('id="cad-list"');
    expect(html).toContain("Provträffens anläggning");
    expect(html).toContain("6 moduler · H0 · revision 3 · Planeraren");
    expect(html).toContain('aria-label="Läs Provträffens anläggning"');
    const empty = renderToStaticMarkup(<FranCad meet="m" busy={false} onRead={go} initial={{ available: true, reason: null, assemblies: [] }} />);
    expect(empty).toContain("Du har inga anläggningar i CAD än.");
  });

  it("shows the pinned module versions and points out a changed CAD revision before Lägg in", () => {
    const cad = {
      name: "Den hämtade banan", revision: 4, scale: "H0",
      modules: [
        { number: "M-009", name: "Aby station", version: 3 },
        { number: "M-002", name: "Linje 1", version: 17 },
      ],
    };
    const show = (listedRevision: number) => renderToStaticMarkup(
      <Underlag meet="m" onClose={go} onApplied={go} initial={{ name: cad.name, state: "read", preview: { ...preview, cad }, listedRevision }} cad={listed} />,
    );
    const html = show(3);
    expect(html).toContain("Revision 4 · H0 · 2 moduler");
    expect(html).toContain("Listan visade revision 3");
    expect(html).toContain("Moduler som följer med");
    expect(html).toContain("<span>M-009</span><b>Aby station</b><span>Version 3</span>");
    expect(html).toContain("<span>M-002</span><b>Linje 1</b><span>Version 17</span>");
    expect(html.indexOf("M-009")).toBeLessThan(html.indexOf("M-002"));
    expect(html.indexOf("M-002")).toBeLessThan(html.indexOf('id="apply"'));
    expect(show(4)).not.toContain("Listan visade revision");
  });

  it("shows what the assembly gives before it is laid in", () => {
    const html = renderToStaticMarkup(<Underlag meet="m" onClose={go} onApplied={go} initial={{ name: "Provträffens anläggning", state: "read", preview }} cad={listed} />);
    expect(html).toContain("Jämfört med utkastets revision 8.");
    expect(html).not.toContain('id="cad-review"'); // No invented module list on an older Hub.
    expect(html).not.toContain(preview.review.fingerprint);
    expect(readLine(preview)).toBe("Anläggning från CAD · 2 sträckor får längd");
    expect(html).toContain('<span class="kalla">CAD</span>');
    expect(html).toContain("2 sträckor får sin längd ur den.");
    expect(describePreview(preview)).toBe("2 sträckor får längd ur anläggningen · 1 fråga.");
    expect(html).toContain("Anläggningen läses med kod ur modulernas riktiga geometri. Inga tokens.");
    expect(html).toContain('id="apply" type="button" class="primar"');
    expect(html).not.toContain('id="apply" type="button" class="primar" disabled=""');
  });

  it("also shows CAD's reservations when no scheduled journey changes", () => {
    const notes = [...(preview.report.notes ?? []), "Samma anläggning som redan finns.", "CAD: Gaveln saknar en anslutning."];
    const current = { ...preview, lengths: 0, questions: 0, report: { ...preview.report, notes } };
    const html = renderToStaticMarkup(<Underlag meet="m" onClose={go} onApplied={go} initial={{ name: "Åsen", state: "read", preview: current }} cad={listed} />);
    for (const note of notes) expect(html).toContain(note);
    expect(html).toContain("Inga ändringar i trafikplanen.");
  });

  it("describes a new, repeated or replaced station without saying that nothing changes", () => {
    for (const note of ["Koppla stationen till en driftplats i Data.", "Samma utsida som redan finns.", "Version 2 av stationen ersätter version 1."]) {
      const current: ImportPreview = {
        ...preview, lengths: 0, questions: 0,
        source: { ...preview.source, kind: "station_outside" },
        report: { ...preview.report, notes: [note] },
      };
      expect(describePreview(current)).toBe(note);
      const html = renderToStaticMarkup(<Underlag meet="m" onClose={go} onApplied={go} initial={{ name: "Åsen", state: "read", preview: current }} cad={listed} />);
      expect(html.split(note)).toHaveLength(2);
      expect(html).not.toContain("Inget ändras");
    }
  });

  it("blocks an old preview that cannot identify the comparison", () => {
    const old = { ...preview, review: undefined } as unknown as ImportPreview;
    const html = renderToStaticMarkup(<Underlag meet="m" onClose={go} onApplied={go} initial={{ name: "Åsen", state: "read", preview: old }} cad={listed} />);
    expect(html).toContain("Hubben behöver uppdateras");
    expect(html).toContain('id="apply" type="button" class="primar" disabled=""');
  });

  it("posts exactly the comparison that was shown, even if the filename and draft sound alike", async () => {
    const calls: unknown[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      calls.push([url, init.method, JSON.parse(String(init.body))]);
      return Promise.resolve(Response.json({ meet: { id: "höst", name: "Höstträffen" }, revision: 9 }));
    });
    expect((await planning.apply("höst", "U Åsen", preview.review)).revision).toBe(9);
    expect(calls).toEqual([["/api/planering/1/meets/h%C3%B6st/sources/U%20%C3%85sen/apply", "POST", preview.review]]);
  });

  it("asks the hub for the list and for one assembly, with the planner's own login", async () => {
    const asked: { url: string; method: string }[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      asked.push({ url, method: init.method ?? "GET" });
      return Promise.resolve(new Response(JSON.stringify(url.endsWith("/cad") ? listed : { ...preview, cad: { name: "Provträffen", revision: 3, scale: "H0", modules: [] } }), { status: url.endsWith("/cad") ? 200 : 201 }));
    });
    expect((await planning.cadAssemblies("höst")).assemblies?.[0]?.name).toBe("Provträffens anläggning");
    expect((await planning.readCad("höst", "00000000-0000-4000-8000-0000000000aa")).lengths).toBe(2);
    expect(asked).toEqual([
      { url: "/api/planering/1/meets/h%C3%B6st/cad", method: "GET" },
      { url: "/api/planering/1/meets/h%C3%B6st/cad/00000000-0000-4000-8000-0000000000aa", method: "POST" },
    ]);
  });
});

describe("Bana: the lengths from CAD's assembly, with their origin (CAD-11, IMPORT-03)", () => {
  const pkg = {
    meet: { traffic_week: { start_weekday: "fri", days: 3 } },
    clock: { start_time: "06:00" },
    places: [
      { id: "a", code: "Aby", name: "Aby", kind: "manned", tracks: [] },
      { id: "b", code: "Bby", name: "Bby", kind: "manned", tracks: [] },
      { id: "c", code: "Cby", name: "Cby", kind: "manned", tracks: [] },
    ],
    sections: [
      { id: "s1", place_a: "a", place_b: "b", tracks: "double", parts: [{ id: "p1", from_place: "a", to_place: "b" }] },
      { id: "s2", place_a: "b", place_b: "c", tracks: "single", parts: [{ id: "p2", from_place: "b", to_place: "c" }] },
    ],
    display: { reference_layout: { a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, c: { x: 400, y: 0 } } },
    trains: [],
  } as unknown as Package;
  const cad = { id: "u-cad", kind: "cad_assembly", filename: "Provträffens anläggning, revision 3.json", size: 10, sha256: "c".repeat(64), level: 2, added: "2026-11-20T10:00:00Z" };
  const origin = [{ source: "u-cad", at: "Anläggningen Provträffens anläggning, revision 3: M-002 Linje 1, M-003 Linje 2" }];
  const draft = {
    meet: { id: "m", name: "Provträffen", clearance_mode: "requested" },
    package: pkg,
    sources: [cad, { id: "u-bild", kind: "track_picture", filename: "Banan.pdf", size: 1, sha256: "b".repeat(64), level: 2, added: "2026-11-20T09:00:00Z" }],
    assembly: { source: "u-cad", assembly: "00000000-0000-4000-8000-0000000000aa", name: "Provträffens anläggning", revision: 3, scale: "H0", ratio: 87, places: [], links: [], through: [], modules: 6, problems: [] },
    lengths: [{ section: "s1", length: 2500, prototype: 217.5, tracks: 2, links: ["l1"] }],
    facts: [
      { ref: "section:s1", certainty: "sure", origins: [{ source: "u-json", at: "DispatchStretches Id 1" }] },
      { ref: "section:s1.length", certainty: "likely", origins: origin, note: "2 500 mm längs spåret i modellen, 218 m i H0." },
      { ref: "display:map", certainty: "likely", origins: [{ source: "u-cad", at: "platsernas lägen" }] },
    ],
  } as unknown as Draft;

  it("shows a section's length in the model and the prototype, its origin and certainty", () => {
    const html = renderToStaticMarkup(<BanaPage admin meet="m" draft={draft} initialChoice={{ kind: "section", id: "s1" }} />);
    expect(html).toContain('id="length"');
    expect(html).toContain("2,50 m i modellen · 218 m i H0");
    expect(html).toContain("Längs spåret ur anläggningen Provträffens anläggning, 2 spår bredvid varandra.");
    expect(html).toContain('<span class="pill likely">trolig</span>');
    expect(html).toContain('<span class="kalla">CAD</span><span>Anläggningen Provträffens anläggning');
    expect(html).toContain("M-002 Linje 1, M-003 Linje 2 (längd)");
    expect(html).toContain("2 500 mm längs spåret i modellen, 218 m i H0.");
    expect(html).toContain('id="confirm-length"');
    expect(renderToStaticMarkup(<BanaPage admin={false} meet="m" draft={draft} initialChoice={{ kind: "section", id: "s1" }} />)).not.toContain('id="confirm-length"');
  });

  it("does not infer a missing section from a missing measurement", () => {
    expect(renderToStaticMarkup(<BanaPage admin meet="m" draft={draft} initialChoice={{ kind: "section", id: "s2" }} />)).toContain("Ingen längd från CAD för sträckan.");
    const without = { ...draft, assembly: null, lengths: [], facts: [] } as unknown as Draft;
    expect(renderToStaticMarkup(<BanaPage admin meet="m" draft={without} initialChoice={{ kind: "section", id: "s1" }} />)).toContain("Lägg till anläggningen från CAD under Data för exakta längder.");
  });

  it("distinguishes unpaired endpoints from a missing continuous track without offering confirmation", () => {
    const show = (data: Partial<Draft>) => renderToStaticMarkup(
      <BanaPage admin meet="m" draft={{...draft, ...data}} initialChoice={{kind:"section", id:"s2"}} />
    );
    expect(show({cad_places:{a:"ax", b:"bx"}})).toContain("Cby saknar koppling till anläggningen.");
    expect(show({cad_places:{a:"ax"}})).toContain("Bby och Cby saknar koppling till anläggningen.");
    const paired = {a:"ax", b:"bx", c:"cx"};
    const question = {id:"cad-stracka-s2", cause:"cad_section", refs:["section:s2"], message:"Bby – Cby", alternatives:[], answer:null};
    const html = show({cad_places:paired, questions:[question]});
    expect(html).toContain("Ingen sammanhängande väg genom de valda platserna i CAD.");
    expect(html).not.toContain('id="confirm-length"');
    const elsewhere = show({cad_places:paired, questions:[{...question, refs:["section:s1"]}]});
    expect(elsewhere).toContain("Ingen längd från CAD för sträckan.");
    expect(elsewhere).not.toContain("Ingen sammanhängande väg");
  });

  it("stands where the assembly has the places, before the track picture", () => {
    const html = renderToStaticMarkup(<BanaPage admin meet="m" draft={draft} />);
    expect(html).toContain('id="cad-legend"');
    expect(html).toContain("Kartan står där anläggningen Provträffens anläggning har driftplatserna");
    expect(html).not.toContain('id="picture-legend"');
    expect(html).toContain("Aby – Bby · 2,50 m");
  });

  it("writes lengths as Swedish does, and names the source CAD", () => {
    expect([modelLength(830), modelLength(2500), modelLength(12345)]).toEqual(["830 mm", "2,50 m", "12,35 m"]);
    expect([prototypeLength(217.5), prototypeLength(1234)]).toEqual(["218 m", "1,2 km"]);
    expect(sourceKind({ source: "u-cad", at: "" }, draft.sources)[0]).toBe("CAD");
  });
});
