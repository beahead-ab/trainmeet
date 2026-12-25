import { TokensUrl } from "@trainmeet/design";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readQuote } from "./api";
import { CloseupApproval, PhotoPage, Sketch, UploadPage, type PhotoPageProps } from "./Foto";
import { ModulePage } from "./ModulePage";
import { Ritningen } from "./Ritningen";
import { photoPath, routeFor, UPLOAD_PATH } from "./routes";
import { HISTORY, STATION } from "./testdata";
import { DRAWING } from "./testdrawing";
import { CONSENT, CORNERS, DONE, JOB_ID, LENGTH, PHOTOGRAPHED, STORAGE } from "./testphoto";

function photo(overrides: Partial<PhotoPageProps> = {}): string {
  return renderToStaticMarkup(<PhotoPage module={PHOTOGRAPHED} job={DONE} view="kontroll" consent={CONSENT} {...overrides} />);
}

describe("the photo's addresses", () => {
  it("has Ladda upp foto, Foto och kontroll, Längden ur fotot and Osäkert parti", () => {
    const id = STATION.id;
    expect(routeFor(UPLOAD_PATH)).toEqual({ page: "upload" });
    expect(routeFor(photoPath(id, JOB_ID))).toEqual({ page: "photo", id, job: JOB_ID, view: "kontroll" });
    expect(routeFor(photoPath(id, JOB_ID, "langd"))).toEqual({ page: "photo", id, job: JOB_ID, view: "langd" });
    const [path, search] = photoPath(id, JOB_ID, "osakert", "nod:x1").split("?");
    expect(routeFor(path!, `?${search}`)).toEqual({ page: "photo", id, job: JOB_ID, view: "osakert", question: "nod:x1" });
    expect(routeFor(`/moduler/${id}/foto/${JOB_ID}/annat`)).toEqual({ page: "missing" });
  });
});

describe("Ny modul ur ett foto", () => {
  it("asks for the name, the form, the width and the photos, with the price before start", () => {
    const html = renderToStaticMarkup(<UploadPage scale="H0" consent={CONSENT} storage={STORAGE} />);
    expect(html).toContain("Ny modul ur ett foto");
    for (const field of ['name="foto-namn"', 'name="foto-bredd"', 'name="foto-langd"', 'type="file"', "multiple", 'accept="image/jpeg,image/png"']) {
      expect(html).toContain(field);
    }
    expect(html).toContain("Foton, 1–4 av samma modul");
    expect(html).toContain("<b>12 tokens</b> för mätbilden, med följdfrågorna.");
    expect(html).toContain("Du har 86 tokens.");
    expect(html).toContain("Utan AI är det gratis.");
    expect(html).toContain("Fotots plats och kamerans uppgifter tas bort innan något sparas.");
    expect(html).toContain("Ditt utrymme för modulfoton: 3 av 100 MB.");
    expect(html).toContain("Spara originalet. Annars sparas det tills modulen godkänns, högst 30 dagar");
    expect(html).toMatch(/<button type="submit" class="tm-knapp primar" disabled="">Ladda upp<\/button>/);
  });

  it("says when AI cannot be used, and that the own AI is free", () => {
    const off = renderToStaticMarkup(<UploadPage scale="H0" consent={{ ...CONSENT, available: false, message: "AI-avläsningen kräver TrainMeet ID." }} />);
    expect(off).toContain("AI-avläsningen kräver TrainMeet ID. Utan AI är det gratis");
    const own = renderToStaticMarkup(<UploadPage scale="H0" consent={{ ...CONSENT, own_ai: "Claude via egen nyckel", price: 0 }} />);
    expect(own).toContain("<b>Gratis</b> med din egen AI (Claude via egen nyckel).");
  });

  it("says when the balance is too short, and offers buying or one's own AI (TOKEN-04)", () => {
    const upload = <UploadPage scale="H0" consent={{ ...CONSENT, balance: 11 }} storage={STORAGE} />;
    const short = renderToStaticMarkup(<TokensUrl.Provider value="https://id.example.test/tokens">{upload}</TokensUrl.Provider>);
    expect(short).toContain("Saldot räcker inte.");
    expect(short).toContain('<a href="https://id.example.test/tokens">Köp fler tokens i TrainMeet ID</a>');
    expect(short).toContain('<a href="https://id.example.test/tokens?egen-ai=1">koppla in egen AI</a>');
    expect(renderToStaticMarkup(upload)).toContain("Saldot räcker inte. Köp fler tokens i TrainMeet ID, eller koppla in egen AI.");
    expect(renderToStaticMarkup(<UploadPage scale="H0" consent={{ ...CONSENT, balance: 12 }} />)).not.toContain("Saldot räcker inte");
  });
});

