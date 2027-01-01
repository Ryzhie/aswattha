import { describe, expect, it } from "vitest";
import {
  closableForKind,
  defaultTabTitle,
  ensureTab,
  locationFromTab,
  sameLocation,
} from "../navigation";
import { loadOpenTabs, saveOpenTabs } from "../tabs";
import type { Tab } from "../store";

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
}

describe("folder index tabs", () => {
  it("has a default title and is closable", () => {
    expect(defaultTabTitle("folder")).toBe("Folder index");
    expect(closableForKind("folder")).toBe(true);
  });

  it("keeps the folder path through the tab location and reopen", () => {
    const loc = { tabKey: "folder:03 ANALYSIS", kind: "folder" as const, folderPath: "03 ANALYSIS", title: "03 ANALYSIS" };
    const { tabs, added } = ensureTab<Tab>([], loc);
    expect(added).toBe(true);
    expect(tabs[0]).toMatchObject({ key: "folder:03 ANALYSIS", kind: "folder", folderPath: "03 ANALYSIS", title: "03 ANALYSIS" });
    const back = locationFromTab(tabs[0]);
    expect(back.folderPath).toBe("03 ANALYSIS");
    expect(sameLocation(loc, back)).toBe(true);
  });

  it("distinguishes two folder branches as separate locations", () => {
    const a = locationFromTab({ key: "folder:01 SPECS", kind: "folder", folderPath: "01 SPECS", title: "01 SPECS", closable: true });
    const b = locationFromTab({ key: "folder:03 ANALYSIS", kind: "folder", folderPath: "03 ANALYSIS", title: "03 ANALYSIS", closable: true });
    expect(sameLocation(a, b)).toBe(false);
  });

  it("survives a reload with its folder path", () => {
    const storage = new MemStorage();
    const tabs: Tab[] = [
      { key: "home", kind: "home", title: "Home", closable: false },
      { key: "folder:03 ANALYSIS", kind: "folder", folderPath: "03 ANALYSIS", title: "03 ANALYSIS", closable: true },
      { key: "note:n1", kind: "note", noteId: "n1", title: "A stream", closable: true },
    ];
    saveOpenTabs(tabs, "folder:03 ANALYSIS", storage as unknown as Storage);
    const loaded = loadOpenTabs(storage as unknown as Storage);
    expect(loaded).not.toBeNull();
    expect(loaded!.activeKey).toBe("folder:03 ANALYSIS");
    expect(loaded!.tabs.map((t) => t.key)).toEqual(["folder:03 ANALYSIS", "note:n1"]);
    expect(loaded!.tabs[0]).toMatchObject({ kind: "folder", folderPath: "03 ANALYSIS", title: "03 ANALYSIS" });
  });
});
