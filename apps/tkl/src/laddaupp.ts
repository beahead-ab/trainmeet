// Studio › Rita › Ladda upp ritning (#89 del c4, STUDIO-01, STUDIO-03, CAD6): what the panel says
// about a drawing read by TrainMeet CAD. Pure functions, so that the tests read them without a
// browser. The read itself is CAD's; the proposal is Studio's server's (tkl/studio/ritning.py).
import type { DrawingJob, DrawingQuestion, DrawingRead, Upload } from "./api";
import { t } from "./i18n";

export const uploadUnavailable = () => t("Ladda upp ritning kräver internet och inloggning med TrainMeet ID. Rita går alltid.");

/** Whether the way in is open: TKL says why not, and a browser without internet is never. */
export function wayIn(upload: Upload | null, online: boolean): { open: boolean; reason: string | null } {
  if (!online) return { open: false, reason: uploadUnavailable() };
  if (!upload) return { open: false, reason: null };
  return { open: upload.available, reason: upload.available ? null : (upload.reason ?? uploadUnavailable()) };
}

export const working = (job: DrawingJob | null | undefined): boolean => job?.state === "queued" || job?.state === "running";

/** The price before start: a vector page is free, a raster page 12 tokens with TrainMeets AI,
 * nothing without AI or with the account's own AI. */
export function priceText(job: DrawingJob, page: number, ai: boolean): string {
  const chosen = job.pages.find((p) => p.number === page) ?? job.pages[0]!;
  if (chosen.kind === "vector") return t("Gratis: sidan har ritade linjer och text, som koden läser utan AI.");
  if (!ai) return t("Utan AI: gratis. Spåren, växlarna och signalfigurerna läses, men inte texten.");
  if (job.page === page && job.price.why !== "first") return job.price.text;
  return t("{tokens} tokens för sidan när AI:n skriver av texten. Samma sida igen: gratis.", { tokens: chosen.tokens });
}

/** The pages as the chooser shows them. */
export function pageText(job: DrawingJob): string[] {
  return job.pages.map((p) => t("Sida {number}: {v}", { number: p.number, v: p.kind === "vector" ? (p.text ? t("linjer och text") : t("linjer utan text")) : t("bild") }));
}

/** The questions, the legend's first (bildkedjan R3), then the track ends. */
export function inOrder(questions: DrawingQuestion[]): DrawingQuestion[] {
  const rank = (q: DrawingQuestion) => (q.kind === "legend" ? 0 : q.kind === "end" ? 1 : 2);
  return [...questions].sort((a, b) => rank(a) - rank(b));
}

/** The questions that wait for the owner: no answer, and no choice of the code's to stand. */
export function open(read: DrawingRead | null | undefined): DrawingQuestion[] {
  return (read?.questions ?? []).filter((q) => !q.answer && !q.code);
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the read found, in one line. */
export function summaryText(read: DrawingRead): string {
  const s = read.summary;
  return [
    count(s.switches, t("växel"), t("växlar")),
    s.crossings ? count(s.crossings, t("korsning"), t("korsningar")) : null,
    count(s.signals, "signal", t("signaler")),
    count(s.boundaries, t("spårledningsgräns"), t("spårledningsgränser")),
    count(s.line_exits, t("linjeutfart"), t("linjeutfarter")),
    count(s.buffer_stops, t("stoppbock"), t("stoppbockar")),
  ]
    .filter(Boolean)
    .join(", ");
}

/** The choice the owner sees as chosen: their answer, or the code's until they answer. */
export const chosen = (q: DrawingQuestion): string | null => q.answer ?? q.code ?? null;
