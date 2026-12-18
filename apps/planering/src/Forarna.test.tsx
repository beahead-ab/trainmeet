import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Draft, PaperReadingSettings } from "./api";
import { isOwn, routeOf } from "./App";
import { byLevel, dutyFront, ForarnaPage, PaperReading, TEXT } from "./Forarna";
import type { Package } from "./data";

const call = (id: string, place: string, arrival: string | null, departure: string | null) => ({ id, place, arrival, departure, track: null, day_offset: 0, stops: true, exchange: true, note: null });

const pkg = {
  format: "trainmeet.meet/1",
  meet: { id: "grimslov", name: "Grimslöv" },
  clock: { start_time: "06:00" },
  places: [
    { id: "nby", code: "Nby", name: "Norrby", kind: "manned" },
    { id: "sjv", code: "Sjv", name: "Sjövik", kind: "manned" },
  ],
  trains: [
    { id: "t101", number: "101", days: ["mon"], calls: [call("t101-nby", "nby", null, "06:00"), call("t101-sjv", "sjv", "06:29", null)] },
    { id: "t104", number: "104", days: ["mon"], calls: [call("t104-sjv", "sjv", null, "07:05"), call("t104-nby", "nby", "07:34", null)] },
  ],
  duties: [
    { id: "d1", name: "39", level: "medium", legs: [{ train: "t101", from_call: "t101-nby", to_call: "t101-sjv" }, { train: "t104", from_call: "t104-sjv", to_call: "t104-nby" }] },
    { id: "d2", name: "40", level: "easy", legs: [{ train: "t104", from_call: "t104-sjv", to_call: "t104-nby" }] },
    { id: "d3", name: "41", level: null, legs: [{ train: "t101", from_call: "t101-nby", to_call: "t101-sjv" }] },
  ],
  about: { sv: { instructions: "Lägg tillbaka tjänsten när du är klar." } },
  attachments: [{ id: "instruktioner", kind: "instructions", filename: "Allmänt.pdf", media_type: "application/pdf", size: 20480, sha256: "0".repeat(64) }],
} as unknown as Package;

const draft = { meet: { id: "grimslov", name: "Grimslöv" }, revision: 3, package: pkg } as unknown as Draft;
const nothing = () => undefined;

describe("Förarna in Planering (PLAN-40)", () => {
  it("is a page of the meet, at /planering/<meet>/forarna", () => {
    expect(routeOf("/planering/grimslov/forarna")).toEqual({ page: "forarna", meet: "grimslov" });
    expect(isOwn("/planering/grimslov/forarna")).toBe(true);
  });

  it("shows the duties per driver level, as the papers' fronts say them (LOK-19, LOK-32)", () => {
    expect(byLevel(pkg).map(([level, duties]) => [level, duties.map((duty) => duty.name)])).toEqual([
      ["easy", ["40"]],
      ["medium", ["39"]],
      ["", ["41"]],
    ]);
    expect(dutyFront(pkg.duties![0]!, pkg)).toBe("06:00 Norrby – 07:34 Norrby · 101, 104");
    const html = renderToStaticMarkup(<ForarnaPage admin meet="grimslov" draft={draft} onDraft={nothing} onTell={nothing} onFail={nothing} />);
    expect(html).toContain("<b>Lätt</b>");
    expect(html).toContain("<b>Medel</b>");
    expect(html).toContain("<b>Utan svårighet</b>");
    expect(html).toContain("06:00 Norrby – 07:34 Norrby · 101, 104");
  });

  it("has the general instructions as text and as PDF (LOK-34)", () => {
    const html = renderToStaticMarkup(<ForarnaPage admin meet="grimslov" draft={draft} onDraft={nothing} onTell={nothing} onFail={nothing} />);
    expect(html.indexOf('id="instruktioner-pdf"')).toBeLessThan(html.indexOf('id="instruktioner-text"'));
    expect(html.indexOf('id="instruktioner-text"')).toBeLessThan(html.indexOf('id="forarna-nivaer"'));
    expect(html).toContain('class="antal-tjanster">3 köruppdrag');
    expect(html).toContain("Körpapper per tjänst");
    expect(html).toContain("Lägg tillbaka tjänsten när du är klar.");
    expect(html).toContain('href="/api/planering/1/meets/grimslov/attachments/instruktioner"');
    expect(html).toContain("Visa Allmänt.pdf");
    expect(html).toContain("20 kB");
    expect(html).toContain("Byt PDF");
    expect(html).toContain("Ta bort PDF:en");
    expect(html).toContain("Spara texten");
  });

  it("lists only saved texts, including those outside the two planning interface languages", () => {
    const about = { sv: { instructions: "   " }, en: {}, da: { instructions: "Før start" }, nb: { instructions: "På linjen" }, de: { instructions: "Vor dem Start" } };
    const plan = { ...draft, package: { ...pkg, about } } as unknown as Draft;
    const html = renderToStaticMarkup(<ForarnaPage admin={false} meet="grimslov" draft={plan} onDraft={nothing} onTell={nothing} onFail={nothing} />);
    expect(html).toContain("Sparad text · Danska, Norska, Tyska");
    expect(html).toContain("Lokföraren kan visa text på ett annat språk");
    expect(html).toContain('value="nb">Norska</option>');
    expect(html).toContain('lang="sv"');
    expect(html).not.toContain("Vor dem Start");
    expect(html).not.toContain("Osparad text");
    expect(html).not.toContain("Spara texten");
    const en = renderToStaticMarkup(<ForarnaPage admin language="en" meet="grimslov" draft={plan} onDraft={nothing} onTell={nothing} onFail={nothing} />);
    expect(en).toContain("Saved text · Danish, Norwegian, German");
    expect(en).toContain("Lokföraren may show text in another language");
  });

  it("does not claim a fallback when the draft contains only a PDF", () => {
    const plan = { ...draft, package: { ...pkg, about: {} } } as Draft;
    const html = renderToStaticMarkup(<ForarnaPage admin meet="grimslov" draft={plan} onDraft={nothing} onTell={nothing} onFail={nothing} />);
    expect(html).toContain("Ingen text är sparad i utkastet.");
    expect(html).toContain("Allmänt.pdf");
    expect(html).not.toContain("Lokföraren kan visa text på ett annat språk");
  });

  it("lets only the organiser change them", () => {
    const html = renderToStaticMarkup(<ForarnaPage admin={false} meet="grimslov" draft={draft} onDraft={nothing} onTell={nothing} onFail={nothing} />);
    expect(html).toContain("Bara arrangören ändrar instruktionerna.");
    expect(html).not.toContain("Körpapper per tjänst");
    expect(html).toContain("readOnly");
    expect(html).not.toContain("Spara texten");
    expect(html).not.toContain("Ta bort PDF:en");
    expect(html).not.toContain('type="file"');
    expect(html).toContain("Visa Allmänt.pdf");
    expect(html).toContain('class="antal-tjanster">3 köruppdrag');
  });

  it("says when the meet has no duties, and speaks English", () => {
    const without = { ...draft, package: { ...pkg, duties: [], attachments: [] } } as unknown as Draft;
    const html = renderToStaticMarkup(<ForarnaPage admin meet="grimslov" draft={without} language="en" onDraft={nothing} onTell={nothing} onFail={nothing} />);
    expect(html).toContain("The meet has no duties.");
    expect(html).toContain('class="antal-tjanster">0 duties');
    expect(html).toContain("No PDF is added.");
    expect(html).toContain("Add PDF");
  });
});

