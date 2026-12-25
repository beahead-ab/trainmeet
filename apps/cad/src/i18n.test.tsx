import { disclosure, endLabel, libraryName, profileName, recipient } from "./display";
import { checkTranslations, setLanguage } from "@trainmeet/design";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { AnyRailView } from "./AnyRail";
import { idLoginHref } from "./api";
import { bendText, dateText, VISIBILITY } from "./common";
import { TOOLS } from "./editor";
import { en, tr } from "./i18n";
import { Stepper } from "./Mobil";
import { ANYRAIL } from "./testanyrail";

afterEach(() => setLanguage("sv"));

it("has both languages and keeps all names, measurements and choices", () => {
  expect(checkTranslations(en)).toEqual([]);
  setLanguage("en");
  expect(tr("Ta bort {0}? Historiken sparas.", "Mått {0}")).toContain("Mått {0}");
  expect(idLoginHref("/moduler")).toContain("lang=en");
  expect(bendText(1200.5, 28.25)).toBe("R 1200.5 · 28.25°");
  expect(dateText("2026-10-25T10:00:00", new Date("2026-11-02T10:00:00"))).toBe("25 Oct");
  expect(VISIBILITY.me).toBe("Only me");
  expect(TOOLS.map((t) => t.label)).toEqual(["Select", "Move switch", "Straight track", "Arc", "Lock dimensions", "Measure", "Text"]);
  expect(renderToStaticMarkup(<Stepper at="gavlar" />)).toContain("End plates");
  setLanguage("sv");
  expect(VISIBILITY.me).toBe("Bara jag");
  expect(TOOLS[0]?.label).toBe("Välj");
  expect(bendText(1200.5, 28.25)).toBe("R 1200,5 · 28,25°");
});

it("opens the inferred switch checks in either language", () => {
  setLanguage("en");
  const html = renderToStaticMarkup(<AnyRailView found={ANYRAIL} chosen={new Set()} names={{}} confirmed={new Set()} />);
  expect(html).toContain("Import from AnyRail");
  expect(html).toMatch(/<details[^>]*open[^>]*><summary>Inferred switches/);
  expect(html).toContain("Track width");
});

it("translates only built-ins even if a private profile or club shares the name", () => {
  setLanguage("en");
  const name = "FREMO dubbelspår";
  expect(profileName({ id: "h0-fremo-dubbelspar", name, kind: "norm" })).toBe("FREMO double track");
  expect(profileName({ id: "local", name, kind: "own" })).toBe(name);
  expect(endLabel({ profile: "own", label: "Egen gavel · 1 spår" })).toBe("Egen gavel · 1 spår");
  expect(endLabel({ profile: null, label: "Egen gavel · 1 spår" })).toBe("Custom end plate · 1 track");
  expect(libraryName({ id: "club:1", club: "1", kind: "club", name: "Mitt modulbibliotek", may_add: true })).toBe("Mitt modulbibliotek");
});

it("retains the actual recipient and shows revised terms verbatim", () => {
  setLanguage("en");
  const own = { own_ai: "Test {0}", sent_to: "din egen AI (Test {0})" };
  const text = `Mätbilden av modulen, utan platsuppgifter och annan metadata, skickas till ${own.sent_to}. AI:n svarar bara på vilka spår som hänger ihop; alla mått räknar CAD fram själv.`;
  expect(disclosure({ ...own, text })).toContain("your own AI (Test {0})");
  expect(disclosure({ ...own, text: text + " Ändrade villkor." })).toBe(text + " Ändrade villkor.");
  expect(recipient({ own_ai: null, sent_to: "TrainMeets AI: Claude hos Anthropic, utanför EU" })).toContain("outside the EU");
});
