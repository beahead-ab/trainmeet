// Two owners of the same draft. No commands to a real layout.
import assert from "node:assert/strict";

export async function concurrentParts(page, tkl, screenshot) {
  const url = tkl + "/api/tkl/1/studio/dela";
  const get = async () => (await page.request.get(url)).json();
  const first = await get();
  const initial = first.parts[0].name;
  assert.ok(first.revision);
  const old = await page.context().newPage();
  const errors = [];
  old.on("pageerror", error => errors.push(error.message));
  old.setDefaultTimeout(12000);
  const name = p => p.getByLabel("Delens namn");
  const button = text => old.getByRole("button", { name: text, exact: true });
  const reply = (p, method) => p.waitForResponse(r =>
    r.url() === (method === "POST" ? url + "/use" : url) && r.request().method() === method);
  const write = async text => {
    const [answer] = await Promise.all([reply(page, "PUT"), name(page).fill(text)]);
    assert.equal(answer.status(), 200);
    await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
    return (await answer.json()).revision;
  };
  const reviewed = async (before, change, text) => {
    const failed = await change;
    assert.equal(failed.status(), 412);
    assert.equal(failed.request().headers()["x-trainmeet-parts"], before);
    const notice = old.getByRole("alert").filter({ hasText: "Granska det nya underlaget" });
    await notice.waitFor();
    await old.locator(".dela-delar").getByRole("button", { name: text, exact: true }).waitFor();
    assert.equal(await notice.evaluate(e => e === document.activeElement), true);
    assert.equal(await name(old).inputValue(), text);
    assert.equal(await button("Spara igen").count(), 0);
    const after = await get();
    assert.equal(after.parts[0].name, text);
    assert.equal(after.state, "draft");
  };
  try {
    await old.goto(tkl + "/studio/dela");
    assert.equal(await name(old).inputValue(), initial);
    const second = await write("Södra");
    const use = reply(old, "POST");
    await button("Använd").press("Enter");
    await reviewed(first.revision, use, "Södra");
    const third = await write("Västra");
    const drop = reply(old, "DELETE");
    await button("Släng utkastet").press("Enter");
    await reviewed(second, drop, "Västra");
    await old.setViewportSize({ width: 320, height: 700 });

    // Pause the PUT after it left the browser, then enter another name. Neither may
    // be sent with the revision of the change in the main window.
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let count = 0;
    const hold = async route => {
      if (route.request().method() === "PUT" && ++count === 1) await held;
      return route.continue();
    };
    await old.route(url, hold);
    const saving = reply(old, "PUT");
    try {
      const sent = old.waitForRequest(r => r.url() === url && r.method() === "PUT");
      await name(old).fill("Västra gamla");
      await sent;
      await name(old).fill("Köat namn");
      await write("Norra");
    } finally {
      release();
    }
    await reviewed(third, saving, "Norra");
    assert.equal(count, 1);
    await old.unroute(url, hold);
    await screenshot(old, "dela-nyare");
    assert.ok(await old.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const active = await old.locator(".dela-delar button").first().boundingBox();
    assert.ok(active && active.y > 55 && active.y + active.height < 630);

    // The conflict is real, only the refresh fails. An older view cannot be saved.
    await write(initial);
    const outage = async route => route.request().method() === "GET"
      ? route.fulfill({ status: 503, json: { detail: "Tillfälligt avbrott" } })
      : route.continue();
    await old.route(url, outage);
    const stopped = reply(old, "DELETE");
    await button("Släng utkastet").press("Enter");
    assert.equal((await stopped).status(), 412);
    await button("Läs in igen").waitFor();
    assert.equal(await button("Använd").count(), 0);
    assert.equal(await button("Spara igen").count(), 0);
    await old.unroute(url, outage);
    await button("Läs in igen").press("Enter");
    assert.equal(await name(old).inputValue(), initial);
    await old.getByRole("alert").filter({ hasText: "Granska det nya underlaget" }).waitFor();
    assert.equal((await get()).parts[0].name, initial);
    assert.deepEqual(errors, []);
    console.log("Två fönster i Dela stationen. Använd, Släng och en köad ändring stoppades. Läs in igen hämtade senaste förslaget.");
  } finally {
    await old.close();
  }
}
