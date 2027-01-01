// W75 — how Tab branches, as a pure decision so the rule is testable.
//
// Tab always means "go one level deeper": editing any block branches under
// it, a draft with words commits and branches under itself, and an empty new
// row becomes a child of the block it follows — at any depth, with no cap.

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
