// The file chooser, export and both imports through the built page and real CAD, synthetic trials only.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { unexpectedConflicts } from "./konflikter.mjs";

const base = new URL(process.env.PROV_ADRESS ?? "http://127.0.0.1:8095").origin;
assert.ok(["localhost", "127.0.0.1"].includes(new URL(base).hostname));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];
let part = "modulfil · export";
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1280 }, locale: "sv-SE" });
  page.setDefaultTimeout(7500);
  unexpectedConflicts(page, base, () => part, errors);
  page.on("pageerror", () => errors.push("JavaScript-fel"));
  const reads = [];
  page.on("request", (req) => {
    if (req.url().includes("/module-files?")) reads.push(req.url());
    if (req.method() === "POST" && /\/(ai|charge|meter|reserve|hold)(\/|$)/.test(req.url())) errors.push("AI payment");
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(base + "/moduler");
  await button("Provkonto A").click();
  await page.getByRole("heading", { name: /modulbibliotek|Moduler/ }).first().waitFor();
  const api = base + "/api/cad/1";
  const created = await page.request.post(api + "/modules", { data: {
    name: "Kopieringsprovet", shape: { kind: "straight", length: 950, width: 500 }, scale: "H0",
    gables: ["A", "B"].map((end) => ({ end, tracks: [145, 210] })),
  } });
  assert.equal(created.status(), 201);
  const source = await created.json();
  await page.goto(base + "/moduler/" + source.id + "/exportera");
  async function getFile(name) {
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name, exact: true }).click()]);
    return { name: download.suggestedFilename(), buffer: await readFile(await download.path()), mimeType: "application/octet-stream" };
  }
  const file = await getFile("Ladda ner TrainMeet-modul");
  const dxf = await getFile("Ladda ner DXF");
  assert.match(file.name, /\.tm-modul\.json$/);
  assert.match(dxf.name, /\.dxf$/);
  async function choose(label, file) {
    const [picker] = await Promise.all([page.waitForEvent("filechooser"), button(label).click()]);
    await picker.setFiles(file);
    await button("Skapa privat utkast").waitFor();
  }
  for (const [width, label, chosen] of [[1920, "TrainMeet-modul från Exportera", file], [390, "DXF-ritning", dxf]]) {
    part = width === 1920 ? "modulfil · import" : "modulfil · DXF";
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1280 });
    await page.goto(base + "/moduler/ny");
    await choose(label, chosen);
    await button("Avbryt").click();
    assert.equal(reads.length, width === 1920 ? 0 : 1);
    await choose(label, chosen);
    if (width === 390) {
      await page.getByLabel("Modulnamn").fill("Min nya ritning");
      await page.getByLabel("Modellskala").selectOption("N");
    }
    const form = page.locator(".cad-filrad");
    assert.ok(await form.evaluate((el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1));
    if (process.env.PROV_BILDER) await form.screenshot({ path: process.env.PROV_BILDER + "/filer-" + width + ".png" });
    const [response] = await Promise.all([page.waitForResponse((res) => res.url().includes("/module-files?")), button("Skapa privat utkast").click()]);
    assert.equal(response.status(), 201);
    const made = await response.json();
    assert.notEqual(made.id, source.id);
    assert.deepEqual([made.visibility, made.version, made.status, made.track_length], ["me", 1, "draft", 1900]);
    assert.equal(made.scale, width === 390 ? "N" : "H0");
    await page.waitForURL(base + "/moduler/" + made.id + "/ritning");
    await page.getByRole("heading", { name: made.name, exact: true }).waitFor();
    await page.getByRole("link", { name: "Öppna Ritningen" }).click();
    await page.getByText("Importerad ritning", { exact: true }).first().waitFor();
    await page.reload();
    await page.getByText("Importerad ritning", { exact: true }).first().waitFor();
    console.log(width, part, "godkänd");
  }
  part = "modulfil · fel enhet";
  assert.equal(reads.length, 2);
  await page.goto(base + "/moduler/ny");
  await choose("DXF-ritning", { ...dxf, buffer: Buffer.from(dxf.buffer.toString("latin1").replace("TRAINMEET UNITS=MM", "OKAND"), "latin1") });
  await button("Skapa privat utkast").click();
  await page.getByRole("alert").filter({ hasText: "millimeter som längdenhet" }).waitFor();
  assert.ok(page.url().endsWith("/moduler/ny"));
  await button("Avbryt").click();
  assert.equal(await page.getByRole("alert").filter({ hasText: "millimeter som längdenhet" }).count(), 0);
  assert.deepEqual(errors, []);
} catch (error) {
  if (errors.length) throw new Error(errors.join(" | "));
  throw error;
} finally {
  await browser.close();
}
