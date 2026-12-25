// CAD på engelska (ST10), i en egen webbläsare med svenska som språk: knappen English i sidfoten byter
// språk, valet står kvar, och varje sida provas i datorns och mobilens bredd. Körs från bibliotek.mjs,
// när biblioteket har moduler, foton, en anläggning och en import från AnyRail.
import { engelskSida } from "../../design/e2e/engelska.mjs";
import { en } from "../src/engelska.ts";

/** Kontots och modulernas namn, som de heter i databasen. */
const NAMN = /^Provkonto [A-D]$|^Linje \d+$|^Ändmodul Ä\d+$/;

export async function engelska(page, { base, shot, check }) {
  const context = await page.context().browser().newContext({ locale: "sv-SE", colorScheme: "light", viewport: { width: 1440, height: 900 } });
  try {
    const english = await context.newPage();
    const errors = [];
    english.on("pageerror", (error) => errors.push(error.message));
    await english.goto(`${base}/logga-in`);
    await english.getByRole("heading", { name: "Logga in i TrainMeet CAD" }).waitFor();
    await english.getByRole("button", { name: "English" }).click();
    await english.getByRole("heading", { name: "Log in to TrainMeet CAD" }).waitFor();
    await engelskSida(english, en, "inloggningen", NAMN);
    await shot(english, "90-engelska-inloggningen");
    await english.getByRole("button", { name: "Provkonto A" }).click();
    await english.getByRole("heading", { name: "Modules", exact: true }).waitFor();

    const own = (selector) => english.locator(selector).evaluateAll((links) => [...new Set(links.map((a) => new URL(a.href).pathname))]);
    const modules = (await own('main a[href^="/moduler/"]')).filter((path) => /^\/moduler\/[0-9a-f-]{36}$/.test(path));
    check(modules.length > 3, "Biblioteket ska ha moduler när engelskan provas.");
    await english.goto(`${base}/anlaggningar`);
    await english.locator('main a[href^="/anlaggningar/"]').first().waitFor();
    const assemblies = (await own('main a[href^="/anlaggningar/"]')).slice(0, 1);

    // Byt åt båda håll med osparade värden, utan att skicka eller öppna om sidan.
    await english.goto(`${base}/moduler/ny/rak`);
    const moduleName = english.locator('input[name="namn"]');
    const profile = english.locator('select[name="profil-A"]');
    await moduleName.fill("Prov på två språk");
    await profile.selectOption("h0-mmm-enkelspar");
    const writes = [];
    const record = (request) => { if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(request.method()); };
    const reloaded = () => writes.push("load");
    english.on("request", record);
    english.on("load", reloaded);
    for (const [button, lang, name] of [["Svenska", "sv", "Ny rak modul"], ["English", "en", "New straight module"]]) {
      await english.getByRole("button", { name: button }).click();
      await english.getByRole("heading", { name, exact: true }).waitFor();
      check(await english.locator("html").getAttribute("lang") === lang, "Dokumentets språk följde inte valet.");
      check(await moduleName.inputValue() === "Prov på två språk", "Modulens namn försvann vid språkbytet.");
      check(await profile.inputValue() === "h0-mmm-enkelspar", "Vald profil försvann vid språkbytet.");
    }
    english.off("request", record);
    english.off("load", reloaded);
    check(!writes.length, "Språkbytet skickade formuläret eller öppnade om sidan.");

    const only = (process.env.PROV_SIDOR ?? "").split(",").filter(Boolean);
    const pagesOf = (modules) => only.length ? only : [
      "/moduler", "/moduler/ny", "/moduler/ny/rak", "/moduler/ny/kurva", "/moduler/ny/trapets", "/moduler/ny/foto",
      "/moduler/ny/skiss", "/moduler/ny/anyrail", "/anlaggningar", "/gavelprofiler",
      ...assemblies, ...assemblies.map((path) => `${path}/studio`),
      ...modules.flatMap((path) => ["", "/ritning", "/foto", "/landskap", "/historik", "/exportera"].map((tab) => path + tab)),
    ];
    for (const width of [1440, 390]) {
      await english.setViewportSize({ width, height: 844 });
      let number = 0;
      // Mobilens egna sidor (#90) finns bara i mobilens bredd, där fem moduler räcker för måtten på sidan.
      for (const path of width === 390 ? [...pagesOf(modules.slice(0, 5)), "/m/ny", "/m/ny/matt", "/m/ny/skiss"] : pagesOf(modules)) {
        await english.goto(base + path, { waitUntil: "networkidle" });
        const name = `${path} vid ${width} px`;
        await engelskSida(english, en, name, NAMN).catch((error) => errors.push(error.message));
        number += 1;
        // Tillgängligheten på varje sorts sida; modulerna efter de första har samma texter.
        if (number <= 24 || path.startsWith("/m/")) await shot(english, `9${width === 390 ? "2" : "1"}-engelska-${String(number).padStart(2, "0")}`);
      }
    }
    check(errors.length === 0, `Fel på de engelska sidorna:\n${errors.join("\n")}`);

    // Tillbaka till svenska, från sidfoten på vilken sida som helst.
    await english.goto(`${base}/moduler`);
    await english.getByRole("button", { name: "Svenska" }).click();
    await english.getByRole("heading", { name: "Moduler", exact: true }).waitFor();
  } finally {
    await context.close();
  }
}
