import type { PDFDocument } from "pdf-lib";

// Keep the full booklet on this device. Copy selected page content, excluding
// annotations, actions, article threads and page links to other duties.
export async function dutyPages(source: PDFDocument, start: number, end: number): Promise<Uint8Array> {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > source.getPageCount()) {
    throw new RangeError();
  }
  const { PDFDocument, PDFName } = await import("pdf-lib");
  const output = await PDFDocument.create();
  const indices = Array.from({length: end - start + 1}, (_, i) => start - 1 + i);
  for (const index of indices) {
    const node = source.getPage(index).node;
    for (const key of ["Annots", "AA", "B", "Metadata", "PieceInfo", "PresSteps", "AF"]) node.delete(PDFName.of(key));
  }
  for (const page of await output.copyPages(source, indices)) output.addPage(page);
  return output.save();
}
