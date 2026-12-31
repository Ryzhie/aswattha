// Markdown editing helpers for CodeMirror: Enter continues lists / task lists /
// quotes (Source view), and the formatting shortcuts toggle marks live:
// Mod-B bold · Mod-I italic · Mod-U underline · Mod-E inline code ·
// Mod-Shift-X strikethrough · Mod-Shift-H highlight amber.

import { redo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import type { KeyBinding } from "@codemirror/view";
import {
  toggleBold,
  toggleCode,
  toggleHighlight,
  toggleItalic,
  toggleStrikethrough,
  toggleUnderline,
} from "./marks";

export function continueMarkdown(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;
  const line = state.doc.lineAt(sel.from);
  const before = state.sliceDoc(line.from, sel.from);

  const list = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/.exec(before);
  if (list) {
    const [, indent, marker, task, rest] = list;
    if (rest.trim() === "") {
      view.dispatch({
        changes: { from: line.from, to: sel.from, insert: "" },
        selection: { anchor: line.from },
      });
      return true;
    }
    let next = marker;
    if (/\d/.test(marker)) {
      next = `${parseInt(marker, 10) + 1}${marker.slice(-1)}`;
    }
    const insert = `\n${indent}${next} ${task ?? ""}`;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + insert.length },
      scrollIntoView: true,
    });
    return true;
  }

  const quote = /^(\s*>\s?)/.exec(before);
  if (quote) {
    if (before.slice(quote[1].length).trim() === "") {
      view.dispatch({
        changes: { from: line.from, to: sel.from, insert: "" },
        selection: { anchor: line.from },
      });
      return true;
    }
    const insert = `\n${quote[1]}`;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + insert.length },
      scrollIntoView: true,
    });
    return true;
  }
  return false;
}

/** Formatting shortcuts shared by the stream blocks and the Source view. */
export const formatKeymap: KeyBinding[] = [
  { key: "Mod-b", run: toggleBold, preventDefault: true },
  { key: "Mod-i", run: toggleItalic, preventDefault: true },
  { key: "Mod-u", run: toggleUnderline, preventDefault: true },
  { key: "Mod-e", run: toggleCode, preventDefault: true },
  { key: "Mod-Shift-x", run: toggleStrikethrough, preventDefault: true },
  {
    key: "Mod-Shift-h",
    run: (view) => toggleHighlight(view, "amber"),
    preventDefault: true,
    stopPropagation: true,
  },
];

/** Mod-K with a non-empty selection opens the link input (App's global Mod-K
 * is the command palette; preventing propagation keeps it from firing too). */
export function linkShortcut(openLink: () => void) {
  return EditorView.domEventHandlers({
    keydown(event, view) {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
        if (view.state.selection.main.empty) return false;
        event.preventDefault();
        event.stopPropagation();
        openLink();
        return true;
      }
      return false;
    },
  });
}

/** Redo on both conventions (Ctrl+Shift+Z everywhere, Ctrl+Y via historyKeymap). */
export const redoKeymap: KeyBinding[] = [{ key: "Mod-Shift-z", run: redo, preventDefault: true }];

export const markdownKeymap: KeyBinding[] = [
  { key: "Enter", run: continueMarkdown },
  ...formatKeymap,
  ...redoKeymap,
];
