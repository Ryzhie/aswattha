import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FlowDragLine } from "../FlowPicker";

describe("FlowDragLine", () => {
  it("draws the line from the grabbed glyph to the pointer", () => {
    const html = renderToStaticMarkup(<FlowDragLine from={{ x: 100, y: 100 }} x={200} y={150} />);
    expect(html).toContain('class="flow-drag-svg "');
    expect(html).toContain("left:92px");
    expect(html).toContain("top:92px");
    expect(html).toContain("width:116px");
    expect(html).toContain("height:66px");
    // from = (8, 8) in the svg's own box, end = (108, 58)
    expect(html).toContain('x1="8"');
    expect(html).toContain('y1="8"');
    expect(html).toContain('x2="108"');
    expect(html).toContain('y2="58"');
    expect(html).toContain('r="2.6"');
  });

  it("marks the line locked once it sits on a target row", () => {
    const html = renderToStaticMarkup(<FlowDragLine from={{ x: 40, y: 40 }} x={40} y={90} locked />);
    expect(html).toContain("flow-drag-svg locked");
    expect(html).toContain('r="3.6"');
  });
});
