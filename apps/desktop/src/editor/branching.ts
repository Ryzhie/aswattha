// W75 — how Tab branches, as a pure decision so the rule is testable.
//
// Tab always means "go one level deeper": editing any block branches under
// it, a draft with words commits and branches under itself, and an empty new
// row becomes a child of the block it follows — at any depth, with no cap.
//
// W98 — the way back out. Shift+Tab climbs: at the start of a child's text it
// opens a new note at the parent's level (beside the parent, leaving the
// child where it is); anywhere else it outdents the note as before. An empty
// new row climbs one level with each Shift+Tab until it reaches the root.

import type { BlockTreeNode } from "./types";

export interface TabDraft {
  key: string;
  mode: "root" | "child" | "sibling";
  anchorId: string | null;
  text: string;
}

export interface TabContext {
  /** The block being edited right now, if any. */
  editBlockId: string | null;
  /** The open draft row, if any. */
  draft: TabDraft | null;
  /** Live text of the draft's editor (may be ahead of draft.text). */
  draftText: string;
}

export type TabBranchAction =
  | { kind: "child-of-edit"; anchorId: string }
  | { kind: "commit-and-child" }
  | { kind: "indent-empty-draft"; anchorId: string }
  | { kind: "none" };

export function tabBranchAction(ctx: TabContext): TabBranchAction {
  if (ctx.editBlockId) return { kind: "child-of-edit", anchorId: ctx.editBlockId };
  const d = ctx.draft;
  if (!d) return { kind: "none" };
  if (ctx.draftText.trim()) return { kind: "commit-and-child" };
  if (d.mode === "sibling" && d.anchorId) return { kind: "indent-empty-draft", anchorId: d.anchorId };
  return { kind: "none" };
}

function pathTo(nodes: BlockTreeNode[], blockId: string): BlockTreeNode[] | null {
  for (const n of nodes) {
    if (n.block.id === blockId) return [n];
    const sub = pathTo(n.children, blockId);
    if (sub) return [n, ...sub];
  }
  return null;
}

export interface ParentBranchTarget {
  /** The block whose level the new note continues (the child's parent). */
  anchorId: string;
  /** The depth the new note sits at — the parent's depth. */
  depth: number;
}

/**
 * W98 — where "Branch from the parent" lands. A note at any depth gets a new
 * note beside its parent, at the parent's level; a root has no parent to
 * branch out of, so there is no target.
 */
export function parentBranchTarget(roots: BlockTreeNode[], blockId: string): ParentBranchTarget | null {
  const path = pathTo(roots, blockId);
  if (!path || path.length < 2) return null;
  return { anchorId: path[path.length - 2].block.id, depth: path.length - 2 };
}

export interface ShiftTabDraft {
  mode: "root" | "child" | "sibling";
  anchorId: string | null;
  text: string;
}

export interface ShiftTabContext {
  /** The block being edited right now, if any. */
  editBlockId: string | null;
  /** Depth of the edited block (0 = a root note). */
  editDepth: number;
  /** The caret sits at the very start of the text with nothing selected. */
  caretAtStart: boolean;
  /** The open draft row, if any. */
  draft: ShiftTabDraft | null;
  /** Live text of the draft's editor (may be ahead of draft.text). */
  draftText: string;
  /** Parent block id of the draft's anchor, when the anchor has one. */
  draftAnchorParentId: string | null;
}

export type ShiftTabAction =
  | { kind: "branch-from-parent"; blockId: string }
  | { kind: "outdent"; blockId: string }
  | { kind: "commit-as-sibling" }
  | { kind: "reanchor"; mode: "sibling"; anchorId: string }
  | { kind: "discard" }
  | { kind: "none" };

export function shiftTabAction(ctx: ShiftTabContext): ShiftTabAction {
  if (ctx.editBlockId) {
    if (ctx.editDepth <= 0) return { kind: "none" };
    if (ctx.caretAtStart) return { kind: "branch-from-parent", blockId: ctx.editBlockId };
    return { kind: "outdent", blockId: ctx.editBlockId };
  }
  const d = ctx.draft;
  if (!d) return { kind: "none" };
  if (ctx.draftText.trim()) {
    return d.mode === "root" ? { kind: "discard" } : { kind: "commit-as-sibling" };
  }
  if (d.mode === "child" && d.anchorId) return { kind: "reanchor", mode: "sibling", anchorId: d.anchorId };
  if (d.mode === "sibling" && d.anchorId && ctx.draftAnchorParentId) {
    return { kind: "reanchor", mode: "sibling", anchorId: ctx.draftAnchorParentId };
  }
  return { kind: "discard" };
}
