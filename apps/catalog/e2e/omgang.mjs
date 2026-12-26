// Webbläsarprovet för Lägg till flera (#52 del d, CAT-154): den riktiga kön och det riktiga
// godkännandet i webbappen, mot Catalog med en låtsad TrainMeet ID och en låtsad AI
// (catalog/prov_webblasare.py). Inget anropar en AI-leverantör på riktigt.
//
//   CHROME_PATH=/opt/pw-browsers/chromium node apps/catalog/e2e/omgang.mjs
//
// PROV_ADRESS är Catalogs adress (http://127.0.0.1:8090), och PROV_BILDER en mapp för
// skärmbilderna. Catalog ska ha en tom databas (prov_webblasare.py --ny).
//
// Först Lägg till med foto en gång, som Provkonto B: samtycket, förslaget, Spara, och fordonet har
// AI:n som källa till det som sparades som det föreslogs (CAT-64, CAT-136). Sedan Lägg till flera
// som Provkonto A, som har tokens för tre foton: fyra foton i en omgång, kön läser tre och det
// fjärde blir att fylla i för hand med ett besked (CAT-147, CAT-152). Godkänn alla stoppas av det
// tomma fotot, som pekas ut (CAT-150); det fylls i, alla fyra godkänns och står bland fordonen
// med sina bilder.
//
// Sist Utskrift och filer (#56): två filer i kortappens format importeras som utkast och godkänns
// (CAT-186), ett fordon går ut som en fil med EVN delat (CAT-185), kontoexporten är en ZIP
// (CAT-188), och arket med QR-etiketter skrivs ut med littera, nummer och ägarens märkning under
// koden (CAT-184).
//
// Sedan de två andra flödena i CAT-211. En simulerad tagg skapas under Blippa och kopplas till
// Hbis 2253 efter frågan (CAT-83, CAT-96); den som blippar någon annans fordon ser minikortet
// utan plats och säger till ägaren (CAT-100, CAT-113). Och resan: en träff, packlistan, Packa,
// På plats och Hem i telefonen, med blipp och med tryck, var fordonet ställs, samma lista i
// datorn, och Hem, där det som saknas står först med vad någon sa till
// (CAT-174–CAT-181), tills allt är hemma och packlistan arkiveras.
//
// Allra sist Sök på webben (#53 del b), med en låtsad sökning hos mätaren: Provkonto B söker på
// litteran Hbis, ser priset, saldot och samtycket, och får AI:ns förslag med källor per fält,
// där en påhittad källa och ett värde utan belägg är bortsållade (CAT-167, CAT-169). Förslaget
// ändras först, skickas till granskning, och Provkonto C, som är granskare, ser värdet, källan,
// utgivaren och utdraget per fält, och att belägget inte längre stämmer med det ändrade värdet
// (CAT-170). C godkänner, och B ser sökningens 24 tokens komma tillbaka (CAT-172).
//
// Och en delad vagnpark med två personer (delad.mjs): Provkonto D har ingen egen vagn, får titta
// och sedan redigera i Provkonto A:s vagnpark, och står i sin egen igen när delningen tar slut
// (CAT-44–CAT-50). Sist det osparade (osparat.mjs): det som skrivs i formulären står kvar när sidan
// ritas om, och ingen flik och inget Bakåt tar bort det utan en fråga.
import { chromium } from "playwright-core";
import { testConnection } from "./kontakt.mjs";
import { visibleTagChoices } from "./taggval.mjs";
import { interruptedTag } from "./taggavbrott.mjs";
import { mkdirSync } from "node:fs";
import { homeScreen } from "./hemskarm.mjs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { mobileForms } from "./mobilfalt.mjs";
import { sharedFleet } from "./delad.mjs";
import { unsavedForm } from "./osparat.mjs";

const BASE = (process.env.PROV_ADRESS ?? "http://127.0.0.1:8090").replace(/\/+$/, "");
const SHOTS = process.env.PROV_BILDER ?? "";
const CHROME = process.env.CHROME_PATH ?? "";

// --- Fotona: PNG-bilder i färgerna som den låtsade AI:n känner igen ------------------------------

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data) {
  let c = 0xffffffff;
  for (const byte of data) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, sum]);
}

/** A 360×240 photo of one colour, with dark wheels under it. The note makes each run's files new,
 * so that the same file is never already a draft (CAT-149). */
function photo([r, g, b], note) {
  const width = 360;
  const height = 240;
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y += 1) {
    const wheels = y > height * 0.82;
    for (let x = 0; x < width; x += 1) {
      const at = y * row + 1 + x * 3;
      raw[at] = wheels ? 40 : r;
      raw[at + 1] = wheels ? 40 : g;
      raw[at + 2] = wheels ? 40 : b;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("tEXt", Buffer.from(`Comment\0${note}`, "latin1")),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const RUN = `webblasarprovet ${Date.now()}`;
const file = (name, colour) => ({ name, mimeType: "image/png", buffer: photo(colour, RUN) });

/** A file in Tellurian's format as the card app writes it, with what the import reads. Made for the
 * test: no one's data. */
function tellurianFile(name, wagon) {
  const base = {
    Scale: 0,
    OperatorSignature: "NSB",
    VehicleClass: "Rps",
    InteroperatbilityNumber: 31,
    CountryRegistrationNumber: 76,
    VehicleNumber: "393 3 013",
    Epoch: "V",
    ModelManufacturer: "Provmodeller",
    ModelNumber: "R-1",
    IsPassengerWagon: false,
    Description: RUN,
    Owner: { OwnerName: "", ClubName: "", PhoneNumber: "", EmailAddress: "" },
  };
  return { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ ...base, ...wagon })) };
}

// --- Kontrollerna -------------------------------------------------------------------------------

class ProvFel extends Error {}

function check(condition, message) {
  if (!condition) throw new ProvFel(message);
}

let shot = 0;
async function screenshot(page, name, viewport = false) {
  if (!SHOTS) return;
  shot += 1;
  // From the top, so that the sticky header stays where it belongs in the full page.
  if (!viewport) await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(SHOTS, `${String(shot).padStart(2, "0")}-${name}.png`), fullPage: !viewport });
}

/** Catalog's answer to the browser itself, with its cookie. */
const fromCatalog = (page, path) => page.evaluate(async (address) => (await fetch(address)).json(), path);

const heading = (page, name) => page.getByRole("heading", { name, level: 1, exact: true }).waitFor();

async function logIn(page, name) {
  await page.goto(`${BASE}/logga-in`);
  await page.getByRole("button", { name, exact: true }).click();
  await page.waitForURL(`${BASE}/fordon`);
  // Opened again, as when one comes back: the session has the balance and where to buy tokens.
  await page.goto(`${BASE}/fordon`);
  await heading(page, "Fordon");
}

