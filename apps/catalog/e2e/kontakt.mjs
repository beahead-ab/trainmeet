// Startup, a stalled retry and a missing logout reply (CAT-41). A new context keeps
// the login apart from the accounts and photos in the rest of the browser test.
import assert from "node:assert/strict";

export async function testConnection(browser, base, screenshot) {
  const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 320, height: 640 } });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const pending = Promise.withResolvers();
  let reads = 0;
  let logouts = 0;
  const path = "**/api/catalog/1/session";
  await page.clock.install();
  await page.route(path, async route => {
    const method = route.request().method();
    if (method === "DELETE") {
      logouts++;
      const response = await route.fetch();
      assert.equal(response.ok(), true);
      // The server logged the person out. Only the reply was lost.
      return route.abort();
    }
    if (method === "GET") {
      reads++;
      if (reads === 1) return route.abort();
      if (reads === 2) await pending.promise;
    }
    return route.continue();
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const retry = button("Hämta inloggningen igen");
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  try {
    await page.goto(base + "/logga-in?next=/fordon");
    await page.getByRole("alert").filter({ hasText: /Du behöver internet/ }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert(await fits(), "Inloggningen ryms inte i mobilen.");
    await screenshot(page, "kontakt-saknas");
    await retry.press("Enter");
    await page.getByText("Kontrollerar inloggningen …").waitFor();
    await retry.press("Enter");
    await page.clock.fastForward(16_000);
    await page.getByRole("button", { name: "Hämta inloggningen igen", disabled: false }).waitFor();
    pending.resolve();
    assert.equal(reads, 2, "Samma väntande försök skickades igen.");
    await retry.press("Enter");
    await button("Provkonto A").waitFor();
    assert.equal(page.url(), base + "/logga-in?next=/fordon");
    assert.equal(reads, 3);
    await button("Provkonto A").click();
    await page.waitForURL(base + "/fordon");
    await page.setViewportSize({ width: 1280, height: 800 });
    await button("PA, Kontomenyn, Provkonto A").click();
    await button("Logga ut").click();
    await page.getByText(/innan du lämnar enheten/).waitFor();
    assert(!(await page.locator("body").innerText()).includes("Provkonto A"));
    await screenshot(page, "utloggning-utan-svar");
    await retry.click();
    await page.getByText("Logga in för att se din vagnpark.").waitFor();
    assert.equal(logouts, 1, "En kontroll får inte skicka om utloggningen.");
    assert.deepEqual(errors, []);
  } finally {
    pending.resolve();
    await page.context().close();
  }
}
