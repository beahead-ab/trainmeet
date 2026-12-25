// TKL15 / #470. The production web app, a simulated local installation and two browsers.
// No actual package downloads, restarts or updates.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = process.env.PROV_TKL ? null : await preview({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, preview: { host: "127.0.0.1", port: 0 },
});
const url = new URL(process.env.PROV_TKL ?? server.resolvedUrls.local[0]);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
// Simulate failure after the launcher accepted an update, a hanging status
// read and an interrupted installation. Never touch a real installation.
async function interruptions(scenario) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: "sv-SE", colorScheme: "dark" });
  page.setDefaultTimeout(5200);
  await page.clock.install();
  const build = "123456abcdef", latest = "abcdef123456";
  const info = { installation: "managed", build, latest, version: "0.1.0", connected: false, state: "idle", message: null };
  let posts = 0, reads = 0, release;
  const hold = new Promise(resolve => { release = resolve; });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/api/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/tkl/1/", "");
    if (path === "program" && req.method() === "POST") {
      posts++;
      assert.deepEqual(req.postDataJSON(), { build, latest });
      info.state = "installing";
      info.message = "Hämtar det nya programmet.";
      if (scenario === "lost") return route.abort("failed");
      if (scenario === "missed") {
        info.state = "idle";
        info.message = null;
        return route.abort("failed");
      }
      if (scenario === "pending") {
        await hold;
        return route.fulfill({ json: { ...info, state: "requested", build } });
      }
      return route.fulfill({ json: info });
    }
    const values = {
      state: { mode: "local", software: "TKL", set_up: true, unlocked: true, station: { name: "Exempelby", station_id: "exb", level: 0 } },
      studio: { versions: [] }, connection: { connected: false }, program: info, hubs: [],
    };
    if (req.method() !== "GET" || !(path in values)) errors.push(req.method() + " " + path);
    if (path === "program") {
      reads++;
      if (scenario === "locked" && posts) return route.fulfill({ status: 401, json: { detail: "Lås upp med PIN." } });
      if (scenario === "manual") return route.fulfill({ json: { ...info, installation: "manual", build: null } });
      if (scenario === "slow" && reads === 1) {
        await hold;
        return route.fulfill({ json: { ...info, latest: build } });
      }
    }
    return route.fulfill({ json: values[path] ?? {} });
  });
  const box = page.locator(".program");
  const button = name => box.getByRole("button", { name, exact: true });
  const update = button("Uppdatera nu");
  const request = page.waitForRequest(r => r.url().endsWith("/program"));
  try {
    await page.goto(url.origin + "/installningar/uppdatering?skarm=2");
    await request;
    if (scenario === "slow") {
      await page.clock.fastForward(16000);
      await box.getByRole("alert").waitFor();
      await button("Läs om").waitFor();
      assert.ok(await update.isDisabled());
      await button("Läs om").press("Enter");
      await box.getByText(latest, { exact: true }).waitFor();
      release();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await update.isEnabled());
      assert.equal(posts, 0);
    } else if (scenario === "manual") {
      await box.getByRole("heading", { name: "Lokal installation" }).waitFor();
      await box.getByText(/Kör du TKL i en egen container/).waitFor();
      assert.equal(await update.count(), 0);
      assert.equal(posts, 0);
    } else if (scenario === "locked" || scenario === "missed") {
      await box.getByText(latest, { exact: true }).waitFor();
      await update.press("Enter");
      const message = scenario === "locked" ? /Lås upp TKL igen/ : /inte bekräftat uppdateringen/;
      await box.getByRole("alert").filter({hasText: message}).waitFor();
      assert.ok(await box.getByRole("button", { name: /Uppdatera/ }).isDisabled());
      if (scenario === "missed") {
        await button("Läs om").press("Enter");
        await box.getByText(latest, { exact: true }).waitFor();
        assert.ok(await update.isEnabled());
      } else {
        await button("Till inloggningen").waitFor();
      }
      assert.equal(posts, 1);
    } else {
      await box.getByText(latest, { exact: true }).waitFor();
      const made = page.waitForRequest(r => r.url().endsWith("/program") && r.method() === "POST");
      await update.press("Enter");
      await made;
      if (scenario === "pending") await page.clock.fastForward(16000);
      await box.getByText("Hämtar det nya programmet.").waitFor();
      assert.equal(await box.getByRole("alert").count(), 0, "Ett gammalt nätfel döljer hur uppdateringen går");
      if (scenario === "rollback") {
        info.state = "failed";
        info.message = "Den förra versionen har startat igen.";
        await page.clock.fastForward(2000);
        await box.getByText(info.message).waitFor();
        await box.getByRole("heading", { name: "Uppdateringen avbröts" }).waitFor();
        assert.ok(await update.isEnabled());
        assert.match(await box.innerText(), /123456abcdef/);
        assert.equal(await button("Läs in den nya versionen").count(), 0);
      } else {
        info.state = "done";
        info.message = "TKL har startat med den nya versionen.";
        info.build = latest;
        await page.clock.fastForward(2000);
        await box.getByText(info.message).waitFor();
        await button("Läs in den nya versionen").waitFor();
        release();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.ok(await update.isDisabled());
        assert.equal(await box.getByRole("alert").count(), 0);
      }
      assert.equal(posts, 1, "En osäker kvittens skickade en ny beställning");
    }
    assert.deepEqual(errors, []);
    if (process.env.PROV_BILDER) await page.screenshot({path: process.env.PROV_BILDER + "/program-" + scenario + ".png", fullPage: true});
    console.log("Uppdatering", scenario, { reads, posts });
  } finally {
    release();
    await page.close();
  }
}

