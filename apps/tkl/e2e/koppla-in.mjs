// Studio steg 2 på stationen som Rita just ritade. Bara låtsas-LocoNet.
import assert from "node:assert/strict";

export async function wiring(page, tkl, screenshot) {
  const where = tkl + "/api/tkl/1/studio/koppla-in";
  const read = async () => (await page.request.get(where)).json();
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const switches = page.locator(".slag").filter({ has: page.locator("summary", { hasText: "Växlar" }) });
  const row = switches.locator("tr.objekt").filter({ has: page.locator("strong", { hasText: /^1$/ }) });
  const change = async address => {
    const change = { kind: "switch", name: "1", address };
    const reply = await page.request.put(where + "/object", { data: change });
    assert.equal(reply.status(), 200);
  };
  await page.goto(tkl + "/studio/koppla-in");
  await switches.locator("summary").press("Enter");
  await row.waitFor();
  const first = await read();
  const original = first.objects.find(o => o.kind === "switch" && o.name === "1");
  assert.equal(original.address, 1);
  assert.ok(first.model_revision);

  // The drawing and the list must address the same object. A key press on
  // the diagram only selects it, even where a physical bus is available.
  const plan = page.getByRole("group", { name: "Stationens spårplan" });
  const filters = page.getByRole("group", { name: "Visa på spårplanen" });
  const marker = plan.getByRole("button", { name: /^Växel 1,/ });
  const selected = page.getByRole("combobox", { name: "Välj växel" });
  const card = page.getByRole("region", { name: "Växel", exact: true });
  await filters.getByRole("button", { name: /^Växlar / }).press("Enter");
  assert.equal(await plan.getByRole("button", { name: /^Signal / }).count(), 0);
  await marker.press("Space");
  assert.equal(await selected.inputValue(), "1");
  assert.equal(await selected.evaluate(e => document.activeElement === e), true);
  assert.equal(await marker.getAttribute("aria-pressed"), "true");
  assert.equal((await read()).question, null);
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 700 });
  await button(page, "Förstora").press("Enter");
  assert.ok(await page.locator(".koppla-bild").evaluate(e => e.scrollWidth > e.clientWidth));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button(page, "Visa hela").press("Enter");
  await button(card, "Ändra adress").press("Enter");
  await card.getByLabel("Återrapport").selectOption("sensors");
  await card.getByLabel("Givare rakt").fill("81");
  await card.getByLabel("Givare avvikande").fill("82");
  await card.getByLabel("Adress", { exact: true }).fill("0");
  await button(card, "Spara").press("Enter");
  await page.getByRole("alert").filter({ hasText: "Adressen är ett heltal" }).waitFor();
  assert.equal(await card.getByLabel("Givare avvikande").inputValue(), "82");
  assert.equal((await read()).model_revision, first.model_revision);
  await button(card, "Stäng").press("Enter");
  await filters.getByRole("button", { name: /^Alla / }).press("Enter");
  await page.setViewportSize(size);
  await plan.getByRole("button", { name: /^Signal / }).first().press("Enter");
  assert.equal(await page.getByRole("combobox", { name: "Välj signal" }).evaluate(e => document.activeElement === e), true);

  // Someone else saves first. Spara must use the revision from Ändra.
  await button(row, "Ändra").press("Enter");
  const editor = page.locator(".redigering");
  await editor.getByLabel("Adress", { exact: true }).fill("52");
  await change(51);
  const [saved] = await Promise.all([
    page.waitForResponse(r => r.url() === where + "/object"),
    button(editor, "Spara").press("Enter"),
  ]);
  assert.equal(saved.status(), 412);
  assert.equal(saved.request().headers()["x-trainmeet-model"], first.model_revision);
  await page.getByRole("alert").filter({ hasText: "Stationen har ändrats" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
  await row.getByText("51", { exact: true }).waitFor();

  await page.getByRole("radio", { name: /Låtsas-LocoNet/ }).check();
  await button(page, "Anslut").press("Enter");
  await button(page, "Koppla från").waitFor();

  // Hold a real poll response during both the answer and disconnect.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let ready;
  const sent = new Promise(resolve => { ready = resolve; });
  let delivered;
  const finished = new Promise(resolve => { delivered = resolve; });
  let captured = false;
  const hold = async route => {
    // The conflict handler must still be able to fetch the current model.
    if (captured) return route.continue();
    captured = true;
    try {
      const response = await route.fetch();
      ready();
      await held;
      await route.fulfill({ response });
    } finally {
      delivered();
    }
  };
  await page.route(where, hold);
  try {
    await marker.press("Enter");
    await button(card, "Lägg om").press("Enter");
    const question = page.getByRole("alertdialog", { name: "Fråga" });
    await question.waitFor();
    assert.equal(await question.evaluate(e => document.activeElement === e), true);
    await plan.locator('[data-fraga="true"]').waitFor();
    await page.clock.fastForward(1100);
    await sent;
    const asked = await read();
    assert.equal(asked.question.address, 51);
    await change(57);
    const [answered] = await Promise.all([
      page.waitForResponse(r => r.url() === where + "/answer"),
      question.locator("button.primar").press("Enter"),
    ]);
    assert.equal(answered.status(), 412);
    await question.waitFor({ state: "detached" });
    await row.getByText("57", { exact: true }).waitFor();
    assert.match(await row.innerText(), /Gul/);
    await card.getByText("57", { exact: true }).waitFor();
    await plan.getByRole("button", { name: /^Växel 1, Gul/ }).waitFor();
    await screenshot(page, "koppla-ny-adress");
    await button(page, "Koppla från").press("Enter");
    await button(page, "Anslut").waitFor();
  } finally {
    release();
    if (captured) await finished;
    await page.unroute(where, hold);
  }
  await page.clock.fastForward(1200);
  assert.equal(await button(page, "Anslut").isVisible(), true);
  assert.equal(await page.getByRole("alertdialog").count(), 0);
  assert.equal((await read()).loconet.connected, false);
  await change(original.default ? null : original.address);
  assert.equal((await read()).model_revision, first.model_revision);
  console.log("Tangentbordet valde växeln och signalen. Den förstorade spårplanen rymdes i sin ruta vid 320 pixlar.");
  console.log("Koppla in stoppade både en gammal adress och ett gammalt svar. Ett sent svar återanslöt inte låtsas-LocoNet.");
}
