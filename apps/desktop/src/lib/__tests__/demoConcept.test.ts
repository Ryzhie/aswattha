import { describe, expect, it } from "vitest";
import { createDemoBackend } from "../demo";

describe("demo vault concepts (W68)", () => {
  it("carries concept branches and a full concept detail", async () => {
    const b = createDemoBackend();
    const g = await b.graph();
    const branches = g.concepts ?? [];
    expect(branches.length).toBeGreaterThan(0);
    const detail = await b.conceptDetail(branches[0].id);
    expect(detail.members.length).toBeGreaterThanOrEqual(2);
    expect(detail.integration_words.length).toBeGreaterThan(10);
    expect(detail.distinctness_words.toLowerCase()).toContain("stay inside");
  });

  it("accepts and dismisses suggestions", async () => {
    const b = createDemoBackend();
    const suggestions = await b.conceptSuggestions();
    expect(suggestions.length).toBeGreaterThan(0);
    const first = suggestions[0];
    await b.conceptDismiss(first.members);
    const after = await b.conceptSuggestions();
    expect(after.some((s) => s.members.join() === first.members.join())).toBe(false);
    const accepted = await b.conceptAccept(first.members, null);
    expect(accepted.members.length).toBe(first.members.length);
    const list = await b.concepts();
    expect(list.some((c) => c.id === accepted.id)).toBe(true);
  });

  it("recomputes deterministically", async () => {
    const b = createDemoBackend();
    const r1 = await b.conceptsRecompute();
    const r2 = await b.conceptsRecompute();
    expect(r2.created).toBe(0);
    expect(r2.dissolved).toBe(0);
    expect(r1.created + r1.updated + r1.dissolved + r1.kept).toBeGreaterThan(0);
    expect(r2.concepts.map((c) => c.name)).toEqual(r1.concepts.map((c) => c.name));
  });

  it("supports membership ops without touching notes", async () => {
    const b = createDemoBackend();
    const g = await b.graph();
    const concept = (g.concepts ?? [])[0];
    const notes = await b.listNotes();
    const outsider = notes.find((n) => !concept.members.includes(n.id))!;
    const added = await b.conceptAddNote(concept.id, outsider.id);
    expect(added.members).toContain(outsider.id);
    const removed = await b.conceptRemoveNote(concept.id, outsider.id);
    expect(removed.members).not.toContain(outsider.id);
    expect((await b.listNotes()).length).toBe(notes.length);
    const renamed = await b.conceptRename(concept.id, "Renamed branch");
    expect(renamed.name).toBe("Renamed branch");
    const coloured = await b.conceptSetColor(concept.id, "rose");
    expect(coloured.color).toBe("rose");
    const promoted = await b.conceptPromote("Hand made", [notes[0].id, notes[1].id]);
    expect(promoted.origin).toBe("promoted");
    const merged = await b.conceptMerge(concept.id, promoted.id);
    expect(merged.members.length).toBeGreaterThanOrEqual(concept.members.length);
    await b.conceptDissolve(concept.id);
    expect((await b.concepts()).some((c) => c.id === concept.id)).toBe(false);
  });
});
