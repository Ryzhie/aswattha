// W111 — Internet: the address bar's reading of what was typed.

import { describe, expect, it } from "vitest";
import {
  domainOf,
  looksLikeAddress,
  normalizeAddress,
  plainError,
  prettyAddress,
  resolveAddress,
  searchUrlFor,
} from "../internet";

describe("the Internet address bar", () => {
  it("tells a web address from a search", () => {
    expect(looksLikeAddress("https://example.com")).toBe(true);
    expect(looksLikeAddress("example.com")).toBe(true);
    expect(looksLikeAddress("docs.rs/serde")).toBe(true);
    expect(looksLikeAddress("localhost:5173")).toBe(true);
    expect(looksLikeAddress("ashvattha tree")).toBe(false);
    expect(looksLikeAddress("example")).toBe(false);
    expect(looksLikeAddress("")).toBe(false);
  });

  it("adds https:// when the person left it off", () => {
    expect(normalizeAddress("example.com")).toBe("https://example.com");
    expect(normalizeAddress("  https://example.com/a  ")).toBe("https://example.com/a");
    expect(normalizeAddress("docs.rs/serde")).toBe("https://docs.rs/serde");
  });

  it("resolves a link to a page and words to a search", () => {
    expect(resolveAddress("example.com/essay")).toEqual({ kind: "url", url: "https://example.com/essay" });
    expect(resolveAddress("how do trees grow")).toEqual({ kind: "search", query: "how do trees grow" });
    expect(resolveAddress("   ")).toBeNull();
  });

  it("shows the site's own name and the address without its scheme", () => {
    expect(domainOf("https://www.themarginalian.org/2026/12/x/")).toBe("themarginalian.org");
    expect(domainOf("https://en.wikipedia.org/wiki/Ficus")).toBe("en.wikipedia.org");
    expect(prettyAddress("https://example.com/a/")).toBe("example.com/a");
  });

  it("sends searches to DuckDuckGo's plain HTML page, no key", () => {
    expect(searchUrlFor("ashvattha tree")).toBe("https://html.duckduckgo.com/html/?q=ashvattha%20tree");
  });

  it("turns a failure into one plain line, never a stack trace", () => {
    expect(plainError(new Error("could not find that site — check the address\n    at fetch (x.ts:1)"))).toBe(
      "could not find that site — check the address",
    );
    expect(plainError("plain words")).toBe("plain words");
    expect(plainError({ weird: true })).toBe("Something went wrong — try again.");
  });
});
