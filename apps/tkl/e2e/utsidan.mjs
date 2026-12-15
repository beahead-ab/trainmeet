// Utsidan (#794). Bara två fönster på en övningsstation, ingen anslutning till Hubben.
import assert from "node:assert/strict";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const version = page => button(page, "Ny version av utsidan");
const track = page => page.getByLabel("Spår 1, etikett");
const save = page => button(page, "Spara på datorn");
const notice = page => page.locator(".utsidan [role=alert]:focus");

export async function versionList(page, tkl, screenshot) {
  const other = await page.context().newPage();
  const errors = [];
  other.on("pageerror", error => errors.push(error.message));
  const size = page.viewportSize();
  const where = tkl + "/api/tkl/1/studio";
  const read = async () => (await page.request.get(where)).json();
  const first = await read();
  const write = async (window, list, expected, status) => {
    const reply = window.waitForResponse(r => r.url() === where + (list ? "" : "/version") &&
      r.request().method() === (list ? "PUT" : "POST"));
    await (list ? save(window) : version(window)).press("Enter");
    const result = await reply;
    assert.equal(result.request().headers()["x-trainmeet-outside"], expected.revision);
    assert.equal(result.status(), status);
  };
  try {
    await page.setViewportSize({ width: 320, height: 700 });
    for (const window of [page, other]) {
      await window.goto(tkl + "/studio");
      await track(window).waitFor();
    }
    await track(page).fill("Stationshuset");
    await track(other).fill("Lastkajen");
    await write(other, true, first, 200);
    const latest = await read();
    await write(page, true, first, 412);
    await notice(page).waitFor();
    assert.equal(await track(page).inputValue(), "Lastkajen");
    assert.deepEqual(await read(), latest);
    await page.getByText("Min tidigare lista att jämföra med").press("Enter");
    await page.getByText("1 · Stationshuset", { exact: true }).waitFor();
    await page.getByText("Nu · Lastkajen", { exact: true }).waitFor();
    assert.ok(await save(page).isDisabled());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot(page, "utsidan-listan");

    // Stop a version from a stale list and fail the following read once.
    await track(other).fill("Nya kajen");
    await write(other, true, latest, 200);
    const changed = await read();
    await page.route(where, route => route.fulfill({ status: 503, json: { detail: "Tillfälligt avbrott." } }), { times: 1 });
    await write(page, false, latest, 412);
    const retry = button(page, "Läs in utsidan igen");
    await retry.waitFor();
    assert.ok(await version(page).isDisabled() && await track(page).isDisabled());
    await screenshot(page, "utsidan-avbrott");
    await retry.press("Enter");
    await notice(page).waitFor();
    assert.equal(await track(page).inputValue(), "Nya kajen");
    assert.deepEqual(await read(), changed);

    // The server made the version but its reply never reached the owner.
    // Wait with the reply to check that the choice stays locked.
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    let requests = 0;
    await page.route(where + "/version", async route => {
      requests++;
      assert.equal(route.request().headers()["x-trainmeet-outside"], changed.revision);
      const result = await route.fetch();
      assert.equal(result.status(), 200);
      await wait;
      await route.abort();
    });
    try {
      await version(page).press("Enter");
      await page.getByText("Väntar på TKL …").waitFor();
      assert.ok(await version(page).isDisabled() && await track(page).isDisabled());
    } finally {
      release();
    }
    await notice(page).filter({ hasText: "Svaret uteblev" }).waitFor();
    const made = await read();
    assert.equal(requests, 1);
    assert.equal(made.versions.length, first.versions.length + 1);
    assert.ok(await version(page).isDisabled());
    assert.equal(made.changed, false);
    await page.unroute(where + "/version");
    // A deliberate new edit uses the version that was just read back.
    await track(page).fill(first.draft.tracks[0].label);
    await write(page, true, made, 200);
    assert.deepEqual((await read()).draft, first.draft);
    assert.deepEqual(errors, []);
    console.log("Utsidan skyddade listan och versionen. Ett tappat svar gav en enda version.");
  } finally {
    await page.setViewportSize(size);
    await other.close();
  }
}

export async function versionOfModel(page, tkl) {
  const url = tkl + "/api/tkl/1";
  await page.goto(tkl + "/studio");
  await version(page).waitFor();
  const read = async () => (await page.request.get(url + "/studio")).json();
  const older = await read();
  assert.ok(older.station_model);
  const loaded = await page.request.post(url + "/referens/charlottendal/use");
  assert.equal(loaded.status(), 200);
  const now = await read();
  assert.notEqual(older.revision, now.revision);
  await version(page).press("Enter");
  await notice(page).filter({ hasText: "Granska Utsidan" }).waitFor();
  assert.deepEqual(await read(), now);
  assert.equal(await page.locator(".studio table").first().locator("tbody tr").count(), now.draft.tracks.length);
  assert.equal(await page.locator(".studio input").count(), 0);
  await version(page).press("Enter");
  await page.waitForFunction(() => document.querySelector(".studio .primar")?.disabled);
  assert.equal((await read()).versions.length, older.versions.length + 1);
  console.log("Utsidan visade den nya spårplanens spår och väntade på ett eget versionsval.");
}
