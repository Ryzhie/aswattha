// CodeMirror 6 live preview: hides Markdown markers on non-active lines,
// styles headings / emphasis / code / quotes, and renders [[wikilinks]] as
// links. Clicking a rendered link opens the note (or creates it when missing);
// Alt+click puts the cursor into the link to edit its raw [[…]] source.

import { syntaxTree } from "@codemirror/language";
import { EditorState, Facet, Range, StateEffect } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
} from "@codemirror/view";

export interface LivePreviewConfig {
  isResolved(target: string): boolean;
  openLink(target: string): void;
}

export const livePreviewConfig = Facet.define<LivePreviewConfig, LivePreviewConfig>({
  combine: (values) => values[0] ?? { isResolved: () => true, openLink: () => {} },
});

/** Dispatch to force the decoration pass to re-run (e.g. notes list changed). */
export const refreshPreview = StateEffect.define<null>();

const hidden = Decoration.replace({});

interface Ctx {
  state: EditorState;
  config: LivePreviewConfig;
  ranges: Range<Decoration>[];
  replaced: [number, number][];
  codeRanges: [number, number][];
}

function addReplace(ctx: Ctx, from: number, to: number) {
  if (from >= to) return;
  for (const [a, b] of ctx.replaced) {
    if (from < b && to > a) return; // never overlap replacements
  }
  ctx.replaced.push([from, to]);
  ctx.ranges.push(hidden.range(from, to));
}

function cursorTouches(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) {
    if (r.from <= to && r.to >= from) return true;
  }
  return false;
}

function lineHasCursor(state: EditorState, lineFrom: number, lineTo: number): boolean {
  const head = state.selection.main.head;
  return head >= lineFrom && head <= lineTo;
}

function lineDeco(state: EditorState, pos: number, cls: string, ctx: Ctx) {
  const line = state.doc.lineAt(pos);
  ctx.ranges.push(Decoration.line({ class: cls }).range(line.from));
}

function markDeco(cls: string, attrs?: Record<string, string>) {
  return Decoration.mark({ class: cls, attributes: attrs });
}

function hideMarkWithSpace(state: EditorState, from: number, to: number, ctx: Ctx) {
  let end = to;
  while (end < state.doc.length) {
    const ch = state.doc.sliceString(end, end + 1);
    if (ch === " " || ch === "\t") end++;
    else break;
  }
  addReplace(ctx, from, end);
}

