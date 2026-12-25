import assert from "node:assert/strict";
import { join } from "node:path";

// SYNK-07. The two profiles share the local test administrator, not browser storage.
// Keep the original value even if an assertion fails before the final reset.
export async function machineLanguage(browser, baseURL, office) {
  assert.match(baseURL, /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
  const original = (await (await office.request.get("/api/hub")).json()).default_language;
  const storageState = await office.storageState();
  const open = async width => browser.newPage({
    locale: "sv-SE", baseURL, storageState, viewport: { width, height: 900 },
  });
  const a = await open(1440);
  const b = await open(390);
  try {
    const route = "/installningar#hubben";
    await a.goto(route);
    const select = a.locator("#hub-language");
    const save = a.locator("#hub-language-save");
    await select.waitFor();
    assert.equal(await select.inputValue(), original ?? "");
    const lang = original === "en" ? "sv" : "en";
    const other = lang === "en" ? "sv" : "en";
    await select.selectOption(lang);
    await save.click();
    await a.waitForFunction(value => document.documentElement.lang === value, lang);
    await b.goto(route);
    await b.locator("#hub-language").waitFor();
    await b.waitForFunction(value => document.documentElement.lang === value, lang);
    await b.locator('#hubben button[lang="' + other + '"]').click();
    await b.reload();
    await b.locator("#hub-name").waitFor();
    assert.equal(await b.locator("html").getAttribute("lang"), other);
    assert.equal(await b.locator("#hub-language").inputValue(), lang);
    await b.getByRole("button", { name: /Följ grundspråket|Use the default language/ }).click();
    assert.equal(await b.locator("html").getAttribute("lang"), lang);
    for (const [tab, width] of [[a, 1440], [b, 390]]) {
      await tab.locator("#hub-language").scrollIntoViewIfNeeded();
      assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (process.env.PROV_BILDER) {
        await tab.screenshot({ path: join(process.env.PROV_BILDER, "hub-language-" + width + ".png") });
      }
    }
  } finally {
    await a.close();
    await b.close();
    const reset = await office.request.post("/api/hub/language", { data: { language: original } });
    assert.ok(reset.ok(), "Kunde inte återställa provhubbens språk");
    assert.equal((await reset.json()).default_language, original);
  }
  console.log("Hubbens grundspråk · två webbläsare, eget val och återgång");
}
