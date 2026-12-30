// Selection formatting commands: bold, italic, ==highlight== and inline
// colour spans <span style="color:#hex">…</span>. All of them are plain
// Markdown/HTML source so the saved note stays portable.

import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export const TEXT_COLORS: Array<{ id: string; label: string; hex: string }> = [
  { id: "amber", label: "Amber", hex: "#ffc857" },
  { id: "rose", label: "Rose", hex: "#ff7ab8" },
  { id: "sky", label: "Sky", hex: "#5cc8ff" },
  { id: "emerald", label: "Emerald", hex: "#58e08c" },
  { id: "violet", label: "Violet", hex: "#b78cff" },
];

function replaceSelection(view: EditorView, from: number, to: number, insert: string, selFrom: number, selTo: number) {
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + selFrom, head: from + selTo },
    scrollIntoView: true,
  });
  view.focus();
}

export function toggleHighlight(view: EditorView): void {
  const sel = view.state.selection.main;
  if (sel.empty) return;
  const doc = view.state.doc;
  const text = doc.sliceString(sel.from, sel.to);
  if (text.startsWith("==") && text.endsWith("==") && text.length > 4) {
    const inner = text.slice(2, -2);
    replaceSelection(view, sel.from, sel.to, inner, 0, inner.length);
    return;
  }
  const before = doc.sliceString(Math.max(0, sel.from - 2), sel.from);
  const after = doc.sliceString(sel.to, Math.min(doc.length, sel.to + 2));
  if (before === "==" && after === "==") {
    view.dispatch({
      changes: [
        { from: sel.from - 2, to: sel.from },
        { from: sel.to, to: sel.to + 2 },
      ],
      selection: { anchor: sel.from - 2, head: sel.from - 2 + text.length },
    });
    view.focus();
    return;
  }
  replaceSelection(view, sel.from, sel.to, `==${text}==`, 2, 2 + text.length);
}

export function toggleEmphasis(view: EditorView, marker: "**" | "*"): void {
  const sel = view.state.selection.main;
  if (sel.empty) return;
  const doc = view.state.doc;
  const text = doc.sliceString(sel.from, sel.to);
  const m = marker.length;
  const wrapped = text.length > m * 2 && text.startsWith(marker) && text.endsWith(marker);
  if (wrapped) {
    // For italic on bold text (**x**), don't strip a single * from **…**
    if (marker === "*" && text.startsWith("**") && text.endsWith("**")) {
      replaceSelection(view, sel.from, sel.to, `*${text}*`, 1, 1 + text.length);
      return;
    }
    const inner = text.slice(m, -m);
    replaceSelection(view, sel.from, sel.to, inner, 0, inner.length);
    return;
  }
  const before = doc.sliceString(Math.max(0, sel.from - m), sel.from);
  const after = doc.sliceString(sel.to, Math.min(doc.length, sel.to + m));
  if (before === marker && after === marker) {
    view.dispatch({
      changes: [
        { from: sel.from - m, to: sel.from },
        { from: sel.to, to: sel.to + m },
      ],
      selection: { anchor: sel.from - m, head: sel.from - m + text.length },
    });
    view.focus();
    return;
  }
  replaceSelection(view, sel.from, sel.to, `${marker}${text}${marker}`, m, m + text.length);
}

const SPAN_WHOLE = /^<span style="color:#[0-9a-fA-F]{3,8}">([\s\S]*?)<\/span>$/;
function enclosingSpan(doc: Text, from: number, to: number): { openFrom: number; openLen: number; closeTo: number } | null {
  const before = doc.sliceString(Math.max(0, from - 56), from);
  const after = doc.sliceString(to, Math.min(doc.length, to + 11));
  const m = /<span style="color:#[0-9a-fA-F]{3,8}">(==)?$/.exec(before);
  if (!m) return null;
  const need = (m[1] ? "==" : "") + "</span>";
  if (!after.startsWith(need)) return null;
  return { openFrom: from - m[0].length, openLen: m[0].length - (m[1] ? 2 : 0), closeTo: to + need.length };
}

export function setTextColor(view: EditorView, hex: string | null): void {
  const sel = view.state.selection.main;
  if (sel.empty) return;
  const doc = view.state.doc;
  const text = doc.sliceString(sel.from, sel.to);

  const whole = SPAN_WHOLE.exec(text);
  if (whole) {
    const inner = whole[1];
    if (hex === null) {
      replaceSelection(view, sel.from, sel.to, inner, 0, inner.length);
    } else {
      const open = `<span style="color:${hex}">`;
      replaceSelection(view, sel.from, sel.to, `${open}${inner}</span>`, open.length, open.length + inner.length);
    }
    return;
  }

  const enc = enclosingSpan(doc, sel.from, sel.to);
  if (enc) {
    const innerStart = enc.openFrom + enc.openLen;
    const inner = doc.sliceString(innerStart, enc.closeTo - 7);
    const relFrom = sel.from - innerStart;
    const relTo = relFrom + text.length;
    if (hex === null) {
      replaceSelection(view, enc.openFrom, enc.closeTo, inner, relFrom, relTo);
    } else {
      const open = `<span style="color:${hex}">`;
      replaceSelection(view, enc.openFrom, enc.closeTo, `${open}${inner}</span>`, open.length + relFrom, open.length + relTo);
    }
    return;
  }

  if (hex === null) return;
  // If the selection sits inside ==highlight==, wrap the whole highlight so the
  // saved source stays <span style="color:…">==text==</span> rather than nesting.
  const hlBefore = doc.sliceString(Math.max(0, sel.from - 2), sel.from);
  const hlAfter = doc.sliceString(sel.to, Math.min(doc.length, sel.to + 2));
  const open = `<span style="color:${hex}">`;
  if (hlBefore === "==" && hlAfter === "==") {
    const wholeText = `==${text}==`;
    replaceSelection(view, sel.from - 2, sel.to + 2, `${open}${wholeText}</span>`, open.length + 2, open.length + 2 + text.length);
    return;
  }
  replaceSelection(view, sel.from, sel.to, `${open}${text}</span>`, open.length, open.length + text.length);
}
