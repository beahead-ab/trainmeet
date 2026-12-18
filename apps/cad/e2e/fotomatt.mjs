// Run last, on the synthetic Fotostation made by foto.mjs. Save a deliberate
// difference on B3 in PostgreSQL. Read the actual photo position from the job.
import assert from "node:assert/strict";
import { join } from "node:path";

export async function fotomatt(page, { base, shot }) {
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(base).hostname));
  const api = base + "/api/cad/1";
  const get = async path => {
    const response = await page.request.get(api + path);
    assert.equal(response.status(), 200);
    return response.json();
  };
  const list = await get("/modules?library=mine&scale=H0");
  const { id } = list.modules.find(m => m.name === "Fotostation");
  const path = "/modules/" + id;
  const before = await get(path);
  const job = await get("/photos/" + before.photo.job);
  const track = job.measures.find(m => m.gable === "B" && m.track === 3);
  const offset = Math.round(track.photo) + 35;
  const gables = before.gables.map(({ end, norm, profile, tracks }) => ({
    end, norm, profile, tracks: end === "B" ? [tracks[0], tracks[1], offset] : tracks,
  }));
  const saved = await page.request.put(api + path, { data: {
    base: before.version, name: before.name, scale: before.scale, shape: before.shape, gables,
  } });
  assert.equal(saved.status(), 200);
  const row = page.locator(".cad-mattrad").filter({ hasText: "Gavel B · spår 3" });
  const button = name => row.getByRole("button", { name, exact: true });
  const again = async () => {
    await page.reload();
    await row.waitFor();
  };
  await page.goto(base + "/moduler/" + id + "/foto/" + job.id);
  await button("Behåll " + offset).click();
  await button("Visa avvikelsen").click();
  assert.equal((await get(path)).version, before.version + 1);
  const size = page.viewportSize();
  for (const width of [1920, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 1080 });
    await page.emulateMedia({ colorScheme: width === 320 ? "dark" : "light" });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot(page, "matt-b3-" + width);
    const drawing = page.getByRole("img", { name: "Uträtad ritning" });
    const zoom = end => page.getByRole("button", { name: "Förstora gavel " + end });
    if (width === 1920) {
      assert.equal(await zoom("A").count(), 0);
      continue;
    }
    const original = await drawing.getAttribute("viewBox");
    const widthOfDrawing = async () => (await drawing.boundingBox()).width;
    const full = await widthOfDrawing();
    assert.ok(full <= width);
    const capture = async name => {
      if (!shot.dir) return;
      await drawing.evaluate(el => {
        const top = el.closest(".cad-kort").getBoundingClientRect().top;
        const header = document.querySelector("header").getBoundingClientRect();
        window.scrollBy(0, top - header.bottom - 12);
      });
      await page.screenshot({ path: join(shot.dir, "matt-" + name + ".png") });
    };
    await capture("hel");
    const under = page.getByRole("button", { name: "Fotot under", exact: true });
    for (const end of ["A", "B"]) {
      await zoom(end).press("Enter");
      assert.ok(await widthOfDrawing() > full);
      const view = page.getByRole("region", { name: "Förstorad ritning" });
      await view.waitFor();
      const readable = () => view.evaluate((el, index) => {
        const rect = el.getBoundingClientRect();
        const labels = el.querySelectorAll(".cad-fotomatt")[index].querySelectorAll("text");
        return labels.length >= 3 && Array.from(labels).every(label => {
          const box = label.getBoundingClientRect();
          return box.height >= 14 && box.left >= rect.left && box.right <= rect.right;
        });
      }, end === "A" ? 0 : 1);
      assert.ok(await readable(), end);
      await under.click();
      assert.ok(await readable(), end);
      assert.equal(await drawing.getAttribute("viewBox"), original);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await capture("gavel-" + end);
      await under.click();
    }
    await page.getByRole("button", { name: "Visa hela ritningen" }).click();
    assert.equal(await widthOfDrawing(), full);
    assert.equal((await get(path)).version, before.version + 1);
  }
  await button("Mät om").press("Enter");
  const field = row.getByRole("textbox");
  await field.fill(String(gables.find(g => g.end === "B").tracks[1]));
  assert.ok(await button("Spara måttet").isDisabled());
  const typed = offset - 0.5;
  await field.fill(String(typed).replace(".", ","));
  const save = async action => {
    const response = page.waitForResponse(r => r.url() === api + path && r.request().method() === "PUT");
    await action();
    assert.equal((await response).status(), 200);
    await again();
  };
  await save(() => field.press("Enter"));
  await button("Behåll " + typed.toLocaleString("sv-SE")).waitFor();
  await save(() => button("Använd " + track.photo.toLocaleString("sv-SE")).click());
  assert.equal(await row.getByRole("button").count(), 0);
  const after = await get(path);
  assert.equal(after.version, before.version + 3);
  assert.equal(after.photo.job, job.id);
  for (const g of after.gables) {
    const expected = [...before.gables.find(old => old.end === g.end).tracks];
    if (g.end === "B") expected[2] = track.photo;
    assert.deepEqual(g.tracks, expected);
  }
  await page.setViewportSize(size);
  await page.emulateMedia({ colorScheme: "light" });
}
