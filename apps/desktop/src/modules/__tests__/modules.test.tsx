// W104 — the modules shell: four switches, a registry that decides what each
// one is, and an honest surface behind every switch that is not built yet.

import { beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MODULE_BY_ID, MODULES, moduleOf } from "../registry";
import { MODULE_IDS, moduleOn, resetModuleState, setModuleOn } from "../prefs";
import { ModuleSurface } from "../ModuleSurface";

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
  resetModuleState();
});

describe("the modules registry", () => {
  it("holds the four modules of the vision, in order", () => {
    expect(MODULES.map((m) => m.id)).toEqual(["input", "practice", "life", "internet"]);
    expect(MODULE_IDS).toEqual(["input", "practice", "life", "internet"]);
  });

  it("gives every module a name, one-line purpose, icon, surface and its coming work", () => {
    const surfaces = new Set<unknown>();
    for (const m of MODULES) {
      expect(m.name.length, m.id).toBeGreaterThan(0);
      expect(m.purpose.length, m.id).toBeGreaterThan(20);
      expect(m.purpose, m.id).not.toContain("\n");
      expect(m.icon.length, m.id).toBeGreaterThan(0);
      expect(m.surface, `${m.id} has a surface`).toBeTruthy();
      surfaces.add(m.surface);
      expect(m.willDo.length, `${m.id} lists what it will do`).toBeGreaterThan(0);
      for (const step of m.willDo) {
        expect(step.name.length, m.id).toBeGreaterThan(0);
        expect(step.about.length, m.id).toBeGreaterThan(0);
      }
      expect(m.now.length, `${m.id} says what exists so far`).toBeGreaterThan(0);
    }
    expect(surfaces.size, "each module opens its own surface").toBe(MODULES.length);
  });

  it("carries the north-star sub-features", () => {
    const names = (id: (typeof MODULE_IDS)[number]) => MODULE_BY_ID[id].willDo.map((s) => s.name.toLowerCase()).join(" | ");
    // W107 — YouTube shipped; W108 — Essays shipped: both are in the "so far"
    // line, not the plan.
    expect(MODULE_BY_ID.input.now.toLowerCase()).toMatch(/youtube/);
    expect(names("input")).not.toMatch(/youtube/);
    expect(MODULE_BY_ID.input.now.toLowerCase()).toMatch(/essay/);
    expect(names("input")).not.toMatch(/essay/);
    // W112 — Books shipped: the reading list, highlights and resurfacing are
    // in the "so far" line, not the plan.
    expect(MODULE_BY_ID.input.now.toLowerCase()).toMatch(/book/);
    expect(names("input")).not.toMatch(/book/);
    // W115 — Reddit shipped; X is not here (its API is paid).
    expect(MODULE_BY_ID.input.now.toLowerCase()).toMatch(/reddit/);
    expect(names("input")).not.toMatch(/reddit/);
    expect(MODULE_BY_ID.input.now.toLowerCase()).toMatch(/x is not here/);
    expect(names("input")).toMatch(/cosmos and pinterest/);
    expect(names("input")).toMatch(/archive/);
    expect(names("practice")).toMatch(/question/);
    expect(names("practice")).toMatch(/generator/);
    expect(names("practice")).toMatch(/spaced repetition/);
    // W110 — Life shipped the capture line, calendar, todos, money, water and
    // goals; W114 — habits, gym minutes and the Tree of life. They are in the
    // "so far" line, not the plan.
    expect(MODULE_BY_ID.life.now.toLowerCase()).toMatch(/capture line/);
    expect(names("life")).not.toMatch(/calendar|todo|water|habit|gym|tree of life/);
    // W113 — the Sunday reset and the vision board are here too, said plainly.
    expect(MODULE_BY_ID.life.now.toLowerCase()).toMatch(/sunday reset/);
    expect(MODULE_BY_ID.life.now.toLowerCase()).toMatch(/vision board/);
    expect(names("life")).not.toMatch(/reset|vision/);
    // W114 — habits, gym minutes and the Tree of life are in the "so far" line.
    expect(MODULE_BY_ID.life.now.toLowerCase()).toMatch(/habit/);
    expect(MODULE_BY_ID.life.now.toLowerCase()).toMatch(/gym/);
    expect(MODULE_BY_ID.life.now.toLowerCase()).toMatch(/tree of life/);
    expect(names("life")).toMatch(/health/);
    // W111 — Internet shipped the reader, search and the kept shelf; they are
    // in the "so far" line, not the plan.
    expect(MODULE_BY_ID.internet.now.toLowerCase()).toMatch(/reader/);
    expect(MODULE_BY_ID.internet.now.toLowerCase()).toMatch(/duckduckgo/);
    expect(MODULE_BY_ID.internet.now.toLowerCase()).toMatch(/shelf/);
    expect(names("internet")).not.toMatch(/reader|search|shelf/);
    expect(names("internet")).toMatch(/browser/);
  });

  it("is honest about what exists: Input, Practice, Life and Internet are ready today", () => {
    expect(MODULES.filter((m) => m.ready).map((m) => m.id)).toEqual(["input", "practice", "life", "internet"]);
  });

  it("starts Life and Internet off by default even though they work (their switches are opt-in)", () => {
    expect(MODULE_BY_ID.life.ready).toBe(true);
    expect(MODULE_BY_ID.life.defaultOn).toBe(false);
    expect(MODULE_BY_ID.internet.ready).toBe(true);
    expect(MODULE_BY_ID.internet.defaultOn).toBe(false);
  });

  it("finds a module by tab kind and nothing else", () => {
    expect(moduleOf("input")?.name).toBe("Input");
    expect(moduleOf("home")).toBeUndefined();
    expect(moduleOf("note")).toBeUndefined();
  });
});