/** One of the ways to add, in the menu under Lägg till fordon. */
async function add(page, way) {
  await page.locator(".cat-meny > summary", { hasText: "Lägg till fordon" }).click();
  await page.locator(".cat-meny").getByRole("link", { name: way, exact: true }).click();
}

/** Every thumbnail on the page has come, from Catalog's own signed addresses (CAT-130). */
async function picturesShown(page, selector, count) {
  await page.waitForFunction(
    ([css, n]) => {
      const found = [...document.querySelectorAll(css)];
      return found.length === n && found.every((image) => image.complete && image.naturalWidth > 0);
    },
    [selector, count],
  );
}

// The page saw an earlier own AI. The server now offers the paid recipient.
// Keep the real multipart POST, consent validation, queue and balance checks.
async function previousOffer(page) {
  await page.route("**/readings/consent*", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: {
      ...json, given: false, version: "photo-old", own_ai: "Provläsare",
      text: "Fotot skickas till Provläsare.", price_per_picture: 0,
    } });
  }, { times: 1 });
}

async function renewedOffer(page, dialog, operation, total) {
  await dialog.getByText("Fotot skickas till Provläsare.").waitFor();
  const refused = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/" + operation));
  await dialog.getByRole("button", { name: "Ja, läs av", exact: true }).click();
  check((await refused).status() === 409, "Catalog godtog föregående AI.");
  await dialog.getByRole("alert").filter({ hasText: "Kontrollera mottagaren och priset." }).waitFor();
  await dialog.getByText(/Anthropic, utanför EU/).waitFor();
  await dialog.getByText(total, { exact: true }).waitFor();
  await screenshot(page, operation + "-nytt-pris");
}

async function singlePhoto(page) {
  await logIn(page, "Provkonto B");
  await previousOffer(page);
  await add(page, "Lägg till med foto");
  await heading(page, "Fota fordonet");
  await page.locator('input[type="file"]').setInputFiles(file("rc4.png", [130, 60, 160]));
  await page.getByRole("button", { name: "Läs av 1 bild", exact: true }).click();
  // The first time: what is sent and to whom (CAT-142).
  const dialog = page.getByRole("dialog", { name: "Innan AI:n läser av" });
  await dialog.waitFor();
  await screenshot(page, "foto-samtycke");
  await renewedOffer(page, dialog, "readings", "12 tokens");
  await dialog.getByRole("button", { name: "Ja, läs av", exact: true }).click();
  await heading(page, "Stämmer det här?");
  check((await page.getByLabel("Littera", { exact: true }).inputValue()) === "Rc4", "AI:ns littera står inte i formuläret.");
  check((await page.getByLabel("Nummer", { exact: true }).inputValue()) === "1145", "AI:ns nummer står inte i formuläret.");
  check((await page.locator(".cat-formular .cat-pill-ai").count()) === 4, "Förslagen är inte märkta som AI:ns.");
  await screenshot(page, "foto-forslag");
  await page.getByRole("button", { name: "Spara", exact: true }).click();
  await heading(page, "Var bor den?");
  await page.getByText("Fotona är sparade som fordonets bilder.").waitFor();
  await page.getByRole("button", { name: "Klar", exact: true }).click();
  await heading(page, "Rc4 1145 är sparat");
  // Spara sent the reading's id: what was kept as suggested has the AI as its source (CAT-64).
  const list = await fromCatalog(page, "/api/catalog/1/vehicles");
  check(list.total === 1, `Provkonto B har ${list.total} fordon, inte 1.`);
  const [saved] = list.vehicles;
  const sources = JSON.stringify(saved.field_sources);
  check(sources === JSON.stringify({ kind: "ai", litt: "ai", number: "ai", operator: "ai" }), `Källorna är ${sources}.`);
  check(saved.picture !== null, "Fotot blev inte fordonets bild.");
  await screenshot(page, "foto-sparat");
  console.log("Lägg till med foto: samtycket, förslaget, Spara, och AI:n som källa.");
}

