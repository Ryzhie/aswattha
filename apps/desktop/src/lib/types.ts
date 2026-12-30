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
  extra?: Record<string, unknown>;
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
  extra?: Record<string, unknown>;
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

export type DiffRunKind = "equal" | "delete" | "insert";

export interface DiffRun {
  kind: DiffRunKind;
  text: string;
}

export interface DiffChange {
  old: string;
  new: string;
}

export interface DiffResult {
  change_count: number;
  changes: DiffChange[];
  old_runs: DiffRun[];
  new_runs: DiffRun[];
  unified_runs: DiffRun[];
}

export interface Lens {
  id: string;
  name: string;
  choices: Record<string, string>;
  created_at: number;
}

export interface Fork {
  id: string;
  note_id: string;
  title: string;
  from_moment_id?: string | null;
  from_label?: string | null;
  created_at: number;
}

export interface CommitResult {
  note_id: string;
  moments: Moment[];
  note_moment?: NoteMoment | null;
}

export interface NoteAtBlock {
  block_id: string;
  take_id: string;
  position: number;
  moment_id: string;
  text: string;
}

export interface NoteAtView {
  note_id: string;
  note_moment: NoteMoment;
  blocks: NoteAtBlock[];
}

export interface Thought {
  id: string;
  text: string;
  at: number;
  status?: string | null;
  about?: string | null;
  challenges?: string[];
  links?: string[];
  fork_of?: string | null;
  quote?: string | null;
  updated_at?: number | null;
}

export interface ThoughtPatch {
  text?: string | null;
  status?: string | null;
  about?: string | null;
  add_challenge?: string | null;
  add_link?: string | null;
  quote?: string | null;
}

export interface AboutNote {
  id: string;
  title: string;
}

export interface CrystallizeOptions {
  title?: string | null;
  state?: string | null;
  folder?: string | null;
  tags?: string[];
  about?: string | null;
}

export interface CrystallizePreview {
  thought_id: string;
  title: string;
  state: string;
  path: string;
  blocks: string[];
  tags: string[];
  about_note: AboutNote | null;
  links_to_add: string[];
}

export interface RelationInput {
  kind: string;
  target: string;
}

export interface FlowDraft {
  id: string;
  template_id: string;
  title: string;
  step: number;
  answers: Record<string, string>;
  created_at: number;
  updated_at: number;
}

export interface FlowCommitInput {
  title: string;
  state?: string | null;
  tags?: string[];
  blocks?: string[];
  relations?: RelationInput[];
  folder?: string | null;
  extra?: Record<string, unknown>;
  draft_id?: string | null;
}

export interface Highlight {
  id: string;
  note_id: string;
  note_title: string;
  quote: string;
  created_at: number;
  verdict?: string | null;
  last_return_at?: number | null;
}

export interface Attempt {
  id: string;
  kind: string;
  note_id?: string | null;
  note_title?: string | null;
  prompt?: string | null;
  answer?: string | null;
  grade?: string | null;
  arrow?: string | null;
  coverage?: number | null;
  confidence?: number | null;
  highlight_id?: string | null;
  target_id?: string | null;
  created_at: number;
}

export interface AttemptInput {
  kind: string;
  note_id?: string | null;
  note_title?: string | null;
  prompt?: string | null;
  answer?: string | null;
  grade?: string | null;
  arrow?: string | null;
  coverage?: number | null;
  confidence?: number | null;
  highlight_id?: string | null;
  target_id?: string | null;
}

export interface Judgement {
  id: string;
  kind: string;
  target?: string | null;
  proposal: string;
  verdict: string;
  note?: string | null;
  created_at: number;
}

export interface JudgementInput {
  kind: string;
  target?: string | null;
  proposal: string;
  verdict: string;
  note?: string | null;
}

export interface CollisionDismissal {
  a: string;
  b: string;
  at: number;
}

export interface PracticeStore {
  version: number;
  highlights: Highlight[];
  attempts: Attempt[];
  judgements: Judgement[];
  dismissed_collisions: CollisionDismissal[];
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
  noteAt(id: string, versionId: string): Promise<NoteAtView>;
  compareVersions(id: string, from: string, to: string): Promise<DiffResult>;
  compareMoments(id: string, blockId: string, from: string, to: string): Promise<DiffResult>;
  blockCommit(id: string, blockId: string, label?: string): Promise<CommitResult>;
  quietCapture(id: string): Promise<Moment[]>;
  branchTake(id: string, blockId: string, fromTake?: string, label?: string): Promise<BlockView>;
  newBlankTake(id: string, blockId: string, label?: string): Promise<BlockView>;
  chooseTake(id: string, blockId: string, takeId: string): Promise<BlockView>;
  labelTake(id: string, blockId: string, takeId: string, label?: string): Promise<BlockView>;
  listLenses(id: string): Promise<Lens[]>;
  saveLens(id: string, name: string): Promise<Lens>;
  applyLens(id: string, lensId: string): Promise<NoteRead>;
  forkNote(id: string, versionId?: string): Promise<NoteSummary>;
  listForks(id: string): Promise<Fork[]>;
  saveDiffNote(id: string, from: string, to: string, fromLabel?: string, toLabel?: string): Promise<NoteSummary>;
  listThoughts(): Promise<Thought[]>;
  keepThought(text: string): Promise<Thought>;
  deleteThought(id: string): Promise<boolean>;
  updateThought(id: string, patch: ThoughtPatch): Promise<Thought>;
  forkThought(id: string, text?: string): Promise<Thought>;
  restoreThought(thought: Thought): Promise<Thought>;
  crystallizePreview(id: string, opts?: CrystallizeOptions): Promise<CrystallizePreview>;
  crystallizeThought(id: string, opts?: CrystallizeOptions): Promise<NoteSummary>;
  setNoteState(id: string, to: string, reason?: string): Promise<NoteSummary>;
  setNoteRelations(id: string, relations: RelationInput[]): Promise<NoteSummary>;
  setNoteExtra(id: string, key: string, value: unknown): Promise<NoteSummary>;
  flowDrafts(): Promise<FlowDraft[]>;
  flowDraftSave(draft: FlowDraft): Promise<FlowDraft>;
  flowDraftDelete(id: string): Promise<boolean>;
  flowCommit(input: FlowCommitInput): Promise<NoteSummary>;
  practiceState(): Promise<PracticeStore>;
  practiceAddHighlight(note: string, quote: string): Promise<Highlight>;
  practiceRemoveHighlight(id: string): Promise<boolean>;
  practiceRecordAttempt(input: AttemptInput): Promise<Attempt>;
  practiceRecordJudgement(input: JudgementInput): Promise<Judgement>;
  practiceSetHighlightVerdict(id: string, verdict: string): Promise<Highlight | null>;
  practiceDismissCollision(a: string, b: string): Promise<void>;
  homeSummary(): Promise<HomeSummary>;
  windowAction(action: "minimize" | "toggle_maximize" | "close"): Promise<void>;
  // boards (edgeless canvas) — boards/<id>.json + BoardDoc Loro doc
  listBoards(): Promise<BoardSummary[]>;
  readBoard(id: string): Promise<BoardFile>;
  saveBoard(file: BoardFile): Promise<BoardSummary>;
  createBoard(title?: string): Promise<BoardFile>;
  deleteBoard(id: string): Promise<boolean>;
}
