// Efter signalprovet i Charlottendal. Fördela en växel i utkastet medan
// tågvägen ligger kvar. Provet får inte ändra den aktiva stationen.
import assert from "node:assert/strict";

export async function borderView(page, tkl, screenshot) {
  const button = name => page.getByRole("button", { name, exact: true });
  const read = async () => (await page.request.get(tkl + "/api/tkl/1/studio/dela")).json();
  const panel = page.locator("svg.dela-svg");
  const owner = page.getByLabel("Ägare för 103");
  await page.setViewportSize({ width: 1600, height: 930 });
  await page.goto(tkl + "/studio/dela");
  await owner.waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.getByLabel("Delens namn").inputValue(), "Rangerbangården");
  const before = await read();
  assert.equal(before.state, "in_use");
  assert.deepEqual(before.parts[0].border.map(b => b.switch), ["103", "132", "144", "164"]);

  const layout = await page.evaluate(() =>
    [".dela-panel-ruta", ".dela-del", ".dela-grans", '.dela [aria-label="Regler"]'].map(selector => {
      const { left, right, top, bottom } = document.querySelector(selector).getBoundingClientRect();
      return { left, right, top, bottom };
    }));
  const [map, part, table, rules] = layout;
  assert.ok(layout.every(box => box.top >= 0 && box.bottom <= 930 && box.right <= 1600));
  assert.ok(map.right <= part.left && part.right <= table.left && table.bottom <= rules.top);
  await screenshot(page, "gransvaxlar");

  for (const [tool, count] of [["Gränsväxlar", 61], ["Gränssignaler", 66]]) {
    await button(tool).press("Enter");
    // Också när två signaler finns vid samma punkt ska båda gå att välja.
    const hits = await panel.evaluate(svg => [...svg.querySelectorAll('g[role="button"]')].map(g => {
      const rect = g.querySelector("circle").getBoundingClientRect();
      const at = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return g.contains(at) ? null : g.getAttribute("aria-label");
    }));
    assert.equal(hits.length, count);
    assert.deepEqual(hits.filter(Boolean), []);
    for (const mode of ["Översikt", "Närbild"]) {
      await button(mode).press("Enter");
      const overlaps = await panel.evaluate(svg => {
        const labels = [...svg.querySelectorAll("text")].map(e => [e.textContent, e.getBoundingClientRect()]);
        return labels.filter(([, a], i) => labels.slice(i + 1).some(([, b]) =>
          a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1
        )).map(([name]) => name);
      });
      assert.deepEqual(overlaps, [], tool + " i " + mode + " har namn som går in i varandra");
    }
    await button("Översikt").press("Enter");
  }

  await button("Område").press("Enter");
  await button("Visa växel 103 på panelen").press("Enter");
  await page.keyboard.press("Tab");
  assert.ok(await owner.evaluate(el => el === document.activeElement));
  await panel.locator('[data-switch="103"].dela-markerad').waitFor();
  await page.locator('[data-border-row="103"].dela-markerad').waitFor();
  await owner.selectOption("part");
  await page.getByText("Utkast, sparat på datorn", { exact: true }).waitFor();
  const draft = await read();
  assert.equal(draft.state, "draft");
  assert.equal(draft.parts[0].border[0].owner, "part");
  assert.deepEqual(draft.checks.filter(c => c.problem), []);
  await page.reload();
  await panel.locator('[data-switch="103"][data-border="part"]').waitFor();
  assert.equal(await owner.inputValue(), "part");

  await page.setViewportSize({ width: 320, height: 700 });
  await page.emulateMedia({ colorScheme: "dark" });
  await button("Gränssignaler").focus();
  await page.keyboard.press("Tab");
  assert.ok(await button("Hoppa till vald del").evaluate(el => el === document.activeElement));
  await page.keyboard.press("Enter");
  assert.ok(await button("Rangerbangården").evaluate(el => el === document.activeElement));
  await button("Närbild").press("Enter");
  // Focus can land behind either menu or at the clipped edge of the inset.
  await button("Gränsväxlar").press("Enter");
  let reached = 0;
  for (let i = 0; i < 100; i++) {
    await page.keyboard.press("Tab");
    const [name, visible] = await page.evaluate(() => {
      const el = document.activeElement;
      const box = el.getBoundingClientRect();
      const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return [el.getAttribute("aria-label") || el.innerText, el.contains(at)];
    });
    assert.ok(visible, "Skymt fokus på " + name);
    if (name?.startsWith("Växel ")) reached++;
    if (name === "Ägare för 164") break;
  }
  assert.equal(reached, 61);
  assert.ok(await page.getByLabel("Ägare för 164").evaluate(el => el === document.activeElement));
  await button("Område").press("Enter");
  for (const id of ["103", "164"]) {
    await button(`Visa växel ${id} på panelen`).press("Enter");
    await page.waitForFunction(number => {
      const ring = document.querySelector(`.dela-svg [data-switch="${number}"].dela-markerad`)?.getBoundingClientRect();
      const pane = document.querySelector(".dela .panel-ram").getBoundingClientRect();
      return ring && ring.left >= pane.left && ring.right <= pane.right && ring.top >= pane.top && ring.bottom <= pane.bottom
        && ring.top > 0 && ring.bottom < innerHeight;
    }, id);
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await screenshot(page, "grans-narbild");
  await button("Släng utkastet").click();
  await page.getByText("Används i Ställverket", { exact: true }).waitFor();
  assert.equal(await owner.inputValue(), "station");
  assert.deepEqual((await read()).parts, before.parts);
  console.log("Dela stationen nådde 61 växlar och 66 signaler. Ägaren följde utkastet. Närbilden följde 103 och 164 vid 320 pixlar.");
}
