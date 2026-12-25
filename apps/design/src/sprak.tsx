// Swedish and English in the apps (ST10). The Swedish text is the key: t("Spara") is "Spara" in
// Swedish and its translation in English, and a text without a translation is a compile error,
// because the key has to be in the app's English texts.
// A switch only updates the text. Reopening the page would discard an unsaved form or drawing.
import { useSyncExternalStore } from "react";

export type Language = "sv" | "en";
export type Values = Record<string, string | number>;

const STORED = "trainmeet.language";

/** The language chosen before, or the browser's: Swedish for sv, otherwise English. */
export function startLanguage(stored: string | null, browser: readonly string[]): Language {
  if (stored === "sv" || stored === "en") return stored;
  return browser.some((tag) => tag.toLowerCase().startsWith("sv")) ? "sv" : "en";
}

let preference: Language | undefined;
let browserLanguage: Language = "sv";

function readLanguage(): Language {
  // Without a browser, as in the unit tests, the language is the source's own.
  if (typeof window === "undefined") return "sv";
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(STORED);
  } catch {
    stored = null;
  }
  browserLanguage = startLanguage(null, navigator.languages ?? [navigator.language]);
  preference = stored === "sv" || stored === "en" ? stored : undefined;
  return preference ?? browserLanguage;
}

export let LANGUAGE: Language = readLanguage();
export const localeOf = (language: Language) => (language === "sv" ? "sv-SE" : "en-GB");
/** For numbers, dates and times. */
export let LOCALE = localeOf(LANGUAGE);

const listeners = new Set<() => void>();
const current = () => LANGUAGE;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Subscribe at the app root so language changes keep the active component tree. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, current, current);
}

function setLanguage(next: Language): void {
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (LANGUAGE === next) return;
  LANGUAGE = next;
  LOCALE = localeOf(next);
  listeners.forEach((notify) => notify());
}

/** Tells our servers to answer an English page in English (contracts/language.py). */
export const languageHeaders = (language: Language = LANGUAGE): Record<string, string> => (language === "en" ? { "X-TrainMeet-Language": "en" } : {});

const fill = (text: string, values: Values) =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));

/** An app's t(), from its English texts. */
export function texts<T extends Readonly<Record<string, string>>>(english: T, language?: Language) {
  return (text: keyof T & string, values: Values = {}): string => fill((language ?? LANGUAGE) === "sv" ? text : (english[text] ?? text), values);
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

/** Used on a Hub, with an explicit browser choice taking precedence (SYNK-07). */
export function applyHubLanguage(defaultLanguage?: Language | null): void {
  setLanguage(preference ?? defaultLanguage ?? browserLanguage);
}

export function followHubLanguage(defaultLanguage?: Language | null): void {
  preference = undefined;
  try {
    if (typeof window !== "undefined") window.localStorage.removeItem(STORED);
  } catch {
    // Following the Hub also works when storage is disabled.
  }
  applyHubLanguage(defaultLanguage);
}

export function changeLanguage(language: Language): void {
  preference = language;
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(STORED, language);
  } catch {
    // The current page still follows the chosen language when storage is disabled.
  }
  setLanguage(language);
}

/** Changes to the other language. The name is written in that language, for the one who needs it. */
export function LanguageButton({ language, className = "tm-sprak" }: { language?: Language; className?: string }) {
  const active = useLanguage();
  const other = otherLanguage(language ?? active);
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
