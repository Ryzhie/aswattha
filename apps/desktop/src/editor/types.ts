// Wire types for the thought-stream model — mirror the serde structs of
// aswattha-core (tree.rs, marks.rs, reference.rs, tokenize.rs).

import type { BlockView, NoteSummary, ThoughtRef } from "../lib/types";
import type { BlockKind } from "./sigils";

export type MarkKind =
  | "bold"
  | "italic"
  | "strikethrough"
  | "underline"
  | "code"
  | "link"
  | "wikilink"
  | "embed"
  | "highlight"
  | "color";

export interface MarkSpan {
  kind: MarkKind;
  start: number;
  end: number;
  raw_start: number;
  raw_end: number;
  color?: string | null;
  target?: string | null;
  text: string;
}

export type ReferenceStatus = "resolved" | "note_not_found" | "block_not_found" | "heading_not_found";

/** `#[serde(tag = "kind", content = "value", rename_all = "snake_case")]` */
export type Anchor = { kind: "heading"; value: string } | { kind: "block"; value: string };

export interface Reference {
  raw: string;
  target: string;
  anchor: Anchor | null;
  label: string | null;
  embed: boolean;
}

export interface ResolvedReference {
  reference: Reference;
  note_id?: string | null;
  note_title?: string | null;
  note_path?: string | null;
  block_id?: string | null;
  block_ids: string[];
  status: ReferenceStatus;
}

export interface Token {
  kind: string;
  text: string;
  norm: string;
  start: number;
  end: number;
}

export interface EmbedBlock {
  block_id: string;
  text: string;
  tokens: Token[];
}

export interface EmbedView {
  host_block_id: string;
  raw: string;
  reference: Reference;
  status: ReferenceStatus;
  source_note_id?: string | null;
  source_note_title?: string | null;
  blocks: EmbedBlock[];
  content: string;
  tokens: Token[];
  children: EmbedView[];
  cycle: boolean;
}

export interface LinkSuggestion {
  target: string;
  kind: "note" | "heading" | "block";
  note_id: string;
  note_title: string;
  block_id?: string | null;
  preview: string;
}

export interface ThoughtBlockView extends BlockView {
  parent?: string | null;
  depth: number;
  order_key?: string;
  kind?: BlockKind;
  step?: number | null;
}

export interface BlockTreeNode {
  block: ThoughtBlockView;
  folded: boolean;
  children: BlockTreeNode[];
}

export interface SectionView {
  id: string;
  name: string;
  summary?: string | null;
  count: number;
}

export interface BlockTreeSkeleton {
  structure: string;
  confidence: number;
  summary?: string;
}

export interface BlockTreeView {
  note_id: string;
  title: string;
  roots: BlockTreeNode[];
  folded: string[];
  /** W63 — named sections of the stream, in the order they appear. */
  sections?: SectionView[];
  skeleton?: BlockTreeSkeleton | null;
}

/** Thought-stream operations exposed by every backend (Tauri IPC or demo). */
export interface ThoughtBackend {
  tree(noteId: string): Promise<BlockTreeView>;
  branchBlock(noteId: string, parentId: string, text: string): Promise<ThoughtBlockView>;
  indentBlock(noteId: string, blockId: string): Promise<ThoughtBlockView>;
  outdentBlock(noteId: string, blockId: string): Promise<ThoughtBlockView>;
  /** `charIndex` is a Unicode code-point index (core `split_block`). */
  splitBlock(noteId: string, blockId: string, charIndex: number): Promise<[ThoughtBlockView, ThoughtBlockView]>;
  splitSentences(noteId: string, blockId: string): Promise<ThoughtBlockView[]>;
  editBlock(noteId: string, blockId: string, text: string): Promise<ThoughtBlockView>;
  /** Switch a block's kind/sigil (core `set_kind`). */
  setKind(noteId: string, blockId: string, kind: BlockKind): Promise<ThoughtBlockView>;
  /** W64 — set (or clear) the synthesis on a quote thought. */
  setSynthesis(noteId: string, blockId: string, text: string | null): Promise<ThoughtBlockView>;
  deleteBlock(noteId: string, blockId: string): Promise<void>;
  /** Undo of a delete: the block returns where it sat, children and all. */
  restoreBlock(noteId: string, blockId: string): Promise<ThoughtBlockView>;
  fold(noteId: string, blockId: string, folded: boolean): Promise<void>;
  /** `start`/`end` are UTF-8 byte offsets into the block's text. */
  markBlock(
    noteId: string,
    blockId: string,
    start: number,
    end: number,
    kind: MarkKind,
    color?: string | null,
  ): Promise<ThoughtBlockView>;
  markLink(noteId: string, blockId: string, start: number, end: number, url: string): Promise<ThoughtBlockView>;
  unmarkBlock(noteId: string, blockId: string): Promise<ThoughtBlockView>;
  embeds(noteId: string): Promise<EmbedView[]>;
  resolveReference(fromNoteId: string, target: string): Promise<ResolvedReference>;
  suggestLinks(prefix: string, limit?: number): Promise<LinkSuggestion[]>;
  insertBlock(noteId: string, index: number, text: string): Promise<ThoughtBlockView>;
  /** W63 — stream sections: a named, ordered part of the stream. */
  sectionCreate(noteId: string, name: string | null, summary: string | null, blockIds: string[]): Promise<BlockTreeView>;
  sectionRename(noteId: string, sectionId: string, name?: string | null, summary?: string | null): Promise<BlockTreeView>;
  sectionDelete(noteId: string, sectionId: string): Promise<BlockTreeView>;
  sectionAssign(noteId: string, blockId: string, sectionId: string | null): Promise<BlockTreeView>;
  /** W63 — a thought deserves its own stream (or joins another, or several
   *  thoughts are synthesised into a new stream); the link to the origin thought stays. */
  promoteThought(noteId: string, blockId: string, title?: string | null): Promise<NoteSummary>;
  synthesizeThoughts(noteId: string, blockIds: string[], title?: string | null): Promise<NoteSummary>;
  promoteInto(noteId: string, blockIds: string[], intoNoteId: string): Promise<NoteSummary>;
  /** W63 — streams and thoughts that reference a thought ("appears in"). */
  thoughtRefs(noteId: string): Promise<ThoughtRef[]>;
}
