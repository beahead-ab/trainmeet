// The list in Rita reaches even a short piece between neighbouring cells (#800).
import assert from "node:assert/strict";

export async function reviewThroughLast(page, tkl) {
  const rows = page.getByLabel("Välj förslag att granska");
  const button = name => page.getByRole("button", { name, exact: true });
  const count = await rows.locator("option").count();
  assert.ok(count > 1);
  for (let left = count; left > 0; --left) {
    await button(`Bekräfta förslaget (${left})`).waitFor();
    await button("Visa förslaget").press("Enter");
    const change = page.waitForResponse(r => r.url() === tkl + "/api/tkl/1/studio/rita" && r.request().method() === "PUT");
    await page.locator(".rita-inspektor .gul-rad button:focus").press("Enter");
    assert.equal((await change).status(), 200);
  }
  await page.locator('.rita-status [role="status"]:focus').waitFor();
  assert.equal(await rows.count(), 0);
  assert.equal(await page.locator("svg.rita-rutnat .antagen").count(), 0);
  await button("Ångra").press("Enter");
  await button("Bekräfta förslaget (1)").waitFor();
  console.log("Alla", count, "förslag från CAD gick att bekräfta ett i taget. Ångra tog fram det sista igen.");
}

export async function reviewOneByOne(page, tkl, screenshot) {
  const size = page.viewportSize();
  const url = tkl + "/api/tkl/1/studio/rita";
  const get = async () => (await page.request.get(url)).json();
  const rows = page.getByLabel("Välj förslag att granska");
  const button = name => page.getByRole("button", { name, exact: true });
  const marked = page.locator("svg.rita-rutnat .antagen");
  const check = async count => {
    await button(`Bekräfta förslaget (${count})`).waitFor();
    assert.equal(await marked.count(), count);
    assert.equal(await rows.locator("option").count(), count);
    assert.ok(await button("Använd ritningen").isDisabled());
  };
  const save = async name => {
    const change = page.waitForResponse(r => r.url() === url && r.request().method() === "PUT");
    await button(name).press("Enter");
    assert.equal((await change).status(), 200);
  };
  const start = await get();
  const keys = await rows.locator("option").evaluateAll(options => options.map(o => o.value));
  let count = keys.length;
  await check(count);
  const updated = [];
  try {
    const exit = page.locator("svg.rita-rutnat .antagen .utfart").first();
    const ref = await exit.getAttribute("data-ref");
    await exit.click();
    assert.ok((await page.locator(".rita-inspektor .gul-rad").innerText()).includes(ref.slice(5)));
    for (const kind of ["switch", "signal", "piece", "exit"]) {
      const key = keys.find(k => k.startsWith(kind + ":"));
      assert.ok(key, "Förslaget saknar " + kind);
      if (kind === "exit") await page.setViewportSize({ width: 320, height: 700 });
      await rows.selectOption(key);
      await button("Visa förslaget").press("Enter");
      const focus = page.locator(".rita-inspektor .gul-rad button:focus");
      await focus.waitFor();
      const id = key.slice(key.indexOf(":") + 1);
      assert.ok((await page.locator(".rita-inspektor .gul-rad").innerText()).includes(id));
      assert.ok(await focus.evaluate(e => {
        const r = e.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === e &&
          document.documentElement.scrollWidth <= innerWidth;
      }));
      if (kind === "exit") await screenshot(page, "bekrafta-utfarten", false);
      await save("Bekräfta");
      await check(--count);
      assert.ok(await rows.evaluate(el => document.activeElement === el));
      if (kind === "signal") await screenshot(page, "granska-en-i-taget", false);
      updated.push(key);
      if (kind === "switch") {
        await save("Ångra");
        await check(++count);
        assert.deepEqual((await get()).drawing, start.drawing);
        await save("Gör om");
        await check(--count);
      }
    }
    await page.reload();
    await check(count);
    const after = await get();
    const expected = structuredClone(start.drawing.model);
    for (const key of updated) {
      const kind = key.split(":")[0];
      const id = key.slice(kind.length + 1);
      const row = { switch: ["switches", "number"], piece: ["pieces", "id"],
        signal: ["signals", "name"], exit: ["line_exits", "id"] }[kind];
      expected[row[0]].find(item => item[row[1]] === id).origin.confirmed = true;
    }
    assert.deepEqual(after.drawing.model, expected);
    console.log("Fyra enskilda val i Rita, ångra, gör om och omladdning. Kvar att bekräfta", count);
  } finally {
    await page.setViewportSize(size);
  }
}
