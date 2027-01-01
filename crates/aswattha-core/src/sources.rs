//! Sources, the Library, conceptual DNA, and the linguistic mirror
//! (framework §6).
//!
//! A source is a first-class root: its text is stored as a vault note
//! (`notes/sources/<slug>.md`, `type: source`) so blocks, tokens, links and
//! search work on it unchanged, while its library metadata, DNA sidecar and
//! annotations live under `.aswattha/sources/` (synced, portable):
//!
//! ```text
//! .aswattha/sources/<id>.json              Source metadata (reading state, shelf, hash, …)
//! .aswattha/sources/<id>.dna.json          SourceDNA (key phrases, fingerprint, clusters, chains)
//! .aswattha/sources/<id>.annotations.json  Highlights and notes anchored to block byte ranges
//! .aswattha/sources/shelves.json           Shelves
//! ```
//!
//! Source notes are never counted as the user's own writing: the Lexicon,
//! Home and the mirror exclude `type: source` (and `type: literature` for the
//! "metabolised" side of the mirror).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::error::{AswatthaError, Result};
use crate::lexicon::{is_literature_note, is_source_note, GrowthPoint};
use crate::model::SourceRef;
use crate::markdown::{render_outline_blocks, slugify, OutlineBlock};
use crate::morphology;
use crate::projector::write_atomic;
use crate::sentences::split_sentences;
use crate::store::{meta_dir, sha256_hex};
use crate::tokenize::{tokenize, TokenKind};
use crate::ulid::{new_prefixed, now_ms};
use crate::vault::Vault;

pub const SOURCE_SCHEMA: u32 = 1;
pub const DNA_SCHEMA: u32 = 1;
pub const ANNOTATION_SCHEMA: u32 = 2;

// ----- enums / metadata ----------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Book,
    Essay,
    Article,
    Video,
    Paper,
    Talk,
    Podcast,
    Lecture,
    Spec,
    Url,
    Pdf,
    Epub,
    Other,
}

impl SourceKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            SourceKind::Book => "book",
            SourceKind::Essay => "essay",
            SourceKind::Article => "article",
            SourceKind::Video => "video",
            SourceKind::Paper => "paper",
            SourceKind::Talk => "talk",
            SourceKind::Podcast => "podcast",
            SourceKind::Lecture => "lecture",
            SourceKind::Spec => "spec",
            SourceKind::Url => "url",
            SourceKind::Pdf => "pdf",
            SourceKind::Epub => "epub",
            SourceKind::Other => "other",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "book" | "books" => SourceKind::Book,
            "essay" => SourceKind::Essay,
            "article" | "newsletter" | "clipping" => SourceKind::Article,
            "video" | "film" | "youtube" => SourceKind::Video,
            "paper" | "journal" => SourceKind::Paper,
            "talk" | "presentation" => SourceKind::Talk,
            "podcast" | "audio" => SourceKind::Podcast,
            "lecture" | "course" => SourceKind::Lecture,
            "spec" | "specification" | "syllabus" => SourceKind::Spec,
            "url" | "web" | "webpage" => SourceKind::Url,
            "pdf" => SourceKind::Pdf,
            "epub" => SourceKind::Epub,
            _ => SourceKind::Other,
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            SourceKind::Book => "Book",
            SourceKind::Essay => "Essay",
            SourceKind::Article => "Article",
            SourceKind::Video => "Video",
            SourceKind::Paper => "Paper",
            SourceKind::Talk => "Talk",
            SourceKind::Podcast => "Podcast",
            SourceKind::Lecture => "Lecture",
            SourceKind::Spec => "Spec",
            SourceKind::Url => "Web",
            SourceKind::Pdf => "PDF",
            SourceKind::Epub => "EPUB",
            SourceKind::Other => "Source",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReadingState {
    Unread,
    Reading,
    Finished,
    Abandoned,
}