try {
  if (process.env.PROV_BILDER) await mkdir(process.env.PROV_BILDER, {recursive:true});
  for (const scenario of ["lost", "pending", "slow", "rollback", "manual", "missed", "locked"]) await interruptions(scenario);
  for (const width of [1920, 390, 320]) {
    const page = await browser.newPage({ locale: "sv-SE", colorScheme: width === 320 ? "light" : "dark", viewport: { width, height: width === 1920 ? 1200 : 844 } });
    page.setDefaultTimeout(7500);
    const errors = [];
    const posts = [];
    page.on("pageerror", e => errors.push(e.message));
    const build = "123456abcdef", latest = "abcdef123456";
    let mode = "local";
    const info = { installation: "managed", build, latest, version: "0.1.0", connected: false, state: "idle", message: null };
    await page.route("**/api/**", async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname.replace("/api/tkl/1/", "");
      if (path === "program" && mode === "cloud") errors.push("Moln-TKL frågade efter en lokal uppdatering");
      if (path === "program" && req.method() === "POST") {
        posts.push(req.postDataJSON());
        if (info.connected) return route.fulfill({ status: 409, json: { detail: "En annan skärm anslöt till träffen." } });
        info.state = "requested";
        info.message = "Förbereder uppdateringen.";
        return route.fulfill({ json: info });
      }
      const values = {
        state: { mode, software: "TKL 0.1.0", set_up: true, unlocked: true, station: { name: "Exempelby", station_id: "exb", level: 0 } },
        studio: { versions: [] }, connection: { connected: info.connected }, hubs: [], program: info,
      };
      if (req.method() !== "GET" || !(path in values)) errors.push(req.method() + " " + path);
      return route.fulfill({ json: values[path] ?? {} });
    });
    await page.goto(url.origin + "/installningar?skarm=2");
    const update = page.getByRole("button", { name: "Uppdatera nu" });
    if (width === 1920) await page.getByRole("button", { name: "Ny version finns" }).click();
    else await page.getByRole("button", { name: "Uppdatering", exact: true }).click();
    await update.waitFor();
    assert.equal(new URL(page.url()).searchParams.get("skarm"), "2");
    assert.ok(await update.isEnabled());
    assert.match(await page.locator(".program").innerText(), /123456abcdef[\s\S]*abcdef123456/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.PROV_BILDER) await page.screenshot({path: process.env.PROV_BILDER + "/program-" + width + ".png", fullPage: true});
    info.connected = true;
    await update.click();
    await page.getByText("En annan skärm anslöt till träffen.").waitFor();
    assert.ok(await update.isDisabled());
    await page.reload();
    await page.getByText("Koppla från träffen innan du uppdaterar TKL.").waitFor();
    assert.ok(await update.isDisabled());
    if (process.env.PROV_BILDER) await page.screenshot({path: process.env.PROV_BILDER + "/program-traff-" + width + ".png", fullPage: true});
    assert.equal(posts.length, 1);
    info.connected = false;
    await page.reload();
    await update.click();
    await page.getByText("Förbereder uppdateringen.").waitFor();
    assert.ok(await page.getByRole("button", {name: "Uppdaterar …"}).isDisabled());
    info.state = "done";
    info.build = latest;
    info.message = "TKL har startat med den nya versionen.";
    await page.getByText(info.message).waitFor();
    assert.ok(await update.isDisabled());
    assert.deepEqual(posts, [{build,latest},{build,latest}]);
    mode = "cloud";
    await page.goto(url.origin + "/installningar");
    await page.getByRole("button", {name:"Skärmar och ljud"}).waitFor();
    assert.equal(await page.getByRole("button",{name:"Uppdatering"}).count(), 0);
    assert.deepEqual(errors, []);
    console.log("TKL",width,"nytt bygge, spärr, gammal flik, omstart, moln OK");
    await page.close();
  }
} finally {
  await browser.close();
  await server?.close();
}
