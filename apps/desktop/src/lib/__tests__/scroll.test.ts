import { describe, expect, it } from "vitest";
// @ts-expect-error node builtins — the test runs in vitest's node runner
import { readFileSync } from "node:fs";
// @ts-expect-error node builtins — the test runs in vitest's node runner
import { fileURLToPath } from "node:url";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("scroll ends flat", () => {
  it("pins overscroll-behavior: none on the page and every content scroller", () => {
    const baseCss = read("../../styles/base.css");
    expect(baseCss).toMatch(/html,\s*body\s*\{[^}]*overscroll-behavior:\s*none/);
    const rule = baseCss.split("\n").find((line: string) => line.includes("overscroll-behavior: none") && line.includes(".view"));
    expect(rule).toBeTruthy();
    for (const sel of [".view", ".note-scroll", ".sb-scroll"]) expect(rule).toContain(sel);
  });

  it("never mounts a wheel-driven rubber-band translate on the scrollers", () => {
    expect(read("../../App.tsx")).not.toMatch(/rubberBand/i);
  });
});
