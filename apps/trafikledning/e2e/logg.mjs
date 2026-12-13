// Run from the repository root with CHROME_PATH set. Only the local API fixture is used.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const events = Array.from({ length: 30 }, (_, i) => ({
  seq: 30 - i, meet_id: "test", version: i ? 1 : 2, game_day: 1, model_time: "14:32",
  wall_time: new Date(Date.UTC(2026, 11, 12, 16, 42, 59 - i)).toISOString(),
  place: i ? "mb" : "ob", train: i ? "a" : "b", kind: "clearance.reminded",
  data: i ? { count: 1, interval_seconds: 195, leg_at_event: {
    train_number: "41", departure: "Västby", from_place: "vb", arrival: "Mellby", to_place: "mb",
    section: "s1", label: "B", ends_here: false,
  } } : { count: 1 }, actor: { kind: "system" },
}));
const refusal = { place: "mb", what: "Avgång", message: "Klarering saknas.", client_id: "box",
  model_time: "14:31", wall_time: "2026-12-12T16:41:00Z" };

const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [1920, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 1363 } });
    page.setDefaultTimeout(8000);
    const errors = [], files = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("download", (file) => files.push(file.suggestedFilename()));
    // Advance polling explicitly, so a scheduled read cannot consume a simulated change.
    await page.clock.install({ time: new Date("2026-12-12T16:43:00Z") });
    await page.clock.pauseAt(new Date("2026-12-12T16:43:01Z"));
    let run = "a", refusalRun = "a", empty = false, deny = false, revokeAfterRead = false;
    await page.route("**/api/drift/1/**", async (route) => {
      const url = new URL(route.request().url());
      const denied = url.pathname.endsWith("/refusals");
      if (deny && denied) return route.fulfill({ status: 403, json: { detail: "Åtkomst nekad." } });
      const number = url.searchParams.get("number");
      const json = denied ? [refusal] : empty ? [] : events.filter((e) => !number || (e.data.leg_at_event?.train_number ?? "116") === number);
      const headers = { "X-TrainMeet-Run": denied ? refusalRun : run };
      if (denied && revokeAfterRead) deny = true;
      await route.fulfill({ json, headers });
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const summary = (text) => page.getByText(text, { exact: true }).click();
    const download = async (name) => {
      const [file] = await Promise.all([page.waitForEvent("download"), button(name).click()]);
      return readFile(await file.path());
    };
    const live = () => page.getByText("Live", { exact: true }).waitFor();
    const tick = () => page.clock.runFor(5010);
    await page.goto(server.resolvedUrls.local[0] + "apps/trafikledning/e2e/logg.html");
    await live();
    await page.getByText("Visar 13 av 31").waitFor();
    const filter = page.getByRole("combobox", { name: "Tåg" });
    const stations = page.getByRole("combobox", { name: "Driftplats" });
    assert.deepEqual(await filter.locator("option").allTextContents(), ["Alla", "41", "116"]);
    assert.ok((await stations.locator("option").allTextContents()).includes("Västby"));
    assert.match(await page.locator("#log").innerText(), /3 min 15 s utan svar/);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    if (process.env.PROV_BILDER) await page.screenshot({ path: join(process.env.PROV_BILDER, "logg-" + width + ".png"), fullPage: true });
    await button("Visa fler").click();
    await page.getByText("Visar 26 av 31").waitFor();
    await filter.selectOption({ label: "116" });
    await page.getByText("Visar 1 av 1").waitFor();
    await filter.selectOption("");
    await page.getByText("Visar 13 av 31").waitFor();
    await summary("PDF per driftplats");
    assert.ok(await button("Hämta PDF").isDisabled());
    await page.getByRole("combobox", { name: "Driftplats" }).selectOption("mb");
    await page.getByRole("combobox", { name: "Tåg" }).selectOption({ label: "41" });
    await page.getByRole("searchbox").fill("MELLBY påminnelse");
    await page.getByRole("button", { name: /^Klarering och/ }).click();
    await page.getByText("Visar 13 av 29").waitFor();
    await summary("Exportera urvalet");
    const filtered = JSON.parse(await download("Exportera JSON"));
    assert.deepEqual(filtered.map((row) => row.seq), events.slice(1).reverse().map((e) => e.seq));
    const csv = (await download("Exportera CSV")).toString();
    assert.ok(csv.includes("Mellby") && !csv.includes("Östby"));
    await summary("CSV och JSON för hela träffen");
    const whole = JSON.parse(await download("Hela träffen som JSON"));
    assert.deepEqual(whole, [refusal, ...events.slice().reverse()]);
    const allCsv = (await download("Hela träffen som CSV")).toString();
    assert.ok(allCsv.includes("Östby") && allCsv.includes(refusal.message));
    await summary("PDF per driftplats");
    const pdf = await PDFDocument.load(await download("Hämta PDF"));
    assert.match(pdf.getTitle(), /Mellby/);
    assert.ok(pdf.getPageCount() >= 1);

    // Revoked after reading the station but before the PDF can leave the browser.
    revokeAfterRead = true;
    await button("Hämta PDF").click();
    await page.getByText("Åtkomst nekad.", { exact: true }).waitFor();
    assert.equal(files.length, 5);
    revokeAfterRead = deny = false;
    refusalRun = "b";
    await button("Hela träffen som CSV").click();
    await page.getByText(/Körningen har bytts eller kan inte verifieras/).waitFor();
    assert.equal(files.length, 5);
    run = "b";
    await button("Exportera JSON").click();
    await page.getByText(/Träffen har bytts/).waitFor();
    assert.equal(files.length, 5);

    await page.getByRole("combobox", { name: "Tåg" }).selectOption("");
    await page.getByRole("searchbox").fill("");
    await page.getByRole("button", { name: /^Allt/ }).click();
    await live();
    refusalRun = "a";
    await tick();
    await page.getByText("Kontakt saknas").waitFor();
    assert.equal(await page.locator("#log time").count(), 0);
    empty = true;
    refusalRun = run;
    await tick();
    await live();
    await page.getByText("Visar 1 av 1").waitFor();
    await summary("Exportera urvalet");
    assert.deepEqual(JSON.parse(await download("Exportera JSON")), [refusal]);
    assert.deepEqual(errors, []);
    console.log("Logg", width, "filter, export, återkallelse, byte och återhämtning OK");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
