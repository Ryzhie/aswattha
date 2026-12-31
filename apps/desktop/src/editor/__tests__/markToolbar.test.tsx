import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkToolbar } from "../MarkToolbar";
import { HIGHLIGHT_COLORS, TEXT_COLOR_NAMES, activeMarksAt } from "../marks";

const noop = () => {};

function render(active?: ReturnType<typeof activeMarksAt>) {
  return renderToStaticMarkup(
    <MarkToolbar
      rect={{ left: 100, top: 200, bottom: 220 }}
      existingLinkUrl={null}
      active={active}
      onApply={noop}
      onApplyLink={noop}
      onClear={noop}
      onClose={noop}
    />,
  );
}

describe("MarkToolbar active state", () => {
  it("renders every format button and all ten colour swatches", () => {
    const html = render(activeMarksAt("plain text", 0, 5));
    for (const mark of ["bold", "italic", "strikethrough", "underline", "code", "link", "clear"]) {
      expect(html).toContain(`data-mark="${mark}"`);
    }
    for (const c of HIGHLIGHT_COLORS) expect(html).toContain(`data-hl="${c}"`);
    for (const c of TEXT_COLOR_NAMES) expect(html).toContain(`data-fg="${c}"`);
    expect(html).toContain('data-hl="none"');
    expect(html).toContain('data-fg="none"');
    expect(html).toContain('data-testid="mark-toolbar"');
    // Nothing active on plain text.
    expect(html).not.toContain('data-active="true"');
  });

  it("lights up the marks that cover the selection", () => {
    const doc = "**==amber:hot==**";
    const active = activeMarksAt(doc, 11, 12);
    expect(active.bold).toBe(true);
    expect(active.highlight).toBe("amber");
    expect(active.italic).toBe(false);
    const html = render(active);
    const btn = (mark: string) => {
      const m = html.match(new RegExp(`<button[^>]*data-mark="${mark}"[^>]*>`));
      return m?.[0] ?? "";
    };
    expect(btn("bold")).toContain('data-active="true"');
    expect(btn("bold")).toContain('aria-pressed="true"');
    expect(btn("bold")).toContain("on");
    expect(btn("italic")).toContain('data-active="false"');
    expect(btn("italic")).toContain('aria-pressed="false"');
    expect(html).toMatch(/<button[^>]*data-hl="amber"[^>]*data-active="true"[^>]*>/);
    expect(html).toMatch(/<button[^>]*data-hl="green"[^>]*data-active="false"[^>]*>/);
  });

  it("shows strike, underline, code, link and text colour as active from parsed marks", () => {
    const strike = render(activeMarksAt("~~gone~~", 2, 5));
    expect(strike).toMatch(/<button[^>]*data-mark="strikethrough"[^>]*data-active="true"[^>]*>/);
    const under = render(activeMarksAt("<u>under</u>", 3, 7));
    expect(under).toMatch(/<button[^>]*data-mark="underline"[^>]*data-active="true"[^>]*>/);
    const code = render(activeMarksAt("`code`", 1, 4));
    expect(code).toMatch(/<button[^>]*data-mark="code"[^>]*data-active="true"[^>]*>/);
    const link = render(activeMarksAt("[site](https://example.com)", 1, 4));
    expect(link).toMatch(/<button[^>]*data-mark="link"[^>]*data-active="true"[^>]*>/);
    const fg = render(activeMarksAt("{sky:blue}", 6, 9));
    expect(fg).toMatch(/<button[^>]*data-fg="sky"[^>]*data-active="true"[^>]*>/);
  });
});
