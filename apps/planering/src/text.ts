import { locale } from "@trainmeet/design";
import { tr } from "./i18n";
// Planering's words and numbers, as the old pages wrote them (hub/static/planering.js).
import type { MeetSummary } from "./api";

export const COUNTRIES: Record<string, string> = { get se() { return tr("Sverige"); }, get dk() { return tr("Danmark"); }, get no() { return tr("Norge"); }, get de() { return tr("Tyskland"); } };
const LEVELS: Record<number, string> = { 1: "Minimum", get 2() { return tr("Struktur"); }, get 3() { return tr("Exakt struktur"); }, get 4() { return tr("Facit"); } };

export const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
export const sourceSize = ({ size }: { size: number }) =>
  size < 1024 ? tr("{0} byte", number(size)) : `${number(Math.round(size / 1024))} kB`;

/** The meet's days: one day, a span, or none. */
export function dates(meet: MeetSummary["meet"]): string {
  const format = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
  const first = meet.first_date ?? null;
  const last = meet.last_date ?? null;
  if (!first && !last) return tr("Inget datum");
  if (!last || first === last) return format((first ?? last) as string);
  if (!first) return format(last);
  return `${format(first)} – ${format(last)}`;
}

/** When a version was published: day, month and time. */
export const when = (value: string) => new Date(value).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** The source's level: 1 Minimum to 4 Facit, or none yet. */
export const levelText = (value: number | null | undefined) => (value ? tr("Nivå {0} · {1}", value, LEVELS[value] ?? "") : tr("Inget underlag"));
