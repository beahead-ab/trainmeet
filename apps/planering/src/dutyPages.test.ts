import { describe, expect, it } from "vitest";
import { PDFDocument, PDFName } from "pdf-lib";
import { dutyPages } from "./dutyPages";

describe("original duty PDFs (LF13)", () => {
  it("extracts a single range without the other pages, annotation links or metadata", async () => {
    const source = await PDFDocument.create();
    source.setTitle("Booklet");
    const other = source.addPage([600, 800]);
    other.drawText("Outside the selected duty");
    const first = source.addPage([601, 800]);
    first.node.set(PDFName.of("Annots"), source.context.obj([other.ref]));
    source.addPage([602, 800]).drawRectangle({width:200,height:200});
    source.addPage([603, 800]);
    const extracted = await PDFDocument.load(await dutyPages(source, 2, 3));
    expect(extracted.getTitle()).toBeUndefined();
    expect(extracted.getPages().map(p=>p.getWidth())).toEqual([601,602]);
    expect(extracted.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
    expect((await PDFDocument.load(await dutyPages(source, 3, 3))).getPageCount()).toBe(1);
    for (const [a,b] of [[0,2],[2,1],[1,5],[1.5,2],[1,NaN]] as const) {
      await expect(dutyPages(source, a, b)).rejects.toThrow(RangeError);
    }
  });
});
