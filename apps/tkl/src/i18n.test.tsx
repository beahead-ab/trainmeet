import { checkTranslations, setLanguage } from "@trainmeet/design";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { FirstStart, shortId } from "./Forsta";
import { en, text, tr } from "./i18n";
import { text as panel } from "./texter";

afterEach(() => setLanguage("sv"));

it("has a translation with matching substitutions for every phrase", () => {
  expect(checkTranslations(en)).toEqual([]);
  expect(text("en", "{0} har påmints 1 gång.", "Åsen {0}")).toBe("Åsen {0} has received one reminder.");
  expect(text("en", "{0} har påmints {1} gånger.", "Gårdsjö", 2)).toBe("Gårdsjö has received 2 reminders.");
  expect(text("sv", "{0} har påmints {1} gånger.", "Gårdsjö", 2)).toBe("Gårdsjö har påmints 2 gånger.");
});

it("uses the chosen language for setup and the panel but retains railway names and short IDs", () => {
  const view = () => renderToStaticMarkup(<FirstStart cloud={false} onSetUp={async () => {}} />);
  const id = shortId("Åsen");
  expect(view()).toContain("Lås med PIN och starta");
  setLanguage("en");
  expect(view()).toContain("Set PIN and start");
  expect(view()).not.toContain("Välj PIN");
  expect(shortId("Åsen")).toBe(id);
  expect(tr("Nivå {0}", 2)).toBe(panel("en", "level", { n: 2 }));
  setLanguage("sv");
  expect(tr("Nivå {0}", 2)).toBe(panel("sv", "level", { n: 2 }));
  expect(view()).toContain("Välj PIN");
});
