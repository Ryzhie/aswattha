import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { isExternalUrl, openExternal } from "../openExternal";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

// The test runner has no DOM: give the helper the one global it reads.
const g = globalThis as unknown as { window?: { open?: unknown; __TAURI_INTERNALS__?: unknown } };
let openTab: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  openTab = vi.fn();
  g.window = { open: openTab };
});

afterEach(() => {
  delete g.window;
});

describe("openExternal", () => {
  it("only lets http(s) URLs through", () => {
    expect(isExternalUrl("https://github.com/Ryzhie/aswattha")).toBe(true);
    expect(isExternalUrl("http://example.com")).toBe(true);
    expect(isExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isExternalUrl("aswattha://note/1")).toBe(false);
  });

  it("blocks a non-web scheme before any opener runs", async () => {
    const opener = vi.fn();
    expect(await openExternal("javascript:alert(1)", opener)).toBe(false);
    expect(opener).not.toHaveBeenCalled();
  });

  it("in the desktop shell sends the URL to the Tauri opener plugin", async () => {
    g.window!.__TAURI_INTERNALS__ = {};
    expect(await openExternal("https://github.com/Ryzhie/aswattha")).toBe(true);
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", { url: "https://github.com/Ryzhie/aswattha" });
    expect(openTab).not.toHaveBeenCalled();
  });

  it("falls back to a browser tab in the web demo", async () => {
    expect(await openExternal("https://github.com/Ryzhie/aswattha/issues")).toBe(true);
    expect(openTab).toHaveBeenCalledWith("https://github.com/Ryzhie/aswattha/issues", "_blank", "noopener,noreferrer");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("reports failure instead of throwing when the opener rejects", async () => {
    const opener = vi.fn(async () => {
      throw new Error("no browser");
    });
    expect(await openExternal("https://github.com/Ryzhie/aswattha", opener)).toBe(false);
  });
});
