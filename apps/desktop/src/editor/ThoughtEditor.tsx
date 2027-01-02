// Thought-stream editor — sentence blocks rendered as a tree.
import "../styles/editor.css";
//
// * indent guides, fold chips, branch affordance (hover + Tab), branch-path
//   breadcrumb, copyable block-id gutter
// * live embed cards (![[note#block]], ![[note#heading]], ![[note]])
// * every block edits in a CodeMirror 6 live-preview surface: bold, italic,
//   strikethrough, underline, code, link, highlight and text colour restyle
//   in place with markers hidden away from the caret (undoable transactions)
// * plain-click links + [[ / ![[ autocomplete over notes, headings, blocks
// * framework sigils (?, !, =, +, /, ~, \, >, 1.) with live kind inference

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { defaultKeymap, history as cmHistory, historyKeymap, redo as cmRedo, undo as cmUndo } from "@codemirror/commands";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import type { BlockLinkKind, BlockLinkView, HistoryView, Moment, QuoteMatch, SourceRef } from "../lib/types";
import { createPortal } from "react-dom";
import { placeFloating } from "../lib/place";
import { useApp } from "../state/store";
import { Chip, type ChipHue } from "../ui";
import { byteToUtf16, utf16ToByte, utf16ToChar } from "./bytes";
import { formOf, linkDef, parseDefinition, parseEvidence } from "./blockForms";
import { BlockEditor } from "./BlockEditor";
import { parentBranchTarget, shiftTabAction, tabBranchAction } from "./branching";
import { EmbedCard, shortBlockId } from "./EmbedCard";
import { FlowDragLine, FlowPicker, type FlowAnchorRect } from "./FlowPicker";
import { FLOW_CONFIDENCE_FLOOR, flowKindDef, inferFlowKind, outgoingBlockLinks, visibleBlockLinks } from "./flowLinks";
import { consumeBlockFocus, requestBlockFocus } from "./focusBus";
import type { ThoughtRef } from "../lib/types";
import { ChevronGlyph, CopyGlyph, PlusGlyph } from "./glyphs";
import { InlineText, type InlineCtx } from "./InlineText";
import { QuoteThought } from "./QuoteThought";
import { useLexiconHighlight } from "./lexiconDeco";
import { LinkSuggest } from "./LinkSuggest";
import {
  activeMarksAt,
  applyLink,
  applyMark,
  parseMarks,
  planApplyLink,
  planApplyWikilink,
  planClearMarks,
  planToggleMark,
  stripMarks,
  type MarkActive,
  type MarkPlan,
} from "./marks";
import { MarkToolbar } from "./MarkToolbar";
import { SigilMenu } from "./SigilMenu";
import {
  applySigil,
  blockBody,
  blockKind,
  inferKind,
  liveKindOf,
  parseSigil,
  type BlockKind,
} from "./sigils";
import { splitSentences } from "./sentences";
import { createUndoHistory, resolveAlias, type UndoEntry } from "./undoHistory";
import {
  applyPastePlan,
  planPaste,
  revertPaste,
  type PastePlacement,
  type PastePlan,
  type PasteReceipt,
} from "./smartPaste";
import type {
  BlockTreeNode,
  BlockTreeView,
  SectionView,
  EmbedView,
  LinkSuggestion,
  MarkKind,
  ReferenceStatus,
  ThoughtBlockView,
} from "./types";
import { streamMarkdown } from "../lib/cm/markdown";
import { livePreview, livePreviewConfig, livePreviewHandlers, refreshPreview } from "../lib/cm/livePreview";
import { linkShortcut } from "../lib/cm/markdownKeys";
import "./editor.css";
import { openExternal } from "../lib/openExternal";

export interface ThoughtEditorProps {
  noteId: string;
  active: boolean;
  history?: HistoryView | null;
  onChanged: () => void;
  onShowMoment?: (blockId: string, moment: Moment, x: number, y: number) => void;
  focusMode?: boolean;
}

interface EditState {
  blockId: string;
  /** Stable React/CM identity for this editing session (blockId, or a temp id across an optimistic split). */
  sessionKey: string;
  text: string;
  initial: string;
  selStart: number;
  selEnd: number;
}

interface DraftState {
  key: string;
  mode: "child" | "sibling" | "root";
  anchorId: string | null;
  text: string;
  selStart: number;
  selEnd: number;
}

interface SuggestState {
  target: "edit" | "draft";
  mode: "link" | "embed";
  from: number;
  to: number;
  query: string;
  items: LinkSuggestion[];
  index: number;
  rect: { left: number; top: number; bottom: number };
}

interface SigilState {
  target: "block" | "draft";
  blockId?: string;
  x: number;
  y: number;
  current: BlockKind;
}

interface SelRect {
  left: number;
  top: number;
  bottom: number;
  preferBelow: boolean;
}

interface CmHandlers {
  onUpdate(update: ViewUpdate): void;
  onEnter(): void;
  onTab(): void;
  onShiftTab(): void;
  onEscape(): boolean;
  onArrow(dir: 1 | -1): boolean;
  onLink(): void;
  applyMark(kind: MarkKind, color?: string | null): void;
  isResolved(target: string): boolean;
  openWiki(target: string): void;
  /** W89 — a paste that splits breaks the passage into its notes; true when handled. */
  onPaste(text: string, view: EditorView): boolean;
  /** W89 — Ctrl+Z right after a smart paste puts it back as it came in. */
  onUndoPaste(): boolean;
  /** W95 — the block's own history had nothing to undo: step the note back. */
  appUndo(): void;
  appRedo(): void;
}

/** One reversible core call (or a local group of them). */
interface UndoStep {
  redo: () => Promise<unknown>;
  undo: () => Promise<unknown>;
}

/** Undo runs the steps backwards; redo runs them in the order they happened. */
function runStepsBack(steps: UndoStep[]): () => Promise<void> {
  return async () => {
    for (let i = steps.length - 1; i >= 0; i--) await steps[i].undo();
  };
}

function runStepsForward(steps: UndoStep[]): () => Promise<void> {
  return async () => {
    for (const s of steps) await s.redo();
  };
}

const EMPTY_MARK_ACTIVE: MarkActive = {
  bold: false,
  italic: false,
  strikethrough: false,
  underline: false,
  code: false,
  link: false,
  highlight: null,
  color: null,
  linkUrl: null,
};

