// En delad vagnpark, från att ägaren delar den till att den inte delas längre (CAT-44–CAT-50).
// Provkonto D har ingen egen vagn. Delningen görs i den låtsade ID (POST /prov/delning).
import assert from "node:assert/strict";

const GUEST = "Provkonto D";
const OWNER = "Provkonto A";
const TITLE = `Vagnparken · ${OWNER}`;
const NUMBER = String(Date.now()).slice(-6);
const WAGON = { name: new RegExp(`^Delad ${NUMBER}`) };
const EMPTY = "Inga fordon än. Lägg till det första.";
const CARD = { status: "ready", kind: "freight_wagon", litt: "Delad", number: NUMBER, operator: "SJ", note: "Köpt på loppis" };

export async function sharedFleet(browser, base, screenshot) {
  const api = base + "/api/catalog/1";
  const people = [];
  const errors = [];

  async function person(name) {
    const context = await browser.newContext({ locale: "sv-SE", viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    people.push(context);
    page.setDefaultTimeout(20_000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base + "/logga-in");
    await page.getByRole("button", { name, exact: true }).click();
    await page.waitForURL(base + "/fordon");
    return page;
  }
  const share = async (roll) => {
    const answer = await owner.request.post(base + "/prov/delning", { data: { till: GUEST, fran: OWNER, roll } });
    assert.equal(answer.status(), 204);
  };
  const fleetHeading = (page) => page.getByRole("heading", { name: "Fordon", level: 1, exact: true }).waitFor();

  const owner = await person(OWNER);
  const guest = await person(GUEST);
  const picker = guest.getByRole("combobox", { name: "Vagnpark", exact: true });
  const chooseShared = async () => {
    await guest.goto(base + "/fordon");
    await picker.selectOption({ label: TITLE });
    await guest.getByText(`Du arbetar i ${TITLE}.`).waitFor();
    await guest.getByRole("searchbox").first().fill(`Delad ${NUMBER}`);
    await guest.getByRole("link", WAGON).first().waitFor();
  };
  try {
    const made = await owner.request.post(api + "/vehicles", { data: CARD });
    assert.equal(made.status(), 201);
    const car = await made.json();
    const uid = (await (await owner.request.post(api + "/tags/simulated")).json()).uid;
    const linked = await owner.request.post(`${api}/tags/${uid}/link`, { data: { vehicle: car.id, confirm: true } });
    assert.equal(linked.status(), 200);

    // 1. Nothing is shared: an empty fleet of one's own, and nothing to choose between.
    await fleetHeading(guest);
    await guest.getByText(EMPTY).waitFor();
    assert.equal(await picker.count(), 0);

    // 2. To look. The choice is there although the own fleet is empty (CAT-50).
    await share("viewer");
    await guest.reload();
    await picker.waitFor();
    await guest.getByText(EMPTY).waitFor();
    await chooseShared();
    await screenshot(guest, "delad-tittar");
    assert.equal(await guest.locator(".cat-meny").filter({ hasText: "Lägg till fordon" }).count(), 0);
    await guest.getByRole("link", WAGON).first().click();
    await guest.getByText("Fordonet har en tagg. Bara ägaren ser den.").waitFor(); // CAT-47
    assert.equal(await guest.getByRole("link", { name: "Ändra", exact: true }).count(), 0);
    assert.equal((await guest.content()).includes(uid), false, "Taggens identitet syns för den som tittar.");

    // 3. To edit: the change is the owner's to see at once, with the owner's own things left.
    await share("editor");
    await chooseShared();
    await guest.getByRole("link", WAGON).first().click();
    await guest.getByRole("link", { name: "Ändra", exact: true }).first().click();
    await guest.getByLabel("Bolag", { exact: true }).fill("Green Cargo");
    await guest.getByRole("button", { name: "Spara", exact: true }).click();
    await guest.getByText("Green Cargo", { exact: true }).first().waitFor();
    for (const owners of ["Låna ut", "Ta bort fordonet"]) {
      assert.equal(await guest.getByRole("button", { name: owners, exact: true }).count(), 0, owners);
      assert.equal(await guest.getByRole("link", { name: owners, exact: true }).count(), 0, owners);
    }
    await screenshot(guest, "delad-redigerar");
    const after = await (await owner.request.get(`${api}/vehicles/${car.id}`)).json();
    assert.deepEqual([after.operator, after.version, after.note], ["Green Cargo", car.version + 1, CARD.note]);
    assert.equal(after.tags.length, 1);

    // 4. The sharing ends while the guest is in the fleet: the next step leaves it, says so, and
    // opens the guest's own (CAT-48).
    await share(null);
    await guest.getByRole("link", { name: "Fordon", exact: true }).first().click();
    await guest.getByText(`${TITLE} delas inte med dig längre. Du är i din egen vagnpark.`, { exact: true }).waitFor();
    await guest.getByText(EMPTY).waitFor();
    assert.equal(await guest.getByRole("link", WAGON).count(), 0);
    assert.equal(await guest.getByText(`Du arbetar i ${TITLE}.`).count(), 0);
    assert.equal(await picker.count(), 0);
    await screenshot(guest, "delad-slut");
    // The line is about that moment: it goes with the next page.
    await guest.getByRole("link", { name: "Träffar", exact: true }).first().click();
    await guest.getByRole("heading", { name: "Träffar", level: 1, exact: true }).waitFor();
    assert.equal(await guest.getByText("delas inte med dig längre", { exact: false }).count(), 0);
    const gone = await guest.request.get(`${api}/vehicles/${car.id}?fleet=${(await (await owner.request.get(api + "/session")).json()).account.id}`);
    assert.equal(gone.status(), 404);
    assert.deepEqual(errors, []);
    console.log("Delad vagnpark: tittar, redigerar och slut, också med en tom egen lista.");
  } finally {
    await share(null).catch(() => undefined);
    for (const context of people) await context.close();
  }
}
