// Tågdiagrammet's rules live in apps/hubben, shared with the screens (SKARM-18).
import { clock, DAY, onLine, type Line, type Mark } from "@trainmeet/hubben";
import { t } from "./i18n";

export { clock, DAY, KIND, lines, marksOf, minutes, onLine, runTimes, runs, times, trafficDays, WEEK, type Line, type Mark, type Point } from "@trainmeet/hubben";

export const DAY_FULL: Record<string, string> = { get mon() { return t("Måndag"); }, get tue() { return t("Tisdag"); }, get wed() { return t("Onsdag"); }, get thu() { return t("Torsdag"); }, get fri() { return t("Fredag"); }, get sat() { return t("Lördag"); }, get sun() { return t("Söndag"); } };
export const endTime = (minute: number) => minute >= DAY ? "24:00" : clock(minute);

// Versioner and Graf use the same first occurrence in the meet's week and
// the plan's sheet order. Never infer a time from the text or a lone visit.
export function firstOccurrence(mark: Mark, sheets: Line[], days: string[]) {
  if (mark.singleVisit) return null;
  const day = days.find(d => mark.days?.includes(d));
  if (!day) return null;
  const line = sheets.find(sheet => onLine(mark, sheet));
  if (!line) return null;
  const interval = mark.intervals?.find(p => p.day === day);
  if (interval) {
    const { start, end } = interval;
    return { day, line, minute: (start + end) / 2, time: `${clock(start)}–${endTime(end)}` };
  }
  if (!mark.place || mark.minute == null) return null;
  return { day, line, minute: mark.minute, time: clock(mark.minute) };
}
