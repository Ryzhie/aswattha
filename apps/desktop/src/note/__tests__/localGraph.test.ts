import { describe, expect, it, vi } from "vitest";
import type { Backlink, Graph, GraphEdge, GraphNode, LinkRef, NoteSummary } from "../../lib/types";
import {
  buildNeighbourhood,
  layoutLocalGraph,
  loadExpanded,
  parseWikilinks,
  readGraphPanelPref,
  resolveTarget,
  roleOf,
  SAME_SOURCE_LIMIT,
  saveExpanded,
  toggleExpanded,
  writeGraphPanelPref,
  type NeighbourhoodInput,
} from "../localGraphModel";

function note(
  id: string,
  title: string,
  opts: Partial<Pick<NoteSummary, "note_type" | "tags" | "path" | "aliases" | "updated_ms">> = {},
): NoteSummary {
  return {
    id,
    title,
    path: opts.path ?? `notes/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.md`,
    note_type: opts.note_type ?? "permanent",
    tags: opts.tags ?? [],
    aliases: opts.aliases ?? [],
    created: "2026-12-01T00:00:00.000Z",
    updated: "2026-12-01T00:00:00.000Z",
    updated_ms: opts.updated_ms ?? 1_000,
    block_count: 1,
  };
}

function edge(from: string, to: string, kind = "link", count = 1): GraphEdge {
  return { from, to, kind, count };
}

function graphOf(notes: NoteSummary[], edges: GraphEdge[]): Graph {
  const nodes: GraphNode[] = notes.map((n) => ({
    id: n.id,
    title: n.title,
    path: n.path,
    tags: n.tags,
    aliases: n.aliases,
    updated_ms: n.updated_ms,
    link_count: edges.filter((e) => e.from === n.id).length,
    backlink_count: edges.filter((e) => e.to === n.id).length,
  }));
  return { nodes, edges, unresolved: [] };
}

function build(partial: Partial<NeighbourhoodInput> & { noteId: string; notes: NoteSummary[] }) {
  return buildNeighbourhood({ graph: null, ...partial });
}

