//! Aswattha's core: the trunk of the tree.
//!
//! Owns the on-disk truth of a vault: one Loro CRDT document per note as the
//! source of truth, plain Markdown + JSON sidecars as its projection, the
//! Variorum-style block/take/moment history, a derived SQLite FTS5 + link
//! index, the knowledge-graph export, and the view-time word diff.
//!
//! * `Vault` — high-level operations over a vault directory.
//! * `NoteDoc` — the Loro document model for a single note.
//! * `projector` — deterministic Loro -> Markdown rendering and atomic writes.
//! * `diff` — tokenized, budgeted Myers diff with space absorption.
//! * `index` / `graph` — derived search and graph state (rebuildable).

pub mod asw_format;
pub mod bonds;
pub mod bundle;
pub mod concepts;
pub mod diff;
pub mod doc;
pub mod echo;
pub mod embeds;
pub mod error;
pub mod etymology;
pub mod fields;
pub mod flow;
pub mod folder_index;
pub mod formats;
pub mod fractional;
pub mod frequency;
pub mod frontmatter;
pub mod graph;
pub mod growth;
pub mod history;
pub mod index;
pub mod lexicon;
pub mod library;
pub mod links;
pub mod markdown;
pub mod marks;
pub mod model;
pub mod morphology;
pub mod parser;
pub mod paths;
pub mod practice;
pub mod projector;
pub mod quote;
pub mod reference;
pub mod relations;
pub mod semantic;
pub mod shelf;
pub mod sentences;
pub mod sources;
pub mod state;
pub mod store;
pub mod tags;
pub mod thoughts;
pub mod tokenize;
pub mod tree;
pub mod ulid;
pub mod vault;
pub mod voice;

pub use asw_format::{AsWBlock, AsWNote};
pub use bonds::{
    Bond, BondConfig, BondEvidence, BondKind, BondReport, Cluster, EmbeddingProvider,
    LocalEmbeddingProvider, NoteSimilarity, SharedTerm, TfIdfProvider,
};
pub use concepts::{
    Concept, ConceptCandidate, ConceptDetail, ConceptHolding, ConceptMember, ConceptNote,
    ConceptRecomputeReport, ConceptScore, ConceptStore, ConceptSuggestion,
};
pub use bundle::{
    BundleCounts, BundleFormatVersion, BundleManifest, BundleVault, ExportOptions, ExportReport,
    ImportOptions, ImportReport, BUNDLE_FORMAT,
};
pub use diff::{compare, compare_with_budget, DiffResult, DiffRun, DiffRunKind};
pub use doc::NoteDoc;
pub use echo::{EchoOptions, EchoStats, EchoSuggestion};
pub use error::{AswatthaError, Result};
pub use folder_index::{index_id, INDEX_ID_LEN};
pub use flow::{
    analyse as analyse_flow, analyse_units as analyse_flow_units, skeleton as flow_skeleton,
    Discourse, FlowEdge, FlowKind, Role as FlowRole, Skeleton as FlowSkeleton, StructureKind,
    StructureMatch, UnitAnalysis as FlowUnit,
};
pub use growth::{
    BlockAtDate, GrowthDay, GrowthEvent, GrowthReport, GrowthTotals, NoteAtDate, VaultAtView,
    VaultCounts,
};
pub use links::{
    block_link_views, clear_link, confirm_link, infer_kind, infer_kind_in_context, infer_links,
    links_for_block, parse_inline_block_links, reconcile_links, set_link, suggest_relation_type,
    suggest_target, Suggestion,
};
pub use marks::{MarkKind, MarkSpan};
pub use model::*;
pub use practice::{
    candidate_key, day_streak, due_questions, generate_from_blocks, Grade, GeneratedQuestion,
    NewQuestion, Question, QuestionAttempt, QuestionSource, QuestionStore, SourceBlock,
};
pub use quote::{NewQuote, QuoteMatch, DEFAULT_MIN_WORDS};
pub use parser::{
    BlockAnalysis, ChainEdge, ChainLink, ChainRole, Connective, NoteParse, Pos, PosToken,
    SentenceAnalysis, TextAnalysis,
};
pub use relations::{
    all as all_relation_types, is_suggestion as is_suggested_relation, neutral as neutral_relation,
    normalise_kind as normalise_relation_kind, palette as palette_relation_types, read as read_relation,
    sentence as relation_sentence, Direction as RelationDirection, RelationType,
};
pub use reference::{
    Anchor, EmbedBlock, EmbedView, Embedder, LinkSuggestion, Reference, ReferenceStatus,
    ResolvedReference,
};
pub use fields::{
    blocks_to_outline, parse_ocr_tsv, parse_sheet_text, render_sheet_outline, render_template_svg,
    CaptureSheet, ParsedSheet, SheetBlock, SheetLine, SheetPaper,
};
pub use etymology::{etymology_of, Etymology, EtymologyPart};
pub use library::{BookCard, BookCollection, BookDetail, BookFilter, BookHighlight, BookLibrary, BookPatch, BookProgress, BookStatus, CoverData, ImportResult, NewHighlightInput};
pub use lexicon::{
    clean_surface, derive_mastery, Encounter, FamilyView, GrowthPoint, Lexicon, LexiconGraph,
    LexiconGraphEdge, LexiconGraphNode, LexiconIndexEntry, LexiconOverview, LexiconStats, Mastery,
    RelatedWord, ReviewState, WordCard, WordFamily, WordForm, WordLinks, WordOccurrence,
    WordSummary,
};
pub use morphology::WordPos;
pub use formats::{
    audio_duration_from_path, audio_duration_ms, extract_epub_spine, extract_epub_text,
    extract_pdf_layout, find_pdf_rects, image_dimensions, parse_ffprobe_duration_ms,
    parse_pdfinfo_pages, parse_pdftotext_bbox, pdf_page_count, wav_duration_ms, PdfPageLayout,
    PdfWordBox,
};
pub use sources::{
    Annotation, AnnotationKind, AnnotationPatch, AnnotationRelation, AnnotationView, KeyPhrase,
    LibraryView, Locator, MirrorTerm, MirrorView, NewSource, ReadingState, Shelf, Source,
    SourceChain, SourceChunk, SourceCluster, SourceDNA, SourceDetail, SourceFormat,
    SourceFormatKind, SourceKind, SourcePatch, SourceSection, SpineChapter, Transcript,
    TranscriptSegment, VocabularyFingerprint,
};
pub use tokenize::{Token, TokenKind};
pub use tree::{BlockMarks, BlockTokens, BlockTreeNode, BlockTreeView, SectionView, WordUsage};
pub use thoughts::{ThoughtEntry, ThoughtLinkView, ThoughtRef};
pub use semantic::{install_model, model_dir, model_present, SemanticEngine, SemanticIndexReport, SemanticStatus, TagSuggestion};
pub use vault::{Vault, VaultOptions};
pub use voice::{
    analyze_voice_blocks, analyze_voice_text, mtld, mtld_bidirectional, BandBucket,
    ConnectivesRead, Density, FrequencyProfile, GrammarMix, HeatBar, HedgingRead, KindCount,
    LengthBin, LexicalDiversity, LongestSentence, NextStep, Opening, Openings, PunctuationMix,
    Readout, RepetitionMap, Repeat, SentenceRhythm, ShapeMatch, Specificity, StructureRead,
    ThoughtMix, VaultVoice, Verdict, VoiceBlock, VoiceReport, VoiceStreamSummary, WordFreq,
};
