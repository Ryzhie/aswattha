// W70 — the undertones. The dither tooth is only ever a surface texture: an
// empty panel, a canvas, the pulse card. It never sits behind prose.

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EmptyState } from "../../ui";
import { Dither, HueBar, StatLine, StatPlate } from "../Undertone";
import { OpenBookPlate } from "../../ui/botanical";
import noteEditor from "../../screens/NoteEditor.tsx?raw";
import blockEditor from "../../editor/BlockEditor.tsx?raw";
import thoughtEditor from "../../editor/ThoughtEditor.tsx?raw";
import prose from "../../ui/Prose.tsx?raw";
import reader from "../../screens/BookReader.tsx?raw";

describe("W70 — undertones", () => {
  it("a dithered surface carries one aria-hidden dither layer", () => {
    const html = renderToStaticMarkup(<Dither density="soft" field />);
    expect(html).toContain('class="tex tex-soft tex-field"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("an empty panel only carries the tooth when asked", () => {
    const plain = renderToStaticMarkup(<EmptyState icon="book" title="Nothing here" />);
    expect(plain).not.toContain("tex-soft");
    const tooth = renderToStaticMarkup(
      <EmptyState texture="soft" figure={<OpenBookPlate />} title="The shelves are empty" footer={<StatLine items={[["Books", 0]]} />} />,
    );
    expect(tooth).toContain("tex-soft");
    expect(tooth).toContain("tex-host");
    expect(tooth).toContain("ui-empty-figure");
    expect(tooth).not.toContain("ui-empty-icon");
  });

  it("the note screen's prose containers never carry a dither layer", () => {
    for (const [name, src] of [
      ["NoteEditor", noteEditor],
      ["BlockEditor", blockEditor],
      ["ThoughtEditor", thoughtEditor],
      ["Prose", prose],
      ["BookReader", reader],
    ] as const) {
      expect(src, `${name} must not import the undertone dither`).not.toMatch(/Undertone|Dither\b|tex-host|tex-soft|tex-tooth/);
    }
  });

  it("the instruments render real rows and the six-hue bar", () => {
    const plate = renderToStaticMarkup(
      <StatPlate
        items={[
          ["Notes", 32],
          ["Bonds", 79],
        ]}
      />,
    );
    expect(plate.match(/tex-plate-row/g)?.length).toBe(2);
    const bar = renderToStaticMarkup(<HueBar />);
    expect(bar.match(/<i /g)?.length).toBe(6);
  });
});
