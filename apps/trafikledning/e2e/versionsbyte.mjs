import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
const plan = JSON.parse(readFileSync("contracts/examples/provbanan.meet.json", "utf8"));
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ locale: "sv-SE", viewport: { width, height: 900 } });
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(30000);
    const errors = [];
    let packageRevision;
    await page.route("**/api/drift/1/package", route => {
      if (!packageRevision) return route.fulfill({ status: 404, json: {} });
      return route.fulfill({ headers: { "X-TrainMeet-Revision": packageRevision },
        json: { ...plan, meet: { ...plan.meet, id: "a" } } });
    });
    page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
    const load = async () => {
      await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/versionsbyte.html");
      await page.locator("#switch-open").waitFor();
    };
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const visit = async (id, queued = false) => {
      await page.evaluate(([id, queued]) => window.visit(id, queued), [id, queued]);
      await settle();
    };
    const hold = name => page.evaluate(name => window.hold(name), name);
    const release = async name => {
      await page.waitForFunction(name => window.pending(name), name);
      await page.evaluate(name => window.release(name), name);
      await settle();
    };
    const open = async train => {
      await page.locator("#switch-open").click();
      await page.locator("#switch-go").waitFor();
      assert.equal(await page.locator("#switch-go").innerText(), "Byt när tåg " + train + " är framme");
      assert.equal(await page.locator("#switch-changes [aria-pressed=true]").innerText(), "Behåll");
    };
    const closed = async () => {
      await page.locator("#switch-open").waitFor();
      assert.equal(await page.locator("#switch-open").innerText(), "Byt till version 2");
      assert.equal(await page.locator("#switch-go,#switch-force,#switch-force-now,#switch-waits").count(), 0);
    };
    await load();
    await visit("a-conflict");
    await open("41");
    const choices = page.locator("#switch-changes");
    await choices.getByText("Går inte att behålla.", { exact: false }).waitFor();
    const proceed = page.locator("#switch-go");
    const force = page.locator("#switch-force-now");
    assert.ok(await proceed.isDisabled() && await force.isDisabled());
    await hold("preview");
    const releaseOne = choices.getByRole("button", { name: "Släpp", exact: true });
    await releaseOne.press("Enter");
    await page.getByText("Kontrollerar dina val …").waitFor();
    assert.ok(await proceed.isDisabled() && await force.isDisabled());
    await release("preview");
    assert.ok(await proceed.isEnabled() && await force.isEnabled());
    assert.ok(await releaseOne.evaluate(b => document.activeElement === b));
    // A reply to Behåll may arrive after Släpp has been selected again.
    await hold("preview");
    await choices.getByRole("button", { name: "Behåll", exact: true }).click();
    await page.waitForFunction(() => window.pending("preview"));
    await releaseOne.click();
    await release("preview");
    assert.ok(await proceed.isEnabled() && await force.isEnabled());
    assert.equal(await releaseOne.getAttribute("aria-pressed"), "true");
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    await page.getByRole("button", { name: "Inte nu", exact: true }).click();
    await visit("a1");
    await open("41");
    await page.locator("#switch-changes").getByText("Släpp", { exact: true }).click();
    await hold("now");
    await visit("a1");
    await visit("b1");
    await release("now");
    await closed();
    assert.equal(await page.locator("#title").innerText(), "Träff b");
    await open("999");
    await visit("b2"); // Same meeting, same version, new run.
    await closed();

    await visit("a2");
    await hold("preview");
    await page.locator("#switch-open").click();
    await hold("versions");
    await page.evaluate(() => window.tick(15000));
    await visit("b3");
    await closed();
    await release("versions");
    await release("preview");
    await closed();
    await open("999");
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    await hold("write");
    await page.locator("#switch-go").click();
    await visit("a3", true);
    await page.locator("#switch-force").waitFor();
    await visit("b4");
    await release("write");
    await closed();
    await visit("b5", true);
    await page.locator("#switch-force").click();
    assert.deepEqual(await page.evaluate(() => window.sent), [
      ["switch", { version: 2, revision: "b3", waits_for: ["999"], force: false, drop: [] }],
      ["force", { version: 2, revision: "b5", waits_for: ["999"] }],
    ]);
    await visit("a4");
    await hold("preview");
    await page.locator("#switch-open").click();
    await page.evaluate(() => window.access(false, true));
    await page.locator("#switch").waitFor({ state: "detached" });
    await release("preview");
    assert.equal(await page.locator("#switch").count(), 0);

    await load();
    await hold("preview");
    await page.locator("#switch-open").click();
    await hold("logout");
    await page.locator("#logout").click();
    await release("preview");
    assert.equal(await page.locator("#switch").count(), 0);
    await release("logout");
    assert.deepEqual(await page.evaluate(() => window.sent), []);

    // Same plan, different run. Do not retain the map or accept a stale response.
    packageRevision = "a1";
    await load();
    const map = page.locator(".nu-bana .banoversikt");
    await map.waitFor();
    const outdated = page.waitForResponse("**/api/drift/1/package");
    await visit("a2");
    await (await outdated).finished();
    await settle();
    assert.equal(await map.count(), 0);
    packageRevision = "a3";
    await visit("a3");
    await map.waitFor();
    await page.evaluate(() => window.access(false, true));
    await map.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    // A correction appears after polling, with no switch action to repeat (F5).
    await load();
    await visit("a-f5");
    const panel = page.locator("#plan-corrections");
    await panel.getByText("Version 2 togs direkt · ett rättat tågbesök").press("Enter");
    await panel.getByText("Tåg 105 · Norrby").waitFor();
    assert.match(await panel.innerText(), /avgång 08:00 till 08:10, spår 1 till 2/);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await page.locator("#switch-open").count(), 0);
    await visit("a5");
    await panel.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    // The Pi can make contact between polls. Even if both polls show a silent leader,
    // confirmation is for one interruption only (TRAFIK-08, #898).
    const contact = async (heard, silent) => {
      await page.evaluate(([heard, silent]) => window.contact(heard, silent), [heard, silent]);
      await settle();
    };
    const first = "2026-12-16T08:00:00Z", again = "2026-12-16T08:03:00Z";
    const field = page.locator("#take-over-name"), button = page.locator("#take-over-button");
    await contact(first, 44);
    await page.locator("#leader-title").filter({ hasText: "live" }).waitFor();
    assert.equal(await page.locator(".versionsmeddelande").innerText(), "Planen för a · v1");
    assert.equal(await page.locator("#switch-open").count(), 0);
    assert.equal(await field.count(), 0);
    await contact(first, 45);
    await page.locator("#running-note").filter({ hasText: "Senast bekräftad v1" }).waitFor();
    assert.equal(await page.locator("#switch-open").count(), 0);
    await field.fill("Träff a");
    await contact(first, 48);
    assert.ok(await button.isEnabled());
    await contact(again, 45);
    assert.equal(await field.inputValue(), "");
    assert.ok(await button.isDisabled());
    await field.fill("Träff a");
    let sent;
    await page.route("**/api/drift/1/takeover", async route => {
      sent = [route.request().postDataJSON(), route.request().headers()["x-trainmeet-run"]];
      await route.fulfill({ status: 409, json: { detail: "Hubben fick kontakt igen." } });
    });
    await button.press("Enter");
    const notice = page.locator("#message").filter({ hasText: "Hubben fick kontakt igen." });
    await notice.waitFor();
    assert.deepEqual(sent, [{ confirm: "Träff a", heard: again }, "samma"]);
    await contact("2026-12-16T08:04:00Z", 1);
    await field.waitFor({ state: "detached" });
    assert.ok(await notice.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    await contact("2026-12-16T08:04:00Z", 46);
    assert.equal(await field.inputValue(), "");
    // A silent /versions must not leave the private note on screen forever.
    // Keep the fixture's manual polling intervals. Advance its timeouts only.
    await page.clock.install();
    await load();
    const message = page.locator(".versionsmeddelande");
    await message.nth(1).waitFor();
    assert.deepEqual(await message.allTextContents(), ["Planen för a · v1", "Planen för a · v2"]);
    await hold("versions");
    await page.evaluate(() => window.tick(15000));
    await page.waitForFunction(() => window.pending("versions"));
    await page.clock.fastForward(10000);
    await message.first().waitFor({ state: "detached" });
    await release("versions");
    assert.equal(await message.count(), 0);
    await page.evaluate(() => window.tick(15000));
    await message.nth(1).waitFor();
    assert.deepEqual(await message.allTextContents(), ["Planen för a · v1", "Planen för a · v2"]);
    assert.deepEqual(errors, []);
    console.log("Versionsbyte", width, "poll, sena svar, omstart, väntande byte, rättigheter och utloggning OK");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
