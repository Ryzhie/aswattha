import { describe, expect, it } from "vitest";
// @ts-expect-error — node builtins exist under vitest, the app tsconfig ships no node types
import { readFileSync } from "node:fs";

const tokens: string = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");
const ui: string = readFileSync(new URL("../../ui/ui.css", import.meta.url), "utf8");
const coherence: string = readFileSync(new URL("../coherence.css", import.meta.url), "utf8");

describe("W84 optical alignment", () => {
  it("defines one cap-height optical shift", () => {
    expect(tokens).toMatch(/--optical-cap:\s*\.75px/);
  });

  it("gives every Seg item equal horizontal padding", () => {
    const m = ui.match(/\.ui-seg-item\s*\{[^}]*\}/);
    expect(m).not.toBeNull();
    expect(m![0]).toMatch(/padding:\s*0 var\(--s-2\)/);
    expect(ui).not.toMatch(/\.ui-seg-item\s*\{[^}]*padding[^;]*\b2px/);
  });

  it("drops the 14px control labels onto their cap band", () => {
    expect(ui).toMatch(/\.ui-btn-label\s*\{[^}]*translateY\(/);
    expect(ui).toMatch(/\.ui-chip-label,\s*\.ui-tag-label,\s*\.ui-state-chip[^{]*\{[^}]*translateY\(var\(--optical-cap\)\)/);
    expect(coherence).toMatch(/\.sidebar \.sb-tab \.sb-tab-label\s*\{\s*transform:\s*translateY\(var\(--optical-cap\)\)/);
    expect(coherence).toMatch(/\.sidebar \.folder-row \.fname\s*\{\s*transform:\s*translateY\(var\(--optical-cap\)\)/);
  });
});
