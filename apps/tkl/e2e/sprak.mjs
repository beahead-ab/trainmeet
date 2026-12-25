// ST10. Same local station and saved track plan throughout. A language change
// must never issue a command, replace railway names or start a new station.
import assert from "node:assert/strict";

export async function stationLanguage(page, shot) {
  const size = page.viewportSize();
  const here = page.url();
  const changes = [];
  const watch = request => {
    if (!["GET", "HEAD"].includes(request.method())) changes.push(new URL(request.url()).pathname);
  };
  page.on("request", watch);
  try {
    const button = name => page.getByRole("button", { name, exact: true });
    const heading = name => page.getByRole("heading", { name, exact: true, level: 1 });
    await button("EN · Change the language to English").click();
    await heading("Track plan").waitFor();
    assert.equal(page.url(), here);
    const check = async name => {
      assert.equal(await page.locator("html").getAttribute("lang"), "en");
      await page.getByRole("link", { name: "Settings", exact: true }).first().waitFor();
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => document.fonts.ready);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " " + width);
        await shot(page, "en-" + name + "-" + width);
      }
    };
    await page.locator(".ruta .overrad", { hasText: "My station" }).waitFor();
    await button("Gårdsjö").waitFor();
    await check("track-plan");
    await page.goto(new URL("/studio/rita", here).href);
    await heading("Draw").waitFor();
    await check("draw");
    await page.goto(new URL("/studio", here).href);
    const firstExit = page.locator(".utsida-utfarter tbody tr").first();
    await firstExit.waitFor();
    await check("external-details");
    assert.deepEqual(await firstExit.locator("td").evaluateAll(cells => cells.map(c => c.getAttribute("data-label"))),
      ["Exit", "Side", "Name", "Tracks to exit", "Signals"]);
    await page.goto(here);
    await heading("Track plan").waitFor();
    await button("SV · Byt språk till svenska").click();
    await heading("Spårplan").waitFor();
    await page.locator(".ruta .overrad", { hasText: "Min station" }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "sv");
    assert.deepEqual(changes, []);
  } finally {
    page.off("request", watch);
    await page.setViewportSize(size);
  }
}
