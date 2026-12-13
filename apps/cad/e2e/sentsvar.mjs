// A slow read after creation must not roll the editor back after the owner's next save (#538).
import assert from "node:assert/strict";

export async function sentSvar(page, { base }) {
  await page.goto(base + "/moduler/ny/trapets");
  const name = page.locator('input[name="namn"]');
  const save = page.getByRole("button", { name: "Spara", exact: true });
  await name.fill("Första utkastet");
  await page.locator('input[name="forskjutning"]').fill("131,5");
  await page.locator('select[name="profil-A"]').selectOption("h0-mmm-enkelspar");
  const read = /\/api\/cad\/1\/modules\/[^/?]+$/;
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  const deadline = setTimeout(() => held.reject(new Error("Modulen lästes inte om efter att den skapades.")), 30000);
  await page.route(read, async route => {
    const response = await route.fetch();
    held.resolve(route.request());
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    const [request] = await Promise.all([held.promise, save.click()]);
    await page.getByRole("heading", { name: "Första utkastet" }).waitFor();
    assert.equal(request.method(), "GET");
    await page.getByRole("link", { name: "Ändra måtten" }).click();
    await name.fill("Andra utkastet");
    await save.click();
    await page.getByRole("heading", { name: "Andra utkastet" }).waitFor();
    await page.getByRole("link", { name: "Ritning", exact: true }).click();
    await page.getByText("Version 2", { exact: true }).waitFor();
    await page.locator("svg.cad-duk-yta").waitFor();
    release.resolve();
    const delayed = await request.response();
    assert.equal(delayed.status(), 200);
    assert.equal((await delayed.json()).version, 1);
    await page.waitForLoadState("networkidle");
    assert.ok(await page.getByText("Version 2", { exact: true }).isVisible(), "Det sena svaret ersatte version 2.");
    assert.ok(await page.getByRole("link", { name: "Andra utkastet" }).first().isVisible());
  } finally {
    clearTimeout(deadline);
    release.resolve();
  }
}
