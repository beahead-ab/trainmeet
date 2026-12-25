// TKL på engelska (ST10). Körs sist i rita.mjs, stallverk.mjs och fjarr.mjs, när stationen är ritad,
// ansluten och fjärrstyrd: knappen English under Inställningar byter språk, varje sida går igenom i
// datorns och mobilens bredd, och knappen Svenska byter tillbaka.
import { engelskSida } from "../../design/e2e/engelska.mjs";
import { en } from "../src/engelska.ts";

/** Det som TKL:s och Hubbens svar säger på svenska med samma ord som appen (#1098). Hubben är hubbens
 * eget namn när ingen har gett den ett annat. */
const SERVERNS = /^Hubben$|^[Ss]pår \S+( ut| › \S+)?$|^Växel \S+ är ändrad\.$|^Stationen är inte provad i Studio › Prova\.$|^\S+ lämnade tillbaka |^[^:]+: Växelgatan .+ lagd mot /;
/** Knapparnas namn i Studio › Stream Deck skrivs av TKL:s server. Växel 42 är spåret efter växeln vid
 * vändskivan, som stationen heter det. */
const KNAPPARNA = /^(Tågknapp|Linjeknapp|Larm och klocka|Dagens väg|Dagens vägar|Favorit|Väster|Öster|Lös ut|Lös ut \(fast\)|Lös ut alla|Ankommit|Kör|Avbryt|Tillbaka|Lås|Noll|Nödutlösning|Läge|Nästa sida|Från skivan \d+|Alla|Platser|Plats \S+|Vägen \S+ → \S+ finns inte i stationsmodellen\.)$/;
const NAMN = /^Växel 42$/;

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
        // Sidorna frågar servern om och om igen, så nätet blir aldrig tyst. Panelen och knapparna
        // ritas när modellen och bilden av däcket är hämtade.
        await page.waitForTimeout(2000);
        await engelskSida(page, en, `${path} vid ${width} px`, { test: (text) => SERVERNS.test(text) || NAMN.test(text) || (path.endsWith("/stream-deck") && KNAPPARNA.test(text)) }).catch((error) => errors.push(error.message));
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
