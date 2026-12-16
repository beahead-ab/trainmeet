import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InstructionText } from "./InstructionText";

const preview = (text: string) => renderToStaticMarkup(<InstructionText text={text} heading="h3" />);

describe("General instructions in the preview and in Lokföraren (LF21)", () => {
  it("keeps ordinary text, short headings and unmatched markers as written", () => {
    const text = "Först\r\n- Spår **4**\r\n\r\nNy dag.\r\nFråga ## vid behov.\r\n## Sista raden";
    expect(preview(text)).toBe("<div><h3>Först</h3><p>- Spår **4**</p></div>" +
      "<div><p>Ny dag.\nFråga ## vid behov.</p></div><div><p>## Sista raden</p></div>");
    expect(preview("  \n ")).toBe("");
  });

  it("keeps text before and between lists, even if the heading ends in a colon", () => {
    const html = preview("Start 05:00.\r\n## Tjänster:\r\n\r\n- A\n- B\nFråga **först**.\n- **C** och **D**\n\nKlart.");
    expect(html).toBe("<div><p>Start 05:00.</p></div><div><h3>Tjänster:</h3><ul><li>A</li><li>B</li></ul>" +
      "<p>Fråga <strong>först</strong>.</p><ul><li><strong>C</strong> och <strong>D</strong></li></ul><p>Klart.</p></div>");
  });

  it("does not turn a file's links, images or HTML into elements", () => {
    const html = preview("## <a>Start</a>\n- **<img src=x>**\n- [Besök](/annan)\n- ![Bild](/a.png)\nSista **ordet");
    expect(html).toContain("&lt;a&gt;Start&lt;/a&gt;");
    expect(html).toContain("<strong>&lt;img src=x&gt;</strong>");
    expect(html).toContain("[Besök](/annan)");
    expect(html).toContain("![Bild](/a.png)");
    expect(html).toContain("Sista **ordet");
    expect(html).not.toMatch(/<(a|img)\b/);
  });
});
