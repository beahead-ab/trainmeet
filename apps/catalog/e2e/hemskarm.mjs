// CAT-27, CAT-202. Check the installed app's start address and icons in the built Catalog.
import assert from "node:assert/strict";

export async function homeScreen(page, base) {
  const path = "/manifest.webmanifest";
  const response = await page.request.get(base + path);
  assert.equal(response.status(), 200);
  assert.match(response.headers()["content-type"], /^application\/(manifest\+)?json\b/);
  const manifest = await response.json();
  assert.equal(manifest.name, "TrainMeet Catalog");
  assert.equal(manifest.short_name, "Catalog");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/fordon");
  assert.equal(manifest.scope, "/");
  assert.equal((await page.request.post(base + path)).status(), 405);
  for (const address of [manifest.start_url, "/blippa", "/logga-in"]) {
    await page.goto(base + address);
    const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
    assert.match(viewport, /viewport-fit=cover/);
    assert.doesNotMatch(viewport, /user-scalable\s*=\s*(0|no)|maximum-scale\s*=/i);
    assert.equal(await page.locator('link[rel="manifest"]').getAttribute("href"), path);
    assert.equal(await page.locator('meta[name="apple-mobile-web-app-title"]').getAttribute("content"), "Catalog");
    assert.equal(await page.locator('link[rel="apple-touch-icon"]').getAttribute("href"), "/apple-touch-icon.png");
  }
  const sizes = new Set();
  for (const icon of manifest.icons) {
    assert.equal(new URL(icon.src, base).origin, new URL(base).origin);
    const image = await page.request.get(new URL(icon.src, base).href);
    assert.equal(image.status(), 200);
    assert.equal(image.headers()["content-type"].split(";")[0], icon.type);
    if (icon.type === "image/svg+xml") {
      assert.equal(icon.sizes, "any");
      continue;
    }
    const result = await page.evaluate(async ({ src, purpose }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      if (purpose === "maskable") {
        // The entire TM mark must survive a circular mask. The background goes to all edges.
        const canvas = document.createElement("canvas");
        const size = img.naturalWidth;
        canvas.width = canvas.height = size;
        const g = canvas.getContext("2d");
        g.drawImage(img, 0, 0);
        const pixels = g.getImageData(0, 0, size, size).data;
        let dots = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] !== 255) throw new Error("Ikonen har en genomskinlig kant.");
          if (pixels[i] < 180) continue;
          const radius = Math.hypot((i / 4) % size - size / 2, Math.floor(i / 4 / size) - size / 2);
          if (radius > size * 0.4) throw new Error("En del av TM hamnar utanför den säkra ytan.");
          dots++;
        }
        if (!dots) throw new Error("TM saknas.");
      }
      return [img.naturalWidth, img.naturalHeight].join("x");
    }, icon);
    assert.equal(result, icon.sizes, icon.src);
    if (icon.src === "/apple-touch-icon.png") assert.equal(result, "180x180");
    for (const purpose of (icon.purpose ?? "any").split(" ")) sizes.add(result + " " + purpose);
  }
  for (const required of ["180x180 any", "192x192 any", "512x512 any", "512x512 maskable"]) {
    assert(sizes.has(required), "Ikon saknas för " + required);
  }
}
