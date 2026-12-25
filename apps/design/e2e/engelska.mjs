// Sidorna på engelska (ST10): finns någon av appens svenska texter kvar på en sida, och ryms sidan?
//
//   import { engelskSida } from "../../design/e2e/engelska.mjs";
//   import { en } from "../src/engelska.ts";
//   await engelskSida(page, en, "biblioteket");
//
// Provet letar efter appens svenska texter, som de står i engelska.ts, och efter serverns, som de står
// i contracts/english. Det personerna har döpt eller skrivit står kvar som det är. Ett namn som är
// samma ord som en av texterna nämns i namn, ett reguljärt uttryck.
import { readdirSync, readFileSync } from "node:fs";

const FRASER = new URL("../../../contracts/english/", import.meta.url);
/** Serverns texter på svenska och engelska (contracts/language.py). En fras per rad. */
const servern = Object.fromEntries(readdirSync(FRASER).filter((name) => name.endsWith(".py")).flatMap((name) =>
  [...readFileSync(new URL(name, FRASER), "utf8").matchAll(/^ {4}("(?:[^"\\]|\\.)*"): ("(?:[^"\\]|\\.)*"),$/gm)]
    .map(([, swedish, english]) => [JSON.parse(swedish), JSON.parse(english).replaceAll("#}", "}")])));

/** Appens och serverns svenska texter som syns på sidan, i text eller i det en skärmläsare läser. */
export async function svenskaKvar(page, app) {
  const en = { ...servern, ...app };
  const english = new Set(Object.values(en));
  const swedish = Object.keys(en).filter((text) => en[text] !== text && !english.has(text.trim()));
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = (texts) => texts.map((text) => `^${text.trim().split(/\{\w+\}/).map(escape).join("(.+)")}$`)
    // Bara värden och tecken, som "{v} · {v2}", säger inget om språket.
    .filter((pattern) => /[A-Za-zÅÄÖåäö]{3}/.test(pattern.replaceAll("(.+)", "")));
  // "The interlocking’s panel" är engelska, fast den slutar som "{name}s panel".
  return page.evaluate(([patterns, translated]) => {
    const swedish = new RegExp(patterns.join("|"));
    const theirs = new RegExp(translated.join("|"));
    const own = { test: (text) => swedish.test(text) && !theirs.test(text) };
    const seen = new Set();
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const texts = node.nodeType === Node.TEXT_NODE
        ? (node.parentElement?.closest("script, style, [lang=sv]") ? [] : [node.textContent])
        : node.closest("[lang=sv]") ? [] : ["aria-label", "title", "placeholder", "alt"].map((name) => node.getAttribute(name));
      for (const text of texts) if (text?.trim() && own.test(text.trim())) seen.add(text.trim());
    }
    return [...seen];
  }, [patterns(swedish), patterns(Object.values(en).flatMap((text) => text.split("|")))]);
}

/** Sidan är på engelska, inget svenskt av appens egna texter är kvar, och den ryms på bredden. */
export async function engelskSida(page, en, name, namn = null) {
  const language = await page.evaluate(() => document.documentElement.lang);
  if (language !== "en") throw new Error(`${name}: sidan säger att språket är ${language}.`);
  const left = (await svenskaKvar(page, en)).filter((text) => !namn?.test(text));
  if (left.length) throw new Error(`${name}: svenska texter på den engelska sidan: ${left.join(" | ")}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (wide > 0) throw new Error(`${name}: sidan är ${wide} px bredare än fönstret på engelska.`);
}
