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
  await page.waitForFunction(() => document.getElementById("join-code").innerText.length > 1);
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
  assert.deepEqual(errors, []);
  console.log("Provbanan: första begäran når Åsen utan boxkod, rätt kod efter omstart, tåg 101 framme");
} finally {
  await browser.close();
}
