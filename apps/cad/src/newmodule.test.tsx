import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NewModulePage } from "./NewModule";

describe("Ny modul", () => {
  it("has four ways in: Fota med mobilen (#90), Ladda upp ett foto, Från en skiss and Bara mått", () => {
    const html = renderToStaticMarkup(<NewModulePage tokens={86} />);
    for (const way of ["Fota med mobilen", "Ladda upp ett foto", "Från en skiss", "Bara mått"]) expect(html).toContain(way);
    expect(html).toContain('<a href="/moduler/ny/foto">Fyll i måtten först</a>');
    expect(html).toContain("12 tokens per mätbild");
    expect(html).toContain("Utan AI gratis");
    expect(html).not.toContain("Kommer med CAD i mobilen");
    expect(html).toContain('<article class="cad-kort cad-vag-aktiv" id="fota-med-mobilen">');
    expect(html).toContain('<button type="button" class="tm-knapp primar">Visa QR-koden</button>');
    expect(html).not.toContain("Kommer i nästa steg av bildkedjan");
    expect(html).toContain('<a class="tm-knapp" href="/moduler/ny/skiss">Ladda upp skiss</a>');
    expect(html).toContain("12 tokens per skiss");
    expect(html).toContain("± 20 mm");
    expect(html).not.toContain("Kommer med foto och kontroll");
    expect(html).toContain("Gratis");
    expect(html).toContain('href="/moduler/ny/rak"');
    expect(html).toContain('href="/moduler/ny/kurva"');
    expect(html).toContain('href="/moduler/ny/trapets"');
    expect(html).toContain("◎ 86 tokens kvar");
  });

  it("recommends the phone, and only the phone, and takes a photo dropped on Ladda upp ett foto (bild ny-modul)", () => {
    const html = renderToStaticMarkup(<NewModulePage />);
    expect(html.match(/cad-vag-aktiv/g)?.length).toBe(1);
    expect(html.match(/Rekommenderas/g)?.length).toBe(1);
    expect(html).toContain("Dra hit fotot");
    expect(html).toContain("Alla fyra hörnen ska synas");
  });

  it("offers TrainMeet and DXF file pickers alongside AnyRail (#479, #91)", () => {
    const html = renderToStaticMarkup(<NewModulePage />);
    expect(html).toContain("TrainMeet-modul från Exportera");
    expect(html).toContain("DXF-ritning");
    expect(html).toContain('<a class="tm-knapp" href="/moduler/ny/anyrail">AnyRail</a>');
    expect(html).not.toContain("ärende 91");
    expect(html).toContain('type="file" accept=".json"');
    expect(html).toContain('type="file" accept=".dxf"');
    expect(html).toContain("Filen stannar i CAD");
    expect(html).not.toContain("kommer med exporten");
  });
});
