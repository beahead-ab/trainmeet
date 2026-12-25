// ST10. The interface and the instructions sent to drivers have independent
// language choices. Use a separate planning session and never publish the draft.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export async function planningLanguage(browser, baseURL, meet) {
  const page = await browser.newPage({ baseURL, locale: "en-GB", viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  const writes = [];
  page.on("pageerror", error => errors.push(error.message));
  const login = await page.request.post("/api/hub/login", { data: { pin: process.env.PROV_PIN } });
  assert.equal(login.status(), 200);
  page.on("request", r => {
    if (r.method() !== "GET" && r.method() !== "HEAD") writes.push(r.method() + " " + new URL(r.url()).pathname);
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const heading = name => page.getByRole("heading", { name, level: 1 }).waitFor();
  const view = async (path, title) => {
    await page.goto(path ? "/planering/" + encodeURIComponent(meet) + "/" + path : "/planering");
    await heading(title);
    await page.getByRole("link", { name: "Settings", exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
  };
  const photos = async name => {
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " " + width);
      if (process.env.PROV_BILDER) {
        await mkdir(process.env.PROV_BILDER, { recursive: true });
        await page.screenshot({ path: join(process.env.PROV_BILDER, "en-" + name + "-" + width + ".png"), animations: "disabled" });
      }
    }
  };
  try {
    await view("", /^Meets/);
    await page.locator("#meets tr").first().waitFor();
    const firstMeet = page.locator("#meets tr").first();
    assert.deepEqual(await firstMeet.locator("nav a").allTextContents(), ["Data", "Layout", "Graph", "Versions", "For drivers", "Clock"]);
    await photos("meets");
    assert.deepEqual(await firstMeet.locator("td.tal").evaluateAll(cells => cells.map(c => c.getAttribute("data-label"))),
      ["Places", "Trains", "Questions"]);
    await view("data", "Data");
    const search = page.getByRole("searchbox", { name: "Search all data" });
    await search.fill("Lekby");
    await button("SV · Byt språk till svenska").click();
    assert.equal(await page.getByRole("searchbox", { name: "Sök i all data" }).inputValue(), "Lekby");
    await button("EN · Change the language to English").click();
    assert.equal(await search.inputValue(), "Lekby");
    await photos("data");
    await button("1 Source").waitFor();
    // Selecting another language must not change the visual severity of findings.
    await page.locator("#blocks .chip.fel, #blocks .chip.varning").first().waitFor();
    assert.equal(await page.locator("#filter-place option").first().textContent(), "All operating points");
    await view("bana", "Layout");
    await page.locator("#map").waitFor();
    await photos("layout");
    await view("graf", "Graph");
    await page.locator("#graph-count").waitFor();
    await photos("graph");
    await view("versioner", "Versions");
    await photos("versions");
    await view("klockan", "Clock");
    await photos("clock");
    await view("forarna", "Drivers");
    const instruction = page.locator("#instruktioner-text");
    const language = page.locator("#forarna-instruktioner select");
    await language.selectOption("nb");
    const sentence = "Spør før avgang i Åsen.";
    await instruction.fill(sentence);
    await button("SV · Byt språk till svenska").click();
    await heading("Förarna");
    assert.equal(await language.inputValue(), "nb");
    assert.equal(await instruction.inputValue(), sentence);
    await button("EN · Change the language to English").press("Enter");
    await heading("Drivers");
    assert.equal(await instruction.getAttribute("lang"), "nb");
    assert.equal(await instruction.inputValue(), sentence);
    await photos("instructions");
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, [], "A language change must not change the draft or the running meet");
    console.log("Planering på engelska · alla sju flikar, svenska mitt i en ändring, samma filter och norsk förartext.");
  } finally {
    await page.close();
  }
}
