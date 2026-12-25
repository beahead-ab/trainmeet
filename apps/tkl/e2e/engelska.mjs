// TKL på engelska (ST10). Körs sist i rita.mjs, stallverk.mjs och fjarr.mjs, när stationen är ritad,
// ansluten och fjärrstyrd: knappen English under Inställningar byter språk, varje sida går igenom i
// datorns och mobilens bredd, och knappen Svenska byter tillbaka.
import { engelskSida } from "../../design/e2e/engelska.mjs";
import { en } from "../src/engelska.ts";

/** Namn: Hubben är hubbens eget namn när ingen har gett den ett annat, och spåren och vändskivan heter
 * som stationen kallar dem, också i vägarnas namn. Växel 42 är spåret efter växeln vid vändskivan. */
const NAMN = /^Hubben$|^[Ss]pår \S+( › \S+| ut)?$|^Växel 42$|^Vändskivan( to| → .+)?$/;
/** Fjärrstyrningen i Studio visar stationens egna namn på automaterna. Stationen i provet har döpt sin
 * lokala frigivning till Lokal frigivning. På de andra sidorna är orden appens egna. */
const NAMN_FJARR = new RegExp(`${NAMN.source}|^Lokal frigivning$`);

export async function engelska(context, { base, screenshot, paths, name }) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const only = (process.env.PROV_SIDOR ?? "").split(",").filter(Boolean);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/installningar/pin`);
    // En halvfärdig inmatning stannar i samma flik. Vi skickar aldrig formuläret.
    const pin = page.locator('input[autocomplete="new-password"]');
    await pin.fill("12");
    await page.getByRole("button", { name: /^English/ }).click();
    await page.getByRole("button", { name: /^Svenska/ }).waitFor();
    if (await pin.inputValue() !== "12" || await page.locator("html").getAttribute("lang") !== "en") {
      throw new Error("Språkbytet tappade inmatningen eller lämnade sidan på svenska.");
    }
    await pin.clear();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      let number = 0;
      for (const path of only.length ? only : paths) {
        await page.goto(base + path);
        await page.locator("main").first().waitFor();
        // Sidorna frågar servern om och om igen, så nätet blir aldrig tyst. Panelen och knapparna
        // ritas när modellen och bilden av däcket är hämtade.
        await page.waitForTimeout(2000);
        await engelskSida(page, en, `${path} vid ${width} px`, path.endsWith("/fjarrstyrning") ? NAMN_FJARR : NAMN).catch((error) => errors.push(error.message));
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
