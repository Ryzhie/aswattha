// Backend selection: Tauri IPC when running in the desktop webview, otherwise
// the in-memory demo vault so the UI can be developed and screenshot-tested in
// a plain browser.

import { invoke } from "@tauri-apps/api/core";
import type { BoardFile, BoardSummary } from "../canvas/model";
import type { ThoughtBackend } from "../editor/types";
import type {
  Annotation,
  AnnotationView,
  BlockLinkKind,
  BlockLinkView,
  BlockSuggestion,
  BookCollection,
  BookDetail,
  Concept,
  ConceptDetail,
  ConceptRecomputeReport,
  ConceptSuggestion,
  BookHighlight,
  BookLibraryView,
  BookRead,
  BookFile,
  PageImage,
  CoverData,
  ImportReport,
  ImportResult,
  ScanReport,
  ShelfMatch,
  ShelfRead,
  ShelfSaveReport,
  AppSnapshot,
  AnnotationRef,
  Attempt,
  AttemptInput,
  Backend,
  Backlink,
  BlockView,
  Bootstrap,
  CaptureCommitInput,
  CaptureCommitResult,
  CaptureOcrInput,
  CaptureSheet,
  CaptureUpdateInput,
  CommitResult,
  CrystallizeOptions,
  CrystallizePreview,
  DiffResult,
  FlowCommitInput,
  FlowDraft,
  Fork,
  Graph,
  GraphHome,
  GrowthPoint,
  Highlight,
  HistoryView,
  HomeSummary,
  ImportSourceInput,
  InferredKind,
  LinkOrigin,
  Judgement,
  JudgementInput,
  Lens,
  LexiconAddInput,
  LexiconGlossInput,
  LexiconGraph,
  LexiconIgnoreInput,
  LexiconIndexEntry,
  LexiconLookupInput,
  LexiconOverview,
  LexiconReviewInput,
  LibraryView,
  LinkRef,
  MirrorView,
  Moment,
  NewAnnotation,
  NewNoteInput,
  NewSource,
  NoteAtView,
  NoteMoment,
  NoteRead,
  NoteSummary,
  NoteWriteResult,
  PdfPageLayout,
  PluginList,
  PracticeStore,
  Question,
  QuestionGeneration,
  QuestionGrade,
  QuestionScope,
  QuestionStore,
  NewQuestionInput,
  QuoteConvertInput,
  QuoteInsertInput,
  QuoteMatch,
  QuoteToNoteInput,
  RelationSuggestion,
  ResolveAnnotationInput,
  RelationInput,
  SearchHit,
  GeminiStatus,
  GeminiTags,
  SemanticIndexReport,
  SemanticStatus,
  TagSuggestion,
  SheetPaper,
  Shelf,
  SourceDetail,
  TagCount,
  TagDeleteResult,
  TagRenameResult,
  SourceDNA,
  SourcePatch,
  SourceReadingInput,
  SourceRectInput,
  Transcript,
  TranscriptInput,
  Thought,
  ThoughtEntry,
  ThoughtPatch,
  UpdateAnnotationInput,
  VaultInfo,
  VaultTree,
  VaultVoice,
  VoiceReport,
  WordCard,
  EssayContent,
  WebSearchResults,
  WebPage,
  WebState,
  EssayEntry,
  EssaysRefresh,
  EssaysState,
  YouTubeRefresh,
  YouTubeState,
  YTTranscript,
  LifeState,
  ReadingListState,
  LifeCapture,
  LifeResetSaved,
  VisionState,
  YTVideo,
  RedditState,
  RedditRefresh,
} from "./types";

export function isTauri(): boolean {
  return typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
}

