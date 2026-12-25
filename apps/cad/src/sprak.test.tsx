import { uncovered } from "@trainmeet/design";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Shell } from "./App";
import { en } from "./engelska";
import { StartPage } from "./Mobil";

describe("CAD in Swedish and English (ST10)", () => {
  it("has an English text with the same values for every text", () => {
    expect(uncovered(en)).toEqual([]);
  });

  it("offers English in the foot of the page and on the phone's first page", () => {
    const button = '<button type="button" class="tm-sprak" lang="en"';
    expect(renderToStaticMarkup(<Shell route={{ page: "login" }} host="cad.trainmeet.app" session={null} version={null} />)).toContain(button);
    expect(renderToStaticMarkup(<StartPage onChoose={() => undefined} />)).toContain(button);
  });
});
