// Inloggningssidorna i ett fönster, som en ny person ser dem: e-post, Skapa konto, koden, frågan
// om passkey och Vad heter du. Koden läses ur den låtsade mejlservern (id/postlada.py).
//
//   PROV_ID=http://127.0.0.1:8080 PROV_MEJL=mejl.txt PROV_TILLBAKA=http://localhost:8001 \
//     node apps/id/e2e/inloggning.mjs
// Sätt också PROV_MED_CATALOG=1 när Catalog är igång mot samma ID. Då börjar provet i
// Catalog, följer konto och återgång hela vägen och öppnar vagnparken en gång till (KONTO-27).
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";

const ID = new URL(process.env.PROV_ID ?? "http://127.0.0.1:8080");
assert.ok(["localhost", "127.0.0.1"].includes(ID.hostname), "Bara mot ett lokalt ID.");
const MAILS = process.env.PROV_MEJL;
const BACK = `${process.env.PROV_TILLBAKA ?? "http://localhost:8001"}/api/catalog/1/id/callback`;
const CATALOG = new URL(BACK).origin;
assert.ok(["localhost", "127.0.0.1"].includes(new URL(BACK).hostname), "Bara mot en lokal Catalog.");
const THROUGH_CATALOG = process.env.PROV_MED_CATALOG === "1";
const PICTURES = process.env.PROV_BILDER;
if (PICTURES) mkdirSync(PICTURES, { recursive: true });

function start() {
  const query = new URLSearchParams({
    client_id: "catalog",
    redirect_uri: BACK,
    response_type: "code",
    scope: "openid email profile",
    state: randomBytes(12).toString("hex"),
    code_challenge: createHash("sha256").update(randomBytes(32).toString("hex")).digest("base64url"),
    code_challenge_method: "S256",
    ui_locales: "sv",
  });
  return `${ID.origin}/realms/trainmeet/protocol/openid-connect/auth?${query}`;
}

/** Koden i det senaste mejlet till adressen. */
async function codeTo(address) {
  for (let i = 0; i < 40; i += 1) {
    const mail = readFileSync(MAILS, "utf8").split("----\n").findLast((text) => text.split("\n", 1)[0].includes(address));
    const code = mail?.match(/\b(\d{3}) (\d{3})\b/);
    if (code) return code[1] + code[2];
    await wait(250);
  }
  throw new Error("Koden kom inte till den låtsade mejlservern.");
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  for (const [name, options] of [
    ["mobil", { viewport: { width: 390, height: 844 }, colorScheme: "light" }],
    ["dator-mork", { viewport: { width: 1280, height: 900 }, colorScheme: "dark" }],
    ["smal", { viewport: { width: 320, height: 700 }, colorScheme: "light" }],
  ]) {
    const context = await browser.newContext({ locale: "sv-SE", ...options });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    // ID kan också provas för sig. Då slutar provet vid återgången till appen.
    if (!THROUGH_CATALOG) {
      await page.route(`${CATALOG}/**`, (route) => route.fulfill({ contentType: "text/html", body: "<title>Inne</title>" }));
    }
    const shot = async (step) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${step} går utanför skärmen.`);
      await page.screenshot({ path: PICTURES && join(PICTURES, `${name}-${step}.png`), fullPage: true });
    };
    const button = (label) => page.getByRole("button", { name: label, exact: true });
    const address = `prov-${randomBytes(4).toString("hex")}@example.com`;

    const login = (next) => `${CATALOG}/api/catalog/1/id/login?next=${encodeURIComponent(next)}&lang=sv`;
    await page.goto(THROUGH_CATALOG ? login("/platser") : start());
    await shot("1-logga-in");
    await page.getByLabel("E-post", { exact: true }).fill("kim");
    await button("Skicka en kod").press("Enter");
    await page.getByRole("alert").waitFor();
    await shot("2-fel-adress");

    // Skapa konto med namn och e-post.
    await button("Skapa konto").press("Enter");
    await page.getByLabel("Namn", { exact: true }).fill("Provare Ett");
    await shot("3-skapa-konto");
    await page.getByLabel("E-post", { exact: true }).fill(address);
    await button("Skicka en kod").press("Enter");
    await page.getByLabel("Kod", { exact: true }).waitFor();
    await shot("4-koden");
    const code = await codeTo(address);
    await page.getByLabel("Kod", { exact: true }).fill(code === "000000" ? "111111" : "000000");
    await page.getByLabel("Kod", { exact: true }).press("Enter");
    await page.getByRole("alert").waitFor();
    await shot("5-fel-kod");
    await page.getByLabel("Kod", { exact: true }).fill(code);
    await page.getByLabel("Kod", { exact: true }).press("Enter");
    await button("Inte nu").waitFor();
    await shot("6-passkey");
    await button("Inte nu").press("Enter");
    if (THROUGH_CATALOG) {
      await page.waitForURL(`${CATALOG}/platser`);
      await page.getByRole("heading", { name: "Var fordonen bor", level: 1, exact: true }).waitFor();
      const session = () => page.evaluate(async () => (await fetch("/api/catalog/1/session")).json());
      const first = await session();
      assert.equal(first.login, "id");
      assert.equal(first.account?.name, "Provare Ett");
      assert.ok(first.account.id);
      await shot("8-tillbaka-i-catalog");
      await page.goto(login("/fordon"));
      await page.waitForURL(`${CATALOG}/fordon`);
      assert.equal((await session()).account?.id, first.account.id, "Samma konto ska följa med.");
      assert.equal((await page.request.get(`${CATALOG}/api/catalog/1/vehicles`)).status(), 200);
    } else {
      await page.waitForURL((url) => url.href.startsWith(BACK));
      assert.ok(new URL(page.url()).searchParams.get("code"), "ID skickade inte tillbaka någon inloggning.");
    }
    await context.close();

    // Första gången utan att ha valt Skapa konto: namnet frågas efter koden.
    const second = await browser.newContext({ locale: "sv-SE", ...options });
    const other = await second.newPage();
    other.setDefaultTimeout(10_000);
    const unnamed = `prov-${randomBytes(4).toString("hex")}@example.com`;
    await other.goto(start());
    await other.getByLabel("E-post", { exact: true }).fill(unnamed);
    await other.getByRole("button", { name: "Skicka en kod", exact: true }).press("Enter");
    await other.getByLabel("Kod", { exact: true }).waitFor();
    await other.getByLabel("Kod", { exact: true }).fill(await codeTo(unnamed));
    await other.getByLabel("Kod", { exact: true }).press("Enter");
    await other.getByLabel("Namn", { exact: true }).waitFor();
    await other.screenshot({ path: PICTURES && join(PICTURES, `${name}-7-vad-heter-du.png`), fullPage: true });
    await second.close();
  }
  console.log("Inloggningen: e-post, Skapa konto, koden, passkey och namnet, i telefon och dator, ljust och mörkt.");
} finally {
  await browser.close();
}
