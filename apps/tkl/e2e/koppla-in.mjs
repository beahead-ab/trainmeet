// Studio steg 2 på stationen som Rita just ritade. Bara låtsas-LocoNet.
import assert from "node:assert/strict";

export async function wiring(page, tkl, screenshot) {
  const where = tkl + "/api/tkl/1/studio/koppla-in";
  const read = async () => (await page.request.get(where)).json();
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const switches = page.locator(".slag").filter({ has: page.getByRole("heading", { name: "Växlar", exact: true }) });
  const row = switches.locator("tr.objekt").filter({ has: page.locator("strong", { hasText: /^1$/ }) });
  const change = async address => {
    const change = { kind: "switch", name: "1", address };
    const reply = await page.request.put(where + "/object", { data: change });
    assert.equal(reply.status(), 200);
  };
  await page.goto(tkl + "/studio/koppla-in");
  await row.waitFor();
  const first = await read();
  const original = first.objects.find(o => o.kind === "switch" && o.name === "1");
  assert.equal(original.address, 1);
  assert.ok(first.model_revision);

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
    await button(row, "Lägg om").press("Enter");
    const question = page.getByRole("alertdialog", { name: "Fråga" });
    await question.waitFor();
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
  console.log("Koppla in stoppade både en gammal adress och ett gammalt svar. Ett sent svar återanslöt inte låtsas-LocoNet.");
}
