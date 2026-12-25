// Planering's words and numbers, as the old pages wrote them (hub/static/planering.js).
import type { MeetSummary } from "./api";
import { LOCALE, t } from "./i18n";

export const COUNTRIES: Record<string, string> = { get se() { return t("Sverige"); }, get dk() { return t("Danmark"); }, get no() { return t("Norge"); }, get de() { return t("Tyskland"); } };
const LEVELS: Record<number, string> = { 1: "Minimum", get 2() { return t("Struktur"); }, get 3() { return t("Exakt struktur"); }, get 4() { return t("Facit"); } };

export const number = (value: number) => new Intl.NumberFormat(LOCALE).format(value);
export const sourceSize = ({ size }: { size: number }) =>
  size < 1024 ? t("{number} byte", { number: number(size) }) : `${number(Math.round(size / 1024))} kB`;

/** The meet's days: one day, a span, or none. */
export function dates(meet: MeetSummary["meet"]): string {
  const format = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" });
  const first = meet.first_date ?? null;
  const last = meet.last_date ?? null;
  if (!first && !last) return t("Inget datum");
  if (!last || first === last) return format((first ?? last) as string);
  if (!first) return format(last);
  return `${format(first)} – ${format(last)}`;
}

/** When a version was published: day, month and time. */
export const when = (value: string) => new Date(value).toLocaleString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** The source's level: 1 Minimum to 4 Facit, or none yet. */
export const levelText = (value: number | null | undefined) => (value ? t("Nivå {value} · {v}", { value, v: LEVELS[value] ?? "" }) : t("Inget underlag"));
