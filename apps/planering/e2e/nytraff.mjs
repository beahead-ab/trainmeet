import assert from "node:assert/strict";
import { join } from "node:path";

// A shared PIN may legitimately create two meets with the same name. A
// second Enter while one request is in flight is not such a decision.
export async function newMeet(page, api) {
  await page.goto("/planering/");
  const field = page.locator("#new-name");
  await field.fill("Järnvägsdagarna");
  await page.locator("#new-first").fill("2027-04-18");
  await page.locator("#new-last").fill("2027-04-17");
  const save = page.locator("#new-meet button[type=submit]");
  const writes = [];
  page.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname === api) writes.push(r);
  });
  await save.press("Enter");
  await page.locator("#message").filter({ hasText: "Sista dagen kommer före" }).waitFor();
  assert.ok(await save.isEnabled());
  await page.locator("#new-last").fill("2027-04-19");
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  let lostList = false;
  await page.route("**" + api, async route => {
    if (route.request().method() !== "POST") {
      if (!lostList) return route.continue();
      lostList = false;
      return route.fulfill({ status: 200, contentType: "application/json", body: '[{"meet":' });
    }
    const result = await route.fetch({ maxRedirects: 0 });
    assert.equal(result.status(), 201);
    await blocked;
    lostList = true;
    await route.fulfill({ status: 201, contentType: "application/json", body: '{"meet":' });
  });
  const name = await field.inputValue();
  // Hide the new row with a search and the wrong filter before trying again.
  await page.locator("#sok-traff").fill("Provbanan");
  await page.getByRole("button", { name: /^Prov \d/ }).click();
  const posting = page.waitForRequest(r => r.method() === "POST" && new URL(r.url()).pathname === api);
  await page.locator("#new-meet").evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await posting;
  const locked = await save.isDisabled();
  release();
  const notice = page.locator("#create-review:focus");
  assert.ok(locked, "Skapa ska vänta på det första svaret");
  const retry = notice.getByRole("button", { name: "Hämta träffarna igen" });
  await retry.waitFor();
  assert.ok(await save.isDisabled());
  assert.equal(await field.inputValue(), name);
  if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,"traff-listan.png")});
  await retry.press("Enter");
  await notice.filter({ hasText: "Granska träffarna" }).waitFor();
  assert.match(await notice.innerText(), /kunde inte bekräftas/);
  await page.locator(".trafflista tbody").getByRole("link", { name, exact: true }).waitFor();
  await page.keyboard.press("Enter");
  assert.equal(writes.length, 2);
  assert.equal(await field.inputValue(), name);
  assert.equal(await page.locator("#sok-traff").inputValue(), "");
  assert.equal((await (await page.request.get(api)).json()).filter(r => r.meet.name === name).length, 1);
  assert.ok(await notice.evaluate(el => el.getBoundingClientRect().top >=
    document.querySelector(".hubbhuvud").getBoundingClientRect().bottom &&
    el.getBoundingClientRect().bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth));
  if (process.env.PROV_BILDER) await page.screenshot({path:join(process.env.PROV_BILDER,"traff-brutet.png")});
  await page.unroute("**" + api);
  await page.locator(".trafflista tbody").getByRole("link", {name,exact:true}).click();
  await page.getByRole("heading", { name: "Inget underlag än", exact: true }).waitFor();
  assert.equal(writes.length, 2);
  await page.goto("/planering/");
  await field.fill("Höstdagarna");
  await save.press("Enter");
  await page.getByRole("heading", { name: "Inget underlag än", exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/planering/hostdagarna");
  assert.equal(writes.length, 3);
  console.log("Träffar · fel datum gick att rätta, avbrutna svar, bara en träff trots två Enter, nästa öppnades");
}
