// Thought-stream operations over the demo vault — a TypeScript mirror of the
// aswattha-core sentence-block tree (tree.rs, marks.rs, embeds.rs, reference.rs)
// so the block editor works in the browser demo exactly as it does against the
// Rust core in the Tauri app.

import type { BlockLinkKind, BlockLinkView, LinkOrigin, SourceRef } from "../lib/types";
import { applyLink, applyMark, stripMarks } from "./marks";
import { analyseFlow } from "./flowInfer";
import { headingText, parseOutline, renderOutline, type OutlineBlock } from "./outline";
import {
  anchorKey,
  blockHeading,
  extractReferences,
  headingMatches,
  parseSyntax,
  referenceSyntax,
  slugify,
} from "./reference";
import { splitSentences } from "./sentences";
import {
  blockKind,
  blockStep,
  parseBlockKind,
  parseSigil,
  type BlockKind,
} from "./sigils";
import { rankLinkSuggestions, resolveNoteLoose } from "./suggest";
import type {
  BlockTreeNode,
  BlockTreeView,
  SectionView,
  EmbedView,
  LinkSuggestion,
  MarkKind,
  Reference,
  ReferenceStatus,
  ResolvedReference,
  ThoughtBackend,
  ThoughtBlockView,
} from "./types";

const MAX_EMBED_DEPTH = 8;

export interface DemoThoughtMoment {
  id: string;
  take_id: string;
  block_id: string;
  text: string;
  kind: "manual" | "auto";
  label?: string | null;
  created_at: number;
}

export interface DemoThoughtTake {
  id: string;
  label: string | null;
  status: string;
  parent_take_id: string | null;
  fan_position: number;
  created_at: number;
  updated_at: number;
  text: string;
}

export interface DemoThoughtBlock {
  id: string;
  text: string;
  updated_at: number;
  takes?: DemoThoughtTake[];
  default_take?: string;
  chosen_take?: string;
  parent?: string | null;
  order_key?: string;
  kind?: BlockKind;
  step?: number | null;
  source_refs?: SourceRef[];
  /** W63 — the stream section this thought is grouped under. */
  section?: string | null;
  /** W64 — a quote's synthesis in the writer's own words (never merged). */
  synthesis?: string | null;
}

/** W63 — a named, ordered part of a stream. */
export interface DemoSection {
  id: string;
  name: string;
  summary?: string | null;
  created_at: number;
  updated_at: number;
}

export interface DemoThoughtNote {
  id: string;
  path: string;
  title: string;
  aliases: string[];
  created_ms: number;
  updated_ms: number;
  blocks: DemoThoughtBlock[];
  /** Deleted blocks kept for undo: where they sat and the children they leave behind. */
  trash?: Record<string, { index: number; children: string[]; block: DemoThoughtBlock }>;
  moments: DemoThoughtMoment[];
  tags?: string[];
  /** W63 — named sections of the stream. */
  sections?: DemoSection[];
  noteMoments: {
    id: string;
    kind: "manual" | "auto";
    label?: string | null;
    created_at: number;
    entries: { block_id: string; take_id: string; position: number; moment_id: string }[];
  }[];
}

export interface DemoThoughtHost {
  notes(): DemoThoughtNote[];
  nextId(prefix: string): string;
  now(): number;
  folded: Map<string, Set<string>>;
  /** W63 — create a stream from a thought (promote / synthesise). */
  createStream?(input: { title: string; body: string; tags?: string[] }): { id: string; title: string };
}

export function demoTakeOf(blockId: string): string {
  return `tak_${blockId.slice(4)}`;
}

