// PLAN-25: the selected visit, not the first one at a given place.
import assert from "node:assert/strict";
import { join } from "node:path";

export async function visits(browser, base) {
  for (const width of [320, 1440]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: width === 320 ? 844 : 980 } });
    page.setDefaultTimeout(6000);
    // The first visit also starts Vite. Keep the shorter limit for interactions.
    page.setDefaultNavigationTimeout(30000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base + "apps/planering/e2e/data.html?besok");
    const search = page.locator("#search");
    const detail = page.locator("#detail");
    const value = name => detail.locator(".par").filter({ has: page.getByText(name, { exact: true }) }).locator(":scope > dd").innerText();
    const check = async label => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.ok(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      if (process.env.PROV_BILDER) {
        await detail.evaluate(el => el.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: join(process.env.PROV_BILDER, "besok-" + label + "-" + width + ".png") });
      }
    };
    await search.fill("VID kanalen");
    const places = page.locator('[aria-labelledby="block-places"] tbody tr');
    assert.equal(await places.count(), 1);
    await places.press("Enter");
    assert.equal(await detail.locator("h2").innerText(), "Mly · Mellby");
    assert.equal(await value("Alias"), "Vid kanalen, Mellby C");
    assert.equal(await value("Tågbesök"), "65");
    await check("alias");

    await search.fill("8572");
    await page.locator("#blocks button").filter({ hasText: "Tågbesök" }).press("Enter");
    const calls = page.locator('[aria-labelledby="block-calls"] tbody tr');
    assert.equal(await calls.count(), 7);
    await calls.first().press("Enter");
    assert.equal(await value("Från"), "–");
    assert.equal(await value("Sorttid"), "23:40");
    await calls.nth(1).press("Enter");
    assert.equal(await value("Sort"), "Ej uppehåll");
    await calls.nth(2).press("Enter");
    assert.equal(await value("Från"), "Eku · Ekudden");
    assert.equal(await value("Till"), "Trp · Torp");
    assert.equal(await value("Sorttid"), "23:54");
    await calls.nth(5).press("Enter");
    assert.equal(await value("Trafikdagar"), "Lör");
    assert.equal(await value("Från"), "Öby · Östby");
    assert.equal(await value("Till"), "Sjö · Sjöhagen");
    assert.equal(await value("Sorttid"), "00:23 +1");
    await check("ater");
    const arrival = calls.nth(5).getByLabel(/^Ankomst/);
    await arrival.fill("00:24");
    await arrival.press("Enter");
    assert.equal(await value("Sorttid"), "00:24 +1");
    await calls.last().press("Enter");
    assert.equal(await value("Till"), "–");
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Mellby · alias, 65 besök och två olika vägar för 8572 före och efter midnatt");
}