impl ReadingState {
    pub fn as_str(&self) -> &'static str {
        match self {
            ReadingState::Unread => "unread",
            ReadingState::Reading => "reading",
            ReadingState::Finished => "finished",
            ReadingState::Abandoned => "abandoned",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "reading" | "in_progress" => ReadingState::Reading,
            "finished" | "done" | "complete" | "completed" => ReadingState::Finished,
            "abandoned" | "dropped" => ReadingState::Abandoned,
            _ => ReadingState::Unread,
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            ReadingState::Unread => "Unread",
            ReadingState::Reading => "Reading",
            ReadingState::Finished => "Done",
            ReadingState::Abandoned => "Abandoned",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Source {
    pub id: String,
    pub note_id: String,
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    pub kind: SourceKind,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub year: Option<i32>,
    pub hash: String,
    pub added_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub chunks: usize,
    #[serde(default)]
    pub words: usize,
    pub reading_state: ReadingState,
    #[serde(default)]
    pub progress: f32,
    #[serde(default)]
    pub shelf_id: Option<String>,
    #[serde(default)]
    pub admitted_by: Option<String>,
    #[serde(default)]
    pub cut_reason: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub coverage: f32,
    /// Original format files stored beside the source sidecar (W34 §10.3).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub formats: Vec<SourceFormat>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub spine: Vec<SpineChapter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Shelf {
    pub id: String,
    pub name: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewSource {
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub year: Option<i32>,
    pub text: String,
    #[serde(default)]
    pub shelf_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub admitted_by: Option<String>,
    #[serde(default)]
    pub reading_state: Option<String>,
    /// Allow an empty text note (image/audio sources whose text comes from a
    /// transcript or is not extracted yet).
    #[serde(default)]
    pub allow_empty_text: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SourcePatch {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub shelf_id: Option<String>,
    #[serde(default)]
    pub clear_shelf: bool,
    #[serde(default)]
    pub reading_state: Option<String>,
    #[serde(default)]
    pub progress: Option<f32>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub cut_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LibraryCounts {
    pub total: usize,
    pub unread: usize,
    pub reading: usize,
    pub finished: usize,
    pub abandoned: usize,
    pub by_kind: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LibraryView {
    pub sources: Vec<Source>,
    pub shelves: Vec<Shelf>,
    pub counts: LibraryCounts,
}

// ----- formats, locators, transcripts (W34 §5.4 / §10.3) -----------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceFormatKind {
    Pdf,
    Epub,
    Image,
    Audio,
}

impl SourceFormatKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            SourceFormatKind::Pdf => "pdf",
            SourceFormatKind::Epub => "epub",
            SourceFormatKind::Image => "image",
            SourceFormatKind::Audio => "audio",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "pdf" => Some(SourceFormatKind::Pdf),
            "epub" => Some(SourceFormatKind::Epub),
            "image" | "img" | "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tif" | "tiff" | "svg" => {
                Some(SourceFormatKind::Image)
            }
            "audio" | "mp3" | "wav" | "m4a" | "aac" | "ogg" | "flac" | "opus" | "aiff" | "aif" => {
                Some(SourceFormatKind::Audio)
            }
            _ => None,
        }
    }

    pub fn from_extension(ext: &str) -> Option<Self> {
        Self::parse(ext)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceFormat {
    pub kind: SourceFormatKind,
    /// Vault-relative path of the stored original bytes.
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    pub added_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpineChapter {
    /// 1-based spine position (display key, matches `Locator::Epub`).
    pub index: u32,
    pub href: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptSegment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Transcript {
    #[serde(default)]
    pub source_id: String,
    #[serde(default)]
    pub segments: Vec<TranscriptSegment>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnnotationRelation {
    Challenges,
    Questions,
    Contradicts,
    Supports,
    Expands,
}

impl AnnotationRelation {
    pub fn as_str(&self) -> &'static str {
        match self {
            AnnotationRelation::Challenges => "challenges",
            AnnotationRelation::Questions => "questions",
            AnnotationRelation::Contradicts => "contradicts",
            AnnotationRelation::Supports => "supports",
            AnnotationRelation::Expands => "expands",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "challenges" | "challenge" => Some(AnnotationRelation::Challenges),
            "questions" | "question" => Some(AnnotationRelation::Questions),
            "contradicts" | "contradict" => Some(AnnotationRelation::Contradicts),
            "supports" | "support" => Some(AnnotationRelation::Supports),
            "expands" | "expand" => Some(AnnotationRelation::Expands),
            _ => None,
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            AnnotationRelation::Challenges => "Challenges",
            AnnotationRelation::Questions => "Questions",
            AnnotationRelation::Contradicts => "Contradicts",
            AnnotationRelation::Supports => "Supports",
            AnnotationRelation::Expands => "Expands",
        }
    }
}

/// A format-specific, stable anchor for an annotation (§5.4). `page`, `plate`
/// and `spine_index` are 1-based; `rects` and `region` are normalised 0–1.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "format", rename_all = "snake_case")]
pub enum Locator {
    Pdf {
        page: u32,
        #[serde(default)]
        rects: Vec<[f64; 4]>,
        #[serde(default)]
        char_start: usize,
        #[serde(default)]
        char_end: usize,
    },
    Epub {
        spine_index: u32,
        href: String,
        #[serde(default)]
        char_start: usize,
        #[serde(default)]
        char_end: usize,
    },
    Image {
        plate: u32,
        region: Vec<[f64; 2]>,
    },
    Audio {
        start_ms: u64,
        end_ms: u64,
    },
}

impl Locator {
    pub fn format(&self) -> &'static str {
        match self {
            Locator::Pdf { .. } => "pdf",
            Locator::Epub { .. } => "epub",
            Locator::Image { .. } => "image",
            Locator::Audio { .. } => "audio",
        }
    }

    /// Convert to the block-level source reference used for target lookup.
    pub fn to_source_ref(&self, source_id: &str) -> SourceRef {
        let mut r = SourceRef {
            source_id: source_id.to_string(),
            ..Default::default()
        };
        match self {
            Locator::Pdf { page, .. } => r.page = Some(*page),
            Locator::Epub { spine_index, .. } => r.spine_index = Some(*spine_index),
            Locator::Image { plate, .. } => r.plate = Some(*plate),
            Locator::Audio { start_ms, end_ms } => {
                r.start_ms = Some(*start_ms);
                r.end_ms = Some(*end_ms);
            }
        }
        r
    }

    /// Whether a block's `source_refs` entry cites this locator's position.
    pub fn matches_ref(&self, r: &SourceRef) -> bool {
        match self {
            Locator::Pdf { page, .. } => r.page == Some(*page),
            Locator::Epub { spine_index, .. } => r.spine_index == Some(*spine_index),
            Locator::Image { plate, .. } => r.plate == Some(*plate),
            Locator::Audio { start_ms, end_ms } => match (r.start_ms, r.end_ms) {
                (Some(s), Some(e)) => s < *end_ms && e > *start_ms,
                (Some(s), None) => s >= *start_ms && s <= *end_ms,
                _ => false,
            },
        }
    }
}

// ----- annotations ---------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnnotationKind {
    Highlight,
    Note,
}

impl AnnotationKind {
    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "note" | "comment" => AnnotationKind::Note,
            _ => AnnotationKind::Highlight,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Annotation {
    pub id: String,
    pub source_id: String,
    pub block_id: String,
    /// Byte offsets into the block's Markdown text.
    pub start: usize,
    pub end: usize,
    pub quote: String,
    pub kind: AnnotationKind,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    // v2 (all serde(default) so v1 files load unchanged)
    #[serde(default)]
    pub schema: u32,
    #[serde(default)]
    pub relation: Option<AnnotationRelation>,
    /// The note block the passage bears on.
    #[serde(default)]
    pub target_block_id: Option<String>,
    #[serde(default)]
    pub locator: Option<Locator>,
    /// Thread reply: the annotation this replies to.
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub resolved: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewAnnotation {
    pub source_id: String,
    pub block_id: String,
    pub start: usize,
    pub end: usize,
    #[serde(default)]
    pub quote: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub relation: Option<AnnotationRelation>,
    #[serde(default)]
    pub target_block_id: Option<String>,
    #[serde(default)]
    pub locator: Option<Locator>,
    #[serde(default)]
    pub parent_id: Option<String>,
}

/// Partial update for an annotation.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AnnotationPatch {
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub relation: Option<AnnotationRelation>,
    #[serde(default)]
    pub target_block_id: Option<String>,
    #[serde(default)]
    pub locator: Option<Locator>,
    #[serde(default)]
    pub resolved: Option<bool>,
}

/// An annotation projected onto one note block, with its source title.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnnotationView {
    #[serde(flatten)]
    pub annotation: Annotation,
    pub source_title: String,
    #[serde(default)]
    pub source_author: Option<String>,
    pub source_kind: SourceKind,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QuoteToNoteInput {
    pub source_id: String,
    pub block_id: String,
    pub start: usize,
    pub end: usize,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub relation: Option<AnnotationRelation>,
    #[serde(default)]
    pub locator: Option<Locator>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceBlock {
    pub id: String,
    pub position: usize,
    pub text: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub depth: usize,
}

// ----- DNA -----------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceChunk {
    /// Stable id `src:p<paragraph>:s<sentence>` (1-based).
    pub id: String,
    pub block_id: String,
    pub paragraph: usize,
    pub sentence: usize,
    pub text: String,
    /// Byte offsets inside the block's text.
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PhrasePosition {
    pub block_id: String,
    pub paragraph: usize,
    pub sentence: usize,
    pub chunk_id: String,
    /// Byte offsets inside the block's text.
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KeyPhrase {
    pub term: String,
    pub words: Vec<String>,
    pub score: f32,
    pub tfidf: f32,
    pub count: usize,
    pub positions: Vec<PhrasePosition>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RareWord {
    pub word: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConnectiveCount {
    pub term: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PersonProfile {
    pub first: usize,
    pub second: usize,
    pub third: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TenseProfile {
    pub past: usize,
    pub present: usize,
    pub future: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PunctuationProfile {
    pub exclamation: usize,
    pub question: usize,
    pub semicolon: usize,
    pub colon: usize,
    pub em_dash: usize,
    pub parenthesis: usize,
    pub comma: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VocabularyFingerprint {
    pub total_words: usize,
    pub unique_words: usize,
    pub type_token_ratio: f32,
    pub avg_sentence_length: f32,
    pub avg_word_length: f32,
    pub hapax_count: usize,
    pub rare_count: usize,
    pub common_count: usize,
    pub rare_words: Vec<RareWord>,
    pub connectives: Vec<ConnectiveCount>,
    pub person: PersonProfile,
    pub tense: TenseProfile,
    pub punctuation: PunctuationProfile,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceCluster {
    pub id: String,
    pub label: String,
    pub terms: Vec<String>,
    pub paragraphs: Vec<usize>,
    pub chunks: Vec<String>,
    pub size: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChainStep {
    /// `claim` | `reason` | `evidence` | `concession` | `conclusion`
    pub role: String,
    pub sentence_id: String,
    pub chunk_id: String,
    pub text: String,
    pub paragraph: usize,
    pub sentence: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceChain {
    pub section: String,
    pub steps: Vec<ChainStep>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceSection {
    pub name: String,
    pub paragraphs: Vec<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceStats {
    pub paragraphs: usize,
    pub sentences: usize,
    pub words: usize,
    pub unique_words: usize,
    pub key_phrases: usize,
    pub clusters: usize,
    pub chains: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceDNA {
    pub schema: u32,
    pub source_id: String,
    pub computed_at: i64,
    pub stats: SourceStats,
    pub chunks: Vec<SourceChunk>,
    pub sections: Vec<SourceSection>,
    pub key_phrases: Vec<KeyPhrase>,
    pub fingerprint: VocabularyFingerprint,
    pub clusters: Vec<SourceCluster>,
    pub chains: Vec<SourceChain>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceDetail {
    pub source: Source,
    pub blocks: Vec<SourceBlock>,
    pub annotations: Vec<Annotation>,
    pub dna: SourceDNA,
    pub shelves: Vec<Shelf>,
    #[serde(default)]
    pub formats: Vec<SourceFormat>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_count: Option<u32>,
    #[serde(default)]
    pub spine: Vec<SpineChapter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

// ----- mirror --------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MirrorContext {
    pub note_id: String,
    pub note_title: String,
    pub block_id: String,
    pub snippet: String,
    /// `own` | `literature` | `quote`
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MirrorTerm {
    pub term: String,
    /// `phrase` | `word`
    pub kind: String,
    /// `metabolised` | `encountered` | `unmetabolised`
    pub status: String,
    pub source_count: usize,
    pub own_count: usize,
    pub encountered_count: usize,
    pub words: Vec<String>,
    pub first_own_note_id: Option<String>,
    pub first_own_note_title: Option<String>,
    pub first_own_block_id: Option<String>,
    pub first_own_at: Option<i64>,
    pub contexts: Vec<MirrorContext>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MirrorSection {
    pub section: String,
    pub phrase_total: usize,
    pub phrase_metabolised: usize,
    pub coverage: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MirrorView {
    pub source_id: String,
    pub source_title: String,
    /// Metabolised key phrases / total key phrases.
    pub coverage: f32,
    pub word_coverage: f32,
    pub overall_coverage: f32,
    pub phrase_total: usize,
    pub phrase_metabolised: usize,
    pub word_total: usize,
    pub word_metabolised: usize,
    pub terms: Vec<MirrorTerm>,
    pub sections: Vec<MirrorSection>,
    pub nudge: Vec<MirrorTerm>,
    pub vocabulary_growth: Vec<GrowthPoint>,
}

// ----- paths / io ----------------------------------------------------------

pub fn sources_dir(root: &Path) -> PathBuf {
    meta_dir(root).join("sources")
}

pub fn source_path(root: &Path, id: &str) -> PathBuf {
    sources_dir(root).join(format!("{id}.json"))
}

pub fn dna_path(root: &Path, id: &str) -> PathBuf {
    sources_dir(root).join(format!("{id}.dna.json"))
}

pub fn annotations_path(root: &Path, id: &str) -> PathBuf {
    sources_dir(root).join(format!("{id}.annotations.json"))
}

pub fn transcript_path(root: &Path, id: &str) -> PathBuf {
    sources_dir(root).join(format!("{id}.transcript.json"))
}

pub fn shelves_path(root: &Path) -> PathBuf {
    sources_dir(root).join("shelves.json")
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(value)?;
    write_atomic(path, json.as_bytes())?;
    Ok(())
}

pub(crate) fn load_sources(root: &Path) -> Vec<Source> {
    let dir = sources_dir(root);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.ends_with(".json")
            || name.ends_with(".dna.json")
            || name.ends_with(".annotations.json")
            || name == "shelves.json"
        {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(entry.path()) else {
            continue;
        };
        if let Ok(src) = serde_json::from_str::<Source>(&raw) {
            out.push(src);
        }
    }
    out.sort_by(|a, b| b.added_at.cmp(&a.added_at).then_with(|| a.title.cmp(&b.title)));
    out
}

fn load_shelves(root: &Path) -> Vec<Shelf> {
    let path = shelves_path(root);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut shelves: Vec<Shelf> = serde_json::from_str(&raw).unwrap_or_default();
    shelves.sort_by_key(|s| s.name.to_lowercase());
    shelves
}

#[derive(Debug, Serialize, Deserialize)]
struct AnnotationFile {
    schema: u32,
    annotations: Vec<Annotation>,
}

/// Load annotations from either the v2 wrapper `{ schema: 2, annotations }` or
/// the bare v1 array. v1 entries are tagged `schema: 1` until the next save
/// rewrites the file as v2.
fn load_annotations(root: &Path, source_id: &str) -> Vec<Annotation> {
    let path = annotations_path(root, source_id);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Vec::new();
    };
    let (file_schema, mut list): (u32, Vec<Annotation>) = if value.is_array() {
        (1, serde_json::from_value(value).unwrap_or_default())
    } else if let Some(arr) = value.get("annotations") {
        let schema = value
            .get("schema")
            .and_then(|v| v.as_u64())
            .unwrap_or(ANNOTATION_SCHEMA as u64) as u32;
        (schema, serde_json::from_value(arr.clone()).unwrap_or_default())
    } else {
        (ANNOTATION_SCHEMA, Vec::new())
    };
    for a in &mut list {
        if a.schema == 0 {
            a.schema = file_schema;
        }
    }
    list.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.created_at.cmp(&b.created_at)));
    list
}

/// Persist annotations in the v2 wrapper, upgrading every entry to schema 2.
fn save_annotations(root: &Path, source_id: &str, list: &[Annotation]) -> Result<()> {
    let mut normalized = list.to_vec();
    for a in &mut normalized {
        a.schema = ANNOTATION_SCHEMA;
    }
    let file = AnnotationFile {
        schema: ANNOTATION_SCHEMA,
        annotations: normalized,
    };
    write_json(&annotations_path(root, source_id), &file)
}

/// Load the transcript segments for an audio source (`<id>.transcript.json`).
pub fn load_transcript(root: &Path, source_id: &str) -> Option<Transcript> {
    let raw = std::fs::read_to_string(transcript_path(root, source_id)).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    if value.is_array() {
        let segments: Vec<TranscriptSegment> = serde_json::from_value(value).ok()?;
        Some(Transcript {
            source_id: source_id.to_string(),
            segments,
        })
    } else {
        let mut t: Transcript = serde_json::from_value(value).ok()?;
        if t.source_id.is_empty() {
            t.source_id = source_id.to_string();
        }
        Some(t)
    }
}

/// Save transcript segments for an audio source.
pub fn save_transcript(root: &Path, source_id: &str, segments: &[TranscriptSegment]) -> Result<Transcript> {
    let transcript = Transcript {
        source_id: source_id.to_string(),
        segments: segments.to_vec(),
    };
    write_json(&transcript_path(root, source_id), &transcript)?;
    Ok(transcript)
}

fn load_dna_file(root: &Path, source_id: &str) -> Option<SourceDNA> {
    let raw = std::fs::read_to_string(dna_path(root, source_id)).ok()?;
    let dna: SourceDNA = serde_json::from_str(&raw).ok()?;
    if dna.schema == DNA_SCHEMA {
        Some(dna)
    } else {
        None
    }
}

// ----- text helpers --------------------------------------------------------

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Normalise pasted / imported text into paragraphs (one block each).
pub fn normalise_paragraphs(text: &str) -> Vec<String> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let has_blank = trimmed.contains("\n\n") || trimmed.contains("\n \n");
    let mut paras: Vec<String> = Vec::new();
    if has_blank {
        let mut current: Vec<&str> = Vec::new();
        for line in trimmed.lines() {
            if line.trim().is_empty() {
                if !current.is_empty() {
                    let joined = collapse_ws(&current.join(" "));
                    if !joined.is_empty() {
                        paras.push(joined);
                    }
                    current.clear();
                }
            } else {
                current.push(line.trim());
            }
        }
        if !current.is_empty() {
            let joined = collapse_ws(&current.join(" "));
            if !joined.is_empty() {
                paras.push(joined);
            }
        }
    } else {
        for line in trimmed.lines() {
            let l = collapse_ws(line);
            if !l.is_empty() {
                paras.push(l);
            }
        }
    }
    paras
}

fn normalise_source_text(paras: &[String]) -> String {
    paras.join("\n\n")
}

fn word_tokens(text: &str) -> Vec<String> {
    tokenize(text)
        .into_iter()
        .filter(|t| t.kind == TokenKind::Word)
        .map(|t| t.norm)
        .collect()
}

fn count_subsequence(seq: &[String], needle: &[String]) -> usize {
    if needle.is_empty() || needle.len() > seq.len() {
        return 0;
    }
    let mut count = 0;
    let mut i = 0;
    while i + needle.len() <= seq.len() {
        if &seq[i..i + needle.len()] == needle {
            count += 1;
            i += needle.len();
        } else {
            i += 1;
        }
    }
    count
}

fn contains_subsequence(seq: &[String], needle: &[String]) -> bool {
    count_subsequence(seq, needle) > 0
}

fn is_quote_text(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with('"') || t.starts_with('“') || t.starts_with('«') || t.starts_with('„') || t.starts_with('>')
}

// ----- DNA computation -----------------------------------------------------

fn is_heading_paragraph(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() {
        return false;
    }
    if t.starts_with('#') {
        return true;
    }
    let words: Vec<&str> = t.split_whitespace().collect();
    if words.is_empty() || words.len() > 10 {
        return false;
    }
    if t.chars().last().is_some_and(|c| matches!(c, '.' | '!' | '?' | ',' | ';' | ':')) {
        return false;
    }
    let first = t.chars().next().unwrap_or(' ');
    if !(first.is_uppercase() || first.is_ascii_digit()) {
        return false;
    }
    let capitalised = words
        .iter()
        .filter(|w| w.chars().next().is_some_and(|c| c.is_uppercase() || c.is_ascii_digit()))
        .count();
    capitalised * 5 >= words.len() * 3
}

fn section_specs(blocks: &[(String, String)]) -> Vec<SourceSection> {
    let n = blocks.len();
    if n == 0 {
        return Vec::new();
    }
    let headings: Vec<bool> = blocks.iter().map(|(_, t)| is_heading_paragraph(t)).collect();
    let any_heading = headings.iter().any(|h| *h);
    let mut sections: Vec<SourceSection> = Vec::new();
    if any_heading {
        let mut current_name: Option<String> = None;
        let mut current_paras: Vec<usize> = Vec::new();
        for i in 0..n {
            let p = i + 1;
            if headings[i] {
                if let Some(name) = current_name.take() {
                    if !current_paras.is_empty() {
                        sections.push(SourceSection {
                            name,
                            paragraphs: std::mem::take(&mut current_paras),
                        });
                    }
                }
                let name = blocks[i]
                    .1
                    .trim()
                    .trim_start_matches('#')
                    .trim()
                    .to_string();
                current_name = Some(if name.is_empty() { format!("Section {}", sections.len() + 1) } else { name });
                current_paras.push(p);
            } else if current_name.is_none() {
                // Opening content before the first heading.
                current_name = Some("Opening".to_string());
                current_paras.push(p);
            } else {
                current_paras.push(p);
            }
        }
        if let Some(name) = current_name {
            if !current_paras.is_empty() {
                sections.push(SourceSection {
                    name,
                    paragraphs: current_paras,
                });
            }
        }
    } else if n <= 8 {
        sections.push(SourceSection {
            name: "Whole source".to_string(),
            paragraphs: (1..=n).collect(),
        });
    } else {
        let mut start = 1usize;
        let mut idx = 1usize;
        while start <= n {
            let end = (start + 3).min(n);
            sections.push(SourceSection {
                name: format!("Part {idx}"),
                paragraphs: (start..=end).collect(),
            });
            start = end + 1;
            idx += 1;
        }
    }
    sections
}

fn classify_role(sentence: &str, is_first: bool) -> Option<&'static str> {
    let lower = sentence.to_lowercase();
    let has = |cues: &[&str]| -> bool {
        cues.iter().any(|c| {
            if c.contains(' ') {
                lower.contains(c)
            } else {
                lower
                    .split(|ch: char| !ch.is_alphanumeric())
                    .any(|w| w == *c)
            }
        })
    };
    if has(&["therefore", "thus", "hence", "consequently", "in conclusion", "as a result", "this shows", "it follows", "so we can", "which means"]) {
        return Some("conclusion");
    }
    if has(&["however", "although", "though", "even though", "whereas", "nevertheless", "nonetheless", "despite", "in spite of", "on the other hand", "yet ", "but "]) {
        return Some("concession");
    }
    if has(&["for example", "for instance", "such as", "e.g.", "consider the", "evidence", "data show", "research shows", "suppose that", "take the case"]) {
        return Some("evidence");
    }
    if has(&["because", "since", "due to", "given that", "owing to", "as a consequence of", "reason"]) {
        return Some("reason");
    }
    if is_first {
        return Some("claim");
    }
    None
}

/// Compute a source's conceptual DNA: chunks, sections, key phrases (RAKE +
/// TF-IDF against the user's own writing), vocabulary fingerprint, semantic
/// clusters of paragraphs, and reasoning-chain skeletons per section.
pub fn compute_dna(
    source_id: &str,
    blocks: &[(String, String)],
    own_texts: &[String],
    now: i64,
) -> SourceDNA {
    // 1. Chunks (sentences with stable ids and block byte offsets).
    let mut chunks: Vec<SourceChunk> = Vec::new();
    for (pi, (block_id, text)) in blocks.iter().enumerate() {
        let paragraph = pi + 1;
        let sents = split_sentences(text);
        let mut cursor = 0usize;
        let mut s_idx = 0usize;
        for s in sents {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                continue;
            }
            let start = text[cursor..]
                .find(trimmed)
                .map(|i| cursor + i)
                .unwrap_or(cursor);
            let end = (start + trimmed.len()).min(text.len());
            cursor = end;
            s_idx += 1;
            chunks.push(SourceChunk {
                id: format!("src:p{paragraph}:s{s_idx}"),
                block_id: block_id.clone(),
                paragraph,
                sentence: s_idx,
                text: trimmed.to_string(),
                start,
                end,
            });
        }
    }
    let sections = section_specs(blocks);
    let heading_paragraphs: HashSet<usize> = blocks
        .iter()
        .enumerate()
        .filter(|(_, (_, t))| is_heading_paragraph(t))
        .map(|(i, _)| i + 1)
        .collect();

    // 2. Tokens per chunk (word norms + offsets inside the block).
    struct ChunkWords {
        norms: Vec<String>,
        starts: Vec<usize>,
        ends: Vec<usize>,
    }
    let mut chunk_words: Vec<ChunkWords> = Vec::with_capacity(chunks.len());
    let mut all_norms: Vec<String> = Vec::new();
    for ch in &chunks {
        let toks = tokenize(&ch.text);
        let mut norms = Vec::new();
        let mut starts = Vec::new();
        let mut ends = Vec::new();
        for t in toks {
            if t.kind == TokenKind::Word {
                norms.push(t.norm.clone());
                starts.push(ch.start + t.start);
                ends.push(ch.start + t.end);
                all_norms.push(t.norm);
            }
        }
        chunk_words.push(ChunkWords { norms, starts, ends });
    }
    let total_words = all_norms.len();
    let mut freq: HashMap<String, usize> = HashMap::new();
    for n in &all_norms {
        *freq.entry(n.clone()).or_default() += 1;
    }
    let unique_words = freq.len();

    // 3. Candidate key phrases (runs of non-stopwords, max 5 words + singles).
    #[derive(Default)]
    struct Cand {
        words: Vec<String>,
        count: usize,
        positions: Vec<PhrasePosition>,
    }
    let mut cands: BTreeMap<String, Cand> = BTreeMap::new();
    for (ci, cw) in chunk_words.iter().enumerate() {
        let ch = &chunks[ci];
        let mut i = 0;
        while i < cw.norms.len() {
            if morphology::is_stopword(&cw.norms[i]) {
                i += 1;
                continue;
            }
            let run_start = i;
            while i < cw.norms.len() && !morphology::is_stopword(&cw.norms[i]) {
                i += 1;
            }
            let run = &cw.norms[run_start..i];
            let mut windows: Vec<(usize, usize)> = Vec::new();
            if run.len() <= 5 {
                windows.push((0, run.len()));
            } else {
                for s in 0..=(run.len() - 4) {
                    windows.push((s, s + 4));
                }
            }
            for (s, e) in windows {
                let words: Vec<String> = run[s..e].to_vec();
                let term = words.join(" ");
                let start = cw.starts[run_start + s];
                let end = cw.ends[run_start + e - 1];
                let entry = cands.entry(term).or_insert_with(|| Cand {
                    words: words.clone(),
                    ..Default::default()
                });
                entry.count += 1;
                if entry.positions.len() < 60 {
                    entry.positions.push(PhrasePosition {
                        block_id: ch.block_id.clone(),
                        paragraph: ch.paragraph,
                        sentence: ch.sentence,
                        chunk_id: ch.id.clone(),
                        start,
                        end,
                    });
                }
            }
            // Single-word candidates for every non-stopword word.
            for j in run_start..i {
                let w = cw.norms[j].clone();
                if w.chars().count() < 3 {
                    continue;
                }
                let entry = cands.entry(w.clone()).or_insert_with(|| Cand {
                    words: vec![w.clone()],
                    ..Default::default()
                });
                entry.count += 1;
                if entry.positions.len() < 80 {
                    entry.positions.push(PhrasePosition {
                        block_id: ch.block_id.clone(),
                        paragraph: ch.paragraph,
                        sentence: ch.sentence,
                        chunk_id: ch.id.clone(),
                        start: cw.starts[j],
                        end: cw.ends[j],
                    });
                }
            }
        }
    }

    let own_seqs: Vec<Vec<String>> = own_texts.iter().map(|t| word_tokens(t)).collect();
    let own_count = own_seqs.len() as f32;
    let mut scored: Vec<KeyPhrase> = Vec::new();
    for (term, cand) in &cands {
        let len = cand.words.len();
        let freq_c = cand.count;
        if len == 1 {
            let w = &cand.words[0];
            if freq_c < 2 && w.chars().count() < 8 {
                continue;
            }
        }
        if freq_c == 0 {
            continue;
        }
        let df = own_seqs.iter().filter(|s| contains_subsequence(s, &cand.words)).count() as f32;
        let idf = ((own_count + 1.0) / (df + 1.0)).ln() + 1.0;
        let avg_len = cand.words.iter().map(|w| w.chars().count() as f32).sum::<f32>() / len as f32;
        let score = (1.0 + (freq_c as f32).ln())
            * (len as f32).powf(1.15)
            * idf
            * (avg_len / 5.0).max(0.7);
        let tfidf = (freq_c as f32 / total_words.max(1) as f32) * idf * 1000.0;
        scored.push(KeyPhrase {
            term: term.clone(),
            words: cand.words.clone(),
            score: (score * 100.0).round() / 100.0,
            tfidf: (tfidf * 100.0).round() / 100.0,
            count: freq_c,
            positions: cand.positions.clone(),
        });
    }
    scored.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.words.len().cmp(&a.words.len()))
            .then_with(|| a.term.cmp(&b.term))
    });
    let mut key_phrases: Vec<KeyPhrase> = Vec::new();
    for kp in scored {
        if key_phrases.len() >= 24 {
            break;
        }
        let redundant = key_phrases.iter().any(|sel| {
            sel.words.len() > kp.words.len()
                && sel.count >= kp.count
                && sel.words.windows(kp.words.len()).any(|w| w == kp.words.as_slice())
        });
        if redundant {
            continue;
        }
        key_phrases.push(kp);
    }

    // 4. Vocabulary fingerprint.
    let sentences_count = chunks.len().max(1);
    let avg_sentence_length = total_words as f32 / sentences_count as f32;
    let avg_word_length = if total_words > 0 {
        all_norms.iter().map(|w| w.chars().count()).sum::<usize>() as f32 / total_words as f32
    } else {
        0.0
    };
    let mut non_stop_freq: Vec<(String, usize)> = freq
        .iter()
        .filter(|(w, _)| !morphology::is_stopword(w) && !w.chars().all(|c| c.is_ascii_digit()))
        .map(|(w, &c)| (w.clone(), c))
        .collect();
    non_stop_freq.sort_by(|a, b| a.0.cmp(&b.0));
    let hapax_count = non_stop_freq.iter().filter(|(_, c)| *c == 1).count();
    let rare_count = non_stop_freq.iter().filter(|(_, c)| (2..=3).contains(c)).count();
    let common_count = non_stop_freq.iter().filter(|(_, c)| *c >= 4).count();
    let mut rare_words: Vec<RareWord> = non_stop_freq
        .iter()
        .filter(|(w, _)| w.chars().count() >= 6)
        .map(|(w, c)| RareWord {
            word: w.clone(),
            count: *c,
        })
        .collect();
    rare_words.sort_by(|a, b| {
        a.count
            .cmp(&b.count)
            .then_with(|| b.word.chars().count().cmp(&a.word.chars().count()))
            .then_with(|| a.word.cmp(&b.word))
    });
    rare_words.truncate(18);

    let mut seq_all: Vec<String> = Vec::new();
    for ch in &chunks {
        for t in tokenize(&ch.text) {
            if t.kind == TokenKind::Word {
                seq_all.push(t.norm);
            }
        }
    }
    let single_connectives: &[&str] = &[
        "because", "therefore", "however", "although", "though", "but", "so", "thus", "hence",
        "since", "whereas", "yet", "moreover", "furthermore", "nevertheless", "nonetheless", "while",
        "despite", "indeed", "instead", "otherwise", "consequently", "accordingly", "meanwhile",
        "namely",
    ];
    let multi_connectives: &[&str] = &[
        "for example", "for instance", "in contrast", "in fact", "as a result", "on the other hand",
        "in other words", "that is", "such as", "due to", "in addition", "of course",
    ];
    let mut connectives: Vec<ConnectiveCount> = Vec::new();
    for c in single_connectives {
        let count = freq.get(*c).copied().unwrap_or(0);
        if count > 0 {
            connectives.push(ConnectiveCount {
                term: (*c).to_string(),
                count,
            });
        }
    }
    for c in multi_connectives {
        let words: Vec<String> = c.split_whitespace().map(|s| s.to_string()).collect();
        let count = count_subsequence(&seq_all, &words);
        if count > 0 {
            connectives.push(ConnectiveCount {
                term: (*c).to_string(),
                count,
            });
        }
    }
    connectives.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.term.cmp(&b.term)));
    let sum = |set: &[&str]| -> usize { set.iter().map(|w| freq.get(*w).copied().unwrap_or(0)).sum() };
    let person = PersonProfile {
        first: sum(&["i", "me", "my", "mine", "myself", "we", "us", "our", "ours", "ourselves"]),
        second: sum(&["you", "your", "yours", "yourself", "yourselves"]),
        third: sum(&["he", "him", "his", "she", "her", "hers", "it", "its", "they", "them", "their", "theirs"]),
    };
    let past_ed = all_norms
        .iter()
        .filter(|w| w.len() > 4 && w.ends_with("ed") && !morphology::is_stopword(w))
        .count();
    let present_ing = all_norms
        .iter()
        .filter(|w| w.len() > 4 && w.ends_with("ing") && !morphology::is_stopword(w))
        .count();
    let tense = TenseProfile {
        past: sum(&["was", "were", "had", "did"]) + past_ed,
        present: sum(&["is", "are", "am", "has", "have", "do", "does", "being"]) + present_ing,
        future: sum(&["will", "would", "shall", "should", "can", "could", "may", "might"]),
    };
    let raw_text: String = blocks.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join("\n");
    let punctuation = PunctuationProfile {
        exclamation: raw_text.matches('!').count(),
        question: raw_text.matches('?').count(),
        semicolon: raw_text.matches(';').count(),
        colon: raw_text.matches(':').count(),
        em_dash: raw_text.matches('—').count() + raw_text.matches("--").count(),
        parenthesis: raw_text.matches('(').count(),
        comma: raw_text.matches(',').count(),
    };
    let fingerprint = VocabularyFingerprint {
        total_words,
        unique_words,
        type_token_ratio: if total_words > 0 {
            ((unique_words as f32 / total_words as f32) * 100.0).round() / 100.0
        } else {
            0.0
        },
        avg_sentence_length: (avg_sentence_length * 10.0).round() / 10.0,
        avg_word_length: (avg_word_length * 100.0).round() / 100.0,
        hapax_count,
        rare_count,
        common_count,
        rare_words,
        connectives,
        person,
        tense,
        punctuation,
    };

    // 5. Semantic clusters: paragraphs sharing key terms / rare words.
    let key_phrase_terms: Vec<&KeyPhrase> = key_phrases.iter().collect();
    let rare_set: HashSet<&str> = fingerprint.rare_words.iter().map(|r| r.word.as_str()).collect();
    let para_words: Vec<Vec<String>> = blocks.iter().map(|(_, t)| word_tokens(t)).collect();
    let mut para_terms: Vec<Vec<String>> = Vec::new();
    for (pi, words) in para_words.iter().enumerate() {
        let mut terms: Vec<String> = Vec::new();
        for kp in &key_phrase_terms {
            if contains_subsequence(words, &kp.words) {
                terms.push(kp.term.clone());
            }
        }
        for r in &rare_set {
            if words.iter().any(|w| w == r) {
                terms.push((*r).to_string());
            }
        }
        if terms.is_empty() {
            let mut longs: Vec<(usize, String)> = words
                .iter()
                .filter(|w| w.chars().count() >= 6 && !morphology::is_stopword(w))
                .filter(|w| freq.get(*w).copied().unwrap_or(0) <= 3)
                .map(|w| (freq.get(w).copied().unwrap_or(0), w.clone()))
                .collect();
            longs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            longs.dedup_by(|a, b| a.1 == b.1);
            for (_, w) in longs.into_iter().take(4) {
                terms.push(w);
            }
        }
        terms.sort();
        terms.dedup();
        let _ = pi;
        para_terms.push(terms);
    }
    let n_paras = blocks.len();
    let mut parent: Vec<usize> = (0..n_paras).collect();
    fn find(parent: &mut [usize], mut x: usize) -> usize {
        while parent[x] != x {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        x
    }
    let mut shared_pairs: HashMap<(usize, usize), usize> = HashMap::new();
    let mut phrase_pairs: HashSet<(usize, usize)> = HashSet::new();
    let mut term_paras: HashMap<String, Vec<usize>> = HashMap::new();
    for (pi, terms) in para_terms.iter().enumerate() {
        for t in terms {
            term_paras.entry(t.clone()).or_default().push(pi);
        }
    }
    let multi_terms: HashSet<&str> = key_phrases
        .iter()
        .filter(|k| k.words.len() > 1)
        .map(|k| k.term.as_str())
        .collect();
    for (term, paras) in &term_paras {
        if paras.len() < 2 || paras.len() > 80 {
            continue;
        }
        for a in 0..paras.len() {
            for b in (a + 1)..paras.len() {
                let key = (paras[a], paras[b]);
                *shared_pairs.entry(key).or_default() += 1;
                if multi_terms.contains(term.as_str()) {
                    phrase_pairs.insert(key);
                }
            }
        }
    }
    for ((a, b), count) in shared_pairs {
        if count >= 2 || phrase_pairs.contains(&(a, b)) {
            let ra = find(&mut parent, a);
            let rb = find(&mut parent, b);
            if ra != rb {
                parent[rb] = ra;
            }
        }
    }
    let mut groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for i in 0..n_paras {
        let r = find(&mut parent, i);
        groups.entry(r).or_default().push(i + 1);
    }
    let mut clusters: Vec<SourceCluster> = Vec::new();
    for paras in groups.values() {
        let mut term_scores: HashMap<String, usize> = HashMap::new();
        for p in paras {
            if let Some(terms) = para_terms.get(*p - 1) {
                for t in terms {
                    *term_scores.entry(t.clone()).or_default() += 1;
                }
            }
        }
        let mut terms: Vec<(usize, bool, String)> = term_scores
            .into_iter()
            .map(|(t, c)| (c, t.contains(' '), t))
            .collect();
        terms.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)).then_with(|| a.2.cmp(&b.2)));
        let top_terms: Vec<String> = terms.into_iter().take(5).map(|(_, _, t)| t).collect();
        if top_terms.is_empty() && paras.len() < 2 {
            continue;
        }
        let label = if top_terms.is_empty() {
            format!("Paragraphs {}", paras.first().copied().unwrap_or(1))
        } else {
            top_terms.iter().take(2).cloned().collect::<Vec<_>>().join(" · ")
        };
        let para_set: HashSet<usize> = paras.iter().copied().collect();
        let mut chunk_ids: Vec<String> = chunks
            .iter()
            .filter(|c| para_set.contains(&c.paragraph))
            .map(|c| c.id.clone())
            .collect();
        chunk_ids.truncate(40);
        clusters.push(SourceCluster {
            id: String::new(),
            label,
            terms: top_terms,
            paragraphs: paras.clone(),
            chunks: chunk_ids,
            size: paras.len(),
        });
    }
    clusters.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.terms.len().cmp(&b.terms.len())).then_with(|| a.label.cmp(&b.label)));
    clusters.truncate(8);
    for (i, c) in clusters.iter_mut().enumerate() {
        c.id = format!("cl_{}", i + 1);
    }

    // 6. Reasoning chains per section.
    let mut chains: Vec<SourceChain> = Vec::new();
    for sec in &sections {
        let sec_set: HashSet<usize> = sec.paragraphs.iter().copied().collect();
        let mut steps: Vec<ChainStep> = Vec::new();
        let mut first = true;
        for (ci, ch) in chunks.iter().enumerate() {
            if !sec_set.contains(&ch.paragraph) || heading_paragraphs.contains(&ch.paragraph) {
                continue;
            }
            let role = classify_role(&ch.text, first);
            first = false;
            let Some(role) = role else { continue };
            let _ = ci;
            steps.push(ChainStep {
                role: role.to_string(),
                sentence_id: ch.id.clone(),
                chunk_id: ch.id.clone(),
                text: ch.text.clone(),
                paragraph: ch.paragraph,
                sentence: ch.sentence,
            });
            if steps.len() >= 8 {
                break;
            }
        }
        if !steps.is_empty() {
            if steps[0].role != "claim" && !steps.iter().any(|s| s.role == "claim") {
                steps[0].role = "claim".to_string();
            }
            chains.push(SourceChain {
                section: sec.name.clone(),
                steps,
            });
        }
    }

    let stats = SourceStats {
        paragraphs: blocks.len(),
        sentences: chunks.len(),
        words: total_words,
        unique_words,
        key_phrases: key_phrases.len(),
        clusters: clusters.len(),
        chains: chains.len(),
    };
    SourceDNA {
        schema: DNA_SCHEMA,
        source_id: source_id.to_string(),
        computed_at: now,
        stats,
        chunks,
        sections,
        key_phrases,
        fingerprint,
        clusters,
        chains,
    }
}

// ----- writing corpus ------------------------------------------------------

struct WritingBlock {
    note_id: String,
    note_title: String,
    block_id: String,
    text: String,
    kind: &'static str,
    is_quote: bool,
    created_ms: i64,
    words: Vec<String>,
}

fn snippet_around(text: &str, needle: &str) -> String {
    let clean = collapse_ws(text);
    if clean.chars().count() <= 190 {
        return clean;
    }
    let lower = clean.to_lowercase();
    let idx = lower.find(&needle.to_lowercase()).unwrap_or(0);
    let mut start = idx.saturating_sub(64);
    while start > 0 && !clean.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = (idx + needle.len() + 110).min(clean.len());
    while end < clean.len() && !clean.is_char_boundary(end) {
        end += 1;
    }
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(clean[start..end].trim());
    if end < clean.len() {
        out.push('…');
    }
    out
}

impl Vault {
    fn writing_blocks(&mut self) -> Result<Vec<WritingBlock>> {
        let infos = self.index.all_note_info()?;
        let mut out = Vec::new();
        for info in infos {
            if is_source_note(info.note_type.as_deref(), &info.path) {
                continue;
            }
            let Ok(doc) = self.load_doc(&info.id) else {
                continue;
            };
            let meta = doc.meta().ok();
            let kind = if is_literature_note(info.note_type.as_deref()) {
                "literature"
            } else {
                "own"
            };
            let title = meta.as_ref().map(|m| m.title.clone()).unwrap_or_else(|| info.title.clone());
            let created_ms = meta.as_ref().map(|m| m.created_ms).unwrap_or(info.created_ms);
            let order = doc.order();
            let blocks = doc.blocks();
            let choices = doc.choices();
            for block_id in order {
                let Some(bm) = blocks.get(&block_id) else { continue };
                let tid = choices.get(&block_id).cloned().unwrap_or_else(|| bm.default_take.clone());
                let Some(text) = doc.take_text(&tid) else { continue };
                if text.trim().is_empty() {
                    continue;
                }
                let is_quote = is_quote_text(&text);
                let words = word_tokens(&text);
                out.push(WritingBlock {
                    note_id: info.id.clone(),
                    note_title: title.clone(),
                    block_id,
                    text,
                    kind,
                    is_quote,
                    created_ms,
                    words,
                });
            }
        }
        Ok(out)
    }

    fn own_texts(&mut self) -> Result<Vec<String>> {
        Ok(self
            .writing_blocks()?
            .into_iter()
            .filter(|b| b.kind == "own" && !b.is_quote)
            .map(|b| b.text)
            .collect())
    }

    // ----- library ------------------------------------------------------

    pub fn library_overview(&mut self) -> Result<LibraryView> {
        let sources = load_sources(self.root());
        let shelves = load_shelves(self.root());
        let mut by_kind: BTreeMap<String, usize> = BTreeMap::new();
        let (mut unread, mut reading, mut finished, mut abandoned) = (0, 0, 0, 0);
        for s in &sources {
            *by_kind.entry(s.kind.as_str().to_string()).or_default() += 1;
            match s.reading_state {
                ReadingState::Unread => unread += 1,
                ReadingState::Reading => reading += 1,
                ReadingState::Finished => finished += 1,
                ReadingState::Abandoned => abandoned += 1,
            }
        }
        let counts = LibraryCounts {
            total: sources.len(),
            unread,
            reading,
            finished,
            abandoned,
            by_kind,
        };
        Ok(LibraryView {
            sources,
            shelves,
            counts,
        })
    }

    pub fn create_source(&mut self, input: NewSource) -> Result<SourceDetail> {
        let now = now_ms();
        let paragraphs = normalise_paragraphs(&input.text);
        if paragraphs.is_empty() && !input.allow_empty_text {
            return Err(AswatthaError::InvalidArgument(
                "a source needs some text".into(),
            ));
        }
        let normalised = normalise_source_text(&paragraphs);
        let hash = format!("sha256:{}", sha256_hex(normalised.as_bytes()));
        let title = {
            let t = input.title.trim();
            if t.is_empty() {
                let first = paragraphs[0].split_whitespace().take(6).collect::<Vec<_>>().join(" ");
                if first.is_empty() {
                    "Untitled source".to_string()
                } else {
                    first
                }
            } else {
                t.to_string()
            }
        };
        let kind = input.kind.as_deref().map(SourceKind::parse).unwrap_or(SourceKind::Other);
        let shelf_id = input.shelf_id.filter(|id| load_shelves(self.root()).iter().any(|s| &s.id == id));
        let source_id = new_prefixed("src_");
        let slug = slugify(&title);
        let slug = if slug.is_empty() { "source".to_string() } else { slug };
        let mut rel = format!("sources/{slug}.md");
        let mut n = 2;
        while self.root().join(format!("notes/{rel}")).exists() || self.index.path_in_use(&format!("notes/{rel}"))? {
            rel = format!("sources/{slug}-{n}.md");
            n += 1;
        }
        let outline: Vec<OutlineBlock> = paragraphs
            .iter()
            .map(|p| OutlineBlock::plain(p.clone(), 0))
            .collect();
        let body = if outline.is_empty() {
            String::new()
        } else {
            render_outline_blocks(&outline)
        };
        let mut extra: BTreeMap<String, serde_json::Value> = BTreeMap::new();
        extra.insert("source_id".into(), json!(source_id));
        extra.insert("source_kind".into(), json!(kind.as_str()));
        if let Some(a) = input.author.as_ref().filter(|a| !a.trim().is_empty()) {
            extra.insert("author".into(), json!(a.trim()));
        }
        if let Some(y) = input.year {
            extra.insert("year".into(), json!(y));
        }
        if let Some(u) = input.url.as_ref().filter(|u| !u.trim().is_empty()) {
            extra.insert("url".into(), json!(u.trim()));
        }
        let reading_state = input.reading_state.as_deref().map(ReadingState::parse).unwrap_or(ReadingState::Unread);
        extra.insert("reading_state".into(), json!(reading_state.as_str()));
        if let Some(sh) = &shelf_id {
            extra.insert("shelf_id".into(), json!(sh));
        }
        let mut tags = vec!["source".to_string(), kind.as_str().to_string()];
        for t in input.tags {
            let t = t.trim().to_string();
            if !t.is_empty() && !tags.contains(&t) {
                tags.push(t);
            }
        }
        let note = self.create_note(crate::model::NewNote {
            title: title.clone(),
            body,
            note_type: Some("source".to_string()),
            tags,
            aliases: Vec::new(),
            extra,
            path: Some(rel),
        })?;
        let source = Source {
            id: source_id.clone(),
            note_id: note.id.clone(),
            title: title.clone(),
            author: input.author.map(|a| a.trim().to_string()).filter(|a| !a.is_empty()),
            kind,
            url: input.url.map(|u| u.trim().to_string()).filter(|u| !u.is_empty()),
            year: input.year,
            hash,
            added_at: now,
            updated_at: now,
            chunks: 0,
            words: 0,
            reading_state,
            progress: 0.0,
            shelf_id,
            admitted_by: input.admitted_by.map(|a| a.trim().to_string()).filter(|a| !a.is_empty()),
            cut_reason: None,
            tags: Vec::new(),
            path: note.path.clone(),
            coverage: 0.0,
            formats: Vec::new(),
            page_count: None,
            spine: Vec::new(),
            duration_ms: None,
        };
        write_json(&source_path(self.root(), &source_id), &source)?;
        let view = self.get_source(&source_id)?;
        Ok(view)
    }

    pub fn get_source(&mut self, source_id: &str) -> Result<SourceDetail> {
        let sources = load_sources(self.root());
        let mut source = sources
            .into_iter()
            .find(|s| s.id == source_id)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("source not found: {source_id}")))?;
        let blocks: Vec<SourceBlock> = match self.read_note(&source.note_id) {
            Ok(view) => view
                .blocks
                .iter()
                .map(|b| SourceBlock {
                    id: b.id.clone(),
                    position: b.position,
                    text: b.text.clone(),
                    kind: b.kind.as_str().to_string(),
                    depth: b.depth,
                })
                .collect(),
            Err(_) => Vec::new(),
        };
        let annotations = load_annotations(self.root(), &source.id);
        let dna = self.source_dna_inner(&mut source, &blocks, false)?;
        let shelves = load_shelves(self.root());
        let formats = source.formats.clone();
        let page_count = source.page_count;
        let spine = source.spine.clone();
        let duration_ms = source.duration_ms;
        Ok(SourceDetail {
            source,
            blocks,
            annotations,
            dna,
            shelves,
            formats,
            page_count,
            spine,
            duration_ms,
        })
    }

    fn source_dna_inner(
        &mut self,
        source: &mut Source,
        blocks: &[SourceBlock],
        force: bool,
    ) -> Result<SourceDNA> {
        if !force {
            if let Some(dna) = load_dna_file(self.root(), &source.id) {
                return Ok(dna);
            }
        }
        let pairs: Vec<(String, String)> = blocks
            .iter()
            .map(|b| (b.id.clone(), b.text.clone()))
            .collect();
        let own_texts = self.own_texts()?;
        let dna = compute_dna(&source.id, &pairs, &own_texts, now_ms());
        source.chunks = dna.stats.sentences;
        source.words = dna.stats.words;
        write_json(&dna_path(self.root(), &source.id), &dna)?;
        write_json(&source_path(self.root(), &source.id), source)?;
        Ok(dna)
    }

    pub fn source_dna(&mut self, source_id: &str) -> Result<SourceDNA> {
        let detail = self.get_source(source_id)?;
        Ok(detail.dna)
    }

    pub fn source_rebuild_dna(&mut self, source_id: &str) -> Result<SourceDetail> {
        let mut sources = load_sources(self.root());
        let mut source = sources
            .drain(..)
            .find(|s| s.id == source_id)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("source not found: {source_id}")))?;
        let view = self.read_note(&source.note_id)?;
        let blocks: Vec<SourceBlock> = view
            .blocks
            .iter()
            .map(|b| SourceBlock {
                id: b.id.clone(),
                position: b.position,
                text: b.text.clone(),
                kind: b.kind.as_str().to_string(),
                depth: b.depth,
            })
            .collect();
        let _ = self.source_dna_inner(&mut source, &blocks, true)?;
        self.get_source(source_id)
    }

    pub fn update_source(&mut self, source_id: &str, patch: SourcePatch) -> Result<SourceDetail> {
        let mut sources = load_sources(self.root());
        let mut source = sources
            .drain(..)
            .find(|s| s.id == source_id)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("source not found: {source_id}")))?;
        let now = now_ms();
        if let Some(title) = patch.title {
            let t = title.trim().to_string();
            if !t.is_empty() && t != source.title {
                if let Ok(note) = self.rename_note(&source.note_id, &t) {
                    source.path = note.path;
                }
                source.title = t;
            }
        }
        if let Some(author) = patch.author {
            source.author = Some(author.trim().to_string()).filter(|a| !a.is_empty());
        }
        if let Some(kind) = patch.kind {
            source.kind = SourceKind::parse(&kind);
        }
        if let Some(url) = patch.url {
            source.url = Some(url.trim().to_string()).filter(|u| !u.is_empty());
        }
        if let Some(year) = patch.year {
            source.year = Some(year);
        }
        if patch.clear_shelf {
            source.shelf_id = None;
        } else if let Some(sh) = patch.shelf_id {
            if load_shelves(self.root()).iter().any(|s| s.id == sh) {
                source.shelf_id = Some(sh);
            } else {
                return Err(AswatthaError::InvalidArgument(format!("shelf not found: {sh}")));
            }
        }
        if let Some(state) = patch.reading_state {
            source.reading_state = ReadingState::parse(&state);
            if source.reading_state == ReadingState::Finished {
                source.progress = 1.0;
            }
        }
        if let Some(p) = patch.progress {
            source.progress = p.clamp(0.0, 1.0);
            if source.progress > 0.0 && source.reading_state == ReadingState::Unread {
                source.reading_state = ReadingState::Reading;
            }
            if source.progress >= 0.999 {
                source.reading_state = ReadingState::Finished;
            }
        }
        if let Some(tags) = patch.tags {
            source.tags = tags.into_iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect();
        }
        if let Some(reason) = patch.cut_reason {
            source.cut_reason = Some(reason).filter(|r| !r.trim().is_empty());
        }
        source.updated_at = now;
        write_json(&source_path(self.root(), source_id), &source)?;
        self.get_source(source_id)
    }

    pub fn delete_source(&mut self, source_id: &str) -> Result<bool> {
        let sources = load_sources(self.root());
        let Some(source) = sources.into_iter().find(|s| s.id == source_id) else {
            return Ok(false);
        };
        let _ = self.delete_note(&source.note_id);
        for p in [
            source_path(self.root(), source_id),
            dna_path(self.root(), source_id),
            annotations_path(self.root(), source_id),
            transcript_path(self.root(), source_id),
        ] {
            if p.exists() {
                std::fs::remove_file(p)?;
            }
        }
        let asset_dir = sources_dir(self.root()).join(source_id);
        if asset_dir.is_dir() {
            std::fs::remove_dir_all(asset_dir)?;
        }
        Ok(true)
    }

    pub fn create_shelf(&mut self, name: &str) -> Result<Shelf> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AswatthaError::InvalidArgument("a shelf needs a name".into()));
        }
        let mut shelves = load_shelves(self.root());
        if shelves.iter().any(|s| s.name.eq_ignore_ascii_case(name)) {
            return Err(AswatthaError::InvalidArgument(format!("shelf already exists: {name}")));
        }
        let shelf = Shelf {
            id: new_prefixed("shf_"),
            name: name.to_string(),
            created_at: now_ms(),
        };
        shelves.push(shelf.clone());
        write_json(&shelves_path(self.root()), &shelves)?;
        Ok(shelf)
    }

    pub fn delete_shelf(&mut self, shelf_id: &str) -> Result<bool> {
        let mut shelves = load_shelves(self.root());
        let before = shelves.len();
        shelves.retain(|s| s.id != shelf_id);
        if shelves.len() == before {
            return Ok(false);
        }
        write_json(&shelves_path(self.root()), &shelves)?;
        // Books stay when a shelf is removed.
        for mut source in load_sources(self.root()) {
            if source.shelf_id.as_deref() == Some(shelf_id) {
                source.shelf_id = None;
                source.updated_at = now_ms();
                write_json(&source_path(self.root(), &source.id), &source)?;
            }
        }
        Ok(true)
    }

    // ----- annotations --------------------------------------------------

    /// Resolve the note block an annotation bears on when `target_block_id`
    /// is absent: first a block whose `source_refs` cite this source at the
    /// locator's page/time, else the block that quotes this quote.
    fn resolve_annotation_target(
        &self,
        source_id: &str,
        locator: Option<&Locator>,
        quote: &str,
    ) -> Option<String> {
        let quote_norm = collapse_ws(quote).to_lowercase();
        let doc_ids = self.all_doc_ids().ok()?;
        let mut quote_match: Option<String> = None;
        for id in doc_ids {
            let Ok(doc) = self.load_doc(&id) else {
                continue;
            };
            let Ok(meta) = doc.meta() else {
                continue;
            };
            if is_source_note(meta.note_type.as_deref(), &meta.path) {
                continue;
            }
            let order = doc.order();
            let blocks = doc.blocks();
            let choices = doc.choices();
            if let Some(loc) = locator {
                for block_id in &order {
                    let Some(bm) = blocks.get(block_id) else {
                        continue;
                    };
                    if bm
                        .source_refs
                        .iter()
                        .any(|r| r.source_id == source_id && loc.matches_ref(r))
                    {
                        return Some(block_id.clone());
                    }
                }
            }
            if quote_match.is_none() && quote_norm.chars().count() >= 8 {
                for block_id in &order {
                    let Some(bm) = blocks.get(block_id) else {
                        continue;
                    };
                    let take_id = crate::history::chosen_take(&blocks, &choices, block_id)
                        .unwrap_or_else(|| bm.default_take.clone());
                    let text = doc.take_text(&take_id).unwrap_or_default();
                    if collapse_ws(&text).to_lowercase().contains(&quote_norm) {
                        quote_match = Some(block_id.clone());
                        break;
                    }
                }
            }
        }
        quote_match
    }

    pub fn add_annotation(&mut self, input: NewAnnotation) -> Result<Annotation> {
        let sources = load_sources(self.root());
        let source = sources
            .iter()
            .find(|s| s.id == input.source_id)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("source not found: {}", input.source_id)))?;
        let view = self.read_note(&source.note_id)?;
        let block = view
            .blocks
            .iter()
            .find(|b| b.id == input.block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(input.block_id.clone()))?;
        let text = &block.text;
        if input.start >= input.end || input.end > text.len() {
            return Err(AswatthaError::InvalidArgument("annotation range is outside the block".into()));
        }
        if !text.is_char_boundary(input.start) || !text.is_char_boundary(input.end) {
            return Err(AswatthaError::InvalidArgument("annotation range splits a character".into()));
        }
        let quote = text[input.start..input.end].to_string();
        let kind = input.kind.as_deref().map(AnnotationKind::parse).unwrap_or(AnnotationKind::Highlight);
        let note = input.note.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
        if kind == AnnotationKind::Note && note.is_none() {
            return Err(AswatthaError::InvalidArgument("a note annotation needs a note".into()));
        }
        let target_block_id = match input
            .target_block_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            Some(id) => Some(id),
            None => self.resolve_annotation_target(
                &input.source_id,
                input.locator.as_ref(),
                &quote,
            ),
        };
        let parent_id = input
            .parent_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let now = now_ms();
        let annotation = Annotation {
            id: new_prefixed("ann_"),
            source_id: input.source_id.clone(),
            block_id: input.block_id,
            start: input.start,
            end: input.end,
            quote,
            kind,
            note,
            color: input.color.map(|c| c.trim().to_string()).filter(|c| !c.is_empty()),
            created_at: now,
            updated_at: now,
            schema: ANNOTATION_SCHEMA,
            relation: input.relation,
            target_block_id,
            locator: input.locator,
            parent_id,
            resolved: false,
        };
        let mut list = load_annotations(self.root(), &input.source_id);
        list.push(annotation.clone());
        save_annotations(self.root(), &input.source_id, &list)?;
        Ok(annotation)
    }

    pub fn patch_annotation(
        &mut self,
        source_id: &str,
        annotation_id: &str,
        patch: AnnotationPatch,
    ) -> Result<Annotation> {
        let mut list = load_annotations(self.root(), source_id);
        let Some(a) = list.iter_mut().find(|a| a.id == annotation_id) else {
            return Err(AswatthaError::InvalidArgument(format!("annotation not found: {annotation_id}")));
        };
        if let Some(n) = patch.note {
            let n = n.trim().to_string();
            a.note = if n.is_empty() { None } else { Some(n) };
            if a.note.is_some() {
                a.kind = AnnotationKind::Note;
            }
        }
        if let Some(c) = patch.color {
            a.color = Some(c.trim().to_string()).filter(|c| !c.is_empty());
        }
        if let Some(r) = patch.relation {
            a.relation = Some(r);
        }
        if let Some(t) = patch.target_block_id {
            let t = t.trim().to_string();
            a.target_block_id = if t.is_empty() { None } else { Some(t) };
        }
        if let Some(l) = patch.locator {
            a.locator = Some(l);
        }
        if let Some(r) = patch.resolved {
            a.resolved = r;
        }
        a.updated_at = now_ms();
        let out = a.clone();
        save_annotations(self.root(), source_id, &list)?;
        Ok(out)
    }

    pub fn update_annotation(
        &mut self,
        source_id: &str,
        annotation_id: &str,
        note: Option<String>,
        color: Option<String>,
    ) -> Result<Annotation> {
        self.patch_annotation(
            source_id,
            annotation_id,
            AnnotationPatch {
                note,
                color,
                ..Default::default()
            },
        )
    }

    /// Set or clear an annotation's resolved flag.
    pub fn resolve_annotation(
        &mut self,
        source_id: &str,
        annotation_id: &str,
        resolved: bool,
    ) -> Result<Annotation> {
        self.patch_annotation(
            source_id,
            annotation_id,
            AnnotationPatch {
                resolved: Some(resolved),
                ..Default::default()
            },
        )
    }

    /// Delete an annotation and every reply beneath it (cascade).
    pub fn delete_annotation(&mut self, source_id: &str, annotation_id: &str) -> Result<bool> {
        let mut list = load_annotations(self.root(), source_id);
        let mut remove_ids: HashSet<String> = HashSet::new();
        remove_ids.insert(annotation_id.to_string());
        loop {
            let before = remove_ids.len();
            for a in &list {
                if let Some(pid) = &a.parent_id {
                    if remove_ids.contains(pid) {
                        remove_ids.insert(a.id.clone());
                    }
                }
            }
            if remove_ids.len() == before {
                break;
            }
        }
        let before = list.len();
        list.retain(|a| !remove_ids.contains(&a.id));
        if list.len() == before {
            return Ok(false);
        }
        save_annotations(self.root(), source_id, &list)?;
        Ok(true)
    }

    pub fn source_quote_to_note(&mut self, input: QuoteToNoteInput) -> Result<crate::model::NoteSummary> {
        let sources = load_sources(self.root());
        let source = sources
            .iter()
            .find(|s| s.id == input.source_id)
            .cloned()
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("source not found: {}", input.source_id)))?;
        let view = self.read_note(&source.note_id)?;
        let block = view
            .blocks
            .iter()
            .find(|b| b.id == input.block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(input.block_id.clone()))?;
        let text = &block.text;
        if input.start >= input.end || input.end > text.len() || !text.is_char_boundary(input.start) || !text.is_char_boundary(input.end) {
            return Err(AswatthaError::InvalidArgument("quote range is outside the block".into()));
        }
        let quote = collapse_ws(&text[input.start..input.end]);
        if quote.is_empty() {
            return Err(AswatthaError::InvalidArgument("quote is empty".into()));
        }
        let words: Vec<&str> = quote.split_whitespace().collect();
        let mut title = words.iter().take(6).cloned().collect::<Vec<_>>().join(" ");
        title = title.trim_matches(|c: char| !c.is_alphanumeric()).to_string();
        if title.is_empty() {
            title = format!("Quote — {}", source.title);
        }
        let attribution = if source.title.contains('[') || source.title.contains(']') {
            format!("— {}", source.title)
        } else {
            format!("— [[{}]]", source.title)
        };
        let outline = vec![
            OutlineBlock::plain(quote.clone(), 0),
            OutlineBlock::plain(attribution.clone(), 0),
        ];
        let mut extra: BTreeMap<String, serde_json::Value> = BTreeMap::new();
        extra.insert("source_id".into(), json!(source.id));
        extra.insert("quote".into(), json!(quote));
        if let Some(rel) = input.relation {
            extra.insert("source_relation".into(), json!(rel.as_str()));
        }
        if let Some(loc) = &input.locator {
            extra.insert("source_locator".into(), json!(loc));
        }
        let note = self.create_note(crate::model::NewNote {
            title,
            body: render_outline_blocks(&outline),
            note_type: Some("literature".to_string()),
            tags: vec!["literature".to_string(), "quote".to_string()],
            aliases: Vec::new(),
            extra,
            path: None,
        })?;
        let quote_block_id = self
            .read_note(&note.id)
            .ok()
            .and_then(|v| v.blocks.first().map(|b| b.id.clone()));
        if let Some(block_id) = quote_block_id.clone() {
            let sref = match &input.locator {
                Some(loc) => loc.to_source_ref(&source.id),
                None => SourceRef {
                    source_id: source.id.clone(),
                    ..Default::default()
                },
            };
            let doc = self.load_doc(&note.id)?;
            if let Some(mut bm) = doc.blocks().get(&block_id).cloned() {
                if !bm.source_refs.iter().any(|r| r == &sref) {
                    bm.source_refs.push(sref);
                    doc.put_block_meta(&bm)?;
                    doc.commit();
                    self.save_doc(&doc)?;
                    self.project_doc_checked(&doc)?;
                    self.index_doc(&doc)?;
                }
            }
        }
        let existing = load_annotations(self.root(), &source.id);
        let dup = existing.iter().any(|a| {
            a.block_id == input.block_id && a.start == input.start && a.end == input.end && a.note.as_deref() == Some(format!("Quoted in [[{}]]", note.title).as_str())
        });
        if !dup {
            let now = now_ms();
            let mut list = existing;
            list.push(Annotation {
                id: new_prefixed("ann_"),
                source_id: source.id.clone(),
                block_id: input.block_id.clone(),
                start: input.start,
                end: input.end,
                quote,
                kind: AnnotationKind::Note,
                note: Some(format!("Quoted in [[{}]]", note.title)),
                color: None,
                created_at: now,
                updated_at: now,
                schema: ANNOTATION_SCHEMA,
                relation: input.relation,
                target_block_id: quote_block_id,
                locator: input.locator.clone(),
                parent_id: None,
                resolved: false,
            });
            save_annotations(self.root(), &source.id, &list)?;
        }
        Ok(note)
    }

    // ----- block annotations projection (W34 §10.2) ---------------------

    /// Project source annotations onto the blocks of one note:
    /// `block_id -> Vec<AnnotationView>` (source chips in the stream).
    pub fn block_annotations(
        &mut self,
        note_query: &str,
    ) -> Result<BTreeMap<String, Vec<AnnotationView>>> {
        let note_id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&note_id)?;
        let placed: HashSet<String> = doc.order().into_iter().collect();
        let sources = load_sources(self.root());
        let mut map: BTreeMap<String, Vec<AnnotationView>> = BTreeMap::new();
        for source in sources {
            let annotations = load_annotations(self.root(), &source.id);
            for ann in annotations {
                let Some(target) = ann.target_block_id.as_deref() else {
                    continue;
                };
                if !placed.contains(target) {
                    continue;
                }
                map.entry(target.to_string()).or_default().push(AnnotationView {
                    annotation: ann,
                    source_title: source.title.clone(),
                    source_author: source.author.clone(),
                    source_kind: source.kind,
                });
            }
        }
        for list in map.values_mut() {
            list.sort_by(|a, b| {
                a.annotation
                    .created_at
                    .cmp(&b.annotation.created_at)
                    .then_with(|| a.annotation.id.cmp(&b.annotation.id))
            });
        }
        Ok(map)
    }

    // ----- source formats & transcripts (W34 §10.3) ---------------------

    fn require_source(&self, source_id: &str) -> Result<Source> {
        load_sources(self.root())
            .into_iter()
            .find(|s| s.id == source_id)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("source not found: {source_id}")))
    }

    /// Store the original bytes under `.aswattha/sources/<id>/original.<ext>`
    /// and return the vault-relative path.
    pub fn store_source_original(
        &mut self,
        source_id: &str,
        ext: &str,
        bytes: &[u8],
    ) -> Result<String> {
        self.require_source(source_id)?;
        let ext = ext.trim().trim_start_matches('.').to_lowercase();
        let ext = if ext.is_empty() { "bin".to_string() } else { ext };
        let dir = sources_dir(self.root()).join(source_id);
        std::fs::create_dir_all(&dir)?;
        let path = dir.join(format!("original.{ext}"));
        crate::projector::write_atomic(&path, bytes)?;
        Ok(format!(".aswattha/sources/{source_id}/original.{ext}"))
    }

    /// Attach a format entry (and known page count / spine / duration) to a
    /// source's sidecar.
    pub fn add_source_format(
        &mut self,
        source_id: &str,
        format: SourceFormat,
        page_count: Option<u32>,
        spine: Vec<SpineChapter>,
        duration_ms: Option<u64>,
    ) -> Result<Source> {
        let mut sources = load_sources(self.root());
        let source = sources
            .iter_mut()
            .find(|s| s.id == source_id)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("source not found: {source_id}")))?;
        source.formats.retain(|f| f.kind != format.kind);
        source.formats.push(format);
        if let Some(p) = page_count {
            source.page_count = Some(p);
        }
        if !spine.is_empty() {
            source.spine = spine;
        }
        if let Some(d) = duration_ms {
            source.duration_ms = Some(d);
        }
        source.updated_at = now_ms();
        let out = source.clone();
        write_json(&source_path(self.root(), source_id), &out)?;
        Ok(out)
    }

    /// Read the stored original bytes of a source format, if present.
    pub fn source_format_bytes(
        &self,
        source_id: &str,
        kind: SourceFormatKind,
    ) -> Result<Option<Vec<u8>>> {
        let sources = load_sources(self.root());
        let Some(source) = sources.iter().find(|s| s.id == source_id) else {
            return Err(AswatthaError::InvalidArgument(format!("source not found: {source_id}")));
        };
        let Some(fmt) = source.formats.iter().rev().find(|f| f.kind == kind) else {
            return Ok(None);
        };
        let path = self.root().join(&fmt.path);
        if !path.exists() {
            return Ok(None);
        }
        Ok(Some(std::fs::read(path)?))
    }

    /// The transcript segments of an audio source, if a transcript exists.
    pub fn source_transcript(&self, source_id: &str) -> Result<Option<Transcript>> {
        self.require_source(source_id)?;
        Ok(load_transcript(self.root(), source_id))
    }

    /// Save transcript segments to `<id>.transcript.json`.
    pub fn save_source_transcript(
        &mut self,
        source_id: &str,
        segments: Vec<TranscriptSegment>,
    ) -> Result<Transcript> {
        self.require_source(source_id)?;
        save_transcript(self.root(), source_id, &segments)
    }

    // ----- the mirror ---------------------------------------------------

    pub fn source_mirror(&mut self, source_id: &str) -> Result<MirrorView> {
        let detail = self.get_source(source_id)?;
        let source = detail.source.clone();
        let dna = detail.dna.clone();
        let blocks = self.writing_blocks()?;
        let own_blocks: Vec<&WritingBlock> = blocks
            .iter()
            .filter(|b| b.kind == "own" && !b.is_quote)
            .collect();
        let enc_blocks: Vec<&WritingBlock> = blocks
            .iter()
            .filter(|b| b.kind == "literature" || (b.kind == "own" && b.is_quote))
            .collect();

        struct TermSpec {
            term: String,
            kind: &'static str,
            words: Vec<String>,
            source_count: usize,
        }
        let mut specs: Vec<TermSpec> = Vec::new();
        let mut seen_terms: HashSet<String> = HashSet::new();
        for kp in &dna.key_phrases {
            if seen_terms.insert(kp.term.to_lowercase()) {
                specs.push(TermSpec {
                    term: kp.term.clone(),
                    kind: "phrase",
                    words: kp.words.clone(),
                    source_count: kp.count,
                });
            }
        }
        for rw in &dna.fingerprint.rare_words {
            let term = rw.word.to_lowercase();
            if seen_terms.contains(&term) {
                continue;
            }
            if morphology::is_stopword(&term) {
                continue;
            }
            seen_terms.insert(term.clone());
            specs.push(TermSpec {
                term,
                kind: "word",
                words: vec![rw.word.to_lowercase()],
                source_count: rw.count,
            });
        }

        let mut terms: Vec<MirrorTerm> = Vec::new();
        for spec in &specs {
            let mut own_count = 0usize;
            let mut own_matches: Vec<(&WritingBlock, usize)> = Vec::new();
            for b in &own_blocks {
                let c = count_subsequence(&b.words, &spec.words);
                if c > 0 {
                    own_count += c;
                    own_matches.push((b, c));
                }
            }
            own_matches.sort_by(|a, b| {
                a.0.created_ms
                    .cmp(&b.0.created_ms)
                    .then_with(|| a.0.note_id.cmp(&b.0.note_id))
                    .then_with(|| a.0.block_id.cmp(&b.0.block_id))
            });
            let mut enc_count = 0usize;
            let mut enc_matches: Vec<&WritingBlock> = Vec::new();
            for b in &enc_blocks {
                let c = count_subsequence(&b.words, &spec.words);
                if c > 0 {
                    enc_count += c;
                    enc_matches.push(b);
                }
            }
            let status = if own_count > 0 {
                "metabolised"
            } else if enc_count > 0 {
                "encountered"
            } else {
                "unmetabolised"
            };
            let mut contexts: Vec<MirrorContext> = Vec::new();
            for (b, _) in own_matches.iter().take(3) {
                contexts.push(MirrorContext {
                    note_id: b.note_id.clone(),
                    note_title: b.note_title.clone(),
                    block_id: b.block_id.clone(),
                    snippet: snippet_around(&b.text, &spec.term),
                    kind: "own".to_string(),
                });
            }
            for b in enc_matches.iter().take(2) {
                contexts.push(MirrorContext {
                    note_id: b.note_id.clone(),
                    note_title: b.note_title.clone(),
                    block_id: b.block_id.clone(),
                    snippet: snippet_around(&b.text, &spec.term),
                    kind: if b.kind == "literature" { "literature".to_string() } else { "quote".to_string() },
                });
            }
            let first = own_matches.first().map(|(b, _)| *b);
            terms.push(MirrorTerm {
                term: spec.term.clone(),
                kind: spec.kind.to_string(),
                status: status.to_string(),
                source_count: spec.source_count,
                own_count,
                encountered_count: enc_count,
                words: spec.words.clone(),
                first_own_note_id: first.map(|b| b.note_id.clone()),
                first_own_note_title: first.map(|b| b.note_title.clone()),
                first_own_block_id: first.map(|b| b.block_id.clone()),
                first_own_at: first.map(|b| b.created_ms),
                contexts,
            });
        }

        let phrase_total = terms.iter().filter(|t| t.kind == "phrase").count();
        let phrase_metabolised = terms
            .iter()
            .filter(|t| t.kind == "phrase" && t.status == "metabolised")
            .count();
        let word_total = terms.iter().filter(|t| t.kind == "word").count();
        let word_metabolised = terms
            .iter()
            .filter(|t| t.kind == "word" && t.status == "metabolised")
            .count();
        let coverage = if phrase_total > 0 {
            phrase_metabolised as f32 / phrase_total as f32
        } else {
            0.0
        };
        let word_coverage = if word_total > 0 {
            word_metabolised as f32 / word_total as f32
        } else {
            0.0
        };
        let overall_coverage = if !terms.is_empty() {
            terms.iter().filter(|t| t.status == "metabolised").count() as f32 / terms.len() as f32
        } else {
            0.0
        };

        let mut sections: Vec<MirrorSection> = Vec::new();
        for sec in &dna.sections {
            let sec_set: HashSet<usize> = sec.paragraphs.iter().copied().collect();
            let mut total = 0usize;
            let mut met = 0usize;
            for (i, kp) in dna.key_phrases.iter().enumerate() {
                if kp.positions.iter().any(|p| sec_set.contains(&p.paragraph)) {
                    total += 1;
                    if terms.get(i).is_some_and(|t| t.status == "metabolised") {
                        met += 1;
                    }
                }
            }
            sections.push(MirrorSection {
                section: sec.name.clone(),
                phrase_total: total,
                phrase_metabolised: met,
                coverage: if total > 0 { met as f32 / total as f32 } else { 0.0 },
            });
        }

        let mut nudge: Vec<MirrorTerm> = terms
            .iter()
            .filter(|t| t.status == "unmetabolised")
            .cloned()
            .collect();
        nudge.sort_by(|a, b| {
            let rank = |k: &str| if k == "phrase" { 0 } else { 1 };
            rank(&a.kind)
                .cmp(&rank(&b.kind))
                .then_with(|| b.source_count.cmp(&a.source_count))
                .then_with(|| a.term.cmp(&b.term))
        });
        nudge.truncate(8);

        let growth = self.vocabulary_growth()?;

        // Cache coverage on the source metadata.
        let mut sources = load_sources(self.root());
        if let Some(s) = sources.iter_mut().find(|s| s.id == source.id) {
            s.coverage = (coverage * 100.0).round() / 100.0;
            write_json(&source_path(self.root(), &source.id), s)?;
        }

        Ok(MirrorView {
            source_id: source.id.clone(),
            source_title: source.title.clone(),
            coverage,
            word_coverage,
            overall_coverage,
            phrase_total,
            phrase_metabolised,
            word_total,
            word_metabolised,
            terms,
            sections,
            nudge,
            vocabulary_growth: growth,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalise_paragraphs_splits_blank_lines_and_single_newlines() {
        assert_eq!(
            normalise_paragraphs("First   line\nwraps here.\n\nSecond paragraph."),
            vec!["First line wraps here.", "Second paragraph."]
        );
        assert_eq!(
            normalise_paragraphs("One line\nTwo line\nThree line"),
            vec!["One line", "Two line", "Three line"]
        );
        assert!(normalise_paragraphs("   \n\n ").is_empty());
    }

    #[test]
    fn dna_extracts_key_phrases_clusters_and_chains() {
        let blocks = vec![
            ("b1".to_string(), "First Principles".to_string()),
            ("b2".to_string(), "Differentiation from first principles is the core method. It shows how a derivative is built because a limit collapses two points. For example, the chord gradient becomes the tangent.".to_string()),
            ("b3".to_string(), "Integration is accumulation. Therefore an integral adds thin slices. However, not every function is integrable.".to_string()),
        ];
        let own = vec!["A specification is a claim about the future.".to_string()];
        let dna = compute_dna("src_test", &blocks, &own, 1_000);
        assert_eq!(dna.stats.paragraphs, 3);
        assert!(dna.stats.sentences >= 4);
        assert!(!dna.key_phrases.is_empty());
        assert!(dna.key_phrases.iter().any(|k| k.term.contains("first principles") || k.term == "derivative" || k.term == "integration" || k.term == "accumulation"));
        assert!(dna.fingerprint.total_words > 20);
        assert!(dna.fingerprint.rare_words.iter().any(|r| r.word == "accumulation" || r.word == "derivative" || r.word == "integration"));
        assert!(!dna.clusters.is_empty());
        assert!(!dna.chains.is_empty());
        assert!(dna.chains.iter().any(|c| c.steps.iter().any(|s| s.role == "conclusion")));
        assert!(dna.chunks.iter().any(|c| c.id.starts_with("src:p2:s1")));
    }
}
