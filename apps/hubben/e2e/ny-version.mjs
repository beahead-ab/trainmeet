// Webbläsarprovet för en sida från en äldre version (#348): sidan står öppen, eller ligger kvar i
// telefonen, när hubben uppdateras, i en riktig Chrome mot en hubb som säger vilken ändring den är
// byggd från.
//
//   PROV_ADRESS=http://127.0.0.1:8080 CHROME_PATH=/opt/pw-browsers/chromium node apps/hubben/e2e/ny-version.mjs
//
// Hubben startas med TRAINMEET_COMMIT, som bilden är byggd med. Uppdateringen görs genom att
// /api/version svarar med en annan ändring. Trafikledningen, Planering, Lokföraren, TMBox web:
// inget besked före, sedan beskedet överst och Ladda om, och efter omladdningen är beskedet borta.
// Det som är skrivet i ett formulär står kvar tills personen själv laddar om. Lokföraren öppnad ur
// telefonens kopia utan nät får beskedet när nätet är tillbaka. Skärmen på väggen laddar om sig
// själv, en gång och inte om och om igen.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = (process.env.PROV_ADRESS ?? "http://127.0.0.1:8080").replace(/\/+$/, "");
const PIN = process.env.PROV_PIN ?? "482915";
const SHOTS = process.env.PROV_BILDER ?? "";
const CHROME = process.env.CHROME_PATH ?? "";
const NEWER = "f".repeat(40);
const NOTICE = "TrainMeet har fått en ny version sedan du öppnade sidan.";

class ProvFel extends Error {}

function check(condition, message) {
  if (!condition) throw new ProvFel(message);
}

let shot = 0;
async function screenshot(page, name) {
  if (!SHOTS) return;
  shot += 1;
  await page.screenshot({ path: join(SHOTS, `${String(shot).padStart(2, "0")}-${name}.png`) });
}

/** The hub as it answers after an update, or as it is. */
async function updated(page, on) {
  if (!on) return page.unroute("**/api/version");
  return page.route("**/api/version", async (route) => {
    const now = await (await route.fetch()).json();
    await route.fulfill({ json: { ...now, commit: NEWER } });
  });
}

/** The page asks again when it comes back to the network. */
const comesBack = (page) => page.evaluate(() => window.dispatchEvent(new Event("online")));
const notice = (page) => page.getByText(NOTICE);

async function pageOf(page) {
  return page.locator('meta[name="trainmeet-build"]').getAttribute("content", { timeout: 5000 });
}

async function main() {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  try {
    const { request } = await browser.newContext({ locale: "sv-SE" });
    await request.post(`${BASE}/api/hub/setup`, { data: { name: "Hubben", pin: PIN } });
    const running = (await (await request.get(`${BASE}/api/version`)).json()).commit;
    check(/^[0-9a-f]{7,40}$/.test(running ?? ""), "Hubben säger inte vilken ändring den är byggd från: starta den med TRAINMEET_COMMIT.");

    for (const [path, name] of [["/", "trafikledningen"], ["/planering/", "planering"], ["/lokforaren/", "lokforaren"], ["/box/", "tmbox-webb"]]) {
      // The clock belongs to the context, so each page has its own.
      const viewport = path === "/lokforaren/" ? { width: 390, height: 844 } : { width: 1280, height: 860 };
      const context = await browser.newContext({ locale: "sv-SE", viewport });
      const page = await context.newPage();
      await page.goto(BASE + path);
      check((await pageOf(page)) === running, `${name}: sidan säger inte vilken version den kommer från.`);
      await comesBack(page);
      await page.waitForTimeout(300);
      check((await notice(page).count()) === 0, `${name}: beskedet visas fast versionen är samma.`);
      await updated(page, true);
      // The page has just asked; it asks again when a while has passed.
      await page.clock.install();
      await page.clock.fastForward(60_000);
      await comesBack(page);
      await notice(page).waitFor({ timeout: 5000 });
      await screenshot(page, name);
      if (path === "/") {
        // Nothing is thrown away until the person says so.
        const pin = page.locator("input").first();
        if (await pin.count()) {
          await pin.fill("48");
          await page.clock.fastForward(10 * 60_000);
          check((await pin.inputValue()) === "48", "Det som var skrivet försvann.");
        }
      }
      await updated(page, false);
      await Promise.all([page.waitForNavigation(), page.getByRole("button", { name: "Ladda om" }).click()]);
      check((await pageOf(page)) === running, `${name}: sidan laddades inte om.`);
      check((await notice(page).count()) === 0, `${name}: beskedet står kvar efter omladdningen.`);
      await context.close();
    }

    // Lokföraren from the phone's own copy, opened without the network across the update.
    const phone = await browser.newContext({ locale: "sv-SE", viewport: { width: 390, height: 844 } });
    const driver = await phone.newPage();
    await driver.goto(`${BASE}/lokforaren/`);
    await driver.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await driver.reload();
    await phone.setOffline(true);
    await driver.reload();
    check((await pageOf(driver)) === running, "Lokföraren öppnades inte ur telefonens kopia.");
    await updated(driver, true);
    await phone.setOffline(false);
    await comesBack(driver);
    await notice(driver).waitFor({ timeout: 5000 });
    await screenshot(driver, "lokforaren-ur-telefonens-kopia");
    await phone.close();

    // The screen on the wall reads in the new version by itself, once.
    const wall = await (await browser.newContext({ locale: "sv-SE", viewport: { width: 1280, height: 720 } })).newPage();
    let loads = 0;
    let asked = 0;
    wall.on("response", (response) => (asked += Number(response.url().endsWith("/api/version"))));
    wall.on("load", () => (loads += 1));
    await wall.goto(`${BASE}/skarm`);
    check((await pageOf(wall)) === running, "Skärmen säger inte vilken version den kommer från.");
    await updated(wall, true);
    await wall.clock.install();
    await wall.clock.fastForward(60_000);
    await Promise.all([wall.waitForNavigation({ timeout: 5000 }), comesBack(wall)]);
    await wall.waitForLoadState("load");
    check(loads === 2, `Skärmen laddades ${loads} gånger, inte två.`);
    // The page that came asks too, and still hears another version: it has tried, and stays.
    await wall.clock.fastForward(60_000);
    await comesBack(wall);
    await wall.waitForTimeout(1500);
    check(asked >= 3, "Skärmen frågade inte igen efter omladdningen.");
    check(loads === 2, "Skärmen laddar om sig själv om och om igen.");
    check((await notice(wall).count()) === 0, "Skärmen på väggen ska inte visa beskedet.");
    await screenshot(wall, "skarmen");
    console.log("Sidorna säger till när hubben har fått en ny version, och skärmen läser in den själv.");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error instanceof ProvFel ? `Provet stannade: ${error.message}` : error);
  process.exitCode = 1;
});
