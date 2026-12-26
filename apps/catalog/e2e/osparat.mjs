// Det som skrivs i formuläret står kvar tills det är sparat eller tills personen säger Lämna.
import assert from "node:assert/strict";

export async function unsavedForm(browser, base, screenshot, photo) {
  const api = base + "/api/catalog/1";
  const context = await browser.newContext({ locale: "sv-SE", viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const operator = page.getByLabel("Bolag", { exact: true });
  const question = page.getByRole("dialog", { name: "Lämna utan att spara?" });
  const link = (name) => page.getByRole("link", { name, exact: true }).first();
  try {
    await page.goto(base + "/logga-in");
    await page.getByRole("button", { name: "Provkonto A", exact: true }).click();
    await page.waitForURL(base + "/fordon");
    const made = await page.request.post(api + "/vehicles", {
      data: { status: "ready", kind: "freight_wagon", litt: "Osparad", number: "1", operator: "SJ" },
    });
    assert.equal(made.status(), 201);
    const car = await made.json();
    const stored = async () => (await (await page.request.get(`${api}/vehicles/${car.id}`)).json()).operator;
    const card = `${base}/fordon/${car.id}`;

    // 1. The shared fleets come late, and the language is changed: the page is drawn again, and
    // what is written stays.
    let answer;
    const late = new Promise((resolve) => (answer = resolve));
    await page.route("**/api/catalog/1/fleets", async (route) => {
      await late;
      await route.continue();
    });
    let reads = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && request.url() === `${api}/vehicles/${car.id}`) reads += 1;
    });
    await page.goto(card);
    await link("Ändra").click();
    await page.waitForFunction((input) => input.value === "SJ", await operator.elementHandle());
    const before = reads;
    await operator.fill("Green Cargo");
    const fleets = page.waitForResponse("**/api/catalog/1/fleets");
    answer();
    await fleets;
    await page.unrouteAll({ behavior: "wait" });
    await page.getByRole("button", { name: "Change the language to English" }).click();
    await page.getByRole("button", { name: "Byt språk till svenska" }).click();
    assert.equal(await operator.inputValue(), "Green Cargo");
    assert.equal(reads, before, "Fordonet lästes om medan det ändrades.");

    // 2. Another tab in the app: the question, Stanna kvar, and everything is still there.
    await link("Träffar").click();
    await question.waitFor();
    await screenshot(page, "osparat-fragan");
    await question.getByRole("button", { name: "Stanna kvar", exact: true }).click();
    assert.equal(new URL(page.url()).pathname, new URL(card).pathname + "/andra");
    assert.equal(await operator.inputValue(), "Green Cargo");

    // 3. The browser's own Back asks too, and Escape stays.
    await page.goBack();
    await question.waitFor();
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "hidden" });
    assert.equal(new URL(page.url()).pathname, new URL(card).pathname + "/andra");
    assert.equal(await operator.inputValue(), "Green Cargo");

    // Back right after Stanna kvar, before the browser has said that the question was closed: it
    // asks again, and the late event does not take the new question away.
    await page.evaluate(() => {
      const late = (event) => {
        window.removeEventListener("close", late, true);
        event.stopImmediatePropagation();
        setTimeout(() => event.target.dispatchEvent(new Event("close")), 300);
      };
      window.addEventListener("close", late, true);
    });
    await link("Träffar").click();
    await question.getByRole("button", { name: "Stanna kvar", exact: true }).click();
    await page.goBack();
    await question.waitFor();
    await page.waitForTimeout(600);
    assert.equal(await question.isVisible(), true, "Frågan försvann när det sena beskedet kom.");
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "hidden" });
    assert.equal(new URL(page.url()).pathname, new URL(card).pathname + "/andra");

    // 4. Lämna goes where one was on the way, and nothing is saved.
    await link("Förebilder").click();
    await question.getByRole("button", { name: "Lämna", exact: true }).click();
    await page.waitForURL(base + "/forebilder");
    await question.waitFor({ state: "hidden" });
    assert.equal(await stored(), "SJ");

    // 5. Nothing written, Avbryt and Spara never ask.
    await page.goto(card);
    await link("Ändra").click();
    await operator.waitFor();
    await link("Avbryt").click();
    await page.waitForURL(card);
    await link("Ändra").click();
    await operator.fill("Hector Rail");
    await link("Avbryt").click();
    await page.waitForURL(card);
    await link("Ändra").click();
    await operator.fill("Green Cargo");
    await page.getByRole("button", { name: "Spara", exact: true }).click();
    await page.waitForURL(card);
    await link("Träffar").click();
    await page.waitForURL(base + "/traffar");
    assert.equal(await question.isVisible(), false);
    assert.equal(await stored(), "Green Cargo");

    // 6. The card comes late: what is written is not replaced by it when it comes.
    let cardCame;
    const slow = new Promise((resolve) => (cardCame = resolve));
    const reading = `${api}/vehicles/${car.id}`;
    await page.route(reading, async (route) => {
      if (route.request().method() === "GET") await slow;
      await route.continue();
    });
    await page.goto(card + "/andra");
    const writing = operator.fill("Hector Rail");
    await page.waitForTimeout(500);
    const came = page.waitForResponse(reading);
    cardCame();
    await came;
    await writing;
    await page.waitForTimeout(200);
    assert.equal(await operator.inputValue(), "Hector Rail");
    await page.unrouteAll({ behavior: "wait" });
    await link("Avbryt").click();
    await page.waitForURL(card);

    // 7. A chosen photo is something to lose as well.
    await page.goto(base + "/fordon/nytt/foto");
    await page.locator('input[type="file"]').first().setInputFiles(photo);
    await page.locator("img").nth(1).waitFor();
    await link("Fordon").click();
    await question.getByRole("button", { name: "Lämna", exact: true }).click();
    await page.waitForURL(base + "/fordon");

    // 8. And a prototype someone proposes.
    await page.goto(base + "/forebilder/ny");
    await page.getByLabel("Benämning", { exact: true }).fill("Osparad typ");
    await page.getByRole("button", { name: "Change the language to English" }).click();
    await page.getByRole("button", { name: "Byt språk till svenska" }).click();
    assert.equal(await page.getByLabel("Benämning", { exact: true }).inputValue(), "Osparad typ");
    await link("Fordon").click();
    await question.getByRole("button", { name: "Stanna kvar", exact: true }).click();
    assert.equal(await page.getByLabel("Benämning", { exact: true }).inputValue(), "Osparad typ");
    await link("Avbryt").click();
    await page.waitForURL(base + "/forebilder");
    assert.deepEqual(errors, []);
    console.log("Osparat: texten står kvar när sidan ritas om, frågan vid flik och Bakåt, Avbryt och Spara utan fråga.");
  } finally {
    await context.close();
  }
}
