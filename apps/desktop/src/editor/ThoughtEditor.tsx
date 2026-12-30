// Thought-stream editor — sentence blocks rendered as a tree.
//
// * indent guides, fold chips, branch affordance (hover + Tab), branch-path
//   breadcrumb, copyable block-id gutter
// * live embed cards (![[note#block]], ![[note#heading]], ![[note]])
// * inline marks rendered + edited (Notion-style selection toolbar)
// * plain-click links + [[ / ![[ autocomplete over notes, headings, blocks
// * framework sigils (?, !, =, +, /, ~, \, >, 1.) with a kind menu

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type { HistoryView, Moment } from "../lib/types";
import { useApp } from "../state/store";
import { byteToUtf16, utf16ToByte, utf16ToChar } from "./bytes";
import { autoSizeTextarea, caretRect } from "./caret";
import { EmbedCard, shortBlockId } from "./EmbedCard";
import { consumeBlockFocus, requestBlockFocus } from "./focusBus";
import {
  BranchGlyph,
  ChevronGlyph,
  CopyGlyph,
  IndentGlyph,
  OutdentGlyph,
  PlusGlyph,
  SplitGlyph,
  TrashGlyph,
} from "./glyphs";
import { InlineText, type InlineCtx } from "./InlineText";
import { LinkSuggest } from "./LinkSuggest";
import {
  applyLink,
  applyLinkAt,
  applyMark,
  applyWikilink,
  linkUrlAt,
  parseMarks,
  stripMarks,
  toggleMarkAt,
} from "./marks";
import { MarkToolbar } from "./MarkToolbar";
import { SigilMenu } from "./SigilMenu";
import { applySigil, blockBody, blockKind, blockSigil, parseSigil, sigilDef, type BlockKind } from "./sigils";
import { splitSentences } from "./sentences";
import type {
  BlockTreeNode,
  BlockTreeView,
  EmbedView,
  LinkSuggestion,
  MarkKind,
  ReferenceStatus,
  ThoughtBlockView,
} from "./types";
import "./editor.css";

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
  const appRef = useRef(app);
  appRef.current = app;
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tree, setTree] = useState<BlockTreeView | null>(null);
  const [embeds, setEmbeds] = useState<EmbedView[]>([]);
  const [resolved, setResolved] = useState<Record<string, ReferenceStatus>>({});
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [suggest, setSuggest] = useState<SuggestState | null>(null);
  const [sigilMenu, setSigilMenu] = useState<SigilState | null>(null);
  const [selRect, setSelRect] = useState<SelRect | null>(null);
  const [linkSignal, setLinkSignal] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);

  const editRef = useRef<HTMLTextAreaElement | null>(null);
  const draftRef = useRef<HTMLTextAreaElement | null>(null);
  const streamRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const editStateRef = useRef<EditState | null>(null);
  const draftStateRef = useRef<DraftState | null>(null);
  const treeRef = useRef<BlockTreeView | null>(null);
  treeRef.current = tree;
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
      window.dispatchEvent(new CustomEvent("aswattha:note-changed", { detail: noteId }));
      onChangedRef.current();
      return t;
    } catch (e) {
      appRef.current.toast(errText(e), "error");
      return null;
    }
  }, [noteId, thought]);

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
    setFocusedId(null);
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
    editStateRef.current = null;
    setEdit(null);
    setSuggest(null);
    setSelRect(null);
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    const raw = ed.text.replace(/\s+$/, "");
    if (!raw.trim()) {
      try {
        await api.deleteBlock(nid, ed.blockId);
        await refresh();
      } catch (e) {
        appRef.current.toast(errText(e), "error");
      }
      return null;
    }
    const block = findBlock(treeRef.current, ed.blockId);
    const currentKind = block ? blockKind(block) : "plain";
    const parsed = parseSigil(raw);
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
    }
    const desired = nextKind ?? currentKind;
    if (text === ed.initial && !branchDepth && desired === currentKind) return ed.blockId;
    try {
      if (text !== ed.initial) await api.editBlock(nid, ed.blockId, text);
      for (let i = 0; i < branchDepth; i++) {
        try {
          await api.indentBlock(nid, ed.blockId);
        } catch {
          break;
        }
      }
      if (desired !== currentKind) {
        try {
          await api.setKind(nid, ed.blockId, desired);
        } catch (e) {
          appRef.current.toast(errText(e), "info");
        }
      }
      await refresh();
      return ed.blockId;
    } catch (e) {
      appRef.current.toast(errText(e), "error");
      await refresh();
      return null;
    }
  }, [refresh]);

  const commitDraft = useCallback(async (opts?: { asSibling?: boolean }): Promise<string | null> => {
    const d = draftStateRef.current;
    if (!d) return null;
    draftStateRef.current = null;
    setDraft(null);
    setSuggest(null);
    const raw = d.text.replace(/\s+$/, "");
    if (!raw.trim()) return null;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    const parsed = parseSigil(raw);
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
    }
    const isBranch = typedKind === "branch" || typedKind === "branch_span";
    try {
      let created: ThoughtBlockView;
      if (d.mode === "root" || !d.anchorId) {
        created = await api.insertBlock(nid, 0, body);
      } else if (d.mode === "child" && !opts?.asSibling) {
        created = await api.branchBlock(nid, d.anchorId, body);
      } else if (isBranch) {
        created = await api.branchBlock(nid, d.anchorId, body);
      } else {
        created = await api.branchBlock(nid, d.anchorId, body);
        created = await api.outdentBlock(nid, created.id);
      }
      const createdKind = blockKind(created);
      let desired: BlockKind | null = typedKind && typedKind !== createdKind ? typedKind : null;
      if (desired && (desired === "branch" || desired === "branch_span") && !created.parent) desired = null;
      if (desired) {
        try {
          created = await api.setKind(nid, created.id, desired);
        } catch (e) {
          appRef.current.toast(errText(e), "info");
        }
      }
      await refresh();
      return created.id;
    } catch (e) {
      appRef.current.toast(errText(e), "error");
      await refresh();
      return null;
    }
  }, [refresh]);

  const startEdit = useCallback(async (block: ThoughtBlockView, opts?: { caret?: number }) => {
    await commitDraft();
    const cur = editStateRef.current;
    if (cur && cur.blockId === block.id) return;
    await commitEdit();
    const text = block.text;
    const caret = opts?.caret ?? text.length;
    const st: EditState = { blockId: block.id, text, initial: text, selStart: caret, selEnd: caret };
    editStateRef.current = st;
    setEdit(st);
    setFocusedId(block.id);
    setSuggest(null);
    setSelRect(null);
  }, [commitDraft, commitEdit]);

  const startEditById = useCallback(async (blockId: string, caret?: number) => {
    const block = findBlock(treeRef.current, blockId);
    if (block) await startEdit(block, { caret });
  }, [startEdit]);

  const openDraft = useCallback(async (mode: DraftState["mode"], anchorId: string | null) => {
    await commitEdit();
    await commitDraft();
    const key = `draft_${++draftSeq.current}`;
    const st: DraftState = { key, mode, anchorId, text: "", selStart: 0, selEnd: 0 };
    draftStateRef.current = st;
    setDraft(st);
    setSigilMenu(null);
    if (anchorId) setFocusedId(anchorId);
    if (mode === "child" && anchorId && foldedRef.current.has(anchorId)) {
      const next = new Set(foldedRef.current);
      next.delete(anchorId);
      foldedRef.current = next;
      setFolded(next);
      try {
        await appRef.current.backend.thought.fold(noteIdRef.current, anchorId, false);
      } catch {
        /* best effort */
      }
    }
  }, [commitEdit, commitDraft]);

  const cancelEdit = useCallback(() => {
    const ed = editStateRef.current;
    editStateRef.current = null;
    setEdit(null);
    setSuggest(null);
    setSelRect(null);
    if (ed) setFocusedId(ed.blockId);
  }, []);

  const discardDraft = useCallback(() => {
    const d = draftStateRef.current;
    draftStateRef.current = null;
    setDraft(null);
    setSuggest(null);
    setSigilMenu(null);
    if (d?.anchorId) setFocusedId(d.anchorId);
  }, []);

  // Focus + selection restore for the editing textarea.
  useLayoutEffect(() => {
    if (!edit) return;
    const el = editRef.current;
    if (!el) return;
    autoSizeTextarea(el);
    if (document.activeElement !== el) el.focus();
    if (el.selectionStart !== edit.selStart || el.selectionEnd !== edit.selEnd) {
      el.setSelectionRange(edit.selStart, edit.selEnd);
    }
  }, [edit?.blockId, edit?.selStart, edit?.selEnd, edit?.text]);

  // Focus + selection restore for the draft textarea.
  useLayoutEffect(() => {
    if (!draft) return;
    const el = draftRef.current;
    if (!el) return;
    autoSizeTextarea(el);
    if (document.activeElement !== el) el.focus();
    if (el.selectionStart !== draft.selStart || el.selectionEnd !== draft.selEnd) {
      el.setSelectionRange(draft.selStart, draft.selEnd);
    }
  }, [draft?.key, draft?.text, draft?.selStart, draft?.selEnd]);

  // ---- autocomplete ------------------------------------------------------

  const detectSuggest = useCallback((target: "edit" | "draft", text: string, caret: number, el: HTMLTextAreaElement) => {
    const before = text.slice(0, caret);
    const m = /(!?)\[\[([^\[\]\n]*)$/.exec(before);
    if (!m) {
      suggestSeq.current++;
      setSuggest((prev) => (prev && prev.target === target ? null : prev));
      return;
    }
    const mode = m[1] === "!" ? "embed" : "link";
    const query = m[2];
    const from = caret - m[0].length;
    const rect = caretRect(el, caret);
    const seq = ++suggestSeq.current;
    const api = appRef.current.backend.thought;
    void api
      .suggestLinks(query, 12)
      .then((items) => {
        if (suggestSeq.current !== seq) return;
        setSuggest({
          target,
          mode,
          from,
          to: caret,
          query,
          items,
          index: 0,
          rect: { left: rect.left, top: rect.top, bottom: rect.bottom },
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
    const isEdit = s.target === "edit";
    const raw = item ? item.target : s.query.trim();
    if (!raw) return;
    const insert = `${s.mode === "embed" ? "![[" : "[["}${raw}]]`;
    const from = s.from;
    let to = s.to;
    if (isEdit) {
      const st = editStateRef.current;
      if (!st) return;
      const text = st.text;
      if (text.slice(to, to + 2) === "]]") to += 2;
      const newText = text.slice(0, from) + insert + text.slice(to);
      const caret = from + insert.length;
      const next: EditState = { ...st, text: newText, selStart: caret, selEnd: caret };
      editStateRef.current = next;
      setEdit(next);
    } else {
      const st = draftStateRef.current;
      if (!st) return;
      const text = st.text;
      if (text.slice(to, to + 2) === "]]") to += 2;
      const newText = text.slice(0, from) + insert + text.slice(to);
      const caret = from + insert.length;
      const next: DraftState = { ...st, text: newText, selStart: caret, selEnd: caret };
      draftStateRef.current = next;
      setDraft(next);
    }
    const caret = from + insert.length;
    setSuggest(null);
    suggestSeq.current++;
    requestAnimationFrame(() => {
      const el = isEdit ? editRef.current : draftRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(caret, caret);
        autoSizeTextarea(el);
      }
    });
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
    (e: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
      const s = suggestRef.current;
      if (!s) return false;
      const total = s.items.length + (canCreateFrom(s) ? 1 : 0);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSuggest((cur) => (cur ? { ...cur, index: (cur.index + 1) % Math.max(1, total) } : cur));
        return true;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSuggest((cur) => (cur ? { ...cur, index: (cur.index - 1 + Math.max(1, total)) % Math.max(1, total) } : cur));
        return true;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pickActiveSuggestion();
        return true;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSuggest(null);
        return true;
      }
      return false;
    },
    [canCreateFrom, pickActiveSuggestion],
  );

  // ---- selection toolbar -------------------------------------------------

  const updateSelectionRect = useCallback((el: HTMLTextAreaElement, selStart: number, selEnd: number) => {
    if (selEnd <= selStart) {
      setSelRect(null);
      return;
    }
    const a = caretRect(el, selStart);
    const b = caretRect(el, selEnd);
    const left = a.top === b.top ? (a.left + b.left + 8) / 2 : a.left + 24;
    setSelRect({ left, top: a.top, bottom: Math.max(a.bottom, b.bottom) });
  }, []);

  const syncSelection = useCallback((e: { currentTarget: HTMLTextAreaElement }) => {
    const el = e.currentTarget;
    const ed = editStateRef.current;
    if (!ed) return;
    if (ed.selStart !== el.selectionStart || ed.selEnd !== el.selectionEnd) {
      const next = { ...ed, selStart: el.selectionStart, selEnd: el.selectionEnd };
      editStateRef.current = next;
      setEdit(next);
    }
    updateSelectionRect(el, el.selectionStart, el.selectionEnd);
  }, [updateSelectionRect]);

  useEffect(() => {
    if (!edit) return;
    const onSel = () => {
      const el = editRef.current;
      if (!el || document.activeElement !== el) return;
      syncSelection({ currentTarget: el });
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [edit?.blockId, syncSelection]);

  const applyMarkFromToolbar = useCallback(async (kind: MarkKind, color?: string | null) => {
    const ed = editStateRef.current;
    if (!ed) return;
    const text = ed.text;
    const selStart = ed.selStart;
    const selEnd = ed.selEnd;
    if (selEnd <= selStart) return;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    const startByte = utf16ToByte(text, selStart);
    const endByte = utf16ToByte(text, selEnd);
    let local: ReturnType<typeof toggleMarkAt> = null;
    if (color === "none") {
      const existing = parseMarks(text).find((m) => m.kind === kind && m.start <= startByte && m.end >= endByte);
      if (!existing) return;
      local = toggleMarkAt(text, selStart, selEnd, kind, existing.color ?? null);
    } else {
      local = toggleMarkAt(text, selStart, selEnd, kind, color ?? null);
    }
    if (!local) return;
    let wrapText: string | null = null;
    try {
      wrapText = applyMark(text, startByte, endByte, kind, color === "none" ? null : color ?? null);
    } catch {
      wrapText = null;
    }
    try {
      let saved: ThoughtBlockView;
      if (wrapText !== null && local.text === wrapText && color !== "none") {
        saved = await api.markBlock(nid, ed.blockId, startByte, endByte, kind, color ?? null);
      } else {
        saved = await api.editBlock(nid, ed.blockId, local.text);
      }
      const next: EditState = { blockId: ed.blockId, text: saved.text, initial: saved.text, selStart: local.selStart, selEnd: local.selEnd };
      editStateRef.current = next;
      setEdit(next);
      setSuggest(null);
      setSelRect(null);
      await refresh();
      requestAnimationFrame(() => {
        const el = editRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(local!.selStart, local!.selEnd);
          autoSizeTextarea(el);
        }
      });
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, [refresh]);

  useEffect(() => {
    const onHighlight = () => {
      const ed = editStateRef.current;
      if (ed && ed.selEnd > ed.selStart) void applyMarkFromToolbar("highlight", "amber");
    };
    window.addEventListener("aswattha:highlight-amber", onHighlight);
    return () => window.removeEventListener("aswattha:highlight-amber", onHighlight);
  }, [applyMarkFromToolbar]);

  const applyLinkFromToolbar = useCallback(async (url: string) => {
    const ed = editStateRef.current;
    if (!ed) return;
    const text = ed.text;
    const selStart = ed.selStart;
    const selEnd = ed.selEnd;
    if (selEnd <= selStart) return;
    const nid = noteIdRef.current;
    const api = appRef.current.backend.thought;
    const startByte = utf16ToByte(text, selStart);
    const endByte = utf16ToByte(text, selEnd);
    try {
      let saved: ThoughtBlockView;
      let selFrom: number;
      let selTo: number;
      if (url.startsWith("[[") && url.endsWith("]]")) {
        const target = url.slice(2, -2).trim();
        if (!target) return;
        const sel = text.slice(selStart, selEnd);
        const newText = applyWikilink(text, startByte, endByte, target);
        const labeled = sel.trim() !== target;
        selFrom = selStart + 2 + (labeled ? target.length + 1 : 0);
        selTo = selFrom + sel.length;
        saved = await api.editBlock(nid, ed.blockId, newText);
      } else {
        const local = applyLinkAt(text, selStart, selEnd, url);
        if (!local) return;
        const wrapText = applyLink(text, startByte, endByte, url);
        if (local.text === wrapText) saved = await api.markLink(nid, ed.blockId, startByte, endByte, url);
        else saved = await api.editBlock(nid, ed.blockId, local.text);
        selFrom = local.selStart;
        selTo = local.selEnd;
      }
      const next: EditState = { blockId: ed.blockId, text: saved.text, initial: saved.text, selStart: selFrom, selEnd: selTo };
      editStateRef.current = next;
      setEdit(next);
      setSuggest(null);
      setSelRect(null);
      await refresh();
      requestAnimationFrame(() => {
        const el = editRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(selFrom, selTo);
          autoSizeTextarea(el);
        }
      });
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, [refresh]);

  const insertPair = useCallback((kind: "bold" | "italic" | "code") => {
    const ed = editStateRef.current;
    const el = editRef.current;
    if (!ed || !el) return;
    const text = ed.text;
    const a = el.selectionStart;
    const b = el.selectionEnd;
    const marker = kind === "bold" ? "**" : kind === "italic" ? "*" : "`";
    const newText = text.slice(0, a) + marker + marker + text.slice(b);
    const caret = a + marker.length;
    const next: EditState = { ...ed, text: newText, selStart: caret, selEnd: caret };
    editStateRef.current = next;
    setEdit(next);
    requestAnimationFrame(() => {
      const t = editRef.current;
      if (t) {
        t.focus();
        t.setSelectionRange(caret, caret);
        autoSizeTextarea(t);
      }
    });
  }, []);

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
    appRef.current.toast(ok ? `Anchor copied · ${anchor}` : `Anchor: ${anchor}`, ok ? "ok" : "info");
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
    try {
      window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      appRef.current.toast(url, "info");
    }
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
          appRef.current.toast("Anchor not found", "error");
          return;
        }
        const created = await appRef.current.newNote({ title });
        if (created) appRef.current.toast(`Created “${title}”`, "ok");
        return;
      }
      appRef.current.toast(`Anchor not found · ${target}`, "error");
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

  const indentFromBlock = useCallback(async (block: ThoughtBlockView) => {
    await commitEdit();
    await commitDraft();
    try {
      await appRef.current.backend.thought.indentBlock(noteIdRef.current, block.id);
      await refresh();
      setFocusedId(block.id);
    } catch (e) {
      appRef.current.toast(errText(e), "info");
    }
  }, [commitDraft, commitEdit, refresh]);

  const outdentFromBlock = useCallback(async (block: ThoughtBlockView) => {
    await commitEdit();
    await commitDraft();
    try {
      await appRef.current.backend.thought.outdentBlock(noteIdRef.current, block.id);
      await refresh();
      setFocusedId(block.id);
    } catch (e) {
      appRef.current.toast(errText(e), "info");
    }
  }, [commitDraft, commitEdit, refresh]);

  const splitSentencesOfBlock = useCallback(async (block: ThoughtBlockView) => {
    await commitEdit();
    await commitDraft();
    try {
      const views = await appRef.current.backend.thought.splitSentences(noteIdRef.current, block.id);
      await refresh();
      if (views.length > 1) appRef.current.toast(`Split into ${views.length} sentence blocks`, "ok");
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
      await appRef.current.backend.thought.deleteBlock(noteIdRef.current, block.id);
      await refresh();
      appRef.current.toast("Block deleted · children moved up", "info");
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, [refresh]);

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
    const el = draftRef.current;
    if (!d || !el) return;
    const rect = el.getBoundingClientRect();
    setSigilMenu({
      target: "draft",
      x: rect.left,
      y: rect.bottom + 6,
      current: parseSigil(d.text).kind,
    });
  }, []);

  const pickSigil = useCallback(async (kind: BlockKind) => {
    const menu = sigilRef.current;
    if (!menu) return;
    setSigilMenu(null);
    if (menu.target === "draft") {
      const d = draftStateRef.current;
      if (!d) return;
      const nextText = applySigil(d.text, kind);
      const next: DraftState = { ...d, text: nextText, selStart: nextText.length, selEnd: nextText.length };
      draftStateRef.current = next;
      setDraft(next);
      requestAnimationFrame(() => {
        const el = draftRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextText.length, nextText.length);
          autoSizeTextarea(el);
        }
      });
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
      if (kind === "branch" || kind === "branch_span") {
        if (!block.parent) {
          const prev = prevSiblingOf(treeRef.current, blockId);
          if (!prev) {
            appRef.current.toast("A branch needs a previous block to branch from", "info");
            return;
          }
          await api.indentBlock(nid, blockId);
        }
      }
      await api.setKind(nid, blockId, kind);
      await refresh();
    } catch (e) {
      appRef.current.toast(errText(e), "error");
    }
  }, [refresh]);

  // ---- textarea handlers -------------------------------------------------

  const onEditChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target;
    const ed = editStateRef.current;
    if (!ed) return;
    const next: EditState = { ...ed, text: el.value, selStart: el.selectionStart, selEnd: el.selectionEnd };
    editStateRef.current = next;
    setEdit(next);
    autoSizeTextarea(el);
    detectSuggest("edit", el.value, el.selectionStart, el);
    updateSelectionRect(el, el.selectionStart, el.selectionEnd);
  };

  const enterInEdit = useCallback(async (block: ThoughtBlockView) => {
    const ed = editStateRef.current;
    const el = editRef.current;
    if (!ed || !el) return;
    const selStart = el.selectionStart;
    const selEnd = el.selectionEnd;
    if (selStart !== selEnd) {
      await commitEdit();
      return;
    }
    const text = ed.text;
    const before = text.slice(0, selStart);
    const after = text.slice(selStart);
    if (before.trim() && after.trim()) {
      editStateRef.current = null;
      setEdit(null);
      setSuggest(null);
      setSelRect(null);
      try {
        const [, second] = await appRef.current.backend.thought.splitBlock(noteIdRef.current, ed.blockId, utf16ToChar(text, selStart));
        await refresh();
        await startEditById(second.id, 0);
      } catch (err) {
        appRef.current.toast(errText(err), "error");
        await refresh();
      }
      return;
    }
    const id = await commitEdit();
    if (id) await openDraft("sibling", id);
    void block;
  }, [commitEdit, openDraft, refresh, startEditById]);

  const branchChildFromEdit = useCallback(async (block: ThoughtBlockView) => {
    const id = await commitEdit();
    await openDraft("child", id ?? block.id);
  }, [commitEdit, openDraft]);

  const outdentFromEdit = useCallback(async (block: ThoughtBlockView) => {
    await commitEdit();
    try {
      await appRef.current.backend.thought.outdentBlock(noteIdRef.current, block.id);
      await refresh();
      setFocusedId(block.id);
    } catch (e) {
      appRef.current.toast(errText(e), "info");
    }
  }, [commitEdit, refresh]);

  const onEditKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>, block: ThoughtBlockView) => {
    const mod = e.metaKey || e.ctrlKey;
    if (handleSuggestKey(e)) return;
    if (mod && (e.key.toLowerCase() === "b" || e.key.toLowerCase() === "i" || e.key.toLowerCase() === "e")) {
      e.preventDefault();
      const kind = e.key.toLowerCase() === "b" ? "bold" : e.key.toLowerCase() === "i" ? "italic" : "code";
      const el = e.currentTarget;
      if (el.selectionEnd > el.selectionStart) void applyMarkFromToolbar(kind, null);
      else insertPair(kind);
      return;
    }
    if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      const el = e.currentTarget;
      if (el.selectionEnd > el.selectionStart) {
        syncSelection({ currentTarget: el });
        setLinkSignal((v) => v + 1);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (selRect) {
        setSelRect(null);
        return;
      }
      cancelEdit();
      return;
    }
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      void branchChildFromEdit(block);
      return;
    }
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      void outdentFromEdit(block);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void enterInEdit(block);
    }
  };

  const onDraftChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target;
    const d = draftStateRef.current;
    if (!d) return;
    const next: DraftState = { ...d, text: el.value, selStart: el.selectionStart, selEnd: el.selectionEnd };
    draftStateRef.current = next;
    setDraft(next);
    autoSizeTextarea(el);
    detectSuggest("draft", el.value, el.selectionStart, el);
  };

  const onDraftKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const d = draftStateRef.current;
    if (!d) return;
    if (handleSuggestKey(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (sigilRef.current) {
        setSigilMenu(null);
        return;
      }
      discardDraft();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!d.text.trim()) {
        openSigilMenuForDraft();
        return;
      }
      void (async () => {
        const created = await commitDraft();
        if (created) await openDraft("sibling", created);
      })();
      return;
    }
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      if (!d.text.trim()) {
        openSigilMenuForDraft();
        return;
      }
      void (async () => {
        const created = await commitDraft();
        if (created) await openDraft("child", created);
      })();
      return;
    }
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      if (d.mode === "child") void commitDraft({ asSibling: true });
      else discardDraft();
    }
  };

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

  const renderDisplay = (block: ThoughtBlockView, kind: BlockKind, sigil: string, body: string) => {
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
    return (
      <>
        {kind !== "plain" && (
          <button
            type="button"
            className={`ts-kind-chip ts-kind-${kind}`}
            data-action="kind"
            title={`${sigilDef(kind)?.label ?? kind} — change block kind`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              void openSigilMenuForBlock(block, e);
            }}
          >
            {sigil}
          </button>
        )}
        <span className="ts-text">
          <InlineText text={body} ctx={ctx} />
        </span>
      </>
    );
  };

  const renderEditArea = (block: ThoughtBlockView) => {
    if (!edit) return null;
    return (
      <textarea
        ref={editRef}
        className="ts-edit"
        data-edit-block={block.id}
        aria-label={`Edit block ${shortBlockId(block.id)}`}
        value={edit.text}
        rows={1}
        spellCheck={false}
        onChange={onEditChange}
        onKeyDown={(e) => onEditKeyDown(e, block)}
        onKeyUp={syncSelection}
        onClick={syncSelection}
        onSelect={syncSelection}
        onMouseUp={syncSelection}
        onInput={(e) => autoSizeTextarea(e.currentTarget)}
        onBlur={(e) => {
          if (isInsidePopover(e.relatedTarget)) return;
          void commitEdit();
        }}
      />
    );
  };

  const renderDraftRow = (depth: number): ReactNode => {
    const d = draft;
    if (!d) return null;
    return (
      <div
        key={d.key}
        className="ts-row ts-draft"
        data-draft-mode={d.mode}
        data-depth={depth}
        style={{ "--depth": depth } as CSSProperties}
      >
        <div className="ts-gutter">
          <span className="ts-id ts-id-new">new</span>
        </div>
        <div className="ts-main">
          {Array.from({ length: depth }).map((_, i) => (
            <span key={i} className="ts-guide" style={{ left: 8 + i * 22 }} />
          ))}
          <div className="ts-lead">{depth > 0 ? <span className="ts-branch-glyph" aria-hidden>↳</span> : <span className="ts-dot" aria-hidden />}</div>
          <div className="ts-content">
            <textarea
              ref={draftRef}
              className="ts-edit ts-draft-input"
              data-draft-input
              aria-label="New block"
              value={d.text}
              rows={1}
              spellCheck={false}
              placeholder={d.mode === "child" ? "Branch a thought… (Tab for kinds)" : "Write a sentence… (Tab for kinds)"}
              onChange={onDraftChange}
              onKeyDown={onDraftKeyDown}
              onInput={(e) => autoSizeTextarea(e.currentTarget)}
              onBlur={(e) => {
                if (isInsidePopover(e.relatedTarget)) return;
                void commitDraft();
              }}
            />
          </div>
        </div>
      </div>
    );
  };

  const renderRow = (node: BlockTreeNode, depth: number): ReactNode => {
    const block = node.block;
    const isFolded = folded.has(block.id);
    const hasKids = node.children.length > 0;
    const isEditing = edit?.blockId === block.id;
    const kind = blockKind(block);
    const sigil = blockSigil(block);
    const body = blockBody(block);
    const canIndent = prevSiblingOf(tree, block.id) !== null;
    const splitBody = kind === "heading" ? parseSigil(block.text).body : block.text;
    const canSplit = splitSentences(splitBody).length > 1;
    const histEntries = historyEntries.get(block.id) ?? [];
    const draftChild = draft && draft.mode === "child" && draft.anchorId === block.id;
    const draftSibling = draft && draft.mode === "sibling" && draft.anchorId === block.id;
    const inChain = chainIds.has(block.id);
    const hiddenDesc = hasKids ? countDescendants(node) : 0;
    return (
      <Fragment key={block.id}>
        <div
          className={`ts-row ${isEditing ? "editing" : ""} ${focusedId === block.id ? "focused" : ""} ${
            flashId === block.id ? "flash" : ""
          } ${kind !== "plain" ? `kind-${kind}` : ""} ${inChain ? "chain" : ""}`}
          data-block-id={block.id}
          data-depth={depth}
          data-kind={kind}
          style={{ "--depth": depth } as CSSProperties}
          tabIndex={0}
          ref={(el) => {
            if (el) rowRefs.current.set(block.id, el);
            else rowRefs.current.delete(block.id);
          }}
          onKeyDown={(e) => onRowKeyDown(e, block)}
          onFocus={(e) => {
            if (e.target === e.currentTarget) setFocusedId(block.id);
          }}
          onClick={(e) => {
            if (isEditing) return;
            const target = e.target as HTMLElement;
            if (target.closest("a,button,.ts-embed,.ts-edit,.ts-draft")) return;
            void startEdit(block);
          }}
        >
          <div className="ts-gutter">
            <button
              type="button"
              className={`ts-id ${copiedId === block.id ? "copied" : ""}`}
              data-action="copy-id"
              title={`Copy anchor · ${block.id}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                void copyAnchor(block.id);
              }}
            >
              {copiedId === block.id ? <CopyGlyph size={11} /> : <span>^{shortBlockId(block.id)}</span>}
            </button>
            {histEntries.length > 0 && (
              <div className="ts-hist" aria-label="Block history">
                {histEntries.map((entry, k) => {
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
                        onShowMoment?.(
                          block.id,
                          entry.moment,
                          Math.min(rect.right + 10, Math.max(12, window.innerWidth - 356)),
                          Math.max(64, Math.min(rect.top - 8, window.innerHeight - 280)),
                        );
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
              <span key={i} className="ts-guide" style={{ left: 8 + i * 22 }} />
            ))}
            <div className="ts-lead">
              {hasKids ? (
                <button
                  type="button"
                  className={`ts-fold ${isFolded ? "folded" : ""}`}
                  data-action="fold"
                  aria-expanded={!isFolded}
                  aria-label={isFolded ? `Unfold ${node.children.length} branches` : `Fold ${node.children.length} branches`}
                  title={isFolded ? "Unfold branches" : "Fold branches"}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleFold(block.id);
                  }}
                >
                  <ChevronGlyph dir={isFolded ? "right" : "down"} size={10} />
                  <span className="ts-fold-count">{node.children.length}</span>
                </button>
              ) : depth > 0 ? (
                <span className="ts-branch-glyph" aria-hidden>
                  ↳
                </span>
              ) : (
                <span className="ts-dot" aria-hidden />
              )}
            </div>
            <div className="ts-content">
              {isEditing ? renderEditArea(block) : renderDisplay(block, kind, sigil, body)}
              {isFolded && hasKids && (
                <div className="ts-fold-wrap">
                  <button
                    type="button"
                    className="fold-chip"
                    data-action="unfold"
                    title="Unfold this branch"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleFold(block.id);
                    }}
                  >
                    <ChevronGlyph dir="down" size={10} />
                    <span>
                      {hiddenDesc} deeper · folded
                    </span>
                  </button>
                </div>
              )}
            </div>
            <div className="ts-actions">
              <button
                type="button"
                className="ts-act"
                data-action="branch"
                title="Branch a child block (Tab)"
                aria-label="Branch a child block"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  void branchFromBlock(block);
                }}
              >
                <PlusGlyph size={12} />
                <BranchGlyph size={12} />
              </button>
              {canIndent && (
                <button
                  type="button"
                  className="ts-act"
                  data-action="indent"
                  title="Indent under previous sibling"
                  aria-label="Indent under previous sibling"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void indentFromBlock(block);
                  }}
                >
                  <IndentGlyph size={12} />
                </button>
              )}
              {depth > 0 && (
                <button
                  type="button"
                  className="ts-act"
                  data-action="outdent"
                  title="Outdent (Shift+Tab)"
                  aria-label="Outdent"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void outdentFromBlock(block);
                  }}
                >
                  <OutdentGlyph size={12} />
                </button>
              )}
              {canSplit && (
                <button
                  type="button"
                  className="ts-act"
                  data-action="split-sentences"
                  title="Split into sentence blocks"
                  aria-label="Split into sentence blocks"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void splitSentencesOfBlock(block);
                  }}
                >
                  <SplitGlyph size={12} />
                </button>
              )}
              {kind === "plain" && (
                <button
                  type="button"
                  className="ts-act"
                  data-action="sigil"
                  title="Block kind — sigils"
                  aria-label="Block kind"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void openSigilMenuForBlock(block, e);
                  }}
                >
                  <span className="ts-act-glyph">¶</span>
                </button>
              )}
              <button
                type="button"
                className="ts-act ts-act-danger"
                data-action="delete"
                title="Delete block"
                aria-label="Delete block"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  void deleteBlock(block);
                }}
              >
                <TrashGlyph size={12} />
              </button>
            </div>
          </div>
        </div>
        {!isFolded && node.children.map((c) => renderRow(c, depth + 1))}
        {draftChild && renderDraftRow(depth + 1)}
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
  const crumbDepth = activePath.length - 1;

  return (
    <div className={`ts-shell ${active ? "active" : ""}`} data-note-id={noteId}>
      {crumbParent && (
        <div className="ts-crumb show" role="navigation" aria-label="Branch path" data-testid="branch-crumb">
          <span className="bc-txt">
            ↳ branch · depth {crumbDepth} · from <b>“{plainPreview(blockBody(crumbParent), 46)}”</b>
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
      )}

      <div className="ts-stream" ref={streamRef}>
        {tree.roots.length === 0 ? (
          draft && draft.mode === "root" ? (
            renderDraftRow(0)
          ) : (
            <div className="ts-empty">
              <div className="ts-empty-title">A sentence is a block.</div>
              <p>
                Every block can branch into the thought that follows from it. Write the first one — <kbd>Tab</kbd> branches
                deeper, <kbd>Shift</kbd>+<kbd>Tab</kbd> climbs back up.
              </p>
              <button type="button" className="pill-ink" data-action="start-writing" onClick={() => void openDraft("root", null)}>
                Start writing
              </button>
            </div>
          )
        ) : (
          <>
            {tree.roots.map((r) => renderRow(r, 0))}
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

      {selRect && edit && !suggest && (
        <MarkToolbar
          rect={selRect}
          existingLinkUrl={linkUrlAt(edit.text, edit.selStart, edit.selEnd)}
          onApply={(kind, color) => void applyMarkFromToolbar(kind, color)}
          onApplyLink={(url) => void applyLinkFromToolbar(url)}
          onClose={() => {
            setSelRect(null);
            editRef.current?.focus();
          }}
          linkSignal={linkSignal}
        />
      )}

      {showSuggest && suggest && (
        <LinkSuggest
          mode={suggest.mode}
          query={suggest.query}
          items={suggest.items}
          index={suggest.index}
          rect={suggest.rect}
          onHover={(i) => setSuggest((s) => (s ? { ...s, index: i } : s))}
          onPick={(item) => applySuggestion(suggest, item)}
        />
      )}

      {sigilMenu && (
        <SigilMenu
          x={sigilMenu.x}
          y={sigilMenu.y}
          current={sigilMenu.current}
          onPick={(kind) => void pickSigil(kind)}
          onClose={() => setSigilMenu(null)}
        />
      )}
    </div>
  );
}