async function batch(page) {
  await logIn(page, "Provkonto A");
  await previousOffer(page);
  // 1–2. Four photos in a batch, with tokens for three (CAT-147, CAT-19).
  await add(page, "Lägg till flera");
  await heading(page, "Många foton på en gång");
  await page.locator('input[type="file"]').setInputFiles([
    file("IMG_4410.png", [200, 40, 40]),
    file("IMG_4411.png", [40, 150, 60]),
    file("IMG_4412.png", [40, 80, 200]),
    file("IMG_4413.png", [220, 190, 40]),
  ]);
  const cost = page.locator(".cat-sidokolumn");
  await cost.getByText(/Din egen AI läser av/).waitFor();
  await screenshot(page, "omgang-valda");
  await page.getByRole("button", { name: "Läs av 4 foton", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Innan AI:n läser av" });
  await renewedOffer(page, dialog, "batches", "48 tokens");
  for (const said of ["4 × 12 tokens", "Saldo: 36 tokens · Provkonto", "Saldot räcker inte för den här avläsningen."]) {
    await dialog.getByText(said, { exact: true }).waitFor();
  }
  await dialog.getByRole("button", { name: "Ja, läs av", exact: true }).click();
  await page.waitForURL(/\/fordon\/omgangar\/[0-9a-f-]{36}$/);

  // 3. The queue reads one at a time, in turn (CAT-147); the page follows it.
  await page.waitForFunction(() => document.querySelectorAll(".cat-omgangskort").length === 4 && !document.querySelector(".cat-pill-kort-waiting, .cat-pill-kort-reading"), null, {
    timeout: 60_000,
  });

  // 4. Three with suggestions, and the fourth to fill in by hand, with the message (CAT-152).
  const rows = page.locator(".cat-omgangskort");
  const names = await rows.locator("b").allInnerTexts();
  check(JSON.stringify(names) === JSON.stringify(["Gbs 3087", "Hbis 2253", "Sgns 1209", "Inget ifyllt än"]), `Utkasten är ${names.join(", ")}.`);
  for (const index of [0, 1, 2]) {
    const marked = await rows.nth(index).locator(".cat-aitext").first().innerText();
    check(marked.startsWith("AI-förslag") && marked.includes(`Littera ${names[index].split(" ")[0]}`), `Foto ${index + 1} har inga förslag: ${marked}`);
  }
  check((await rows.nth(3).locator(".cat-pill-ai").count()) === 0, "Det fjärde fotot har förslag.");
  const statuses = await rows.locator(".cat-pill[class*='cat-pill-kort-']").allInnerTexts();
  check(JSON.stringify(statuses) === JSON.stringify(["Klar", "Att kolla", "Klar", "Fyll i själv"]), `Lägena är ${statuses.join(", ")}.`);
  const out = page.getByRole("status").filter({ hasText: "Tokens tog slut. Fotona som är kvar fyller du i för hand, eller köper tokens i TrainMeet ID och läser av dem igen." });
  await out.getByRole("link", { name: "Köp tokens i TrainMeet ID", exact: true }).waitFor();
  await out.getByRole("link", { name: "Använd egen AI", exact: true }).waitFor();
  await page.getByRole("button", { name: "Läs av igen, foto 4", exact: true }).click();
  await dialog.getByText("12 tokens", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Avbryt", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await picturesShown(page, ".cat-omgangskort img.cat-listbild", 4);
  await screenshot(page, "omgang-kon");
  // The batch waits under Fordon until it is approved, and opens again from there.
  const address = page.url();
  await page.getByRole("link", { name: "Fordon", exact: true }).first().click();
  await heading(page, "Fordon");
  const waiting = page.locator(".cat-omgangar");
  await waiting.getByText("4 av 4 foton kvar att godkänna · 2 klara · 2 att kolla · 0 kvar").waitFor();
  // The drafts are not vehicles (CAT-148): the list is empty until they are approved.
  await page.locator(".cat-tom-lista").waitFor();
  check((await page.locator(".cat-tabell tbody tr").count()) === 0, "Utkasten står bland fordonen.");
  await screenshot(page, "omgang-under-fordon");
  await waiting.getByRole("link").click();
  await page.waitForURL(address);
  await rows.nth(3).waitFor();

  // 5. Godkänn alla while the fourth is empty: nothing is approved, and it is named (CAT-150).
  const fourth = await rows.nth(3).getAttribute("id");
  await page.getByRole("button", { name: "Godkänn alla (4)", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Inget godkändes. Ett foto behöver fyllas i eller ändras först." }).waitFor();
  check((await rows.nth(3).getAttribute("class")).includes("cat-stoppad"), "Det tomma fotot pekas inte ut.");
  check((await page.locator(".cat-stoppad").count()) === 1, "Fler än ett foto pekas ut.");
  await rows.nth(3).getByText("Fyll i eller ändra det här fotot.", { exact: true }).waitFor();
  await page.waitForFunction((id) => document.activeElement?.id === id, fourth);
  check((await fromCatalog(page, "/api/catalog/1/vehicles")).total === 0, "Något godkändes ändå.");
  await screenshot(page, "omgang-stoppad");

  // 6. The fourth filled in, in the same form as Lägg till med foto.
  await page.getByRole("button", { name: "Ändra foto 4", exact: true }).click();
  await heading(page, "Foto 4 i omgången");
  await page.getByLabel("Slag", { exact: true }).selectOption("freight_wagon");
  await page.getByLabel("Littera", { exact: true }).fill("Zans");
  await page.getByLabel("Nummer", { exact: true }).fill("7720");
  await page.getByLabel("Bolag", { exact: true }).fill("Green Cargo");
  await screenshot(page, "omgang-fyll-i");
  await page.getByRole("button", { name: "Spara", exact: true }).click();
  await heading(page, "Många foton på en gång");
  await rows.nth(3).locator("b", { hasText: "Zans 7720" }).waitFor();
  check((await page.locator(".cat-stoppad").count()) === 0, "Det ifyllda fotot pekas fortfarande ut.");
  await screenshot(page, "omgang-ifylld");

  // 7–8. Godkänn alla: four vehicles, each with its photo as its picture (CAT-150, CAT-131).
  await page.getByRole("button", { name: "Godkänn alla (4)", exact: true }).click();
  await page.waitForURL(`${BASE}/fordon`);
  await heading(page, "Fordon");
  await page.waitForFunction(() => document.querySelectorAll(".cat-tabell tbody tr").length === 4);
  const listed = await page.locator(".cat-tabell tbody .cat-fordon b").allInnerTexts();
  check(JSON.stringify([...listed].sort()) === JSON.stringify(["Gbs 3087", "Hbis 2253", "Sgns 1209", "Zans 7720"]), `Fordonen är ${listed.join(", ")}.`);
  await picturesShown(page, ".cat-tabell img.cat-listbild", 4);
  check((await page.getByText("Omgångar att gå igenom").count()) === 0, "Omgången står kvar att gå igenom.");
  const vehicles = (await fromCatalog(page, "/api/catalog/1/vehicles")).vehicles;
  const gbs = vehicles.find((vehicle) => vehicle.litt === "Gbs");
  const zans = vehicles.find((vehicle) => vehicle.litt === "Zans");
  check(gbs?.field_sources.litt === "ai" && gbs?.field_sources.number === "ai", "Gbs har inte AI:n som källa.");
  check(zans?.field_sources.litt === "owner", "Det ifyllda fotot har inte ägaren som källa.");
  await screenshot(page, "fordonen");
  console.log("Lägg till flera: fyra foton, tre lästa och ett för hand, stoppat, ifyllt och godkänt.");
}

async function files(page) {
  // 1. Importera från kortappen: two files, each a draft (CAT-186).
  await page.goto(`${BASE}/fordon`);
  await heading(page, "Fordon");
  await add(page, "Importera från kortappen");
  await heading(page, "Filer i kortappens format");
  await page.locator('input[type="file"]').setInputFiles([
    tellurianFile("Rps.json", {}),
    tellurianFile("B7.json", { OperatorSignature: "SJ", VehicleClass: "B7", InteroperatbilityNumber: 50, CountryRegistrationNumber: 74, VehicleNumber: "20-35 123", IsPassengerWagon: true, Scale: 1 }),
  ]);
  await page.getByRole("button", { name: "Importera 2 filer", exact: true }).click();
  const outcome = page.getByRole("status").filter({ hasText: "Så gick importen" });
  await outcome.getByText("2 nya utkast · 0 fanns redan · 0 gick inte", { exact: true }).waitFor();
  check((await outcome.getByText("Typuppgifterna i filen", { exact: false }).count()) === 2, "Importen säger inte att typuppgifterna inte kom med.");
  await screenshot(page, "tellurian-importen");
  // The drafts are not vehicles until they are approved (CAT-148).
  check((await fromCatalog(page, "/api/catalog/1/vehicles")).total === 4, "Utkasten från filerna står bland fordonen.");

  // 2. The drafts in the batch's page, with the EVN joined again, and Godkänn alla (CAT-150).
  await outcome.getByRole("link", { name: "Granska och godkänn", exact: true }).click();
  await heading(page, "Importen från kortappen");
  const rows = page.locator(".cat-omgangskort");
  await rows.nth(1).waitFor();
  const names = await rows.locator("b").allInnerTexts();
  check(JSON.stringify(names) === JSON.stringify(["Rps 31 76 393 3 013-1", "B7 50 74 20-35 123-5"]), `Utkasten är ${names.join(", ")}.`);
  await rows.nth(0).getByText("Från Rps.json", { exact: true }).waitFor();
  await screenshot(page, "tellurian-utkasten");
  await page.getByRole("button", { name: "Godkänn alla (2)", exact: true }).click();
  await page.waitForURL(`${BASE}/fordon`);
  await page.waitForFunction(() => document.querySelectorAll(".cat-tabell tbody tr").length === 6);
  const vehicles = (await fromCatalog(page, "/api/catalog/1/vehicles")).vehicles;
  const rps = vehicles.find((vehicle) => vehicle.litt === "Rps");
  const b7 = vehicles.find((vehicle) => vehicle.litt === "B7");
  check(rps?.field_sources.number === "import" && b7?.scale === "N", "Filernas fordon har inte importen som källa.");
  check(rps?.evn?.text === "31 76 393 3 013-1" && rps.evn.valid, "Rps har inte sitt EVN.");

  // 3. Out again as a file for Tellurian's card app, with the EVN split (CAT-185).
  const wagon = await fromCatalog(page, `/api/catalog/1/vehicles/${b7.id}/tellurian`);
  const split = [wagon.InteroperatbilityNumber, wagon.CountryRegistrationNumber, wagon.VehicleNumber];
  check(JSON.stringify(split) === JSON.stringify([50, 74, "20-35 123"]), `EVN i filen är ${split.join(" | ")}.`);

  // 4. Hämta allt mitt: one ZIP, from the account menu (CAT-188).
  await page.getByRole("button", { name: "PA, Kontomenyn, Provkonto A" }).click();
  const link = page.getByRole("link", { name: "Hämta allt mitt", exact: true });
  check((await link.getAttribute("href")) === "/api/catalog/1/export", "Hämta allt mitt pekar fel.");
  const zip = await page.evaluate(async () => {
    const answer = await fetch("/api/catalog/1/export");
    const start = new Uint8Array(await answer.arrayBuffer()).slice(0, 2);
    return { status: answer.status, type: answer.headers.get("content-type"), start: String.fromCharCode(...start) };
  });
  check(zip.status === 200 && zip.type === "application/zip" && zip.start === "PK", `Kontoexporten är ${JSON.stringify(zip)}.`);
  await page.keyboard.press("Escape");

  // 5. The owner's mark, from the settings under Platser, goes on every label.
  await page.goto(`${BASE}/platser`);
  await heading(page, "Var fordonen bor");
  await page.getByRole("button", { name: "Ändra: Ägarmärkning på etiketten", exact: true }).click();
  await page.getByRole("textbox", { name: "Ägarmärkning på etiketten", exact: true }).fill("PA · Provklubben");
  await page.getByRole("button", { name: "Spara", exact: true }).click();
  await page.getByText("PA · Provklubben", { exact: true }).waitFor();

  // The QR label for Rps on an A4 sheet: made when it is printed, with the litt and the number
  // under the code (CAT-184). The print dialog is the test's own.
  await page.goto(`${BASE}/fordon/etiketter?fordon=${rps.id}`);
  await heading(page, "Etiketter här, kort i kortappen");
  await page.evaluate(() => {
    window.print = () => {
      window.utskrivet = true;
    };
  });
  await page.getByRole("button", { name: "Skriv ut 1 etikett", exact: true }).click();
  await page.waitForFunction(() => window.utskrivet === true);
  const sheet = page.locator(".cat-ark");
  await sheet.locator("figcaption", { hasText: "Rps 3013" }).getByText("PA · Provklubben", { exact: true }).waitFor();
  await picturesShown(page, ".cat-ark img", 1);
  const tags = (await fromCatalog(page, `/api/catalog/1/vehicles/${rps.id}`)).tags;
  check(tags.length === 1 && tags[0].kind === "qr", "Rps fick ingen QR-etikett.");
  // The card is made in the card app: the file is the chosen vehicle's (CAT-185).
  await page.getByLabel("Fordonet till kortet", { exact: true }).selectOption({ label: "B7 123" });
  const fileLink = await page.getByRole("link", { name: "Ladda ner filen", exact: true }).getAttribute("href");
  check(fileLink === `/api/catalog/1/vehicles/${b7.id}/tellurian`, `Filen till kortappen är ${fileLink}.`);
  // On paper only the sheet is seen, in its full size.
  await page.emulateMedia({ media: "print" });
  const paper = await sheet.evaluate((ark) => ({
    zoom: getComputedStyle(ark).zoom,
    code: Math.round((ark.querySelector("img").getBoundingClientRect().width / 96) * 25.4),
    other: [...document.querySelectorAll("h1, .cat-kortappen, .cat-skrivut, .tm-sidhuvud")].filter((el) => el.getClientRects().length).length,
  }));
  await page.emulateMedia({ media: null });
  check(paper.zoom === "1" && paper.code === 30 && paper.other === 0, `Pappret är ${JSON.stringify(paper)}.`);
  await screenshot(page, "etiketterna");
  await fleetWithTags(page);
  console.log("Utskrift och filer: två filer från kortappen godkända, filen ut, kontoexporten och QR-etiketten.");
}

async function fleetWithTags(page) {
  await page.goto(`${BASE}/fordon`);
  const rows = page.locator(".cat-vagnpark tbody tr");
  const rpsRow = rows.filter({ hasText: "Rps 3013" });
  await rpsRow.getByText("QR-etikett", { exact: true }).waitFor();
  await rows.filter({ hasText: "Hbis 2253" }).getByText("Ingen tagg", { exact: true }).waitFor();
  const size = page.viewportSize();
  // The quick filters combine several kinds. A single kind must also be
  // available on the phone and must not clear the selection (CAT-65).
  await rpsRow.getByRole("checkbox").check();
  const filters = page.getByRole("button", { name: /^Fler filter/ });
  await filters.click();
  const kind = page.getByRole("combobox", { name: "Slag" });
  await kind.selectOption("passenger_coach");
  await rpsRow.waitFor({ state: "hidden" });
  await rows.filter({ hasText: "B7" }).first().waitFor();
  await page.getByRole("button", { name: "Avmarkera Rps 3013" }).waitFor();
  await page.setViewportSize({ width: 320, height: 760 });
  await kind.selectOption("multiple_unit");
  await rows.filter({ hasText: "B7" }).first().waitFor({ state: "hidden" });
  await filters.click();
  await page.getByRole("button", { name: /Fler filter · Motorvagn eller tågsätt/ }).waitFor();
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Slagfiltret ryms inte.");
  await screenshot(page, "fordon-vald-typ");
  await filters.click();
  await kind.selectOption("freight_wagon");
  await page.setViewportSize(size);
  await rpsRow.waitFor();
  check(await rpsRow.getByRole("checkbox").isChecked(), "Det dolda fordonet tappade markeringen.");
  await rpsRow.getByRole("checkbox").uncheck();
  await kind.selectOption("all");
  await rows.filter({ hasText: "B7" }).first().waitFor();
  await filters.click();
  for (const width of [1440, 800, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    check(await page.locator(".cat-vagnpark").evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Fordonslistan klipps vid " + width);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Sidan för bred vid " + width);
    if (width > 760) {
      check(await rpsRow.evaluate(row => new Set([...row.cells].map(cell => cell.offsetTop)).size === 1), "Fordonsuppgifterna står på olika rader.");
    }
    await screenshot(page, "fordon-tagg-" + width);
  }
  await page.setViewportSize(size);
  await page.getByRole("link", { name: "Platser", exact: true }).click();
  const place = page.getByRole("textbox", { name: "Ny plats" });
  for (const name of ["Låda 2", "Låda 4"]) {
    await place.fill(name);
    await place.press("Enter");
    await page.getByText(name, { exact: true }).waitFor();
  }
  await page.goto(`${BASE}/fordon`);
  const hbisRow = rows.filter({ hasText: "Hbis 2253" });
  const move = page.getByRole("button", { name: "Flytta 2 valda" });
  const dialog = page.getByRole("dialog", { name: "Flytta till en plats" });
  await rpsRow.getByRole("checkbox").check();
  await hbisRow.getByRole("checkbox").check();
  await move.click();
  await dialog.getByRole("button", { name: "Låda 2" }).click();
  await rpsRow.getByText("Låda 2").waitFor();
  await hbisRow.getByText("Låda 2").waitFor();
  await rpsRow.getByRole("checkbox").check();
  await hbisRow.getByRole("checkbox").check();
  await page.getByRole("searchbox").fill("Rps");
  await page.getByText("Ett valt fordon syns inte i listan.").waitFor();
  const hidden = page.getByRole("button", { name: "Avmarkera Hbis 2253" });
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    check(await hidden.isVisible(), "Ägaren kan inte se och avmarkera Hbis efter sökningen.");
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Urvalet är för brett.");
    check(await page.locator(".cat-huvudknapp").evaluate(el => getComputedStyle(el).position !== "fixed"), "Fotoknappen kan täcka valen.");
    if (width === 320) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await hidden.focus();
      for (let i = 0; i < 4; i++) {
        if (i) await page.keyboard.press("Tab");
        check(await page.evaluate(() => {
          const el = document.activeElement;
          const r = el.getBoundingClientRect();
          return el.closest(".cat-urval") && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }), "En knapp i urvalet döljs av menyn vid Tab.");
      }
      await page.locator(".cat-urval").evaluate(el => el.scrollIntoView({ block: "center" }));
    }
    await screenshot(page, "valt-" + width, width === 320);
    await move.click();
    await dialog.getByText("Hbis 2253", { exact: true }).waitFor();
    await dialog.getByText("Rps 3013", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Låda 4" }).waitFor();
    check(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Valda namn klipps i dialogen.");
    await screenshot(page, "flytta-" + width, width === 320);
    await dialog.getByRole("button", { name: "Avbryt" }).click();
  }
  await hidden.press("Enter");
  check(await page.getByRole("searchbox").evaluate(el => document.activeElement === el), "Fokus försvann med knappen.");
  await page.setViewportSize(size);
  check(!(await hidden.count()), "Det dolda valet är kvar.");
  check(await rpsRow.getByRole("checkbox").isChecked(), "Avmarkera ändrade även Rps.");
  const href = await page.getByRole("link", { name: "Skriv ut etikett för 1 valt fordon" }).getAttribute("href");
  const vehicle = await rpsRow.locator(".cat-fordon").getAttribute("href");
  check(new URL(href, BASE).searchParams.get("fordon") === vehicle.split("/").at(-1), "Etiketten gäller fel fordon.");
  await page.getByRole("button", { name: "Flytta 1 valt fordon" }).press("Enter");
  check(!(await dialog.getByText("Hbis 2253", { exact: true }).count()), "Dialogen har kvar en avmarkerad vagn.");
  await dialog.getByRole("button", { name: "Låda 4" }).click();
  await rpsRow.getByText("Låda 4").waitFor();
  await page.getByRole("searchbox").fill("");
  const hbis = hbisRow.getByRole("checkbox");
  await hbisRow.getByText("Låda 2").waitFor();
  check(!(await hbis.isChecked()), "Hbis valdes på nytt när sökningen togs bort.");
  await rpsRow.getByRole("checkbox").check();
  await hbis.check();
  await page.getByRole("searchbox").fill("Rps");
  await page.getByText("Ett valt fordon syns inte i listan.").waitFor();
  // An older request can finish after the dialog has been closed and reopened.
  const gate = Promise.withResolvers();
  const places = "**/api/catalog/1/places";
  const late = async route => {
    await gate.promise;
    await route.fulfill({ json: [{ id: "old", name: "Gammal låda" }] });
  };
  await page.route(places, late, { times: 1 });
  try {
    const read = page.waitForRequest(places);
    await move.click();
    await dialog.waitFor();
    await read;
    await screenshot(page, "vantar-platser");
    check(!(await dialog.getByRole("button", { name: /Låda [24]|Ingen plats/ }).count()), "Gamla val går att använda medan Catalog väntar.");
    await dialog.getByRole("button", { name: "Avbryt" }).click();
    await move.click();
    await dialog.getByRole("button", { name: "Låda 4" }).waitFor();
    const lateResponse = page.waitForResponse(places);
    gate.resolve();
    await (await lateResponse).finished();
  } finally {
    gate.resolve();
  }
  await page.waitForLoadState("networkidle");
  check(!(await dialog.getByText("Gammal låda").count()), "Det äldre svaret ersatte platserna.");
  await dialog.getByRole("button", { name: "Låda 2" }).waitFor();
  await dialog.getByRole("button", { name: "Avbryt" }).click();
  await page.route(places, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await move.click();
  await dialog.getByRole("alert").waitFor();
  check(!(await dialog.getByRole("button", { name: "Ingen plats" }).count()), "Ingen plats ser ut som det enda valet vid avbrott.");
  await screenshot(page, "avbrott-platser");
  await dialog.getByRole("button", { name: "Försök igen" }).click();
  await dialog.getByRole("button", { name: "Låda 4" }).waitFor();
  await dialog.getByRole("button", { name: "Avbryt" }).click();
  await page.getByRole("button", { name: "Rensa urval" }).press("Enter");
  check(!(await rpsRow.getByRole("checkbox").isChecked()), "Efter Rensa urval är Rps fortfarande vald.");
  await page.getByRole("searchbox").fill("");
  await rows.filter({ hasText: "Hbis 2253" }).waitFor();
  check((await page.locator(".cat-vagnpark input:checked").count()) === 0, "Ett dolt val var kvar.");
  await hbisRow.locator(".cat-fordon").click();
  // The same text can appear in the history. Only the heading is the current place.
  await page.getByRole("heading", { name: "Hemma i Låda 2", exact: true }).waitFor();
  await page.route(places, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.getByRole("button", { name: "Flytta", exact: true }).click();
  await dialog.getByRole("alert").waitFor();
  await dialog.getByRole("button", { name: "Försök igen" }).click();
  await dialog.getByRole("button", { name: "Låda 4" }).click();
  await page.getByRole("heading", { name: "Hemma i Låda 4", exact: true }).waitFor();
  await page.goto(`${BASE}/fordon`);
  await hbisRow.getByText("Låda 4").waitFor();
  console.log("Fordonslistan: QR-etikett, fordon utan tagg och dolt urval efter sökning.");
}

/** A simulated tag, from Blippa to a vehicle that has none (CAT-211). Its address is returned. */
async function simulatedTag(page) {
  // Blippa is a tab in the phone (CAT-114).
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/fordon`);
  await page.getByRole("link", { name: "Blippa", exact: true }).first().click();
  await heading(page, "Blippa");
  await page.getByRole("button", { name: "Skapa en simulerad tagg", exact: true }).click();
  await page.waitForURL(/\/t\/[0-9a-f-]{36}$/);
  await heading(page, "En ny tagg");
  const uid = page.url().split("/").at(-1);
  await page.getByRole("radio", { name: /^Hbis 2253/ }).check();
  await page.getByRole("button", { name: "Koppla till Hbis 2253", exact: true }).click();
  // Nothing is linked before the question is answered (CAT-83).
  const dialog = page.getByRole("dialog", { name: "Koppla tagg" });
  await dialog.getByText("Koppla taggen till Hbis 2253?", { exact: true }).waitFor();
  await screenshot(page, "taggen-fragan");
  await dialog.getByRole("button", { name: "Avbryt", exact: true }).click();
  check((await fromCatalog(page, `/api/catalog/1/tags/${uid}`)).outcome === "unknown", "Taggen kopplades utan ett ja.");
  await page.getByRole("button", { name: "Koppla till Hbis 2253", exact: true }).click();
  await dialog.getByRole("button", { name: "Ja, koppla", exact: true }).click();
  await page.waitForURL(/\/fordon\/[0-9a-f-]{36}/);
  await page.getByText("Simulerad tagg", { exact: false }).first().waitFor();
  await screenshot(page, "taggen-kopplad");
  // Tapped again: the card opens directly (CAT-99).
  const card = new URL(page.url()).pathname;
  await page.goto(`${BASE}/t/${uid}`);
  await page.waitForURL(`${BASE}${card}`);
  await heading(page, "Hbis 2253");
  await page.setViewportSize(size);
  console.log("Taggen: en simulerad tagg kopplad efter frågan, och den öppnar kortet.");
  return uid;
}

/** The trip to the meet, from the pack list until everything is home (CAT-211). */
async function trip(page, uid) {
  // The steps are ticked in the phone, in the other hand (CAT-203).
  const computer = page.viewportSize();
  const phone = { width: 390, height: 844 };
  await page.setViewportSize(phone);
  // 1. The meet and its pack list (CAT-174, CAT-175).
  await page.getByRole("link", { name: "Träffar", exact: true }).first().click();
  await heading(page, "Träffar");
  await page.getByRole("button", { name: "Ny träff", exact: true }).click();
  await page.getByLabel("Träffens namn", { exact: true }).fill("Provträffen");
  await page.getByLabel("Datum", { exact: true }).fill("2027-01-16");
  await page.getByRole("button", { name: "Skapa träffen", exact: true }).click();
  await heading(page, "Packlistan");
  const address = page.url();
  await page.getByRole("button", { name: "Lägg till från vagnparken", exact: true }).click();
  const pack = page.getByRole("dialog", { name: "Packlistan" });
  await pack.getByRole("checkbox", { name: /^Hbis 2253/ }).check();
  await pack.getByRole("checkbox", { name: /^Gbs 3087/ }).check();
  await pack.getByRole("button", { name: "Spara packlistan", exact: true }).click();

  const count = (text) => page.locator(".cat-framstegstext").getByText(text, { exact: true }).waitFor();
  const step = (name) => page.getByRole("group", { name: "Stegen" }).getByRole("button", { name }).click();
  const tap = () => page.locator(".cat-simulerade").getByRole("button", { name: /Hbis 2253$/ }).click();
  const row = (name) => page.locator(".cat-resrad", { hasText: name });
  await count("0 av 2 packade");

  // 2. Packa: one by its tag, one by a press, and a vehicle not on the list by its QR label
  // (CAT-176, CAT-181).
  await tap();
  await page.getByRole("status").filter({ hasText: "Hbis 2253 är bockad i Packa." }).waitFor();
  await row("Gbs 3087").click();
  await count("2 av 2 packade");
  const rps = (await fromCatalog(page, "/api/catalog/1/vehicles")).vehicles.find((vehicle) => vehicle.litt === "Rps");
  const label = (await fromCatalog(page, `/api/catalog/1/vehicles/${rps.id}`)).tags[0].uid;
  await page.getByLabel("Taggens adress eller serienummer", { exact: true }).fill(label);
  await page.locator(".cat-blippa").getByRole("button", { name: "Blippa", exact: true }).click();
  const asking = page.getByRole("alert").filter({ hasText: "står inte på packlistan. Lägga till det?" });
  await asking.waitFor();
  await screenshot(page, "resan-inte-pa-listan");
  await asking.getByRole("button", { name: "Lägg till", exact: true }).click();
  await count("3 av 3 packade");
  await screenshot(page, "resan-packad");

  // 3. På plats.
  await step(/På plats/);
  await heading(page, "På plats");
  await count("0 av 3 på banan");
  await tap();
  // Where it stands, in the owner's own words, or nothing at all.
  await page.getByRole("group", { name: "Var ställer du Hbis 2253?", exact: true }).waitFor();
  await page.getByLabel("Plats, med egna ord", { exact: true }).fill("Bangården, spår 3");
  await screenshot(page, "resan-var");
  await page.locator(".cat-vart").getByRole("button", { name: "Spara", exact: true }).click();
  await row("Hbis 2253").getByText(/^På banan · Bangården, spår 3 /).waitFor();
  await row("Gbs 3087").click();
  await page.getByRole("group", { name: "Var ställer du Gbs 3087?", exact: true }).waitFor();
  await page.getByRole("button", { name: "Bangården, spår 3", exact: true }).click();
  await row("Gbs 3087").getByText(/^På banan · Bangården, spår 3 /).waitFor();
  await row("Rps").click();
  await page.locator(".cat-vart").getByRole("button", { name: "Hoppa över", exact: true }).click();
  await count("3 av 3 på banan");
  await screenshot(page, "resan-pa-plats");
  // Blippa lists what was tapped, and not what was pressed (CAT-182).
  await page.goto(`${BASE}/blippa`);
  const recent = page.locator(".cat-senast li");
  await recent.getByText("På träffen · Bangården, spår 3", { exact: true }).waitFor();
  check((await recent.count()) === 1, "Senast blippat visar annat än det som blippades.");
  await screenshot(page, "blippa-senast");
  // The same list on the computer: the three steps beside each other, and four numbers.
  await page.setViewportSize(computer);
  await page.goto(address);
  await heading(page, "Provträffen");
  const numbers = await page.locator(".cat-siffra b").allInnerTexts();
  check(JSON.stringify(numbers) === JSON.stringify(["3", "3", "0", "0"]), `Siffrorna är ${numbers.join(", ")}.`);
  const line = page.locator(".cat-resan tbody tr", { hasText: "Hbis 2253" });
  check((await line.locator(".cat-stegbock[aria-pressed='true']").count()) === 2, "Hbis är inte bockad i två steg.");
  await line.getByText(/Bangården, spår 3/).waitFor();
  await screenshot(page, "resan-datorn");

  // 4. Someone else taps the wagon: the mini card without its place, and Säg till ägaren.
  await logIn(page, "Provkonto B");
  await page.goto(`${BASE}/t/${uid}`);
  await heading(page, "Hbis 2253");
  const mini = await fromCatalog(page, `/api/catalog/1/tags/${uid}`);
  check(mini.outcome === "private" && !JSON.stringify(mini).includes("Låda"), `Minikortet är ${JSON.stringify(mini)}.`);
  await page.getByLabel("Var står fordonet?", { exact: true }).fill("Den står på bangården");
  await page.getByRole("button", { name: "Säg till ägaren", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Ägaren har fått beskedet." }).waitFor();
  await screenshot(page, "resan-sag-till");

  // 5. Hem: what is missing stands first, with its last tick and what someone said (CAT-179,
  // CAT-180). Then everything is home.
  await logIn(page, "Provkonto A");
  await page.setViewportSize(phone);
  await page.goto(address);
  await step(/Hem/);
  await heading(page, "Dags att åka hem");
  await row("Gbs 3087").click();
  await row("Rps").click();
  await count("2 av 3 i lådan");
  const missing = page.locator(".cat-saknas");
  await missing.getByRole("heading", { name: "Saknas · 1 fordon", exact: true }).waitFor();
  await missing.getByText("Hbis 2253", { exact: true }).waitFor();
  await missing.getByText(/^Senast blippad på Bangården, spår 3 /).waitFor();
  await missing.getByText(/^Någon sa till .*: Den står på bangården$/).waitFor();
  await screenshot(page, "resan-saknas");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Resan är för bred i telefonen.");
  await tap();
  await count("3 av 3 i lådan");
  check((await missing.count()) === 0, "Det saknas fortfarande något när allt är hemma.");
  await screenshot(page, "resan-hemma");

  // 6. Archived: the meet stands among the earlier ones, and everything came home (CAT-182).
  await page.getByRole("button", { name: "Arkivera packlistan", exact: true }).click();
  await page.getByRole("dialog", { name: "Arkivera packlistan" }).getByRole("button", { name: "Arkivera packlistan", exact: true }).click();
  await page.getByText(/^Arkiverad .*Packlistan ändras inte längre/).waitFor();
  await page.getByRole("link", { name: "Träffar", exact: true }).first().click();
  await page.locator(".cat-traffar li", { hasText: "Provträffen" }).getByText(/alla kom hem$/).waitFor();
  await page.setViewportSize(computer);
  console.log("Resan: packad, på plats och hemma, med det som saknades överst och vad någon sa till.");
}

/** The person's balance, as Catalog's consent for the web search says it. */
const balanceOf = async (page) => (await fromCatalog(page, "/api/catalog/1/prototypes/search")).balance;

async function webSearch(page) {
  // 1. Provkonto B, from the catalog: the search's page with the price and the balance.
  await logIn(page, "Provkonto B");
  await page.getByRole("link", { name: "Förebilder", exact: true }).first().click();
  await heading(page, "Förebilder");
  await page.getByRole("link", { name: "Sök på webben", exact: true }).click();
  await heading(page, "Finns typen inte i katalogen än?");
  const before = await balanceOf(page);
  check(before >= 24, `Provkonto B har ${before} tokens, inte nog för en sökning.`);
  const card = page.locator(".cat-sokkort");
  await card.getByText("Sökningen görs med TrainMeets AI och kostar 24 tokens. De kommer tillbaka när förebilden godkänns.", { exact: true }).waitFor();
  await card.getByText(`Saldo: ${before} tokens · Provkonto`, { exact: true }).waitFor();
  check(await card.getByRole("button", { name: "Sök · 24 tokens", exact: true }).isDisabled(), "Det går att söka utan littera.");
  await page.getByLabel("Littera eller typ", { exact: true }).fill("Hbis");
  await page.getByLabel("Bolag", { exact: true }).fill("Green Cargo");
  await page.getByLabel("Slag", { exact: true }).selectOption("freight_wagon");
  await screenshot(page, "sok-fore");

  // 2. The first time: what is sent and to whom (CAT-142, C40).
  await card.getByRole("button", { name: "Sök · 24 tokens", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Innan webbsökningen" });
  await dialog.waitFor();
  await dialog.getByText("Bara märkningen skickas: littera, bolag, slag och fältprofil.", { exact: false }).waitFor();
  await dialog.getByText("Sökningen kostar 24 tokens, som kommer tillbaka när förebilden godkänns.", { exact: true }).waitFor();
  await screenshot(page, "sok-samtycke");
  await dialog.getByRole("button", { name: "Ja, sök", exact: true }).click();

  // 3. The AI's proposal, with each field's sources (CAT-169), and what was taken away.
  await heading(page, "Hbis finns inte i katalogen än");
  await page.waitForURL(/\/forebilder\/sok\/[0-9a-f-]{36}$/);
  const proposal = page.locator(".cat-forslag");
  await proposal.getByText("3 fält med källa av 2 sidor i sökningen.", { exact: false }).waitFor();
  const rows = proposal.locator(".cat-belaggtabell tbody tr");
  const labels = await rows.locator("th").allInnerTexts();
  check(JSON.stringify(labels) === JSON.stringify(["Littera", "Bolag", "Längd över buffertar", "Största hastighet", "Axlar"]), `Fälten är ${labels.join(", ")}.`);
  // A row by its field: the rows move when a field is filled in below.
  const row = (name) => rows.filter({ has: page.getByRole("rowheader", { name, exact: true }) });
  const length = row("Längd över buffertar");
  await length.getByText("14020 mm", { exact: true }).waitFor();
  await length.getByRole("link", { name: "Hbis – Museet (påhittad sida)", exact: true }).waitFor();
  await length.getByText("Museum", { exact: true }).waitFor();
  await length.getByText("Längd över buffertar 14 020 mm", { exact: true }).waitFor();
  const speed = row("Största hastighet");
  await speed.getByText("2 källor", { exact: true }).waitFor();
  const publishers = await speed.locator(".cat-pill-utgivare").allInnerTexts();
  check(JSON.stringify(publishers) === JSON.stringify(["Museum", "Okänd utgivare"]), `Utgivarna är ${publishers.join(", ")}.`);
  check((await proposal.getByText("Belägget stämmer", { exact: true }).count()) === 4, "Alla belägg stämmer inte från början.");
  for (const gone of ["Vikt: källan fanns inte i sökresultatet.", "Byggår: utdraget ur källan stämde inte med värdet.", "Broms: AI:n gav ingen källa."]) {
    await proposal.getByText(gone, { exact: true }).waitFor();
  }
  const link = await length.getByRole("link").getAttribute("href");
  check(link === "https://museum.example.org/fordon/hbis", `Källans adress är ${link}.`);
  // The search is drawn, and nothing is in the catalog yet (CAT-171, CAT-172).
  check((await balanceOf(page)) === before - 24, "Sökningen drog inte 24 tokens.");
  await card.getByText(`Saldo: ${before - 24} tokens · Provkonto`, { exact: true }).waitFor();
  check((await fromCatalog(page, "/api/catalog/1/prototypes")).prototypes.length === 0, "Sökningen skrev i katalogen.");
  await screenshot(page, "sok-forslaget");

  // 4. Ändra först: the speed is changed, and its evidence no longer agrees (CAT-170).
  await proposal.getByRole("button", { name: "Ändra först", exact: true }).click();
  await page.getByLabel("Största hastighet (km/h)", { exact: true }).fill("120");
  await page.getByLabel("Beskrivning", { exact: true }).fill("Täckt godsvagn med skjutväggar");
  await screenshot(page, "sok-andra-forst");
  await proposal.getByRole("button", { name: "Klar med ändringarna", exact: true }).click();
  await speed.getByText("120 km/h", { exact: true }).waitFor();
  check((await speed.getByText("Belägget stämmer inte längre", { exact: true }).count()) === 2, "Det ändrade värdet har belägg som stämmer.");

  // 5. Skicka till granskning: a proposal, seen only by the proposer and the reviewers.
  const send = proposal.getByRole("button", { name: "Skicka till granskning", exact: true });
  check(await send.isDisabled(), "Förslaget går att skicka utan ja till att dela.");
  await proposal.getByRole("checkbox").check();
  await send.click();
  await page.waitForURL(/\/forebilder\/[0-9a-f-]{36}$/);
  await heading(page, "Hbis Förslag");
  await page.getByText("Webbsökning:", { exact: true }).waitFor();
  await screenshot(page, "sok-skickat");

  // 6. Provkonto C reviews: each field's value, source, publisher and excerpt.
  await logIn(page, "Provkonto C");
  await page.getByRole("link", { name: "Förebilder", exact: true }).first().click();
  await heading(page, "Förebilder");
  check((await page.locator(".cat-forebilder tbody tr").count()) === 0, "Förslaget syns för andra innan det är granskat.");
  await page.getByRole("link", { name: "Att granska 1", exact: true }).click();
  await heading(page, "Granskningskön");
  const review = page.locator(".cat-granska");
  await review.getByRole("heading", { name: "Hbis: ny förebild", exact: true }).waitFor();
  await review.getByText("bidrag från Provkonto B", { exact: false }).waitFor();
  await review.getByRole("heading", { name: "Belägg per fält", exact: true }).waitFor();
  await review.getByText("Belägget stämmer inte längre: 1", { exact: true }).waitFor();
  const evidence = review.locator(".cat-belaggtabell tbody tr");
  check((await evidence.count()) === 3, "Granskaren ser inte belägget för de tre fälten.");
  await evidence.nth(0).getByText("Längd över buffertar 14 020 mm", { exact: true }).waitFor();
  await evidence.nth(1).getByText("Källan belade 100 km/h. Värdet har ändrats sedan dess.", { exact: true }).first().waitFor();
  await evidence.nth(2).getByText("Okänd utgivare", { exact: true }).waitFor();
  await screenshot(page, "sok-granskningen");
  await review.getByRole("button", { name: "Godkänn", exact: true }).click();
  await page.getByText("Inget väntar på granskning.", { exact: true }).waitFor();

  // 7. Approved: the prototype is in the catalog, and B's 24 tokens are back (CAT-172).
  await logIn(page, "Provkonto B");
  check((await balanceOf(page)) === before, "Sökningens tokens kom inte tillbaka när förebilden godkändes.");
  const listed = (await fromCatalog(page, "/api/catalog/1/prototypes")).prototypes;
  check(listed.length === 1 && listed[0].status === "reviewed" && listed[0].source.kind === "web_search", "Förebilden är inte granskad i katalogen.");
  check(listed[0].evidence.max_speed.every((each) => each.agrees === false), "Katalogen säger inte att belägget för hastigheten inte stämmer.");
  await page.goto(`${BASE}/forebilder/sok`);
  await heading(page, "Finns typen inte i katalogen än?");
  await page.locator(".cat-sokkort").getByText(`Saldo: ${before} tokens · Provkonto`, { exact: true }).waitFor();
  await page.goto(`${BASE}/forebilder/${listed[0].id}`);
  await heading(page, "Hbis Granskad");
  await page.getByRole("heading", { name: "Belägg per fält", exact: true }).waitFor();
  await screenshot(page, "sok-forebilden");
  // The search itself says that its tokens came back.
  const mine = await fromCatalog(page, "/api/catalog/1/prototypes/proposals/mine");
  check(mine.length === 1 && mine[0].status === "reviewed", "Förslaget står inte som granskat hos den som föreslog.");
  console.log("Sök på webben: förslaget med källor, ändrat och skickat, granskat med belägg per fält, och tokens tillbaka.");
}

async function main() {
  check(CHROME, "CHROME_PATH saknas: sökvägen till Chrome eller Chromium.");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  // Playwright starts Chrome without its sandbox unless asked (chromiumSandbox), also as root.
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const problems = [];
  let page;
  try {
    const context = await browser.newContext({ locale: "sv-SE", viewport: { width: 1280, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on("pageerror", (error) => problems.push(`Fel i sidan: ${error.message}`));
    page.on("console", (message) => {
      // A no from Catalog is part of the test (422 for Godkänn alla); anything else is not.
      if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(`Konsolen: ${message.text()}`);
    });
    await testConnection(browser, BASE, screenshot);
    await homeScreen(page, BASE);
    await singlePhoto(page);
    await batch(page);
    await files(page);
    await trip(page, await simulatedTag(page));
    await webSearch(page);
    await visibleTagChoices(page, BASE, screenshot);
    await interruptedTag(page, BASE, screenshot);
    await mobileForms(page, BASE, screenshot);
    await sharedFleet(browser, BASE, screenshot);
    await unsavedForm(browser, BASE, screenshot, file("osparat.png", [40, 150, 60]));
    check(problems.length === 0, problems.join("\n"));
    console.log("Webbläsarprovet gick igenom.");
  } catch (error) {
    if (page) await screenshot(page, "fel").catch(() => undefined);
    console.error(error instanceof ProvFel ? `Webbläsarprovet: ${error.message}` : error);
    if (problems.length) console.error(problems.join("\n"));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

await main();