function createTauriBackend(): Backend {
  const call = <T,>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args);
  return {
    kind: "tauri",
    bootstrap: () => call<Bootstrap>("bootstrap"),
    openVault: (path: string) => call<VaultInfo>("vault_open", { path }),
    createVault: (path: string, name?: string) => call<VaultInfo>("vault_create", { path, name: name ?? null }),
    pickFolder: () => call<string | null>("pick_folder"),
    exportAsw: (query: string) => call<string>("export_asw", { query }),
    exportAswVault: (dir: string) => call<string[]>("export_asw_vault", { dir }),
    listNotes: () => call<NoteSummary[]>("notes_list"),
    readNote: (id: string) => call<NoteRead>("note_read", { query: id }),
    writeNote: (id: string, body: string) => call<NoteWriteResult>("note_write", { query: id, body }),
    createNote: (input: NewNoteInput) =>
      call<NoteSummary>("note_create", {
        input: {
          title: input.title,
          body: input.body ?? "",
          note_type: input.note_type ?? null,
          tags: input.tags ?? [],
          folder: input.folder ?? null,
        },
      }),
    renameNote: (id: string, title: string) => call<NoteSummary>("note_rename", { query: id, title }),
    moveNote: (id: string, path: string) => call<NoteSummary>("note_move", { query: id, path }),
    setNoteTags: (id: string, tags: string[]) => call<NoteSummary>("note_set_tags", { query: id, tags }),
    tagCounts: () => call<TagCount[]>("tags_list"),
    renameTag: (from: string, to: string) => call<TagRenameResult>("tag_rename", { from, to }),
    deleteTag: (tag: string) => call<TagDeleteResult>("tag_delete", { tag }),
    listFolders: () => call<string[]>("folders_list"),
    createFolder: (relPath: string) => call<VaultTree>("folder_create", { relPath }),
    renameFolder: (path: string, newName: string) => call<VaultTree>("folder_rename", { path, newName }),
    resolveNote: (query: string) => call<NoteSummary | null>("note_resolve", { query }),
    search: (query: string, limit = 20) => call<SearchHit[]>("search", { query, limit }),
    semanticStatus: () => call<SemanticStatus>("semantic_status"),
    semanticInstall: () => call<SemanticStatus>("semantic_install"),
    semanticVectorise: (limit = 0) => call<SemanticIndexReport>("semantic_vectorise", { limit }),
    semanticSearch: (query: string, limit = 20) => call<SearchHit[]>("semantic_search", { query, limit }),
    semanticTagSuggestions: () => call<TagSuggestion[]>("semantic_tag_suggestions"),
    geminiStatus: () => call<GeminiStatus>("gemini_status"),
    geminiSuggestTags: (noteId: string) => call<GeminiTags>("gemini_suggest_tags", { noteId }),
    setBondWeight: (weight: number) => call<number>("bond_weight_set", { weight }),
    concepts: () => call<Concept[]>("concepts"),
    conceptSuggestions: () => call<ConceptSuggestion[]>("concept_suggestions"),
    conceptDetail: (id: string) => call<ConceptDetail>("concept_detail", { id }),
    conceptsRecompute: () => call<ConceptRecomputeReport>("concepts_recompute"),
    conceptsTick: () => call<ConceptRecomputeReport | null>("concepts_tick"),
    conceptPromote: (name: string | null, members: string[]) => call<Concept>("concept_promote", { name, members }),
    conceptAddNote: (concept: string, note: string) => call<Concept>("concept_add_note", { concept, note }),
    conceptRemoveNote: (concept: string, note: string) => call<Concept>("concept_remove_note", { concept, note }),
    conceptRename: (concept: string, name: string) => call<Concept>("concept_rename", { concept, name }),
    conceptSetColor: (concept: string, color: string) => call<Concept>("concept_set_color", { concept, color }),
    conceptMerge: (concept: string, other: string) => call<Concept>("concept_merge", { concept, other }),
    conceptDissolve: (concept: string) => call<void>("concept_dissolve", { concept }),
    conceptDismiss: (members: string[]) => call<void>("concept_dismiss", { members }),
    conceptAccept: (members: string[], name: string | null) => call<Concept>("concept_accept", { members, name }),
    graph: () => call<Graph>("graph"),
    thoughtLibrary: () => call<ThoughtEntry[]>("thought_library"),
    history: (id: string) => call<HistoryView>("note_history", { query: id }),
    versionSave: (id: string, label?: string) => call<NoteMoment>("version_save", { query: id, label: label ?? null }),
    restoreMoment: (id: string, blockId: string, momentId: string) =>
      call<NoteRead>("restore_moment", { query: id, block: blockId, moment: momentId }),
    restoreVersion: (id: string, versionId: string) =>
      call<NoteRead>("restore_version", { query: id, version: versionId }),
    noteAt: (id: string, versionId: string) =>
      call<NoteAtView>("note_at", { query: id, version: versionId }),
    compareVersions: (id: string, from: string, to: string) =>
      call<DiffResult>("compare_versions", { query: id, from, to }),
    compareMoments: (id: string, blockId: string, from: string, to: string) =>
      call<DiffResult>("compare_moments", { query: id, block: blockId, from, to }),
    blockCommit: (id: string, blockId: string, label?: string) =>
      call<CommitResult>("block_commit", { query: id, block: blockId, label: label ?? null }),
    quietCapture: (id: string) => call<Moment[]>("quiet_capture", { query: id }),
    branchTake: (id: string, blockId: string, fromTake?: string, label?: string) =>
      call<BlockView>("take_branch", {
        query: id,
        block: blockId,
        fromTake: fromTake ?? null,
        label: label ?? null,
      }),
    newBlankTake: (id: string, blockId: string, label?: string) =>
      call<BlockView>("take_new_blank", { query: id, block: blockId, label: label ?? null }),
    chooseTake: (id: string, blockId: string, takeId: string) =>
      call<BlockView>("take_choose", { query: id, block: blockId, take: takeId }),
    labelTake: (id: string, blockId: string, takeId: string, label?: string) =>
      call<BlockView>("take_label", {
        query: id,
        block: blockId,
        take: takeId,
        label: label ?? null,
      }),
    listLenses: (id: string) => call<Lens[]>("lenses_list", { query: id }),
    saveLens: (id: string, name: string) => call<Lens>("lens_save", { query: id, name }),
    applyLens: (id: string, lensId: string) =>
      call<NoteRead>("lens_apply", { query: id, lens: lensId }),
    forkNote: (id: string, versionId?: string) =>
      call<NoteSummary>("note_fork", { query: id, version: versionId ?? null }),
    listForks: (id: string) => call<Fork[]>("note_forks", { query: id }),
    saveDiffNote: (id: string, from: string, to: string, fromLabel?: string, toLabel?: string) =>
      call<NoteSummary>("save_diff_note", {
        query: id,
        from,
        to,
        fromLabel: fromLabel ?? null,
        toLabel: toLabel ?? null,
      }),
    listThoughts: () => call<Thought[]>("thoughts_list"),
    keepThought: (text: string) => call<Thought>("thought_keep", { text }),
    deleteThought: (id: string) => call<boolean>("thought_delete", { id }),
    updateThought: (id: string, patch: ThoughtPatch) =>
      call<Thought>("thought_update", { id, patch }),
    forkThought: (id: string, text?: string) =>
      call<Thought>("thought_fork", { id, text: text ?? null }),
    restoreThought: (thought: Thought) => call<Thought>("thought_restore", { thought }),
    crystallizePreview: (id: string, opts?: CrystallizeOptions) =>
      call<CrystallizePreview>("thought_crystallize_preview", {
        id,
        title: opts?.title ?? null,
        noteState: opts?.state ?? null,
        folder: opts?.folder ?? null,
        about: opts?.about ?? null,
      }),
    crystallizeThought: (id: string, opts?: CrystallizeOptions) =>
      call<NoteSummary>("thought_crystallize", {
        id,
        title: opts?.title ?? null,
        noteState: opts?.state ?? null,
        folder: opts?.folder ?? null,
        about: opts?.about ?? null,
      }),
    setNoteState: (id: string, to: string, reason?: string) =>
      call<NoteSummary>("note_set_state", { query: id, to, reason: reason ?? null }),
    setNoteRelations: (id: string, relations: RelationInput[]) =>
      call<NoteSummary>("note_set_relations", { query: id, relations }),
    setNoteExtra: (id: string, key: string, value: unknown) =>
      call<NoteSummary>("note_set_extra", { query: id, key, value: value ?? null }),
    blockLinks: (id: string) => call<BlockLinkView[]>("block_links", { query: id }),
    setBlockLink: (id: string, from: string, to: string, kind: BlockLinkKind, origin: LinkOrigin = "explicit") =>
      call<BlockLinkView>("set_block_link", { query: id, from, to, kind, origin }),
    clearBlockLink: (id: string, from: string, kind: BlockLinkKind) =>
      call<boolean>("clear_block_link", { query: id, from, kind }),
    confirmBlockLink: (id: string, edgeId: string) =>
      call<BlockLinkView>("confirm_block_link", { query: id, edgeId }),
    inferBlockLinks: (id: string) => call<BlockLinkView[]>("infer_block_links", { query: id }),
    suggestBlockTarget: (id: string, from: string, kind: BlockLinkKind) =>
      call<BlockSuggestion | null>("suggest_block_target", { query: id, from, kind }),
    inferBlockKind: (text: string) => call<InferredKind>("infer_block_kind", { text }),
    blockAnnotations: (id: string) =>
      call<Record<string, AnnotationView[]>>("block_annotations", { query: id }),
    quoteMatch: (text: string, minWords?: number) =>
      call<QuoteMatch | null>("quote_match", { text, minWords: minWords ?? null }),
    quoteInsert: (input: QuoteInsertInput) => call<BlockView>("quote_insert", { input }),
    quoteConvert: (note: string, block: string, input: QuoteConvertInput) =>
      call<BlockView>("quote_convert", { query: note, block, input }),
    suggestRelationType: (fromNote: string, toNote: string) =>
      call<RelationSuggestion>("suggest_relation_type", { fromNote, toNote }),
    flowDrafts: () => call<FlowDraft[]>("flow_drafts_list"),
    flowDraftSave: (draft: FlowDraft) => call<FlowDraft>("flow_draft_save", { draft }),
    flowDraftDelete: (id: string) => call<boolean>("flow_draft_delete", { id }),
    flowCommit: (input: FlowCommitInput) => call<NoteSummary>("flow_commit", { input }),
    practiceState: () => call<PracticeStore>("practice_state"),
    practiceAddHighlight: (note: string, quote: string) =>
      call<Highlight>("practice_add_highlight", { note, quote }),
    practiceRemoveHighlight: (id: string) => call<boolean>("practice_remove_highlight", { id }),
    practiceRecordAttempt: (input: AttemptInput) =>
      call<Attempt>("practice_record_attempt", { input }),
    practiceRecordJudgement: (input: JudgementInput) =>
      call<Judgement>("practice_record_judgement", { input }),
    practiceSetHighlightVerdict: (id: string, verdict: string) =>
      call<Highlight | null>("practice_set_highlight_verdict", { id, verdict }),
    practiceDismissCollision: (a: string, b: string) =>
      call<void>("practice_dismiss_collision", { a, b }),
    questionState: () => call<QuestionStore>("question_state"),
    questionAdd: (input: NewQuestionInput) => call<Question>("question_add", { input }),
    questionDelete: (id: string) => call<boolean>("question_delete", { id }),
    questionRecordAttempt: (id: string, grade: QuestionGrade, seconds: number) =>
      call<Question>("question_record_attempt", { id, grade, seconds }),
    questionDismiss: (key: string) => call<QuestionStore>("question_dismiss", { key }),
    questionGenerate: (scope: QuestionScope) => call<QuestionGeneration>("question_generate", { scope }),
    homeSummary: () => call<HomeSummary>("home_summary"),
    snapshot: () => call<AppSnapshot>("app_snapshot"),
    graphHome: () => call<GraphHome>("graph_home"),
    windowAction: (action: "minimize" | "toggle_maximize" | "close") => call<void>("window_action", { action }),
    listBoards: () => call<BoardSummary[]>("boards_list"),
    readBoard: (id: string) => call<BoardFile>("board_read", { id }),
    saveBoard: (file: BoardFile) => call<BoardSummary>("board_save", { file }),
    createBoard: (title?: string) => call<BoardFile>("board_create", { title: title ?? null }),
    deleteBoard: (id: string) => call<boolean>("board_delete", { id }),
    libraryOverview: () => call<LibraryView>("library_overview"),
    sourceCreate: (input: NewSource) => call<SourceDetail>("source_create", { input }),
    sourceImportFile: (input: ImportSourceInput) => call<SourceDetail>("source_import_file", { input }),
    sourceGet: (id: string) => call<SourceDetail>("source_get", { id }),
    sourceUpdate: (id: string, patch: SourcePatch) => call<SourceDetail>("source_update", { id, patch }),
    sourceSetReading: (input: SourceReadingInput) => call<SourceDetail>("source_set_reading", { input }),
    sourceDelete: (id: string) => call<boolean>("source_delete", { id }),
    sourceAnnotate: (input: NewAnnotation) => call<Annotation>("source_annotate", { input }),
    sourceUpdateAnnotation: (input: UpdateAnnotationInput) => call<Annotation>("source_update_annotation", { input }),
    sourceResolveAnnotation: (input: ResolveAnnotationInput) =>
      call<Annotation>("source_resolve_annotation", { input }),
    sourceDeleteAnnotation: (input: AnnotationRef) => call<boolean>("source_delete_annotation", { input }),
    sourcePdfLayout: (id: string) => call<PdfPageLayout[]>("source_pdf_layout", { id }),
    sourceImage: (id) => call<PageImage | null>("source_image", { id }),
    sourcePdfRects: (input: SourceRectInput) =>
      call<[number, number, number, number][]>("source_pdf_rects", { input }),
    sourceTranscript: (id: string) => call<Transcript | null>("source_transcript", { id }),
    sourceSaveTranscript: (input: TranscriptInput) =>
      call<Transcript>("source_save_transcript", { input }),
    sourceQuoteToNote: (input: QuoteToNoteInput) => call<NoteSummary>("source_quote_to_note", { input }),
    sourceMirror: (id: string) => call<MirrorView>("source_mirror", { id }),
    sourceDna: (id: string) => call<SourceDNA>("source_dna", { id }),
    sourceRebuildDna: (id: string) => call<SourceDetail>("source_rebuild_dna", { id }),
    shelfCreate: (name: string) => call<Shelf>("shelf_create", { name }),
    shelfDelete: (id: string) => call<boolean>("shelf_delete", { id }),
    vocabularyGrowth: () => call<GrowthPoint[]>("vocabulary_growth"),
    lexiconOverview: () => call<LexiconOverview>("lexicon_overview"),
    lexiconWord: (query: string) => call<WordCard>("lexicon_word", { query }),
    lexiconLookup: (input: LexiconLookupInput) => call<WordCard>("lexicon_lookup", { input }),
    lexiconAdd: (input: LexiconAddInput) => call<WordCard>("lexicon_add", { input }),
    lexiconSetGloss: (input: LexiconGlossInput) => call<WordCard>("lexicon_set_gloss", { input }),
    lexiconReview: (input: LexiconReviewInput) => call<WordCard>("lexicon_review", { input }),
    lexiconSetIgnored: (input: LexiconIgnoreInput) => call<WordCard>("lexicon_set_ignored", { input }),
    lexiconGraph: () => call<LexiconGraph>("lexicon_graph"),
    lexiconIndex: () => call<LexiconIndexEntry[]>("lexicon_index"),
    voiceNote: (noteId: string) => call<VoiceReport>("voice_note", { query: noteId }),
    voiceVault: () => call<VaultVoice>("voice_vault"),
    sheetTemplate: (paper: SheetPaper) => call<string>("sheet_template", { paper }),
    captureOcr: (input: CaptureOcrInput) => call<CaptureSheet>("capture_ocr", { input }),
    captureCommit: (input: CaptureCommitInput) => call<CaptureCommitResult>("capture_commit", { input }),
    captureDiscard: (id: string) => call<boolean>("capture_discard", { id }),
    captureList: () => call<CaptureSheet[]>("capture_list"),
    captureGet: (id: string) => call<CaptureSheet | null>("capture_get", { id }),
    captureUpdateBlocks: (input: CaptureUpdateInput) => call<CaptureSheet>("capture_update_blocks", { input }),
    booksView: (filter) => call<BookLibraryView>("books_view", { filter }),
    bookDetail: (id) => call<BookDetail>("book_detail", { id }),
    bookPickFiles: () => call<string[]>("book_pick_files"),
    bookImportPaths: (paths) => call<ImportReport>("book_import_paths", { paths }),
    bookImportFile: (input) => call<ImportResult>("book_import_file", { input }),
    bookImportCancel: () => call<boolean>("book_import_cancel"),
    bookUpdate: (id, patch) => call<BookDetail>("book_update", { id, patch }),
    bookSetStatus: (input) => call<BookDetail>("book_set_status", { input }),
    bookSetProgress: (input) => call<BookDetail>("book_set_progress", { input }),
    bookAddHighlight: (input) => call<BookHighlight>("book_add_highlight", { input }),
    bookUpdateHighlight: (id, patch) => call<BookHighlight>("book_update_highlight", { id, patch }),
    bookDeleteHighlight: (id) => call<boolean>("book_delete_highlight", { id }),
    bookCollectionCreate: (name, description) =>
      call<BookCollection>("book_collection_create", { input: { name, description: description ?? null } }),
    bookCollectionDelete: (id) => call<boolean>("book_collection_delete", { id }),
    bookSetCollections: (bookId, collectionIds) =>
      call<BookDetail>("book_set_collections", { input: { book_id: bookId, collection_ids: collectionIds } }),
    bookRemove: (id) => call<boolean>("book_remove", { id }),
    bookCover: (id) => call<CoverData | null>("book_cover", { id }),
    bookRescan: () => call<ScanReport>("book_rescan"),
    bookRead: (id) => call<BookRead>("book_read", { id }),
    bookPageImage: (id, page, dpi) => call<PageImage>("book_page_image", { id, page, dpi: dpi ?? null }),
    bookFile: (id) => call<BookFile>("book_file", { id }),
    shelfOcr: (input) => call<ShelfRead>("shelf_ocr", { input }),
    shelfMatch: (lines) => call<ShelfMatch[]>("shelf_match", { lines }),
    shelfSaveBooks: (books) => call<ShelfSaveReport>("shelf_save_books", { books }),
    youtubeState: () => call<YouTubeState>("youtube_state"),
    youtubeAddChannel: (input) => call<YouTubeState>("youtube_add_channel", { input }),
    youtubeRemoveChannel: (id) => call<YouTubeState>("youtube_remove_channel", { id }),
    youtubeRefresh: (channel) => call<YouTubeRefresh>("youtube_refresh", { channel: channel ?? null }),
    youtubeTranscript: (videoId) => call<YTTranscript>("youtube_transcript", { videoId }),
    youtubeSetIntent: (videoId, intent) => call<YTVideo>("youtube_set_intent", { videoId, intent }),
    youtubeSetWatched: (videoId, watched) => call<YTVideo>("youtube_set_watched", { videoId, watched }),
    essaysState: () => call<EssaysState>("essays_state"),
    essaysAddSubscription: (input) => call<EssaysState>("essays_add_subscription", { input }),
    essaysRemoveSubscription: (id) => call<EssaysState>("essays_remove_subscription", { id }),
    essaysRefresh: (subscription) => call<EssaysRefresh>("essays_refresh", { subscription: subscription ?? null }),
    essaysContent: (essayId) => call<EssayContent>("essays_content", { essayId }),
    essaysSetIntent: (essayId, intent) => call<EssayEntry>("essays_set_intent", { essayId, intent }),
    essaysSetSynthesis: (essayId, synthesis) => call<EssayEntry>("essays_set_synthesis", { essayId, synthesis }),
    essaysSetRead: (essayId, read) => call<EssayEntry>("essays_set_read", { essayId, read }),
    pluginsList: () => call<PluginList>("plugins_list"),
    pluginsCreateExample: () => call<PluginList>("plugins_create_example"),
    pluginsOpenFolder: () => call<string>("plugins_open_folder"),
    webState: () => call<WebState>("web_state"),
    webFetch: (url) => call<WebPage>("web_fetch", { url }),
    webSearch: (query) => call<WebSearchResults>("web_search", { query }),
    webKeep: (input) => call<WebState>("web_keep", { input }),
    webSetIntent: (id, intent) => call<WebState>("web_set_intent", { id, intent }),
    webRemove: (id) => call<WebState>("web_remove", { id }),
    redditState: () => call<RedditState>("reddit_state"),
    redditAddSubreddit: (input) => call<RedditState>("reddit_add_subreddit", { input }),
    redditRemoveSubreddit: (id) => call<RedditState>("reddit_remove_subreddit", { id }),
    redditRefresh: (subreddit) => call<RedditRefresh>("reddit_refresh", { subreddit: subreddit ?? null }),
    redditSave: (id) => call<RedditState>("reddit_save", { id }),
    redditSetIntent: (id, intent) => call<RedditState>("reddit_set_intent", { id, intent }),
    redditSetRead: (id, read) => call<RedditState>("reddit_set_read", { id, read }),
    redditRemoveSaved: (id) => call<RedditState>("reddit_remove_saved", { id }),
    lifeState: () => call<LifeState>("life_state"),
    lifeCapture: (draft) => call<LifeCapture>("life_capture", { draft }),
    lifeTodoAdd: (text) => call<LifeState>("life_todo_add", { text }),
    lifeTodoSet: (id, done) => call<LifeState>("life_todo_set", { id, done }),
    lifeGoalAdd: (title, nextStep) => call<LifeState>("life_goal_add", { title, nextStep: nextStep ?? null }),
    lifeGoalNext: (id, nextStep) => call<LifeState>("life_goal_next", { id, nextStep: nextStep ?? null }),
    lifeCountAdd: (kind, delta, date) => call<LifeState>("life_count_add", { kind, delta, date: date ?? null }),
    lifeHabitAdd: (name, target) => call<LifeState>("life_habit_add", { name, target: target ?? null }),
    lifeHabitToggle: (id, date) => call<LifeState>("life_habit_toggle", { id, date: date ?? null }),
    lifeWorkoutAdd: (name, minutes, note, date) =>
      call<LifeState>("life_workout_add", { name, minutes, note: note ?? null, date: date ?? null }),
    lifeWeightAdd: (kg, date) => call<LifeState>("life_weight_add", { kg, date: date ?? null }),
    readingState: () => call<ReadingListState>("reading_state"),
    readingAddBook: (title, author) => call<ReadingListState>("reading_add_book", { title, author }),
    readingSetBook: (patch) => call<ReadingListState>("reading_set_book", { patch }),
    readingAddHighlight: (input) => call<ReadingListState>("reading_add_highlight", { input }),
    readingDeleteHighlight: (id) => call<ReadingListState>("reading_delete_highlight", { id }),
    readingKeepHighlight: (id) => call<ReadingListState>("reading_keep_highlight", { id }),
    readingArchiveHighlight: (id) => call<ReadingListState>("reading_archive_highlight", { id }),
    lifeResetSave: (answers) => call<LifeResetSaved>("life_reset_save", { answers }),
    visionState: () => call<VisionState>("vision_state"),
    visionAdd: (title, nextStep) => call<VisionState>("vision_add", { title, nextStep: nextStep ?? null }),
    visionUpdate: (id, title, nextStep) => call<VisionState>("vision_update", { id, title, nextStep: nextStep ?? null }),
    visionRemove: (id) => call<VisionState>("vision_remove", { id }),
    visionSetPhoto: (id, dataUrl) => call<VisionState>("vision_set_photo", { id, dataUrl }),
    visionPhoto: (id) => call<string | null>("vision_photo", { id }),
    thought: createTauriThought(call),
  };
}

