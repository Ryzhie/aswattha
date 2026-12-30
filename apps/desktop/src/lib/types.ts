// Wire types — mirror the serde structs of aswattha-core / aswattha-app.

import type { BoardFile, BoardSummary } from "../canvas/model";

export type NoteState = "fleeting" | "literature" | "developing" | "permanent" | "evergreen" | "archived";
export type MomentKind = "manual" | "auto";

export interface VaultInfo {
  path: string;
  name: string;
  note_count: number;
  state_dir: string;
  index_path: string;
}

export interface NoteSummary {
  id: string;
  path: string;
  title: string;
  note_type?: string | null;
  tags: string[];
  aliases: string[];
  created: string;
  updated: string;
  updated_ms: number;
  block_count: number;
}

export interface TakeView {
  id: string;
  label?: string | null;
  status: string;
  chosen: boolean;
  text: string;
  moment_count: number;
  updated_at: number;
}

export interface BlockView {
  id: string;
  position: number;
  take_id: string;
  text: string;
  takes: TakeView[];
  moment_count: number;
  updated_at: number;
}

export interface Edge {
  id: string;
  from: string;
  to: string;
  type: string;
  created_at: number;
}

export interface NoteView extends NoteSummary {
  blocks: BlockView[];
  edges: Edge[];
}

export interface Backlink {
  from_id: string;
  from_title: string;
  from_path: string;
  kind: string;
  count: number;
}

export interface LinkRef {
  to_id?: string | null;
  target: string;
  kind: string;
  count: number;
}

export interface NoteRead {
  note: NoteView;
  markdown: string;
  backlinks: Backlink[];
  links: LinkRef[];
}

export interface ImportOutcome {
  note_id: string;
  path: string;
  title: string;
  status: "noop" | "created" | "updated";
  blocks_added: number;
  blocks_updated: number;
  blocks_removed: number;
  moments_added: number;
}

export interface NoteWriteResult {
  note: NoteSummary;
  markdown: string;
  outcome: ImportOutcome;
}

export interface NewNoteInput {
  title: string;
  body?: string;
  note_type?: string | null;
  tags?: string[];
  folder?: string | null;
}

export interface SearchHit {
  note_id: string;
  path: string;
  title: string;
  snippet: string;
  score: number;
}

export interface GraphNode {
  id: string;
  title: string;
  path: string;
  tags: string[];
  aliases: string[];
  updated_ms: number;
  link_count: number;
  backlink_count: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: string;
  count: number;
}

export interface UnresolvedLink {
  from: string;
  target: string;
  kind: string;
  count: number;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  unresolved: UnresolvedLink[];
}

export interface Moment {
  id: string;
  take_id: string;
  block_id: string;
  text: string;
  kind: MomentKind;
  label?: string | null;
  created_at: number;
}

export interface NoteMomentEntry {
  block_id: string;
  take_id: string;
  position: number;
  moment_id: string;
}

export interface NoteMoment {
  id: string;
  kind: MomentKind;
  label?: string | null;
  created_at: number;
  entries: NoteMomentEntry[];
}

export interface TakeHistory {
  take_id: string;
  label?: string | null;
  chosen: boolean;
  moments: Moment[];
}

export interface BlockHistory {
  block_id: string;
  position: number;
  chosen_take_id: string;
  takes: TakeHistory[];
}

export interface HistoryView {
  note_id: string;
  blocks: BlockHistory[];
  note_moments: NoteMoment[];
}

export interface Thought {
  id: string;
  text: string;
  at: number;
}

export interface LastNote {
  id: string;
  title: string;
  path: string;
  updated_ms: number;
  backlinks: number;
}

export interface TendIdea {
  id: string;
  title: string;
  path: string;
  state: NoteState;
  links: number;
}

export interface HomeSummary {
  notes: number;
  written_this_week: number;
  new_this_week: number;
  thoughts_kept: number;
  versions_this_week: number;
  streak_days: number;
  last_note: LastNote | null;
  tends: TendIdea[];
  week: string[];
}

export interface Bootstrap {
  vault: VaultInfo | null;
  last_vault: string | null;
  recent_vaults: string[];
  boot_error: string | null;
  config_path: string;
}

export interface Backend {
  kind: "tauri" | "demo";
  bootstrap(): Promise<Bootstrap>;
  openVault(path: string): Promise<VaultInfo>;
  createVault(path: string, name?: string): Promise<VaultInfo>;
  pickFolder(): Promise<string | null>;
  listNotes(): Promise<NoteSummary[]>;
  readNote(id: string): Promise<NoteRead>;
  writeNote(id: string, body: string): Promise<NoteWriteResult>;
  createNote(input: NewNoteInput): Promise<NoteSummary>;
  renameNote(id: string, title: string): Promise<NoteSummary>;
  resolveNote(query: string): Promise<NoteSummary | null>;
  search(query: string, limit?: number): Promise<SearchHit[]>;
  graph(): Promise<Graph>;
  history(id: string): Promise<HistoryView>;
  versionSave(id: string, label?: string): Promise<NoteMoment>;
  restoreMoment(id: string, blockId: string, momentId: string): Promise<NoteRead>;
  restoreVersion(id: string, versionId: string): Promise<NoteRead>;
  listThoughts(): Promise<Thought[]>;
  keepThought(text: string): Promise<Thought>;
  deleteThought(id: string): Promise<boolean>;
  crystallizeThought(id: string, title?: string): Promise<NoteSummary>;
  homeSummary(): Promise<HomeSummary>;
  windowAction(action: "minimize" | "toggle_maximize" | "close"): Promise<void>;
  // boards (edgeless canvas) — boards/<id>.json + BoardDoc Loro doc
  listBoards(): Promise<BoardSummary[]>;
  readBoard(id: string): Promise<BoardFile>;
  saveBoard(file: BoardFile): Promise<BoardSummary>;
  createBoard(title?: string): Promise<BoardFile>;
  deleteBoard(id: string): Promise<boolean>;
}
