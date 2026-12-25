// Swedish and English in the apps (ST10). The Swedish text is the key: t("Spara") is "Spara" in
// Swedish and its translation in English, and a text without a translation is a compile error,
// because the key has to be in the app's English texts. The language is read once, when the page
// loads, and is shared by all apps on the same address; changing it loads the page again.

export type Language = "sv" | "en";
export type Values = Record<string, string | number>;

const STORED = "trainmeet.language";

/** The language chosen before, or the browser's: Swedish for sv, otherwise English. */
export function startLanguage(stored: string | null, browser: readonly string[]): Language {
  if (stored === "sv" || stored === "en") return stored;
  return browser.some((tag) => tag.toLowerCase().startsWith("sv")) ? "sv" : "en";
}

function readLanguage(): Language {
  // Without a browser, as in the unit tests, the language is the source's own.
  if (typeof window === "undefined") return "sv";
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(STORED);
  } catch {
    stored = null;
  }
  return startLanguage(stored, navigator.languages ?? [navigator.language]);
}

export const LANGUAGE: Language = readLanguage();
export const localeOf = (language: Language) => (language === "sv" ? "sv-SE" : "en-GB");
/** For numbers, dates and times. */
export const LOCALE = localeOf(LANGUAGE);

/** Tells our servers to answer an English page in English (contracts/language.py). */
export const languageHeaders = (language: Language = LANGUAGE): Record<string, string> => (language === "en" ? { "X-TrainMeet-Language": "en" } : {});

const fill = (text: string, values: Values) =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));

/** An app's t(), from its English texts. */
export function texts<T extends Readonly<Record<string, string>>>(english: T, language: Language = LANGUAGE) {
  return (text: keyof T & string, values: Values = {}): string => fill(language === "sv" ? text : (english[text] ?? text), values);
}

/** The texts that have no translation, or whose translation does not use the same values. For the apps' tests. */
export function uncovered(english: Readonly<Record<string, string>>): string[] {
  const values = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort().join();
  return Object.entries(english)
    .filter(([swedish, translation]) => !translation.trim() || values(swedish) !== values(translation))
    .map(([swedish]) => swedish);
}

/** "12.5" as the language writes it. */
export const decimal = (number: string, language: Language = LANGUAGE) => (language === "sv" ? number.replace(".", ",") : number);

export const otherLanguage = (language: Language = LANGUAGE): Language => (language === "sv" ? "en" : "sv");

export function changeLanguage(language: Language): void {
  try {
    window.localStorage.setItem(STORED, language);
  } catch {
    // Private mode without storage: the browser's language applies.
  }
  window.location.reload();
}

/** Changes to the other language. The name is written in that language, for the one who needs it. */
export function LanguageButton({ language = LANGUAGE, className = "tm-sprak" }: { language?: Language; className?: string }) {
  const other = otherLanguage(language);
  return (
    <button
      type="button"
      className={className}
      lang={other}
      aria-label={other === "en" ? "English, change the language" : "Svenska, byt språk"}
      onClick={() => changeLanguage(other)}
    >
      {other === "en" ? "English" : "Svenska"}
    </button>
  );
}
