// ST10, #1098. Two independent language choices on the same module handoff.
// These are trial accounts and a synthetic track plan. Never record the QR link.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const heading = (page, name) => page.getByRole("heading", { name, exact: true }).first().waitFor();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const dimensions = async (page, shot, name) => {
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(extra <= 1, name + " exceeds the viewport by " + extra + " px");
  await shot(page, name);
};

export async function sprak(current, { base, shot }) {
  const browser = current.context().browser();
  const pc = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: "en-GB", colorScheme: "light" });
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "sv-SE", colorScheme: "dark" });
  const errors = [];
  for (const page of [pc, phone]) page.on("pageerror", (e) => errors.push(e.name));
  try {
    await pc.goto(base + "/moduler");
    await heading(pc, "Sign in to TrainMeet CAD");
    await dimensions(pc, shot, "en-01-sign-in-1440");
    await button(pc, "Provkonto B").click();
    await pc.locator(".cad-bibliotek").waitFor();
    await pc.goto(base + "/moduler/ny");
    await heading(pc, "New module");
    await dimensions(pc, shot, "en-02-new-1440");
    await button(pc, "Show QR code").click();
    await pc.getByText("Can’t scan?").click();
    const link = await pc.locator("[data-mobil-lank]").getAttribute("href");
    assert.ok(link && new URL(link).hash);
    await phone.goto(link);
    await heading(phone, "Hur vill du börja?");
    assert.ok(!new URL(phone.url()).hash);
    await button(phone, "EN · Change the language to English").click();
    await heading(phone, "How would you like to start?");
    await dimensions(phone, shot, "en-03-start-390");
    await phone.getByRole("button", { name: /Dimensions only/ }).click();
    const name = "Mått {0} & A";
    const field = phone.locator('input[name="mobil-namn"]');
    await field.fill(name);
    await phone.locator('input[name="mobil-langd"]').fill("1480");
    await phone.locator('input[name="mobil-bredd"]').fill("500");
    await button(phone, "SV · Byt språk till svenska").click();
    assert.equal(await field.inputValue(), name);
    await button(phone, "EN · Change the language to English").click();
    assert.equal(await phone.locator('input[name="mobil-langd"]').inputValue(), "1480");
    await dimensions(phone, shot, "en-04-dimensions-390");
    await phone.getByRole("button", { name: /Next · end plates/ }).click();
    await button(phone, "Save module").waitFor();
    await phone.locator('input[name="mobil-gavel-A-0"]').fill("140");
    await button(phone, "FREMO double track").waitFor();
    await dimensions(phone, shot, "en-05-end-plates-390");
    await phone.reload();
    await button(phone, "Save module").waitFor();
    await button(phone, "Save module").click();
    await heading(phone, "Dimensions saved");
    await dimensions(phone, shot, "en-06-saved-390");

    await pc.goto(base + "/moduler");
    await pc.getByText(name, { exact: true }).first().waitFor();
    await pc.getByText("Custom end plate · 1 track").first().waitFor();
    assert.equal(await pc.locator(".cad-bibliotek select").first().locator("option:checked").innerText(), "My module library");
    await dimensions(pc, shot, "en-07-library-1440");
    await pc.goto(base + "/moduler/ny");
    await pc.getByRole("link", { name: "Straight module" }).click();
    await heading(pc, "New straight module");
    const editor = pc.locator('input[name="namn"]');
    await editor.fill("Skiss Ä1");
    await button(pc, "Byt språk till svenska").click();
    await heading(pc, "Ny rak modul");
    assert.equal(await editor.inputValue(), "Skiss Ä1");
    await button(pc, "Change the language to English").click();
    await dimensions(pc, shot, "en-08-edit-1440");

    const file = join(mkdtempSync(join(tmpdir(), "cad-import-")), "Module.xml");
    execFileSync("uv", ["run", "--locked", "python", "-m", "cad.tests.anyrail_syntetisk", file, join(file, "../Pair.xml")],
      { cwd: fileURLToPath(new URL("../../../", import.meta.url)), stdio: "inherit" });
    await pc.goto(base + "/moduler/ny/anyrail");
    await heading(pc, "Import from AnyRail");
    await pc.locator('input[name="fil"]').setInputFiles(file);
    await pc.getByText(/74 parts · 6 modules · 4 switches/).waitFor();
    const details = pc.locator("details.cad-anyrail-kontroll", { hasText: "Inferred switches" });
    assert.ok(await details.evaluate((el) => el.open));
    await pc.getByRole("link", { name: "DXF, entire station" }).waitFor();
    await dimensions(pc, shot, "en-09-import-1440");
    await pc.getByLabel("Confirm switch 4").check();
    await pc.getByText("All inferred switches are confirmed.").waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await phone.close();
    await pc.close();
  }
}
