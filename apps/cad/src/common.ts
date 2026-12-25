// Texts the views share: a module's form and measures, its status, dates and visibility.
import type { ModuleBrief, Shape, Visibility } from "./api";
import { LANGUAGE, LOCALE, t } from "./i18n";

/** A curve's radius and angle as computed from the string and sagitta, never rounded to round
 * values (CAD16, CAD-35): the radius to the tenth of a mm, the angle to the hundredth of a degree. */
export function bendText(radius: number, angle: number): string {
  const r = radius.toLocaleString(LOCALE, { maximumFractionDigits: 1, useGrouping: false });
  return `R ${r} · ${angle.toLocaleString(LOCALE, { maximumFractionDigits: 2 })}°`;
}

export function shapeText(shape: Shape): string {
  if (shape.kind === "straight") return t("Rak · {v} × {v2}", { v: Math.round(shape.length), v2: Math.round(shape.width) });
  if (shape.kind === "trapezoid") {
    return t("Trapets · {v} × {a}/{b}", { v: Math.round(shape.length), a: Math.round(shape.width_a), b: Math.round(shape.width_b) });
  }
  return t("Kurva · {bendText} · bredd {v}", { bendText: bendText(shape.radius, shape.angle), v: Math.round(shape.width) });
}

export type StatusKind = "godkand" | "matt" | "utkast";

/** Godkänd; Mått klara · inget foto when the gables agree; Utkast while tracks are unknown. */
export function status(module: Pick<ModuleBrief, "status" | "graph" | "photographed">): { text: string; kind: StatusKind } {
  if (module.status === "approved") return { text: t("Godkänd"), kind: "godkand" };
  // A photographed draft (a new version after the photo, the drawing or the landscape) is an Utkast.
  if (module.graph.complete && !module.photographed) return { text: t("Mått klara · inget foto"), kind: "matt" };
  return { text: t("Utkast"), kind: "utkast" };
}

const MONTHS = {
  sv: ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
};

/** "i dag 13:04", or "30 okt", or "30 okt 2025" another year. */
export function dateText(iso: string, now: Date = new Date()): string {
  const when = new Date(iso);
  const time = `${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
  if (when.toDateString() === now.toDateString()) return t("i dag {time}", { time });
  const day = `${when.getDate()} ${MONTHS[LANGUAGE][when.getMonth()]}`;
  return when.getFullYear() === now.getFullYear() ? day : `${day} ${when.getFullYear()}`;
}

/** "19 nov 18:20" for the history. */
export function stampText(iso: string): string {
  const when = new Date(iso);
  const time = `${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
  return `${when.getDate()} ${MONTHS[LANGUAGE][when.getMonth()]} ${time}`;
}

/** "19 nov 2026". */
export function dayText(iso: string): string {
  const when = new Date(iso);
  return `${when.getDate()} ${MONTHS[LANGUAGE][when.getMonth()]} ${when.getFullYear()}`;
}

/** The norms' names, as contracts/cad.py's NORM_NAMES; FREMO N in scale N (CAD14). */
export const NORM_NAMES: Record<string, string> = {
  fremo: "FREMO",
  fremo_n: "FREMO N",
  mmm: "MMM",
  usms: "USMS",
  get club() { return t("Klubbens egen"); },
  fremo_spur_0: "FREMO Spur 0",
};

export const VISIBILITY: Record<Visibility, string> = {
  get me() { return t("Bara jag"); },
  get club() { return t("Min klubb"); },
  get all() { return t("Alla i TrainMeet"); },
};

export function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
