import { describe, expect, it } from "vitest";
import { createDemoBackend } from "../../lib/demo";

describe("folder + rename store actions (demo backend contract)", () => {
  it("creates nested folders, returns the refreshed tree, and rejects traversal", async () => {
    const backend = createDemoBackend();
    const tree = await backend.createFolder("01 SPECS/Sub");
    expect(tree.folders).toContain("01 SPECS");
    expect(tree.folders).toContain("01 SPECS/Sub");
    expect(await backend.listFolders()).toEqual(tree.folders);
    await expect(backend.createFolder("../escape")).rejects.toThrow();
    await expect(backend.createFolder(".aswattha/x")).rejects.toThrow();
    await expect(backend.createFolder("attachments")).rejects.toThrow();
    await expect(backend.createFolder("")).rejects.toThrow();
  });

  it("renames a folder: moves notes, rewrites path links, rejects duplicates and bad names", async () => {
    const backend = createDemoBackend();
    await backend.createFolder("01 SPECS");
    const created = await backend.createNote({ title: "Alpha", body: "Alpha body.", folder: "01 SPECS" });
    expect(created.path).toBe("notes/01 SPECS/alpha.md");
    const linker = await backend.createNote({ title: "Linker", body: "See [[01 SPECS/alpha]]." });

    const tree = await backend.renameFolder("01 SPECS", "10 SPECS");
    expect(tree.notes.find((n) => n.id === created.id)?.path).toBe("notes/10 SPECS/alpha.md");
    expect(tree.folders).toContain("10 SPECS");
    expect(tree.folders).not.toContain("01 SPECS");
    expect(await backend.listFolders()).toEqual(tree.folders);
    const read = await backend.readNote(linker.id);
    expect(read.markdown).toContain("[[10 SPECS/alpha]]");
    expect(read.links.some((l) => l.to_id === created.id)).toBe(true);

    await expect(backend.renameFolder("10 SPECS", "bad/name")).rejects.toThrow();
    await expect(backend.renameFolder("10 SPECS", "..")).rejects.toThrow();
    await backend.createFolder("02 TOPICS");
    await expect(backend.renameFolder("10 SPECS", "02 TOPICS")).rejects.toThrow();
    await expect(backend.renameFolder("missing", "Nope")).rejects.toThrow();
  });

  it("renames a note: file slug moves with the title, title links rewrite, old title stays alias", async () => {
    const backend = createDemoBackend();
    const alpha = await backend.createNote({ title: "Alpha", body: "Alpha body." });
    expect(alpha.path).toBe("notes/alpha.md");
    const linker = await backend.createNote({ title: "Linker", body: "See [[Alpha]]." });

    const renamed = await backend.renameNote(alpha.id, "Alpha Renamed");
    expect(renamed.id).toBe(alpha.id);
    expect(renamed.title).toBe("Alpha Renamed");
    expect(renamed.path).toBe("notes/alpha-renamed.md");
    expect(renamed.aliases).toContain("Alpha");

    const read = await backend.readNote(linker.id);
    expect(read.markdown).toContain("[[Alpha Renamed]]");
    expect(read.links.some((l) => l.to_id === alpha.id)).toBe(true);
    const list = await backend.listNotes();
    expect(list.find((n) => n.id === alpha.id)?.path).toBe("notes/alpha-renamed.md");

    // Same slug after punctuation-only change: path stays.
    const same = await backend.renameNote(alpha.id, "Alpha Renamed!");
    expect(same.path).toBe("notes/alpha-renamed.md");
    await expect(backend.renameNote(alpha.id, "   ")).rejects.toThrow();
  });
});
