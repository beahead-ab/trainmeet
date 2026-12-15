import { describe, expect, it } from "vitest";
import { extent, geometry, placeDerailer, placeHalt } from "./rita";
import { moveCursor, objectLabel, objectsAt, selectedNode } from "./ritmarkor";
import { blank, provby } from "./ritaprov";

describe("Rita with a keyboard", () => {
  it("keeps arrow keys on the grid, even before the first track", () => {
    const { model } = blank();
    const g = geometry(model);
    const box = extent(model, g);
    const corner = [box.x, box.y] as const;
    expect(moveCursor(model, g, box, [...corner], "ArrowLeft")).toEqual(corner);
    expect(moveCursor(model, g, box, [...corner], "ArrowUp")).toEqual(corner);
    expect(moveCursor(model, g, box, [0, 0], "ArrowRight")).toEqual([1, 0]);
    expect(moveCursor(model, g, box, [1, 0], "ArrowDown")).toEqual([1, 1]);
    expect(moveCursor(model, g, box, [1, 1], "PageDown")).toEqual([1, 1]);
    expect(moveCursor(model, g, box, [1, 1], "Tab")).toBeNull();
    expect(objectsAt(model, g, [1, 1])).toEqual([]);
  });

  it("walks both ways through switches, including a half cell in an imported plan", () => {
    const { model } = provby();
    const g = geometry(model);
    const box = extent(model, g);
    const node = model.switches[0]!.node;
    g.cells.set(node, [8.5, 4]);
    expect(moveCursor(model, g, box, [0, 0], "PageDown")).toEqual([8.5, 4]);
    expect(moveCursor(model, g, box, [0, 0], "PageUp")).toEqual([24, 4]);
    expect(moveCursor(model, g, box, [8.5, 4], "PageDown")).toEqual([24, 4]);
    expect(moveCursor(model, g, box, [24, 4], "PageDown")).toEqual([8.5, 4]);
    expect(moveCursor(model, g, box, [8.5, 4], "PageUp")).toEqual([24, 4]);
    expect(selectedNode(model, node)).toEqual({ kind: "switch", id: "1" });
    expect(objectsAt(model, g, [8.5, 4]).map(objectLabel)).toEqual(["växel 1"]);
  });

  it("offers the same objects as the pointer and names what is under the cursor", () => {
    const { model } = placeDerailer(provby(), [16, 7]).drawing;
    const g = geometry(model);
    expect(objectsAt(model, g, [2, 4]).map(objectLabel)).toEqual(["utfart A"]);
    expect(objectsAt(model, g, [5, 4]).map(objectLabel)).toEqual(["signal A1", expect.stringMatching(/^punkt /)]);
    expect(objectsAt(model, g, [16, 7]).map(objectLabel)[0]).toBe("spårspärr 3");
    expect(objectsAt(model, g, [16, 4]).map(objectLabel)[0]).toMatch(/^spår /);
    const halt = placeHalt(provby(), [4, 4], "east").drawing.model;
    expect(objectsAt(halt, geometry(halt), [4, 4]).map(objectLabel)[0]).toMatch(/^linjeplats /);
  });
});
