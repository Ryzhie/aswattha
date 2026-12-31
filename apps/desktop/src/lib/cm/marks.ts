// Selection formatting commands for CodeMirror 6: bold, italic, strikethrough,
// underline, inline code, link, highlight colours and text colours. Every
// command is a pure plan from `editor/marks.ts` dispatched as one CodeMirror
// transaction, so live preview restyles immediately and Ctrl+Z undoes it.

import type { EditorView } from "@codemirror/view";
import {
  PALETTE_HEX,
  TEXT_COLOR_NAMES,
  activeMarksAt,
  normalizeColor,
  planApplyLink,
  planApplyWikilink,
  planClearMarks,
  planToggleMark,
  type MarkActive,
  type MarkPlan,
} from "../../editor/marks";
import type { MarkKind } from "../../editor/types";

export const TEXT_COLORS: Array<{ id: string; label: string; hex: string }> = TEXT_COLOR_NAMES.map((id) => ({
  id,
  label: id.charAt(0).toUpperCase() + id.slice(1),
  hex: PALETTE_HEX[id],
}));

function labelOf(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function resolveColor(color: string): string | null {
  const norm = normalizeColor(color);
  if (norm) return norm;
  const lower = color.trim().toLowerCase();
  const hit = Object.entries(PALETTE_HEX).find(([, hex]) => hex.toLowerCase() === lower);
  return hit ? hit[0] : null;
}

export function applyPlan(view: EditorView, plan: MarkPlan, userEvent = "input.format"): boolean {
  view.dispatch({
    changes: plan.changes,
    selection: { anchor: plan.selStart, head: plan.selEnd },
    userEvent,
    scrollIntoView: true,
  });
  return true;
}

export function toggleMark(view: EditorView, kind: MarkKind, color?: string | null): boolean {
  const text = view.state.doc.toString();
  const sel = view.state.selection.main;
  const plan = planToggleMark(text, sel.from, sel.to, kind, color);
  if (!plan) return false;
  return applyPlan(view, plan);
}

export function toggleBold(view: EditorView): boolean {
  return toggleMark(view, "bold");
}

export function toggleItalic(view: EditorView): boolean {
  return toggleMark(view, "italic");
}

export function toggleStrikethrough(view: EditorView): boolean {
  return toggleMark(view, "strikethrough");
}

export function toggleUnderline(view: EditorView): boolean {
  return toggleMark(view, "underline");
}

export function toggleCode(view: EditorView): boolean {
  return toggleMark(view, "code");
}

export function toggleHighlight(view: EditorView, color: string | null = "amber"): boolean {
  if (color === "none") return toggleMark(view, "highlight", "none");
  const name = resolveColor(color ?? "amber") ?? "amber";
  return toggleMark(view, "highlight", name);
}

export function toggleEmphasis(view: EditorView, marker: "**" | "*"): boolean {
  return marker === "**" ? toggleBold(view) : toggleItalic(view);
}

export function setTextColor(view: EditorView, color: string | null): boolean {
  if (color === null || color === "none") return toggleMark(view, "color", "none");
  const name = resolveColor(color);
  if (!name) return false;
  return toggleMark(view, "color", name);
}

export function applyLink(view: EditorView, url: string): boolean {
  const value = url.trim();
  if (!value) return false;
  const text = view.state.doc.toString();
  const sel = view.state.selection.main;
  if (value.startsWith("[[") && value.endsWith("]]")) {
    const target = value.slice(2, -2).trim();
    const plan = planApplyWikilink(text, sel.from, sel.to, target);
    return plan ? applyPlan(view, plan) : false;
  }
  const plan = planApplyLink(text, sel.from, sel.to, value);
  return plan ? applyPlan(view, plan) : false;
}

export function clearMarks(view: EditorView): boolean {
  const text = view.state.doc.toString();
  const sel = view.state.selection.main;
  const plan = planClearMarks(text, sel.from, sel.to);
  if (!plan) return false;
  return applyPlan(view, plan);
}

export function activeMarks(view: EditorView): MarkActive {
  const sel = view.state.selection.main;
  return activeMarksAt(view.state.doc.toString(), sel.from, sel.to);
}

export { labelOf as colorLabel };
