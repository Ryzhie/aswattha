// Markdown editing helpers for CodeMirror: Enter continues lists / task lists /
// quotes (and clears an empty item), Mod-B / Mod-I toggle bold and italic.

import type { KeyBinding } from "@codemirror/view";
import type { EditorView } from "@codemirror/view";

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

export function toggleWrap(view: EditorView, mark: string): boolean {
  const { state } = view;
  const sel = state.selection.main;
  const doc = state.doc;
  const len = mark.length;
  const selected = state.sliceDoc(sel.from, sel.to);
  const before = state.sliceDoc(Math.max(0, sel.from - len), sel.from);
  const after = state.sliceDoc(sel.to, Math.min(doc.length, sel.to + len));

  if (before === mark && after === mark) {
    view.dispatch({
      changes: [
        { from: sel.from - len, to: sel.from, insert: "" },
        { from: sel.to, to: sel.to + len, insert: "" },
      ],
      selection: { anchor: sel.from - len, head: sel.to - len },
    });
    return true;
  }
  if (selected.length >= 2 * len && selected.startsWith(mark) && selected.endsWith(mark)) {
    const inner = selected.slice(len, selected.length - len);
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: inner },
      selection: { anchor: sel.from, head: sel.from + inner.length },
    });
    return true;
  }
  if (sel.empty) {
    view.dispatch({
      changes: { from: sel.from, insert: mark + mark },
      selection: { anchor: sel.from + len },
    });
    return true;
  }
  const insert = mark + selected + mark;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: { anchor: sel.from + len, head: sel.from + len + selected.length },
  });
  return true;
}

export const markdownKeymap: KeyBinding[] = [
  { key: "Enter", run: continueMarkdown },
  { key: "Mod-b", run: (view) => toggleWrap(view, "**") },
  { key: "Mod-i", run: (view) => toggleWrap(view, "*") },
];
