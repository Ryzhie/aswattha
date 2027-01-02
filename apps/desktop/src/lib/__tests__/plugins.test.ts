// W117 — Plugins: the per-vault switches, the deterministic command runner and
// the browser demo's example plugin.

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fillTemplate,
  formatPluginDate,
  pluginOn,
  resetPluginState,
  runPluginCommand,
  setPluginOn,
  type PluginRunContext,
} from "../plugins";
import { createDemoPlugins } from "../pluginsDemo";
import type { PluginCommand } from "../types";

class MemStorage {
  private data = new Map<string, string>();
  getItem(k: string) {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  clear() {
    this.data.clear();
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  get length() {
    return this.data.size;
  }
}

beforeEach(() => {
  (globalThis as unknown as { localStorage: MemStorage }).localStorage = new MemStorage();
  resetPluginState();
});

function context(overrides: Partial<PluginRunContext> = {}): PluginRunContext & {
  calls: Record<string, unknown[]>;
} {
  const calls: Record<string, unknown[]> = { openNote: [], createNote: [], insertIntoStream: [], openUrl: [], toast: [] };
  return {
    notes: [],
    activeNoteId: "note_1",
    openNote: (id, title) => calls.openNote.push([id, title]),
    createNote: async (input) => {
      calls.createNote.push(input);
    },
    insertIntoStream: async (id, text) => {
      calls.insertIntoStream.push([id, text]);
    },
    openUrl: (url) => calls.openUrl.push(url),
    toast: (text, kind) => calls.toast.push([text, kind]),
    calls,
    ...overrides,
  };
}

const DAY = new Date(2027, 0, 2, 12, 0, 0);

describe("the plugin switches", () => {
  it("start off for every plugin", () => {
    expect(pluginOn("/vaults/main", "reading-notes")).toBe(false);
  });

  it("remember each vault's own switches", () => {
    setPluginOn("/vaults/a", "reading-notes", true);
    expect(pluginOn("/vaults/a", "reading-notes")).toBe(true);
    expect(pluginOn("/vaults/b", "reading-notes")).toBe(false);
    setPluginOn("/vaults/a", "reading-notes", false);
    expect(pluginOn("/vaults/a", "reading-notes")).toBe(false);
  });

  it("persist to storage and survive a fresh read", () => {
    setPluginOn("/vaults/a", "reading-notes", true);
    expect(localStorage.getItem("aswattha.plugins.v1:/vaults/a")).toBe(JSON.stringify({ "reading-notes": true }));
    resetPluginState();
    expect(pluginOn("/vaults/a", "reading-notes")).toBe(true);
  });

  it("fall back to off on a corrupt row", () => {
    localStorage.setItem("aswattha.plugins.v1:/vaults/a", "{ not json");
    resetPluginState();
    expect(pluginOn("/vaults/a", "reading-notes")).toBe(false);
    localStorage.setItem("aswattha.plugins.v1:/vaults/a", JSON.stringify({ "reading-notes": "yes", other: true }));
    resetPluginState();
    expect(pluginOn("/vaults/a", "reading-notes")).toBe(false);
    expect(pluginOn("/vaults/a", "other")).toBe(true);
  });
});

describe("placeholders", () => {
  it("formats the local date and fills date and title only", () => {
    expect(formatPluginDate(DAY)).toBe("2027-01-02");
    expect(fillTemplate("Reading note — {{date}}", { date: "2027-01-02", title: "T" })).toBe("Reading note — 2027-01-02");
    expect(fillTemplate("{{title}} ({{ DATE }})", { date: "2027-01-02", title: "Here" })).toBe("Here (2027-01-02)");
    expect(fillTemplate("{{ nope }} stays", { date: "2027-01-02" })).toBe("{{ nope }} stays");
  });
});

describe("running a plugin command", () => {
  it("a note command creates the note seeded with its template when none has that title", async () => {
    const command: PluginCommand = {
      id: "new-reading-note",
      title: "New reading note",
      kind: "note",
      note_title: "Reading note — {{date}}",
      template: "# Reading note\n\n{{title}}",
    };
    const ctx = context();
    const outcome = await runPluginCommand(command, ctx, DAY);
    expect(outcome).toBe("created");
    expect(ctx.calls.createNote).toEqual([
      {
        title: "Reading note — 2027-01-02",
        body: "# Reading note\n\nNew reading note",
      },
    ]);
    expect(ctx.calls.openNote).toEqual([]);
  });

  it("a note command opens the existing note instead of making a duplicate", async () => {
    const command: PluginCommand = {
      id: "new-reading-note",
      title: "New reading note",
      kind: "note",
      note_title: "Reading note — {{date}}",
      template: "seed",
    };
    const ctx = context({ notes: [{ id: "n1", title: "Reading note — 2027-01-02" }] });
    const outcome = await runPluginCommand(command, ctx, DAY);
    expect(outcome).toBe("opened");
    expect(ctx.calls.openNote).toEqual([["n1", "Reading note — 2027-01-02"]]);
    expect(ctx.calls.createNote).toEqual([]);
  });

  it("a template command inserts into the active stream", async () => {
    const command: PluginCommand = {
      id: "log",
      title: "Insert a reading log",
      kind: "template",
      text: "What I read:\nI want from it:",
    };
    const ctx = context();
    const outcome = await runPluginCommand(command, ctx, DAY);
    expect(outcome).toBe("inserted");
    expect(ctx.calls.insertIntoStream).toEqual([["note_1", "What I read:\nI want from it:"]]);
  });

  it("a template command with no stream open says so and changes nothing", async () => {
    const command: PluginCommand = { id: "log", title: "Insert a reading log", kind: "template", text: "x" };
    const ctx = context({ activeNoteId: null });
    const outcome = await runPluginCommand(command, ctx, DAY);
    expect(outcome).toBe("error");
    expect(ctx.calls.insertIntoStream).toEqual([]);
    expect(String((ctx.calls.toast[0] as unknown[])[0])).toMatch(/open a stream/i);
  });

  it("a url command hands a web address to the opener and refuses anything else", async () => {
    const good: PluginCommand = { id: "site", title: "Open", kind: "url", url: "https://www.gutenberg.org/" };
    const ctx = context();
    expect(await runPluginCommand(good, ctx, DAY)).toBe("url");
    expect(ctx.calls.openUrl).toEqual(["https://www.gutenberg.org/"]);

    const bad: PluginCommand = { id: "bad", title: "Bad", kind: "url", url: "javascript:alert(1)" };
    const ctx2 = context();
    expect(await runPluginCommand(bad, ctx2, DAY)).toBe("error");
    expect(ctx2.calls.openUrl).toEqual([]);
  });
});

describe("the demo plugin backend", () => {
  it("starts empty and creates the example plugin once", async () => {
    const backend = createDemoPlugins();
    expect((await backend.pluginsList()).plugins).toEqual([]);
    const created = await backend.pluginsCreateExample();
    expect(created.plugins.map((p) => p.id)).toEqual(["reading-notes"]);
    expect(created.plugins[0].commands.map((c) => c.kind)).toEqual(["note", "template", "url"]);
    const again = await backend.pluginsCreateExample();
    expect(again.plugins).toHaveLength(1);
    expect(await backend.pluginsOpenFolder()).toBe(".aswattha/plugins");
  });
});

describe("the palette-facing helper", () => {
  it("is deterministic for a fixed date", async () => {
    const note = vi.fn(async () => undefined);
    const first = context({ createNote: note });
    const second = context({ createNote: note });
    const command: PluginCommand = { id: "a", title: "A", kind: "note", note_title: "{{date}}", template: "x" };
    await runPluginCommand(command, first, DAY);
    await runPluginCommand(command, second, DAY);
    expect(first.calls.createNote).toEqual(second.calls.createNote);
  });
});