describe("Foto och kontroll", () => {
  it("shows the approval of this version and still compares the owner's positions with the photo", () => {
    const job = { ...DONE, preview: null, questions: [] };
    const approved = { ...PHOTOGRAPHED, status: "approved" as const, approved_version: 2 };
    const html = photo({ module: approved, job });
    expect(html).toContain("Version 2 godkänd");
    expect(html).not.toContain("Godkänn spårplanen");
    expect(html).not.toContain("sparas som förslag");
    expect(html).not.toContain("att kolla");
    expect(html).not.toContain("AI-förslag");
    expect(html).not.toContain('class="cad-aispar"');
    expect(html).toContain("Originalfotot är borttaget");
    expect(html).toContain('aria-label="Mätbilden av Exempelstation"');
    expect(html).toContain('href="/api/cad/1/photos/file/matbild.jpg"');
    expect(html).not.toContain("Med AI-spåren");
    expect(html).not.toContain("Fotot med AI:ns spår");
    expect(html).toContain("Fotot under");
    expect(html).toContain('data-egen="345"');
    expect(html).toContain('data-foto="380.2"');
    expect(html).toContain("Använd 380,2");
    expect(html).toContain("Rätta i ritningen");

    const next = photo({ module: { ...PHOTOGRAPHED, version: 3, latest: 3, approved_version: 2 }, job });
    expect(next).not.toContain("Version 3 godkänd");
    expect(next).toContain("Godkänn spårplanen");
    expect(next).toContain("AI-förslag");
  });

  it("keeps the original above a clean plan with the two gable positions on the same axis", () => {
    const html = photo();
    expect(html).toContain('aria-label="Fotot med AI:ns spår"');
    expect(html).toContain("Dina mått");
    expect(html).toContain(">Fotot under<");
    expect(html).not.toContain('class="cad-fotolager"');
    expect(html).toContain('data-matt="gavel.b.3"');
    expect(html).toContain('data-egen="345"');
    expect(html).toContain('data-foto="380.2"');
    expect(html).toContain(">du 345<");
    expect(html).toContain(">foto 380,2<");
    expect(html).toContain(">Mät om</button>");
  });

  it("compares the saved value with the original photo after applying a measurement", () => {
    const gables = PHOTOGRAPHED.gables.map(g => g.end === "B" ? { ...g, tracks: [245, 295, 380] } : g);
    const html = photo({ module: { ...PHOTOGRAPHED, version: 3, latest: 3, gables } });
    expect(html).toContain("380 · ≈ 380,2");
    expect(html).toContain("5 av 5 mått stämmer");
    expect(html).not.toContain("Behåll 345");
    expect(DONE.measures?.at(-1)?.owner).toBe(345);
  });

  it("never overlays an unrelated or replaced photo on the current drawing", () => {
    for (const job of [{ ...DONE, module: "elsewhere" }, { ...DONE, id: "another-photo" }]) {
      const html = photo({ job });
      expect(html).not.toContain("Godkänn spårplanen");
      expect(html).not.toContain("Använd 380");
      expect(html).not.toContain("forhand.jpg");
    }
  });

  it("shows the photo with the corners, Kant 1 and the gables, and the price and what is sent before it is read", () => {
    const html = photo({ job: CORNERS });
    expect(html).toContain("Foto och kontroll");
    expect(html).toContain('aria-label="Fotot med modulens hörn"');
    expect(html.match(/class="cad-fotohorn"/g)?.length).toBe(4);
    expect(html.match(/class="cad-fotokant1"/g)?.length).toBe(1);
    for (const label of [">KANT 1<", ">GAVEL A<", ">GAVEL B<"]) expect(html).toContain(label);
    expect(html).toContain("4 hörn hittade");
    expect(html).toContain("<b>12 tokens</b> för mätbilden");
    expect(html).toContain("Mätbilden skickas till TrainMeets AI: Claude hos Anthropic, utanför EU.");
    expect(html).toContain("Jag godkänner att mätbilden skickas till TrainMeets AI");
    // The first time, Läs av med AI waits for the yes; without AI it is free at once.
    expect(html).toMatch(/<button type="button" class="tm-knapp primar" disabled="">Läs av med AI · 12 tokens<\/button>/);
    expect(html).toMatch(/<button type="button" class="tm-knapp">Läs av utan AI · gratis<\/button>/);
    const again = photo({ job: CORNERS, consent: { ...CONSENT, given: true } });
    expect(again).not.toContain("Jag godkänner");
    expect(again).toMatch(/<button type="button" class="tm-knapp primar">Läs av med AI · 12 tokens<\/button>/);
  });

  it("follows the job while it runs", () => {
    const html = photo({ job: { ...CORNERS, state: "running", progress: 30, step: "Rätar ut fotot och läser spåren" } });
    expect(html).toContain("Läser av fotot");
    expect(html).toContain("Rätar ut fotot och läser spåren · 30 %");
    expect(html).toContain('<progress max="100" value="30"');
  });

  it("shows the AI's tracks over the photo, the measures against it, the quality and the track plan", () => {
    const html = photo();
    expect(html).toContain("2 saker att kolla");
    expect(html).toContain("Byt foto");
    expect(html).toContain("4 hörn hittade");
    expect(html).toContain("Bilden uträtad · 2,4 px per mm");
    expect(html).toContain("Skala från spårvidden · H0 16,5 mm på 23 ställen");
    expect(html).toContain("4 av 5 mått stämmer");
    expect(html).toContain("mätosäkerhet ±2 mm");
    expect(html).toContain("Med AI-spåren");
    expect(html.match(/class="cad-aispar"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain("Dina mått mot fotot");
    expect(html).toContain("Proportion längd/bredd");
    expect(html).toContain("1500 · ≈ 1494,2");
    expect(html).toContain("<b>Gavel B · spår 3</b>");
    expect(html).toContain("345 · ≈ 380,2");
    expect(html).toContain("35,2 mm ifrån, mer än fotots ± 0,9 mm.");
    expect(html).toContain(">Använd 380,2</button>");
    expect(html).toContain(">Behåll 345</button>");
    expect(html).toContain("Uträtad ritning");
    expect(html).toContain("1494 × 705 mm enligt fotot · du angav 1500 × 700");
    expect(html).toContain('<span class="cad-tagg forslag">AI-förslag</span>');
    expect(html).toContain("2 vid A · 3 vid B");
    expect(html).toContain("1 med stoppbock");
    expect(html).toContain("≈ 4,8 m");
    expect(html).toContain("median 0,08 mm, högst 0,94 mm");
    expect(html).toContain("1 parti att kontrollera innan spårplanen kan godkännas.");
    expect(html).toContain(`href="${photoPath(PHOTOGRAPHED.id, JOB_ID, "osakert", "nod:x1").replace("&", "&amp;")}"`);
    expect(html).toMatch(/<button type="button" class="tm-knapp primar" disabled="">Godkänn spårplanen<\/button>/);
    expect(html).toContain("Rätta i ritningen");
    const answered = photo({ job: { ...DONE, questions: DONE.questions?.map((q) => ({ ...q, answer: "tva-vaxlar" })) } });
    expect(answered).toMatch(/<button type="button" class="tm-knapp primar">Godkänn spårplanen<\/button>/);
  });
});

describe("Längden ur fotot", () => {
  it("gives the length with its ±, the sleeper check and a field to measure", () => {
    const html = photo({ job: LENGTH, view: "langd" });
    expect(html).toContain("Längden ur fotot");
    expect(html).toContain(">Förslag</span>");
    expect(html).toContain("Jag skriver in längden");
    expect(html).toContain("✓ Använd 1213 mm");
    expect(html).toContain("längd ≈ 1213 mm");
    expect(html).toContain("ej ifylld");
    expect(html).toContain("<b>1213</b> mm <span class=\"cad-dampad\">± 6 mm</span>");
    expect(html).toContain("Sliperdelning, raka spår");
    expect(html).toContain("Sliperdelning, sneda spåret (43°)");
    expect(html).toContain("7,09 mm");
    expect(html).toContain("✓ lika");
    expect(html).toContain("för brusig");
    expect(html).toContain("Sliperdelningen är densamma på raka och sneda spår, så skalan stämmer på längden också.");
    expect(html).toContain("Får du under 1207 eller över 1219 mm stämmer något inte.");
    expect(html).toContain("Fotot uträtat till 2,4 px per mm");
  });
});

describe("Vilken kontur följer modulens kant? (part c5)", () => {
  it("shows code's outlines in their colours, and picks one", () => {
    const red: [number, number][] = [
      [262, 430],
      [1146, 398],
      [1208, 784],
      [246, 820],
    ];
    const blue: [number, number][] = red.map(([x, y], i) => [x, i >= 2 ? y + 20 : y]);
    const job = {
      ...CORNERS,
      corners: {
        ...CORNERS.corners!,
        certain: false,
        why: "Vilken kontur följer modulens kant? Tryck på den långsida som är Kant 1 och på gavel A.",
        outlines: [
          { id: "rod" as const, text: "Röd", corners: red },
          { id: "bla" as const, text: "Blå", corners: blue },
        ],
      },
    };
    const html = photo({ job });
    expect(html).toContain('aria-label="Vilken kontur följer modulens kant?"');
    expect(html.match(/class="cad-kontur cad-kontur-/g)?.length).toBe(2);
    expect(html).toContain('data-kontur="bla"');
    expect(html).toContain('aria-checked="true" class="tm-knapp liten cad-kontur-val cad-kontur-rod">Röd</button>');
    expect(html).toContain('aria-checked="false" class="tm-knapp liten cad-kontur-val cad-kontur-bla">Blå</button>');
  });
});

describe("Osäkert parti", () => {
  it("shows the part enlarged, what the AI sees, the choices with sketches, the close-up and Spara", () => {
    const html = photo({ view: "osakert", question: "nod:x1" });
    expect(html).toContain("Ett parti att kontrollera");
    expect(html).toContain("⚠ 1 av 1");
    expect(html).toContain("Övriga 2 växlar och 5 gavelspår är klara");
    expect(html).toContain('aria-label="Partiet förstorat ur fotot"');
    expect(html).toContain('class="cad-osakert-ring"');
    expect(html).toContain("Vad AI:n ser");
    expect(html).toContain("Bedömningarna gick isär, så du får avgöra.");
    expect(html).toContain("<b>Två växlar</b>");
    expect(html).toContain("<b>En korsning</b>");
    expect(html).toContain("Spåren förbinds. Ett tåg kan byta spår här.");
    expect(html).toContain("Spåren korsar utan förbindelse. Inga växlar.");
    expect(html.match(/class="cad-skiss"/g)?.length).toBe(2);
    expect(html).toContain('class="cad-kort cad-valkort valt"');
    expect(html).toContain("Ta en närbild av partiet");
    expect(html).toContain("◎ 12 tokens");
    expect(html).toContain("Resten av spårplanen påverkas inte av valet.");
    expect(html).toContain("Fråga mig senare");
    expect(html).toContain("✓ Spara: två växlar");
    expect(html).toContain("250 mm från gavel B");
  });

  it("marks the ends a bridge's question names, A, B, C (part c5)", () => {
    const bridge = {
      ...DONE.questions![0]!,
      key: "skiss:b1",
      kind: "bridge" as const,
      title: "Vilka spårändar hänger ihop under bron?",
      choices: [
        { id: "grenar", text: "En växel vid bron", hint: "Som koden läser skissen.", sketch: null },
        { id: "slutar", text: "Ett spår slutar vid bron", hint: null, sketch: null },
      ],
      code: "grenar",
      ai: "slutar",
      marks: [
        { label: "A", at: [1200, 280] as [number, number] },
        { label: "B", at: [1300, 320] as [number, number] },
      ],
      span: 600,
    };
    const html = photo({ view: "osakert", question: "skiss:b1", job: { ...DONE, questions: [bridge] } });
    expect(html.match(/class="cad-osakert-mark"/g)?.length).toBe(2);
    expect(html).toContain('data-mark="A"');
    expect(html).toContain("<b>Ett spår slutar vid bron</b>");
    expect(html).toContain("koden</span>");
  });

  it("draws the sketches: switches as rings, a crossing as a diamond", () => {
    expect(renderToStaticMarkup(<Sketch kind="two_switches" />).match(/cad-skiss-vaxel/g)?.length).toBe(2);
    expect(renderToStaticMarkup(<Sketch kind="crossing" />)).toContain("cad-skiss-korsning");
  });
});

describe("Fotot under in Ritningen", () => {
  it("puts the measuring image under the drawing, with the AI-förslag badge and how far it lies from the photo", () => {
    const view = {
      ...DRAWING,
      drawing: { ...DRAWING.drawing, source: "photo" as const, photo: JOB_ID },
      photo: { job: JOB_ID, url: "/api/cad/1/photos/file/matbild.jpg", grid: { x0: -10, y0: -10, ppm: 1, width: 1521, height: 721, matrix: null } },
      stats: { ...DRAWING.stats, deviation: { median: 0.08, max: 0.94, count: 2792 } },
    };
    const html = renderToStaticMarkup(<Ritningen module={PHOTOGRAPHED} view={view} changes={0} undone={0} />);
    expect(html).toContain('<button type="button" role="tab" aria-selected="true">Fotot under</button>');
    expect(html).toContain('class="cad-fotolager" href="/api/cad/1/photos/file/matbild.jpg" x="-10.5" y="-10.5" width="1521" height="721"');
    expect(html).toContain('class="cad-skiva genomskinlig"');
    expect(html).toContain(">AI-förslag</span>");
    expect(html).toContain("Avviker från fotot: median 0,08 mm, högst 0,94 mm");
    expect(html).toMatch(/name="lager-photo" checked=""/);
  });
});

describe("the Foto tab", () => {
  it("shows the measuring image, the original's days, Spara original, the training opt-in and Räkna om", () => {
    const html = renderToStaticMarkup(
      <ModulePage module={PHOTOGRAPHED} history={HISTORY} tab="foto" clubs={[]} consent={CONSENT} storage={STORAGE} now={new Date("2026-11-19T13:00:00+01:00")} />,
    );
    expect(html).toContain("Mätbilden");
    expect(html).toContain('href="/api/cad/1/photos/file/matbild.jpg"');
    expect(html).toContain("Originalet sparas till modulen godkänns, högst 30 dagar till (19 dec 2026).");
    expect(html).toContain("Spara original");
    expect(html).toContain("5 MB original väntar på godkännande och räknas inte.");
    expect(html).toContain("Ja, TrainMeet får använda mätbilden och spårplanen för att träna sin spårmodell.");
    expect(html).toContain("Bara mätbilden och geometrin, aldrig originalet. Inget tränas än.");
    expect(html).toContain("Läst med version 0.9.0.");
    expect(html).toMatch(/<button type="button" class="tm-knapp">Räkna om med nya versionen<\/button>/);
    expect(html).toContain("Spåren behåller sina nummer.");
    expect(html).toContain(`href="${photoPath(PHOTOGRAPHED.id, JOB_ID)}"`);
    expect(html).toContain("Ladda upp ett foto av modulen");
    const said = renderToStaticMarkup(
      <ModulePage module={{ ...PHOTOGRAPHED, training_at: "2026-11-19T13:00:00+01:00" }} history={HISTORY} tab="foto" clubs={[]} />,
    );
    expect(said).toContain("Du sa ja 19 nov 2026.");
    expect(said).toMatch(/name="traning" checked=""/);
    const same = renderToStaticMarkup(
      <ModulePage module={{ ...PHOTOGRAPHED, photo: { ...PHOTOGRAPHED.photo!, newer_chain: false } }} history={HISTORY} tab="foto" clubs={[]} />,
    );
    expect(same).toMatch(/disabled="">Räkna om med nya versionen<\/button>/);
  });

  it("says the length came from the photo on the overview", () => {
    const html = renderToStaticMarkup(<ModulePage module={PHOTOGRAPHED} history={HISTORY} tab="oversikt" clubs={[]} />);
    expect(html).toContain("ur fotot");
  });
});

describe("the terms before CAD sends a picture (TOKEN-31)", () => {
  it("uses the same receipt as the server for exactly these corners and this job", async () => {
    const ask = { ai: true, consent: true, kant1: 0, gable_a: 3, frame: null,
      corners: [[0, 1.75], [1000, 0], [1000, 150], [0, 150]] as [number, number][] };
    const quote = await readQuote("photo-test", JOB_ID, ask);
    expect(quote).toBe("6a0b234e55a46f2c437ec02e71540a13e8182b716ebaa155620b0babc44bb6a5");
    expect(await readQuote("photo-other", JOB_ID, ask)).not.toBe(quote);
    expect(await readQuote("photo-test", JOB_ID, { ...ask, frame: 0 })).not.toBe(quote);
  });

  it("shows a separate choice for the extra image even after the first yes", () => {
    const file = new File(["close-up"], "bron.jpg");
    const html = renderToStaticMarkup(<CloseupApproval consent={{ ...CONSENT, given: true, payer: "Klubben" }}
      file={file} onSend={() => {}} onCancel={() => {}} />);
    for (const text of ["bron.jpg", "Anthropic, utanför EU", "Klubben · 12 tokens", "Skicka närbild", "Avbryt"]) expect(html).toContain(text);
  });
});