function isSingleBlock(text: string): boolean {
  if (!text.trim() || text.includes("\r")) return false;
  // Balanced fences: an unclosed fence would swallow the next block.
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (fence) {
      if (trimmed.startsWith(fence) && trimmed.slice(fence.length).trim() === "") fence = null;
      continue;
    }
    const m = /^(`{3,}|~{3,})/.exec(trimmed);
    if (m && !(m[1][0] === "`" && trimmed.slice(m[1].length).includes("`"))) fence = m[1];
  }
  if (fence) return false;
  const parsed = parseOutline(text);
  return parsed.length === 1 && parsed[0].depth === 0 && parsed[0].text === text;
}

export type DemoThoughtBackend = ThoughtBackend & {
  /** Synchronous embed expansion for the demo readNote path. */
  embedsSync(noteId: string): EmbedView[];
  /** W64 — demo mirror of the quote thought form. */
  setSynthesis(noteId: string, blockId: string, text: string | null): Promise<ThoughtBlockView>;
  insertQuote(
    noteId: string,
    text: string,
    source: SourceRef | null,
    synthesis: string | null,
    after?: string | null,
  ): Promise<ThoughtBlockView>;
  quoteBlock(noteId: string, blockId: string, source: SourceRef | null): Promise<ThoughtBlockView>;
  /** W49 — demo mirror of the core's block-link operations. */
  blockLinks(noteId: string): Promise<BlockLinkView[]>;
  setBlockLink(noteId: string, from: string, to: string, kind: BlockLinkKind, origin?: LinkOrigin): Promise<BlockLinkView>;
  clearBlockLink(noteId: string, from: string, kind: BlockLinkKind): Promise<boolean>;
  confirmBlockLink(noteId: string, edgeId: string): Promise<BlockLinkView>;
};

export function createDemoThought(host: DemoThoughtHost): DemoThoughtBackend {
  const takeOf = (blockId: string) => demoTakeOf(blockId);
  // W49 — explicit block links per note (the writer's decisions); inferred
  // links are recomputed from the blocks on every tree read.
  const explicitLinks = new Map<string, BlockLinkView[]>();

  function chosenTake(block: DemoThoughtBlock): DemoThoughtTake | null {
    const takes = block.takes;
    if (!takes || !takes.length) return null;
    return takes.find((t) => t.id === block.chosen_take) ?? takes.find((t) => t.id === block.default_take) ?? takes[0];
  }

  function takeIdOf(block: DemoThoughtBlock): string {
    return chosenTake(block)?.id ?? takeOf(block.id);
  }

  function blockText(block: DemoThoughtBlock): string {
    return chosenTake(block)?.text ?? block.text;
  }

  function writeBlockText(block: DemoThoughtBlock, text: string, at: number): void {
    const take = chosenTake(block);
    if (take) {
      take.text = text;
      take.updated_at = at;
      block.chosen_take = take.id;
    }
    block.text = text;
    block.updated_at = at;
  }

  function newBlock(id: string, text: string, at: number, extra: Partial<DemoThoughtBlock> = {}): DemoThoughtBlock {
    const takeId = takeOf(id);
    return {
      id,
      text,
      updated_at: at,
      takes: [
        {
          id: takeId,
          label: null,
          status: "active",
          parent_take_id: null,
          fan_position: 0,
          created_at: at,
          updated_at: at,
          text,
        },
      ],
      default_take: takeId,
      chosen_take: takeId,
      ...extra,
    };
  }

  function findNote(query: string): DemoThoughtNote {
    const note = resolveNoteLoose(host.notes(), query);
    if (!note) throw new Error(`note not found: ${query}`);
    return note;
  }

  function effectiveParent(note: DemoThoughtNote, blockId: string): string | null {
    const byId = new Map(note.blocks.map((b) => [b.id, b]));
    const meta = byId.get(blockId);
    const p = meta?.parent;
    if (!p || p === blockId || !byId.has(p)) return null;
    const seen = new Set<string>();
    let cur = blockId;
    while (cur) {
      if (seen.has(cur)) return null;
      seen.add(cur);
      const m = byId.get(cur);
      if (!m) break;
      const pp = m.parent;
      if (pp && pp !== cur && byId.has(pp)) {
        if (pp === blockId) return null;
        cur = pp;
      } else {
        return p;
      }
    }
    return null;
  }

  function depthOf(note: DemoThoughtNote, blockId: string): number {
    let depth = 0;
    let cur = effectiveParent(note, blockId);
    const seen = new Set<string>([blockId]);
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      depth++;
      cur = effectiveParent(note, cur);
    }
    return depth;
  }

  function childrenOf(note: DemoThoughtNote, parentId: string | null): DemoThoughtBlock[] {
    return note.blocks.filter((b) => effectiveParent(note, b.id) === parentId);
  }

  function siblingsOf(note: DemoThoughtNote, blockId: string): DemoThoughtBlock[] {
    return childrenOf(note, effectiveParent(note, blockId));
  }

  function resolveBlock(note: DemoThoughtNote, query: string): DemoThoughtBlock | null {
    const q = query.trim().replace(/^\^/, "");
    if (!q) return null;
    const exact = note.blocks.find((b) => b.id === q);
    if (exact) return exact;
    const matches = note.blocks.filter((b) => b.id.startsWith(q));
    return matches.length === 1 ? matches[0] : null;
  }

  function reseedOrderKeys(note: DemoThoughtNote): void {
    const counters = new Map<string | null, number>();
    for (const b of note.blocks) {
      const parent = effectiveParent(note, b.id);
      const n = (counters.get(parent) ?? 0) + 1;
      counters.set(parent, n);
      b.order_key = String(n).padStart(6, "0");
    }
  }

  function subtreeIds(note: DemoThoughtNote, blockId: string): string[] {
    const out: string[] = [];
    const walk = (id: string, seen: Set<string>) => {
      if (seen.has(id)) return;
      seen.add(id);
      out.push(id);
      for (const child of note.blocks) {
        if (effectiveParent(note, child.id) === id) walk(child.id, seen);
      }
    };
    walk(blockId, new Set());
    return out;
  }

  /** Rebuild flat order as the depth-first pre-order traversal of the tree. */
  function rebuildFlatOrder(note: DemoThoughtNote): void {
    const byId = new Map(note.blocks.map((b) => [b.id, b]));
    const roots = note.blocks.filter((b) => effectiveParent(note, b.id) === null);
    const out: DemoThoughtBlock[] = [];
    const seen = new Set<string>();
    const visit = (b: DemoThoughtBlock) => {
      if (seen.has(b.id)) return;
      seen.add(b.id);
      out.push(b);
      for (const child of note.blocks) {
        if (effectiveParent(note, child.id) === b.id) visit(child);
      }
    };
    for (const r of roots) visit(r);
    for (const b of note.blocks) {
      if (!seen.has(b.id) && byId.has(b.id)) visit(b);
    }
    note.blocks = out;
  }

  function blockView(note: DemoThoughtNote, block: DemoThoughtBlock): ThoughtBlockView {
    const position = note.blocks.indexOf(block);
    const moments = note.moments.filter((m) => m.block_id === block.id);
    const takeId = takeIdOf(block);
    const takes = block.takes && block.takes.length
      ? block.takes.map((t) => ({
          id: t.id,
          label: t.label,
          status: t.status,
          chosen: t.id === takeId,
          text: t.text,
          moment_count: note.moments.filter((m) => m.take_id === t.id).length,
          updated_at: t.updated_at,
        }))
      : [
          {
            id: takeId,
            label: null,
            status: "active",
            chosen: true,
            text: blockText(block),
            moment_count: moments.length,
            updated_at: block.updated_at,
          },
        ];
    return {
      id: block.id,
      position: position === -1 ? 0 : position,
      take_id: takeId,
      text: blockText(block),
      takes,
      moment_count: moments.length,
      updated_at: block.updated_at,
      parent: effectiveParent(note, block.id),
      depth: depthOf(note, block.id),
      order_key: block.order_key ?? "",
      kind: blockKind(block),
      step: blockStep(block),
      links: [],
      source_refs: block.source_refs ?? [],
      section: block.section ?? null,
      synthesis: block.synthesis ?? null,
    };
  }

  function pushBlockMoment(note: DemoThoughtNote, block: DemoThoughtBlock, label: string, at: number): void {
    note.moments.push({
      id: host.nextId("mom"),
      take_id: takeIdOf(block),
      block_id: block.id,
      text: blockText(block),
      kind: "auto",
      label,
      created_at: at,
    });
  }

  function captureNoteMoment(note: DemoThoughtNote, label: string): void {
    const at = host.now();
    const entries = note.blocks.map((b, i) => {
      const takeId = takeIdOf(b);
      const text = blockText(b);
      const moments = note.moments.filter((m) => m.block_id === b.id && m.take_id === takeId);
      const latest = moments[moments.length - 1];
      let momentId: string;
      if (!latest || latest.text !== text) {
        const m: DemoThoughtMoment = {
          id: host.nextId("mom"),
          take_id: takeId,
          block_id: b.id,
          text,
          kind: "auto",
          label: "snapshot",
          created_at: at,
        };
        note.moments.push(m);
        momentId = m.id;
      } else {
        momentId = latest.id;
      }
      return { block_id: b.id, take_id: takeId, position: i, moment_id: momentId };
    });
    note.noteMoments.push({
      id: host.nextId("nmo"),
      kind: "auto",
      label,
      created_at: at,
      entries,
    });
    note.updated_ms = at;
  }

  function touch(note: DemoThoughtNote): void {
    note.updated_ms = host.now();
  }

  function foldedSet(noteId: string): Set<string> {
    let set = host.folded.get(noteId);
    if (!set) {
      set = new Set();
      host.folded.set(noteId, set);
    }
    return set;
  }

  // ----- reference resolution -------------------------------------------

  function unresolved(reference: Reference, status: ReferenceStatus): ResolvedReference {
    return {
      reference,
      note_id: null,
      note_title: null,
      note_path: null,
      block_id: null,
      block_ids: [],
      status,
    };
  }

  function resolvedOk(
    note: DemoThoughtNote,
    reference: Reference,
    blockId: string,
    blockIds: string[],
  ): ResolvedReference {
    return {
      reference,
      note_id: note.id,
      note_title: note.title,
      note_path: note.path,
      block_id: blockId,
      block_ids: blockIds,
      status: "resolved",
    };
  }

  function headingSectionIds(note: DemoThoughtNote, headingId: string): string[] {
    const start = note.blocks.findIndex((b) => b.id === headingId);
    if (start === -1) return [];
    const out: string[] = [];
    for (let i = start; i < note.blocks.length; i++) {
      const b = note.blocks[i];
      if (b.id !== headingId && blockHeading(b.text)) break;
      out.push(b.id);
    }
    return out;
  }

  function resolveAnchorIn(note: DemoThoughtNote, reference: Reference): ResolvedReference {
    if (!reference.anchor) {
      return {
        reference,
        note_id: note.id,
        note_title: note.title,
        note_path: note.path,
        block_id: null,
        block_ids: note.blocks.map((b) => b.id),
        status: "resolved",
      };
    }
    if (reference.anchor.kind === "block") {
      const block = resolveBlock(note, reference.anchor.value);
      if (!block) return unresolved(reference, "block_not_found");
      return resolvedOk(note, reference, block.id, [block.id]);
    }
    const h = reference.anchor.value;
    for (const b of note.blocks) {
      if (headingMatches(b.text, h)) {
        return resolvedOk(note, reference, b.id, headingSectionIds(note, b.id));
      }
    }
    return unresolved(reference, "heading_not_found");
  }

  function resolveReferenceWith(hostNote: DemoThoughtNote, reference: Reference): ResolvedReference {
    if (!reference.target) {
      if (reference.anchor?.kind === "block") {
        const b = reference.anchor.value;
        const local = resolveBlock(hostNote, b);
        if (local) return resolvedOk(hostNote, reference, local.id, [local.id]);
        const notes = host.notes();
        let owner: DemoThoughtNote | null = null;
        for (const n of notes) {
          const hit = n.blocks.find((blk) => blk.id === b);
          if (hit) {
            owner = n;
            break;
          }
        }
        if (!owner) {
          const prefix = b.trim();
          const candidates = notes.filter((n) => n.blocks.some((blk) => blk.id.startsWith(prefix)));
          if (candidates.length === 1) {
            const hit = candidates[0].blocks.find((blk) => blk.id.startsWith(prefix));
            if (hit) {
              owner = candidates[0];
              const view = resolvedOk(owner, reference, hit.id, [hit.id]);
              return view;
            }
          }
          return unresolved(reference, "block_not_found");
        }
        const block = resolveBlock(owner, b);
        if (!block) return unresolved(reference, "block_not_found");
        return resolvedOk(owner, reference, block.id, [block.id]);
      }
      return resolveAnchorIn(hostNote, reference);
    }
    let target = resolveNoteLoose(host.notes(), reference.target);
    if (!target) {
      const q = reference.target.trim().toLowerCase();
      const matchesHost =
        hostNote.id === reference.target.trim() ||
        hostNote.id.toLowerCase().startsWith(q) ||
        hostNote.title.trim().toLowerCase() === q ||
        hostNote.aliases.some((a) => a.trim().toLowerCase() === q) ||
        slugify(hostNote.title) === slugify(reference.target);
      if (matchesHost) target = hostNote;
    }
    if (!target) return unresolved(reference, "note_not_found");
    return resolveAnchorIn(target, reference);
  }

  function resolveReference(fromNoteId: string, target: string): ResolvedReference {
    const hostNote = findNote(fromNoteId);
    const ref = parseSyntax(target);
    if (!ref) throw new Error(`invalid reference: ${target}`);
    return resolveReferenceWith(hostNote, ref);
  }

  // ----- live transclusion ----------------------------------------------

  function expandEmbed(
    hostNote: DemoThoughtNote,
    hostBlockId: string,
    reference: Reference,
    visited: Set<string>,
    depth: number,
  ): EmbedView {
    const resolved = resolveReferenceWith(hostNote, reference);
    const view: EmbedView = {
      host_block_id: hostBlockId,
      raw: referenceSyntax(reference),
      reference,
      status: resolved.status,
      source_note_id: resolved.note_id ?? null,
      source_note_title: resolved.note_title ?? null,
      blocks: [],
      content: "",
      tokens: [],
      children: [],
      cycle: false,
    };
    if (resolved.status !== "resolved" || !resolved.note_id) return view;
    const key = `${resolved.note_id}#${reference.anchor ? anchorKey(reference.anchor) : "note"}`;
    if (visited.has(key)) {
      view.cycle = true;
      return view;
    }
    if (depth >= MAX_EMBED_DEPTH) return view;
    visited.add(key);
    const source = host.notes().find((n) => n.id === resolved.note_id);
    if (!source) {
      visited.delete(key);
      return view;
    }
    const texts: string[] = [];
    for (const blockId of resolved.block_ids) {
      const block = source.blocks.find((b) => b.id === blockId);
      if (!block) continue;
      const text = blockText(block);
      texts.push(text);
      view.blocks.push({ block_id: block.id, text, tokens: [] });
      for (const nested of extractReferences(text).filter((r) => r.embed)) {
        const child = expandEmbed(source, block.id, nested, visited, depth + 1);
        view.children.push(child);
      }
    }
    view.content = texts.join("\n\n");
    visited.delete(key);
    return view;
  }

  function embeds(noteId: string): EmbedView[] {
    const note = findNote(noteId);
    const out: EmbedView[] = [];
    for (const block of note.blocks) {
      for (const ref of extractReferences(blockText(block)).filter((r) => r.embed)) {
        out.push(expandEmbed(note, block.id, ref, new Set(), 0));
      }
    }
    return out;
  }

  // ----- tree operations -------------------------------------------------

  // W52 — the demo mirror of aswattha-core `links::infer_links`: a block's
  // kind proposes a thread to the block it bears on, marked `inferred`.
  const LINK_FOR_KIND: Partial<Record<BlockKind, BlockLinkKind>> = {
    contrast: "opposes",
    question: "questions",
    evidence: "supports",
    definition: "defines",
  };

  // W59 — the browser mirror of aswattha-core `flow::analyse_units`: roles and
  // flow edges read from the language itself. Flow edges win over the
  // per-kind heuristics below, exactly as `links::infer_links` does.
  const FLOW_LINK: Record<string, BlockLinkKind | undefined> = {
    causes: "leads_to",
    contrasts: "opposes",
    defines: "defines",
    illustrates: "illustrates",
    supports: "supports",
    answers: "answers",
    questions: "questions",
  };

  function orderedBlocks(note: DemoThoughtNote): DemoThoughtBlock[] {
    const ordered: DemoThoughtBlock[] = [];
    const visit = (parent: string | null) => {
      for (const b of childrenOf(note, parent)) {
        ordered.push(b);
        visit(b.id);
      }
    };
    visit(null);
    return ordered;
  }

  function inferLinks(note: DemoThoughtNote): Map<string, BlockLinkView[]> {
    const ordered = orderedBlocks(note);
    const out: BlockLinkView[] = [];
    let seq = 0;
    const add = (from: string, to: string, type: BlockLinkKind, reason = "inferred from its form", confidence = 0.7) => {
      if (!from || !to || from === to) return;
      out.push({ id: `edg_demo_${++seq}`, from, to, type, origin: "inferred", confidence, reason, created_at: 0, stale: false });
    };
    const covered = new Set<string>();
    const flow = analyseFlow(ordered.map((b) => blockText(b)));
    for (const edge of flow.flows) {
      const type = FLOW_LINK[edge.rel];
      if (!type) continue;
      const from = ordered[edge.from];
      const to = ordered[edge.to];
      if (!from || !to) continue;
      const key = `${from.id}:${type}`;
      if (covered.has(key)) continue;
      covered.add(key);
      add(from.id, to.id, type, `the flow reads “${edge.cue}”`, edge.confidence);
    }
    ordered.forEach((b, i) => {
      const kind = blockKind(b);
      const linkKind = LINK_FOR_KIND[kind];
      if (linkKind) {
        if (covered.has(`${b.id}:${linkKind}`)) return;
        let target: DemoThoughtBlock | null = null;
        for (let j = i - 1; j >= 0; j--) {
          const k = blockKind(ordered[j]);
          if (k === "heading" || k === "step") continue;
          if (k === "claim" || k === "plain") {
            target = ordered[j];
            break;
          }
          if (!target) target = ordered[j];
        }
        if (target) {
          covered.add(`${b.id}:${linkKind}`);
          add(b.id, target.id, linkKind);
        }
        return;
      }
      if (kind === "claim" && depthOf(note, b.id) === 1) {
        const pid = effectiveParent(note, b.id);
        const parent = pid ? note.blocks.find((x) => x.id === pid) : null;
        if (parent && blockKind(parent) === "question" && !covered.has(`${b.id}:answers`)) {
          covered.add(`${b.id}:answers`);
          add(b.id, parent.id, "answers");
        }
      }
    });
    const byBlock = new Map<string, BlockLinkView[]>();
    for (const l of out) {
      for (const id of [l.from, l.to]) {
        const list = byBlock.get(id) ?? [];
        list.push(l);
        byBlock.set(id, list);
      }
    }
    return byBlock;
  }

  function allLinks(note: DemoThoughtNote): BlockLinkView[] {
    const present = new Set(note.blocks.map((b) => b.id));
    const stored = (explicitLinks.get(note.id) ?? []).filter((l) => present.has(l.from) && present.has(l.to));
    const taken = new Set(stored.map((l) => `${l.from}:${l.type}`));
    const inferred: BlockLinkView[] = [];
    const seen = new Set<string>();
    for (const list of inferLinks(note).values()) {
      for (const l of list) {
        if (seen.has(l.id)) continue;
        seen.add(l.id);
        if (taken.has(`${l.from}:${l.type}`)) continue;
        inferred.push(l);
      }
    }
    return [...stored, ...inferred];
  }

  function linksByBlock(note: DemoThoughtNote): Map<string, BlockLinkView[]> {
    const byBlock = new Map<string, BlockLinkView[]>();
    for (const l of allLinks(note)) {
      for (const id of [l.from, l.to]) {
        const list = byBlock.get(id) ?? [];
        list.push(l);
        byBlock.set(id, list);
      }
    }
    return byBlock;
  }

  function blockLinks(noteId: string): BlockLinkView[] {
    return allLinks(findNote(noteId));
  }

  function setBlockLink(
    noteId: string,
    from: string,
    to: string,
    kind: BlockLinkKind,
    origin: LinkOrigin = "explicit",
  ): BlockLinkView {
    const note = findNote(noteId);
    const list = (explicitLinks.get(note.id) ?? []).filter((l) => !(l.from === from && l.type === kind));
    const link: BlockLinkView = {
      id: host.nextId("edg"),
      from,
      to,
      type: kind,
      origin,
      created_at: host.now(),
      stale: false,
    };
    explicitLinks.set(note.id, [...list, link]);
    return link;
  }

  function clearBlockLink(noteId: string, from: string, kind: BlockLinkKind): boolean {
    const note = findNote(noteId);
    const list = explicitLinks.get(note.id) ?? [];
    const next = list.filter((l) => !(l.from === from && l.type === kind));
    explicitLinks.set(note.id, next);
    return next.length !== list.length;
  }

  function confirmBlockLink(noteId: string, edgeId: string): BlockLinkView {
    const note = findNote(noteId);
    const list = (explicitLinks.get(note.id) ?? []).slice();
    const idx = list.findIndex((l) => l.id === edgeId);
    if (idx >= 0) {
      const updated: BlockLinkView = { ...list[idx], origin: "explicit", confidence: null };
      list[idx] = updated;
      explicitLinks.set(note.id, list);
      return updated;
    }
    const inferred = allLinks(note).find((l) => l.id === edgeId);
    if (!inferred) throw new Error(`link not found: ${edgeId}`);
    const confirmed: BlockLinkView = { ...inferred, origin: "explicit", confidence: null };
    const next = list.filter((l) => !(l.from === inferred.from && l.type === inferred.type));
    explicitLinks.set(note.id, [...next, confirmed]);
    return confirmed;
  }

  function tree(noteId: string): BlockTreeView {
    const note = findNote(noteId);
    const folded = foldedSet(note.id);
    const links = linksByBlock(note);
    const build = (parentId: string | null): BlockTreeNode[] =>
      childrenOf(note, parentId).map((b) => ({
        block: { ...blockView(note, b), links: links.get(b.id) ?? [] },
        folded: folded.has(b.id),
        children: build(b.id),
      }));
    const ordered = orderedBlocks(note);
    const flow = analyseFlow(ordered.map((b) => blockText(b)));
    return {
      note_id: note.id,
      title: note.title,
      roots: build(null),
      folded: Array.from(folded).sort(),
      sections: sectionsView(note),
      skeleton: ordered.length
        ? { structure: flow.skeleton.structure, confidence: flow.skeleton.confidence, summary: flow.skeleton.summary }
        : null,
    };
  }

  function branchBlock(noteId: string, parentId: string, text: string): ThoughtBlockView {
    if (!isSingleBlock(text)) throw new Error("block text must be a single non-empty block");
    const note = findNote(noteId);
    const parent = resolveBlock(note, parentId);
    if (!parent) throw new Error(`block not found: ${parentId}`);
    const at = host.now();
    const block = newBlock(host.nextId("blk"), text, at, {
      parent: parent.id,
      kind: headingText(text) ? "heading" : "branch",
      step: null,
    });
    note.blocks.push(block);
    rebuildFlatOrder(note);
    reseedOrderKeys(note);
    pushBlockMoment(note, block, "branch", at);
    captureNoteMoment(note, "branch note");
    touch(note);
    return blockView(note, block);
  }

  function indentBlock(noteId: string, blockId: string): ThoughtBlockView {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const siblings = siblingsOf(note, block.id);
    const pos = siblings.findIndex((s) => s.id === block.id);
    if (pos <= 0) throw new Error("no previous sibling to indent under");
    const newParent = siblings[pos - 1];
    block.parent = newParent.id;
    block.updated_at = host.now();
    // Move the subtree to the end of the new parent's children.
    const ids = new Set(subtreeIds(note, block.id));
    const rest = note.blocks.filter((b) => !ids.has(b.id));
    const moved = note.blocks.filter((b) => ids.has(b.id));
    const parentIdx = rest.findIndex((b) => b.id === newParent.id);
    let insertAt = parentIdx + 1;
    let i = parentIdx + 1;
    while (i < rest.length) {
      const candidate = rest[i];
      let p = effectiveParent(note, candidate.id);
      let under = false;
      const seen = new Set<string>();
      while (p && !seen.has(p)) {
        seen.add(p);
        if (p === newParent.id) {
          under = true;
          break;
        }
        p = effectiveParent(note, p);
      }
      if (!under) break;
      insertAt = i + 1;
      i++;
    }
    note.blocks = [...rest.slice(0, insertAt), ...moved, ...rest.slice(insertAt)];
    rebuildFlatOrder(note);
    reseedOrderKeys(note);
    captureNoteMoment(note, "indent note");
    touch(note);
    return blockView(note, block);
  }

  function outdentBlock(noteId: string, blockId: string): ThoughtBlockView {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const parent = effectiveParent(note, block.id);
    if (!parent) throw new Error("block is already a root");
    const grandparent = effectiveParent(note, parent);
    block.parent = grandparent;
    const kind = blockKind(block);
    if (!grandparent && (kind === "branch" || kind === "branch_span")) {
      block.kind = "plain";
    }
    block.updated_at = host.now();
    // Place the subtree right after the old parent's subtree.
    const parentSub = subtreeIds(note, parent);
    const ids = new Set(subtreeIds(note, block.id));
    const rest = note.blocks.filter((b) => !ids.has(b.id));
    const moved = note.blocks.filter((b) => ids.has(b.id));
    let lastParentIdx = -1;
    rest.forEach((b, idx) => {
      if (parentSub.includes(b.id)) lastParentIdx = idx;
    });
    const insertAt = lastParentIdx === -1 ? rest.length : lastParentIdx + 1;
    note.blocks = [...rest.slice(0, insertAt), ...moved, ...rest.slice(insertAt)];
    rebuildFlatOrder(note);
    reseedOrderKeys(note);
    captureNoteMoment(note, "outdent note");
    touch(note);
    return blockView(note, block);
  }

  function splitBlock(noteId: string, blockId: string, charIndex: number): [ThoughtBlockView, ThoughtBlockView] {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const chars = Array.from(blockText(block));
    const cut = Math.max(0, Math.min(charIndex, chars.length));
    const left = chars.slice(0, cut).join("").trimEnd();
    const right = chars.slice(cut).join("").trimStart();
    if (!isSingleBlock(left) || !isSingleBlock(right)) {
      throw new Error("split point must leave two non-empty single blocks");
    }
    const at = host.now();
    const splitKind = blockKind(block);
    const splitStep = blockStep(block);
    writeBlockText(block, left, at);
    const created = newBlock(host.nextId("blk"), right, at, {
      parent: block.parent ?? null,
      kind: splitKind,
      step: splitStep,
    });
    // Insert right after the block's subtree so flat order stays pre-order.
    const ids = new Set(subtreeIds(note, block.id));
    let insertAt = 0;
    note.blocks.forEach((b, idx) => {
      if (ids.has(b.id)) insertAt = idx + 1;
    });
    note.blocks = [...note.blocks.slice(0, insertAt), created, ...note.blocks.slice(insertAt)];
    rebuildFlatOrder(note);
    reseedOrderKeys(note);
    pushBlockMoment(note, created, "split", at);
    captureNoteMoment(note, "split note");
    touch(note);
    return [blockView(note, block), blockView(note, created)];
  }

  function splitSentencesForBlock(noteId: string, blockId: string): ThoughtBlockView[] {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const kind = blockKind(block);
    const step = blockStep(block);
    const rawText = blockText(block);
    const headingSigil = kind === "heading" ? parseSigil(rawText).sigil : "";
    const body = kind === "heading" ? parseSigil(rawText).body : rawText;
    const sentences = splitSentences(body);
    if (sentences.length <= 1) return [blockView(note, block)];
    const at = host.now();
    const parent = block.parent ?? null;
    writeBlockText(block, kind === "heading" ? `${headingSigil} ${sentences[0]}` : sentences[0], at);
    block.kind = kind;
    pushBlockMoment(note, block, "split sentences", at);
    const created: DemoThoughtBlock[] = [];
    for (let i = 1; i < sentences.length; i++) {
      const b = newBlock(host.nextId("blk"), sentences[i], at, {
        parent,
        kind: kind === "heading" ? "plain" : kind,
        step: kind === "heading" ? null : step,
      });
      note.blocks.push(b);
      created.push(b);
      pushBlockMoment(note, b, "split sentences", at);
    }
    rebuildFlatOrder(note);
    reseedOrderKeys(note);
    captureNoteMoment(note, "split sentences");
    touch(note);
    return [blockView(note, block), ...created.map((b) => blockView(note, b))];
  }

  function insertBlock(noteId: string, index: number, text: string): ThoughtBlockView {
    if (!isSingleBlock(text)) throw new Error("block text must be a single non-empty block");
    const note = findNote(noteId);
    const pos = Math.max(0, Math.min(index, note.blocks.length));
    const parent = pos < note.blocks.length ? effectiveParent(note, note.blocks[pos].id) : null;
    const at = host.now();
    const block = newBlock(host.nextId("blk"), text, at, {
      parent,
      kind: headingText(text) ? "heading" : "plain",
      step: null,
    });
    note.blocks = [...note.blocks.slice(0, pos), block, ...note.blocks.slice(pos)];
    rebuildFlatOrder(note);
    reseedOrderKeys(note);
    pushBlockMoment(note, block, "inserted", at);
    captureNoteMoment(note, "insert note");
    touch(note);
    return blockView(note, block);
  }

  function deleteBlock(noteId: string, blockId: string): void {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const parent = effectiveParent(note, block.id);
    const index = note.blocks.findIndex((b) => b.id === block.id);
    const promoted: string[] = [];
    for (const b of note.blocks) {
      if (b.id !== block.id && (b.parent ?? null) === block.id) {
        b.parent = parent;
        promoted.push(b.id);
      }
    }
    note.blocks = note.blocks.filter((b) => b.id !== block.id);
    note.trash = { ...(note.trash ?? {}), [block.id]: { index, children: promoted, block } };
    rebuildFlatOrder(note);
    reseedOrderKeys(note);
    captureNoteMoment(note, "delete note");
    touch(note);
  }

  function restoreBlock(noteId: string, blockId: string): ThoughtBlockView {
    const note = findNote(noteId);
    const placed = note.blocks.find((b) => b.id === blockId);
    if (placed) return blockView(note, placed);
    const record = note.trash?.[blockId];
    if (!record) throw new Error(`block not found: ${blockId}`);
    const at = Math.max(0, Math.min(record.index, note.blocks.length));
    note.blocks = [...note.blocks.slice(0, at), record.block, ...note.blocks.slice(at)];
    const parent = effectiveParent(note, blockId);
    for (const childId of record.children) {
      const child = note.blocks.find((b) => b.id === childId);
      if (child && (child.parent ?? null) === parent) child.parent = blockId;
    }
    const trash = { ...(note.trash ?? {}) };
    delete trash[blockId];
    note.trash = trash;
    rebuildFlatOrder(note);
    reseedOrderKeys(note);
    captureNoteMoment(note, "restore note");
    touch(note);
    return blockView(note, note.blocks.find((b) => b.id === blockId) ?? record.block);
  }

  function editBlock(noteId: string, blockId: string, text: string): ThoughtBlockView {
    if (!isSingleBlock(text)) throw new Error("block text must be a single non-empty block");
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const prevKind = blockKind(block);
    const nextKind: BlockKind = headingText(text) ? "heading" : prevKind === "heading" ? "plain" : prevKind;
    if (blockText(block) === text && prevKind === nextKind && block.kind === nextKind) return blockView(note, block);
    writeBlockText(block, text, host.now());
    block.kind = nextKind;
    touch(note);
    return blockView(note, block);
  }

  function setKind(noteId: string, blockId: string, raw: BlockKind): ThoughtBlockView {
    const kind = parseBlockKind(raw);
    if (!kind) throw new Error(`unknown block kind: ${String(raw)}`);
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    if (kind === "heading") {
      throw new Error("heading kind is derived from ATX heading text; edit the text instead");
    }
    if ((kind === "branch" || kind === "branch_span") && !effectiveParent(note, block.id)) {
      throw new Error("branch kinds require a parent block; indent or branch the block first");
    }
    const prevKind = blockKind(block);
    const nextKind: BlockKind = headingText(blockText(block)) ? "heading" : kind;
    const nextStep = nextKind === "step" ? (block.step ?? 1) : null;
    if (prevKind === nextKind && (block.step ?? null) === nextStep) return blockView(note, block);
    block.kind = nextKind;
    block.step = nextStep;
    block.updated_at = host.now();
    captureNoteMoment(note, "set kind");
    touch(note);
    return blockView(note, block);
  }

  function setSynthesis(noteId: string, blockId: string, text: string | null): ThoughtBlockView {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const next = text?.trim() ? text.trim() : null;
    if ((block.synthesis ?? null) === next) return blockView(note, block);
    block.synthesis = next;
    block.updated_at = host.now();
    captureNoteMoment(note, "synthesis");
    touch(note);
    return blockView(note, block);
  }

  function insertQuote(
    noteId: string,
    text: string,
    source: SourceRef | null,
    synthesis: string | null,
    after?: string | null,
  ): ThoughtBlockView {
    const body = text.trim();
    if (!body) throw new Error("a quote needs a passage");
    if (!isSingleBlock(body)) throw new Error("block text must be a single non-empty block");
    const note = findNote(noteId);
    const at = host.now();
    let pos = note.blocks.length;
    if (after) {
      const anchor = resolveBlock(note, after);
      if (anchor) pos = note.blocks.findIndex((b) => b.id === anchor.id) + 1;
    }
    const block = newBlock(host.nextId("blk"), body, at, {
      parent: null,
      kind: "quote",
      step: null,
      source_refs: source ? [source] : [],
      synthesis: synthesis?.trim() ? synthesis.trim() : null,
    });
    note.blocks = [...note.blocks.slice(0, pos), block, ...note.blocks.slice(pos)];
    rebuildFlatOrder(note);
    reseedOrderKeys(note);
    pushBlockMoment(note, block, "quote", at);
    captureNoteMoment(note, "quote");
    touch(note);
    return blockView(note, block);
  }

  function quoteBlock(noteId: string, blockId: string, source: SourceRef | null): ThoughtBlockView {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    block.kind = headingText(blockText(block)) ? "heading" : "quote";
    block.source_refs = source ? [source] : [];
    block.updated_at = host.now();
    captureNoteMoment(note, "quote");
    touch(note);
    return blockView(note, block);
  }

  function fold(noteId: string, blockId: string, folded: boolean): void {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const set = foldedSet(note.id);
    if (folded) set.add(block.id);
    else set.delete(block.id);
  }

  function markBlock(
    noteId: string,
    blockId: string,
    start: number,
    end: number,
    kind: MarkKind,
    color?: string | null,
  ): ThoughtBlockView {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const next = applyMark(blockText(block), start, end, kind, color ?? null);
    return editBlock(noteId, block.id, next);
  }

  function markLink(noteId: string, blockId: string, start: number, end: number, url: string): ThoughtBlockView {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const next = applyLink(blockText(block), start, end, url);
    return editBlock(noteId, block.id, next);
  }

  function unmarkBlock(noteId: string, blockId: string): ThoughtBlockView {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const plain = stripMarks(blockText(block));
    if (!plain.trim()) throw new Error("unmarking would leave an empty block");
    return editBlock(noteId, block.id, plain);
  }

  function suggestLinks(prefix: string, limit = 12): LinkSuggestion[] {
    const notes = host.notes();
    return rankLinkSuggestions(prefix, limit, notes, (noteId) => {
      const note = notes.find((n) => n.id === noteId);
      return note ? note.blocks.map((b) => ({ id: b.id, text: b.text })) : [];
    });
  }

  // ----- W63: sections, promote, refs -----------------------------------

  const sectionsOf = (note: DemoThoughtNote): DemoSection[] => {
    if (!note.sections) note.sections = [];
    return note.sections;
  };

  function titleFromText(text: string): string {
    const clean = text
      .replace(/\*\*|__|`/g, "")
      .replace(/\[\[|\]\]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[^A-Za-z0-9]+/, "");
    const words = clean
      .split(" ")
      .slice(0, 6)
      .join(" ")
      .replace(/[,;:.]$/, "");
    if (!words) return "Untitled stream";
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  function rootOf(note: DemoThoughtNote, blockId: string): string {
    let cur = blockId;
    let depth = 0;
    while (depth < 64) {
      const p = effectiveParent(note, cur);
      if (!p) break;
      cur = p;
      depth++;
    }
    return cur;
  }

  function sectionsView(note: DemoThoughtNote): SectionView[] {
    const list = sectionsOf(note);
    const roots = note.blocks.filter((b) => effectiveParent(note, b.id) === null);
    const posOf = new Map(note.blocks.map((b, i) => [b.id, i]));
    const out: SectionView[] = [];
    for (const sec of list) {
      const mine = roots.filter((b) => b.section === sec.id);
      if (!mine.length) continue;
      out.push({
        id: sec.id,
        name: sec.name,
        summary: sec.summary ?? null,
        count: mine.length,
      });
    }
    out.sort((a, b) => {
      const firstA = Math.min(...roots.filter((r) => r.section === a.id).map((r) => posOf.get(r.id) ?? 0));
      const firstB = Math.min(...roots.filter((r) => r.section === b.id).map((r) => posOf.get(r.id) ?? 0));
      return firstA - firstB;
    });
    return out;
  }

  function sectionCreate(noteId: string, name: string | null, summary: string | null, blockIds: string[]): BlockTreeView {
    const note = findNote(noteId);
    const blocks = blockIds
      .map((q) => resolveBlock(note, q))
      .filter((b): b is DemoThoughtBlock => Boolean(b));
    if (!blocks.length) throw new Error("a section needs at least one note");
    const at = host.now();
    const sec: DemoSection = {
      id: host.nextId("sec"),
      name: (name ?? "").trim() || titleFromText(blockText(blocks[0])),
      summary: (summary ?? "").trim() || null,
      created_at: at,
      updated_at: at,
    };
    sectionsOf(note).push(sec);
    const moving = new Set<string>();
    for (const b of blocks) {
      b.section = sec.id;
      b.parent = null;
      b.updated_at = at;
      for (const id of subtreeIds(note, b.id)) moving.add(id);
    }
    const firstIndex = note.blocks.findIndex((b) => moving.has(b.id));
    const run = note.blocks.filter((b) => moving.has(b.id));
    const rest = note.blocks.filter((b) => !moving.has(b.id));
    const before = note.blocks.slice(0, Math.max(0, firstIndex)).filter((b) => !moving.has(b.id)).length;
    note.blocks = [...rest.slice(0, before), ...run, ...rest.slice(before)];
    reseedOrderKeys(note);
    touch(note);
    return tree(note.id);
  }

  function sectionRename(noteId: string, sectionId: string, name?: string | null, summary?: string | null): BlockTreeView {
    const note = findNote(noteId);
    const sec = sectionsOf(note).find((s) => s.id === sectionId);
    if (!sec) throw new Error(`section not found: ${sectionId}`);
    if (name && name.trim()) sec.name = name.trim();
    if (summary !== undefined && summary !== null) sec.summary = summary.trim() || null;
    sec.updated_at = host.now();
    touch(note);
    return tree(note.id);
  }

  function sectionDelete(noteId: string, sectionId: string): BlockTreeView {
    const note = findNote(noteId);
    note.sections = sectionsOf(note).filter((s) => s.id !== sectionId);
    for (const b of note.blocks) {
      if (b.section === sectionId) b.section = null;
    }
    touch(note);
    return tree(note.id);
  }

  function sectionAssign(noteId: string, blockId: string, sectionId: string | null): BlockTreeView {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    if (sectionId && !sectionsOf(note).some((s) => s.id === sectionId)) {
      throw new Error(`section not found: ${sectionId}`);
    }
    block.section = sectionId ?? null;
    block.parent = null;
    block.updated_at = host.now();
    const moving = new Set(subtreeIds(note, block.id));
    const run = note.blocks.filter((b) => moving.has(b.id));
    note.blocks = note.blocks.filter((b) => !moving.has(b.id));
    let insertAt = note.blocks.length;
    if (sectionId) {
      let last = -1;
      note.blocks.forEach((b, i) => {
        const root = rootOf(note, b.id);
        const rootBlock = note.blocks.find((x) => x.id === root);
        if (rootBlock?.section === sectionId) last = i;
      });
      insertAt = last >= 0 ? last + 1 : note.blocks.length;
    }
    note.blocks = [...note.blocks.slice(0, insertAt), ...run, ...note.blocks.slice(insertAt)];
    reseedOrderKeys(note);
    touch(note);
    return tree(note.id);
  }

  function promoteThought(noteId: string, blockId: string, title?: string | null) {
    const note = findNote(noteId);
    const block = resolveBlock(note, blockId);
    if (!block) throw new Error(`block not found: ${blockId}`);
    const text = blockText(block);
    const body = `${text}\n\nGrew from [[${note.title}#^${block.id}]]\n`;
    if (!host.createStream) throw new Error("this vault cannot create streams");
    return host.createStream({ title: (title ?? "").trim() || titleFromText(text), body, tags: note.tags });
  }

  function synthesizeThoughts(noteId: string, blockIds: string[], title?: string | null) {
    const note = findNote(noteId);
    const blocks = blockIds
      .map((q) => resolveBlock(note, q))
      .filter((b): b is DemoThoughtBlock => Boolean(b));
    if (!blocks.length) throw new Error("no notes to synthesise");
    const parts = blocks.map((b) => `${blockText(b)}\n\nGrew from [[${note.title}#^${b.id}]]`);
    const first = blockText(blocks[0]);
    const body = `${parts.join("\n\n")}\n`;
    if (!host.createStream) throw new Error("this vault cannot create streams");
    return host.createStream({
      title: (title ?? "").trim() || `Synthesis · ${titleFromText(first)}`,
      body,
      tags: note.tags,
    });
  }

  function promoteInto(noteId: string, blockIds: string[], intoNoteId: string) {
    const note = findNote(noteId);
    const target = findNote(intoNoteId);
    if (target.id === note.id) throw new Error("a thought cannot be promoted into its own stream");
    const at = host.now();
    let added = 0;
    for (const q of blockIds) {
      const block = resolveBlock(note, q);
      if (!block) continue;
      for (const text of [blockText(block), `Grew from [[${note.title}#^${block.id}]]`]) {
        const fresh = newBlock(host.nextId("blk"), text, at, { parent: null, kind: "plain", step: null });
        target.blocks.push(fresh);
        added++;
      }
    }
    if (!added) throw new Error("no notes to promote");
    rebuildFlatOrder(target);
    reseedOrderKeys(target);
    touch(target);
    return { id: target.id, title: target.title, path: target.path };
  }

  function thoughtRefs(noteId: string) {
    const note = findNote(noteId);
    const ids = new Set(note.blocks.map((b) => b.id));
    const out: {
      block_id: string;
      from_note_id: string;
      from_note_title: string;
      from_block_id: string;
      from_text: string;
      raw: string;
    }[] = [];
    for (const other of host.notes()) {
      for (const b of other.blocks) {
        const text = blockText(b);
        for (const ref of extractReferences(text)) {
          const anchor = ref.anchor && ref.anchor.kind === "block" ? ref.anchor.value : null;
          if (!anchor) continue;
          const clean = anchor.replace(/^\^/, "");
          const hit = ids.has(clean) ? clean : note.blocks.find((x) => x.id.endsWith(clean) && clean.length >= 4)?.id;
          if (!hit) continue;
          if (other.id === note.id && b.id === hit) continue;
          out.push({
            block_id: hit,
            from_note_id: other.id,
            from_note_title: other.title,
            from_block_id: b.id,
            from_text: text,
            raw: ref.raw,
          });
        }
      }
    }
    return out;
  }

  return {
    async tree(noteId) {
      return tree(noteId);
    },
    async branchBlock(noteId, parentId, text) {
      return branchBlock(noteId, parentId, text);
    },
    async indentBlock(noteId, blockId) {
      return indentBlock(noteId, blockId);
    },
    async outdentBlock(noteId, blockId) {
      return outdentBlock(noteId, blockId);
    },
    async splitBlock(noteId, blockId, charIndex) {
      return splitBlock(noteId, blockId, charIndex);
    },
    async splitSentences(noteId, blockId) {
      return splitSentencesForBlock(noteId, blockId);
    },
    async editBlock(noteId, blockId, text) {
      return editBlock(noteId, blockId, text);
    },
    async setKind(noteId, blockId, kind) {
      return setKind(noteId, blockId, kind);
    },
    async setSynthesis(noteId, blockId, text) {
      return setSynthesis(noteId, blockId, text);
    },
    async insertQuote(noteId, text, source, synthesis, after) {
      return insertQuote(noteId, text, source, synthesis, after ?? null);
    },
    async quoteBlock(noteId, blockId, source) {
      return quoteBlock(noteId, blockId, source);
    },
    async deleteBlock(noteId, blockId) {
      deleteBlock(noteId, blockId);
    },
    async restoreBlock(noteId, blockId) {
      return restoreBlock(noteId, blockId);
    },
    async fold(noteId, blockId, folded) {
      fold(noteId, blockId, folded);
    },
    async markBlock(noteId, blockId, start, end, kind, color) {
      return markBlock(noteId, blockId, start, end, kind, color);
    },
    async markLink(noteId, blockId, start, end, url) {
      return markLink(noteId, blockId, start, end, url);
    },
    async unmarkBlock(noteId, blockId) {
      return unmarkBlock(noteId, blockId);
    },
    async embeds(noteId) {
      return embeds(noteId);
    },
    embedsSync(noteId) {
      return embeds(noteId);
    },
    async resolveReference(fromNoteId, target) {
      return resolveReference(fromNoteId, target);
    },
    async suggestLinks(prefix, limit = 12) {
      return suggestLinks(prefix, limit);
    },
    async insertBlock(noteId, index, text) {
      return insertBlock(noteId, index, text);
    },
    async blockLinks(noteId) {
      return blockLinks(noteId);
    },
    async setBlockLink(noteId, from, to, kind, origin = "explicit") {
      return setBlockLink(noteId, from, to, kind, origin);
    },
    async clearBlockLink(noteId, from, kind) {
      return clearBlockLink(noteId, from, kind);
    },
    async confirmBlockLink(noteId, edgeId) {
      return confirmBlockLink(noteId, edgeId);
    },
    async sectionCreate(noteId, name, summary, blockIds) {
      return sectionCreate(noteId, name, summary, blockIds);
    },
    async sectionRename(noteId, sectionId, name, summary) {
      return sectionRename(noteId, sectionId, name, summary);
    },
    async sectionDelete(noteId, sectionId) {
      return sectionDelete(noteId, sectionId);
    },
    async sectionAssign(noteId, blockId, sectionId) {
      return sectionAssign(noteId, blockId, sectionId);
    },
    async promoteThought(noteId, blockId, title) {
      const out = promoteThought(noteId, blockId, title);
      return {
        id: out.id,
        path: "notes/" + out.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") + ".md",
        title: out.title,
        note_type: null,
        tags: [],
        aliases: [],
        created: "",
        updated: "",
        updated_ms: host.now(),
        block_count: 0,
      };
    },
    async synthesizeThoughts(noteId, blockIds, title) {
      const out = synthesizeThoughts(noteId, blockIds, title);
      return {
        id: out.id,
        path: "notes/" + out.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") + ".md",
        title: out.title,
        note_type: null,
        tags: [],
        aliases: [],
        created: "",
        updated: "",
        updated_ms: host.now(),
        block_count: 0,
      };
    },
    async promoteInto(noteId, blockIds, intoNoteId) {
      const out = promoteInto(noteId, blockIds, intoNoteId);
      return {
        id: out.id,
        path: out.path,
        title: out.title,
        note_type: null,
        tags: [],
        aliases: [],
        created: "",
        updated: "",
        updated_ms: host.now(),
        block_count: 0,
      };
    },
    async thoughtRefs(noteId) {
      return thoughtRefs(noteId);
    },
  };
}

/** Depth-first outline of a demo note, for rendering its Markdown body. */
function blockTextOf(block: DemoThoughtBlock): string {
  const takes = block.takes;
  if (!takes || !takes.length) return block.text;
  const take = takes.find((t) => t.id === block.chosen_take) ?? takes.find((t) => t.id === block.default_take) ?? takes[0];
  return take.text;
}

export function noteOutline(note: DemoThoughtNote): OutlineBlock[] {
  const byId = new Map(note.blocks.map((b) => [b.id, b]));
  const depthOf = (id: string): number => {
    let d = 0;
    let cur = byId.get(id)?.parent ?? null;
    const seen = new Set<string>([id]);
    while (cur && byId.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      d++;
      cur = byId.get(cur)?.parent ?? null;
    }
    return d;
  };
  return note.blocks.map((b) => ({
    text: blockTextOf(b),
    depth: depthOf(b.id),
    kind: blockKind(b),
    step: blockStep(b),
  }));
}

export function renderNoteBody(note: DemoThoughtNote): string {
  return renderOutline(noteOutline(note));
}

/** Align a demo note's blocks with an outline parsed from Markdown. */
export function alignNoteToOutline(
  note: DemoThoughtNote,
  outline: Array<{ text: string; depth: number; kind?: string | null; step?: number | null }>,
  nextId: (prefix: string) => string,
  at: number,
): { added: number; updated: number; removed: number; momentsAdded: number } {
  const old = note.blocks.slice();
  const used = new Set<string>();
  let added = 0;
  let updated = 0;
  let momentsAdded = 0;
  const next: DemoThoughtBlock[] = [];
  const takeIdOfBlock = (b: DemoThoughtBlock): string => {
    const takes = b.takes;
    if (!takes || !takes.length) return demoTakeOf(b.id);
    const take = takes.find((t) => t.id === b.chosen_take) ?? takes.find((t) => t.id === b.default_take) ?? takes[0];
    return take.id;
  };
  for (let i = 0; i < outline.length; i++) {
    const item = outline[i];
    const text = item.text;
    const kind = parseBlockKind(item.kind) ?? (headingText(text) ? "heading" : "plain");
    const step = kind === "step" ? (item.step ?? 1) : null;
    let match = old.find((b) => !used.has(b.id) && blockTextOf(b) === text);
    if (!match && i < old.length && !used.has(old[i].id)) match = old[i];
    if (match) {
      used.add(match.id);
      const prevKind = blockKind(match);
      const prevStep = blockStep(match);
      if (blockTextOf(match) !== text || prevKind !== kind || (prevStep ?? null) !== step) {
        const take = match.takes
          ? match.takes.find((t) => t.id === match!.chosen_take) ?? match.takes.find((t) => t.id === match!.default_take) ?? match.takes[0]
          : null;
        if (take) {
          if (take.text !== text) {
            take.text = text;
            take.updated_at = at;
          }
          match.chosen_take = take.id;
        }
        match.text = text;
        match.kind = kind;
        match.step = step;
        match.updated_at = at;
        updated++;
        note.moments.push({
          id: nextId("mom"),
          take_id: takeIdOfBlock(match),
          block_id: match.id,
          text,
          kind: "auto",
          label: "imported",
          created_at: at,
        });
        momentsAdded++;
      }
      next.push(match);
    } else {
      const id = nextId("blk");
      const takeId = demoTakeOf(id);
      const block: DemoThoughtBlock = {
        id,
        text,
        updated_at: at,
        takes: [
          {
            id: takeId,
            label: null,
            status: "active",
            parent_take_id: null,
            fan_position: 0,
            created_at: at,
            updated_at: at,
            text,
          },
        ],
        default_take: takeId,
        chosen_take: takeId,
        parent: null,
        kind,
        step,
      };
      added++;
      note.moments.push({
        id: nextId("mom"),
        take_id: takeId,
        block_id: block.id,
        text,
        kind: "auto",
        label: "imported",
        created_at: at,
      });
      momentsAdded++;
      next.push(block);
    }
  }
  const removed = old.filter((b) => !used.has(b.id)).length;
  // Parents from outline depths (outline stack; skipping levels clamps).
  const stack: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    const d = Math.max(0, outline[i].depth);
    while (stack.length > d) stack.pop();
    if (d === 0) {
      next[i].parent = null;
    } else {
      next[i].parent = stack.length ? next[stack[stack.length - 1]].id : null;
    }
    if (stack.length === d) stack.push(i);
    else {
      stack.length = d;
      stack.push(i);
    }
  }
  // Sibling keys re-seeded from flat order.
  const counters = new Map<string | null, number>();
  for (const b of next) {
    const p = b.parent ?? null;
    const n = (counters.get(p) ?? 0) + 1;
    counters.set(p, n);
    b.order_key = String(n).padStart(6, "0");
  }
  note.blocks = next;
  return { added, updated, removed, momentsAdded };
}
