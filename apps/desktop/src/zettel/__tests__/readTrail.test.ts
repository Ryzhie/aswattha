import { describe, expect, it } from "vitest";
import { buildTrail, followNote, jumpTrail, popFollow } from "../readTrail";
import type { WayThrough } from "../ways";

const notes = [
  { id: "n1", title: "Weekly review" },
  { id: "n2", title: "Rebuilding the planner" },
  { id: "n3", title: "Questions I keep circling" },
  { id: "n4", title: "Spec" },
];

const way: WayThrough = {
  id: "around",
  name: "Around this note",
  blurb: "",
  shape: "3 chapters",
  chapters: [
    { noteId: "n1", title: "Weekly review", role: "Thesis", reason: "the stream you started from" },
    { noteId: "n2", title: "Rebuilding the planner", role: "Support", reason: "links" },
    { noteId: "n3", title: "Questions I keep circling", role: "Context", reason: "links" },
  ],
};

describe("read mode trail", () => {
  it("shows the way's chapters read so far", () => {
    const trail = buildTrail(way, 1, [], notes);
    expect(trail.map((t) => [t.id, t.chapter])).toEqual([
      ["n1", 0],
      ["n2", 1],
    ]);
  });

  it("following a link pushes the target onto the trail", () => {
    let followed = followNote([], "n4", "n2");
    expect(followed).toEqual(["n4"]);
    let trail = buildTrail(way, 1, followed, notes);
    expect(trail[trail.length - 1]).toMatchObject({ id: "n4", title: "Spec", chapter: null });
    followed = followNote(followed, "n1", "n4");
    trail = buildTrail(way, 1, followed, notes);
    expect(trail.map((t) => t.id)).toEqual(["n1", "n2", "n4", "n1"]);
  });

  it("never pushes the note already on screen", () => {
    const followed = ["n4"];
    expect(followNote(followed, "n4", "n4")).toBe(followed);
  });

  it("a chapter crumb goes back to that chapter and drops the followed notes", () => {
    const followed = ["n4", "n3"];
    const trail = buildTrail(way, 1, followed, notes);
    const next = jumpTrail(trail, 0, way, 1, followed);
    expect(next).toEqual({ chapterIndex: 0, followed: [] });
  });

  it("a linked crumb drops the notes followed after it", () => {
    const followed = ["n4", "n3", "n2"];
    const trail = buildTrail(way, 1, followed, notes);
    // trail = n1, n2 (chapters), n4, n3, n2
    const toN4 = jumpTrail(trail, 2, way, 1, followed);
    expect(toN4.followed).toEqual(["n4"]);
    const toN3 = jumpTrail(trail, 3, way, 1, followed);
    expect(toN3.followed).toEqual(["n4", "n3"]);
  });

  it("Back pops one followed note, then lands on the chapter", () => {
    expect(popFollow(["n4", "n3"])).toEqual(["n4"]);
    expect(popFollow(["n4"])).toEqual([]);
    expect(popFollow([])).toEqual([]);
  });
});
