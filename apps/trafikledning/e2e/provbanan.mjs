import assert from "node:assert/strict";
import { chromium } from "playwright-core";

// The real Hub and a private run. Hold the box code until after the first command,
// then restart and make sure the old response cannot replace the new code.
const origin = new URL(process.env.PROV_ADRESS);
assert.ok(["localhost", "127.0.0.1"].includes(origin.hostname));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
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
  await page.goto(new URL("/provbanan", origin).href);
  await click("Starta provkörning");
  await page.locator("#request").waitFor();
  await held.promise;
  assert.match(await page.locator("#leg option:checked").innerText(), /tåg 101 · Norrby/);
  await click("Begär klarering");
  await page.getByRole("button", { name: "Åsen: Ge klart" }).waitFor();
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
  for (const step of ["Begär klarering", "Åsen: Ge klart", "Norrby: Avgå", "Åsen: Ankom"]) await click(step);
  await page.getByText("Ankommen", { exact: true }).waitFor();
  assert.equal(await page.locator("#join-code").innerText(), code);

  // H51. Two private browsers, no dependence on the meet in Drift.
  const peer = await browser.newPage();
  peer.setDefaultTimeout(7500);
  await peer.goto(new URL("/provbanan", origin).href);
  await peer.locator("#start").click();
  await peer.locator("#request").click();
  await peer.getByRole("button", { name: "Åsen: Ge klart" }).waitFor();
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
