/// <reference types="vite/client" />
import { parseSync } from "vite";
import { expect, test } from "vitest";

// A switch of language redraws the page without loading it again (sprak.tsx). A text that a module
// reads once, when it loads, then stays in the first language. Read it in a function or a getter.
const READ_LATER = new Set(["LANGUAGE", "LOCALE"]);
// The language itself, and each app's start, which says the page's first language.
const START = ["sprak.tsx", "main.tsx"];

type Node = { type?: string; name?: unknown; callee?: Node; start: number; end: number };

function readAtLoad(name: string, text: string): string[] {
  const parsed = parseSync(name, text);
  expect(parsed.errors).toEqual([]);
  const found: string[] = [];
  const look = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(look);
    if (!value || typeof value !== "object") return;
    const node = value as Node;
    const type = node.type ?? "";
    // What a function or a getter does happens later. Imports, exports by name and types read nothing.
    if (/Function|^Import|^ExportNamed.*Specifier|^ExportSpecifier|^TS/.test(type)) return;
    const called = type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === "t";
    if (called || (type === "Identifier" && READ_LATER.has(node.name as string))) {
      found.push(`${name}:${text.slice(0, node.start).split("\n").length} ${text.slice(node.start, node.end).slice(0, 60)}`);
      return;
    }
    Object.values(node).forEach(look);
  };
  look(parsed.program.body);
  return found;
}

test("a text outside a function is found, one in a function or a getter is not", () => {
  expect(readAtLoad("a.ts", 'const A = { x: t("Spara") };\nconst day = LOCALE;')).toEqual(["a.ts:1 t(\"Spara\")", "a.ts:2 LOCALE"]);
  expect(readAtLoad("a.tsx", 'const A = { get x() { return t("Spara"); } };\nconst b = () => [t("Spara"), LANGUAGE];\nconst C = () => <p>{t("Spara")}</p>;')).toEqual([]);
});

const FILES = import.meta.glob<string>("../../*/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });

// The apps with English texts. An image is built with its own apps only, "Tester" with all of them.
const APPS = Object.keys(FILES).flatMap((path) => /^\.\.\/\.\.\/([^/]+)\/src\/engelska\.ts$/.exec(path)?.[1] ?? []);

test.each(["design", ...APPS])("%s reads its texts when they are shown", (app) => {
  const own = Object.entries(FILES)
    .map(([path, text]) => [path.replace(/^\.\//, "design/src/").replace("../../", ""), text] as const)
    .filter(([path]) => path.startsWith(`${app}/src/`) && !/\.test\.tsx?$/.test(path) && !START.some((file) => path.endsWith(`/${file}`)));
  expect(own.length).toBeGreaterThan(1);
  expect(own.flatMap(([path, text]) => readAtLoad(path, text))).toEqual([]);
});
