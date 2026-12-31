// CodeMirror 6 decoration for subtle lexicon-word highlighting in the note
// Source mode: marks words that match the lexicon with `lx-word`, a data-tip
// tooltip and a click handler that opens the word card.

import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder, StateEffect } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { highlightRanges, type LexiconMatcher } from "./lexiconDeco";

export const lexiconRefresh = StateEffect.define<null>();

const EXCLUDED = new Set([
  "InlineCode",
  "FencedCode",
  "CodeBlock",
  "CodeText",
  "Link",
  "Image",
  "URL",
  "Autolink",
  "HTMLBlock",
  "HTMLTag",
]);

function excludedRanges(view: EditorView): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const tree = syntaxTree(view.state);
  const len = view.state.doc.length;
  tree.iterate({
    enter(node) {
      if (EXCLUDED.has(node.name)) {
        out.push([node.from, Math.min(node.to, len)]);
        return false;
      }
      return undefined;
    },
  });
  return out;
}

function build(view: EditorView, matcher: LexiconMatcher | null): DecorationSet {
  if (!matcher) return Decoration.none;
  const excluded = excludedRanges(view);
  const doc = view.state.doc;
  const cache = new Map<string, Decoration>();
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    const text = doc.sliceString(from, to);
    for (const r of highlightRanges(text, matcher)) {
      const absFrom = from + r.start;
      const absTo = from + r.end;
      if (excluded.some(([a, b]) => absFrom < b && absTo > a)) continue;
      let deco = cache.get(r.term.id);
      if (!deco) {
        deco = Decoration.mark({
          class: "lx-word",
          attributes: { "data-tip": matcher.tip(r.term), "data-lx": r.term.id },
        });
        cache.set(r.term.id, deco);
      }
      builder.add(absFrom, absTo, deco);
    }
  }
  return builder.finish();
}

export function lexiconHighlight(getMatcher: () => LexiconMatcher | null, onWord: (id: string) => void) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private matcher: LexiconMatcher | null;

      constructor(view: EditorView) {
        this.matcher = getMatcher();
        this.decorations = build(view, this.matcher);
      }

      update(u: ViewUpdate) {
        const next = getMatcher();
        const refreshed = u.transactions.some((tr) => tr.effects.some((e) => e.is(lexiconRefresh)));
        if (u.docChanged || u.viewportChanged || refreshed || next !== this.matcher) {
          this.matcher = next;
          this.decorations = build(u.view, next);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        mousedown(event: MouseEvent) {
          if (event.altKey || event.metaKey || event.ctrlKey) return false;
          const target = event.target as HTMLElement | null;
          const el = target?.closest?.(".lx-word") as HTMLElement | null;
          const id = el?.getAttribute("data-lx");
          if (!id) return false;
          event.preventDefault();
          onWord(id);
          return true;
        },
      },
    },
  );
}
