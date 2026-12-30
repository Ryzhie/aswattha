// `[[wikilink]]` completion: typing `[[` opens a note picker that filters as
// you type; Enter or click inserts `[[Title]]`. A title that matches no note
// offers "Create note", which inserts the link (clicking it then creates the
// note on demand).

import type { Completion, CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import type { NoteSummary } from "../types";

function fuzzyGap(text: string, q: string): number {
  let ti = 0;
  let first = -1;
  let last = -1;
  let gaps = 0;
  for (const ch of q) {
    const found = text.indexOf(ch, ti);
    if (found === -1) return -1;
    if (first === -1) first = found;
    if (last !== -1 && found > last + 1) gaps += found - last - 1;
    last = found;
    ti = found + 1;
  }
  return first * 2 + gaps;
}

function insertLink(title: string) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const doc = view.state.doc;
    let end = to;
    if (doc.sliceString(end, Math.min(doc.length, end + 2)) === "]]") end += 2;
    const insert = `[[${title}]]`;
    view.dispatch({
      changes: { from, to: end, insert },
      selection: { anchor: from + insert.length },
      scrollIntoView: true,
    });
  };
}

export function wikilinkCompletionSource(getNotes: () => NoteSummary[]): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const match = context.matchBefore(/\[\[([^\[\]\n]*)$/);
    if (!match) return null;
    const query = match.text.slice(2);
    const q = query.trim().toLowerCase();
    const notes = getNotes();

    const ranked: { note: NoteSummary; score: number }[] = [];
    for (const note of notes) {
      const title = note.title.toLowerCase();
      if (!q) {
        ranked.push({ note, score: 0 });
        continue;
      }
      const at = title.indexOf(q);
      const alias = note.aliases.some((a) => a.toLowerCase().includes(q));
      const path = note.path.toLowerCase().includes(q);
      if (at !== -1 || alias || path) {
        ranked.push({ note, score: at === 0 ? 0 : at > 0 ? 1 : alias ? 2 : 3 });
        continue;
      }
      const gap = fuzzyGap(title, q.replace(/\s+/g, ""));
      if (gap !== -1) ranked.push({ note, score: 4 + Math.min(gap, 60) / 100 });
    }
    ranked.sort(
      (a, b) => a.score - b.score || b.note.updated_ms - a.note.updated_ms || a.note.title.localeCompare(b.note.title),
    );

    const options: Completion[] = ranked.slice(0, 12).map(({ note }) => ({
      label: note.title,
      detail: note.path.replace(/^notes\//, "").replace(/\.md$/, ""),
      type: "text",
      apply: insertLink(note.title),
    }));

    if (q) {
      const exact = notes.some((n) => n.title.toLowerCase() === q);
      if (!exact) {
        const fresh = query.trim();
        options.push({
          label: fresh,
          detail: "Create note",
          type: "text",
          boost: -1,
          apply: insertLink(fresh),
        });
      }
    }

    return { from: match.from, options, filter: false };
  };
}
