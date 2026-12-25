import assert from "node:assert/strict";
import { chromium } from "playwright-core";

// The real Hub and a private run. Hold the box code until after the first command,
// then restart and make sure the old response cannot replace the new code.
const origin = new URL(process.env.PROV_ADRESS);
assert.ok(["localhost", "127.0.0.1"].includes(origin.hostname));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({ locale: "sv-SE", viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  let restarted = false;
  await page.route("**/api/provbanan/clients", async route => {
    if (restarted) return route.continue();
    held.resolve();
    await release.promise;
    await route.fulfill({ json: { code: "OLD-RUN", clients: [] } });
    delivered.resolve();
  });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const map = page.locator(".prov .bana-svep");
  const moving = map.locator('[data-leg="t101-nby"]');
  const requested = map.locator(".pratbubbla").filter({ hasText: "101 begärt mot Åsen" });
  await page.goto(new URL("/provbanan", origin).href);
  await click("Starta provkörning");
  await page.locator("#request").waitFor();
  await held.promise;
  assert.match(await page.locator("#leg option:checked").innerText(), /tåg 101 · Norrby/);
  await click("Begär klarering");
  await page.getByRole("button", { name: "Åsen: Ge klart" }).waitFor();
  await requested.waitFor();
  assert.equal(await moving.count(), 0);
  assert.equal(await page.locator("#cases .vem").count(), 1);
  restarted = true;
  await click("Ny provkörning");
  await page.locator("#join-code").waitFor();
  const code = await page.locator("#join-code").innerText();
  release.resolve();
  await delivered.promise;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator("#join-code").innerText(), code);
  assert.equal(await page.locator("#cases .vem").count(), 0);
  // The same hub is reached over HTTP from phones on the meet's network.
  await page.evaluate(() => { delete Crypto.prototype.randomUUID; });
  assert.equal(await requested.count(), 0);
  await page.setViewportSize({ width: 320, height: 740 });
  await map.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click("Begär klarering");
  await requested.waitFor();
  await click("Åsen: Ge klart");
  await requested.waitFor({ state: "detached" });
  assert.equal(await moving.count(), 0);
  await click("Norrby: Avgå");
  await moving.waitFor();
  await click("Visa tåg 101");
  assert.ok(await moving.evaluate(field => {
    const r = field.getBoundingClientRect(), view = field.closest(".bana-svep").getBoundingClientRect();
    return r.left >= view.left && r.right <= view.right;
  }));
  await page.setViewportSize({ width: 1920, height: 1080 });
  assert.ok(await map.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const whole = page.getByRole("button", { name: "Hela banan", exact: true });
  await whole.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Banöversikt" });
  await dialog.locator('[data-leg="t101-nby"]').waitFor();
  assert.equal(await dialog.locator(".stor-tid strong").innerText(), await page.locator("#run-clock").innerText());
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.ok(await whole.evaluate(el => el === document.activeElement));
  await click("Åsen: Ankom");
  await page.getByText("Ankommen", { exact: true }).waitFor();
  assert.equal(await moving.count(), 0);
  assert.ok(await map.locator(".plats-namn").filter({ hasText: "Åsen" }).evaluate(label =>
    [...label.parentNode.querySelectorAll(".tagnummer")].some(n => n.textContent.includes("101"))));
  assert.equal(await page.locator("#join-code").innerText(), code);

  // H51. Two private browsers, no dependence on the meet in Drift.
  const peer = await browser.newPage({ locale: "sv-SE" });
  peer.setDefaultTimeout(7500);
  await peer.goto(new URL("/provbanan", origin).href);
  await peer.locator("#start").click();
  await peer.locator("#request").click();
  await peer.getByRole("button", { name: "Åsen: Ge klart" }).waitFor();
  await peer.locator(".bana-svep .pratbubbla").filter({ hasText: "101 begärt mot Åsen" }).waitFor();
  assert.equal(await requested.count(), 0);
  let starts = 0;
  page.on("request", request => {
    if (request.url().endsWith("/api/provbanan/start")) starts++;
  });
  await click("Starta klockan");
  await page.getByRole("button", { name: "Stanna klockan" }).waitFor();

  const delayed = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const done = Promise.withResolvers();
  let problem = "offline";
  await page.route("**/api/provbanan", async route => {
    if (problem === "offline") return route.abort();
    if (problem === "late") {
      problem = "";
      const previous = await route.fetch();
      delayed.resolve();
      await answer.promise;
      await route.fulfill({ response: previous });
      done.resolve();
      return;
    }
    return route.continue();
  });
  await page.getByText("Senast bekräftad tid").waitFor();
  assert.ok(await page.locator("#toggle-clock").isDisabled());
  assert.equal(await page.locator("#start, #box-link, #join-code").count(), 0);
  problem = "";
  await page.locator("#box-link[href]").waitFor();
  assert.ok(await page.locator("#toggle-clock").isEnabled());
  await page.getByText("Ankommen", { exact: true }).waitFor();

  problem = "late";
  await delayed.promise;
  // Simulate the end of the cookie lifetime only in the first browser.
  await page.context().clearCookies();
  await page.locator("#start").waitFor();
  answer.resolve();
  await done.promise;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator("#run-clock, #join-code, #box-link, #clients, #request, #cases").count(), 0);
  assert.equal(await map.count(), 0);
  assert.equal(starts, 0);
  await click("Starta provkörning");
  await page.getByRole("button", { name: "Starta klockan" }).waitFor();
  assert.equal(await page.locator("#cases .vem").count(), 0);
  assert.equal(starts, 1);
  await peer.reload();
  await peer.getByRole("button", { name: "Åsen: Ge klart" }).waitFor();
  await peer.close();
  console.log("Avbrott, återkomst, avslutad övning, sent svar och separat körning godkända.");
  assert.deepEqual(errors, []);
  console.log("Provbanan: första begäran når Åsen utan boxkod, rätt kod efter omstart, tåg 101 framme");
} finally {
  await browser.close();
}
