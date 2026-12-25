import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Shape } from "./api";
import { ModuleDrawing } from "./Drawing";

const texts = (html: string) => [...html.matchAll(/<text[^>]*class="cad-matt"[^>]*>([^<]*)</g)].map((m) => m[1]);
const straight = { kind: "straight", length: 1500, width: 700 } as Shape;
const curve = { kind: "curve", radius: 2003.2, angle: 29.94, width: 500, edge: "outer", sides: "bent" } as Shape;

describe("Måtten i ritningen ovanifrån (bilderna modul-rak och modul-kurva)", () => {
  it("has the length, the width and each gable's chain from Kant 1", () => {
    const html = renderToStaticMarkup(<ModuleDrawing shape={straight} tracks={[[330, 380], [245, 295, 345]]} measured />);
    expect(texts(html)).toEqual(["330", "50", "245", "50", "50", "700", "1500"]);
  });

  it("has each gable's own width on a trapezoid, from its own corner", () => {
    const shape = { kind: "trapezoid", length: 685, width_a: 480, width_b: 280, offset: 100 } as Shape;
    const html = renderToStaticMarkup(<ModuleDrawing shape={shape} tracks={[[140], [140]]} measured />);
    expect(texts(html)).toEqual(["140", "480", "140", "280", "685"]);
  });

  it("has the string, the sagitta, the radius to track 1 and the angle on a curve", () => {
    const html = renderToStaticMarkup(<ModuleDrawing shape={curve} tracks={[[200, 250], [200, 250]]} measured />);
    expect(texts(html)).toEqual(["snöre 1035", "pilhöjd 68", "R 2003 till spår 1", "30°"]);
  });

  it("puts a number outwards when the tracks lie close, so that two never overlap", () => {
    const html = renderToStaticMarkup(<ModuleDrawing shape={{ ...straight, length: 4000 } as Shape} tracks={[[330, 380, 430], []]} measured />);
    const at = [...html.matchAll(/<text x="([^"]*)" y="([^"]*)"[^>]*class="cad-matt"[^>]*>50</g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(at.length).toBe(2);
    expect(at[0]![0]).not.toBe(at[1]![0]);
  });

  it("has no measures in the library's small pictures or where they are not asked for", () => {
    expect(texts(renderToStaticMarkup(<ModuleDrawing shape={straight} tracks={[[330], [330]]} />))).toEqual([]);
    expect(texts(renderToStaticMarkup(<ModuleDrawing shape={straight} tracks={[[330], [330]]} small measured />))).toEqual([]);
  });
});
