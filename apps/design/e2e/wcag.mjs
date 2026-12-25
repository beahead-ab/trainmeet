// Tillgänglighetskontrollen i webbläsarproven: WCAG 2.2 nivå A och AA (ST13, CAT-201).
//
//   node --import ./apps/design/e2e/wcag.mjs apps/<app>/e2e/<prov>.mjs
//
// Varje gång ett prov sparar en bild går axe-core igenom sidan som den ser ut just då. Provet
// fortsätter, och till sist räknas bristerna upp och provet blir rött. Kontrollen körs i en egen
// värld i webbläsaren, så sidans innehållsskydd och en stillastående klocka påverkar den inte.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename } from "node:path";
import { chromium } from "playwright-core";

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const LEVELS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
// Ställverkspanelen följer förebilden och är undantagen (ST13). Dit räknas bilden av ett Stream Deck,
// som visar samma knappar som det riktiga decket, i Ställverket och i Studio.
const EXEMPT = ["svg.stv-panel", "svg.panel", ".sd-grid", ".sds-ruta"];

const found = new Map();
let pictures = 0;

const CHECK = `(async () => {
  const exempt = ${JSON.stringify(EXEMPT)}.filter((selector) => document.querySelector(selector));
  const result = await axe.run({ include: [["html"]], exclude: exempt.map((selector) => [selector]) }, {
    runOnly: { type: "tag", values: ${JSON.stringify(LEVELS)} },
    resultTypes: ["violations"],
    iframes: false,
  });
  // En knapp som just nu ligger bakom en fast list kan rullas fram: den är inte för liten.
  const covered = (node) => node.any.some((check) => check.data?.messageKey === "partiallyObscured");
  return JSON.stringify(result.violations.flatMap((rule) =>
    rule.nodes.filter((node) => !covered(node)).map((node) => ({
      rule: rule.id,
      where: node.target.join(" "),
      html: node.html.slice(0, 160),
      why: [...node.any, ...node.all, ...node.none][0]?.message ?? rule.help,
    }))));
})()`;

async function check(page, picture) {
  const session = await page.context().newCDPSession(page);
  try {
    const { frameTree } = await session.send("Page.getFrameTree");
    const { executionContextId } = await session.send("Page.createIsolatedWorld", {
      frameId: frameTree.frame.id,
      worldName: "tillganglighet",
    });
    const evaluate = async (expression, awaitPromise) => {
      const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
        expression,
        contextId: executionContextId,
        awaitPromise,
        returnByValue: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    // Utan skript på sidan går inga klockor, och axe-core väntar för alltid. Då kontrolleras en kopia.
    const ticks = await Promise.race([
      evaluate("new Promise((done) => setTimeout(() => done(true), 0))", true).catch(() => false),
      new Promise((done) => setTimeout(() => done(false), 2000)),
    ]);
    if (!ticks) return await checkCopy(page, picture);
    await evaluate(`${AXE};true`, false);
    const width = await evaluate("innerWidth", false);
    pictures += 1;
    for (const item of JSON.parse(await evaluate(CHECK, true))) {
      const key = `${item.rule} ${item.html}`;
      if (!found.has(key)) found.set(key, { ...item, picture, width });
    }
  } finally {
    await session.detach().catch(() => {});
  }
}

async function checkCopy(page, picture) {
  const copy = await page.context().browser().newPage({ viewport: page.viewportSize() ?? undefined });
  try {
    await copy.setContent(await page.content());
    await check(copy, picture);
  } finally {
    await copy.close();
  }
}

// Alla sidor delar samma klass, så det räcker att byta skärmbilden på den en gång.
const launch = chromium.launch.bind(chromium);
let wrapped = false;
chromium.launch = async (...options) => {
  const browser = await launch(...options);
  if (!wrapped) {
    wrapped = true;
    const page = await browser.newPage();
    const Page = Object.getPrototypeOf(page);
    await page.close();
    const screenshot = Page.screenshot;
    Page.screenshot = async function (settings) {
      await check(this, settings?.path ? basename(String(settings.path)) : "utan namn");
      return screenshot.call(this, settings);
    };
  }
  return browser;
};

process.on("exit", (code) => {
  if (found.size) {
    console.error(`\nTillgängligheten (WCAG 2.2 AA): ${found.size} brister.`);
    for (const { rule, where, html, why, picture, width } of found.values())
      console.error(`- ${rule} i ${picture} (${width} px): ${where}\n    ${html}\n    ${why}`);
    if (!code) process.exitCode = 1;
  } else if (pictures) {
    console.log(`Tillgängligheten (WCAG 2.2 AA): ${pictures} ${pictures === 1 ? "bild" : "bilder"} utan brister.`);
  }
});
