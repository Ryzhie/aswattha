// Wire types — mirror the serde structs of aswattha-core / aswattha-app.

import type { BoardFile, BoardSummary } from "../canvas/model";
import type { EmbedView, ThoughtBackend } from "../editor/types";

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

export type BlockLinkKind = "opposes" | "questions" | "supports" | "defines" | "answers" | "leads_to" | "illustrates";
export type LinkOrigin = "explicit" | "inferred";
export type BlockKindName =
  | "plain"
  | "branch"
  | "branch_span"
  | "question"
  | "claim"
  | "definition"
  | "evidence"
  | "quote"
  | "contrast"
  | "fleeting"
  | "aside"
  | "step"
  | "heading";

export interface BlockLinkView {
  id: string;
  from: string;
  to: string;
  type: BlockLinkKind;
  origin: LinkOrigin;
  confidence?: number | null;
  reason?: string | null;
  created_at: number;
  stale?: boolean;
}

export interface SourceRef {
  source_id: string;
  page?: number | null;
  spine_index?: number | null;
  plate?: number | null;
  start_ms?: number | null;
  end_ms?: number | null;
  /** W64 — quotes pulled from a Library book name the book, not a source note. */
  book_id?: number | null;
  highlight_id?: number | null;
  location?: string | null;
  label?: string | null;
  /** W107 — a quote from a YouTube video: the video id and its title. */
  video_id?: string | null;
  title?: string | null;
  /** W108 — a quote from an essay: the essay's id, its author and its title. */
  essay_id?: string | null;
  author?: string | null;
}

/** W64 — a source passage a typed block repeats word for word. */
export interface QuoteMatch {
  source_id: string;
  source_title: string;
  source_author?: string | null;
  source_kind: string;
  block_id: string;
  matched_words: number;
  passage: string;
  char_start: number;
  char_end: number;
  start_ms?: number | null;
  end_ms?: number | null;
  page?: number | null;
  locator_label: string;
}

export interface QuoteAnnotationInput {
  block_id: string;
  start: number;
  end: number;
  locator?: unknown;
}

export interface QuoteInsertInput {
  note: string;
  text: string;
  source?: SourceRef | null;
  synthesis?: string | null;
  after?: string | null;
  annotation?: QuoteAnnotationInput | null;
}

export interface QuoteConvertInput {
  source?: SourceRef | null;
  annotation?: QuoteAnnotationInput | null;
}

export interface BlockSuggestion {
  to: string;
  confidence: number;
  reason: string;
}

export interface InferredKind {
  kind: BlockKindName;
  confidence: number;
  reason: string;
}

export interface RelationSuggestion {
  type_id: string;
  reason: string;
}

export interface BlockView {
  id: string;
  position: number;
  take_id: string;
  text: string;
  takes: TakeView[];
  moment_count: number;
  updated_at: number;
  parent?: string | null;
  depth?: number;
  order_key?: string;
  kind?: BlockKindName;
  step?: number | null;
  links?: BlockLinkView[];
  source_refs?: SourceRef[];
  /** W63 — the stream section this thought is grouped under. */
  section?: string | null;
  /** W64 — a quote's synthesis in the writer's own words (never merged). */
  synthesis?: string | null;
}

export interface Edge {
  id: string;
  from: string;
  to: string;
  type: string;
  created_at: number;
  origin?: LinkOrigin;
  confidence?: number | null;
  reason?: string | null;
}

export interface NoteView extends NoteSummary {
  blocks: BlockView[];
  edges: Edge[];
  extra?: Record<string, unknown>;
  embeds?: EmbedView[];
  /** Tags derived from inline #hashtags in the note body. */
  inline_tags?: string[];
}

export interface TagCount {
  tag: string;
  count: number;
  frontmatter_count: number;
  inline_count: number;
}

export interface TagRenameResult {
  from: string;
  to: string;
  notes_changed: number;
  note_ids: string[];
}

