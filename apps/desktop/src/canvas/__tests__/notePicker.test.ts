import { describe, expect, it } from "vitest";
import { rankNoteChoices } from "../notePicker";

const notes = [
  { id: "n1", title: "Reading: The Beginning of Infinity", path: "notes/reading-the-beginning-of-infinity.md", updated_ms: 100 },
  { id: "n2", title: "spec.ma — what", path: "notes/01 SPECS/spec.ma-what.md", updated_ms: 300 },
  { id: "n3", title: "how does this work", path: "notes/how-does-this-work.md", updated_ms: 200 },
  { id: "n4", title: "", path: "notes/untitled.md", updated_ms: 50 },
];

describe("rankNoteChoices — the Board's Note card picker", () => {
  it("lists the vault's notes most recently updated first when no query is typed", () => {
    expect(rankNoteChoices(notes, "").map((c) => c.id)).toEqual(["n2", "n3", "n1", "n4"]);
  });

  it("filters by title and by path", () => {
    expect(rankNoteChoices(notes, "infinity").map((c) => c.id)).toEqual(["n1"]);
    expect(rankNoteChoices(notes, "SPECS").map((c) => c.id)).toEqual(["n2"]);
  });

  it("puts a title-prefix match ahead of a later match", () => {
    const more = [
      { id: "a", title: "The map of the map", path: "notes/a.md", updated_ms: 900 },
      { id: "b", title: "Map theory", path: "notes/b.md", updated_ms: 100 },
    ];
    expect(rankNoteChoices(more, "map").map((c) => c.id)).toEqual(["b", "a"]);
  });

  it("shows the note's folder and a readable title for each choice", () => {
    expect(rankNoteChoices(notes, "spec").map((c) => ({ title: c.title, folder: c.folder }))).toEqual([
      { title: "spec.ma — what", folder: "01 SPECS" },
    ]);
    expect(rankNoteChoices(notes, "untitled")[0].title).toBe("Untitled");
    expect(rankNoteChoices(notes, "untitled")[0].folder).toBe("notes");
  });

  it("returns nothing when the query matches nothing — the picker offers a new note instead", () => {
    expect(rankNoteChoices(notes, "zzz-no-such-note")).toEqual([]);
  });

  it("caps the list at the limit", () => {
    expect(rankNoteChoices(notes, "", 2)).toHaveLength(2);
  });
});
