// W81 — the folder index: the branch's notes laid out as a tree (which note
// lives below which) and as a table (Obsidian Bases style). Pure functions so
// the screen, the tests and the palette share one definition.

import { STATE_LABEL, folderName, folderOf, folderParent, noteState } from "./format";
import type { Concept, Graph, NoteState, NoteSummary } from "./types";

/** Length of a note's folder index id (mirrors crates/aswattha-core/src/folder_index.rs). */
export const INDEX_ID_LEN = 6;

/**
 * The folder index id of a note: the last six alphanumeric characters of its
 * id, uppercased. A note id is a ULID whose leading characters are the
 * timestamp (shared by notes written together), so the tail is the part that
 * tells one note from another. Stable through renames and moves.
 */
export function folderIndexId(noteId: string): string {
  const clean = noteId.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (!clean) return "0".repeat(INDEX_ID_LEN);
  return clean.slice(-INDEX_ID_LEN);
}

/** Folder paths are relative to `notes/`, slash-separated, no trailing slash. */
export function normalizeFolderPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^notes\//, "").replace(/^\/+|\/+$/g, "");
}

export function folderPathLabel(folder: string): string {
  const clean = normalizeFolderPath(folder);
  return clean ? `notes/${clean}` : "notes/";
}

/** True when `noteFolder` sits at or below `branch` ("" is the vault root). */
export function inBranch(noteFolder: string, branch: string): boolean {
  if (!branch) return true;
  return noteFolder === branch || noteFolder.startsWith(branch + "/");
}

export interface FolderConceptRef {
  id: string;
  name: string;
  color: string;
}

export interface FolderNoteEntry {
  id: string;
  title: string;
  path: string;
  /** The folder the note itself lives in (relative to `notes/`). */
  branch: string;
  indexId: string;
  state: NoteState;
  linksIn: number;
  linksOut: number;
  inIds: string[];
  outIds: string[];
  updatedMs: number;
  tags: string[];
  concept: FolderConceptRef | null;
}

export interface FolderCounts {
  notes: number;
  linksInside: number;
  linksOut: number;
  branches: number;
  updatedMs: number | null;
}

export interface FolderNoteNode {
  kind: "note";
  key: string;
  entry: FolderNoteEntry;
  depth: number;
  /** Notes this one links to inside the same folder — what lives below it. */
  children: FolderTreeEntry[];
}

export interface FolderBranchNode {
  kind: "branch";
  key: string;
  path: string;
  name: string;
  depth: number;
  counts: FolderCounts;
  children: FolderTreeEntry[];
}

export type FolderTreeEntry = FolderNoteNode | FolderBranchNode;

export interface FolderIndex {
  folder: string;
  name: string;
  pathLabel: string;
  /** Every note in the branch, title order. */
  entries: FolderNoteEntry[];
  counts: FolderCounts;
  /** Top level of the tree: the folder's own notes (linked hierarchy) then its sub-branches. */
  tree: FolderTreeEntry[];
}

const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title, undefined, { numeric: true });

