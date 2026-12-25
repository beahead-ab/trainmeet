// #649, 02 and 09. Compare the panel in its original viewport and Places on
// an XL for the same station. Never take a shortcut through a smaller deck.
import assert from "node:assert/strict";

export async function panel95(page, firstRows, screenshot) {
  await page.setViewportSize({ width: 1920, height: 1200 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const panel = page.locator("svg.stv-panel.skal-95");
  await panel.waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await firstRows.count(), 3);
  assert.ok(await firstRows.evaluateAll(nodes => nodes.every(node => {
    const rect = node.getBoundingClientRect();
    return rect.top >= 0 && rect.height > 0 && rect.bottom <= innerHeight;
  })), "Tåg, klarering och senaste händelsen behövs i bild 02.");
  assert.ok(await panel.evaluate(svg => {
    const rect = svg.getBoundingClientRect();
    return rect.width > innerWidth * 0.8 && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom < innerHeight;
  }));
  await screenshot(page, "95-1920");
}

export async function placesXL(page, revision, screenshot) {
  await page.setViewportSize({ width: 1572, height: 808 });
  const button = page.getByRole("button", { name: "Stream Deck", exact: true });
  await button.waitFor();
  if (await button.getAttribute("aria-pressed") !== "true") await button.click();
  const panel = page.locator(".sd-panel");
  const before = await revision();
  await panel.getByLabel("Modell").selectOption("xl");
  const deck = panel.locator('.sd-deck[data-model="xl"][data-columns="8"][data-rows="4"]');
  await deck.waitFor();
  const places = deck.getByRole("button", { name: "Läge Platser", exact: true });
  const trains = deck.getByRole("button", { name: "Läge Tågen", exact: true });
  await places.or(trains).waitFor();
  if (await trains.isVisible()) {
    await trains.click();
    await deck.getByRole("button", { name: "Byt läge till Platser", exact: true }).click();
    await places.waitFor();
  }
  await deck.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  const keys = deck.locator(".sd-key");
  assert.equal(await keys.count(), 32);
  const { rows, columns, visible } = await keys.evaluateAll(buttons => {
    const rects = buttons.map(button => button.getBoundingClientRect());
    return {
      rows: new Set(rects.map(r => Math.round(r.y))).size,
      columns: new Set(rects.map(r => Math.round(r.x))).size,
      visible: rects.every(r => r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight),
    };
  });
  assert.deepEqual({ rows, columns, visible }, { rows: 4, columns: 8, visible: true });
  await screenshot(page, "charlottendal-platser-xl");
  assert.equal(await revision(), before, "Modellvalet eller lägesbytet gav en order till stationen.");
}
