// S5, PLAN-01 (#761). Real Data view, no traffic outside the local exercise.
import assert from "node:assert/strict";
import { join } from "node:path";

export async function filterColumns(browser, base) {
  for (const width of [1440, 320]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 320 ? 844 : 980 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(base + "apps/planering/e2e/data.html?filer");
    const block = id => page.locator('[aria-labelledby="block-' + id + '"]');
    const toggle = id => block(id).getByRole("button", { name: /^Kolumnfilter/ });
    const row = id => block(id).locator("tbody tr[tabindex]");
    const field = (id, name) => block(id).getByRole(
      ["Källa", "Säkerhet"].includes(name) ? "combobox" : "searchbox", { name, exact: true },
    );
    const ids = id => row(id).locator("td:first-child").allTextContents();
    const check = async id => {
      await block(id).evaluate(el => {
        const top = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
        window.scrollBy(0, el.getBoundingClientRect().top - Math.max(0, top));
      });
      const bounds = await block(id).getByRole("group").evaluate(el => [el.scrollWidth, el.clientWidth]);
      assert.ok(bounds[0] <= bounds[1] + 1, JSON.stringify(bounds));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "kolumn-" + id + "-" + width + ".png") });
    };

    await toggle("sections").press("Enter");
    await field("sections", "Från").fill("Mellby");
    assert.deepEqual(await ids("sections"), ["C", "E"]);
    assert.equal(await row("places").count(), 8);
    await field("sections", "Till").fill("Sjö");
    assert.deepEqual(await ids("sections"), ["E"]);
    await check("sections");
    await field("sections", "Till").fill("Östby");
    assert.deepEqual(await ids("sections"), ["C"]);
    await page.locator("#filter-source").selectOption("0");
    await page.locator("#filter-certainty").selectOption("sure");
    assert.equal(await row("sections").count(), 0);
    await page.locator("#filter-certainty").selectOption("confirmed");
    assert.deepEqual(await ids("sections"), ["C"]);
    await page.locator("#filter-source").selectOption("");
    await page.locator("#filter-certainty").selectOption("");
    await toggle("sections").press("Space");
    await toggle("places").press("Enter");
    await field("places", "Säkerhet").selectOption({ label: "säker" });
    assert.ok(!(await ids("places")).includes("Eku"), "säker får inte träffa osäker");
    await field("places", "Källa").selectOption({ label: "ST" });
    assert.deepEqual(await ids("places"), ["Vby", "Mly"]);
    await field("places", "Telefon").fill("201");
    await row("places").filter({hasText: "Mly"}).press("Enter");
    await check("places");
    await page.getByLabel("Telefon Mellby").fill("206");
    await page.getByLabel("Telefon Mellby").press("Enter");
    assert.deepEqual(await ids("places"), ["Vby"]);
    await page.locator("#undo").click();
    assert.deepEqual(await ids("places"), ["Vby", "Mly"]);
    await page.locator("#redo").click();
    await block("places").getByRole("button", { name: "Rensa kolumnfilter" }).click();
    assert.equal(await row("places").count(), 8);
    await row("places").filter({hasText: "Mly"}).press("Enter");
    assert.equal(await page.getByLabel("Telefon Mellby").inputValue(), "206");
    assert.deepEqual(await ids("sections"), ["C"]);
    await toggle("sections").press("Enter");
    await page.locator("#clear").click();
    assert.equal(await field("sections", "Till").inputValue(), "");
    assert.equal(await row("sections").count(), 5);
    await page.locator("#blocks button").filter({ hasText: "Tågbesök" }).press("Enter");
    assert.equal(await row("calls").count(), 300);
    await toggle("calls").press("Enter");
    await field("calls", "Tåg").fill("8635");
    assert.equal(await row("calls").count(), 6);
    await field("calls", "Driftplats").fill("Mellby");
    assert.equal(await row("calls").count(), 1);
    await row("calls").press("Enter");
    assert.match(await page.locator("#detail h2").innerText(), /8635.*Mellby/);
    await page.locator("#blocks button").filter({ hasText: "Underlag" }).press("Enter");
    await block("sources").locator("tbody tr").first().press("Enter");
    await page.getByRole("button", {name: "Visa 412 tågbesök"}).press("Enter");
    assert.equal(await row("calls").count(), 300);
    assert.ok(await row("calls").first().evaluate(el => document.activeElement === el));
    assert.equal(await page.getByLabel("Telefon Mellby").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Data · två filter, skilda tabeller, källa, säkerhet, ångra, 412 besök och tangentbord.");
}
