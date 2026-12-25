// CAT-83, CAT-94. Missing replies are neither an empty fleet nor a cancelled wait.
import assert from "node:assert/strict";

export async function interruptedTag(page, base, screenshot) {
  const size = page.viewportSize();
  const api = base + "/api/catalog/1";
  async function create(path, data) {
    const response = await page.request.post(api + path, { data });
    assert(response.ok(), path + " " + response.status());
    return response.json();
  }
  const car = await create("/vehicles", { status: "ready", kind: "freight_wagon", litt: "Gbs", number: "7209" });
  await create("/tags/pending", { vehicle: car.id, replace: null });
  const tag = await create("/tags/simulated");
  const lookup = api + "/tags/" + tag.uid;
  const reads = [];
  const writes = [];
  page.on("request", observe);
  function observe(request) {
    if (request.url() === lookup) reads.push(request);
    if (request.method() !== "GET" && request.url().startsWith(api + "/tags")) writes.push(request);
  }

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [name, path] of [["uppslag", lookup], ["vagnparker", api + "/fleets"], ["vantar", api + "/tags/pending"], ["vagnar", api + "/vehicles"]]) {
      await page.route(path, route => route.abort(), { times: 1 });
      await page.goto(base + "/t/" + tag.uid);
      await page.getByRole("alert").waitFor();
      assert.equal(await page.getByText("Du har inga klara fordon att koppla taggen till.").count(), 0);
      assert.equal(await page.getByRole("button", { name: /^Koppla till / }).count(), 0);
      await screenshot(page, "tagg-svar-saknas-" + name);
      await page.getByRole("button", { name: "Försök igen", exact: true }).press("Enter");
      const choose = page.getByRole("button", { name: "Koppla till Gbs 7209", exact: true });
      await choose.waitFor();
      assert(await page.getByRole("radio", { name: /^Gbs 7209/ }).isChecked());
    }
    assert.equal(reads.length, 5, "Ett nytt försök att hämta vagnarna ska inte blippa taggen igen.");
    // A reply still missing after the time limit is retried only at the user's request.
    const late = Promise.withResolvers();
    const seen = page.waitForRequest(api + "/tags/pending");
    await page.clock.install();
    await page.route(api + "/tags/pending", async route => {
      await late.promise;
      await route.continue().catch(() => undefined);
    }, { times: 1 });
    try {
      await page.goto(base + "/t/" + tag.uid);
      await seen;
      await page.clock.fastForward(16_000);
      await page.getByRole("alert").waitFor();
      await page.getByRole("button", { name: "Försök igen", exact: true }).click();
      await page.getByRole("button", { name: "Koppla till Gbs 7209", exact: true }).waitFor();
      assert.equal(reads.length, 6);
    } finally {
      late.resolve();
    }
    await page.getByRole("button", { name: "Koppla till Gbs 7209" }).click();
    const dialog = page.getByRole("dialog", { name: "Koppla tagg" });
    await dialog.getByText("Koppla taggen till Gbs 7209?", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Avbryt", exact: true }).click();
    assert.equal(writes.length, 0, "Ingenting ska kopplas eller ersättas på ett nytt försök.");

    // CAT-89. The other phone removes the link while the first is choosing its replacement.
    const linked = await create("/tags/" + tag.uid + "/link", { vehicle: car.id, confirm: true });
    const old = linked.tags[0].assignment;
    await create("/tags/pending", { vehicle: car.id, replace: old });
    const replacement = await create("/tags/simulated");
    await page.goto(base + "/t/" + replacement.uid);
    const offer = page.getByRole("button", { name: "Koppla till Gbs 7209", exact: true });
    await offer.waitFor();
    const other = await page.context().browser().newPage({ locale: "sv-SE", viewport: { width: 320, height: 640 } });
    try {
      await other.goto(base + "/logga-in");
      await other.getByRole("button", { name: "Provkonto B", exact: true }).click();
      await other.waitForURL(base + "/fordon");
      await other.goto(base + "/fordon/" + car.id);
      const unlink = { name: "Koppla bort", exact: true };
      await other.getByRole("button", unlink).click();
      const confirmation = other.getByRole("dialog", unlink);
      await confirmation.getByText(/från Gbs 7209/).waitFor();
      await screenshot(other, "tagg-bort-fran-andra-telefonen");
      await confirmation.getByRole("button", unlink).click();
      await other.getByText("Ingen tagg än.", { exact: true }).waitFor();
    } finally {
      await other.close();
    }
    await offer.click();
    await page.getByRole("alert").filter({ hasText: "Kopplingen har ändrats. Öppna kortet igen." }).waitFor();
    assert.equal(await dialog.count(), 0, "En inaktuell ersättning får inte bli en ny koppling.");
    assert.equal(writes.length, 0);
    const answer = await page.request.get(api + "/tags/" + replacement.uid);
    assert.equal((await answer.json()).outcome, "unknown");
    await screenshot(page, "tagg-andrad");
  } finally {
    page.off("request", observe);
    await page.setViewportSize(size);
  }
}
