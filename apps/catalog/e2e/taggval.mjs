// CAT-83. A search may hide the selected vehicle in a fleet with more than six vehicles.
import assert from "node:assert/strict";

export async function visibleTagChoices(page, base, screenshot) {
  const size = page.viewportSize();
  const api = base + "/api/catalog/1";
  for (let n = 0; n < 8; n++) {
    const response = await page.request.post(api + "/vehicles", {
      data: { status: "ready", kind: "freight_wagon", litt: "Hbis", number: String(7200 + n) },
    });
    assert.equal(response.status(), 201);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(base + "/blippa");
  await page.getByRole("button", { name: "Skapa en simulerad tagg", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "Sök bland dina fordon" });
  await search.waitFor();
  const link = page.getByRole("button", { name: /^Koppla till / });
  const selected = page.getByRole("radio", { checked: true });
  assert.equal(await selected.count(), 1);
  assert.equal(await link.count(), 1);
  await search.fill("ingen sådan vagn");
  await page.getByText("Inget av dina fordon heter så.").waitFor();
  assert.equal(await selected.count(), 0);
  assert.equal(await link.count(), 0, "Knappen får inte peka på en vagn utanför sökresultatet.");
  await screenshot(page, "tagg-ingen-traff");
  await search.fill("7205");
  await page.getByRole("radio", { name: /^Hbis 7205/ }).check();
  await page.getByRole("button", { name: "Koppla till Hbis 7205" }).click();
  const dialog = page.getByRole("dialog", { name: "Koppla tagg" });
  await dialog.getByText("Koppla taggen till Hbis 7205?", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Avbryt", exact: true }).click();
  await search.fill("7203");
  await page.getByRole("radio", { name: /^Hbis 7203/ }).waitFor();
  assert.equal(await link.count(), 0);
  const response = await page.request.get(api + "/tags/" + new URL(page.url()).pathname.split("/").at(-1));
  assert.equal((await response.json()).outcome, "unknown");
  await page.setViewportSize(size);
}
