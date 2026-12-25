import { en as shared } from "./sharedText";
import { planChangeText } from "./planChange";
import { OutOfTokens } from "./tokens";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  checkTranslations, chooseLanguage, dictionary, initLanguage, language,
  LanguageChoice, locale, setLanguage, startLanguage,
} from "./language";

afterEach(() => {
  vi.unstubAllGlobals();
  setLanguage("sv");
});

it("uses the same preference as TrainMeet ID, then the browser languages", () => {
  expect(startLanguage("en", ["sv-SE"])).toBe("en");
  expect(startLanguage("sv", ["en"])).toBe("sv");
  expect(startLanguage("?", ["de", "SV-fi"])).toBe("sv");
  expect(startLanguage(null, ["no", "de"])).toBe("en");
  const storage = { getItem: vi.fn(() => "en"), setItem: vi.fn() };
  vi.stubGlobal("window", { localStorage: storage });
  vi.stubGlobal("navigator", { languages: ["sv"] });
  vi.stubGlobal("document", { documentElement: { lang: "" } });
  initLanguage();
  expect(storage.getItem).toHaveBeenCalledWith("trainmeet.language");
  expect(locale()).toBe("en-GB");
  expect(document.documentElement.lang).toBe("en");
  expect(storage.setItem).not.toHaveBeenCalled();
  chooseLanguage("sv");
  expect(document.documentElement.lang).toBe("sv");
  expect(storage.setItem).toHaveBeenCalledWith("trainmeet.language", "sv");
});

it("works in private mode and names the new language in that language", () => {
  vi.stubGlobal("window", { get localStorage() { throw new Error("blocked"); } });
  vi.stubGlobal("navigator", { language: "en" });
  initLanguage();
  expect(language()).toBe("en");
  expect(renderToStaticMarkup(<LanguageChoice compact />)).toContain('lang="sv"');
  expect(renderToStaticMarkup(<LanguageChoice compact />)).toContain('aria-label="SV · Byt språk till svenska"');
  chooseLanguage("sv");
  expect(renderToStaticMarkup(<LanguageChoice />)).toContain(">English<");
  expect(locale()).toBe("sv-SE");
});

it("keeps names verbatim and permits a different word order", () => {
  const en = { "Spår {0} i {1}": "{1}, track {0}" };
  const { text, tr } = dictionary(en);
  const name = "Å {0} $& <B>";
  expect(tr("Spår {0} i {1}", 3, name)).toBe("Spår 3 i " + name);
  expect(text("en", "Spår {0} i {1}", 3, name)).toBe(name + ", track 3");
  expect(checkTranslations(en)).toEqual([]);
  expect(checkTranslations({ "a{0}": "{1}", b: " ", "c{0}": "{0}{0}" })).toEqual(["a{0}", "b", "c{0}"]);
  if (false) {
    // @ts-expect-error a phrase without an English version
    tr("Välj spår");
    // @ts-expect-error the station is missing
    tr("Spår {0} i {1}", 3);
  }
});

it("uses the page language for the shared controls, including overnight changes", () => {
  expect(checkTranslations(shared)).toEqual([]);
  setLanguage("en");
  const visit = { arrival: "23:55", departure: null, day_offset: 0, track: "4" };
  expect(planChangeText(visit, { ...visit, arrival: "00:07", day_offset: 1, track: null }))
    .toBe("arrival 23:55 to 00:07 (+1 day), track 4 to unassigned");
  expect(renderToStaticMarkup(<OutOfTokens />)).toContain("Buy more tokens in TrainMeet ID");
});