function ElbowGlyph() {
  return (
    <svg className="ts-elbow" width="12" height="14" viewBox="0 0 12 14" aria-hidden="true">
      <path d="M2 0 V5.5 Q2 9.5 6 9.5 H11" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

interface RailEntry {
  kind: "manual" | "auto" | "fold";
  moment: Moment;
  count: number;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function walkTree(nodes: BlockTreeNode[], fn: (node: BlockTreeNode) => void): void {
  for (const n of nodes) {
    fn(n);
    walkTree(n.children, fn);
  }
}

function countDescendants(node: BlockTreeNode): number {
  let n = 0;
  for (const c of node.children) n += 1 + countDescendants(c);
  return n;
}

function findBlock(tree: BlockTreeView | null, blockId: string): ThoughtBlockView | null {
  if (!tree) return null;
  let found: ThoughtBlockView | null = null;
  walkTree(tree.roots, (n) => {
    if (n.block.id === blockId) found = n.block;
  });
  return found;
}

function findPath(nodes: BlockTreeNode[], blockId: string): BlockTreeNode[] | null {
  for (const n of nodes) {
    if (n.block.id === blockId) return [n];
    const sub = findPath(n.children, blockId);
    if (sub) return [n, ...sub];
  }
  return null;
}

function prevSiblingOf(tree: BlockTreeView | null, blockId: string): ThoughtBlockView | null {
  if (!tree) return null;
  const path = findPath(tree.roots, blockId);
  if (!path) return null;
  const siblings = path.length < 2 ? tree.roots : path[path.length - 2].children;
  const idx = siblings.findIndex((c) => c.block.id === blockId);
  return idx > 0 ? siblings[idx - 1].block : null;
}

function parentOf(tree: BlockTreeView | null, blockId: string): ThoughtBlockView | null {
  if (!tree) return null;
  const path = findPath(tree.roots, blockId);
  return path && path.length >= 2 ? path[path.length - 2].block : null;
}

function depthOf(tree: BlockTreeView | null, blockId: string): number {
  if (!tree) return 0;
  const path = findPath(tree.roots, blockId);
  return path ? path.length - 1 : 0;
}

function visibleBlocks(tree: BlockTreeView | null, folded: Set<string>): ThoughtBlockView[] {
  const out: ThoughtBlockView[] = [];
  if (!tree) return out;
  const visit = (n: BlockTreeNode) => {
    out.push(n.block);
    if (folded.has(n.block.id)) return;
    for (const c of n.children) visit(c);
  };
  for (const r of tree.roots) visit(r);
  return out;
}

function plainPreview(text: string, max: number): string {
  const plain = stripMarks(text).replace(/\s+/g, " ").trim();
  const chars = Array.from(plain);
  if (chars.length <= max) return plain;
  return `${chars.slice(0, max - 1).join("")}…`;
}

function historyEntriesOf(history: HistoryView | null | undefined): Map<string, RailEntry[]> {
  const map = new Map<string, RailEntry[]>();
  if (!history) return map;
  for (const bh of history.blocks) {
    const moments = bh.takes
      .flatMap((t) => t.moments)
      .sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id));
    if (!moments.length) continue;
    const entries: RailEntry[] = [];
    let i = 0;
    while (i < moments.length) {
      const m = moments[i];
      if (m.kind === "manual") {
        entries.push({ kind: "manual", moment: m, count: 1 });
        i++;
      } else {
        let j = i;
        while (j < moments.length && moments[j].kind === "auto") j++;
        const run = moments.slice(i, j);
        if (run.length >= 2) entries.push({ kind: "fold", moment: run[0], count: run.length });
        else entries.push({ kind: "auto", moment: run[0], count: 1 });
        i = j;
      }
    }
    map.set(bh.block_id, entries);
  }
  return map;
}

function relativeTime(ms: number): string {
  const diff = Date.now() - ms;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function isInsidePopover(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest(".ts-toolbar, .ts-suggest, .ts-sigil-menu");
}

export function ThoughtEditor({ noteId, active, history, onChanged, onShowMoment, focusMode = false }: ThoughtEditorProps) {
  const app = useApp();
  const lx = useLexiconHighlight(active);
  const appRef = useRef(app);
  appRef.current = app;
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tree, setTree] = useState<BlockTreeView | null>(null);
  const [sourceTitles, setSourceTitles] = useState<Record<string, string>>({});
  const pendingTitles = useRef<Set<string>>(new Set());
  const [embeds, setEmbeds] = useState<EmbedView[]>([]);
  const [resolved, setResolved] = useState<Record<string, ReferenceStatus>>({});
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [suggest, setSuggest] = useState<SuggestState | null>(null);
  const [sigilMenu, setSigilMenu] = useState<SigilState | null>(null);
  const [selRect, setSelRect] = useState<SelRect | null>(null);
  const [markActive, setMarkActive] = useState<MarkActive>(EMPTY_MARK_ACTIVE);
  const [linkSignal, setLinkSignal] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [linkPicker, setLinkPicker] = useState<string | null>(null);
  const [linkAnchor, setLinkAnchor] = useState<FlowAnchorRect | null>(null);
  const [dragFlow, setDragFlow] = useState<{
    fromId: string;
    from: { x: number; y: number };
    x: number;
    y: number;
    targetId: string | null;
  } | null>(null);
  const [rowMenu, setRowMenu] = useState<{ blockId: string; left: number; top: number } | null>(null);
  const [hoverLinkId, setHoverLinkId] = useState<string | null>(null);
  // W63 — sections, selection and the links that grew from these thoughts.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  const [sectionEdit, setSectionEdit] = useState<{ id: string; name: string } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const draggingRef = useRef<string | null>(null);
  const [dropSection, setDropSection] = useState<string | null>(null);
  const [refs, setRefs] = useState<ThoughtRef[]>([]);
  const [promoteMenu, setPromoteMenu] = useState<{ blockId: string; x: number; y: number; step: "root" | "into" } | null>(null);
  const [guardHints, setGuardHints] = useState<Record<string, { match: QuoteMatch; text: string }>>({});

  const streamRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const connectRef = useRef<{ fromId: string; startX: number; startY: number; origin: { x: number; y: number }; active: boolean } | null>(null);
  const createFlowLinkRef = useRef<(fromId: string, toId: string) => void>(() => {});
  const cmViewRef = useRef<EditorView | null>(null);
  const stateCacheRef = useRef<Map<string, EditorState>>(new Map());
  const stableRowKeys = useRef<Map<string, string>>(new Map());
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const splitSeq = useRef(0);
  const autoKindRef = useRef<Map<string, BlockKind>>(new Map());
  // W89 — the last smart paste, so Ctrl+Z (or "Paste as one note") puts it back in one step.
  const pasteUndoRef = useRef<{
    receipt: PasteReceipt;
    draft: { mode: DraftState["mode"]; anchorId: string | null } | null;
    caret: number;
  } | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  const editStateRef = useRef<EditState | null>(null);
  const draftStateRef = useRef<DraftState | null>(null);
  const treeRef = useRef<BlockTreeView | null>(null);
  treeRef.current = tree;

  // W52 — an excerpt names its source, so the branch needs the source's title.
  useEffect(() => {
    if (!tree) return;
    const ids = new Set<string>();
    walkTree(tree.roots, (node) => {
      for (const r of node.block.source_refs ?? []) ids.add(r.source_id);
    });
    const missing = [...ids].filter((id) => !(id in sourceTitles) && !pendingTitles.current.has(id));
    if (!missing.length) return;
    for (const id of missing) pendingTitles.current.add(id);
    void Promise.all(
      missing.map((id) =>
        app.backend
          .sourceGet(id)
          .then((d) => [id, d.source.title] as const)
          .catch(() => [id, ""] as const),
      ),
    ).then((pairs) => {
      setSourceTitles((prev) => {
        const next = { ...prev };
        for (const [id, title] of pairs) next[id] = title;
        return next;
      });
    });
  }, [tree, app.backend, sourceTitles]);
  const foldedRef = useRef<Set<string>>(new Set());
  foldedRef.current = folded;
  const noteIdRef = useRef(noteId);
  noteIdRef.current = noteId;
  const suggestRef = useRef<SuggestState | null>(null);
  suggestRef.current = suggest;
  const sigilRef = useRef<SigilState | null>(null);
  sigilRef.current = sigilMenu;
  const suggestSeq = useRef(0);
  const draftSeq = useRef(0);
  const resolvedRef = useRef<Record<string, ReferenceStatus>>({});
  resolvedRef.current = resolved;

  const enqueueSave = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const next = saveChainRef.current.then(fn, fn);
    saveChainRef.current = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }, []);

  const rowKeyOf = useCallback((id: string) => stableRowKeys.current.get(id) ?? id, []);

  const cmHandlersRef = useRef<CmHandlers>({
    onUpdate: () => {},
    onEnter: () => {},
    onTab: () => {},
    onShiftTab: () => {},
    onEscape: () => false,
    onArrow: () => false,
    onLink: () => {},
    applyMark: () => {},
    isResolved: () => true,
    openWiki: () => {},
    onPaste: () => false,
    onUndoPaste: () => false,
    appUndo: () => {},
    appRedo: () => {},
  });

  const cmExtensions = useMemo(() => {
    const call = (fn: () => void) => () => {
      fn();
      return true;
    };
    const fmt = (kind: MarkKind, color: string | null = null) => () => {
      cmHandlersRef.current.applyMark(kind, color);
      return true;
    };
    const blockKeys = Prec.highest(
      keymap.of([
        { key: "Mod-b", run: fmt("bold"), preventDefault: true },
        { key: "Mod-i", run: fmt("italic"), preventDefault: true },
        { key: "Mod-u", run: fmt("underline"), preventDefault: true },
        { key: "Mod-e", run: fmt("code"), preventDefault: true },
        { key: "Mod-Shift-x", run: fmt("strikethrough"), preventDefault: true },
        { key: "Mod-Shift-h", run: fmt("highlight", "amber"), preventDefault: true, stopPropagation: true },
        {
          key: "Mod-z",
          preventDefault: true,
          run: (view) => {
            if (cmHandlersRef.current.onUndoPaste()) return true;
            if (cmUndo(view)) return true;
            cmHandlersRef.current.appUndo();
            return true;
          },
        },
        {
          key: "Mod-Shift-z",
          preventDefault: true,
          run: (view) => {
            if (cmRedo(view)) return true;
            cmHandlersRef.current.appRedo();
            return true;
          },
        },
        {
          key: "Mod-y",
          preventDefault: true,
          run: (view) => {
            if (cmRedo(view)) return true;
            cmHandlersRef.current.appRedo();
            return true;
          },
        },
        { key: "Enter", run: call(() => cmHandlersRef.current.onEnter()), preventDefault: true },
        { key: "Mod-Enter", run: call(() => cmHandlersRef.current.onTab()), preventDefault: true },
        { key: "Tab", run: call(() => cmHandlersRef.current.onTab()), preventDefault: true },
        { key: "Shift-Tab", run: call(() => cmHandlersRef.current.onShiftTab()), preventDefault: true },
        { key: "Escape", run: () => cmHandlersRef.current.onEscape() },
        { key: "ArrowDown", run: () => cmHandlersRef.current.onArrow(1) },
        { key: "ArrowUp", run: () => cmHandlersRef.current.onArrow(-1) },
      ]),
    );
    return [
      cmHistory(),
      blockKeys,
      keymap.of([...defaultKeymap, ...historyKeymap]),
      streamMarkdown,
      EditorView.lineWrapping,
      livePreviewConfig.of({
        isResolved: (t: string) => cmHandlersRef.current.isResolved(t),
        openLink: (t: string) => cmHandlersRef.current.openWiki(t),
      }),
      livePreview,
      livePreviewHandlers,
      linkShortcut(() => cmHandlersRef.current.onLink()),
      EditorView.updateListener.of((u) => cmHandlersRef.current.onUpdate(u)),
      // W89 — the paste event reaches the plan before CodeMirror inserts it.
      EditorView.domEventHandlers({
        paste: (event, view) => {
          const text = (event as ClipboardEvent).clipboardData?.getData("text/plain") ?? "";
          return text.trim() ? cmHandlersRef.current.onPaste(text, view) : false;
        },
      }),
    ];
  }, []);

  const thought = app.backend.thought;

  const refresh = useCallback(async (): Promise<BlockTreeView | null> => {
    try {
      const [t, e] = await Promise.all([thought.tree(noteId), thought.embeds(noteId)]);
      treeRef.current = t;
      setTree(t);
      setEmbeds(e);
      const nextFolded = new Set(t.folded);
      foldedRef.current = nextFolded;
      setFolded(nextFolded);
      void thought
        .thoughtRefs(noteId)
        .then((r) => setRefs(r))
        .catch(() => setRefs([]));
      window.dispatchEvent(new CustomEvent("aswattha:note-changed", { detail: noteId }));
      onChangedRef.current();
      return t;
    } catch (e) {
      appRef.current.toast(errText(e), "error");
      return null;
    }
  }, [noteId, thought]);

  // W95 — note-level undo: committed text, form changes, relations, branch
  // and delete. Text inside a block stays CodeMirror's own history.
  const undoHistory = useRef(createUndoHistory()).current;
  const idAliasRef = useRef<Map<string, string>>(new Map());
  const liveId = useCallback((id: string) => resolveAlias(idAliasRef.current, id), []);
  const recordUndo = useCallback(
    (entry: UndoEntry) => {
      undoHistory.push(entry);
    },
    [undoHistory],
  );
  const runUndoStep = useCallback(
    async (dir: "undo" | "redo"): Promise<boolean> => {
      const pending = dir === "undo" ? undoHistory.peekUndo() : undoHistory.peekRedo();
      if (!pending) {
        appRef.current.toast(dir === "undo" ? "Nothing to undo" : "Nothing to redo", "info");
        return false;
      }
      try {
        const entry = await enqueueSave(() => (dir === "undo" ? undoHistory.undo() : undoHistory.redo()));
        await refresh();
        appRef.current.toast(`${dir === "undo" ? "Undone" : "Redone"} · ${entry?.label ?? pending.label}`, "info");
        return true;
      } catch (e) {
        appRef.current.toast(errText(e), "error");
        await refresh();
        return false;
      }
    },
    [enqueueSave, refresh, undoHistory],
  );

  // Initial load per note.
  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setError(null);
    editStateRef.current = null;
    setEdit(null);
    draftStateRef.current = null;
    setDraft(null);
    setSuggest(null);
    setSigilMenu(null);
    setSelRect(null);
    setMarkActive(EMPTY_MARK_ACTIVE);
    setFocusedId(null);
    stateCacheRef.current.clear();
    stableRowKeys.current.clear();
    autoKindRef.current.clear();
    cmViewRef.current = null;
    setLinkPicker(null);
    setLinkAnchor(null);
    setDragFlow(null);
    undoHistory.clear();
    idAliasRef.current.clear();
    (async () => {
      try {
        const [t, e] = await Promise.all([thought.tree(noteId), thought.embeds(noteId)]);
        if (cancelled) return;
        treeRef.current = t;
        setTree(t);
        setEmbeds(e);
        const nextFolded = new Set(t.folded);
        foldedRef.current = nextFolded;
        setFolded(nextFolded);
        if (!cancelled) {
          void thought
            .thoughtRefs(noteId)
            .then((r) => {
              if (!cancelled) setRefs(r);
            })
            .catch(() => undefined);
        }
        setLoaded(true);
      } catch (err) {
        if (!cancelled) setError(errText(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [noteId, thought]);

  // Resolve every wiki-link target in the tree so links show missing vs resolved.
  useEffect(() => {
    if (!tree) return;
    const targets = new Set<string>();
    walkTree(tree.roots, (n) => {
      for (const m of parseMarks(n.block.text)) {
        if (m.kind === "wikilink" && m.target) targets.add(m.target);
      }
    });
    if (!targets.size) {
      setResolved({});
      return;
    }
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(
        [...targets].map(async (tgt) => {
          try {
            return [tgt, (await thought.resolveReference(noteId, tgt)).status] as const;
          } catch {
            return [tgt, "note_not_found"] as const;
          }
        }),
      );
      if (!cancelled) setResolved(Object.fromEntries(entries));
    })();
    return () => {
      cancelled = true;
    };
  }, [tree, noteId, thought]);

  // Re-evaluate wikilink resolved styling inside the editing surface.
  useEffect(() => {
    cmViewRef.current?.dispatch({ effects: refreshPreview.of(null) });
  }, [resolved]);

  // ---- focus / scroll ---------------------------------------------------

  const focusBlock = useCallback((blockId: string) => {
    const t = treeRef.current;
    if (!t) return;
    const path = findPath(t.roots, blockId);
    if (!path) return;
    const hiddenAncestors = path.slice(0, -1).filter((n) => foldedRef.current.has(n.block.id));
    if (hiddenAncestors.length) {
      const next = new Set(foldedRef.current);
      for (const n of hiddenAncestors) {
        next.delete(n.block.id);
        void appRef.current.backend.thought.fold(noteIdRef.current, n.block.id, false).catch(() => {});
      }
      foldedRef.current = next;
      setFolded(next);
    }
    setFocusedId(blockId);
    setFlashId(blockId);
    window.setTimeout(() => setFlashId((f) => (f === blockId ? null : f)), 1400);
    requestAnimationFrame(() => {
      const el = rowRefs.current.get(blockId);
      if (el) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        el.focus({ preventScroll: true });
      }
    });
  }, []);
  const focusBlockRef = useRef(focusBlock);
  focusBlockRef.current = focusBlock;

  // W52 — visible block threads. Rust core (W43) attaches the inferred /
  // explicit links to every block; here they become margin chips, contrast
  // ghost poles and the one-tap confirm.
  const blockIndex = useMemo(() => {
    const map = new Map<string, ThoughtBlockView>();
    if (tree) walkTree(tree.roots, (n) => map.set(n.block.id, n.block));
    return map;
  }, [tree]);

  const opposeGhostOf = useCallback(
    (block: ThoughtBlockView): { id: string; text: string; inferred: boolean } | null => {
      for (const l of block.links ?? []) {
        if (l.from !== block.id || l.type !== "opposes") continue;
        const tgt = blockIndex.get(l.to);
        if (!tgt) continue;
        return { id: tgt.id, text: blockBody(tgt), inferred: l.origin === "inferred" };
      }
      return null;
    },
    [blockIndex],
  );

  const autoKindFor = useCallback(
    (menu: SigilState): BlockKind => {
      if (menu.target === "block" && menu.blockId) {
        const b = blockIndex.get(menu.blockId);
        return b ? inferKind(blockBody(b)) : "plain";
      }
      const d = draftStateRef.current;
      const cur = cmViewRef.current ? cmViewRef.current.state.doc.toString() : d?.text ?? "";
      return inferKind(cur);
    },
    [blockIndex],
  );

  // W75 — a block states its relation as a chip on its own line. The glyph
  // opens the picker anchored to that chip; the target name goes to the block.
  const openFlowPicker = useCallback((link: BlockLinkView, rect: DOMRect) => {
    setLinkAnchor({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    setLinkPicker(link.id);
  }, []);
  const closeFlowPicker = useCallback(() => {
    setLinkPicker(null);
    setLinkAnchor(null);
  }, []);

  // W49 — note-side flow connectors (W34 §4). One tap on a relation opens the
  // 5-kind picker; a drag from a block's lead creates a link whose kind is
  // inferred from the source sentence (`inferFlowKind`), never from a counter.
  const links = useMemo(() => {
    const seen = new Map<string, BlockLinkView>();
    if (tree) walkTree(tree.roots, (n) => {
      for (const l of n.block.links ?? []) seen.set(l.id, l);
    });
    return visibleBlockLinks([...seen.values()]);
  }, [tree]);

  const blockFace = useCallback(
    (id: string): { text: string; kind: BlockKind } | null => {
      const b = blockIndex.get(id);
      if (!b) return null;
      return { text: blockBody(b), kind: blockKind(b) };
    },
    [blockIndex],
  );

  const createFlowLink = useCallback(
    async (fromId: string, toId: string) => {
      if (fromId === toId) return;
      const src = blockFace(fromId);
      const dst = blockFace(toId);
      if (!src || !dst) return;
      const guess = inferFlowKind(src, dst);
      const confident = guess.confidence >= FLOW_CONFIDENCE_FLOOR;
      try {
        const api = appRef.current.backend;
        const nid = noteIdRef.current;
        const link = await api.setBlockLink(
          nid,
          fromId,
          toId,
          guess.kind,
          confident ? "explicit" : "inferred",
        );
        recordUndo({
          label: "Relation",
          undo: () => api.clearBlockLink(nid, liveId(fromId), guess.kind),
          redo: () => api.setBlockLink(nid, liveId(fromId), liveId(toId), guess.kind, confident ? "explicit" : "inferred"),
        });
        await refresh();
        if (!confident) {
          setLinkPicker(link.id);
          window.setTimeout(() => {
            const chip = document.querySelector(`.ts-shell.active [data-link-id="${link.id}"]`);
            if (chip) setLinkAnchor(chip.getBoundingClientRect());
          }, 60);
        }
        appRef.current.toast(`Connector · ${flowKindDef(guess.kind).verb}`, "ok");
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    },
    [blockFace, liveId, recordUndo, refresh],
  );
  createFlowLinkRef.current = (fromId, toId) => void createFlowLink(fromId, toId);

  const pickFlowKind = useCallback(
    async (link: BlockLinkView, kind: BlockLinkKind) => {
      const api = appRef.current.backend;
      const nid = noteIdRef.current;
      const from = liveId(link.from);
      const to = liveId(link.to);
      try {
        if (link.origin === "inferred" && kind === link.type) {
          await api.confirmBlockLink(nid, link.id);
          recordUndo({
            label: "Relation",
            undo: async () => {
              await api.clearBlockLink(nid, from, link.type);
              await api.setBlockLink(nid, from, to, link.type, "inferred");
            },
            redo: async () => {
              await api.clearBlockLink(nid, from, link.type);
              await api.setBlockLink(nid, from, to, link.type, "explicit");
            },
          });
          appRef.current.toast(`Confirmed · ${flowKindDef(kind).verb}`, "ok");
        } else if (link.origin === "explicit" && kind === link.type) {
          closeFlowPicker();
          return;
        } else {
          if (link.type !== kind) await api.clearBlockLink(nid, link.from, link.type);
          await api.setBlockLink(nid, link.from, link.to, kind, "explicit");
          recordUndo({
            label: "Relation",
            undo: async () => {
              await api.clearBlockLink(nid, from, kind);
              await api.setBlockLink(nid, from, to, link.type, link.origin);
            },
            redo: async () => {
              await api.clearBlockLink(nid, from, link.type);
              await api.setBlockLink(nid, from, to, kind, "explicit");
            },
          });
          appRef.current.toast(`Connector · ${flowKindDef(kind).verb}`, "ok");
        }
        closeFlowPicker();
        await refresh();
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    },
    [closeFlowPicker, liveId, recordUndo, refresh],
  );

  const removeFlowLink = useCallback(
    async (link: BlockLinkView) => {
      const api = appRef.current.backend;
      const nid = noteIdRef.current;
      try {
        await api.clearBlockLink(nid, link.from, link.type);
        recordUndo({
          label: "Relation",
          undo: () => api.setBlockLink(nid, liveId(link.from), liveId(link.to), link.type, link.origin),
          redo: () => api.clearBlockLink(nid, liveId(link.from), link.type),
        });
        closeFlowPicker();
        await refresh();
        appRef.current.toast("Connector removed", "ok");
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    },
    [closeFlowPicker, liveId, recordUndo, refresh],
  );

  // W95 — the line starts at the glyph the hand grabbed (the fold pill or the
  // node), follows the pointer, and locks onto the row it would connect to.
  const startConnect = useCallback((e: ReactPointerEvent<HTMLDivElement>, blockId: string) => {
    if (e.button !== 0) return;
    const t = e.target as HTMLElement;
    // The lead holds the fold button on blocks with children: a press there
    // still starts a connect when the pointer travels, and stays a fold when
    // it does not (a drag never lands its pointerup on the same button).
    if (t.closest("button") && !t.closest(".ts-fold")) return;
    // No text selection and no native row drag while a relation is drawn.
    e.preventDefault();
    const lead = e.currentTarget as HTMLElement;
    const glyph = (t.closest(".ts-fold") as HTMLElement | null) ?? (lead.firstElementChild as HTMLElement | null) ?? lead;
    const r = glyph.getBoundingClientRect();
    connectRef.current = {
      fromId: blockId,
      startX: e.clientX,
      startY: e.clientY,
      origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
      active: false,
    };
  }, []);

  const leadGlyphCenter = useCallback((blockId: string): { x: number; y: number } | null => {
    const row = rowRefs.current.get(blockId);
    if (!row) return null;
    const lead = row.querySelector(".ts-lead");
    if (!lead) return null;
    const glyph = (lead.querySelector(".ts-fold") ?? lead.firstElementChild ?? lead) as HTMLElement;
    const r = glyph.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, []);

  useEffect(() => {
    const targetRowAt = (x: number, y: number, fromId: string): string | null => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      const row = el?.closest("[data-block-id]") as HTMLElement | null;
      const id = row?.getAttribute("data-block-id");
      return id && id !== fromId ? id : null;
    };
    const onMove = (e: PointerEvent) => {
      const c = connectRef.current;
      if (!c) return;
      if (!c.active) {
        if (Math.hypot(e.clientX - c.startX, e.clientY - c.startY) < 6) return;
        c.active = true;
        document.body.classList.add("flow-connecting");
      }
      const targetId = targetRowAt(e.clientX, e.clientY, c.fromId);
      const snap = targetId ? leadGlyphCenter(targetId) : null;
      setDragFlow({ fromId: c.fromId, from: c.origin, x: snap?.x ?? e.clientX, y: snap?.y ?? e.clientY, targetId });
    };
    const finish = (e: PointerEvent) => {
      const c = connectRef.current;
      connectRef.current = null;
      if (!c || !c.active) return;
      document.body.classList.remove("flow-connecting");
      setDragFlow(null);
      const toId = targetRowAt(e.clientX, e.clientY, c.fromId);
      if (toId) createFlowLinkRef.current(c.fromId, toId);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [leadGlyphCenter]);

  useEffect(() => {
    if (!rowMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRowMenu(null);
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest(".ts-row-menu") || t.closest(".ts-more-btn"))) return;
      setRowMenu(null);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [rowMenu]);

  const wasActive = useRef(active);
  useEffect(() => {
    if (!active) {
      wasActive.current = false;
      return;
    }
    const became = !wasActive.current;
    wasActive.current = true;
    if (!became || !loaded) return;
    void (async () => {
      try {
        const [t, e] = await Promise.all([thought.tree(noteId), thought.embeds(noteId)]);
        treeRef.current = t;
        setTree(t);
        setEmbeds(e);
        const pending = consumeBlockFocus(noteId);
        if (pending) focusBlockRef.current(pending);
      } catch {
        /* keep what we have */
      }
    })();
  }, [active, loaded, noteId, thought]);

  // Pending focus from a cross-note link / embed open, applied after first load.
  useEffect(() => {
    if (!loaded || !tree) return;
    const pending = consumeBlockFocus(noteId);
    if (pending) {
      const id = window.setTimeout(() => focusBlockRef.current(pending), 60);
      return () => window.clearTimeout(id);
    }
  }, [loaded, tree, noteId]);

  // Sidebar Outline jumps to a block without opening a new note.
  useEffect(() => {
    const onJump = (e: Event) => {
      const detail = (e as CustomEvent<{ noteId?: string; blockId?: string }>).detail;
      if (!detail || detail.noteId !== noteId || !detail.blockId) return;
      focusBlockRef.current(detail.blockId);
    };
    window.addEventListener("aswattha:jump-block", onJump);
    return () => window.removeEventListener("aswattha:jump-block", onJump);
  }, [noteId]);

  useEffect(() => {
    if (!loaded) return;
    window.dispatchEvent(new CustomEvent("aswattha:active-block", { detail: { noteId, blockId: focusedId } }));
  }, [loaded, noteId, focusedId]);

  // W117 — a plugin command inserted text into this stream from the palette.
  useEffect(() => {
    const onInserted = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail !== noteId) return;
      void refresh();
    };
    window.addEventListener("aswattha:stream-inserted", onInserted);
    return () => window.removeEventListener("aswattha:stream-inserted", onInserted);
  }, [noteId, refresh]);


  // W64 — word-for-word guard: after a block is written, does it repeat a
  // source passage? The hint never blocks typing; one click turns the block
  // into a Quote with its source attached.
  const runGuard = useCallback(async (blockId: string, text: string) => {
    if (text.trim().split(/\s+/).filter(Boolean).length < 8) return;
    try {
      const match = await appRef.current.backend.quoteMatch(text);
      setGuardHints((prev) => {
        const next = { ...prev };
        if (match) next[blockId] = { match, text };
        else delete next[blockId];
        return next;
      });
    } catch {
      /* the guard is quiet when it cannot check */
    }
  }, []);

  const convertToQuote = useCallback(async (block: ThoughtBlockView, m: QuoteMatch) => {
    const source: SourceRef = {
      source_id: m.source_id,
      page: m.page ?? null,
      start_ms: m.start_ms ?? null,
      end_ms: m.end_ms ?? null,
      label: m.locator_label || null,
    };
    const isTranscript = m.block_id.startsWith("transcript:");
    try {
      await appRef.current.backend.quoteConvert(noteIdRef.current, block.id, {
        source,
        annotation: isTranscript ? null : { block_id: m.block_id, start: m.char_start, end: m.char_end },
      });
      setGuardHints((prev) => {
        const next = { ...prev };
        delete next[block.id];
        return next;
      });
      await refresh();
      appRef.current.toast(`Quoted from ${m.source_title}`, "ok");
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, [refresh]);

  // Embeds update live when a source note changes elsewhere in the app.
  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === noteId) return;
      void (async () => {
        try {
          const next = await thought.embeds(noteId);
          setEmbeds(next);
        } catch {
          /* best effort */
        }
      })();
    };
    window.addEventListener("aswattha:note-changed", onChange);
    return () => window.removeEventListener("aswattha:note-changed", onChange);
  }, [noteId, thought]);

  // ---- commit / start editing ------------------------------------------

  const commitEdit = useCallback(async (): Promise<string | null> => {
    const ed = editStateRef.current;
    if (!ed) return null;
    const view = cmViewRef.current;
    const liveText = view ? view.state.doc.toString() : ed.text;
    editStateRef.current = null;
    setEdit(null);
    setSuggest(null);
    setSelRect(null);
    setMarkActive(EMPTY_MARK_ACTIVE);
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    const raw = liveText.replace(/\s+$/, "");
    if (!raw.trim()) {
      try {
        await enqueueSave(async () => {
          await api.deleteBlock(nid, ed.blockId);
        });
        await refresh();
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
      return null;
    }
    const block = findBlock(treeRef.current, ed.blockId);
    const currentKind = block ? blockKind(block) : "plain";
    const parsed = parseSigil(raw);
    const inferred = inferKind(raw);
    let text = raw;
    let nextKind: BlockKind | null = null;
    let branchDepth = 0;
    if (parsed.kind === "branch" || parsed.kind === "branch_span") {
      if (parsed.body.trim()) {
        const prev = prevSiblingOf(treeRef.current, ed.blockId);
        if (prev) {
          text = parsed.body.trim();
          branchDepth = parsed.kind === "branch" ? 1 : 2;
          nextKind = parsed.kind;
        }
      }
    } else if (parsed.kind !== "plain" && parsed.kind !== "heading" && parsed.body.trim()) {
      text = parsed.body.trim();
      nextKind = parsed.kind;
    } else if (inferred !== "plain" && currentKind === "plain") {
      nextKind = inferred;
    } else if (inferred !== "plain" && autoKindRef.current.get(ed.blockId) === currentKind && inferred !== currentKind) {
      nextKind = inferred;
    } else if (inferred === "plain" && autoKindRef.current.get(ed.blockId) === currentKind && currentKind !== "plain") {
      nextKind = "plain";
    }
    const desired = nextKind ?? currentKind;
    if (text === ed.initial && !branchDepth && desired === currentKind) return ed.blockId;
    try {
      const steps: UndoStep[] = [];
      const blockId = ed.blockId;
      await enqueueSave(async () => {
        if (text !== ed.initial) {
          await api.editBlock(nid, blockId, text);
          steps.push({
            redo: () => api.editBlock(nid, liveId(blockId), text),
            undo: () => api.editBlock(nid, liveId(blockId), ed.initial),
          });
        }
        let indented = 0;
        for (let i = 0; i < branchDepth; i++) {
          try {
            await api.indentBlock(nid, blockId);
            indented++;
          } catch {
            break;
          }
        }
        for (let i = 0; i < indented; i++) {
          steps.push({
            redo: () => api.indentBlock(nid, liveId(blockId)),
            undo: () => api.outdentBlock(nid, liveId(blockId)),
          });
        }
        if (desired !== currentKind) {
          try {
            await api.setKind(nid, blockId, desired);
            if (inferred !== "plain" && desired === inferred) autoKindRef.current.set(blockId, desired);
            else autoKindRef.current.delete(blockId);
            steps.push({
              redo: () => api.setKind(nid, liveId(blockId), desired),
              undo: () => api.setKind(nid, liveId(blockId), currentKind),
            });
          } catch (e) {
            appRef.current.toast(errText(e), "info");
          }
        }
      });
      if (steps.length) {
        recordUndo({ label: "Edit", undo: runStepsBack(steps), redo: runStepsForward(steps) });
      }
      pasteUndoRef.current = null;
      await refresh();
      if (desired !== "quote" && text.trim().split(/\s+/).filter(Boolean).length >= 8) {
        void runGuard(ed.blockId, text);
      }
      return ed.blockId;
    } catch (e) {
      appRef.current.toast(errText(e), "error");
      await refresh();
      return null;
    }
  }, [enqueueSave, liveId, recordUndo, refresh, runGuard]);

  const commitDraft = useCallback(async (opts?: { asSibling?: boolean }): Promise<string | null> => {
    const d = draftStateRef.current;
    if (!d) return null;
    const view = cmViewRef.current;
    const liveText = view ? view.state.doc.toString() : d.text;
    draftStateRef.current = null;
    setDraft(null);
    setSuggest(null);
    setSelRect(null);
    setMarkActive(EMPTY_MARK_ACTIVE);
    const raw = liveText.replace(/\s+$/, "");
    if (!raw.trim()) return null;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    const parsed = parseSigil(raw);
    const inferred = inferKind(raw);
    let body = raw;
    let typedKind: BlockKind | null = null;
    if (parsed.kind === "branch" || parsed.kind === "branch_span") {
      if (parsed.body.trim()) {
        body = parsed.body.trim();
        typedKind = parsed.kind;
      }
    } else if (parsed.kind === "heading") {
      body = raw;
    } else if (parsed.kind !== "plain" && parsed.body.trim()) {
      body = parsed.body.trim();
      typedKind = parsed.kind;
    } else if (inferred !== "plain") {
      typedKind = inferred;
    }
    const isBranch = typedKind === "branch" || typedKind === "branch_span";
    const makeBlock = async (): Promise<ThoughtBlockView> => {
      let block: ThoughtBlockView;
      const anchor = d.anchorId ? liveId(d.anchorId) : null;
      if (d.mode === "root" || !anchor) {
        block = await api.insertBlock(nid, 0, body);
      } else if (d.mode === "child" && !opts?.asSibling) {
        block = await api.branchBlock(nid, anchor, body);
      } else if (isBranch) {
        block = await api.branchBlock(nid, anchor, body);
      } else {
        block = await api.branchBlock(nid, anchor, body);
        block = await api.outdentBlock(nid, block.id);
      }
      const createdKind = blockKind(block);
      let desired: BlockKind | null = typedKind && typedKind !== createdKind ? typedKind : null;
      if (desired && (desired === "branch" || desired === "branch_span") && !block.parent) desired = null;
      if (desired) {
        try {
          block = await api.setKind(nid, block.id, desired);
          if (inferred !== "plain" && desired === inferred) autoKindRef.current.set(block.id, desired);
        } catch (e) {
          appRef.current.toast(errText(e), "info");
        }
      }
      return block;
    };
    try {
      const created = await enqueueSave(makeBlock);
      let currentId = created.id;
      recordUndo({
        label: "New thought",
        undo: async () => {
          await api.deleteBlock(nid, currentId);
        },
        redo: async () => {
          const again = await makeBlock();
          idAliasRef.current.set(currentId, again.id);
          currentId = again.id;
        },
      });
      await refresh();
      if (blockKind(created) !== "quote" && body.trim().split(/\s+/).filter(Boolean).length >= 8) {
        void runGuard(created.id, body);
      }
      return created.id;
    } catch (e) {
      appRef.current.toast(errText(e), "error");
      await refresh();
      return null;
    }
  }, [enqueueSave, liveId, recordUndo, refresh, runGuard]);

  const startEdit = useCallback(async (block: ThoughtBlockView, opts?: { caret?: number }) => {
    await commitDraft();
    const cur = editStateRef.current;
    if (cur && cur.blockId === block.id) return;
    pasteUndoRef.current = null;
    await commitEdit();
    const text = block.text;
    const caret = opts?.caret ?? text.length;
    const st: EditState = { blockId: block.id, sessionKey: block.id, text, initial: text, selStart: caret, selEnd: caret };
    editStateRef.current = st;
    setEdit(st);
    setFocusedId(block.id);
    setSuggest(null);
    setSelRect(null);
    setMarkActive(EMPTY_MARK_ACTIVE);
  }, [commitDraft, commitEdit]);

  const openDraft = useCallback((mode: DraftState["mode"], anchorId: string | null) => {
    // Fire the commits (they clear edit/draft synchronously) and open the new
    // block in the same React batch: the branch row and caret appear at once.
    void commitEdit();
    void commitDraft();
    const key = `draft_${++draftSeq.current}`;
    const st: DraftState = { key, mode, anchorId, text: "", selStart: 0, selEnd: 0 };
    draftStateRef.current = st;
    setDraft(st);
    setSigilMenu(null);
    setSelRect(null);
    setMarkActive(EMPTY_MARK_ACTIVE);
    if (anchorId) setFocusedId(anchorId);
    if (mode === "child" && anchorId && foldedRef.current.has(anchorId)) {
      const next = new Set(foldedRef.current);
      next.delete(anchorId);
      foldedRef.current = next;
      setFolded(next);
      void appRef.current.backend.thought.fold(noteIdRef.current, anchorId, false).catch(() => {});
    }
  }, [commitEdit, commitDraft]);

  const cancelEdit = useCallback(() => {
    const ed = editStateRef.current;
    editStateRef.current = null;
    setEdit(null);
    setSuggest(null);
    setSelRect(null);
    setMarkActive(EMPTY_MARK_ACTIVE);
    if (ed) setFocusedId(ed.blockId);
  }, []);

  const discardDraft = useCallback(() => {
    const d = draftStateRef.current;
    draftStateRef.current = null;
    setDraft(null);
    setSuggest(null);
    setSigilMenu(null);
    setSelRect(null);
    setMarkActive(EMPTY_MARK_ACTIVE);
    if (d?.anchorId) setFocusedId(d.anchorId);
  }, []);

  // ---- autocomplete ------------------------------------------------------

  const detectSuggestAt = useCallback((view: EditorView, text: string, caret: number) => {
    const before = text.slice(0, caret);
    const m = /(!?)\[\[([^\[\]\n]*)$/.exec(before);
    if (!m) {
      suggestSeq.current++;
      setSuggest((prev) => (prev ? null : prev));
      return;
    }
    const mode = m[1] === "!" ? "embed" : "link";
    const query = m[2];
    const from = caret - m[0].length;
    const coords = view.coordsAtPos(caret);
    const rect = coords ? { left: coords.left, top: coords.top, bottom: coords.bottom } : { left: 120, top: 120, bottom: 140 };
    const seq = ++suggestSeq.current;
    void appRef.current.backend.thought
      .suggestLinks(query, 12)
      .then((items) => {
        if (suggestSeq.current !== seq) return;
        setSuggest({
          target: editStateRef.current ? "edit" : "draft",
          mode,
          from,
          to: caret,
          query,
          items,
          index: 0,
          rect,
        });
      })
      .catch(() => {
        if (suggestSeq.current === seq) setSuggest(null);
      });
  }, []);

  const canCreateFrom = useCallback((s: SuggestState): boolean => {
    const q = s.query.trim();
    return (
      s.mode === "link" &&
      q.length > 0 &&
      !q.includes("#") &&
      !s.items.some((i) => i.kind === "note" && i.target.toLowerCase() === q.toLowerCase())
    );
  }, []);

  const applySuggestion = useCallback((s: SuggestState, item: LinkSuggestion | null) => {
    const view = cmViewRef.current;
    if (!view) return;
    const raw = item ? item.target : s.query.trim();
    if (!raw) return;
    const insert = `${s.mode === "embed" ? "![[" : "[["}${raw}]]`;
    let from = s.from;
    let to = s.to;
    const doc = view.state.doc;
    if (doc.sliceString(to, Math.min(doc.length, to + 2)) === "]]") to += 2;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      scrollIntoView: true,
      userEvent: "input.complete",
    });
    setSuggest(null);
    suggestSeq.current++;
    view.focus();
  }, []);

  const pickActiveSuggestion = useCallback(() => {
    const s = suggestRef.current;
    if (!s) return;
    const total = s.items.length + (canCreateFrom(s) ? 1 : 0);
    if (total === 0) {
      setSuggest(null);
      return;
    }
    const idx = Math.max(0, Math.min(s.index, total - 1));
    applySuggestion(s, idx < s.items.length ? s.items[idx] : null);
  }, [applySuggestion, canCreateFrom]);

  const handleSuggestKey = useCallback(
    (key: string): boolean => {
      const s = suggestRef.current;
      if (!s) return false;
      const total = s.items.length + (canCreateFrom(s) ? 1 : 0);
      if (key === "ArrowDown") {
        setSuggest((cur) => (cur ? { ...cur, index: (cur.index + 1) % Math.max(1, total) } : cur));
        return true;
      }
      if (key === "ArrowUp") {
        setSuggest((cur) => (cur ? { ...cur, index: (cur.index - 1 + Math.max(1, total)) % Math.max(1, total) } : cur));
        return true;
      }
      if (key === "Enter") {
        pickActiveSuggestion();
        return true;
      }
      if (key === "Escape") {
        setSuggest(null);
        return true;
      }
      return false;
    },
    [canCreateFrom, pickActiveSuggestion],
  );

  // ---- live editing surface (CodeMirror 6) --------------------------------

  const updateSelectionFromView = useCallback((view: EditorView) => {
    const sel = view.state.selection.main;
    if (sel.empty) {
      setSelRect((prev) => (prev ? null : prev));
      setMarkActive((prev) => (prev === EMPTY_MARK_ACTIVE ? prev : EMPTY_MARK_ACTIVE));
      return;
    }
    const a = view.coordsAtPos(sel.from);
    const b = view.coordsAtPos(sel.to);
    if (!a || !b) {
      setSelRect(null);
      return;
    }
    const left = a.top === b.top ? (a.left + b.right) / 2 : a.left + 24;
    setSelRect((prev) => {
      const next = { left, top: a.top, bottom: Math.max(a.bottom, b.bottom), preferBelow: sel.head > sel.anchor };
      return prev && prev.left === next.left && prev.top === next.top && prev.bottom === next.bottom && prev.preferBelow === next.preferBelow ? prev : next;
    });
    setMarkActive(activeMarksAt(view.state.doc.toString(), sel.from, sel.to));
  }, []);

  const applyMarkToActive = useCallback((kind: MarkKind, color?: string | null) => {
    const view = cmViewRef.current;
    if (!view) return;
    const before = view.state.doc.toString();
    const sel = view.state.selection.main;
    const plan = planToggleMark(before, sel.from, sel.to, kind, color);
    if (!plan) return;
    view.dispatch({
      changes: plan.changes,
      selection: { anchor: plan.selStart, head: plan.selEnd },
      userEvent: "input.format",
      scrollIntoView: true,
    });
    const after = view.state.doc.toString();
    const ed = editStateRef.current;
    if (!ed) return;
    const blockId = ed.blockId;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    const startByte = utf16ToByte(before, sel.from);
    const endByte = utf16ToByte(before, sel.to);
    let wrapText: string | null = null;
    if (color !== "none" && sel.to > sel.from) {
      try {
        wrapText = applyMark(before, startByte, endByte, kind, color ?? null);
      } catch {
        wrapText = null;
      }
    }
    const useRpc = wrapText !== null && wrapText === after;
    void enqueueSave(async () => {
      try {
        let saved: ThoughtBlockView;
        if (useRpc) saved = await api.markBlock(nid, blockId, startByte, endByte, kind, color ?? null);
        else saved = await api.editBlock(nid, blockId, after);
        const cur = editStateRef.current;
        if (cur && cur.blockId === blockId) {
          const next = { ...cur, initial: saved.text };
          editStateRef.current = next;
          setEdit(next);
        }
        await refresh();
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    });
  }, [enqueueSave, refresh]);

  const applyLinkToActive = useCallback((url: string) => {
    const view = cmViewRef.current;
    if (!view) return;
    const value = url.trim();
    if (!value) return;
    const before = view.state.doc.toString();
    const sel = view.state.selection.main;
    if (sel.empty) return;
    let plan: MarkPlan | null;
    let rpcText: string | null = null;
    if (value.startsWith("[[") && value.endsWith("]]")) {
      plan = planApplyWikilink(before, sel.from, sel.to, value.slice(2, -2));
    } else {
      plan = planApplyLink(before, sel.from, sel.to, value);
      try {
        rpcText = applyLink(before, utf16ToByte(before, sel.from), utf16ToByte(before, sel.to), value);
      } catch {
        rpcText = null;
      }
    }
    if (!plan) return;
    view.dispatch({
      changes: plan.changes,
      selection: { anchor: plan.selStart, head: plan.selEnd },
      userEvent: "input.format",
      scrollIntoView: true,
    });
    const after = view.state.doc.toString();
    const ed = editStateRef.current;
    if (!ed) return;
    const blockId = ed.blockId;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    const startByte = utf16ToByte(before, sel.from);
    const endByte = utf16ToByte(before, sel.to);
    const useRpc = rpcText !== null && rpcText === after;
    void enqueueSave(async () => {
      try {
        let saved: ThoughtBlockView;
        if (useRpc) saved = await api.markLink(nid, blockId, startByte, endByte, value);
        else saved = await api.editBlock(nid, blockId, after);
        const cur = editStateRef.current;
        if (cur && cur.blockId === blockId) {
          const next = { ...cur, initial: saved.text };
          editStateRef.current = next;
          setEdit(next);
        }
        await refresh();
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    });
  }, [enqueueSave, refresh]);

  const clearActiveMarks = useCallback(() => {
    const view = cmViewRef.current;
    if (!view) return;
    const before = view.state.doc.toString();
    const sel = view.state.selection.main;
    const plan = planClearMarks(before, sel.from, sel.to);
    if (!plan) return;
    view.dispatch({
      changes: plan.changes,
      selection: { anchor: plan.selStart, head: plan.selEnd },
      userEvent: "input.format",
      scrollIntoView: true,
    });
    const after = view.state.doc.toString();
    const ed = editStateRef.current;
    if (!ed) return;
    const blockId = ed.blockId;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    void enqueueSave(async () => {
      try {
        const saved = await api.editBlock(nid, blockId, after);
        const cur = editStateRef.current;
        if (cur && cur.blockId === blockId) {
          const next = { ...cur, initial: saved.text };
          editStateRef.current = next;
          setEdit(next);
        }
        await refresh();
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    });
  }, [enqueueSave, refresh]);

  const persistHistoryEdit = useCallback((blockId: string, text: string) => {
    if (!text.trim()) return;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    void enqueueSave(async () => {
      try {
        const saved = await api.editBlock(nid, blockId, text);
        const cur = editStateRef.current;
        if (cur && cur.blockId === blockId) {
          const next = { ...cur, initial: saved.text };
          editStateRef.current = next;
          setEdit(next);
        }
        await refresh();
      } catch {
        /* the next commit retries */
      }
    });
  }, [enqueueSave, refresh]);

  useEffect(() => {
    const onHighlight = () => {
      if (editStateRef.current) applyMarkToActive("highlight", "amber");
    };
    window.addEventListener("aswattha:highlight-amber", onHighlight);
    return () => window.removeEventListener("aswattha:highlight-amber", onHighlight);
  }, [applyMarkToActive]);

  // ---- block operations --------------------------------------------------

  const toggleFold = useCallback(async (blockId: string) => {
    const next = new Set(foldedRef.current);
    const willFold = !next.has(blockId);
    if (willFold) next.add(blockId);
    else next.delete(blockId);
    foldedRef.current = next;
    setFolded(next);
    try {
      await appRef.current.backend.thought.fold(noteIdRef.current, blockId, willFold);
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, []);

  const copyAnchor = useCallback(async (blockId: string) => {
    const title = treeRef.current?.title ?? "";
    const anchor = `[[${title}#^${blockId}]]`;
    let ok = false;
    try {
      await navigator.clipboard.writeText(anchor);
      ok = true;
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = anchor;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    setCopiedId(blockId);
    window.setTimeout(() => setCopiedId((c) => (c === blockId ? null : c)), 1500);
    appRef.current.toast(ok ? `Link copied · ${anchor}` : `Link: ${anchor}`, ok ? "ok" : "info");
  }, []);

  const openNoteBlock = useCallback((targetNoteId: string, blockId?: string | null) => {
    if (targetNoteId === noteIdRef.current) {
      if (blockId) focusBlockRef.current(blockId);
      return;
    }
    requestBlockFocus(targetNoteId, blockId ?? null);
    appRef.current.openNote(targetNoteId);
  }, []);

  const openUrl = useCallback((url: string) => {
    if (!url) return;
    if (url.startsWith("#")) {
      focusBlockRef.current(url.slice(1));
      return;
    }
    void openExternal(url).then((opened) => {
      if (!opened) appRef.current.toast(url, "info");
    });
  }, []);

  const openWiki = useCallback(async (target: string, fromNoteId?: string) => {
    const from = fromNoteId ?? noteIdRef.current;
    try {
      const res = await appRef.current.backend.thought.resolveReference(from, target);
      if (res.status === "resolved" && res.note_id) {
        const targetBlock = res.block_id ?? res.block_ids[0] ?? null;
        if (res.note_id === noteIdRef.current) {
          if (targetBlock) focusBlockRef.current(targetBlock);
        } else {
          requestBlockFocus(res.note_id, targetBlock);
          appRef.current.openNote(res.note_id);
        }
        return;
      }
      if (res.status === "note_not_found") {
        const title = target.split("#")[0].trim();
        if (!title) {
          appRef.current.toast("That note no longer exists", "error");
          return;
        }
        const created = await appRef.current.newNote({ title });
        if (created) appRef.current.toast(`Created “${title}”`, "ok");
        return;
      }
      appRef.current.toast(`That note no longer exists · ${target}`, "error");
      if (res.note_id && res.note_id !== noteIdRef.current) {
        requestBlockFocus(res.note_id, null);
        appRef.current.openNote(res.note_id);
      }
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, []);

  const branchFromBlock = useCallback(async (block: ThoughtBlockView) => {
    await openDraft("child", block.id);
  }, [openDraft]);

  // W98 — the way back out of a sub-branch: a new note at the parent's level,
  // beside the parent, with the child left exactly where it is.
  const branchFromParent = useCallback(async (block: ThoughtBlockView) => {
    const target = parentBranchTarget(treeRef.current?.roots ?? [], block.id);
    if (!target) return;
    await openDraft("sibling", target.anchorId);
  }, [openDraft]);

  const indentFromBlock = useCallback(async (block: ThoughtBlockView) => {
    await commitEdit();
    await commitDraft();
    const api = appRef.current.backend.thought;
    const nid = noteIdRef.current;
    try {
      await api.indentBlock(nid, block.id);
      recordUndo({
        label: "Indent",
        undo: () => api.outdentBlock(nid, liveId(block.id)),
        redo: () => api.indentBlock(nid, liveId(block.id)),
      });
      await refresh();
      setFocusedId(block.id);
    } catch (e) {
      appRef.current.toast(errText(e), "info");
    }
  }, [commitDraft, commitEdit, liveId, recordUndo, refresh]);

  const outdentFromBlock = useCallback(async (block: ThoughtBlockView) => {
    await commitEdit();
    await commitDraft();
    const api = appRef.current.backend.thought;
    const nid = noteIdRef.current;
    try {
      await api.outdentBlock(nid, block.id);
      recordUndo({
        label: "Outdent",
        undo: () => api.indentBlock(nid, liveId(block.id)),
        redo: () => api.outdentBlock(nid, liveId(block.id)),
      });
      await refresh();
      setFocusedId(block.id);
    } catch (e) {
      appRef.current.toast(errText(e), "info");
    }
  }, [commitDraft, commitEdit, liveId, recordUndo, refresh]);

  const splitSentencesOfBlock = useCallback(async (block: ThoughtBlockView) => {
    await commitEdit();
    await commitDraft();
    try {
      const views = await appRef.current.backend.thought.splitSentences(noteIdRef.current, block.id);
      await refresh();
      if (views.length > 1) appRef.current.toast(`Split into ${views.length} sentence notes`, "ok");
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, [commitDraft, commitEdit, refresh]);

  const deleteBlock = useCallback(async (block: ThoughtBlockView) => {
    const ed = editStateRef.current;
    if (ed && ed.blockId === block.id) {
      editStateRef.current = null;
      setEdit(null);
      setSuggest(null);
      setSelRect(null);
    }
    const d = draftStateRef.current;
    if (d && d.anchorId === block.id) {
      draftStateRef.current = null;
      setDraft(null);
    }
    try {
      const api = appRef.current.backend.thought;
      const nid = noteIdRef.current;
      await api.deleteBlock(nid, block.id);
      recordUndo({
        label: "Delete",
        undo: () => api.restoreBlock(nid, liveId(block.id)),
        redo: () => api.deleteBlock(nid, liveId(block.id)),
      });
      await refresh();
      appRef.current.toast("Note deleted · children moved up", "info", {
        label: "Undo",
        run: () => void runUndoStep("undo"),
      });
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, [liveId, recordUndo, refresh, runUndoStep]);

  const openSigilMenuForBlock = useCallback(async (block: ThoughtBlockView, ev?: { currentTarget?: EventTarget | null }) => {
    await commitEdit();
    const el = ev?.currentTarget instanceof HTMLElement ? ev.currentTarget : null;
    const rect = el?.getBoundingClientRect();
    const fresh = findBlock(treeRef.current, block.id) ?? block;
    setSigilMenu({
      target: "block",
      blockId: block.id,
      x: rect ? rect.left : 180,
      y: rect ? rect.bottom + 6 : 180,
      current: blockKind(fresh),
    });
  }, [commitEdit]);

  const openSigilMenuForDraft = useCallback(() => {
    const d = draftStateRef.current;
    const el = cmViewRef.current?.dom ?? null;
    if (!d || !el) return;
    const rect = el.getBoundingClientRect();
    const view = cmViewRef.current;
    const cur = view ? view.state.doc.toString() : d.text;
    setSigilMenu({
      target: "draft",
      x: rect.left,
      y: rect.bottom + 6,
      current: parseSigil(cur).kind,
    });
  }, []);

  const pickSigil = useCallback(async (kind: BlockKind) => {
    const menu = sigilRef.current;
    if (!menu) return;
    setSigilMenu(null);
    if (menu.target === "draft") {
      const d = draftStateRef.current;
      if (!d) return;
      const view = cmViewRef.current;
      const curText = view ? view.state.doc.toString() : d.text;
      const nextText = applySigil(curText, kind);
      if (view) {
        view.dispatch({
          changes: { from: 0, to: curText.length, insert: nextText },
          selection: { anchor: nextText.length },
          scrollIntoView: true,
        });
        view.focus();
      }
      const next: DraftState = { ...d, text: nextText, selStart: nextText.length, selEnd: nextText.length };
      draftStateRef.current = next;
      setDraft(next);
      return;
    }
    const blockId = menu.blockId;
    if (!blockId) return;
    const block = findBlock(treeRef.current, blockId);
    if (!block) return;
    const currentKind = blockKind(block);
    if (kind === currentKind) return;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    try {
      let indented = false;
      if (kind === "branch" || kind === "branch_span") {
        if (!block.parent) {
          const prev = prevSiblingOf(treeRef.current, blockId);
          if (!prev) {
            appRef.current.toast("A branch needs a previous note to branch from", "info");
            return;
          }
          await api.indentBlock(nid, blockId);
          indented = true;
        }
      }
      await api.setKind(nid, blockId, kind);
      const steps: UndoStep[] = [];
      if (indented) {
        steps.push({
          redo: () => api.indentBlock(nid, liveId(blockId)),
          undo: () => api.outdentBlock(nid, liveId(blockId)),
        });
      }
      steps.push({
        redo: () => api.setKind(nid, liveId(blockId), kind),
        undo: () => api.setKind(nid, liveId(blockId), currentKind),
      });
      recordUndo({ label: "Form", undo: runStepsBack(steps), redo: runStepsForward(steps) });
      await refresh();
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, [liveId, recordUndo, refresh]);

  // ---- CodeMirror handlers -------------------------------------------------

  const splitEditAt = useCallback((ed: EditState, text: string, pos: number) => {
    const left = text.slice(0, pos).trimEnd();
    const right = text.slice(pos).trimStart();
    if (!left.trim() || !right.trim()) return;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    const blockId = ed.blockId;
    const block = findBlock(treeRef.current, blockId);
    const tempId = `blk_tmp_${++splitSeq.current}`;
    if (block && treeRef.current) {
      const kind = blockKind(block);
      const newBlock: ThoughtBlockView = {
        ...block,
        id: tempId,
        text: right,
        kind: kind === "heading" ? "plain" : kind,
        step: kind === "heading" ? null : block.step ?? null,
        parent: block.parent ?? null,
      };
      const insertAfter = (nodes: BlockTreeNode[]): BlockTreeNode[] => {
        const out: BlockTreeNode[] = [];
        for (const n of nodes) {
          if (n.block.id === blockId) {
            out.push({ ...n, block: { ...n.block, text: left } });
            out.push({ block: newBlock, folded: false, children: [] });
          } else {
            out.push({ ...n, children: insertAfter(n.children) });
          }
        }
        return out;
      };
      const nextTree: BlockTreeView = { ...treeRef.current, roots: insertAfter(treeRef.current.roots) };
      treeRef.current = nextTree;
      setTree(nextTree);
    }
    stableRowKeys.current.set(tempId, tempId);
    const nextEdit: EditState = { blockId: tempId, sessionKey: tempId, text: right, initial: right, selStart: 0, selEnd: 0 };
    editStateRef.current = nextEdit;
    setEdit(nextEdit);
    setSuggest(null);
    setSelRect(null);
    setMarkActive(EMPTY_MARK_ACTIVE);
    const beforeText = block ? block.text : ed.initial;
    const charIndex = utf16ToChar(text, pos);
    let secondId = "";
    void enqueueSave(async () => {
      try {
        await api.editBlock(nid, blockId, text);
        const [, second] = await api.splitBlock(nid, blockId, charIndex);
        secondId = second.id;
        stableRowKeys.current.set(second.id, tempId);
        const cur = editStateRef.current;
        if (cur && cur.blockId === tempId) {
          const updated = { ...cur, blockId: second.id };
          editStateRef.current = updated;
          setEdit(updated);
        }
        recordUndo({
          label: "Split",
          undo: async () => {
            await api.deleteBlock(nid, liveId(secondId));
            await api.editBlock(nid, liveId(blockId), beforeText);
          },
          redo: async () => {
            await api.editBlock(nid, liveId(blockId), text);
            const [, again] = await api.splitBlock(nid, liveId(blockId), charIndex);
            idAliasRef.current.set(secondId, again.id);
            secondId = again.id;
          },
        });
        await refresh();
      } catch (e) {
        appRef.current.toast(errText(e), "error");
        if (editStateRef.current?.blockId === tempId) {
          editStateRef.current = null;
          setEdit(null);
        }
        await refresh();
      }
    });
  }, [enqueueSave, liveId, recordUndo, refresh]);

  // ---- W89: smart paste ----------------------------------------------------

  const revertPasteTo = useCallback(
    async (mode: "undo" | "blob") => {
      const rec = pasteUndoRef.current;
      if (!rec) return;
      pasteUndoRef.current = null;
      try {
        await enqueueSave(() => revertPaste(appRef.current.backend.thought, rec.receipt, mode));
        await refresh();
        if (mode === "undo" && rec.receipt.fresh) {
          if (rec.draft) openDraft(rec.draft.mode, rec.draft.anchorId);
        } else if (rec.receipt.blockId) {
          const block = findBlock(treeRef.current, rec.receipt.blockId);
          if (block && mode === "undo") {
            void startEdit(block, { caret: rec.caret });
          } else {
            focusBlockRef.current(rec.receipt.blockId);
          }
        } else if (rec.draft) {
          openDraft(rec.draft.mode, rec.draft.anchorId);
        }
        appRef.current.toast(mode === "undo" ? "Paste undone" : "Kept as one note", "info");
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    },
    [enqueueSave, openDraft, refresh, startEdit],
  );

  const runSmartPaste = useCallback(
    async (rawText: string, plan: PastePlan, view: EditorView) => {
      const docText = view.state.doc.toString();
      const sel = view.state.selection.main;
      const ed = editStateRef.current;
      const d = draftStateRef.current;
      if (!ed && !d) return;
      const head = docText.slice(0, sel.from);
      const tail = docText.slice(sel.to);
      let place: PastePlacement;
      let draftInfo: { mode: DraftState["mode"]; anchorId: string | null } | null = null;
      if (ed) {
        const block = findBlock(treeRef.current, ed.blockId);
        const path = treeRef.current ? findPath(treeRef.current.roots, ed.blockId) : null;
        const node = path ? path[path.length - 1] : null;
        const kind = block ? blockKind(block) : "plain";
        const nested = !!node && (node.children.length > 0 || kind === "branch" || kind === "branch_span");
        place = {
          mode: "edit",
          blockId: ed.blockId,
          head,
          tail,
          nested,
          beforeText: ed.initial,
          beforeKind: kind,
          blob: head + rawText + tail,
        };
        // The old text must not be written back over the split.
        editStateRef.current = null;
        setEdit(null);
        setSuggest(null);
        setSelRect(null);
        setMarkActive(EMPTY_MARK_ACTIVE);
      } else if (d) {
        place = { mode: d.mode, blockId: d.anchorId, blob: rawText };
        draftInfo = { mode: d.mode, anchorId: d.anchorId };
        draftStateRef.current = null;
        setDraft(null);
        setSuggest(null);
        setSigilMenu(null);
        setSelRect(null);
        setMarkActive(EMPTY_MARK_ACTIVE);
      } else return;

      const nid = noteIdRef.current;
      try {
        const receipt = await enqueueSave(() => applyPastePlan(appRef.current.backend.thought, nid, plan, place));
        pasteUndoRef.current = { receipt, draft: draftInfo, caret: sel.from };
        await refresh();
        const count = receipt.created.length + (place.mode === "edit" ? 1 : 0);
        if (plan.shape === "quote") {
          appRef.current.toast("Quoted — in your own words below", "ok", {
            label: "Undo",
            run: () => void revertPasteTo("undo"),
          });
        } else {
          appRef.current.toast(`Pasted as ${count} note${count === 1 ? "" : "s"}`, "ok", {
            label: "Paste as one note",
            run: () => void revertPasteTo("blob"),
          });
        }
      } catch (e) {
        appRef.current.toast(errText(e), "error");
        await refresh();
      }
    },
    [enqueueSave, refresh, revertPasteTo],
  );

  const onCmPaste = (text: string, view: EditorView): boolean => {
    const plan = planPaste(text);
    if (!plan.splits) return false;
    if (!editStateRef.current && !draftStateRef.current) return false;
    void runSmartPaste(text, plan, view);
    return true;
  };

  const onCmUndoPaste = (): boolean => {
    if (!pasteUndoRef.current) return false;
    void revertPasteTo("undo");
    return true;
  };

  const onCmUpdate = (u: ViewUpdate) => {
    const view = u.view;
    const text = u.state.doc.toString();
    const sel = u.state.selection.main;
    if (u.docChanged) {
      const ed = editStateRef.current;
      if (ed) {
        const next = { ...ed, text, selStart: sel.from, selEnd: sel.to };
        editStateRef.current = next;
        setEdit(next);
      }
      const d = draftStateRef.current;
      if (d) {
        const next = { ...d, text, selStart: sel.from, selEnd: sel.to };
        draftStateRef.current = next;
        setDraft(next);
      }
      const isHistory = u.transactions.some((tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo"));
      if (isHistory && editStateRef.current) persistHistoryEdit(editStateRef.current.blockId, text);
    } else if (u.selectionSet) {
      const ed = editStateRef.current;
      if (ed && (ed.selStart !== sel.from || ed.selEnd !== sel.to)) {
        const next = { ...ed, selStart: sel.from, selEnd: sel.to };
        editStateRef.current = next;
        setEdit(next);
      }
      const d = draftStateRef.current;
      if (d && (d.selStart !== sel.from || d.selEnd !== sel.to)) {
        const next = { ...d, selStart: sel.from, selEnd: sel.to };
        draftStateRef.current = next;
        setDraft(next);
      }
    }
    if (u.docChanged || u.selectionSet) {
      if (view.hasFocus) detectSuggestAt(view, text, sel.from);
      if (editStateRef.current) updateSelectionFromView(view);
    }
    if (u.focusChanged) {
      if (view.hasFocus) {
        if (editStateRef.current) updateSelectionFromView(view);
      } else if (!isInsidePopover(document.activeElement)) {
        if (editStateRef.current) void commitEdit();
        else if (draftStateRef.current) void commitDraft();
      }
    }
  };

  const onCmEnter = () => {
    if (handleSuggestKey("Enter")) return;
    const ed = editStateRef.current;
    const view = cmViewRef.current;
    if (ed && view) {
      const sel = view.state.selection.main;
      if (!sel.empty) {
        void commitEdit();
        return;
      }
      const text = view.state.doc.toString();
      const before = text.slice(0, sel.from);
      const after = text.slice(sel.from);
      if (before.trim() && after.trim()) {
        splitEditAt(ed, text, sel.from);
        return;
      }
      openDraft("sibling", ed.blockId);
      return;
    }
    const d = draftStateRef.current;
    if (!d) return;
    const dtext = view ? view.state.doc.toString() : d.text;
    if (!dtext.trim()) {
      openSigilMenuForDraft();
      return;
    }
    void (async () => {
      const created = await commitDraft();
      if (created) openDraft("sibling", created);
    })();
  };

  // W52/W75 — Tab is ONLY branch: no kind menu, no suggestion accept. From
  // any block, at any depth: a block being edited branches under itself, a
  // draft with words commits then branches under itself, and an empty new row
  // becomes a child of the block it follows. (`Shift`+Tab outdents.)
  const onCmTab = () => {
    if (suggestRef.current) setSuggest(null);
    const ed = editStateRef.current;
    const d = draftStateRef.current;
    const view = cmViewRef.current;
    const action = tabBranchAction({
      editBlockId: ed?.blockId ?? null,
      draft: d ? { key: d.key, mode: d.mode, anchorId: d.anchorId, text: d.text } : null,
      draftText: d ? (view ? view.state.doc.toString() : d.text) : "",
    });
    if (action.kind === "child-of-edit") {
      openDraft("child", action.anchorId);
      return;
    }
    if (action.kind === "commit-and-child") {
      void (async () => {
        const created = await commitDraft();
        if (created) openDraft("child", created);
      })();
      return;
    }
    if (action.kind === "indent-empty-draft" && d) {
      const next = { ...d, mode: "child" as const };
      draftStateRef.current = next;
      setDraft(next);
      setFocusedId(action.anchorId);
    }
  };

  const onCmShiftTab = () => {
    const ed = editStateRef.current;
    const d = draftStateRef.current;
    const view = cmViewRef.current;
    const sel = view ? view.state.selection.main : null;
    const action = shiftTabAction({
      editBlockId: ed?.blockId ?? null,
      editDepth: ed ? depthOf(treeRef.current, ed.blockId) : 0,
      caretAtStart: sel ? sel.empty && sel.from === 0 : false,
      draft: d ? { mode: d.mode, anchorId: d.anchorId, text: d.text } : null,
      draftText: d ? (view ? view.state.doc.toString() : d.text) : "",
      draftAnchorParentId: d?.anchorId ? (parentOf(treeRef.current, d.anchorId)?.id ?? null) : null,
    });
    if (action.kind === "branch-from-parent") {
      const block = findBlock(treeRef.current, action.blockId);
      if (block) void branchFromParent(block);
      return;
    }
    if (action.kind === "outdent") {
      const block = findBlock(treeRef.current, action.blockId);
      void (async () => {
        await commitEdit();
        if (!block) return;
        try {
          const api = appRef.current.backend.thought;
          const nid = noteIdRef.current;
          await enqueueSave(() => api.outdentBlock(nid, block.id));
          recordUndo({
            label: "Outdent",
            undo: () => api.indentBlock(nid, liveId(block.id)),
            redo: () => api.outdentBlock(nid, liveId(block.id)),
          });
          await refresh();
          setFocusedId(block.id);
        } catch (e) {
          appRef.current.toast(errText(e), "info");
        }
      })();
      return;
    }
    if (action.kind === "commit-as-sibling") {
      void commitDraft({ asSibling: true });
      return;
    }
    if (action.kind === "reanchor" && d) {
      const next: DraftState = { ...d, mode: action.mode, anchorId: action.anchorId };
      draftStateRef.current = next;
      setDraft(next);
      setFocusedId(action.anchorId);
      return;
    }
    if (action.kind === "discard") discardDraft();
  };

  const onCmEscape = () => {
    if (handleSuggestKey("Escape")) return true;
    if (sigilRef.current) {
      setSigilMenu(null);
      return true;
    }
    if (selRect) {
      setSelRect(null);
      return true;
    }
    if (editStateRef.current) {
      cancelEdit();
      return true;
    }
    if (draftStateRef.current) {
      discardDraft();
      return true;
    }
    return false;
  };

  const onCmArrow = (dir: 1 | -1) => handleSuggestKey(dir > 0 ? "ArrowDown" : "ArrowUp");

  const onCmLink = () => {
    const view = cmViewRef.current;
    if (!view) return;
    if (view.state.selection.main.empty) return;
    setSuggest(null);
    updateSelectionFromView(view);
    setLinkSignal((v) => v + 1);
  };

  const cmIsResolved = (target: string): boolean => {
    const map = resolvedRef.current;
    if (map[target] !== undefined) return map[target] === "resolved";
    for (const [k, v] of Object.entries(map)) {
      if (k.split("#")[0].trim() === target) return v === "resolved";
    }
    return true;
  };

  cmHandlersRef.current = {
    onUpdate: onCmUpdate,
    onEnter: onCmEnter,
    onTab: onCmTab,
    onShiftTab: onCmShiftTab,
    onEscape: onCmEscape,
    onArrow: onCmArrow,
    onLink: onCmLink,
    applyMark: (kind, color) => applyMarkToActive(kind, color ?? null),
    isResolved: cmIsResolved,
    openWiki: (target) => {
      void openWiki(target);
    },
    onPaste: onCmPaste,
    onUndoPaste: onCmUndoPaste,
    appUndo: () => {
      void (async () => {
        if (editStateRef.current) await commitEdit();
        else if (draftStateRef.current) await commitDraft();
        await runUndoStep("undo");
      })();
    },
    appRedo: () => {
      void (async () => {
        if (editStateRef.current) await commitEdit();
        else if (draftStateRef.current) await commitDraft();
        await runUndoStep("redo");
      })();
    },
  };

  // W95 — undo / redo across the whole stream: Ctrl+Z steps back, Ctrl+Y and
  // Ctrl+Shift+Z step forward. Inside a block CodeMirror's own history answers
  // first (its keymap binds these); anywhere else — a focused row, a picker, a
  // panel — the note-level history answers, and the browser never sees the key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return;
      const key = e.key.toLowerCase();
      const redo = (key === "y" && !e.shiftKey) || (key === "z" && e.shiftKey);
      const undo = key === "z" && !e.shiftKey;
      if (!undo && !redo) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest(".ts-cm") || t.closest("input, textarea, [contenteditable='true']"))) return;
      e.preventDefault();
      e.stopPropagation();
      if (undo && pasteUndoRef.current) {
        void revertPasteTo("undo");
        return;
      }
      void runUndoStep(redo ? "redo" : "undo");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [revertPasteTo, runUndoStep]);

  const onRowKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>, block: ThoughtBlockView) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void startEdit(block);
      return;
    }
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      void openDraft("child", block.id);
      return;
    }
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      void outdentFromBlock(block);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const list = visibleBlocks(treeRef.current, foldedRef.current);
      const idx = list.findIndex((b) => b.id === block.id);
      const next = list[idx + (e.key === "ArrowDown" ? 1 : -1)];
      if (next) focusBlockRef.current(next.id);
      return;
    }
    if (e.key === " ") {
      e.preventDefault();
      void startEdit(block);
    }
  };

  // ---- derived render data ----------------------------------------------

  const historyEntries = useMemo(() => historyEntriesOf(history), [history]);
  const activePath = useMemo(
    () => (tree && focusedId ? findPath(tree.roots, focusedId) ?? [] : []),
    [tree, focusedId],
  );
  const stats = useMemo(() => {
    let branches = 0;
    if (tree) {
      walkTree(tree.roots, (n) => {
        if (n.block.parent) branches++;
      });
    }
    const blocks = tree ? visibleBlocks(tree, folded).length : 0;
    return { blocks, branches };
  }, [tree, folded]);

  useEffect(() => {
    if (!loaded) return;
    window.dispatchEvent(new CustomEvent("aswattha:stream-stats", { detail: { noteId, ...stats } }));
  }, [loaded, noteId, stats]);

  const chainIds = useMemo(() => {
    const out = new Set<string>();
    if (!focusMode || !tree) return out;
    const active = focusedId ?? visibleBlocks(tree, folded)[0]?.id ?? null;
    if (!active) return out;
    const path = findPath(tree.roots, active);
    if (!path) return out;
    for (const n of path) out.add(n.block.id);
    const addDesc = (node: BlockTreeNode) => {
      for (const c of node.children) {
        out.add(c.block.id);
        addDesc(c);
      }
    };
    addDesc(path[path.length - 1]);
    return out;
  }, [focusMode, tree, focusedId, folded]);

  const findEmbedFor = useCallback((hostBlockId: string, raw: string): EmbedView | null => {
    const inner = raw.startsWith("![[") && raw.endsWith("]]") ? raw.slice(3, -2).trim() : raw;
    return embeds.find((e) => e.host_block_id === hostBlockId && (e.raw === raw || e.reference.raw === inner)) ?? null;
  }, [embeds]);

  const renderEmbedFor = useCallback((hostBlockId: string, raw: string): ReactNode => {
    const embed = findEmbedFor(hostBlockId, raw);
    if (!embed) return <span className="ts-embed-pending">{raw}</span>;
    return (
      <EmbedCard
        embed={embed}
        onOpen={openNoteBlock}
        onWikiClick={(t, from) => void openWiki(t, from)}
        onLinkClick={openUrl}
      />
    );
  }, [findEmbedFor, openNoteBlock, openWiki, openUrl]);

  const renderDisplay = (block: ThoughtBlockView, kind: BlockKind, body: string) => {
    const raw = block.text;
    const marks = parseMarks(raw);
    const embedMarks = marks.filter((m) => m.kind === "embed");
    if (embedMarks.length > 0) {
      let outside = "";
      let last = 0;
      for (const m of embedMarks) {
        const rs = byteToUtf16(raw, m.raw_start);
        const re = byteToUtf16(raw, m.raw_end);
        outside += raw.slice(last, rs);
        last = re;
      }
      outside += raw.slice(last);
      if (!outside.trim()) {
        return (
          <div className="ts-embeds">
            {embedMarks.map((m, i) => {
              const rs = byteToUtf16(raw, m.raw_start);
              const re = byteToUtf16(raw, m.raw_end);
              return <Fragment key={`${m.raw_start}-${i}`}>{renderEmbedFor(block.id, raw.slice(rs, re))}</Fragment>;
            })}
          </div>
        );
      }
    }
    const ctx: InlineCtx = {
      resolved,
      onWikiClick: (t) => void openWiki(t),
      onLinkClick: openUrl,
      onEmbed: (rawEmbed) => renderEmbedFor(block.id, rawEmbed),
      lexicon: lx.matcher,
      onLexiconWord: lx.openWord,
    };
    const trimmedBody = body.trim();
    if (kind === "plain" && trimmedBody.startsWith(">")) {
      const quoteMatch = /^>\s?([\s\S]*)$/.exec(trimmedBody);
      if (quoteMatch) {
        const [quotePart, ...citeParts] = quoteMatch[1].split(/\n\s*—\s+/);
        const cite = citeParts.length ? `— ${citeParts.join(" — ")}` : null;
        return (
          <blockquote className="ts-quote">
            <InlineText text={quotePart} ctx={ctx} />
            {cite && <cite className="ts-cite">{cite}</cite>}
          </blockquote>
        );
      }
    }
    if (kind === "plain" && /^—\s/.test(trimmedBody)) {
      return (
        <div className="ts-cite">
          <InlineText text={trimmedBody} ctx={ctx} />
        </div>
      );
    }
    if (kind === "heading") {
      const level = Math.min(6, Math.max(1, parseSigil(raw).sigil.length || 1));
      return (
        <div className={`ts-h ts-h${level}`}>
          <InlineText text={body} ctx={ctx} />
        </div>
      );
    }
    const fence = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n?\1\s*$/.exec(body.trim());
    if (fence) {
      return (
        <pre className="ts-fence">
          <code>{fence[2]}</code>
        </pre>
      );
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(body.trim())) return <hr className="ts-hr" />;
    // W52 — the form carries the kind: one marker (the only kind control) and
    // a body whose shape says what the block is doing. No sigil prefixes.
    const marker =
      kind !== "plain" ? (
        <Chip
          className="ts-marker"
          hue={formOf(kind).hue}
          glyph={kind === "step" ? (block.step ?? 1) : formOf(kind).glyph}
          data-action="kind"
          data-kind={kind}
          title={`${formOf(kind).label} — ${formOf(kind).hint} · click to change the form`}
          aria-label={`Note form: ${formOf(kind).label}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            void openSigilMenuForBlock(block, e);
          }}
        />
      ) : null;

    if (kind === "definition") {
      const parsed = parseDefinition(body);
      if (parsed) {
        return (
          <>
            {marker}
            <span className="ts-def">
              <span className="ts-def-term">
                <InlineText text={parsed.term} ctx={ctx} />
              </span>
              <span className="ts-def-colon" aria-hidden>
                :
              </span>
              <span className="ts-text">
                <InlineText text={parsed.body} ctx={ctx} />
              </span>
            </span>
          </>
        );
      }
    }

    if (kind === "quote") {
      return (
        <QuoteThought
          noteId={noteId}
          block={block}
          body={body}
          marker={marker}
          ctx={ctx}
          sourceTitles={sourceTitles}
          onSaved={() => {
            void refresh();
          }}
          onEdited={(blockId, before, after) => {
            const api = appRef.current.backend.thought;
            const nid = noteIdRef.current;
            recordUndo({
              label: "Synthesis",
              undo: () => api.setSynthesis(nid, liveId(blockId), before),
              redo: () => api.setSynthesis(nid, liveId(blockId), after),
            });
          }}
        />
      );
    }

    const srcRefs = block.source_refs ?? [];
    const citeLabel = (r: { page?: number | null; plate?: number | null; start_ms?: number | null; spine_index?: number | null }) =>
      r.page ? `p. ${r.page}` : r.plate ? `plate ${r.plate}` : r.start_ms != null ? `${Math.floor(r.start_ms / 60000)}:${String(Math.floor((r.start_ms % 60000) / 1000)).padStart(2, "0")}` : r.spine_index ? `ch. ${r.spine_index}` : "";

    // W52 — an excerpt is a BRANCH of its source: the source is the parent at
    // the head of the thread and the quoted words hang off it.
    if (srcRefs.length > 0) {
      const ev = parseEvidence(body);
      return (
        <>
          {marker}
          <span className="ts-xq" data-testid="source-excerpt">
            {srcRefs.map((r, i) => {
              const title = sourceTitles[r.source_id] ?? "";
              const loc = citeLabel(r);
              return (
                <Chip
                  key={i}
                  className="ts-xq-src"
                  hue="green"
                  glyph="⑂"
                  data-testid="block-source"
                  title="Branch of this source — open it at the passage"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    appRef.current.openSource(r.source_id, title || undefined);
                  }}
                >
                  <span className="ts-xq-title">{title || "Source"}</span>
                  {loc && <span className="ts-xq-loc">{loc}</span>}
                  <span className="ts-xq-go" aria-hidden>
                    ↗
                  </span>
                </Chip>
              );
            })}
            <span className="ts-xq-body">
              <span className="ts-ev-quote">
                <InlineText text={ev.quote} ctx={ctx} />
              </span>
              {ev.cite && (
                <span className="ts-ev-cite">
                  <InlineText text={`— ${ev.cite}`} ctx={ctx} />
                </span>
              )}
            </span>
          </span>
        </>
      );
    }

    if (kind === "evidence") {
      const ev = parseEvidence(body);
      return (
        <>
          {marker}
          <span className="ts-ev">
            <span className="ts-ev-quote">
              <InlineText text={ev.quote} ctx={ctx} />
            </span>
            {ev.cite && (
              <span className="ts-ev-cite">
                <InlineText text={`— ${ev.cite}`} ctx={ctx} />
              </span>
            )}
          </span>
        </>
      );
    }

    const ghost = kind === "contrast" ? opposeGhostOf(block) : null;

    return (
      <>
        {marker}
        <span className={`ts-form ts-form-${kind}`}>
          <span className="ts-text">
            <InlineText text={body} ctx={ctx} />
          </span>
          {ghost && renderGhost(ghost)}
        </span>
      </>
    );
  };

  // W75 — entering edit never restyles the block: the same kind marker, the
  // same form container (question card, claim rule, quote body…), the same
  // indent and line-height. Only the caret and a quiet focus line appear.
  const formWrapClass = (kind: BlockKind): string => {
    if (kind === "plain" || kind === "heading") return "";
    if (kind === "evidence") return "ts-ev";
    if (kind === "quote") return "ts-quoteform-body";
    return `ts-form ts-form-${kind}`;
  };

  const renderGhost = (ghost: { id: string; text: string; inferred: boolean }) => (
    <button
      type="button"
      className={`ts-ghost ${ghost.inferred ? "inferred" : ""}`}
      data-testid="contrast-ghost"
      title="The note this opposes — click to go to it"
      onClick={(e) => {
        e.stopPropagation();
        focusBlock(ghost.id);
      }}
    >
      <span className="ts-ghost-pole">{plainPreview(ghost.text, 110)}</span>
      <span className="ts-ghost-meta">
        <span className="ts-ghost-verb">{ghost.inferred ? "opposes · inferred" : "opposes"}</span>
        <span className="ts-ghost-jump">↑ go to it</span>
      </span>
    </button>
  );

  const renderEditArea = (block: ThoughtBlockView) => {
    if (!edit) return null;
    const storedKind = blockKind(block);
    const liveKind = edit.text === edit.initial ? storedKind : liveKindOf(edit.text, storedKind);
    const ghost = liveKind === "contrast" ? opposeGhostOf(block) : null;
    return (
      <div className={`ts-edit-wrap ${formWrapClass(liveKind)}`} data-edit-kind={liveKind}>
        {liveKind !== "plain" && (
          <Chip
            as="span"
            className="ts-marker ts-marker-live"
            hue={formOf(liveKind).hue}
            glyph={liveKind === "step" ? parseSigil(edit.text).step ?? 1 : formOf(liveKind).glyph}
            data-live-kind={liveKind}
            title={`${formOf(liveKind).label} — ${formOf(liveKind).hint}`}
            aria-hidden
          />
        )}
        <BlockEditor
          key={edit.sessionKey}
          sessionKey={edit.sessionKey}
          initialText={edit.initial}
          initialSelStart={edit.selStart}
          initialSelEnd={edit.selEnd}
          extensions={cmExtensions}
          className="ts-edit"
          ariaLabel={`Edit note ${shortBlockId(block.id)}`}
          dataEditBlock={block.id}
          stateCache={stateCacheRef.current}
          onView={(v) => {
            cmViewRef.current = v;
          }}
        />
        {ghost && renderGhost(ghost)}
      </div>
    );
  };

  const renderDraftRow = (depth: number): ReactNode => {
    const d = draft;
    if (!d) return null;
    const liveKind = inferKind(d.text);
    return (
      <div
        key={d.key}
        className={`ts-row ts-draft ${liveKind !== "plain" ? `kind-${liveKind}` : ""}`}
        data-draft-mode={d.mode}
        data-depth={depth}
        data-kind={liveKind}
        style={{ "--depth": depth } as CSSProperties}
      >
        <div className="ts-gutter">
          <span className="ts-id ts-id-new">new</span>
        </div>
        <div className="ts-main">
          {Array.from({ length: depth }).map((_, i) => (
            <span key={i} className="ts-guide" style={{ left: `calc(var(--guide-off, 20px) + ${i * 24}px)` }} />
          ))}
          <div className="ts-lead">{depth > 0 ? <ElbowGlyph /> : <span className="ts-node" aria-hidden />}</div>
          <div className="ts-content">
            <div className={`ts-edit-wrap ${formWrapClass(liveKind)}`} data-edit-kind={liveKind}>
              {liveKind !== "plain" && (
                <Chip
                  as="span"
                  className="ts-marker ts-marker-live"
                  hue={formOf(liveKind).hue}
                  glyph={liveKind === "step" ? parseSigil(d.text).step ?? 1 : formOf(liveKind).glyph}
                  data-live-kind={liveKind}
                  title="Inferred as you type"
                  aria-hidden
                />
              )}
              <BlockEditor
                key={d.key}
                sessionKey={d.key}
                initialText={d.text}
                initialSelStart={d.selStart}
                initialSelEnd={d.selEnd}
                extensions={cmExtensions}
                placeholder={d.mode === "child" ? "Branch a thought… (Tab goes deeper)" : "Write a sentence… (Tab branches)"}
                className="ts-edit ts-draft-input"
                ariaLabel="New note"
                dataDraftInput
                stateCache={stateCacheRef.current}
                cacheable={false}
                onView={(v) => {
                  cmViewRef.current = v;
                }}
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  // W52 — the branch head already names the source, so the trailing
  // `— [[Source]]` line an excerpt carries is drawn by the branch, not twice.
  const excerptAttributions = useMemo(() => {
    const out = new Set<string>();
    if (!tree) return out;
    const flat = visibleBlocks(tree, folded);
    for (let i = 0; i + 1 < flat.length; i++) {
      if ((flat[i].source_refs ?? []).length === 0) continue;
      const next = flat[i + 1];
      if ((next.source_refs ?? []).length) continue;
      if (!/^—\s*\[\[[^\]]+\]\]$/.test(next.text.trim())) continue;
      out.add(next.id);
    }
    return out;
  }, [tree, folded]);

  // ----- W63: sections, selection, promote ------------------------------

  const applyTree = useCallback(
    (t: BlockTreeView) => {
      treeRef.current = t;
      setTree(t);
      window.dispatchEvent(new CustomEvent("aswattha:note-changed", { detail: noteId }));
      onChangedRef.current();
    },
    [noteId],
  );

  const runSection = useCallback(
    async (fn: () => Promise<BlockTreeView>) => {
      try {
        applyTree(await fn());
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    },
    [applyTree],
  );

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  const makeSectionFromSelection = useCallback(
    async (ids: string[]) => {
      if (!ids.length) return;
      await runSection(() => thought.sectionCreate(noteId, null, null, ids));
      setSelected(new Set());
    },
    [noteId, runSection, thought],
  );

  const synthesizeSelection = useCallback(
    async (ids: string[]) => {
      if (!ids.length) return;
      try {
        const created = await thought.synthesizeThoughts(noteId, ids, null);
        setSelected(new Set());
        appRef.current.toast(`Synthesised ${ids.length} note${ids.length === 1 ? "" : "s"} into “${created.title}”`, "ok");
        appRef.current.openNote(created.id, created.title);
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    },
    [noteId, thought],
  );

  const assignSection = useCallback(
    async (blockId: string, sectionId: string | null) => {
      draggingRef.current = null;
      setDragging(null);
      setDropSection(null);
      await runSection(() => thought.sectionAssign(noteId, blockId, sectionId));
    },
    [noteId, runSection, thought],
  );

  const promoteOwn = useCallback(
    async (blockId: string) => {
      setPromoteMenu(null);
      try {
        const created = await thought.promoteThought(noteId, blockId, null);
        appRef.current.toast(`Grew into its own stream: “${created.title}”`, "ok");
        void refresh();
        appRef.current.openNote(created.id, created.title);
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    },
    [noteId, thought, refresh],
  );

  const promoteTo = useCallback(
    async (blockId: string, intoId: string) => {
      setPromoteMenu(null);
      try {
        const target = appRef.current.notes.find((n) => n.id === intoId);
        await thought.promoteInto(noteId, [blockId], intoId);
        appRef.current.toast(`Folded into “${target?.title ?? "stream"}”`, "ok");
        void refresh();
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
    },
    [noteId, thought, refresh],
  );

  const renderRow = (node: BlockTreeNode, depth: number): ReactNode => {
    const block = node.block;
    if (excerptAttributions.has(block.id)) return null;
    const isFolded = folded.has(block.id);
    const hasKids = node.children.length > 0;
    const isEditing = edit?.blockId === block.id;
    const storedKind = blockKind(block);
    const kind = isEditing && edit ? liveKindOf(edit.text, storedKind) : storedKind;
    const body = blockBody(block);
    const canIndent = prevSiblingOf(tree, block.id) !== null;
    const splitBody = kind === "heading" ? parseSigil(block.text).body : block.text;
    const canSplit = splitSentences(splitBody).length > 1;
    const histEntries = historyEntries.get(block.id) ?? [];
    // One chip per block: the relation this block bears (its outgoing link).
    // A contrast already shows its opposite pole inside its own form.
    const ghostLinkId =
      kind === "contrast"
        ? (block.links ?? []).find((l) => l.from === block.id && l.type === "opposes")?.id ?? null
        : null;
    const threads = outgoingBlockLinks(links, block.id).filter((l) => l.id !== ghostLinkId);
    const draftChild = draft && draft.mode === "child" && draft.anchorId === block.id;
    const draftSibling = draft && draft.mode === "sibling" && draft.anchorId === block.id;
    const inChain = chainIds.has(block.id);
    const hovered = hoverLinkId ? links.find((l) => l.id === hoverLinkId) : null;
    const hlClass =
      hovered?.from === block.id ? "flow-hl flow-hl-start" : hovered?.to === block.id ? "flow-hl flow-hl-end" : "";
    const dragClass =
      dragFlow?.targetId === block.id
        ? "flow-target"
        : dragFlow?.fromId === block.id
          ? "flow-source"
          : "";
    const hiddenDesc = hasKids ? countDescendants(node) : 0;
    const guard = guardHints[block.id];
    const showGuard = !isEditing && kind !== "quote" && guard && guard.text.trim() === block.text.trim();
    return (
      <Fragment key={rowKeyOf(block.id)}>
        <div
          className={`ts-row ${isEditing ? "editing" : ""} ${focusedId === block.id ? "focused" : ""} ${
            flashId === block.id ? "flash" : ""
          } ${kind !== "plain" ? `kind-${kind}` : ""} ${inChain ? "chain" : ""} ${hlClass} ${dragClass}`}
          data-block-id={block.id}
          data-depth={depth}
          data-kind={kind}
          data-section-id={block.section ?? ""}
          data-selected={selected.has(block.id) ? "1" : undefined}
          draggable={!isEditing}
          onDragStart={(e) => {
            e.stopPropagation();
            e.dataTransfer.setData("text/plain", block.id);
            e.dataTransfer.effectAllowed = "move";
            draggingRef.current = block.id;
            setDragging(block.id);
          }}
          onDragEnd={() => {
            draggingRef.current = null;
            setDragging(null);
            setDropSection(null);
          }}
          onDragOver={(e) => {
            const from = draggingRef.current ?? dragging;
            if (!from || from === block.id) return;
            e.preventDefault();
            setDropSection(block.section ?? "");
          }}
          onDrop={(e) => {
            const from = e.dataTransfer?.getData("text/plain") || draggingRef.current || dragging;
            if (!from) return;
            e.preventDefault();
            e.stopPropagation();
            draggingRef.current = null;
            void assignSection(from, block.section ?? null);
          }}
          style={{ "--depth": depth } as CSSProperties}
          tabIndex={0}
          ref={(el) => {
            if (el) rowRefs.current.set(block.id, el);
            else rowRefs.current.delete(block.id);
          }}
          onKeyDown={(e) => onRowKeyDown(e, block)}
          onFocus={(e) => {
            if (e.target !== e.currentTarget) return;
            // Pointer focus must not reveal the branch crumb on mousedown: the
            // 44px shift would move the row out from under the cursor before
            // mouseup, swallowing the click that opens the editor. Keyboard
            // focus (:focus-visible) still updates the focused block at once.
            if (e.currentTarget.matches(":focus-visible")) setFocusedId(block.id);
          }}
          onClick={(e) => {
            if (isEditing) return;
            const target = e.target as HTMLElement;
            if (target.closest("a,button,.ts-embed,.ts-edit,.ts-draft")) return;
            if (e.shiftKey) {
              e.preventDefault();
              toggleSelect(block.id);
              return;
            }
            void startEdit(block);
          }}
        >
          <div className="ts-gutter">
            <button
              type="button"
              className={`ts-id ${copiedId === block.id ? "copied" : ""}`}
              data-action="copy-id"
              title="Copy a link to this note"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                void copyAnchor(block.id);
              }}
            >
              {copiedId === block.id ? (
                <CopyGlyph size={12} />
              ) : (
                <>
                  <span className="ts-id-caret">^</span>
                  <span>{shortBlockId(block.id)}</span>
                </>
              )}
            </button>
            {histEntries.some((entry) => entry.kind === "manual") && (
              <div className="ts-hist" aria-label="Block history">
                {histEntries.filter((entry) => entry.kind === "manual").map((entry, k) => {
                  const label =
                    entry.kind === "fold"
                      ? `${entry.count} quiet saves`
                      : entry.kind === "manual"
                        ? `Manual${entry.moment.label ? ` · “${entry.moment.label}”` : ""} · ${relativeTime(entry.moment.created_at)}`
                        : `Quiet save · ${relativeTime(entry.moment.created_at)}`;
                  return (
                    <button
                      key={k}
                      type="button"
                      className={`rail-dot ts-hist-dot ${entry.kind}`}
                      title={label}
                      aria-label={label}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        const p = placeFloating(
                          { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
                          { width: 344, height: 260 },
                          { prefer: ["right", "left", "bottom", "top"], gap: 10, valign: "start" },
                        );
                        onShowMoment?.(block.id, entry.moment, p.left, Math.max(56, p.top));
                      }}
                    >
                      {entry.kind === "fold" ? <span>{entry.count}</span> : <i />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="ts-main">
            {Array.from({ length: depth }).map((_, i) => (
              <span key={i} className="ts-guide" style={{ left: `calc(var(--guide-off, 20px) + ${i * 24}px)` }} />
            ))}
            <div
              className="ts-lead"
              data-flow-pin={block.id}
              draggable={false}
              onPointerDown={(e) => startConnect(e, block.id)}
            >
              {hasKids ? (
                <Chip
                  className={`ts-fold ${isFolded ? "folded" : ""}`}
                  glyph={<ChevronGlyph dir={isFolded ? "right" : "down"} size={12} />}
                  count={node.children.length}
                  data-action="fold"
                  aria-expanded={!isFolded}
                  aria-label={isFolded ? `Unfold ${node.children.length} branches` : `Fold ${node.children.length} branches`}
                  title={isFolded ? "Unfold branches" : "Fold branches"}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleFold(block.id);
                  }}
                />
              ) : depth > 0 ? (
                <ElbowGlyph />
              ) : (
                <span className="ts-node" aria-hidden />
              )}
            </div>
            <div className="ts-content">
              {isEditing ? renderEditArea(block) : renderDisplay(block, kind, body)}
              {showGuard && (
                <div className="ts-guard" data-testid="quote-guard" onClick={(e) => e.stopPropagation()}>
                  <span className="ts-guard-text">
                    This matches <b>{guard.match.source_title}</b> — quote it instead of retyping
                  </span>
                  <button
                    type="button"
                    className="ts-guard-act"
                    data-testid="quote-guard-convert"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      void convertToQuote(block, guard.match);
                    }}
                  >
                    Quote it
                  </button>
                  <button
                    type="button"
                    className="ts-guard-x"
                    aria-label="Dismiss"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setGuardHints((prev) => {
                        const next = { ...prev };
                        delete next[block.id];
                        return next;
                      });
                    }}
                  >
                    ×
                  </button>
                </div>
              )}
              {isFolded && hasKids && (
                <div className="ts-fold-wrap">
                  <Chip
                    className="fold-chip"
                    glyph={<ChevronGlyph dir="down" size={12} />}
                    hue="accent"
                    data-action="unfold"
                    title="Unfold this branch"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleFold(block.id);
                    }}
                  >
                    {hiddenDesc} deeper · folded
                  </Chip>
                </div>
              )}
            </div>
            {threads.length > 0 && (
              <div className="ts-threads" data-testid="block-threads">
                {threads.map((l) => {
                  const other = blockIndex.get(l.to);
                  const def = linkDef(l.type);
                  const hue = def.hue.replace(/^--/, "") as ChipHue;
                  const open = linkPicker === l.id;
                  return (
                    <span
                      key={l.id}
                      className={`ts-thread rel-${l.type} ${l.origin === "inferred" ? "inferred" : ""} ${open ? "open" : ""}`}
                      data-kind={l.type}
                      data-origin={l.origin}
                      data-testid="block-thread"
                      data-link-id={l.id}
                      data-link-kind={l.type}
                      onMouseEnter={() => setHoverLinkId(l.id)}
                      onMouseLeave={() => setHoverLinkId((cur) => (cur === l.id ? null : cur))}
                    >
                      <span className={`ui-chip ts-thread-body ${l.origin === "inferred" ? "inferred" : ""}`} data-hue={hue}>
                        <button
                          type="button"
                          className="ts-thread-kind"
                          data-testid="flow-kind"
                          title={`${def.verb} · change or remove this relation`}
                          aria-label={`${def.verb} — change this relation`}
                          aria-haspopup="menu"
                          aria-expanded={open}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (open) closeFlowPicker();
                            else {
                              const el = (e.currentTarget.closest(".ts-thread") as HTMLElement | null) ?? e.currentTarget;
                              openFlowPicker(l, el.getBoundingClientRect());
                            }
                          }}
                        >
                          <span className="ui-chip-glyph" aria-hidden="true">
                            {def.glyph}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="ts-thread-open"
                          title={`${def.verb} ${other ? plainPreview(blockBody(other), 80) : "another note"}${l.origin === "inferred" ? " · inferred" : ""} — go there`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (other) focusBlock(l.to);
                          }}
                        >
                          <span className="ts-thread-verb">{def.verb}</span>
                          <span className="ts-thread-target">{other ? plainPreview(blockBody(other), 60) : "…"}</span>
                        </button>
                      </span>
                    </span>
                  );
                })}
              </div>
            )}
            {(() => {
              const mine = refs.filter((r) => r.block_id === block.id);
              if (!mine.length) return null;
              return (
                <div className="ts-refs" data-testid="block-refs">
                  <span className="ts-refs-label">grew into</span>
                  {mine.map((r, i) => (
                    <Chip
                      key={`${r.from_note_id}-${r.from_block_id}-${i}`}
                      className="ts-ref-chip"
                      hue="sky"
                      glyph="⑂"
                      data-testid="block-ref"
                      title={`${r.from_note_title} — opens there`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        requestBlockFocus(r.from_note_id, r.from_block_id);
                        appRef.current.openNote(r.from_note_id);
                      }}
                    >
                      {r.from_note_title}
                    </Chip>
                  ))}
                </div>
              );
            })()}
          </div>
          <div className="ts-more">
            {depth > 0 && (
              <button
                type="button"
                className="ts-more-btn ts-parent-btn"
                data-action="branch-parent"
                title="Branch out to the parent's level — a new note beside its parent (Shift+Tab at the start)"
                aria-label="Branch out to the parent's level"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  void branchFromParent(block);
                }}
              >
                <span aria-hidden="true">↰</span>
              </button>
            )}
            <button
              type="button"
              className="ts-more-btn"
              data-action="block-menu"
              title="Note actions"
              aria-label="Note actions"
              aria-haspopup="menu"
              aria-expanded={rowMenu?.blockId === block.id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const p = placeFloating(
                  { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
                  { width: 224, height: 300 },
                  { prefer: ["bottom", "top"], gap: 6, align: "end" },
                );
                setRowMenu((cur) => (cur && cur.blockId === block.id ? null : { blockId: block.id, left: p.left, top: p.top }));
              }}
            >
              <span aria-hidden="true">⋯</span>
            </button>
          </div>
        </div>
        {rowMenu?.blockId === block.id && (
          <div
            className="ts-row-menu"
            role="menu"
            data-testid="block-menu"
            style={{ left: rowMenu.left, top: rowMenu.top }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <button
              type="button"
              role="menuitem"
              className="ts-rm-item"
              data-action="branch"
              onClick={() => {
                setRowMenu(null);
                void branchFromBlock(block);
              }}
            >
              Branch a child note <kbd>Tab</kbd>
            </button>
            {depth > 0 && (
              <button
                type="button"
                role="menuitem"
                className="ts-rm-item"
                data-action="branch-parent"
                onClick={() => {
                  setRowMenu(null);
                  void branchFromParent(block);
                }}
              >
                Branch out to the parent's level <kbd>⇧ Tab</kbd>
              </button>
            )}
            {canIndent && (
              <button
                type="button"
                role="menuitem"
                className="ts-rm-item"
                data-action="indent"
                onClick={() => {
                  setRowMenu(null);
                  void indentFromBlock(block);
                }}
              >
                Indent under the note above
              </button>
            )}
            {depth > 0 && (
              <button
                type="button"
                role="menuitem"
                className="ts-rm-item"
                data-action="outdent"
                onClick={() => {
                  setRowMenu(null);
                  void outdentFromBlock(block);
                }}
              >
                Outdent <kbd>Shift Tab</kbd>
              </button>
            )}
            {canSplit && (
              <button
                type="button"
                role="menuitem"
                className="ts-rm-item"
                data-action="split-sentences"
                onClick={() => {
                  setRowMenu(null);
                  void splitSentencesOfBlock(block);
                }}
              >
                Split into sentence notes
              </button>
            )}
            {kind === "plain" && (
              <button
                type="button"
                role="menuitem"
                className="ts-rm-item"
                data-action="sigil"
                onClick={(e) => {
                  setRowMenu(null);
                  void openSigilMenuForBlock(block, e);
                }}
              >
                Change the form
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="ts-rm-item"
              data-action="promote"
              data-testid="block-promote"
              title="This note deserves its own stream"
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setRowMenu(null);
                setPromoteMenu({ blockId: block.id, x: r.left, y: r.bottom + 6, step: "root" });
              }}
            >
              Promote to its own stream
            </button>
            <button
              type="button"
              role="menuitem"
              className="ts-rm-item ts-rm-danger"
              data-action="delete"
              onClick={() => {
                setRowMenu(null);
                void deleteBlock(block);
              }}
            >
              Delete note
            </button>
          </div>
        )}
        {draftChild && renderDraftRow(depth + 1)}
        {!isFolded && node.children.map((c) => renderRow(c, depth + 1))}
        {draftSibling && renderDraftRow(depth)}
      </Fragment>
    );
  };

  if (error) {
    return (
      <div className="ts-shell">
        <div className="note-notice">Could not open the stream: {error}</div>
      </div>
    );
  }

  if (!loaded || !tree) {
    return (
      <div className="ts-shell">
        <div className="t-mono faint">opening stream…</div>
      </div>
    );
  }

  const lastRoot = tree.roots.length ? tree.roots[tree.roots.length - 1].block : null;
  const showSuggest =
    suggest &&
    (suggest.items.length > 0 ||
      (suggest.mode === "link" && suggest.query.trim().length > 0 && !suggest.query.includes("#")));

  const crumbParent = activePath.length > 1 ? activePath[activePath.length - 2].block : null;

  return (
    <div
      className={`ts-shell ${active ? "active" : ""}`}
      data-note-id={noteId}
      data-flow={tree.skeleton?.structure ?? "plain"}
      data-flow-roles={tree.skeleton?.summary ?? ""}
    >
      {crumbParent ? (
        <div className="ts-branch-head" role="navigation" aria-label="Branch path" data-testid="branch-crumb">
          <span className="bc-txt">
            ↳ Branching from <b>“{plainPreview(blockBody(crumbParent), 46)}”</b>
          </span>
          <button
            type="button"
            className="bc-parent"
            data-action="parent"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => focusBlock(crumbParent.id)}
          >
            ↑ parent
          </button>
        </div>
      ) : (
        <div className="ts-branch-head empty" aria-hidden="true" />
      )}

      {selected.size > 0 && (
        <div className="ts-selbar" data-testid="stream-selbar">
          <span className="ts-selbar-count">{selected.size} selected</span>
          <button
            type="button"
            className="ts-selbar-btn"
            data-testid="sel-make-section"
            onClick={() => void makeSectionFromSelection(Array.from(selected))}
          >
            Make a section
          </button>
          <button
            type="button"
            className="ts-selbar-btn"
            data-testid="sel-synthesize"
            onClick={() => void synthesizeSelection(Array.from(selected))}
          >
            Synthesize into a stream
          </button>
          <button type="button" className="ts-selbar-btn ghost" onClick={clearSelection}>
            Clear
          </button>
        </div>
      )}

      {dragFlow && (
        <FlowDragLine from={dragFlow.from} x={dragFlow.x} y={dragFlow.y} locked={!!dragFlow.targetId} />
      )}
      <div className="ts-stream" ref={streamRef}>
        {tree.roots.length === 0 ? (
          draft && draft.mode === "root" ? (
            renderDraftRow(0)
          ) : (
            <div className="ts-empty">
              <div className="ts-empty-title">A sentence is a block.</div>
              <p>
                Every note can branch into the thought that follows from it. Write the first one — <kbd>Tab</kbd> branches
                deeper, <kbd>Shift</kbd>+<kbd>Tab</kbd> climbs back up.
              </p>
              <button type="button" className="ui-btn ui-btn-primary" data-action="start-writing" onClick={() => void openDraft("root", null)}>
                Start writing
              </button>
            </div>
          )
        ) : (
          <>
            {(() => {
              const secs = tree.sections ?? [];
              const groups: { section: SectionView | null; roots: BlockTreeNode[] }[] = [];
              for (const r of tree.roots) {
                const sid = r.block.section && secs.some((x) => x.id === r.block.section) ? r.block.section : null;
                const last = groups[groups.length - 1];
                const section = sid ? secs.find((x) => x.id === sid) ?? null : null;
                if (last && (last.section?.id ?? null) === sid) last.roots.push(r);
                else groups.push({ section, roots: [r] });
              }
              return groups.map((g, gi) => {
                const sec = g.section;
                const collapsed = sec ? collapsedSections.has(sec.id) : false;
                return (
                  <Fragment key={sec ? sec.id : `open-${gi}`}>
                    {sec ? (
                      <div
                        className={`ts-section ${collapsed ? "collapsed" : ""} ${dropSection === sec.id ? "drop" : ""}`}
                        data-testid="stream-section"
                        data-section-id={sec.id}
                        data-section-name={sec.name}
                        onDragOver={(e) => {
                          if (!draggingRef.current && !dragging) return;
                          e.preventDefault();
                          setDropSection(sec.id);
                        }}
                        onDragLeave={() => setDropSection((cur) => (cur === sec.id ? null : cur))}
                        onDrop={(e) => {
                          const from = e.dataTransfer?.getData("text/plain") || draggingRef.current || dragging;
                          if (!from) return;
                          e.preventDefault();
                          draggingRef.current = null;
                          void assignSection(from, sec.id);
                        }}
                      >
                        <button
                          type="button"
                          className="ts-sec-fold"
                          data-action="fold-section"
                          aria-expanded={!collapsed}
                          title={collapsed ? "Open this section" : "Fold this section"}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCollapsedSections((prev) => {
                              const next = new Set(prev);
                              if (next.has(sec.id)) next.delete(sec.id);
                              else next.add(sec.id);
                              return next;
                            });
                          }}
                        >
                          <ChevronGlyph dir={collapsed ? "right" : "down"} size={12} />
                        </button>
                        {sectionEdit && sectionEdit.id === sec.id ? (
                          <input
                            className="ts-sec-input"
                            autoFocus
                            value={sectionEdit.name}
                            data-testid="section-name-input"
                            onChange={(e) => setSectionEdit({ id: sec.id, name: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                const name = sectionEdit.name.trim();
                                setSectionEdit(null);
                                if (name && name !== sec.name) void runSection(() => thought.sectionRename(noteId, sec.id, name, null));
                              } else if (e.key === "Escape") {
                                setSectionEdit(null);
                              }
                            }}
                            onBlur={() => {
                              const name = sectionEdit.name.trim();
                              setSectionEdit(null);
                              if (name && name !== sec.name) void runSection(() => thought.sectionRename(noteId, sec.id, name, null));
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="ts-sec-name"
                            data-testid="section-name"
                            title="Double-click to rename · drag a note here to add it"
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              setSectionEdit({ id: sec.id, name: sec.name });
                            }}
                          >
                            {sec.name}
                          </button>
                        )}
                        <span className="ts-sec-count">{g.roots.length}</span>
                        <button
                          type="button"
                          className="ts-sec-del"
                          data-testid="section-delete"
                          title="Remove this section (its notes stay)"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            void runSection(() => thought.sectionDelete(noteId, sec.id));
                          }}
                        >
                          ×
                        </button>
                      </div>
                    ) : null}
                    {!collapsed && g.roots.map((r) => renderRow(r, 0))}
                  </Fragment>
                );
              });
            })()}
            {draft && draft.mode === "root" && renderDraftRow(0)}
            {draft && draft.mode === "sibling" && draft.anchorId === null && renderDraftRow(0)}
            {!draft && lastRoot && (
              <button
                type="button"
                className="ts-add-root"
                data-action="add-root"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void openDraft("sibling", lastRoot.id)}
              >
                <PlusGlyph size={12} />
                Add a block
              </button>
            )}
          </>
        )}
      </div>

      <FlowPicker
        link={links.find((l) => l.id === linkPicker) ?? null}
        anchor={linkAnchor}
        onPick={(link, kind) => void pickFlowKind(link, kind)}
        onRemove={(link) => void removeFlowLink(link)}
        onClose={closeFlowPicker}
      />

      {selRect && edit && !suggest && createPortal(
        <MarkToolbar
          rect={selRect}
          preferBelow={selRect.preferBelow}
          existingLinkUrl={markActive.linkUrl}
          active={markActive}
          onApply={(kind, color) => applyMarkToActive(kind, color)}
          onApplyLink={(url) => {
            applyLinkToActive(url);
            cmViewRef.current?.focus();
          }}
          onClear={clearActiveMarks}
          onClose={() => {
            setSelRect(null);
            cmViewRef.current?.focus();
          }}
          linkSignal={linkSignal}
        />,
        document.body,
      )}

      {showSuggest && suggest && createPortal(
        <LinkSuggest
          mode={suggest.mode}
          query={suggest.query}
          items={suggest.items}
          index={suggest.index}
          rect={suggest.rect}
          onHover={(i) => setSuggest((s) => (s ? { ...s, index: i } : s))}
          onPick={(item) => applySuggestion(suggest, item)}
        />,
        document.body,
      )}

      {promoteMenu && (
        <div
          className="ts-promote-menu"
          data-testid="promote-menu"
          style={{ left: promoteMenu.x, top: promoteMenu.y }}
          role="menu"
          onMouseDown={(e) => e.preventDefault()}
        >
          {promoteMenu.step === "root" ? (
            <>
              <button
                type="button"
                role="menuitem"
                className="ts-pm-item"
                data-testid="promote-own"
                onClick={() => void promoteOwn(promoteMenu.blockId)}
              >
                Its own stream
                <span>this note deserves a stream of its own</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="ts-pm-item"
                data-testid="promote-into"
                onClick={() => setPromoteMenu({ ...promoteMenu, step: "into" })}
              >
                Fold into another stream…
                <span>keep the link to this note</span>
              </button>
              <button type="button" role="menuitem" className="ts-pm-item ghost" onClick={() => setPromoteMenu(null)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <div className="ts-pm-head">Into which stream?</div>
              <div className="ts-pm-list">
                {app.notes
                  .filter((n) => n.id !== noteId)
                  .slice(0, 12)
                  .map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      role="menuitem"
                      className="ts-pm-item"
                      data-testid="promote-target"
                      onClick={() => void promoteTo(promoteMenu.blockId, n.id)}
                    >
                      {n.title}
                    </button>
                  ))}
              </div>
              <button
                type="button"
                role="menuitem"
                className="ts-pm-item ghost"
                onClick={() => setPromoteMenu({ ...promoteMenu, step: "root" })}
              >
                Back
              </button>
            </>
          )}
        </div>
      )}
      {sigilMenu && (
        <SigilMenu
          x={sigilMenu.x}
          y={sigilMenu.y}
          current={sigilMenu.current}
          inferred={autoKindFor(sigilMenu)}
          onPick={(kind) => void pickSigil(kind)}
          onClose={() => setSigilMenu(null)}
        />
      )}
    </div>
  );
}
