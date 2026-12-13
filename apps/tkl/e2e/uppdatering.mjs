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
try {
  if (process.env.PROV_BILDER) await mkdir(process.env.PROV_BILDER, {recursive:true});
  for (const width of [1920, 390, 320]) {
    const page = await browser.newPage({ colorScheme: width === 320 ? "light" : "dark", viewport: { width, height: width === 1920 ? 1200 : 844 } });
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
