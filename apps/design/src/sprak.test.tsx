import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { applyHubLanguage, changeLanguage, followHubLanguage, decimal, LANGUAGE, LanguageButton, LOCALE, otherLanguage, startLanguage, texts, uncovered } from "./sprak";

const en = { "Modul {number}": "Module {number}", Spara: "Save" } as const;

describe("the language of the apps (ST10)", () => {
  it("follows the choice, then the browser: Swedish for sv, otherwise English", () => {
    expect(startLanguage("en", ["sv-SE"])).toBe("en");
    expect(startLanguage("sv", ["de"])).toBe("sv");
    expect(startLanguage(null, ["sv-SE", "en"])).toBe("sv");
    expect(startLanguage(null, ["nb-NO", "sv"])).toBe("sv");
    expect(startLanguage("nl", ["de-DE"])).toBe("en");
  });

  it("applies the local Hub default only in the absence of an explicit choice", () => {
    try {
      followHubLanguage("en");
      expect(LANGUAGE).toBe("en");
      changeLanguage("sv");
      applyHubLanguage("en");
      expect(LANGUAGE).toBe("sv");
      followHubLanguage("en");
      expect(LANGUAGE).toBe("en");
      applyHubLanguage(null);
      expect(LANGUAGE).toBe("sv");
    } finally {
      followHubLanguage();
    }
  });

  it("is Swedish without a browser, as in the tests", () => {
    expect([LANGUAGE, LOCALE]).toEqual(["sv", "sv-SE"]);
  });

  it("has the Swedish text as its key and fills in the values", () => {
    const sv = texts(en, "sv");
    const english = texts(en, "en");
    expect(sv("Modul {number}", { number: 4 })).toBe("Modul 4");
    expect(english("Modul {number}", { number: 4 })).toBe("Module 4");
    expect(english("Spara")).toBe("Save");
  });

  it("updates the app's existing translator, buttons and locale without remounting", () => {
    const t = texts(en);
    const fixed = texts(en, "sv");
    try {
      changeLanguage("en");
      expect([LANGUAGE, LOCALE, decimal("1.2")]).toEqual(["en", "en-GB", "1.2"]);
      expect(t("Spara")).toBe("Save");
      expect(fixed("Spara")).toBe("Spara");
      expect(renderToStaticMarkup(<LanguageButton />)).toContain('lang="sv"');
    } finally {
      changeLanguage("sv");
    }
    expect(t("Spara")).toBe("Spara");
    expect(decimal("1.2")).toBe("1,2");
  });

  it("writes decimals the way the language does", () => {
    expect(decimal("12.5", "sv")).toBe("12,5");
    expect(decimal("12.5", "en")).toBe("12.5");
  });

  it("finds the texts whose values differ between the languages", () => {
    expect(uncovered(en)).toEqual([]);
    expect(uncovered({ "Spår {track} av {all}": "Track {track}", Bredd: "" })).toEqual(["Spår {track} av {all}", "Bredd"]);
  });

  it("offers the other language, in that language", () => {
    expect(otherLanguage("sv")).toBe("en");
    expect(renderToStaticMarkup(<LanguageButton language="sv" />)).toBe(
      '<button type="button" class="tm-sprak" lang="en" aria-label="English, change the language">English</button>',
    );
    expect(renderToStaticMarkup(<LanguageButton language="en" />)).toContain('lang="sv" aria-label="Svenska, byt språk">Svenska');
  });
});
