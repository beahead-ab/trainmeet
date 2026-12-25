import { PDFDocument, PageSizes, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import type { LogEntry } from "./logEntries";
import { logTime } from "./drift";
import { LOCALE, t } from "./i18n";

// Drift's place filter also returns events on the other end of the line. The printable
// station record, unlike the interactive view, is restricted to that station itself.
export function atStation(rows: LogEntry[], place: string) {
  return rows.filter((row) => place && (row.event ?? row.refusal).place === place);
}

function wrap(text: string, width: number, font: PDFFont, size: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && font.widthOfTextAtSize(line + " " + word, size) <= width) {
      line += " " + word;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    let used = 0;
    for (const char of word) {
      const advance = font.widthOfTextAtSize(char, size);
      if (used + advance > width) {
        lines.push(line);
        line = "";
        used = 0;
      }
      line += char;
      used += advance;
    }
  }
  return [...lines, line];
}

/** Generate on demand in the browser, including on an offline Pi. Keep text searchable,
 * repeat headings, and split long entries across pages instead of dropping the tail. */
export async function stationPdf(rows: LogEntry[], place: string, name: string, meet: string) {
  const local = atStation(rows, place).reverse();
  if (!local.length) throw new Error(t("Inga egna händelser för driftplatsen."));
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const charset = new Set(regular.getCharacterSet());
  // Helvetica covers Swedish and the rest of WinAnsi. Preserve other code points as
  // explicit codes instead of failing the entire document on e.g. an emoji in a name.
  function printable(value: string) {
    return Array.from(value.normalize("NFC").replace(/\s+/g, " "), (ch) => {
      const code = ch.codePointAt(0)!;
      return charset.has(code) ? ch : "[U+" + code.toString(16).toUpperCase() + "]";
    }).join("");
  }
  doc.setTitle("TrainMeet · " + name + " · " + meet);
  const [width, height] = PageSizes.A4;
  const ink = rgb(0.08, 0.13, 0.19);
  const muted = rgb(0.26, 0.32, 0.39);
  const columns = [32, 104, 186, 233, 445, width - 24];
  const headings = [t("Speltid"), t("Verklig tid"), t("Tåg"), t("Händelse"), t("Vem")];
  let y = 0;
  function nextPage() {
    const page = doc.addPage(PageSizes.A4);
    page.drawText(t("TRAINMEET    /    DRIFT    /    LOGG"), { x: 32, y: height - 38, font: bold, size: 9, color: muted });
    page.drawText(t("Sida ") + doc.getPageCount(), { x: width - 80, y: height - 38, font: regular, size: 9, color: muted });
    y = height - 66;
    for (const line of wrap(printable(name + "   ·   " + meet), width - 64, bold, 15).slice(0, 4)) {
      page.drawText(line, { x: 32, y, font: bold, size: 15, color: ink });
      y -= 18;
    }
    y -= 12;
    headings.forEach((text, i) => page.drawText(text, { x: columns[i]!, y, font: bold, size: 9, color: muted }));
    page.drawText(t("Äldst först   ·   Verklig tid i ") + Intl.DateTimeFormat().resolvedOptions().timeZone, { x: 32, y: 24, size: 8, font: regular, color: muted });
    y -= 19;
    return page;
  }
  let page = nextPage();
  for (const row of local) {
    const raw = row.event ?? row.refusal;
    const at = new Date(raw.wall_time);
    const date = Number.isFinite(at.getTime()) ? at.toLocaleDateString(LOCALE) : "–";
    const day = row.event ? t("Dag ") + row.event.game_day : "";
    const fields = [logTime(raw) + " " + day, date + " " + row.wall, row.train || "–", row.label + " · " + row.detail, row.who];
    const lines = fields.map((field, i) => wrap(printable(field), columns[i + 1]! - columns[i]! - 10, regular, 9));
    const count = Math.max(...lines.map((cell) => cell.length));
    if (y - Math.min(count, 40) * 12 < 42) page = nextPage();
    page.drawLine({ start: { x: 32, y: y + 11 }, end: { x: width - 32, y: y + 11 }, thickness: 0.5, color: rgb(0.8, 0.83, 0.87) });
    for (let i = 0; i < count; i++) {
      if (y < 42) page = nextPage();
      lines.forEach((cell, j) => {
        const line = cell[i];
        if (line) page.drawText(line, { x: columns[j]!, y, font: regular, size: 9, color: ink });
      });
      y -= 12;
    }
    y -= 9;
  }
  return doc.save();
}