function createTauriThought(call: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>): ThoughtBackend {
  return {
    tree: (noteId) => call("thought_tree", { query: noteId }),
    branchBlock: (noteId, parentId, text) => call("thought_branch", { query: noteId, parent: parentId, text }),
    indentBlock: (noteId, blockId) => call("thought_indent", { query: noteId, block: blockId }),
    outdentBlock: (noteId, blockId) => call("thought_outdent", { query: noteId, block: blockId }),
    splitBlock: (noteId, blockId, charIndex) => call("thought_split_block", { query: noteId, block: blockId, charIndex }),
    splitSentences: (noteId, blockId) => call("thought_split_sentences", { query: noteId, block: blockId }),
    editBlock: (noteId, blockId, text) => call("thought_edit_block", { query: noteId, block: blockId, text }),
    setKind: (noteId, blockId, kind) => call("thought_set_kind", { query: noteId, block: blockId, kind }),
    setSynthesis: (noteId, blockId, text) =>
      call("thought_set_synthesis", { query: noteId, block: blockId, text: text ?? null }),
    deleteBlock: (noteId, blockId) => call("thought_delete_block", { query: noteId, block: blockId }),
    restoreBlock: (noteId, blockId) => call("thought_restore_block", { query: noteId, block: blockId }),
    fold: (noteId, blockId, folded) => call("thought_fold", { query: noteId, block: blockId, folded }),
    markBlock: (noteId, blockId, start, end, kind, color) =>
      call("thought_mark", { query: noteId, block: blockId, start, end, kind, color: color ?? null }),
    markLink: (noteId, blockId, start, end, url) => call("thought_mark_link", { query: noteId, block: blockId, start, end, url }),
    unmarkBlock: (noteId, blockId) => call("thought_unmark", { query: noteId, block: blockId }),
    embeds: (noteId) => call("thought_embeds", { query: noteId }),
    resolveReference: (fromNoteId, target) => call("thought_resolve", { query: fromNoteId, target }),
    suggestLinks: (prefix, limit = 12) => call("thought_suggest", { prefix, limit }),
    insertBlock: (noteId, index, text) => call("thought_insert", { query: noteId, index, text }),
    sectionCreate: (noteId, name, summary, blockIds) =>
      call("section_create", { query: noteId, name: name ?? null, summary: summary ?? null, blocks: blockIds }),
    sectionRename: (noteId, sectionId, name, summary) =>
      call("section_rename", {
        query: noteId,
        section: sectionId,
        name: name ?? null,
        summary: summary ?? null,
      }),
    sectionDelete: (noteId, sectionId) => call("section_delete", { query: noteId, section: sectionId }),
    sectionAssign: (noteId, blockId, sectionId) =>
      call("section_assign", { query: noteId, block: blockId, section: sectionId ?? null }),
    promoteThought: (noteId, blockId, title) =>
      call("thought_promote", { query: noteId, block: blockId, title: title ?? null }),
    synthesizeThoughts: (noteId, blockIds, title) =>
      call("thought_synthesize", { query: noteId, blocks: blockIds, title: title ?? null }),
    promoteInto: (noteId, blockIds, intoNoteId) =>
      call("thought_promote_into", { query: noteId, blocks: blockIds, into: intoNoteId }),
    thoughtRefs: (noteId) => call("thought_refs", { query: noteId }),
  };
}

function syntheticCountFromLocation(): number {
  if (typeof window === "undefined" || !window.location) return 0;
  try {
    const raw = new URLSearchParams(window.location.search).get("demoNodes");
    if (!raw) return 0;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n >= 10 ? Math.min(n, 50_000) : 0;
  } catch {
    return 0;
  }
}

let cached: Backend | null = null;

/** Load the backend for this runtime. The browser demo vaults are split into
 *  their own chunks so the desktop app never ships or parses them at boot. */
export async function loadBackend(): Promise<Backend> {
  if (cached) return cached;
  if (isTauri()) {
    cached = createTauriBackend();
    return cached;
  }
  const synth = syntheticCountFromLocation();
  if (synth) {
    const { createSyntheticBackend } = await import("../graph/synthetic");
    cached = createSyntheticBackend(synth);
    return cached;
  }
  const { createDemoBackend } = await import("./demo");
  cached = createDemoBackend();
  return cached;
}

// Re-export the link/backlink types used by the editor rail.
export type { Backlink, LinkRef };