describe("Who pays for reading a photographed duty (LOK-33, PLAN-40)", () => {
  const settings = (given: Partial<PaperReadingSettings> = {}) => ({ payer: "driver", payer_title: null, available: null, per_page: 12, own_ai: null, trainmeet_ai: true, may_change: true, ...given }) as PaperReadingSettings;
  const page = (reading: PaperReadingSettings) => renderToStaticMarkup(<ForarnaPage admin meet="grimslov" draft={draft} paperReading={reading} onDraft={nothing} onTell={nothing} onFail={nothing} />);

  it("offers the meet's tokens or the driver's own, the driver's by default", () => {
    const html = page(settings());
    expect(html).toContain("När en förare fotar ett köruppdrag");
    expect(html).toContain("AI-läsning av köruppdrag som saknas");
    expect(html).toContain("Träffens tokens");
    expect(html).toContain("Föraren behöver inget konto.");
    expect(html).toContain("Förarens egna tokens");
    expect(html).toContain("Kräver att föraren har TrainMeet ID.");
    expect(html).toContain('checked="" value="driver"');
    expect(html).not.toContain('checked="" value="meet"');
    expect(html).toContain("Med TrainMeets AI kostar en sida 12 tokens och fyra sidor 48.");
    expect(html).toContain("Med egen AI på kontot går det inte åt några tokens.");
    expect(page(settings({ per_page: 9 }))).toContain("en sida 9 tokens och fyra sidor 36");
  });

  it("shows the meet's balance when the meet pays", () => {
    const html = page(settings({ payer: "meet", payer_title: "Västby MJK", available: 4200 }));
    expect(html).toContain('checked="" value="meet"');
    expect(html).toContain("Västby MJK har 4200 tokens kvar.");
  });

  it("says when the hub's own AI reads for nothing, or when nothing can read", () => {
    const local = page(settings({ own_ai: "en-modell", trainmeet_ai: false }));
    const both = page(settings({ own_ai: "en-modell" }));
    const offline = page(settings({ trainmeet_ai: false }));
    expect(local).toContain("Hubben har egen AI (en-modell): den läser fotona utan tokens.");
    expect(offline).toContain("Hubben har ingen egen AI och når inte TrainMeets AI.");
    expect(both).toContain("utan tokens");
    for (const html of [local, both, offline]) {
      expect(html).not.toContain("12 tokens");
      expect(html).not.toContain("AI-läsningen kostar tokens");
    }
  });

  it("keeps balances out of the read-only view", () => {
    const html = page(settings({ may_change: false, payer: "meet", payer_title: "Västby MJK", available: 4200 }));
    expect(html).not.toContain("Västby MJK");
    expect(html).not.toContain("4200");
  });

  it("lets only the organiser choose", () => {
    const html = page(settings({ may_change: false }));
    expect(html).toContain("Bara arrangören ändrar valet.");
    expect(html).toContain('disabled="" name="vem-betalar" checked="" value="driver"');
  });

  it("speaks English", () => {
    const html = renderToStaticMarkup(<PaperReading reading={settings()} text={TEXT.en} onChoose={nothing} />);
    expect(html).toContain("The meet&#x27;s tokens");
    expect(html).toContain("The driver&#x27;s own tokens");
  });
});
