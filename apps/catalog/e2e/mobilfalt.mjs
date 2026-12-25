// CAT-27, CAT-201. A focused text field smaller than 16 CSS pixels can zoom a phone's page.
import assert from "node:assert/strict";

export async function mobileForms(page, base, screenshot) {
  const size = page.viewportSize();
  const measure = async (label, atLeast) => {
    await page.evaluate(() => document.fonts.ready);
    for (const [width, height] of [[320, 568], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const result = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const fields = [...document.querySelectorAll("input, textarea, select")]
          .filter(f => f.offsetWidth && !["file", "radio", "hidden", "checkbox"].includes(f.type));
        const failures = fields.filter(f => {
          const rect = f.getBoundingClientRect();
          return parseFloat(getComputedStyle(f).fontSize) < 16 || rect.left < -1 || rect.right > innerWidth + 1;
        });
        return {
          count: fields.length,
          issues: failures.map(f => f.labels?.[0]?.textContent || f.name || f.type),
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      const where = label + " " + width;
      assert(result.count >= atLeast, where + " saknar inmatningsfält.");
      assert.deepEqual(result.issues, [], where + " har fält med liten text eller utanför skärmen.");
      assert(!result.overflow, where + " går att rulla i sidled.");
      if (width === 320) await screenshot(page, "telefon-" + label);
    }
  };
  try {
    for (const [label, address, min] of [
      ["fordon", "/fordon/nytt", 7],
      ["forebild", "/forebilder/ny", 10],
      ["sok", "/forebilder/sok", 2],
      ["platser", "/platser", 1],
    ]) {
      await page.goto(base + address);
      await page.locator("main :is(input,textarea,select):visible").first().waitFor();
      await measure(label, min);
    }
    await page.goto(base + "/traffar");
    await page.getByRole("button", { name: "Ny träff", exact: true }).click();
    await page.getByLabel("Träffens namn", { exact: true }).waitFor();
    await measure("ny-traff", 2);
    await page.getByRole("button", { name: "Avbryt", exact: true }).click();
  } finally {
    await page.setViewportSize(size);
  }
}
