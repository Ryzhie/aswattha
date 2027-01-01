// W83 — the botanical plates. Line only, one ink per theme, a caption in mono
// under the drawing, and never on a prose surface.

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  FigLeafMark,
  OpenBookPlate,
  PlateFigure,
  SeedPodPlate,
  SkeletonLeafPlate,
  SprigMark,
  SprigRule,
} from "../../ui/botanical";
import noteEditor from "../../screens/NoteEditor.tsx?raw";
import blockEditor from "../../editor/BlockEditor.tsx?raw";
import thoughtEditor from "../../editor/ThoughtEditor.tsx?raw";
import prose from "../../ui/Prose.tsx?raw";
import reader from "../../screens/BookReader.tsx?raw";
import board from "../../screens/Board.tsx?raw";

const art = [
  ["open book", OpenBookPlate],
  ["seed pod", SeedPodPlate],
  ["skeleton leaf", SkeletonLeafPlate],
  ["sprig", SprigMark],
  ["fig leaf", FigLeafMark],
] as const;

describe("W83 — botanical plates", () => {
  it("every drawing is line only: no fills, no embedded images, aria-hidden", () => {
    for (const [name, Art] of art) {
      const html = renderToStaticMarkup(<Art />);
      expect(html, `${name} is hidden from the reader`).toContain('aria-hidden="true"');
      expect(html, `${name} draws no fills`).not.toMatch(/fill="(?!none)/);
      expect(html, `${name} is hand-built paths`).toMatch(/<path /);
      expect(html, `${name} embeds no raster or external asset`).not.toMatch(/<image|href=|url\(/);
    }
  });

  it("a plate is the drawing and its mono caption", () => {
    const html = renderToStaticMarkup(
      <PlateFigure caption="Plate II · the open book">
        <OpenBookPlate />
      </PlateFigure>,
    );
    expect(html).toContain('class="bot-figure"');
    expect(html).toContain('<figcaption class="bot-cap">Plate II · the open book</figcaption>');
  });

  it("the divider is a rule and a sprig, nothing else", () => {
    const html = renderToStaticMarkup(<SprigRule />);
    expect(html).toContain('class="bot-rule"');
    expect(html.match(/<i><\/i>/g)?.length).toBe(2);
    expect(html.match(/<svg /g)?.length).toBe(1);
  });

  it("no plate sits on a prose or data surface", () => {
    for (const [name, src] of [
      ["NoteEditor", noteEditor],
      ["BlockEditor", blockEditor],
      ["ThoughtEditor", thoughtEditor],
      ["Prose", prose],
      ["BookReader", reader],
      ["Board", board],
    ] as const) {
      expect(src, `${name} must not carry a botanical plate`).not.toMatch(/botanical|bot-plate|bot-figure|SprigRule|FigLeafMark/);
    }
  });
});