describe("the module switches", () => {
  it("start off, except Input and Practice which are already there", () => {
    const vault = "/vaults/main";
    expect(moduleOn(vault, "input")).toBe(true);
    expect(moduleOn(vault, "life")).toBe(false);
    expect(moduleOn(vault, "internet")).toBe(false);
    expect(moduleOn(vault, "practice")).toBe(true);
  });

  it("remembers each vault's own switches", () => {
    setModuleOn("/vaults/a", "life", true);
    expect(moduleOn("/vaults/a", "life")).toBe(true);
    expect(moduleOn("/vaults/b", "life")).toBe(false);

    setModuleOn("/vaults/a", "input", false);
    expect(moduleOn("/vaults/a", "input")).toBe(false);
    expect(moduleOn("/vaults/b", "input")).toBe(true);

    setModuleOn("/vaults/a", "practice", false);
    expect(moduleOn("/vaults/a", "practice")).toBe(false);
    expect(moduleOn("/vaults/b", "practice")).toBe(true);
  });

  it("persists to storage and is read back on the next launch", () => {
    setModuleOn("/vaults/a", "life", true);
    expect(localStorage.getItem("aswattha.modules.v1:/vaults/a")).toBe(JSON.stringify({ life: true }));

    resetModuleState();
    expect(moduleOn("/vaults/a", "life")).toBe(true);
    expect(moduleOn("/vaults/a", "input")).toBe(true);
    expect(moduleOn("/vaults/a", "internet")).toBe(false);
  });

  it("falls back to the defaults on a corrupt row", () => {
    localStorage.setItem("aswattha.modules.v1:/vaults/a", "{ not json");
    resetModuleState();
    expect(moduleOn("/vaults/a", "internet")).toBe(false);
    expect(moduleOn("/vaults/a", "practice")).toBe(true);

    localStorage.setItem("aswattha.modules.v1:/vaults/a", JSON.stringify({ input: "yes", practice: 1, nope: true }));
    resetModuleState();
    expect(moduleOn("/vaults/a", "input")).toBe(true);
    expect(moduleOn("/vaults/a", "internet")).toBe(false);
    expect(moduleOn("/vaults/a", "practice")).toBe(true);
  });

  it("treats no vault as its own set", () => {
    expect(moduleOn(null, "internet")).toBe(false);
    setModuleOn(null, "internet", true);
    expect(moduleOn(null, "internet")).toBe(true);
    expect(moduleOn("/vaults/a", "internet")).toBe(false);
  });
});

describe("the honest module surface", () => {
  // W111 — every module of the vision now has real work behind its switch, so
  // the not-built surface is exercised with a module that is not built yet.
  const notBuilt = { ...MODULE_BY_ID.internet, ready: false, now: "Nothing here yet — this is a placeholder." };

  it("says what the module is for, what exists so far, and what will come", () => {
    const html = renderToStaticMarkup(<ModuleSurface def={notBuilt} />);
    expect(html).toContain(`data-testid="module-surface-${notBuilt.id}"`);
    expect(html).toContain(notBuilt.name);
    expect(html).toContain(notBuilt.purpose);
    expect(html).toContain("Not built yet");
    expect(html).toContain(notBuilt.now);
    for (const step of notBuilt.willDo) expect(html).toContain(step.name);
  });

  it("offers no dead controls: a surface with nothing to open renders no button", () => {
    const html = renderToStaticMarkup(<ModuleSurface def={notBuilt} />);
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<a ");
  });

  it("renders the real action it is handed", () => {
    const html = renderToStaticMarkup(<ModuleSurface def={MODULE_BY_ID.input} action={<button type="button">Open the Library</button>} />);
    expect(html).toContain("Open the Library");
  });
});
