// ST10. Each app owns its vocabulary. Only the choice of language is shared, with
// the same preference and browser fallback as TrainMeet ID. Never reload an editor.
import { useSyncExternalStore } from "react";

export type Language = "sv" | "en";
const KEY = "trainmeet.language";
let selected: Language = "sv";
const listeners = new Set<() => void>();

export function startLanguage(stored: string | null, browser: readonly string[]): Language {
  if (stored === "sv" || stored === "en") return stored;
  return browser.some((tag) => tag.toLowerCase().startsWith("sv")) ? "sv" : "en";
}

export const language = (): Language => selected;
export const locale = () => language() === "sv" ? "sv-SE" : "en-GB";

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Subscribe at the app root. Children keep their form values, focus and undo history. */
export function useLanguage() {
  return useSyncExternalStore(subscribe, language, language);
}

/** Set the page language without changing a preference (e.g. a managed display). */
export function setLanguage(next: Language): void {
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (selected === next) return;
  selected = next;
  listeners.forEach((listener) => listener());
}

/** Called by the browser entry point before the first render, never at import time. */
export function initLanguage(): void {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(KEY);
  } catch {
    // With browser storage blocked the choice lasts until the page closes.
  }
  setLanguage(startLanguage(stored, navigator.languages ?? [navigator.language]));
}

export function chooseLanguage(next: Language): void {
  try {
    window.localStorage.setItem(KEY, next);
  } catch {
    // Keep the new language even when storage is disabled.
  }
  setLanguage(next);
}

export function LanguageChoice({ compact, className = "tm-knapp" }: { compact?: boolean; className?: string }) {
  const next = useLanguage() === "sv" ? "en" : "sv";
  const label = next === "en" ? "Change the language to English" : "Byt språk till svenska";
  return (
    <button type="button" className={className} lang={next} aria-label={compact ? `${next.toUpperCase()} · ${label}` : label}
      title={label} onClick={() => chooseLanguage(next)}>
      {compact ? next.toUpperCase() : next === "en" ? "English" : "Svenska"}
    </button>
  );
}

// The Swedish original is the key. Omitting its translation or a substitution
// is a compile error. Substitutions can be reordered but never interpreted again.
type Values<S extends string, Args extends unknown[] = []> =
  S extends `${string}{${Args["length"]}}${string}` ? Values<S, [...Args, unknown]> : Args;

export function dictionary<const T extends Record<string, string>>(english: T) {
  type Key = keyof T & string;
  function text<K extends Key>(lang: Language, key: K, ...values: Values<K>): string {
    const phrase = lang === "en" ? english[key] ?? key : key;
    return values.length ? phrase.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) : phrase;
  }
  function tr<K extends Key>(key: K, ...values: Values<K>): string {
    return text(language(), key, ...values);
  }
  return { tr, text };
}

/** For each app's tests. A translation may reorder values, never drop or repeat them. */
export function checkTranslations(english: Record<string, string>): string[] {
  const slots = (s: string) => (s.match(/\{\d+\}/g) ?? []).sort().join();
  return Object.keys(english).filter((key) => !english[key]?.trim() || slots(key) !== slots(english[key]!));
}