describe("parseWikilinks", () => {
  it("extracts targets, strips alias and anchor, handles embeds, dedupes", () => {
    const body =
      "See [[Alpha]], [[Beta#Heading|the beta]], ![[Gamma]] and [[Alpha]] again. Not a link: [x](y) [[ ]]";
    expect(parseWikilinks(body)).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("returns nothing for a body without links", () => {
    expect(parseWikilinks("plain text with [brackets] and [[unclosed")).toEqual([]);
  });
});

describe("roleOf", () => {
  it("classifies source, output and concept notes", () => {
    expect(roleOf({ note_type: "source", tags: [], path: "notes/x.md" })).toBe("source");
    expect(roleOf({ note_type: "literature", tags: ["Source"], path: "notes/x.md" })).toBe("source");
    expect(roleOf({ note_type: null, tags: [], path: "notes/sources/book.md" })).toBe("source");
    expect(roleOf({ note_type: "output", tags: [], path: "notes/x.md" })).toBe("output");
    expect(roleOf({ note_type: "permanent", tags: ["essay"], path: "notes/x.md" })).toBe("output");
    expect(roleOf({ note_type: null, tags: [], path: "notes/outputs/report.md" })).toBe("output");
    expect(roleOf({ note_type: "permanent", tags: ["maths"], path: "notes/x.md" })).toBe("concept");
    expect(roleOf({ note_type: null, tags: [], path: "notes/x.md" })).toBe("concept");
  });
});

describe("resolveTarget", () => {
  const notes = [
    note("01A", "Chain rule, geometrically", { aliases: ["chain rule"] }),
    note("01B", "spec.ma", { path: "notes/03 ANALYSIS/spec.ma.md" }),
  ];
  it("resolves by id, title, alias, path and stem, case-insensitively", () => {
    expect(resolveTarget("01A", notes)?.id).toBe("01A");
    expect(resolveTarget("chain rule, geometrically", notes)?.id).toBe("01A");
    expect(resolveTarget("Chain Rule", notes)?.id).toBe("01A");
    expect(resolveTarget("notes/03 analysis/spec.ma.md", notes)?.id).toBe("01B");
    expect(resolveTarget("spec.ma", notes)?.id).toBe("01B");
    expect(resolveTarget("03 ANALYSIS/spec.ma", notes)?.id).toBe("01B");
    expect(resolveTarget("missing", notes)).toBeNull();
  });
});

describe("buildNeighbourhood — direct neighbours", () => {
  const notes = [
    note("A", "Alpha", { note_type: "permanent" }),
    note("B", "Beta", { note_type: "fleeting" }),
    note("C", "Gamma", { note_type: "literature" }),
    note("D", "Delta", { note_type: "developing" }),
  ];
  const graph = graphOf(notes, [
    edge("A", "B", "link"),
    edge("B", "A", "link"),
    edge("C", "A", "supports"),
    edge("A", "D", "contrasts"),
  ]);

  it("collects outgoing links, backlinks and typed relations from links/backlinks props and the graph", () => {
    const links: LinkRef[] = [{ to_id: "B", target: "Beta", kind: "link", count: 1 }];
    const backlinks: Backlink[] = [{ from_id: "B", from_title: "Beta", from_path: "notes/beta.md", kind: "link", count: 1 }];
    const nh = build({
      noteId: "A",
      notes,
      graph,
      links,
      backlinks,
      relations: [{ kind: "contrasts", target: "Delta" }],
    });
    expect(nh.centre.id).toBe("A");
    expect(nh.centre.kind).toBe("centre");
    expect(nh.centre.state).toBe("permanent");
    expect(nh.centre.role).toBe("concept");
    expect(nh.neighbours.map((n) => n.id).sort()).toEqual(["B", "C", "D"]);
    const b = nh.neighbours.find((n) => n.id === "B")!;
    expect(b.kinds.sort()).toEqual(["backlink", "link"]);
    expect(b.state).toBe("fleeting");
    expect(b.stateColor).toBe("#ceb478");
    const c = nh.neighbours.find((n) => n.id === "C")!;
    expect(c.kinds).toEqual(["relation"]);
    expect(c.relationLabels).toEqual(["supports"]);
    const d = nh.neighbours.find((n) => n.id === "D")!;
    expect(d.kinds).toEqual(["relation"]);
    expect(d.relationLabels).toEqual(["contrasts"]);
    // One link edge A→B (props + graph deduped, count summed), one backlink edge B→A, one relation each.
    const ab = nh.edges.filter((e) => e.kind === "link" && e.from === "A" && e.to === "B");
    expect(ab).toHaveLength(1);
    expect(ab[0].count).toBe(2);
    expect(ab[0].direction).toBe("out");
    const ba = nh.edges.filter((e) => e.kind === "backlink");
    expect(ba).toHaveLength(1);
    expect(ba[0].direction).toBe("in");
    const ad = nh.edges.find((e) => e.kind === "relation" && e.to === "D")!;
    expect(ad.label).toBe("contrasts");
    expect(ad.direction).toBe("out");
    const ca = nh.edges.find((e) => e.kind === "relation" && e.from === "C" && e.to === "A")!;
    expect(ca.direction).toBe("in");
    expect(nh.counts).toEqual({ neighbours: 3, further: 0, visible: 0 });
  });

  it("picks up a wikilink typed into the live body before the save lands", () => {
    const nh = build({ noteId: "A", notes, graph: null, body: "Now linking [[Gamma]] and [[Gamma|again]]." });
    expect(nh.neighbours.map((n) => n.id)).toEqual(["C"]);
    expect(nh.neighbours[0].kinds).toEqual(["link"]);
    expect(nh.edges).toHaveLength(1);
    expect(nh.edges[0]).toMatchObject({ from: "A", to: "C", kind: "link", direction: "out" });
  });

  it("ignores self-links, unknown targets and unresolved wikilinks", () => {
    const nh = build({
      noteId: "A",
      notes,
      graph: graphOf(notes, [edge("A", "A", "link")]),
      body: "[[Alpha]] and [[Not a note]]",
      links: [{ to_id: null, target: "Missing note", kind: "link", count: 1 }],
    });
    expect(nh.neighbours).toEqual([]);
    expect(nh.edges).toEqual([]);
    expect(nh.counts).toEqual({ neighbours: 0, further: 0, visible: 0 });
  });

  it("shows the centre with an empty neighbourhood when nothing is linked", () => {
    const nh = build({ noteId: "A", notes, graph: graphOf(notes, []) });
    expect(nh.centre.title).toBe("Alpha");
    expect(nh.neighbours).toHaveLength(0);
    expect(nh.branches).toHaveLength(0);
    expect(nh.edges).toHaveLength(0);
  });

  it("falls back to graph nodes when the notes list lags behind", () => {
    const g = graphOf([...notes, note("E", "Epsilon")], [edge("A", "E", "link")]);
    const nh = build({ noteId: "A", notes, graph: g });
    expect(nh.neighbours.map((n) => n.id)).toEqual(["E"]);
    expect(nh.neighbours[0].title).toBe("Epsilon");
  });

  it("merges duplicate graph edges and keeps a single edge per bond", () => {
    const g: Graph = {
      nodes: graphOf(notes, []).nodes,
      edges: [edge("A", "B", "link", 1), edge("A", "B", "link", 2), edge("A", "B", "link", 1)],
      unresolved: [],
    };
    const nh = build({ noteId: "A", notes, graph: g });
    expect(nh.neighbours).toHaveLength(1);
    expect(nh.edges).toHaveLength(1);
    expect(nh.edges[0].count).toBe(4);
  });
});

describe("buildNeighbourhood — same-source links", () => {
  const S = note("S", "NCERT Calculus", { note_type: "source", path: "notes/sources/ncert.md" });
  const A = note("A", "Differentiating", { note_type: "literature" });
  const N1 = note("N1", "Chain rule", { note_type: "literature", updated_ms: 3000 });
  const N2 = note("N2", "Integration", { note_type: "literature", updated_ms: 2000 });
  const X = note("X", "Unrelated");

  it("adds notes grounded in the same source note as direct neighbours and draws no duplicate branches", () => {
    const notes = [S, A, N1, N2, X];
    const g = graphOf(notes, [edge("A", "S", "link"), edge("N1", "S", "link"), edge("N2", "S", "link"), edge("X", "N1", "link")]);
    const nh = build({ noteId: "A", notes, graph: g });
    expect(nh.neighbours.map((n) => n.id).sort()).toEqual(["N1", "N2", "S"]);
    const n1 = nh.neighbours.find((n) => n.id === "N1")!;
    expect(n1.kinds).toEqual(["source"]);
    expect(n1.relationLabels).toEqual(["same source"]);
    expect(nh.edges.find((e) => e.to === "N1" && e.kind === "source")).toMatchObject({ from: "A", label: "same source" });
    // S's other backlinkers are already on the ring, so S has no hidden branches.
    const s = nh.neighbours.find((n) => n.id === "S")!;
    expect(s.furtherCount).toBe(0);
    expect(s.isSourceNote).toBe(true);
    // N1 has a branch X; N2 has none.
    expect(n1.furtherCount).toBe(1);
    expect(nh.counts).toEqual({ neighbours: 3, further: 1, visible: 0 });
  });

  it("caps same-source siblings and leaves the rest as branches of the source note", () => {
    const many = Array.from({ length: SAME_SOURCE_LIMIT + 2 }, (_, i) =>
      note(`M${i}`, `Citer ${i}`, { note_type: "literature", updated_ms: 10_000 + i }),
    );
    const notes = [S, A, ...many];
    const g = graphOf(notes, [edge("A", "S", "link"), ...many.map((m) => edge(m.id, "S", "link"))]);
    const nh = build({ noteId: "A", notes, graph: g });
    expect(nh.counts.neighbours).toBe(1 + SAME_SOURCE_LIMIT);
    const s = nh.neighbours.find((n) => n.id === "S")!;
    expect(s.furtherCount).toBe(2);
    expect(nh.counts.further).toBe(2);
    const expanded = buildNeighbourhood({ noteId: "A", notes, graph: g, expanded: new Set(["S"]) });
    expect(expanded.branches).toHaveLength(2);
    expect(expanded.counts.visible).toBe(2);
    // No branch duplicates a ring neighbour.
    const ring = new Set(expanded.neighbours.map((n) => n.id));
    expect(expanded.branches.every((b) => !ring.has(b.id))).toBe(true);
    expect(expanded.counts.further).toBe(2);
  });
});

describe("buildNeighbourhood — branches, expansion, cycles", () => {
  const A = note("A", "Alpha");
  const B = note("B", "Beta");
  const C = note("C", "Gamma");
  const D = note("D", "Delta");
  const E = note("E", "Epsilon");
  const notes = [A, B, C, D, E];
  // A→B, A→D; 2-cycle B↔C; B→E and D→E (E is a shared branch)
  const edges = [
    edge("A", "B", "link"),
    edge("A", "D", "link"),
    edge("B", "C", "link"),
    edge("C", "B", "link"),
    edge("B", "E", "link"),
    edge("D", "E", "link"),
  ];
  const g = graphOf(notes, edges);

  it("counts second-hop nodes without showing them until a neighbour is expanded", () => {
    const nh = build({ noteId: "A", notes, graph: g });
    expect(nh.neighbours.map((n) => n.id)).toEqual(["B", "D"]);
    expect(nh.branches).toEqual([]);
    const b = nh.neighbours.find((n) => n.id === "B")!;
    const d = nh.neighbours.find((n) => n.id === "D")!;
    // B's other neighbours: C and E (D is already a direct neighbour; A is the centre).
    expect(b.furtherCount).toBe(2);
    expect(b.hasFurther).toBe(true);
    expect(b.expanded).toBe(false);
    // D's other neighbour: E.
    expect(d.furtherCount).toBe(1);
    // Distinct second-hop nodes: C, E.
    expect(nh.counts).toEqual({ neighbours: 2, further: 2, visible: 0 });
    expect(nh.edges.some((e) => e.kind === "branch")).toBe(false);
  });

  it("reveals the branches of an expanded neighbour with one twig edge each", () => {
    const nh = build({ noteId: "A", notes, graph: g, expanded: new Set(["B"]) });
    expect(nh.branches.map((n) => n.id).sort()).toEqual(["C", "E"]);
    expect(nh.counts.visible).toBe(2);
    expect(nh.counts.further).toBe(2);
    const c = nh.branches.find((n) => n.id === "C")!;
    expect(c.kind).toBe("branch");
    expect(c.via).toEqual(["B"]);
    const twigs = nh.edges.filter((e) => e.kind === "branch");
    expect(twigs).toHaveLength(2);
    expect(twigs.every((e) => e.from === "B" && e.direction === "twig")).toBe(true);
    // The B↔C cycle collapses into one twig edge with the counts summed.
    const bc = twigs.find((e) => e.to === "C")!;
    expect(bc.count).toBe(2);
    expect(nh.edges.some((e) => e.kind === "branch" && (e.from === "A" || e.to === "A"))).toBe(false);
    // Collapsing again removes the branches.
    const collapsed = build({ noteId: "A", notes, graph: g, expanded: new Set() });
    expect(collapsed.branches).toEqual([]);
    expect(collapsed.counts.visible).toBe(0);
  });

  it("dedupes a branch shared by two expanded neighbours", () => {
    const nh = build({ noteId: "A", notes, graph: g, expanded: new Set(["B", "D"]) });
    expect(nh.branches.map((n) => n.id).sort()).toEqual(["C", "E"]);
    const e = nh.branches.find((n) => n.id === "E")!;
    expect(e.via.sort()).toEqual(["B", "D"]);
    expect(nh.counts).toEqual({ neighbours: 2, further: 2, visible: 2 });
    const twigs = nh.edges.filter((edge2) => edge2.kind === "branch" && edge2.to === "E");
    expect(twigs.map((t) => t.from).sort()).toEqual(["B", "D"]);
  });

  it("never lets the centre or a ring neighbour reappear as a branch in a cycle", () => {
    const nh = build({ noteId: "A", notes, graph: g, expanded: new Set(["B", "D"]) });
    const ids = new Set([nh.centre.id, ...nh.neighbours.map((n) => n.id), ...nh.branches.map((n) => n.id)]);
    expect(ids.size).toBe(1 + nh.neighbours.length + nh.branches.length);
    expect(nh.branches.some((b) => b.id === "A" || b.id === "B" || b.id === "D")).toBe(false);
    expect(nh.branches.some((b) => b.via.includes(b.id))).toBe(false);
  });

  it("keeps branch nodes coloured by role and state", () => {
    const src = note("S", "Source note", { note_type: "source" });
    const out = note("O", "Output note", { note_type: "output" });
    const localNotes = [A, B, src, out];
    const localG = graphOf(localNotes, [edge("A", "B", "link"), edge("B", "S", "link"), edge("B", "O", "link")]);
    const nh = build({ noteId: "A", notes: localNotes, graph: localG, expanded: new Set(["B"]) });
    const s = nh.branches.find((n) => n.id === "S")!;
    const o = nh.branches.find((n) => n.id === "O")!;
    expect(s.role).toBe("source");
    expect(s.roleColor).toBe("#87b1c5");
    expect(o.role).toBe("output");
    expect(o.roleColor).toBe("#91bd9c");
    expect(s.stateLabel).toBe("Permanent");
  });
});

describe("expansion helpers", () => {
  it("toggles ids and persists per note", () => {
    let set = loadExpanded("note-x");
    expect([...set]).toEqual([]);
    set = toggleExpanded(set, "B");
    expect([...set]).toEqual(["B"]);
    saveExpanded("note-x", set);
    expect([...loadExpanded("note-x")]).toEqual(["B"]);
    expect([...loadExpanded("note-y")]).toEqual([]);
    set = toggleExpanded(set, "B");
    expect([...set]).toEqual([]);
    saveExpanded("note-x", set);
    expect([...loadExpanded("note-x")]).toEqual([]);
  });
});

describe("panel preference", () => {
  it("defaults to open and remembers closed/open", () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    vi.stubGlobal("window", { localStorage: fakeStorage });
    expect(readGraphPanelPref()).toBe(true);
    writeGraphPanelPref(false);
    expect(readGraphPanelPref()).toBe(false);
    expect(store.get("aswattha.localGraph.open")).toBe("0");
    writeGraphPanelPref(true);
    expect(readGraphPanelPref()).toBe(true);
    vi.unstubAllGlobals();
    expect(readGraphPanelPref()).toBe(true);
  });
});

describe("layoutLocalGraph", () => {
  const notes = [
    note("A", "Alpha"),
    note("B", "Beta"),
    note("C", "Gamma"),
    note("D", "Delta"),
    note("E", "Epsilon"),
  ];
  const g = graphOf(notes, [
    edge("A", "B", "link"),
    edge("A", "C", "link"),
    edge("A", "D", "link"),
    edge("B", "E", "link"),
  ]);

  it("places the centre and neighbours on a ring inside the canvas", () => {
    const nh = build({ noteId: "A", notes, graph: g });
    const layout = layoutLocalGraph(nh, 272, 300);
    expect(layout.centre.x).toBe(136);
    expect(layout.centre.y).toBe(144);
    expect(layout.nodes).toHaveLength(3);
    const angles = new Set(layout.nodes.map((n) => n.angle.toFixed(3)));
    expect(angles.size).toBe(3);
    for (const n of layout.nodes) {
      expect(n.x).toBeGreaterThan(10);
      expect(n.x).toBeLessThan(262);
      expect(n.y).toBeGreaterThan(10);
      expect(n.y).toBeLessThan(290);
      expect(n.kind).toBe("neighbour");
    }
    // Only B has further nodes (E) → one chip, not expanded.
    expect(layout.chips).toHaveLength(1);
    expect(layout.chips[0]).toMatchObject({ id: "B", expanded: false, count: 1 });
  });

  it("fans expanded children out beyond the ring, inside the canvas", () => {
    const nh = build({ noteId: "A", notes, graph: g, expanded: new Set(["B"]) });
    const layout = layoutLocalGraph(nh, 272, 300);
    expect(layout.nodes).toHaveLength(4);
    const b = layout.positions["B"];
    const e = layout.positions["E"];
    expect(e.kind).toBe("branch");
    const rB = Math.hypot(b.x - layout.centre.x, b.y - layout.centre.y);
    const rE = Math.hypot(e.x - layout.centre.x, e.y - layout.centre.y);
    expect(rE).toBeGreaterThan(rB + 20);
    expect(e.x).toBeGreaterThan(8);
    expect(e.x).toBeLessThan(264);
    expect(e.y).toBeGreaterThan(8);
    expect(e.y).toBeLessThan(292);
    expect(layout.chips[0]).toMatchObject({ id: "B", expanded: true, count: 1 });
  });

  it("is deterministic and handles a single neighbour or an empty graph", () => {
    const nh = build({ noteId: "A", notes, graph: g });
    const l1 = layoutLocalGraph(nh, 272, 300);
    const l2 = layoutLocalGraph(nh, 272, 300);
    expect(l2.nodes).toEqual(l1.nodes);
    expect(l2.chips).toEqual(l1.chips);

    const single = build({ noteId: "A", notes, graph: graphOf(notes, [edge("A", "C", "link")]) });
    const ls = layoutLocalGraph(single, 272, 300);
    expect(ls.nodes).toHaveLength(1);
    expect(ls.nodes[0].id).toBe("C");
    expect(ls.chips).toHaveLength(0);

    const empty = build({ noteId: "A", notes, graph: graphOf(notes, []) });
    const le = layoutLocalGraph(empty, 272, 300);
    expect(le.nodes).toHaveLength(0);
    expect(le.centre.id).toBe("A");
  });
});
