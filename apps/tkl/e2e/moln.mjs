// H71, #805, #808. Local TKL in Chrome. Only ID's account row and Synk receipts are
// simulated here. The server cases with a running hub are in tests/test_tkl_id.py.
import assert from "node:assert/strict";

export async function versionChoice(context, tkl, screenshot) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  const review = {
    person: "Övningskonto", cloud: "https://moln.example.test", available: true, bound: false,
    changed: false, saved: 1, local: 1, revision: "start",
  };
  const path = tkl + "/api/tkl/1/id";
  const saves = [];
  const button = name => page.getByRole("button", { name, exact: true });
  const click = async target => {
    await target.focus();
    await page.keyboard.press("Enter");
  };
  const normal = button("Spara i molnet");
  const above = button("Spara ovanpå version 2");
  const settings = async () => {
    await page.goto(tkl + "/installningar");
    await click(button("TrainMeet ID och molnet"));
    await normal.waitFor();
  };
  try {
    await page.route(path, route => route.fulfill({ json: review }));
    await page.route(path + "/save", route => {
      const request = route.request();
      const seen = request.headers()["x-trainmeet-copy"];
      const { on_top: choice } = request.postDataJSON();
      saves.push([seen, choice ?? null]);
      if (seen !== review.revision) {
        return route.fulfill({ status: 412, json: { detail: "Granska den nya versionen." } });
      }
      if (!choice) {
        return route.fulfill({ json: { behind: 2, message: "Det finns en nyare version.", revision: seen } });
      }
      Object.assign(review, { saved: 3, revision: "sparad" });
      return route.fulfill({ json: { version: 3, revision: review.revision } });
    });
    await settings();
    await click(normal);
    await above.waitFor();
    await page.setViewportSize({ width: 320, height: 700 });
    await above.focus();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot(page, "lokal-moln-version");
    Object.assign(review, { local: 2, revision: "ny" });
    await click(above);
    await page.getByRole("alert").filter({ hasText: "Granska den nya versionen." }).waitFor();
    assert.equal(await above.count(), 0);
    await page.getByText("Utsidan på datorn har version 2.", { exact: false }).waitFor();
    await settings();
    await click(normal);
    await above.waitFor();
    await click(above);
    await page.getByText("Sparad som version 3 i molnet.").waitFor();
    assert.deepEqual(saves, [["start", null], ["start", 2], ["ny", null], ["ny", 2]]);
    assert.deepEqual(errors, []);
    console.log("Lokal TKL stoppade ett äldre val. Version 3 först efter ny granskning och Spara ovanpå.");
  } finally {
    await page.close();
  }
}