function realEdges(graph: Graph | null | undefined): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  const seen = new Set<string>();
  for (const e of graph?.edges ?? []) {
    if (e.origin === "inferred") continue;
    if (!e.from || !e.to || e.from === e.to) continue;
    const k = `${e.from}\u0000${e.to}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ from: e.from, to: e.to });
  }
  return out;
}

export function buildFolderIndex(args: {
  folder: string;
  notes: NoteSummary[];
  folders?: string[] | null;
  graph?: Graph | null;
  concepts?: Concept[] | null;
}): FolderIndex {
  const folder = normalizeFolderPath(args.folder);
  const notes = args.notes ?? [];
  const subtreeNotes = notes.filter((n) => inBranch(folderOf(n.path), folder));

  // Every folder that exists in this branch (from the vault's folder list and
  // from the notes' own paths), so empty sub-folders still show as branches.
  const knownFolders = new Set<string>();
  const addChain = (raw: string) => {
    let acc = normalizeFolderPath(raw);
    while (acc) {
      knownFolders.add(acc);
      acc = folderParent(acc);
    }
  };
  for (const f of args.folders ?? []) addChain(f);
  for (const n of notes) addChain(folderOf(n.path));
  if (folder) knownFolders.add(folder);
  const branchFolders = [...knownFolders]
    .filter((p) => p !== folder && inBranch(p, folder))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const outMap = new Map<string, Set<string>>();
  const inMap = new Map<string, Set<string>>();
  for (const e of realEdges(args.graph)) {
    const o = outMap.get(e.from) ?? new Set<string>();
    o.add(e.to);
    outMap.set(e.from, o);
    const i = inMap.get(e.to) ?? new Set<string>();
    i.add(e.from);
    inMap.set(e.to, i);
  }

  const conceptOf = new Map<string, FolderConceptRef>();
  for (const c of args.concepts ?? []) {
    for (const m of c.members) {
      if (!conceptOf.has(m)) conceptOf.set(m, { id: c.id, name: c.name, color: c.color });
    }
  }

  const entries: FolderNoteEntry[] = subtreeNotes
    .map((n) => {
      const outIds = [...(outMap.get(n.id) ?? [])];
      const inIds = [...(inMap.get(n.id) ?? [])];
      return {
        id: n.id,
        title: n.title,
        path: n.path,
        branch: folderOf(n.path),
        indexId: folderIndexId(n.id),
        state: noteState(n),
        linksIn: inIds.length,
        linksOut: outIds.length,
        inIds,
        outIds,
        updatedMs: n.updated_ms,
        tags: n.tags,
        concept: conceptOf.get(n.id) ?? null,
      };
    })
    .sort(byTitle);
  const byId = new Map(entries.map((e) => [e.id, e]));

  const summarize = (path: string): FolderCounts => {
    const ids = new Set<string>();
    let updatedMs: number | null = null;
    for (const e of entries) {
      if (!inBranch(e.branch, path)) continue;
      ids.add(e.id);
      if (updatedMs === null || e.updatedMs > updatedMs) updatedMs = e.updatedMs;
    }
    let linksInside = 0;
    let linksOut = 0;
    for (const id of ids) {
      const e = byId.get(id);
      if (!e) continue;
      for (const to of e.outIds) {
        if (ids.has(to)) linksInside++;
        else linksOut++;
      }
    }
    const branches = [...knownFolders].filter((f) => f !== path && inBranch(f, path)).length;
    return { notes: ids.size, linksInside, linksOut, branches, updatedMs };
  };

  // Direct notes of one folder, nested under the note they are linked from.
  const buildNoteNodes = (direct: FolderNoteEntry[], depth: number): FolderTreeEntry[] => {
    const directIds = new Set(direct.map((e) => e.id));
    const local = new Map(direct.map((e) => [e.id, e]));
    const sorted = [...direct].sort(byTitle);
    const seen = new Set<string>();
    const kids = new Map<string, string[]>();
    const roots: string[] = [];
    const expand = (id: string): string[] => {
      const e = local.get(id);
      if (!e) return [];
      const list = e.outIds
        .map((k) => local.get(k))
        .filter((k): k is FolderNoteEntry => !!k && k.id !== id && !seen.has(k.id))
        .sort(byTitle)
        .map((k) => k.id);
      kids.set(id, list);
      for (const k of list) seen.add(k);
      return list;
    };
    const visit = (start: string) => {
      const queue = [start];
      for (let i = 0; i < queue.length; i++) {
        for (const k of expand(queue[i])) queue.push(k);
      }
    };
    // Roots first: notes nothing inside this folder links to.
    for (const e of sorted) {
      const hasParent = e.inIds.some((id) => id !== e.id && directIds.has(id));
      if (hasParent || seen.has(e.id)) continue;
      seen.add(e.id);
      roots.push(e.id);
      visit(e.id);
    }
    // Anything left sits in a loop of links; it starts its own branch.
    for (const e of sorted) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      roots.push(e.id);
      visit(e.id);
    }
    const toNode = (id: string, d: number): FolderNoteNode => ({
      kind: "note",
      key: `note:${id}`,
      entry: local.get(id)!,
      depth: d,
      children: (kids.get(id) ?? []).map((k) => toNode(k, d + 1)),
    });
    return roots.map((k) => toNode(k, depth));
  };

  const subFoldersOf = (path: string) =>
    branchFolders.filter((f) => folderParent(f) === path).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const buildBranch = (path: string, depth: number): FolderBranchNode => {
    const direct = entries.filter((e) => e.branch === path);
    const children: FolderTreeEntry[] = [
      ...buildNoteNodes(direct, depth + 1),
      ...subFoldersOf(path).map((p) => buildBranch(p, depth + 1)),
    ];
    return {
      kind: "branch",
      key: `folder:${path}`,
      path,
      name: folderName(path),
      depth,
      counts: summarize(path),
      children,
    };
  };

  const tree: FolderTreeEntry[] = [
    ...buildNoteNodes(
      entries.filter((e) => e.branch === folder),
      0,
    ),
    ...subFoldersOf(folder).map((p) => buildBranch(p, 0)),
  ];

  return {
    folder,
    name: folder ? folderName(folder) : "Vault",
    pathLabel: folderPathLabel(folder),
    entries,
    counts: summarize(folder),
    tree,
  };
}

export type FolderSortKey =
  | "title"
  | "index"
  | "state"
  | "linksIn"
  | "linksOut"
  | "words"
  | "updated"
  | "concept";

export type FolderSortDir = 1 | -1;

export const FOLDER_SORT_KEYS: FolderSortKey[] = [
  "title",
  "index",
  "state",
  "linksIn",
  "linksOut",
  "words",
  "updated",
  "concept",
];

export function sortFolderEntries(
  entries: FolderNoteEntry[],
  key: FolderSortKey,
  dir: FolderSortDir,
  words?: Record<string, number>,
): FolderNoteEntry[] {
  const value = (e: FolderNoteEntry): string | number => {
    switch (key) {
      case "title":
        return e.title;
      case "index":
        return e.indexId;
      case "state":
        return STATE_LABEL[e.state];
      case "linksIn":
        return e.linksIn;
      case "linksOut":
        return e.linksOut;
      case "words":
        return words?.[e.id] ?? -1;
      case "updated":
        return e.updatedMs;
      case "concept":
        return e.concept?.name ?? "";
    }
  };
  const out = entries.slice();
  out.sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    let cmp: number;
    if (typeof va === "number" && typeof vb === "number") cmp = va - vb;
    else cmp = String(va).localeCompare(String(vb), undefined, { numeric: true });
    if (cmp === 0) cmp = a.title.localeCompare(b.title, undefined, { numeric: true });
    return cmp * dir;
  });
  return out;
}

export function filterFolderEntries(entries: FolderNoteEntry[], query: string): FolderNoteEntry[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return entries;
  return entries.filter((e) => {
    const hay = [
      e.title,
      e.indexId,
      e.state,
      STATE_LABEL[e.state],
      e.concept?.name ?? "",
      e.branch,
      e.path,
      e.tags.join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}
