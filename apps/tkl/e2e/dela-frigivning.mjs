// Studio › Dela stationen, Lokal frigivning (STV-51), på den lilla provstationen direkt efter delen
// Lastplatsen: spår 2 blir ett område som tågklareraren kan släppa för växling. TKL föreslår att
// växel 1 låses åt andra hållet, och Ta med förslaget lägger in det. I Ställverket slås den på med
// sin knapp: växel 1 ligger låst i plus och vägen in till spår 2 nekas tills den slås av. Sist tas
// frigivningen bort igen, så att stationen är som innan för proven efter.
import assert from "node:assert/strict";

const NAME = "Växling på spår 2";

export async function localRelease(page, tkl, screenshot) {
  const url = tkl + "/api/tkl/1/studio/dela";
  const interlocking = async () => (await page.request.get(tkl + "/api/tkl/1/stallverk")).json();
  const order = async (path, data) => (await page.request.post(tkl + "/api/tkl/1/stallverk/" + path, { data })).json();
  const button = name => page.getByRole("button", { name, exact: true });
  const saved = page.getByText("Utkast, sparat på datorn", { exact: true });
  const used = page.getByText("Används i Ställverket", { exact: true });
  const before = await (await page.request.get(url)).json();
  for (const route of (await interlocking()).routes) assert.ok((await order("release", { route: route.id })).accepted);

  await page.goto(tkl + "/studio/dela");
  await used.waitFor();
  await button("+ Ny lokal frigivning").click();
  await page.getByLabel("Den lokala frigivningens namn").fill(NAME);
  await page.getByText("har inget område", { exact: false }).waitFor();
  const svg = page.locator("svg.dela-svg");
  for (const piece of before.parts[0].pieces) {
    const line = svg.locator(`polyline[data-piece="${piece}"]`);
    if ((await line.getAttribute("data-area")) !== "ja") await line.press("Enter");
    await svg.locator(`polyline[data-piece="${piece}"][data-area="ja"]`).waitFor({ state: "attached" });
  }
  const suggested = page.getByRole("region", { name: "Förslag" });
  await suggested.getByText("1 +", { exact: false }).waitFor();
  await screenshot(page, "frigivning-forslag");
  await button("Ta med förslaget").press("Enter");
  await suggested.waitFor({ state: "detached" });
  assert.equal(await page.getByLabel("Läge för 1 medan området är frigivet").inputValue(), "+");
  await svg.locator('g[data-switch="1"][data-border]').waitFor({ state: "attached" });
  await saved.waitFor();
  await page.getByText("Inga problem: delarna kan användas.").waitFor();
  // Listorna för en del hör inte till en frigivning, och utkastet står kvar efter en omladdning.
  assert.equal(await page.getByRole("region", { name: "Växelgator", exact: true }).count(), 0);
  await page.reload();
  await page.getByRole("navigation", { name: "Lokal frigivning" }).getByRole("button", { name: NAME, exact: true }).press("Enter");
  assert.equal(await page.getByLabel("Den lokala frigivningens namn").inputValue(), NAME);
  await screenshot(page, "frigivning");
  await button("Använd").click();
  await used.waitFor();

  await page.goto(tkl + "/");
  const lamp = page.locator(`button[data-function="${NAME}"]`);
  await lamp.click();
  await page.locator(`button[data-function="${NAME}"][aria-pressed="true"]`).waitFor();
  const on = await interlocking();
  assert.equal(on.switches["1"]?.position, "+");
  const refused = await order("lever", { switch: "1", position: "-" });
  assert.equal(refused.accepted, false, "Växel 1 gick att lägga medan området är frigivet.");
  await screenshot(page, "frigivning-pa");
  await lamp.click();
  await page.locator(`button[data-function="${NAME}"][aria-pressed="false"]`).waitFor();

  await page.goto(tkl + "/studio/dela");
  await page.getByRole("navigation", { name: "Lokal frigivning" }).getByRole("button", { name: NAME, exact: true }).press("Enter");
  await button("Ta bort den lokala frigivningen").press("Enter");
  await page.getByLabel("Delens namn").waitFor();
  await saved.waitFor();
  await button("Använd").click();
  await used.waitFor();
  const after = await (await page.request.get(url)).json();
  assert.deepEqual([after.parts, after.releases], [before.parts, before.releases]);
  console.log("Lokal frigivning: området på spår 2 låste växel 1 i plus ur TKL:s förslag, slogs på och av i Ställverket och togs bort igen.");
}
