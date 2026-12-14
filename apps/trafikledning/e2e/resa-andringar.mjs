// TRAFIK-02, #722. Make and drop each change on the same live, unpublished
// overlay. Check both the dispatcher's words and the planner's actual proposal.
import assert from "node:assert/strict";

export async function allChanges({ nu, get, path, api, trip, pkg }) {
  const now = () => get(api + "/now");
  const offers = () => get(path + "/proposals");
  const train = trip.id;
  const [from, to] = trip.calls;
  const section = pkg.sections.find((s) => s.place_a === to.place && s.place_b === from.place);
  const other = pkg.trains.find((t) => t.number === "102" && t.days.includes("fri"));
  const station = pkg.places.find((p) => p.name === "Gårdsjö");
  const middle = other.calls.find((c) => c.place === station.id && c.stops);
  const key = (name) => nu.locator("#change-" + name);
  const select = (name, value) => key(name).selectOption(value);
  const which = () => select("train", train);
  const fill = (name, value) => key(name).fill(value);
  const chip = (name) => key("form").getByRole("button", { name, exact: true }).click();
  const button = nu.locator("#make-change");
  const write = (endpoint) => nu.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === api + endpoint);
  const fits = async () =>
    assert.ok(await nu.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  await nu.goto("/drift");
  const start = await now();
  assert.equal(start.version, 1);
  assert.deepEqual(start.changes, []);
  await nu.getByRole("button", { name: /^Ändringar/ }).first().click();
  const kinds = new Set();
  const make = async (label, edit, expected, description, width = 1440) => {
    await nu.setViewportSize({ width, height: 970 });
    await nu.locator("#new-change").click();
    await nu.getByRole("group", { name: "Slag av driftändring" })
      .getByRole("button", { name: new RegExp("^" + label) }).click();
    await edit();
    assert.ok(await button.isEnabled(), label);
    await fits();
    const [made] = await Promise.all([write("/changes"), button.press("Enter")]);
    assert.ok(made.ok(), label);
    const active = (await now()).changes.filter((item) => item.status !== "dropped");
    assert.equal(active.length, 1);
    const [item] = active;
    assert.equal(item.status, "applied");
    for (const [k, v] of Object.entries(expected)) assert.deepEqual(item.change[k], v, label + " " + k);
    kinds.add(item.change.kind);
    const row = key("list").locator("li").first();
    await row.getByText(/^Gäller/).first().waitFor();
    assert.equal(await row.locator("b").first().innerText(), description);
    await fits();
    const waiting = (await offers()).filter((p) => p.status === "waiting");
    assert.equal(waiting.length, 1);
    const [offer] = waiting;
    assert.equal(offer.id, item.change_id);
    assert.deepEqual(offer.change, item.change);
    assert.deepEqual(offer.names, item.names);
    assert.equal(offer.copied_number, item.copied_number);
    const [dropped] = await Promise.all([
      write("/changes/" + encodeURIComponent(item.change_id) + "/drop"),
      row.getByRole("button", { name: "Släpp", exact: true }).click(),
    ]);
    assert.ok(dropped.ok());
    await row.getByText(/^Släppt/).first().waitFor();
    assert.equal((await offers()).find((p) => p.id === offer.id).status, "withdrawn");
    assert.ok((await now()).changes.every((item) => item.status === "dropped"));
    console.log("Gäller, förslag, släppt, återtaget", width, description);
  };

  await make("Ställ in tåg", which, { kind: "cancel", train }, "Inställt tåg 4103", 390);
  await make("Extratåg", async () => {
    await fill("number", "90124");
    await select("copy", train);
    await fill("departure", "18:14");
  }, { kind: "extra", copy_of: train, number: "90124" }, "Extratåg 90124, kopia av 4103 kl. 18:14");
  await make("Extratåg", async () => {
    await chip("Från–till");
    await fill("number", "90125");
    await select("from", from.place);
    await select("to", from.place);
    await fill("departure", "18:28");
    assert.equal(await button.isEnabled(), false);
    await select("to", to.place);
  }, { kind: "extra", from_place: from.place, to_place: to.place }, "Extratåg 90125 Nättelund–Rotebro kl. 18:28", 320);
  await make("Ändrade tider", async () => {
    await which();
    await fill("minutes", "0");
    assert.equal(await button.isEnabled(), false);
    await fill("minutes", "7");
  }, { kind: "times", train, minutes: 7 }, "Tåg 4103: +7 min", 390);
  await make("Ändrade tider", async () => {
    await which();
    await select("call", to.id);
    await fill("minutes", "-2");
  }, { kind: "times", train, from_call: to.id, minutes: -2 }, "Tåg 4103: −2 min från Rotebro");
  await make("Ändrade driftplatser", () => select("section", section.id),
    { kind: "place", section: section.id, closed: true }, "Sträckan R–Nlu stängd", 320);
  await make("Ändrade driftplatser", async () => {
    await select("section", section.id);
    await chip("Klareras direkt");
  }, { kind: "place", section: section.id, clearance_mode: "direct" }, "Sträckan R–Nlu klareras direkt", 390);
  await make("Ändrade driftplatser", async () => {
    await chip("Driftplats");
    await select("place", from.place);
  }, { kind: "place", place: from.place, place_kind: "unmanned" }, "Nättelund obemannad, sköts av automatiken");
  await make("Ändrat planerat spår", async () => {
    await which();
    await select("call", from.id);
    await select("track", "1");
  }, { kind: "track", call: from.id, track: "1" }, "Tåg 4103 i Nättelund: spår 1", 320);
  await make("Enkel eller dubbel", async () => {
    await select("section", section.id);
    await chip("Enkelspår");
  }, { kind: "tracks", section: section.id, tracks: "single" }, "Sträckan R–Nlu enkelspårig");
  await make("Ändrade trafikdagar", async () => {
    await which();
    await chip("Fre");
    assert.equal(await button.isEnabled(), false);
    await chip("Lör");
  }, { kind: "days", train, days: ["sat"] }, "Tåg 4103 går lördag", 390);
  await make("Byte av tågnummer", async () => {
    await which();
    await fill("number", "90126");
  }, { kind: "number", train, number: "90126" }, "Tåg 4103 får nummer 90126");
  await make("Ej uppehåll", async () => {
    await select("train", other.id);
    await select("call", middle.id);
  }, { kind: "no_stop", call: middle.id, stops: false }, "Tåg 102 passerar utan uppehåll Gårdsjö", 320);
  await make("Anmärkning", async () => {
    await which();
    await select("call", to.id);
    await fill("text", "Ring stationen");
  }, { kind: "note", train, call: to.id, text: "Ring stationen" }, "Anmärkning på tåg 4103 i Rotebro: Ring stationen", 390);

  const end = await now();
  assert.equal(kinds.size, 10);
  assert.equal(end.run_key, start.run_key);
  assert.equal(end.changes.length, 14);
  assert.equal(end.version, 1);
  assert.deepEqual(await get(path + "/versions/1"), pkg);
  return end.run_key;
}