function buildDecorations(view: EditorView): DecorationSet {
  const state = view.state;
  const config = state.facet(livePreviewConfig);
  const ctx: Ctx = { state, config, ranges: [], replaced: [], codeRanges: [] };
  const doc = state.doc;
  const { from: vpFrom, to: vpTo } = view.viewport;
  const tree = syntaxTree(state);

  // Pass 1: collect code ranges (so wikilinks inside code stay literal).
  tree.iterate({
    from: 0,
    to: doc.length,
    enter: (node) => {
      if (node.name === "InlineCode" || node.name === "FencedCode" || node.name === "CodeBlock") {
        ctx.codeRanges.push([node.from, node.to]);
      }
    },
  });

  // Pass 2: syntax-tree decorations within the viewport.
  tree.iterate({
    from: vpFrom,
    to: vpTo,
    enter: (node) => {
      const name = node.name;
      const headingMatch = /^ATXHeading([1-6])$/.exec(name);
      if (headingMatch) {
        const level = headingMatch[1];
        lineDeco(state, node.from, `cm-h${level}`, ctx);
        const mark = node.node.getChild("HeaderMark");
        if (mark) {
          const line = doc.lineAt(node.from);
          if (!lineHasCursor(state, line.from, line.to)) {
            hideMarkWithSpace(state, mark.from, mark.to, ctx);
          } else {
            ctx.ranges.push(markDeco("cm-md-mark").range(mark.from, mark.to));
          }
        }
        return;
      }
      if (name === "StrongEmphasis" || name === "Emphasis" || name === "Strikethrough" || name === "InlineCode") {
        const cls =
          name === "StrongEmphasis" ? "cm-strong" : name === "Emphasis" ? "cm-em" : name === "Strikethrough" ? "cm-strike" : "cm-inline-code";
        const markName = name === "InlineCode" ? "CodeMark" : name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark";
        const marks = node.node.getChildren(markName);
        const active = cursorTouches(state, node.from, node.to);
        if (marks.length >= 2 && !active) {
          addReplace(ctx, marks[0].from, marks[0].to);
          addReplace(ctx, marks[marks.length - 1].from, marks[marks.length - 1].to);
          const innerFrom = marks[0].to;
          const innerTo = marks[marks.length - 1].from;
          if (innerTo > innerFrom) ctx.ranges.push(markDeco(cls).range(innerFrom, innerTo));
        } else {
          ctx.ranges.push(markDeco(cls).range(node.from, node.to));
          for (const m of marks) {
            if (m.from >= vpFrom && m.to <= vpTo) ctx.ranges.push(markDeco("cm-md-mark").range(m.from, m.to));
          }
        }
        return false;
      }
      if (name === "FencedCode") {
        const firstLine = doc.lineAt(Math.max(0, Math.min(node.from, doc.length)));
        const lastPos = Math.max(0, Math.min(node.to, doc.length));
        const lastLine = doc.lineAt(lastPos);
        const active = cursorTouches(state, node.from, node.to);
        for (let ln = firstLine.number; ln <= lastLine.number; ln++) {
          const line = doc.line(ln);
          let cls = "cm-code-line";
          if (ln === firstLine.number) cls += " cm-code-first";
          if (ln === lastLine.number) cls += " cm-code-last";
          ctx.ranges.push(Decoration.line({ class: cls }).range(line.from));
        }
        if (!active) {
          const fenceLines = new Set<number>([firstLine.number, lastLine.number]);
          for (const m of node.node.getChildren("CodeMark")) {
            fenceLines.add(doc.lineAt(m.from).number);
          }
          for (const m of node.node.getChildren("CodeInfo")) {
            fenceLines.add(doc.lineAt(m.from).number);
          }
          for (const ln of fenceLines) {
            const line = doc.line(ln);
            if (line.to > line.from) addReplace(ctx, line.from, line.to);
          }
        }
        return false;
      }
      if (name === "Blockquote") {
        const first = doc.lineAt(Math.max(0, Math.min(node.from, doc.length))).number;
        const last = doc.lineAt(Math.max(0, Math.min(node.to, doc.length))).number;
        for (let ln = first; ln <= last; ln++) {
          const line = doc.line(ln);
          ctx.ranges.push(Decoration.line({ class: "cm-quote-line" }).range(line.from));
        }
        for (const m of node.node.getChildren("QuoteMark")) {
          const line = doc.lineAt(m.from);
          if (!lineHasCursor(state, line.from, line.to)) hideMarkWithSpace(state, m.from, m.to, ctx);
          else ctx.ranges.push(markDeco("cm-md-mark").range(m.from, m.to));
        }
        return;
      }
      if (name === "HorizontalRule") {
        const line = doc.lineAt(node.from);
        if (!lineHasCursor(state, line.from, line.to)) {
          ctx.ranges.push(Decoration.line({ class: "cm-hr-line" }).range(line.from));
          if (line.to > line.from) addReplace(ctx, line.from, line.to);
        }
      }
    },
  });

  // Pass 3: wikilinks (regex scan, skipping code ranges).
  const text = doc.sliceString(vpFrom, vpTo);
  const re = /(!?)\[\[([^\[\]\n]+?)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = vpFrom + m.index;
    const end = start + m[0].length;
    if (ctx.codeRanges.some(([a, b]) => start < b && end > a)) continue;
    const inner = m[2];
    const pipe = inner.indexOf("|");
    const targetPart = pipe === -1 ? inner : inner.slice(0, pipe);
    const labelPart = pipe === -1 ? null : inner.slice(pipe + 1).trim();
    const target = targetPart.split("#")[0].trim();
    if (!target) continue;
    const resolved = config.isResolved(target);
    const active = cursorTouches(state, start, end);
    const cls = resolved ? "cm-wl" : "cm-wl cm-wl-missing";
    const title = resolved
      ? `Open “${target}” · Alt+click to edit the link`
      : `Create “${target}” · Alt+click to edit the link`;
    const attrs = { "data-wl": target, title };

    if (active) {
      // Cursor is inside the link: show raw syntax and let the click place the
      // cursor (no data-wl, so the open handler stays out of the way).
      const innerStart = start + m[1].length + 2;
      ctx.ranges.push(markDeco("cm-wl-bracket").range(start, innerStart));
      ctx.ranges.push(markDeco(`${cls} cm-wl-raw`).range(innerStart, end - 2));
      ctx.ranges.push(markDeco("cm-wl-bracket").range(end - 2, end));
    } else {
      // Hide brackets (and the target when a label is present).
      const openStart = start;
      const openEnd = start + m[1].length + 2;
      addReplace(ctx, openStart, openEnd);
      addReplace(ctx, end - 2, end);
      let visibleFrom = openEnd;
      if (pipe !== -1) {
        const labelFrom = start + m[1].length + 2 + pipe + 1;
        addReplace(ctx, openEnd, labelFrom);
        visibleFrom = labelFrom;
      }
      const visibleTo = end - 2;
      if (visibleTo > visibleFrom) {
        ctx.ranges.push(markDeco(cls, attrs).range(visibleFrom, visibleTo));
      } else if (labelPart !== null) {
        // label is empty — render nothing extra
      }
    }
  }

  // Pass 4: highlight ==text== and inline colour spans <span style="color:#hex">…</span>.
  const overlaps = (a: number, b: number) =>
    ctx.replaced.some(([x, y]) => a < y && b > x) || ctx.codeRanges.some(([x, y]) => a < y && b > x);
  const markSpan = (from: number, to: number, deco: Decoration) => {
    let segs: [number, number][] = [[from, to]];
    for (const [a, b] of ctx.replaced) {
      const next: [number, number][] = [];
      for (const [x, y] of segs) {
        if (b <= x || a >= y) {
          next.push([x, y]);
          continue;
        }
        if (a > x) next.push([x, a]);
        if (b < y) next.push([b, y]);
      }
      segs = next;
    }
    for (const [x, y] of segs) if (y > x) ctx.ranges.push(deco.range(x, y));
  };
  type Pending = { from: number; to: number; deco: Decoration; active: boolean; openFrom: number; openTo: number; closeFrom: number; closeTo: number };
  const pending: Pending[] = [];

  const sre = /<span style="color:(#[0-9a-fA-F]{3,8})">([^<\n]+?)<\/span>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sre.exec(text))) {
    const start = vpFrom + sm.index;
    const end = start + sm[0].length;
    if (overlaps(start, end)) continue;
    const hex = sm[1];
    const openLen = sm[0].indexOf(">") + 1;
    const innerFrom = start + openLen;
    const innerTo = end - 7;
    if (innerTo <= innerFrom) continue;
    const active = cursorTouches(state, start, end);
    if (!active) {
      addReplace(ctx, start, innerFrom);
      addReplace(ctx, innerTo, end);
    }
    pending.push({
      from: innerFrom,
      to: innerTo,
      deco: Decoration.mark({ class: "cm-fg", attributes: { style: `color:${hex}` } }),
      active,
      openFrom: start,
      openTo: innerFrom,
      closeFrom: innerTo,
      closeTo: end,
    });
  }
  const hre = /==([^=\n]+?)==/g;
  let hm: RegExpExecArray | null;
  while ((hm = hre.exec(text))) {
    const start = vpFrom + hm.index;
    const end = start + hm[0].length;
    if (overlaps(start, end)) continue;
    const innerFrom = start + 2;
    const innerTo = end - 2;
    if (innerTo <= innerFrom) continue;
    const active = cursorTouches(state, start, end);
    if (!active) {
      addReplace(ctx, start, innerFrom);
      addReplace(ctx, innerTo, end);
    }
    pending.push({
      from: innerFrom,
      to: innerTo,
      deco: markDeco("cm-hl"),
      active,
      openFrom: start,
      openTo: innerFrom,
      closeFrom: innerTo,
      closeTo: end,
    });
  }
  for (const p of pending) {
    if (p.active) {
      ctx.ranges.push(markDeco("cm-md-mark").range(p.openFrom, p.openTo));
      ctx.ranges.push(markDeco("cm-md-mark").range(p.closeFrom, p.closeTo));
    } else {
      markSpan(p.from, p.to, p.deco);
    }
  }

  return Decoration.set(ctx.ranges, true);
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPreview)))
      ) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

export const livePreviewHandlers = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    const target = event.target as HTMLElement | null;
    const el = target?.closest?.(".cm-wl") as HTMLElement | null;
    if (!el) return false;
    const wl = el.dataset.wl;
    if (!wl) return false;
    // Alt+click drops the cursor into the link so its raw [[…]] source can be edited.
    if (event.altKey) return false;
    event.preventDefault();
    view.state.facet(livePreviewConfig).openLink(wl);
    return true;
  },
});
