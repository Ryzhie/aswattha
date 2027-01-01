// W63 follow-up — the unit noun is "note": the Thoughts surfaces now call a
// thought a note everywhere a person reads it. Guard the copy so a stray
// "thought" cannot reappear in the library, the section headers or the board.

import { describe, expect, it } from "vitest";
import panel from "../ThoughtsPanel.tsx?raw";
import sidebar from "../Sidebar.tsx?raw";
import editor from "../../editor/ThoughtEditor.tsx?raw";
import board from "../../screens/Board.tsx?raw";

describe("W63 — the notes vocabulary", () => {
  it("the sidebar tab is called Notes", () => {
    const anchor = sidebar.indexOf("sb-tab-notes");
    const tab = sidebar.slice(anchor - 400, anchor + 200);
    expect(tab).toContain("Notes");
    expect(tab).not.toContain("Thoughts");
  });

  it("the notes library speaks of notes", () => {
    expect(panel).toContain("Search notes…");
    expect(panel).toContain("Gathering notes…");
    expect(panel).toContain("No notes yet. Write one in a stream and it lands here.");
    expect(panel).toContain("No note matches these filters.");
    expect(panel).toContain("notes`}");
    for (const gone of ["Search thoughts", "Gathering thoughts", "No thoughts yet", "No thought matches"]) {
      expect(panel).not.toContain(gone);
    }
  });

  it("sections, promote and synthesis talk about notes", () => {
    expect(editor).toContain("this note deserves a stream of its own");
    expect(editor).toContain("keep the link to this note");
    expect(editor).toContain("This note deserves its own stream");
    expect(editor).toContain("drag a note here to add it");
    expect(editor).toContain("its notes stay");
    expect(editor).not.toContain("this thought deserves");
    expect(editor).not.toContain("keep the link to this thought");
    expect(editor).not.toContain("its thoughts stay");
  });

  it("the board's note card is a Note card", () => {
    expect(board).toContain('{ id: "thought", label: "Note card", key: "H", icon: "note" }');
    expect(board).toContain("Note card tool · click the board to place a note");
    expect(board).toContain('<div className="bp-title">Note card</div>');
    expect(board).toContain("Search notes…");
    expect(board).toContain("No notes yet — write some in a stream.");
    expect(board).toContain("<span>Note</span>");
    for (const gone of ["Thought card", "Search thoughts", "No thoughts yet — write some", "place a thought"]) {
      expect(board).not.toContain(gone);
    }
  });
});
