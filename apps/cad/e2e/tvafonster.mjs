// Two sessions with the same draft. Only the stale save should get 409 (#538).
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { conflicts } from "./konflikter.mjs";

const base = process.env.PROV_ADRESS;
assert.match(base ?? "", /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
let part = "inloggning";
const problems = [];
const seen = [];

try {
  const open = async label => {
    const page = await browser.newPage({ locale: "sv-SE" });
    page.on("pageerror", () => problems.push("JavaScript-fel"));
    conflicts(page, base, () => label, message => seen.push(message));
    await page.goto(base + "/moduler");
    await page.getByRole("button", { name: "Provkonto A" }).click();
    await page.getByRole("heading", { name: /modulbibliotek|Moduler/ }).first().waitFor();
    return page;
  };
  const first = await open("första fönstret");
  const second = await open("andra fönstret");
  part = "skapa modulen";
  const api = base + "/api/cad/1/modules";
  const result = await first.request.post(api, { data: {
    name: "Spår vid bryggan", scale: "H0",
    shape: { kind: "straight", length: 950, width: 500 },
    gables: ["A", "B"].map(end => ({ end, tracks: [145, 210] })),
  } });
  assert.equal(result.status(), 201);
  const { id } = await result.json();
  const address = api + "/" + id;
  const detail = base + "/moduler/" + id;
  part = "öppna samma version";
  for (const [page, name] of [[first, "Bryggan väster"], [second, "Bryggan öster"]]) {
    await page.goto(detail);
    await page.getByRole("link", { name: "Ändra måtten" }).click();
    await page.locator('input[name="namn"]').fill(name);
  }
  for (const [page, status] of [[first, 200], [second, 409]]) {
    part = status === 200 ? "första ändringen" : "spara äldre underlag";
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "PUT" && r.url() === address),
      page.getByRole("button", { name: "Spara", exact: true }).click(),
    ]);
    assert.equal(response.status(), status);
  }
  part = "konfliktbesked och omladdning";
  await second.getByText(/Modulen har en nyare version/).first().waitFor();
  const saved = await second.request.get(address);
  assert.equal(saved.status(), 200);
  const data = await saved.json();
  assert.equal(data.version, 2);
  assert.equal(data.name, "Bryggan väster");
  await second.goto(detail);
  await second.getByRole("heading", { name: "Bryggan väster" }).waitFor();
  assert.deepEqual(problems, []);
  assert.deepEqual(seen, ["andra fönstret · HTTP 409 · PUT /api/cad/1/modules/{module}"]);
  console.log("CAD · två redigerare, ett väntat konfliktsvar och den första ändringen kvar i version 2.");
} catch {
  // Playwright's full call log can contain the actual module address.
  throw new Error(`CAD · två redigerare · ${part} · ${seen.join(", ") || "inget konfliktsvar"}`);
} finally {
  await browser.close();
}