export interface TagDeleteResult {
  tag: string;
  notes_changed: number;
  note_ids: string[];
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
  warnings?: string[];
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

/** Snapshot returned by folder mutations: refreshed notes + real folders. */
export interface VaultTree {
  notes: NoteSummary[];
  folders: string[];
}

export interface SemanticStatus {
  model: string;
  model_dir: string;
  installed: boolean;
  dim: number;
  notes: number;
  embedded: number;
  pending: number;
  /** True while the 23 MB model files are downloading. */
  downloading?: boolean;
  downloaded?: number;
  total?: number;
}

export interface SemanticIndexReport {
  embedded: number;
  remaining: number;
  notes: number;
  ms: number;
}

export interface TagSuggestion {
  tag: string;
  note_ids: string[];
  terms: string[];
  score: number;
}

export interface GeminiStatus {
  configured: boolean;
  model: string;
  calls_today: number;
  cached: number;
}

export interface GeminiTags {
  note_id: string;
  tags: string[];
  source: "cache" | "gemini";
  sent_chars: number;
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
  /** W67 — "inferred" for a Gardener suggestion (dashed), unset for a written link or relation. */
  origin?: string | null;
}

export interface UnresolvedLink {
  from: string;
  target: string;
  kind: string;
  count: number;
}

export interface ConceptBranch {
  id: string;
  name: string;
  color: string;
  summary: string;
  members: string[];
  integration: number;
  distinctness: number;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  unresolved: UnresolvedLink[];
  concepts?: ConceptBranch[];
}

/** W68 — a concept: a cluster of closely interconnected notes. */
export interface ConceptScore {
  integration: number;
  density: number;
  coherence: number;
  distinctness: number;
  internal_relations: number;
  internal_echoes: number;
  cut_to_outside: number;
  assessed_ms: number;
}

export interface Concept {
  id: string;
  name: string;
  summary: string;
  members: string[];
  color: string;
  created_ms: number;
  updated_ms: number;
  name_edited?: boolean;
  color_edited?: boolean;
  origin: string;
  manual?: boolean;
  score: ConceptScore;
}

export interface ConceptSuggestion {
  members: string[];
  name: string;
  summary: string;
  color: string;
  score: ConceptScore;
}

export interface ConceptMember {
  id: string;
  title: string;
  path: string;
  tags: string[];
}

export interface ConceptHolding {
  from_id: string;
  from_title: string;
  to_id: string;
  to_title: string;
  kind: string;
  basis: "relation" | "link" | "echo" | "inferred" | string;
  weight: number;
  similarity?: number | null;
}

export interface ConceptDetail {
  concept: Concept;
  members: ConceptMember[];
  holding: ConceptHolding[];
  integration_label: string;
  integration_words: string;
  distinctness_label: string;
  distinctness_words: string;
  outside_ties: number;
}

export interface ConceptRecomputeReport {
  created: number;
  updated: number;
  dissolved: number;
  kept: number;
  suggestions: number;
  concepts: Concept[];
  ms: number;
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

/** W63 — one link a thought carries (a block thread or a wiki-link). */
export interface ThoughtLinkView {
  kind: string;
  direction: "out" | "in";
  label: string;
  target: string;
  target_note_id?: string | null;
  target_block_id?: string | null;
}

/** W63 — one thought in the library: a block seen across the whole vault. */
export interface ThoughtEntry {
  id: string;
  note_id: string;
  stream_title: string;
  stream_path: string;
  text: string;
  kind: BlockKindName;
  section_id?: string | null;
  section?: string | null;
  tags: string[];
  created_ms: number;
  updated_ms: number;
  words: number;
  links: ThoughtLinkView[];
  backlinks: ThoughtLinkView[];
}

/** W63 — a stream/thought that references a thought (its "appears in" list). */
export interface ThoughtRef {
  block_id: string;
  from_note_id: string;
  from_note_title: string;
  from_block_id: string;
  from_text: string;
  raw: string;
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

export interface AppSnapshot {
  notes: NoteSummary[];
  graph: Graph;
  home: HomeSummary;
  thoughts: Thought[];
  folders?: string[];
}

export interface GraphHome {
  graph: Graph;
  home: HomeSummary;
}

export interface Backend {
  kind: "tauri" | "demo";
  bootstrap(): Promise<Bootstrap>;
  openVault(path: string): Promise<VaultInfo>;
  createVault(path: string, name?: string): Promise<VaultInfo>;
  pickFolder(): Promise<string | null>;
  exportAsw(query: string): Promise<string>;
  exportAswVault(dir: string): Promise<string[]>;
  listNotes(): Promise<NoteSummary[]>;
  readNote(id: string): Promise<NoteRead>;
  writeNote(id: string, body: string): Promise<NoteWriteResult>;
  createNote(input: NewNoteInput): Promise<NoteSummary>;
  renameNote(id: string, title: string): Promise<NoteSummary>;
  moveNote(id: string, path: string): Promise<NoteSummary>;
  setNoteTags(id: string, tags: string[]): Promise<NoteSummary>;
  tagCounts(): Promise<TagCount[]>;
  renameTag(from: string, to: string): Promise<TagRenameResult>;
  deleteTag(tag: string): Promise<TagDeleteResult>;
  listFolders(): Promise<string[]>;
  createFolder(relPath: string): Promise<VaultTree>;
  renameFolder(path: string, newName: string): Promise<VaultTree>;
  resolveNote(query: string): Promise<NoteSummary | null>;
  search(query: string, limit?: number): Promise<SearchHit[]>;
  /** W55 — local semantic engine (desktop only; absent in the demo vault). */
  semanticStatus?(): Promise<SemanticStatus>;
  semanticInstall?(): Promise<SemanticStatus>;
  semanticVectorise?(limit?: number): Promise<SemanticIndexReport>;
  semanticSearch?(query: string, limit?: number): Promise<SearchHit[]>;
  semanticTagSuggestions?(): Promise<TagSuggestion[]>;
  /** W55 — optional cloud tier (Gemini), desktop only, explicit actions only. */
  geminiStatus?(): Promise<GeminiStatus>;
  geminiSuggestTags?(noteId: string): Promise<GeminiTags>;
  /** W55 — weight of the semantic cosine in the Gardener bond blend (0..1). */
  setBondWeight?(weight: number): Promise<number>;
  /** W68 — concepts as branches of the tree. */
  concepts(): Promise<Concept[]>;
  conceptSuggestions(): Promise<ConceptSuggestion[]>;
  conceptDetail(id: string): Promise<ConceptDetail>;
  conceptsRecompute(): Promise<ConceptRecomputeReport>;
  conceptsTick(): Promise<ConceptRecomputeReport | null>;
  conceptPromote(name: string | null, members: string[]): Promise<Concept>;
  conceptAddNote(concept: string, note: string): Promise<Concept>;
  conceptRemoveNote(concept: string, note: string): Promise<Concept>;
  conceptRename(concept: string, name: string): Promise<Concept>;
  conceptSetColor(concept: string, color: string): Promise<Concept>;
  conceptMerge(concept: string, other: string): Promise<Concept>;
  conceptDissolve(concept: string): Promise<void>;
  conceptDismiss(members: string[]): Promise<void>;
  conceptAccept(members: string[], name: string | null): Promise<Concept>;
  graph(): Promise<Graph>;
  /** W63 — every thought (block) across every stream, with its links. */
  thoughtLibrary?(): Promise<ThoughtEntry[]>;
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
  // W43 — block links, inference, annotations, source formats
  blockLinks(id: string): Promise<BlockLinkView[]>;
  setBlockLink(id: string, from: string, to: string, kind: BlockLinkKind, origin?: LinkOrigin): Promise<BlockLinkView>;
  clearBlockLink(id: string, from: string, kind: BlockLinkKind): Promise<boolean>;
  confirmBlockLink(id: string, edgeId: string): Promise<BlockLinkView>;
  inferBlockLinks(id: string): Promise<BlockLinkView[]>;
  suggestBlockTarget(id: string, from: string, kind: BlockLinkKind): Promise<BlockSuggestion | null>;
  inferBlockKind(text: string): Promise<InferredKind>;
  blockAnnotations(id: string): Promise<Record<string, AnnotationView[]>>;
  // W64 — quote the source, write the synthesis, word-for-word guard
  quoteMatch(text: string, minWords?: number): Promise<QuoteMatch | null>;
  quoteInsert(input: QuoteInsertInput): Promise<BlockView>;
  quoteConvert(note: string, block: string, input: QuoteConvertInput): Promise<BlockView>;
  suggestRelationType(fromNote: string, toNote: string): Promise<RelationSuggestion>;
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
  // W109 — questions as their own object, generator, spaced repetition
  questionState?(): Promise<QuestionStore>;
  questionAdd?(input: NewQuestionInput): Promise<Question>;
  questionDelete?(id: string): Promise<boolean>;
  questionRecordAttempt?(id: string, grade: QuestionGrade, seconds: number): Promise<Question>;
  questionDismiss?(key: string): Promise<QuestionStore>;
  questionGenerate?(scope: QuestionScope): Promise<QuestionGeneration>;
  homeSummary(): Promise<HomeSummary>;
  snapshot?(): Promise<AppSnapshot>;
  graphHome?(): Promise<GraphHome>;
  windowAction(action: "minimize" | "toggle_maximize" | "close"): Promise<void>;
  // boards (edgeless canvas) — boards/<id>.json + BoardDoc Loro doc
  listBoards(): Promise<BoardSummary[]>;
  readBoard(id: string): Promise<BoardFile>;
  saveBoard(file: BoardFile): Promise<BoardSummary>;
  createBoard(title?: string): Promise<BoardFile>;
  deleteBoard(id: string): Promise<boolean>;
  libraryOverview(): Promise<LibraryView>;
  sourceCreate(input: NewSource): Promise<SourceDetail>;
  sourceImportFile(input: ImportSourceInput): Promise<SourceDetail>;
  sourceGet(id: string): Promise<SourceDetail>;
  sourceUpdate(id: string, patch: SourcePatch): Promise<SourceDetail>;
  sourceSetReading(input: SourceReadingInput): Promise<SourceDetail>;
  sourceDelete(id: string): Promise<boolean>;
  sourceAnnotate(input: NewAnnotation): Promise<Annotation>;
  sourceUpdateAnnotation(input: UpdateAnnotationInput): Promise<Annotation>;
  sourceResolveAnnotation(input: ResolveAnnotationInput): Promise<Annotation>;
  sourceDeleteAnnotation(input: AnnotationRef): Promise<boolean>;
  sourcePdfLayout(id: string): Promise<PdfPageLayout[]>;
  /** W52 — the source's original image (a plate) as bytes the reader shows directly. */
  sourceImage(id: string): Promise<PageImage | null>;
  sourcePdfRects(input: SourceRectInput): Promise<[number, number, number, number][]>;
  sourceTranscript(id: string): Promise<Transcript | null>;
  sourceSaveTranscript(input: TranscriptInput): Promise<Transcript>;
  sourceQuoteToNote(input: QuoteToNoteInput): Promise<NoteSummary>;
  sourceMirror(id: string): Promise<MirrorView>;
  sourceDna(id: string): Promise<SourceDNA>;
  sourceRebuildDna(id: string): Promise<SourceDetail>;
  shelfCreate(name: string): Promise<Shelf>;
  shelfDelete(id: string): Promise<boolean>;
  vocabularyGrowth(): Promise<GrowthPoint[]>;
  lexiconOverview(): Promise<LexiconOverview>;
  lexiconWord(query: string): Promise<WordCard>;
  lexiconLookup(input: LexiconLookupInput): Promise<WordCard>;
  lexiconAdd(input: LexiconAddInput): Promise<WordCard>;
  lexiconSetGloss(input: LexiconGlossInput): Promise<WordCard>;
  lexiconReview(input: LexiconReviewInput): Promise<WordCard>;
  lexiconSetIgnored(input: LexiconIgnoreInput): Promise<WordCard>;
  lexiconGraph(): Promise<LexiconGraph>;
  lexiconIndex(): Promise<LexiconIndexEntry[]>;
  voiceNote(noteId: string): Promise<VoiceReport>;
  voiceVault(): Promise<VaultVoice>;
  sheetTemplate(paper: SheetPaper): Promise<string>;
  captureOcr(input: CaptureOcrInput): Promise<CaptureSheet>;
  captureCommit(input: CaptureCommitInput): Promise<CaptureCommitResult>;
  captureDiscard(id: string): Promise<boolean>;
  captureList(): Promise<CaptureSheet[]>;
  captureGet(id: string): Promise<CaptureSheet | null>;
  captureUpdateBlocks(input: CaptureUpdateInput): Promise<CaptureSheet>;
  thought: ThoughtBackend;
  // W23 book library — BookOrbit + Calibre model (Library/ + metadata.db)
  booksView(filter: BookFilter): Promise<BookLibraryView>;
  bookDetail(id: number): Promise<BookDetail>;
  bookPickFiles(): Promise<string[]>;
  bookImportPaths(paths: string[]): Promise<ImportReport>;
  bookImportFile(input: ImportBookInput): Promise<ImportResult>;
  bookImportCancel(): Promise<boolean>;
  bookUpdate(id: number, patch: BookPatch): Promise<BookDetail>;
  bookSetStatus(input: BookStatusInput): Promise<BookDetail>;
  bookSetProgress(input: BookProgressInput): Promise<BookDetail>;
  bookAddHighlight(input: NewHighlightInput): Promise<BookHighlight>;
  bookUpdateHighlight(id: number, patch: HighlightPatch): Promise<BookHighlight>;
  bookDeleteHighlight(id: number): Promise<boolean>;
  bookCollectionCreate(name: string, description?: string | null): Promise<BookCollection>;
  bookCollectionDelete(id: number): Promise<boolean>;
  bookSetCollections(bookId: number, collectionIds: number[]): Promise<BookDetail>;
  bookRemove(id: number): Promise<boolean>;
  bookCover(id: number): Promise<CoverData | null>;
  bookRescan(): Promise<ScanReport>;
  bookRead(id: number): Promise<BookRead>;
  bookPageImage(id: number, page: number, dpi?: number): Promise<PageImage>;
  bookFile(id: number): Promise<BookFile>;
  // W107 — Input · YouTube: reference channels → recent videos → transcript
  youtubeState(): Promise<YouTubeState>;
  youtubeAddChannel(input: string): Promise<YouTubeState>;
  youtubeRemoveChannel(id: string): Promise<YouTubeState>;
  youtubeRefresh(channel?: string | null): Promise<YouTubeRefresh>;
  youtubeTranscript(videoId: string): Promise<YTTranscript>;
  youtubeSetIntent(videoId: string, intent: string | null): Promise<YTVideo>;
  youtubeSetWatched(videoId: string, watched: boolean): Promise<YTVideo>;
  // W108 — Input · Essays: Substack, Medium and any RSS feed → the feed → a reader
  essaysState(): Promise<EssaysState>;
  essaysAddSubscription(input: string): Promise<EssaysState>;
  essaysRemoveSubscription(id: string): Promise<EssaysState>;
  essaysRefresh(subscription?: string | null): Promise<EssaysRefresh>;
  essaysContent(essayId: string): Promise<EssayContent>;
  essaysSetIntent(essayId: string, intent: string | null): Promise<EssayEntry>;
  essaysSetSynthesis(essayId: string, synthesis: string | null): Promise<EssayEntry>;
  essaysSetRead(essayId: string, read: boolean): Promise<EssayEntry>;
  // W111 — Internet: read a page, search the web, keep pages on a shelf
  webState(): Promise<WebState>;
  webFetch(url: string): Promise<WebPage>;
  webSearch(query: string): Promise<WebSearchResults>;
  webKeep(input: KeepInput): Promise<WebState>;
  webSetIntent(id: string, intent: string | null): Promise<WebState>;
  webRemove(id: string): Promise<WebState>;
  // W115 — Input · Reddit: subreddits → the week's top posts → a reader → a saved shelf
  redditState(): Promise<RedditState>;
  redditAddSubreddit(input: string): Promise<RedditState>;
  redditRemoveSubreddit(id: string): Promise<RedditState>;
  redditRefresh(subreddit?: string | null): Promise<RedditRefresh>;
  redditSave(id: string): Promise<RedditState>;
  redditSetIntent(id: string, intent: string | null): Promise<RedditState>;
  redditSetRead(id: string, read: boolean): Promise<RedditState>;
  redditRemoveSaved(id: string): Promise<RedditState>;
  // W110 — Life: one capture line files calendar / todos / money / water / pages / goals
  lifeState(): Promise<LifeState>;
  lifeCapture(draft: LifeDraft): Promise<LifeCapture>;
  lifeTodoAdd(text: string): Promise<LifeState>;
  lifeTodoSet(id: string, done: boolean): Promise<LifeState>;
  lifeGoalAdd(title: string, nextStep?: string | null): Promise<LifeState>;
  lifeGoalNext(id: string, nextStep: string | null): Promise<LifeState>;
  lifeCountAdd(kind: "water" | "pages", delta: number, date?: string | null): Promise<LifeState>;
  lifeHabitAdd(name: string, target?: string | null): Promise<LifeState>;
  lifeHabitToggle(id: string, date?: string | null): Promise<LifeState>;
  lifeWorkoutAdd(name: string, minutes: number, note?: string | null, date?: string | null): Promise<LifeState>;
  lifeWeightAdd(kg: number, date?: string | null): Promise<LifeState>;
  // W112 — Input · Books: a reading list, its highlights, and resurfacing
  readingState(): Promise<ReadingListState>;
  readingAddBook(title: string, author: string): Promise<ReadingListState>;
  readingSetBook(patch: ReadingBookPatch): Promise<ReadingListState>;
  readingAddHighlight(input: ReadingHighlightInput): Promise<ReadingListState>;
  readingDeleteHighlight(id: string): Promise<ReadingListState>;
  readingKeepHighlight(id: string): Promise<ReadingListState>;
  readingArchiveHighlight(id: string): Promise<ReadingListState>;
  // W113 — the Sunday reset and the vision board
  lifeResetSave(answers: ResetAnswers): Promise<LifeResetSaved>;
  visionState(): Promise<VisionState>;
  visionAdd(title: string, nextStep?: string | null): Promise<VisionState>;
  visionUpdate(id: string, title: string, nextStep: string | null): Promise<VisionState>;
  visionRemove(id: string): Promise<VisionState>;
  visionSetPhoto(id: string, dataUrl: string): Promise<VisionState>;
  visionPhoto(id: string): Promise<string | null>;
  // W117 — Plugins: local folders in .aswattha/plugins, each a manifest of plain commands
  pluginsList(): Promise<PluginList>;
  pluginsCreateExample(): Promise<PluginList>;
  pluginsOpenFolder(): Promise<string>;
  // W105 — Shelf Spin: a shelf photo read into books, matched and saved.
  shelfOcr?(input: ShelfOcrInput): Promise<ShelfRead>;
  shelfMatch?(lines: ShelfLine[]): Promise<ShelfMatch[]>;
  shelfSaveBooks?(books: ShelfBookInput[]): Promise<ShelfSaveReport>;
}

// ----- W107: Input · YouTube -----------------------------------------------

export interface YouTubeChannel {
  id: string;
  url: string;
  name: string;
  handle?: string | null;
  added_at: number;
  last_refreshed_at?: number | null;
  last_error?: string | null;
}

export interface YTVideo {
  id: string;
  title: string;
  channel_id: string;
  channel_name: string;
  /** YYYY-MM-DD when YouTube gave a date (exact or approximate). */
  published?: string | null;
  published_ts?: number | null;
  duration_s: number;
  views: number;
  /** What I want from it — one line, mine. */
  intent?: string | null;
  watched: boolean;
  added_at: number;
  updated_at: number;
}

export interface YouTubeState {
  schema: number;
  channels: YouTubeChannel[];
  videos: YTVideo[];
}

export interface RefreshChannelResult {
  channel_id: string;
  name: string;
  fetched: number;
  added: number;
  error?: string | null;
}

export interface YouTubeRefresh {
  state: YouTubeState;
  results: RefreshChannelResult[];
}

export interface YTSegment {
  start_ms: number;
  end_ms: number;
  text: string;
}

export interface YTTranscript {
  video_id: string;
  lang: string;
  fetched_at: number;
  segments: YTSegment[];
}

// ----- W108: Input · Essays ------------------------------------------------

export interface EssaySubscription {
  id: string;
  /** "substack" | "medium-author" | "medium-tag" | "rss" */
  kind: string;
  name: string;
  /** The feed URL actually fetched. */
  url: string;
  /** What the person pasted. */
  input?: string;
  added_at: number;
  last_refreshed_at?: number | null;
  last_error?: string | null;
}

export interface EssayEntry {
  id: string;
  subscription_id: string;
  source_name: string;
  title: string;
  author: string;
  /** YYYY-MM-DD when the feed gave a date. */
  published?: string | null;
  published_ts?: number | null;
  link: string;
  /** The feed's own summary, plain text. */
  summary: string;
  /** What I want from it — one line, mine. */
  intent?: string | null;
  /** Build on this — what I make of it, in my own words. */
  synthesis?: string | null;
  read: boolean;
  added_at: number;
  updated_at: number;
}

export interface EssaysState {
  schema: number;
  subscriptions: EssaySubscription[];
  entries: EssayEntry[];
}

export interface EssayRefreshResult {
  subscription_id: string;
  name: string;
  fetched: number;
  added: number;
  error?: string | null;
}

export interface EssaysRefresh {
  state: EssaysState;
  results: EssayRefreshResult[];
}

export interface EssayContent {
  essay_id: string;
  fetched_at: number;
  paragraphs: string[];
  /** True when this is the whole essay; false when only the feed's summary is here. */
  complete: boolean;
  /** Plain words when the full text could not be fetched. */
  note?: string | null;
}

// W111 — Internet: a page read in the surface, search results, and the shelf
// of kept pages in .aswattha/input/web.json.
export interface WebPage {
  url: string;
  title: string;
  domain: string;
  paragraphs: string[];
  fetched_at: number;
}

export interface WebSearchHit {
  title: string;
  url: string;
  domain: string;
  snippet: string;
}

export interface WebSearchResults {
  query: string;
  hits: WebSearchHit[];
  fetched_at: number;
}

export interface WebEntry {
  id: string;
  url: string;
  title: string;
  domain: string;
  intent?: string | null;
  paragraphs: string[];
  saved_at: number;
  updated_at?: number | null;
}

export interface WebState {
  schema: number;
  entries: WebEntry[];
}

export interface KeepInput {
  url: string;
  title: string;
  domain: string;
  paragraphs: string[];
}

// W115 — Input · Reddit: the subreddits you follow, their top posts of the
// week as a feed, and a shelf of posts kept in .aswattha/input/reddit.json.
export interface RedditSub {
  id: string;
  /** The subreddit's name without r/ (lower-case). */
  name: string;
  /** r/askphilosophy, as the surface shows it. */
  display: string;
  input?: string;
  added_at: number;
  last_refreshed_at?: number | null;
  last_error?: string | null;
}

export interface RedditPost {
  id: string;
  reddit_id: string;
  subreddit_id: string;
  subreddit: string;
  title: string;
  author: string;
  /** The thread's address on reddit.com. */
  url: string;
  /** For a link post: where it points. Empty for a self post. */
  link_url?: string | null;
  self_text: string;
  score: number;
  comments: number;
  /** When it was posted, epoch seconds. */
  created_ts: number;
  flair?: string | null;
  read: boolean;
  /** What I want from it — one line, mine. */
  intent?: string | null;
  saved: boolean;
  fetched_at: number;
}

export interface RedditSaved {
  id: string;
  reddit_id: string;
  subreddit: string;
  title: string;
  author: string;
  url: string;
  link_url?: string | null;
  text: string;
  intent?: string | null;
  read: boolean;
  score: number;
  comments: number;
  created_ts: number;
  saved_at: number;
  updated_at?: number | null;
}

export interface RedditState {
  schema: number;
  subreddits: RedditSub[];
  posts: RedditPost[];
  saved: RedditSaved[];
}

export interface RedditRefreshResult {
  subreddit_id: string;
  name: string;
  fetched: number;
  added: number;
  error?: string | null;
}

export interface RedditRefresh {
  state: RedditState;
  results: RedditRefreshResult[];
}

// W56 — reading a book: EPUB spine chapters (reflow) or PDF pages.
export interface BookChapter {
  index: number;
  title: string;
  html: string | null;
  text: string;
  page: number | null;
}

export interface BookResume {
  chapter: number;
  percent: number;
}

export interface BookRead {
  book_id: number;
  format: string;
  mode: "reflow" | "pages";
  title: string;
  authors: string[];
  chapters: BookChapter[];
  total_pages: number | null;
  resume: BookResume | null;
}

export interface PageImage {
  mime: string;
  data_base64: string;
}

// W96 — the book's own file, so the reader shows the real PDF pages.
export interface BookFile {
  mime: string;
  data_base64: string;
  size_bytes: number;
}

// ----- W15: Library, linguistic mirror, lexicon, field sheets --------------

export type SourceKind = "book" | "essay" | "article" | "video" | "talk" | "paper" | "lecture" | "podcast" | "spec" | "url" | "pdf" | "epub" | "other";
export type ReadingState = "unread" | "reading" | "finished" | "abandoned";
export type Mastery = "seen" | "looked_up" | "recognised" | "used" | "owned";
export type Pos = "noun" | "verb" | "adjective" | "adverb" | "other";
export type SheetPaper = "a6" | "a5" | "a4";
export type CaptureTarget = "new_note" | "note" | "think";
export type CaptureStatus = "preview" | "committed" | "discarded";

export interface Shelf {
  id: string;
  name: string;
  created_at: number;
}

export type SourceFormatKind = "pdf" | "epub" | "image" | "audio";

export interface SourceFormat {
  kind: SourceFormatKind;
  path: string;
  pages?: number | null;
  sha256?: string | null;
  added_at: number;
  width?: number | null;
  height?: number | null;
  duration_ms?: number | null;
}

export interface SpineChapter {
  index: number;
  href: string;
  title: string;
  idref?: string | null;
}

export interface TranscriptSegment {
  start_ms: number;
  end_ms: number;
  text: string;
}

export interface Transcript {
  source_id: string;
  segments: TranscriptSegment[];
}

export interface PdfWordBox {
  text: string;
  rect: [number, number, number, number];
}

export interface PdfPageLayout {
  page: number;
  width: number;
  height: number;
  words: PdfWordBox[];
}

export interface Source {
  id: string;
  note_id: string;
  title: string;
  author?: string | null;
  kind: SourceKind;
  url?: string | null;
  year?: number | null;
  hash: string;
  added_at: number;
  updated_at: number;
  chunks: number;
  words: number;
  reading_state: ReadingState;
  progress: number;
  shelf_id?: string | null;
  admitted_by?: string | null;
  cut_reason?: string | null;
  tags: string[];
  path: string;
  coverage: number;
  formats?: SourceFormat[];
  page_count?: number | null;
  spine?: SpineChapter[];
  duration_ms?: number | null;
}

export interface LibraryCounts {
  total: number;
  unread: number;
  reading: number;
  finished: number;
  abandoned: number;
  by_kind: Record<string, number>;
}

export interface LibraryView {
  sources: Source[];
  shelves: Shelf[];
  counts: LibraryCounts;
}

export interface NewSource {
  title: string;
  author?: string | null;
  kind?: SourceKind | null;
  url?: string | null;
  year?: number | null;
  text: string;
  shelf_id?: string | null;
  tags?: string[];
  admitted_by?: string | null;
  reading_state?: ReadingState | null;
}

export interface ImportSourceInput {
  filename: string;
  data_base64?: string | null;
  text?: string | null;
  title?: string | null;
  author?: string | null;
  kind?: SourceKind | null;
  url?: string | null;
  year?: number | null;
  shelf_id?: string | null;
  tags?: string[];
  admitted_by?: string | null;
  transcript?: TranscriptSegment[] | null;
}

export interface SourcePatch {
  title?: string | null;
  author?: string | null;
  kind?: SourceKind | null;
  url?: string | null;
  year?: number | null;
  shelf_id?: string | null;
  clear_shelf?: boolean;
  reading_state?: ReadingState | null;
  progress?: number | null;
  tags?: string[] | null;
  cut_reason?: string | null;
}

export interface SourceReadingInput {
  id: string;
  reading_state?: ReadingState | null;
  progress?: number | null;
}

export type AnnotationRelation = "challenges" | "questions" | "contradicts" | "supports" | "expands";

export type Locator =
  | { format: "pdf"; page: number; rects?: [number, number, number, number][]; char_start?: number; char_end?: number }
  | { format: "epub"; spine_index: number; href: string; char_start?: number; char_end?: number }
  | { format: "image"; plate: number; region: [number, number][] }
  | { format: "audio"; start_ms: number; end_ms: number };

export interface Annotation {
  id: string;
  source_id: string;
  block_id: string;
  start: number;
  end: number;
  quote: string;
  kind: "highlight" | "note";
  note?: string | null;
  color?: string | null;
  created_at: number;
  updated_at: number;
  schema?: number;
  relation?: AnnotationRelation | null;
  target_block_id?: string | null;
  locator?: Locator | null;
  parent_id?: string | null;
  resolved?: boolean;
}

export interface AnnotationView extends Annotation {
  source_title: string;
  source_author?: string | null;
  source_kind: SourceKind;
}

export interface NewAnnotation {
  source_id: string;
  block_id: string;
  start: number;
  end: number;
  quote?: string | null;
  kind?: "highlight" | "note" | null;
  note?: string | null;
  color?: string | null;
  relation?: AnnotationRelation | null;
  target_block_id?: string | null;
  locator?: Locator | null;
  parent_id?: string | null;
}

export interface AnnotationRef {
  source_id: string;
  annotation_id: string;
}

export interface ResolveAnnotationInput {
  source_id: string;
  annotation_id: string;
  resolved: boolean;
}

export interface UpdateAnnotationInput {
  source_id: string;
  annotation_id: string;
  note?: string | null;
  color?: string | null;
  relation?: AnnotationRelation | null;
  target_block_id?: string | null;
  locator?: Locator | null;
  resolved?: boolean | null;
}

export interface SourceRectInput {
  source_id: string;
  page: number;
  quote?: string;
}

export interface TranscriptInput {
  source_id: string;
  segments: TranscriptSegment[];
}

export interface QuoteToNoteInput {
  source_id: string;
  block_id: string;
  start: number;
  end: number;
  note?: string | null;
  relation?: AnnotationRelation | null;
  locator?: Locator | null;
}

export interface SourceBlock {
  id: string;
  position: number;
  text: string;
  kind: string;
  depth: number;
}

export interface SourceChunk {
  id: string;
  block_id: string;
  paragraph: number;
  sentence: number;
  text: string;
  start: number;
  end: number;
}

export interface PhrasePosition {
  block_id: string;
  paragraph: number;
  sentence: number;
  chunk_id: string;
  start: number;
  end: number;
}

export interface KeyPhrase {
  term: string;
  words: string[];
  score: number;
  tfidf: number;
  count: number;
  positions: PhrasePosition[];
}

export interface RareWord {
  word: string;
  count: number;
}

export interface ConnectiveCount {
  term: string;
  count: number;
}

export interface PersonProfile {
  first: number;
  second: number;
  third: number;
}

export interface TenseProfile {
  past: number;
  present: number;
  future: number;
}

export interface PunctuationProfile {
  exclamation: number;
  question: number;
  semicolon: number;
  colon: number;
  em_dash: number;
  parenthesis: number;
  comma: number;
}

export interface VocabularyFingerprint {
  total_words: number;
  unique_words: number;
  type_token_ratio: number;
  avg_sentence_length: number;
  avg_word_length: number;
  hapax_count: number;
  rare_count: number;
  common_count: number;
  rare_words: RareWord[];
  connectives: ConnectiveCount[];
  person: PersonProfile;
  tense: TenseProfile;
  punctuation: PunctuationProfile;
}

export interface SourceCluster {
  id: string;
  label: string;
  terms: string[];
  paragraphs: number[];
  chunks: string[];
  size: number;
}

export interface ChainStep {
  role: string;
  sentence_id: string;
  chunk_id: string;
  text: string;
  paragraph: number;
  sentence: number;
}

export interface SourceChain {
  section: string;
  steps: ChainStep[];
}

export interface SourceSection {
  name: string;
  paragraphs: number[];
}

export interface SourceStats {
  paragraphs: number;
  sentences: number;
  words: number;
  unique_words: number;
  key_phrases: number;
  clusters: number;
  chains: number;
}

export interface SourceDNA {
  schema: number;
  source_id: string;
  computed_at: number;
  stats: SourceStats;
  chunks: SourceChunk[];
  sections: SourceSection[];
  key_phrases: KeyPhrase[];
  fingerprint: VocabularyFingerprint;
  clusters: SourceCluster[];
  chains: SourceChain[];
}

export interface SourceDetail {
  source: Source;
  blocks: SourceBlock[];
  annotations: Annotation[];
  dna: SourceDNA;
  shelves: Shelf[];
  formats?: SourceFormat[];
  page_count?: number | null;
  spine?: SpineChapter[];
  duration_ms?: number | null;
}

export interface MirrorContext {
  note_id: string;
  note_title: string;
  block_id: string;
  snippet: string;
  kind: "own" | "literature" | "quote";
}

export interface MirrorTerm {
  term: string;
  kind: "phrase" | "word";
  status: "metabolised" | "encountered" | "unmetabolised";
  source_count: number;
  own_count: number;
  encountered_count: number;
  words: string[];
  first_own_note_id?: string | null;
  first_own_note_title?: string | null;
  first_own_block_id?: string | null;
  first_own_at?: number | null;
  contexts: MirrorContext[];
}

export interface MirrorSection {
  section: string;
  phrase_total: number;
  phrase_metabolised: number;
  coverage: number;
}

export interface MirrorView {
  source_id: string;
  source_title: string;
  coverage: number;
  word_coverage: number;
  overall_coverage: number;
  phrase_total: number;
  phrase_metabolised: number;
  word_total: number;
  word_metabolised: number;
  terms: MirrorTerm[];
  sections: MirrorSection[];
  nudge: MirrorTerm[];
  vocabulary_growth: GrowthPoint[];
}

// ----- Lexicon -------------------------------------------------------------

export interface WordForm {
  form: string;
  pos: Pos;
  count: number;
  observed: boolean;
}

export interface ReviewState {
  enabled: boolean;
  due_at: number;
  interval_days: number;
  ease: number;
  reps: number;
  lapses: number;
  last_reviewed_at?: number | null;
  last_grade?: string | null;
}

/** W57 — how common a word is in English (offline frequency list, top 10k). */
export type FrequencyBand = "core" | "common" | "uncommon" | "rare";

export interface WordSummary {
  id: string;
  lemma: string;
  family_id: string;
  family_root: string;
  gloss?: string | null;
  mastery: Mastery;
  mastery_index: number;
  band: FrequencyBand;
  use_count: number;
  source_count: number;
  use_notes: number;
  use_blocks: number;
  forms: WordForm[];
  due: boolean;
  due_at: number;
  review_enabled: boolean;
  looked_up: boolean;
  recalled: boolean;
  added_manually: boolean;
  ignored: boolean;
  auto_discovered: boolean;
  origin_hint?: string | null;
  etymology_confidence?: string | null;
  first_seen_at: number;
  last_used_at?: number | null;
}

export interface FamilyView {
  id: string;
  root: string;
  members: string[];
  member_ids: string[];
  size: number;
}

export interface LexiconStats {
  total_words: number;
  total_families: number;
  due_count: number;
  source_words: number;
  own_words: number;
  by_mastery: Record<string, number>;
  auto_words: number;
  new_this_week: number;
  ignored_count: number;
  with_etymology: number;
  etymology_coverage: number;
  by_band: Record<string, number>;
}

export interface GrowthPoint {
  week: string;
  start_ms: number;
  new_words: number;
  total_words: number;
  source_words: number;
}

export interface LexiconOverview {
  words: WordSummary[];
  families: FamilyView[];
  stats: LexiconStats;
  due: WordSummary[];
  ignored: WordSummary[];
  growth: GrowthPoint[];
  updated_at: number;
}

export interface WordOccurrence {
  note_id: string;
  note_title: string;
  note_path: string;
  note_kind: "own" | "literature" | "source";
  block_id: string;
  count: number;
  snippet: string;
  at: number;
}

export interface Encounter {
  id: string;
  word_id: string;
  ref_kind: string;
  ref_id: string;
  snippet: string;
  at: number;
}

export interface EtymologyPart {
  form: string;
  gloss: string;
  language: string;
  kind: string;
}

export interface Etymology {
  origin_languages: string[];
  parts: EtymologyPart[];
  literal?: string | null;
  path?: string | null;
  root_key?: string | null;
  root_form?: string | null;
  root_meaning?: string | null;
  cognates: string[];
  confidence: "curated" | "likely" | "uncertain" | string;
  hint: string;
  source: string;
}

export interface RelatedWord {
  word: WordSummary;
  shared_blocks: number;
  shared_notes: number;
  score: number;
}

export interface WordLinks {
  root_key?: string | null;
  root_form?: string | null;
  root_meaning?: string | null;
  root_siblings: WordSummary[];
  cooccurring: RelatedWord[];
  nearest: RelatedWord[];
  notes: WordOccurrence[];
}

export interface WordCard {
  word: WordSummary;
  family: FamilyView;
  family_members: WordSummary[];
  occurrences: WordOccurrence[];
  encounters: Encounter[];
  review: ReviewState;
  etymology?: Etymology | null;
  links?: WordLinks | null;
}

export interface LexiconGraphNode {
  id: string;
  label: string;
  kind: "word" | "family" | "root" | string;
  mastery?: Mastery | null;
  family_id?: string | null;
  size: number;
  hint?: string | null;
}

export interface LexiconGraphEdge {
  source: string;
  target: string;
  kind: "family" | "root" | "cooccur" | string;
  weight: number;
}

export interface LexiconGraph {
  nodes: LexiconGraphNode[];
  edges: LexiconGraphEdge[];
}

export interface LexiconIndexEntry {
  id: string;
  lemma: string;
  forms: string[];
  gloss?: string | null;
  family_root: string;
  origin_hint?: string | null;
  band: FrequencyBand;
  mastery?: Mastery;
}

export interface LexiconIgnoreInput {
  word_id: string;
  ignored: boolean;
}

export interface LexiconLookupInput {
  word: string;
  source_id?: string | null;
  block_id?: string | null;
  snippet?: string | null;
}

export interface LexiconAddInput {
  word: string;
  gloss?: string | null;
}

export interface LexiconGlossInput {
  word_id: string;
  gloss?: string | null;
}

export interface LexiconReviewInput {
  word_id: string;
  grade: "again" | "hard" | "good" | "easy";
  now_ms?: number | null;
}

// ----- Field sheets capture -------------------------------------------------

export interface SheetLine {
  text: string;
  y: number;
  x: number;
  width: number;
  confidence: number;
  sigil?: string | null;
  depth: number;
}

export interface SheetBlock {
  kind: string;
  step?: number | null;
  depth: number;
  text: string;
  sigil?: string | null;
  confidence: number;
  low_confidence: boolean;
  facsimile: boolean;
  line_start: number;
  line_end: number;
}

export interface ParsedSheet {
  blocks: SheetBlock[];
  lines: SheetLine[];
  raw_text: string;
  source_ref?: string | null;
  sheet_code?: string | null;
  date_text?: string | null;
  confidence: number;
  low_confidence_blocks: number;
  warnings: string[];
}

export interface CaptureSheet {
  id: string;
  image_path?: string | null;
  ocr_json?: string | null;
  confidence: number;
  status: CaptureStatus;
  target_kind?: string | null;
  target_note_id?: string | null;
  target_thought_id?: string | null;
  source_ref?: string | null;
  created_at: number;
  committed_at?: number | null;
  blocks_added: number;
  facsimile: boolean;
  parsed?: ParsedSheet | null;
}

export interface CaptureOcrInput {
  image_base64?: string | null;
  filename?: string | null;
  text?: string | null;
  source_ref?: string | null;
}

export interface CaptureCommitInput {
  capture_id: string;
  target: CaptureTarget;
  note_id?: string | null;
  title?: string | null;
  blocks?: SheetBlock[] | null;
}

export interface CaptureCommitResult {
  capture_id: string;
  target_kind: string;
  note_id?: string | null;
  note_title?: string | null;
  thought_id?: string | null;
  blocks_added: number;
}

export interface CaptureUpdateInput {
  id: string;
  blocks: SheetBlock[];
}


// ----- W23: Book library (BookOrbit + Calibre model) ------------------------

export type BookReadStatus = "unread" | "want_to_read" | "reading" | "on_hold" | "rereading" | "read" | "skimmed" | "abandoned";

export interface BookCard {
  id: number;
  uuid: string;
  title: string;
  sort_title: string;
  subtitle: string | null;
  authors: string[];
  author_sort: string;
  series: string | null;
  series_index: number | null;
  tags: string[];
  formats: string[];
  primary_format: string | null;
  published_year: number | null;
  language: string | null;
  page_count: number | null;
  rating: number | null;
  has_cover: boolean;
  cover_updated_at: number | null;
  status: BookReadStatus;
  status_source: "auto" | "manual";
  progress: number;
  last_read_at: number | null;
  highlight_count: number;
  collection_ids: number[];
  added_at: number;
  updated_at: number;
  present: boolean;
  file_hash: string | null;
  size_bytes: number | null;
  path: string;
  file_name: string | null;
  isbn: string | null;
  source?: string;
}

export interface BookIdentifier {
  kind: string;
  value: string;
}

export interface BookFormatFile {
  format: string;
  file_path: string;
  size_bytes: number;
  file_hash: string | null;
  role: string;
}

export interface BookStatus {
  status: BookReadStatus;
  source: "auto" | "manual";
  started_at: number | null;
  finished_at: number | null;
  updated_at: number;
}

export interface BookProgress {
  percent: number;
  location: string | null;
  page: number | null;
  updated_at: number;
  last_read_at: number | null;
}

export interface BookHighlight {
  id: number;
  book_id: number;
  text: string;
  note: string | null;
  color: string;
  style: string;
  chapter: string | null;
  location: string | null;
  page: number | null;
  starred: boolean;
  created_at: number;
  updated_at: number;
}

export interface BookCollection {
  id: number;
  name: string;
  description: string | null;
  book_count: number;
  created_at: number;
}

export interface BookDetail {
  book: BookCard;
  description: string | null;
  publisher: string | null;
  published_date: string | null;
  isbn10: string | null;
  isbn13: string | null;
  identifiers: BookIdentifier[];
  files: BookFormatFile[];
  collections: BookCollection[];
  status: BookStatus;
  progress: BookProgress;
  highlights: BookHighlight[];
  metadata_opf: string;
  cover_path: string | null;
  relative_path: string;
  absolute_path: string;
}

export interface FacetCount {
  name: string;
  count: number;
}

export interface LibraryStats {
  books: number;
  authors: number;
  series: number;
  tags: number;
  collections: number;
  highlights: number;
  reading: number;
  finished: number;
  unread: number;
  want_to_read: number;
  formats: FacetCount[];
}

export interface BookLibraryView {
  books: BookCard[];
  total: number;
  authors: FacetCount[];
  series: FacetCount[];
  tags: FacetCount[];
  collections: BookCollection[];
  statuses: FacetCount[];
  formats: FacetCount[];
  stats: LibraryStats;
  library_path: string;
}

export interface BookFilter {
  query?: string | null;
  author?: string | null;
  series?: string | null;
  tag?: string | null;
  collection?: number | null;
  status?: string | null;
  format?: string | null;
  sort?: string | null;
}

export interface ImportBookInput {
  filename: string;
  data_base64?: string | null;
}

export interface ImportResult {
  filename: string;
  status: "added" | "duplicate" | "error" | string;
  book_id: number | null;
  title: string | null;
  duplicate_of: number | null;
  reason: string | null;
  message: string | null;
}

export interface ImportReport {
  added: number;
  duplicates: number;
  errors: number;
  cancelled: number;
  results: ImportResult[];
}

export interface BookPatch {
  title?: string;
  subtitle?: string;
  description?: string;
  authors?: string[];
  series?: string;
  series_index?: number;
  tags?: string[];
  publisher?: string;
  published_date?: string;
  published_year?: number;
  language?: string;
  isbn10?: string;
  isbn13?: string;
  rating?: number;
  page_count?: number;
  sort_title?: string;
}

export interface BookStatusInput {
  id: number;
  status: BookReadStatus;
  source?: "auto" | "manual" | null;
}

export interface BookProgressInput {
  id: number;
  percent: number;
  location?: string | null;
  page?: number | null;
}

export interface NewHighlightInput {
  book_id: number;
  text: string;
  note?: string | null;
  color?: string | null;
  style?: string | null;
  chapter?: string | null;
  location?: string | null;
  page?: number | null;
  starred?: boolean | null;
}

export interface HighlightPatch {
  text?: string;
  note?: string;
  color?: string;
  style?: string;
  chapter?: string;
  location?: string;
  page?: number;
  starred?: boolean;
}

export interface CoverData {
  mime: string;
  data_base64: string;
}

export interface ScanReport {
  adopted: number;
  formats_added: number;
  marked_missing: number;
  restored: number;
  folders_scanned: number;
}

// ----- W105: Shelf Spin — shelf photo → books → spin → five minutes --------

export interface ShelfLine {
  text: string;
  confidence: number;
  angle: number;
}

export interface ShelfOcrInput {
  image_base64?: string | null;
  filename?: string | null;
  text?: string | null;
}

export interface ShelfRead {
  lines: ShelfLine[];
  warnings: string[];
}

export interface ShelfMatch {
  line: string;
  score: number;
  title: string;
  author: string;
  book_id: number | null;
  source: string;
}

export interface ShelfBookInput {
  title: string;
  author?: string;
}

export interface ShelfSavedBook {
  id: number;
  title: string;
  author: string;
  created: boolean;
}

export interface ShelfSaveReport {
  saved: ShelfSavedBook[];
  created: number;
  existing: number;
}

// ----- W65: writing analysis ("How it reads") --------------------------------

export type Verdict = "flat" | "even" | "distinctive";

export interface BandBucket {
  label: string;
  range: string;
  count: number;
  share: number;
  baseline: number;
}

export interface FrequencyProfile {
  buckets: BandBucket[];
  rare_share: number;
  tail_share: number;
  entropy_bits: number;
  baseline_entropy_bits: number;
  verdict: Verdict;
  note: string;
}

export interface LexicalDiversity {
  unique: number;
  ttr: number;
  mtld: number;
}

export interface SentenceRhythm {
  mean: number;
  stdev: number;
  shortest: number;
  longest: number;
  same_run: number;
}

export interface Repeat {
  kind: "phrase" | "word" | "filler" | string;
  text: string;
  count: number;
  block_id?: string | null;
  excerpt: string;
}

export interface GrammarMix {
  passive_sentences: number;
  passive_share: number;
  imperative_sentences: number;
  imperative_share: number;
}

export interface PunctuationMix {
  dashes: number;
  semicolons: number;
  questions: number;
  exclamations: number;
  colons: number;
  ellipses: number;
  parentheses: number;
  kinds: number;
}

export interface Specificity {
  nouns: number;
  proper_nouns: number;
  content_words: number;
  share: number;
}

export interface KindCount {
  kind: string;
  count: number;
  words: number;
}

export interface LengthBin {
  label: string;
  lo: number;
  hi: number;
  count: number;
}

export interface LongestSentence {
  words: number;
  block_id?: string | null;
  excerpt: string;
  text: string;
}

export interface Opening {
  text: string;
  count: number;
  block_id?: string | null;
  excerpt: string;
}

export interface Openings {
  total: number;
  repeated: number;
  repeated_share: number;
  top: Opening[];
}

export interface HeatPhrase {
  text: string;
  count: number;
}

export interface HeatBar {
  block_id: string;
  index: number;
  excerpt: string;
  hits: number;
  phrases: HeatPhrase[];
}

export interface RepetitionMap {
  bars: HeatBar[];
  max_hits: number;
  hottest?: number | null;
}

export interface WordFreq {
  word: string;
  count: number;
}

export interface HedgingRead {
  hedges: number;
  hedge_sentences: number;
  hedge_share: number;
  question_sentences: number;
  assertive_sentences: number;
  assertive_share: number;
  top_hedges: WordFreq[];
  intensifiers: number;
  top_intensifiers: WordFreq[];
}

export interface ConnectiveUse {
  text: string;
  relation: string;
  count: number;
}

export interface ConnectivesRead {
  total: number;
  kinds: number;
  used: ConnectiveUse[];
}

export interface ShapeMatch {
  kind: string;
  confidence: number;
}

export interface StructureRead {
  dominant: string;
  confidence: number;
  shapes: ShapeMatch[];
}

export interface Density {
  notes: number;
  avg_words_per_note: number;
  sentences_per_100_words: number;
}

export interface NextStep {
  text: string;
  block_id?: string | null;
  excerpt: string;
}

export interface ThoughtMix {
  kinds: KindCount[];
  quoted_words: number;
  quoted_share: number;
  voice_share: number;
}

export interface Readout {
  title: string;
  detail: string;
  note_id?: string | null;
  block_id?: string | null;
  excerpt: string;
}

export interface VoiceReport {
  note_id: string;
  words: number;
  sentences: number;
  reading_seconds: number;
  lexical: LexicalDiversity;
  sentence_lengths: number[];
  rhythm: SentenceRhythm;
  length_bins: LengthBin[];
  longest_sentence: LongestSentence | null;
  openings: Openings;
  repetition_map: RepetitionMap;
  hedging: HedgingRead;
  connectives: ConnectivesRead;
  structure: StructureRead;
  density: Density;
  next_step: NextStep | null;
  repeats: Repeat[];
  grammar: GrammarMix;
  punctuation: PunctuationMix;
  profile: FrequencyProfile;
  specificity: Specificity;
  thoughts: ThoughtMix;
  works: Readout[];
  drags: Readout[];
}

export interface VoiceStreamSummary {
  note_id: string;
  title: string;
  words: number;
  sentences: number;
  mtld: number;
  rare_share: number;
  mean_sentence: number;
  stdev: number;
  verdict: Verdict;
  updated_ms: number;
  sentence_lengths: number[];
}

export interface VaultVoice {
  streams: number;
  words: number;
  sentences: number;
  reading_seconds: number;
  mean_sentence: number;
  mean_stdev: number;
  mean_mtld: number;
  rare_share: number;
  profile: FrequencyProfile;
  punctuation: PunctuationMix;
  grammar: GrammarMix;
  length_bins: LengthBin[];
  openings: Openings;
  hedging: HedgingRead;
  connectives: ConnectivesRead;
  structures: KindCount[];
  density: Density;
  repeats: Repeat[];
  thoughts: ThoughtMix;
  works: Readout[];
  drags: Readout[];
  list: VoiceStreamSummary[];
}


// ----- W109: Practice — questions as their own object -----------------------

export type QuestionSource = "manual" | "generated" | "imported";
export type QuestionGrade = "pass" | "part" | "fail";

export interface QuestionAttempt {
  at: number;
  grade: QuestionGrade;
  seconds: number;
}

export interface Question {
  id: string;
  prompt: string;
  answer?: string | null;
  mark_scheme?: string | null;
  topic?: string | null;
  tags: string[];
  source: QuestionSource;
  difficulty: number;
  note_id?: string | null;
  note_title?: string | null;
  block_id?: string | null;
  created_at: number;
  streak: number;
  next_due: number;
  attempts: QuestionAttempt[];
}

export interface NewQuestionInput {
  prompt: string;
  answer?: string | null;
  mark_scheme?: string | null;
  topic?: string | null;
  tags?: string[];
  source?: QuestionSource;
  difficulty?: number | null;
  note_id?: string | null;
  note_title?: string | null;
  block_id?: string | null;
}

export interface QuestionStore {
  schema: number;
  questions: Question[];
  dismissed: string[];
}

export interface QuestionScope {
  kind: "note" | "folder" | "concept";
  value: string;
}

export interface GeneratedQuestion {
  key: string;
  prompt: string;
  answer?: string | null;
  topic: string;
  note_id: string;
  note_title: string;
  block_id?: string | null;
  difficulty: number;
  from: string;
}

export interface QuestionGeneration {
  scope: QuestionScope;
  note_count: number;
  candidates: GeneratedQuestion[];
}

// ----- W110: Life -----------------------------------------------------------

export type LifeKind = "event" | "todo" | "money" | "water" | "pages" | "goal" | "workout" | "habit";

export interface LifeEvent {
  id: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM when the line named a time. */
  time?: string | null;
  created_at: number;
}

export interface LifeTodo {
  id: string;
  text: string;
  done: boolean;
  due?: string | null;
  created_at: number;
  done_at?: number | null;
}

export interface MoneyEntry {
  id: string;
  label: string;
  /** Minor units (pence / cents). */
  amount_cents: number;
  /** YYYY-MM-DD */
  date: string;
  created_at: number;
}

export interface DayCount {
  date: string;
  count: number;
}

export interface LifeGoal {
  id: string;
  title: string;
  next_step?: string | null;
  created_at: number;
}

/** W113 — one Sunday reset: the review note it wrote into the vault. */
export interface LifeReviewRecord {
  note_id: string;
  title: string;
  date: string;
  saved_at: number;
}

/** A habit's shown days — every seven earns one day off (see lib/life.ts). */
export interface Habit {
  id: string;
  name: string;
  /** Soft per-day line — "2 glasses", "20min". Never a quota. */
  target?: string | null;
  /** ISO days it was shown. */
  days: string[];
  created_at: number;
}

export interface Workout {
  id: string;
  name: string;
  minutes: number;
  note?: string | null;
  /** YYYY-MM-DD */
  date: string;
  created_at: number;
}

export interface WeightEntry {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  kg: number;
  created_at: number;}

export interface LifeState {
  schema: number;
  events: LifeEvent[];
  todos: LifeTodo[];
  money: MoneyEntry[];
  water: DayCount[];
  pages: DayCount[];
  goals: LifeGoal[];
  reviews: LifeReviewRecord[];
  habits: Habit[];
  workouts: Workout[];
  weights: WeightEntry[];
}

/** The three answers of the Sunday reset — any may be left empty (skipped). */
export interface ResetAnswers {
  went_well: string;
  can_wait: string;
  next: string;
}

export interface LifeResetSaved {
  note: NoteSummary;
  state: LifeState;
}

/** W113 — one card on the vision board: what you want, a photo, a next step. */
export interface VisionCard {
  id: string;
  title: string;
  next_step?: string | null;
  /** File name inside the vault's `.aswattha/vision/`. */
  photo?: string | null;
  created_at: number;
}

export interface VisionState {
  schema: number;
  cards: VisionCard[];}

/** What the parser made of one capture line — the shape the store files. */
export interface LifeDraft {
  kind: LifeKind;
  title: string;
  date?: string | null;
  time?: string | null;
  amount_cents?: number | null;
  count?: number | null;
  /** Workout length, or the habit's soft target when the line carried one. */
  minutes?: number | null;
  note?: string | null;
}

export interface LifeCapture {
  state: LifeState;
  id: string;
}

// ----- W112: Input · Books ------------------------------------------------

export type ReadingStatus = "reading" | "finished";

export interface ReadingBook {
  id: string;
  title: string;
  author: string;
  status: ReadingStatus;
  pages_read: number;
  pages_total?: number | null;
  created_at: number;
  started_at?: number | null;
  finished_at?: number | null;
}

export interface ReadingHighlight {
  id: string;
  book_id: string;
  text: string;
  page?: number | null;
  thought?: string | null;
  created_at: number;
  times_kept: number;
  kept_at?: number | null;
  archived: boolean;
  archived_at?: number | null;
}

export interface ReadingListState {
  schema: number;
  books: ReadingBook[];
  highlights: ReadingHighlight[];
}

// ----- W117: Plugins -------------------------------------------------------

export type PluginCommandKind = "note" | "template" | "url";

export interface PluginCommand {
  id: string;
  title: string;
  kind: PluginCommandKind;
  /** A `note` command's title — opened when it exists, else created. */
  note_title?: string | null;
  /** A `note` command's starting text. */
  template?: string | null;
  /** A `template` command's text, inserted at the end of the current stream. */
  text?: string | null;
  /** A `url` command's address (http or https only). */
  url?: string | null;
}

export interface InstalledPlugin {
  id: string;
  name: string;
  version: string;
  description: string;
  commands: PluginCommand[];
}

export interface SkippedPlugin {
  folder: string;
  reason: string;
}

export interface PluginList {
  dir: string;
  plugins: InstalledPlugin[];
  skipped: SkippedPlugin[];
}

export interface ReadingBookPatch {
  id: string;
  title?: string | null;
  author?: string | null;
  status?: ReadingStatus | null;
  pages_read?: number | null;
  pages_total?: number | null;
}

export interface ReadingHighlightInput {
  book_id: string;
  text: string;
  page?: number | null;
  thought?: string | null;
}
