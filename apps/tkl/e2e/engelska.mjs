// TKL på engelska (ST10). Körs sist i rita.mjs, stallverk.mjs och fjarr.mjs, när stationen är ritad,
// ansluten och fjärrstyrd: knappen English under Inställningar byter språk, varje sida går igenom i
// datorns och mobilens bredd, och knappen Svenska byter tillbaka.
import { engelskSida } from "../../design/e2e/engelska.mjs";
import { en } from "../src/engelska.ts";

/** Det som TKL:s och Hubbens svar säger på svenska med samma ord som appen (#1098). Hubben är hubbens
 * eget namn när ingen har gett den ett annat. */
const SERVERNS = /^Hubben$|^[Ss]pår \S+( › \S+)?$|^Växel \S+ är ändrad\.$|^Stationen är inte provad i Studio › Prova\.$|^\S+ lämnade tillbaka |^\S+: Växelgatan \S+ lagd mot /;

export async function engelska(context, { base, screenshot, paths, name }) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const only = (process.env.PROV_SIDOR ?? "").split(",").filter(Boolean);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/installningar`);
    await page.getByRole("button", { name: /^English/ }).click();
    await page.getByRole("button", { name: /^Svenska/ }).waitFor();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      let number = 0;
      for (const path of only.length ? only : paths) {
        await page.goto(base + path);
        await page.locator("main").first().waitFor();
        // Sidorna frågar servern om och om igen, så nätet blir aldrig tyst.
        await page.waitForTimeout(900);
        await engelskSida(page, en, `${path} vid ${width} px`, SERVERNS).catch((error) => errors.push(error.message));
        number += 1;
        await screenshot(page, `engelska-${name}-${width}-${String(number).padStart(2, "0")}`);
      }
    }
    if (errors.length) throw new Error(`Fel på de engelska sidorna:\n${errors.join("\n")}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/installningar`);
    await page.getByRole("button", { name: /^Svenska/ }).click();
    await page.getByRole("button", { name: /^English/ }).waitFor();
  } finally {
    await page.close();
  }
}
