import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BusBanner, busNotice } from "./buss";
import type { Loconet } from "./kopplain";

const quiet: Loconet = {
  available: true,
  reason: null,
  connected: false,
  type: null,
  port: null,
  channel: null,
  label: null,
  error: null,
  since: null,
};

describe("delad buss på panelen", () => {
  it("visar saknad buss, bruten buss, lokal provbuss och att LocoBuffern är tillbaka", () => {
    const missing: Loconet = {
      ...quiet,
      error: "LocoBuffern på /dev/ttyACM0 saknas. Den fysiska bussen är inte ansluten, och ställverken ekar inte lokalt.",
    };
    const broken: Loconet = {
      ...quiet,
      error: "LocoNet bröts på /dev/ttyACM0: skrivfel. Den fysiska bussen är inte ansluten, och ställverken ekar inte lokalt.",
    };
    const local: Loconet = {
      ...quiet,
      connected: true,
      type: "locobuffer",
      port: "gemensamt",
      label: "Lokal provbuss mellan ställverken. Ingen LocoBuffer är ansluten.",
    };
    const back = "LocoBuffern på /dev/ttyACM0 är tillbaka. Anslut igen i Koppla in. Inget gammalt kommando skickas, och ställverket väntar på ny återkoppling.";
    expect(busNotice(missing)?.alert).toBe(true);
    expect(renderToStaticMarkup(<BusBanner loconet={missing} />)).toContain('role="alert"');
    expect(renderToStaticMarkup(<BusBanner loconet={missing} />)).toContain("saknas");
    expect(renderToStaticMarkup(<BusBanner loconet={broken} />)).toContain("LocoNet bröts");
    const localHtml = renderToStaticMarkup(<BusBanner loconet={local} />);
    expect(localHtml).toContain('role="status"');
    expect(localHtml).toContain("Lokal provbuss");
    const again = renderToStaticMarkup(<BusBanner loconet={quiet} message={back} />);
    expect(again).toContain('role="status"');
    expect(again).toContain("Inget gammalt kommando");
    expect(busNotice(quiet)).toBeNull();
    expect(busNotice({ ...quiet, connected: true, label: "LocoNet ansluten via LocoBuffer USB (/dev/ttyACM0)" })).toBeNull();
  });
});
