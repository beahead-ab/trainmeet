// PLAN-01 and PLAN-07. Follow the two legs of duty 140 through midnight.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";

async function file(page, name, suffix) {
  const pending = page.waitForEvent("download");
  await page.locator("#exports").getByRole("link", { name, exact: true }).click();
  const download = await pending;
  assert.ok(download.suggestedFilename().endsWith(suffix), download.suggestedFilename());
  return readFile(await download.path(), "utf8");
}

async function picture(page, name) {
  if (!process.env.PROV_BILDER) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(process.env.PROV_BILDER, "natt-" + name + ".png"), animations: "disabled" });
}

export async function nightTrain({ page, reader, open, get, path }) {
  await page.locator("#publish:enabled").click();
  await page.locator("#versions tr").filter({ hasText: "Version 1" }).waitFor();
  const version = await get(path + "/versions/1");
  const train = version.trains.find(t => t.number === "91");
  const call = train.calls.find(c => c.place === "p3");
  assert.deepEqual([call.arrival, call.departure, call.day_offset], ["00:01", "00:31", 1]);

  // The day stays visible during editing, but only a clock time is submitted.
  const data = open("data") + "?block=calls&sok=" + encodeURIComponent("91 Munkerød");
  await page.goto(data);
  const row = page.locator('[aria-labelledby="block-calls"] tbody tr').filter({ has: page.getByText(/(?:^| )91$/) });
  await row.getByText("00:31 +1", { exact: true }).waitFor();
  await row.click();
  const input = row.getByLabel(/Avgång.*91 i Munkerød, dygn \+1/);
  assert.equal(await input.inputValue(), "00:31");
  assert.deepEqual(await row.locator(".tid-dygn").allTextContents(), [" +1", " +1"]);
  const detail = page.locator("#detail");
  const field = name => detail.locator(".par").filter({ has: page.getByText(name, { exact: true }) }).locator(":scope > dd");
  await field("Ankomst").getByText("00:01 +1", { exact: true }).waitFor();
  await field("Sorttid").getByText("00:01 +1", { exact: true }).waitFor();
  await field("Avgång").getByText("00:31 +1", { exact: true }).waitFor();
  await picture(page, "besok");
  await page.setViewportSize({ width: 320, height: 844 });
  await input.focus();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await picture(page, "tid");
  await input.fill("0032");
  await input.press("Enter");
  await field("Avgång").getByText("00:32 +1", { exact: true }).waitFor();
  assert.equal(await field("Sorttid").innerText(), "00:01 +1");
  const changed = page.waitForResponse(r => r.url().endsWith(path + "/changes") && r.request().method() === "POST");
  await page.locator("#save:enabled").press("Enter");
  const result = await changed;
  assert.equal(result.status(), 200);
  assert.deepEqual(result.request().postDataJSON().changes, [{ call: call.id, field: "departure", value: "00:32" }]);

  await reader.goto(open("versioner"));
  const select = reader.locator("#export-from");
  await select.waitFor();
  assert.equal(await reader.locator('#exports a[href*="/underlag"]').count(), 0);
  const current = await file(reader, "Köruppdragen", "-utkast-koruppdrag.csv");
  assert.match(current, /140;2;91;Dagl;Munkerød;00:32 \+1;Skovborg;00:47 \+1/);
  await select.selectOption("1");
  const duties = await file(reader, "Köruppdragen", "-v1-koruppdrag.csv");
  assert.match(duties, /140;1;91;Dagl;Göransberg;23:16;Munkerød;00:01 \+1/);
  assert.match(duties, /140;2;91;Dagl;Munkerød;00:31 \+1;Skovborg;00:47 \+1/);
  const csv = await file(reader, "Hela tidtabellen", "-v1-tidtabell.csv");
  assert.ok(csv.includes(";Munkerød;00:01;00:31;+1;1b;"));
  assert.equal(csv.split(";+1;").length - 1, 20);
  assert.deepEqual(JSON.parse(await file(reader, "Paketets JSON", "-v1-paket.json")), version);
  assert.deepEqual(version.clock.stop_reasons, ["Trafikstopp", "Rast", "Tekniskt stopp"]);
  const stations = await file(reader, "Stationstidtabeller", "-v1-stationstidtabeller.html");
  const sheet = await reader.context().browser().newPage({ locale: "sv-SE", javaScriptEnabled: false, viewport: { width: 1160, height: 840 } });
  await sheet.setContent(stations);
  const station = sheet.locator("section").filter({ has: sheet.getByRole("heading", { name: "Munkerød" }) });
  assert.equal(await sheet.locator("thead .utgava").count(), 28);
  assert.equal(await sheet.locator("thead .utgava").filter({ hasText: "Värnamo Moduldagar · Stationstidtabeller · Version 1" }).count(), 28);
  assert.equal(await sheet.locator("tbody tr").count(), 1366);
  const visit = station.getByRole("row").filter({ has: sheet.getByText("91", { exact: true }) });
  assert.deepEqual(await visit.locator(".tid").allTextContents(), ["00:01 +1", "00:31 +1"]);
  await visit.evaluate(el => el.scrollIntoView({ block: "center" }));
  await picture(sheet, "station");
  const output = process.env.PROV_UTSKRIFTER;
  const printed = await sheet.pdf({ format: "A4", path: output && join(output, "stationstidtabeller.pdf") });
  const pdf = await PDFDocument.load(printed);
  assert.ok(pdf.getPageCount() > 28, "Some stations need more than one A4 sheet");
  for (const paper of pdf.getPages()) {
    const { width, height } = paper.getSize();
    assert.ok(Math.abs(width - 595) < 2 && Math.abs(height - 842) < 2);
  }
  await sheet.close();
  assert.deepEqual(await get(path + "/versions/1"), version);
  console.log("Tåg 91 · Munkerød, 00:32 +1 i utkastet och 00:31 +1 i version 1. HTML, två CSV och paketets JSON utan inloggning.");
}
