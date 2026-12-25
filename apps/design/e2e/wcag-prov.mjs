// Provar själva tillgänglighetskontrollen (wcag.mjs): en dålig sida ska stoppa provet, en bra ska
// gå igenom, och en stillastående klocka på sidan får inte låsa kontrollen.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CHECK = resolve(import.meta.dirname, "wcag.mjs");
const PLAYWRIGHT = import.meta.resolve("playwright-core");

function run(body, before = "", options = "{}") {
  const folder = mkdtempSync(join(tmpdir(), "wcag-"));
  const file = join(folder, "prov.mjs");
  writeFileSync(
    file,
    `import { chromium } from ${JSON.stringify(PLAYWRIGHT)};
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ["--no-sandbox"] });
    const page = await browser.newPage(${options});
    ${before}
    await page.setContent(${JSON.stringify(`<!doctype html><html lang="sv"><title>Prov</title><body style="background:#fff">${body}</body></html>`)});
    await page.screenshot({ path: ${JSON.stringify(join(folder, "bild.png"))} });
    await browser.close();
    console.log("Provet gick igenom.");`,
  );
  const result = spawnSync(process.execPath, ["--import", CHECK, file], { encoding: "utf8", timeout: 60_000 });
  return { status: result.status, text: result.stdout + result.stderr };
}

const faint = run('<main><p style="color:#bbb">Blek text</p><button></button></main>');
assert.equal(faint.status, 1, faint.text);
assert.match(faint.text, /color-contrast/);
assert.match(faint.text, /button-name/);
assert.match(faint.text, /bild\.png/);

const clear = run("<main><h1>Tydlig text</h1><button>Spara</button></main>");
assert.equal(clear.status, 0, clear.text);
assert.match(clear.text, /1 bild/);

const paused = run(
  "<main><h1>Klockan står</h1></main>",
  "await page.clock.install({ time: 1000 }); await page.clock.pauseAt(2000);",
);
assert.equal(paused.status, 0, paused.text);

// En utskrift som visas utan skript kontrolleras också.
const printed = run('<main><h1>Tidtabell</h1><p style="color:#bbb">Blek text</p></main>', "", "{ javaScriptEnabled: false }");
assert.equal(printed.status, 1, printed.text);
assert.match(printed.text, /color-contrast/);

// Ställverkspanelen är undantagen (ST13): den är ritad som ett ställverk.
const panel = run('<main><h1>Panelen</h1><svg class="panel schematisk" viewBox="0 0 100 40"><text x="5" y="20" fill="#bbb">22a</text><g role="button" tabindex="0"><rect width="9" height="9"/></g></svg></main>');
assert.equal(panel.status, 0, panel.text);

console.log("Tillgänglighetskontrollen: en dålig sida stoppar, en bra går igenom, också med stillastående klocka.");
