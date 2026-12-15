// The file is local input, even without CAD and ID. Never ask an old JMRI
// program to run or load a real station into the browser test.
import assert from "node:assert/strict";

const file = (name, xml) => ({ name, mimeType: "application/xml", buffer: Buffer.from(xml) });
const source = name => file(name + ".xml", `<layout-config>
  <LayoutEditor name="${name}">
    <positionablepoint ident="EC1" type="EDGE_CONNECTOR" linkedpanel="Väst-sida" x="0" y="12"/>
    <positionablepoint ident="EC2" type="EDGE_CONNECTOR" linkedpanel="Öst-sida" x="70" y="12"/>
    <tracksegment ident="T1" type1="POS_POINT" type2="POS_POINT"
                  connect1name="EC1" connect2name="EC2" blockname="Spår 1"/>
  </LayoutEditor>
  <LayoutEditor name="Ram"/>
  <LogixNGs><script>STYRNING-SOM-INTE-FÅR-FÖLJA-MED</script></LogixNGs>
</layout-config>`);

export async function layoutEditor(page, tkl) {
  const size = page.viewportSize();
  const url = tkl + "/api/tkl/1/studio/rita";
  const get = async () => (await page.request.get(url)).json();
  const start = await get();
  const button = name => page.getByRole("button", { name, exact: true });
  const input = page.getByLabel("JMRI-fil", { exact: true });
  const panel = page.getByRole("combobox", { name: "Panel", exact: true });
  const box = page.getByRole("region", { name: "JMRI-underlag" });
  const propose = button("Gör förslaget i Rita");
  const read = url + "/jmri";
  const response = () => page.waitForResponse(r => r.url().startsWith(read + "/") && r.request().method() === "POST");
  await button("JMRI").press("Enter");
  await input.setInputFiles(file("tom.xml", "<layout-config/>"));
  await box.getByRole("alert").filter({ hasText: "Ingen panel" }).waitFor();
  assert.equal(await propose.count(), 0);

  // The result for the earlier file comes back after the one we want.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const late = page.waitForResponse(r => r.url() === read && r.request().postData().includes("Tidigare"));
  await page.route(read, async route => { await gate; await route.continue(); }, { times: 1 });
  try {
    await Promise.all([page.waitForRequest(read), input.setInputFiles(source("Tidigare"))]);
    await input.setInputFiles(source("Senare"));
    await propose.waitFor();
  } finally {
    release();
  }
  await (await late).finished();
  await panel.selectOption("1");
  await box.getByRole("alert").filter({ hasText: "saknar spårbitar" }).waitFor();
  assert.equal(await propose.count(), 0);
  await panel.selectOption("0");
  assert.equal(await panel.locator("option:checked").innerText(), "1 · Senare");
  await page.setViewportSize({ width: 320, height: 700 });
  await propose.focus();
  assert.ok(await propose.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return document.documentElement.scrollWidth <= innerWidth &&
      document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === el;
  }));
  await button("Tillbaka till Rita").press("Enter");
  await box.waitFor({ state: "hidden" });
  assert.deepEqual(await get(), start);
  await page.setViewportSize(size);

  await button("JMRI").press("Enter");
  await input.setInputFiles(source("Egen"));
  const reply = response();
  await propose.press("Enter");
  assert.equal((await reply).status(), 200);
  await button("Bekräfta förslaget (3)").waitFor();
  assert.ok(await button("Använd ritningen").isDisabled());
  assert.equal(await page.locator("svg.rita-rutnat .antagen").count(), 3);
  const draft = await get();
  assert.equal(draft.state, "draft");
  assert.equal(draft.model.station_id, start.model.station_id);
  assert.equal(draft.model.name, start.model.name);
  assert.ok(!JSON.stringify(draft).includes("STYRNING"));
  await page.reload();
  await button("Bekräfta förslaget (3)").waitFor();

  // A second editor removes the draft while the first reviews a replacement.
  await button("JMRI").press("Enter");
  await input.setInputFiles(source("Annat"));
  const replace = button("Ersätt utkastet med förslaget");
  await replace.waitFor();
  const other = await page.context().newPage();
  try {
    await other.goto(tkl + "/studio/rita");
    await other.getByRole("button", { name: "Släng utkastet" }).press("Enter");
    await other.getByText("Ny ritning", { exact: true }).waitFor();
  } finally {
    await other.close();
  }
  const stopped = response();
  await replace.press("Enter");
  assert.equal((await stopped).status(), 412);
  await page.getByText(/TKL stoppade ditt försök/).waitFor();
  await page.getByText("Ny ritning", { exact: true }).waitFor();
  assert.equal(await box.count(), 0);
  assert.deepEqual((await get()).drawing, start.drawing);
  console.log("JMRI läste bara spårplanen. Senaste filen gällde, avbrott lämnade allt orört och ett gammalt förslag stoppades.");
}
