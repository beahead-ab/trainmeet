// Spårplan (#788): two windows and a file that takes time to read.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

export async function waitingParts(page, tkl, screenshot) {
  const plan = await page.context().newPage();
  try {
    await plan.goto(tkl + "/studio/sparplan");
    const pending = plan.locator(".sparplan [role=status]", { hasText: "utkast i Dela stationen" });
    await pending.waitFor();
    assert.equal(await plan.getByLabel("Stationsmodell att importera").isDisabled(), true);
    assert.equal(await plan.getByRole("button", { name: "Ta bort modellen (nivå 0)" }).isDisabled(), true);
    // The owner can still inspect the references and compare the panel.
    await plan.getByRole("button", { name: "Träkvista", exact: true }).press("Enter");
    await plan.locator(".sparplan .ruta h2").first().filter({ hasText: "Träkvista" }).waitFor();
    assert.equal(await plan.getByRole("button", { name: "Använd som min station" }).isDisabled(), true);
    await screenshot(plan, "sparplan-utkast");
  } finally {
    await plan.close();
  }
}

export async function changePlan(page, tkl, screenshot) {
  const api = tkl + "/api/tkl/1";
  const model = api + "/studio/model";
  const view = api + "/studio/sparplan";
  const file = fileURLToPath(new URL("../../../tkl/referens/gardsjo.tkl.json", import.meta.url));
  const read = async () => (await page.request.get(view)).json();
  const reset = await page.request.post(api + "/stallverk/reset", { data: { confirm: true, trains: true } });
  assert.equal(reset.status(), 200);
  const old = await page.context().newPage();
  const errors = [];
  old.on("pageerror", error => errors.push(error.message));
  old.setDefaultTimeout(15000);
  const button = (p, name) => p.getByRole("button", { name, exact: true });
  const reply = (p, url, method) => p.waitForResponse(r => r.url() === url && r.request().method() === method);
  const remove = button(old, "Ta bort modellen (nivå 0)");
  const input = old.getByLabel("Stationsmodell att importera");
  const open = async p => {
    await p.goto(tkl + "/studio/sparplan");
    await button(p, "Ta bort modellen (nivå 0)").waitFor();
  };
  const choose = async (p, name) => {
    await button(p, name).press("Enter");
    await p.locator(".sparplan .ruta h2").first().filter({ hasText: name }).waitFor();
  };
  const use = async (name, id) => {
    await choose(page, name);
    const changed = reply(page, api + "/referens/" + id + "/use", "POST");
    await button(page, "Använd som min station").press("Enter");
    assert.equal((await changed).status(), 200);
    await page.locator(".sparplan .ruta .overrad", { hasText: "Min station" }).first().waitFor();
    return read();
  };
  const reviewed = async (reply, seen, now) => {
    const response = await reply;
    assert.equal(response.status(), 412);
    assert.equal(response.request().headers()["x-trainmeet-station"], seen.revision);
    const notice = old.locator(".sparplan [role=alert]:focus", { hasText: "Granska Min station" });
    await notice.waitFor();
    assert.equal((await read()).revision, now.revision);
    assert.equal(await button(old, "Min station").getAttribute("aria-pressed"), "true");
    assert.ok(await old.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  try {
    await open(page);
    await open(old);
    const first = await read();
    await old.setViewportSize({ width: 320, height: 700 });
    await choose(old, "Träkvista");
    const second = await use("Charlottendal", "charlottendal");
    const taking = reply(old, api + "/referens/trakvista/use", "POST");
    await button(old, "Använd som min station").press("Enter");
    await reviewed(taking, first, second);
    await old.locator(".sparplan .ruta").first().getByText(new RegExp(second.plan.summary.switches + " växlar")).waitFor();
    await screenshot(old, "sparplan-nyare");

    // Delay the file itself, before there is an HTTP request to intercept.
    await old.evaluate(() => {
      const readText = File.prototype.text;
      File.prototype.text = async function () {
        File.prototype.text = readText;
        await new Promise(resolve => { window.releaseFile = resolve; });
        return readText.call(this);
      };
    });
    await input.setInputFiles(file);
    await old.waitForFunction(() => typeof window.releaseFile === "function");
    assert.equal(await remove.isDisabled(), true);
    const third = await use("Särö", "saro");
    const saving = reply(old, model, "PUT");
    await old.evaluate(() => window.releaseFile());
    await reviewed(saving, second, third);

    const latest = await use("Träkvista", "trakvista");
    await old.route(view, route => route.fulfill({ status: 503, json: { detail: "Tillfälligt avbrott." } }), { times: 1 });
    const dropping = reply(old, model, "DELETE");
    await remove.press("Enter");
    await reviewed(dropping, third, latest);
    assert.equal(await input.isDisabled(), true);
    assert.equal(await old.getByText("Stationen har ingen stationsmodell", { exact: false }).count(), 0);
    await screenshot(old, "sparplan-avbrott");
    await button(old, "Läs in stationen igen").press("Enter");
    await remove.waitFor();
    assert.equal((await read()).revision, latest.revision);

    // Explicit, new choices still work. The same file can be selected again.
    const putting = reply(old, model, "PUT");
    await input.setInputFiles(file);
    const put = await putting;
    assert.equal(put.status(), 200);
    assert.equal(put.request().headers()["x-trainmeet-station"], latest.revision);
    await old.locator(".sparplan .ruta").first().getByText(new RegExp((await put.json()).summary.switches + " växlar")).waitFor();
    const gone = reply(old, model, "DELETE");
    await remove.press("Enter");
    assert.equal((await gone).status(), 200);
    await old.getByText("Stationen har ingen stationsmodell", { exact: false }).waitFor();
    assert.equal((await read()).plan, null);
    // At level 0 the owner can still install the first model. The next
    // signal test needs an interlocking to reset.
    await choose(old, "Träkvista");
    const firstModel = reply(old, api + "/referens/trakvista/use", "POST");
    await button(old, "Använd som min station").press("Enter");
    assert.equal((await firstModel).status(), 200);
    await remove.waitFor();
    console.log("Spårplan stoppade ett äldre stationsval, en långsam fil och en borttagning. Ägaren läste om och valde på nytt.");
    assert.deepEqual(errors, []);
  } finally {
    await old.close();
  }
}
