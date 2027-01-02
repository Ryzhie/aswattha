//! Core data types shared across the vault, history, index, and CLI.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

/// Note-level metadata stored in the note's Loro document and projected into
/// the Markdown frontmatter.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteMeta {
    pub id: String,
    pub title: String,
    pub note_type: Option<String>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub created: String,
    pub updated: String,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub extra: BTreeMap<String, JsonValue>,
    /// Vault-relative path (e.g. `notes/my-note.md`). Metadata, not frontmatter.
    pub path: String,
}

/// Summary of a note as returned by listing and lookup operations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteSummary {
    pub id: String,
    pub path: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_type: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub created: String,
    pub updated: String,
    pub updated_ms: i64,
    pub block_count: usize,
}

impl NoteSummary {
    pub fn from_meta(meta: &NoteMeta, block_count: usize) -> Self {
        Self {
            id: meta.id.clone(),
            path: meta.path.clone(),
            title: meta.title.clone(),
            note_type: meta.note_type.clone(),
            tags: meta.tags.clone(),
            aliases: meta.aliases.clone(),
            created: meta.created.clone(),
            updated: meta.updated.clone(),
            updated_ms: meta.updated_ms,
            block_count,
        }
    }
}

/// Snapshot of a vault's notes and real folders (paths relative to `notes/`),
/// returned by folder mutations so a client can refresh its tree in one round
/// trip. Empty folders are included.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VaultTree {
    pub notes: Vec<NoteSummary>,
    pub folders: Vec<String>,
}

/// A single take ("variant") of a block: one mutable text plus metadata.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TakeMeta {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    /// `active` or `archived`.
    #[serde(default = "default_take_status")]
    pub status: String,
    #[serde(default)]
    pub parent_take_id: Option<String>,
    #[serde(default)]
    pub fan_position: u32,
    pub created_at: i64,
    pub updated_at: i64,
}

fn default_take_status() -> String {
    "active".to_string()
}

impl TakeMeta {
    pub fn new(id: impl Into<String>, now_ms: i64, fan_position: u32) -> Self {
        Self {
            id: id.into(),
            label: None,
            status: "active".into(),
            parent_take_id: None,
            fan_position,
            created_at: now_ms,
            updated_at: now_ms,
        }
    }
}

/// The role of a block in the thought stream (framework §11 sigils).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum BlockKind {
    /// Ordinary block (no sigil; `- ` list items are plain too).
    #[default]
    Plain,
    /// `> ` — child chain off the previous block.
    Branch,
    /// `>> ` — branch off a specific grain/shoot anchor.
    BranchSpan,
    /// `? ` — open question.
    Question,
    /// `! ` — assertion to defend.
    Claim,
    /// `= ` — definition / equivalence.
    Definition,
    /// `+ ` — supporting evidence or example.
    Evidence,
    /// `“ ` — a passage borrowed from a source, kept as a quote with the
    /// source attached (W64). Carries a synthesis in the writer's own words.
    Quote,
    /// `/ ` — counterpoint or contradiction.
    Contrast,
    /// `~ ` — tentative / half-formed.
    Fleeting,
    /// `\ ` — tangent, parked thread.
    Aside,
    /// `1. ` … `9. ` — ordered step in a chain.
    Step,
    /// `# ` — ATX heading (derived from the block text).
    Heading,
}

impl BlockKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            BlockKind::Plain => "plain",
            BlockKind::Branch => "branch",
            BlockKind::BranchSpan => "branch_span",
            BlockKind::Question => "question",
            BlockKind::Claim => "claim",
            BlockKind::Definition => "definition",
            BlockKind::Evidence => "evidence",
            BlockKind::Quote => "quote",
            BlockKind::Contrast => "contrast",
            BlockKind::Fleeting => "fleeting",
            BlockKind::Aside => "aside",
            BlockKind::Step => "step",
            BlockKind::Heading => "heading",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "plain" | "text" => Some(BlockKind::Plain),
            "branch" => Some(BlockKind::Branch),
            "branch_span" | "branchspan" | "span" => Some(BlockKind::BranchSpan),
            "question" => Some(BlockKind::Question),
            "claim" => Some(BlockKind::Claim),
            "definition" | "define" | "def" => Some(BlockKind::Definition),
            "evidence" | "example" => Some(BlockKind::Evidence),
            "quote" | "quotation" | "quoted" | "cite" => Some(BlockKind::Quote),
            "contrast" | "counter" => Some(BlockKind::Contrast),
            "fleeting" => Some(BlockKind::Fleeting),
            "aside" => Some(BlockKind::Aside),
            "step" => Some(BlockKind::Step),
            "heading" | "head" => Some(BlockKind::Heading),
            _ => None,
        }
    }

    /// Sigil without the trailing space (`>` for Branch, `>>` for BranchSpan,
    /// `?`, `!`, `=`, `+`, `/`, `~`, `\`; `None` for Plain/Heading/Step which
    /// are handled specially).
    pub fn sigil(&self) -> Option<&'static str> {
        match self {
            BlockKind::Plain | BlockKind::Heading | BlockKind::Step => None,
            BlockKind::Branch => Some(">"),
            BlockKind::BranchSpan => Some(">>"),
            BlockKind::Question => Some("?"),
            BlockKind::Claim => Some("!"),
            BlockKind::Definition => Some("="),
            BlockKind::Evidence => Some("+"),
            BlockKind::Quote => Some("“"),
            BlockKind::Contrast => Some("/"),
            BlockKind::Fleeting => Some("~"),
            BlockKind::Aside => Some("\\"),
        }
    }

    pub fn from_sigil(sigil: &str) -> Option<Self> {
        match sigil {
            ">" => Some(BlockKind::Branch),
            ">>" => Some(BlockKind::BranchSpan),
            "?" => Some(BlockKind::Question),
            "!" => Some(BlockKind::Claim),
            "=" => Some(BlockKind::Definition),
            "+" => Some(BlockKind::Evidence),
            "“" => Some(BlockKind::Quote),
            "/" => Some(BlockKind::Contrast),
            "~" => Some(BlockKind::Fleeting),
            "\\" => Some(BlockKind::Aside),
            _ => None,
        }
    }
}

/// Which tier of the parent block a branch attaches to (framework §2.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BranchTier {
    Grain,
    Shoot,
    Block,
}

impl BranchTier {
    pub fn as_str(&self) -> &'static str {
        match self {
            BranchTier::Grain => "grain",
            BranchTier::Shoot => "shoot",
            BranchTier::Block => "block",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "grain" | "word" => Some(BranchTier::Grain),
            "shoot" | "phrase" => Some(BranchTier::Shoot),
            "block" | "sentence" | "paragraph" => Some(BranchTier::Block),
            _ => None,
        }
    }
}

/// A branch point: the parent block (and optionally a grain/shoot span inside
/// it) that a child block branches from (framework `branch_of` + `anc_` id).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchAnchor {
    pub anchor_id: String,
    pub block_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<usize>,
    pub tier: BranchTier,
}

/// Block identity anchor plus its fan of takes. A block owns its takes; the
/// note's ordered placements choose one take per block. `parent` places the
/// block in the sentence-block tree; `order_key` is a fractional key ordering
/// siblings (empty on legacy blocks, seeded lazily). `kind`/`step` carry the
/// framework sigil role; `branch_of` records the anchor a branch attaches to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockMeta {
    pub id: String,
    pub takes: Vec<TakeMeta>,
    pub default_take: String,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub order_key: String,
    #[serde(default)]
    pub kind: BlockKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_of: Option<BranchAnchor>,
    /// Blocks that quote or cite a source passage carry the source reference
    /// so annotations can find the note block they bear on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_refs: Vec<SourceRef>,
    /// The stream section this thought is grouped under (W63). Sections are
    /// ordered parts of the stream; a block without a section sits in the
    /// open body before the first section.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    /// W64 — a quote's synthesis: the writer's own words on top of the borrowed
    /// passage. Never merged into the quote's text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synthesis: Option<String>,
}

/// Where a deleted block sat, kept so the delete can be undone: its index in
/// the flat order and the direct children that were promoted to its parent.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct TrashRecord {
    #[serde(default)]
    pub index: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<String>,
}

/// A named part of a stream: a grouping of consecutive thoughts with a name
/// and an optional summary. Stored on the note document; projected to a
/// Markdown heading so the file stays readable.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SectionMeta {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl BlockMeta {
    pub fn new(id: impl Into<String>, default_take: impl Into<String>, now_ms: i64) -> Self {
        let default_take = default_take.into();
        Self {
            id: id.into(),
            takes: vec![TakeMeta::new(default_take.clone(), now_ms, 0)],
            default_take,
            created_at: now_ms,
            updated_at: now_ms,
            parent: None,
            order_key: String::new(),
            kind: BlockKind::Plain,
            step: None,
            branch_of: None,
            source_refs: Vec::new(),
            section: None,
            synthesis: None,
        }
    }

    pub fn take(&self, take_id: &str) -> Option<&TakeMeta> {
        self.takes.iter().find(|t| t.id == take_id)
    }

    pub fn take_mut(&mut self, take_id: &str) -> Option<&mut TakeMeta> {
        self.takes.iter_mut().find(|t| t.id == take_id)
    }
}

/// Whether a moment (or note moment) was saved by hand or captured
/// automatically.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MomentKind {
    Manual,
    Auto,
}

impl MomentKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            MomentKind::Manual => "manual",
            MomentKind::Auto => "auto",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "manual" => Some(MomentKind::Manual),
            "auto" => Some(MomentKind::Auto),
            _ => None,
        }
    }
}

/// An append-only full-text snapshot of one take at a point in time.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Moment {
    pub id: String,
    pub take_id: String,
    pub block_id: String,
    /// Full text of the take at capture time (never a diff).
    pub text: String,
    pub kind: MomentKind,
    #[serde(default)]
    pub label: Option<String>,
    pub created_at: i64,
}

/// One block's placement in a note-moment snapshot. Entries hold ids and
/// positions only — never user words.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteMomentEntry {
    pub block_id: String,
    pub take_id: String,
    pub position: usize,
    pub moment_id: String,
}

/// A whole-note snapshot: which blocks, which take of each, in what order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteMoment {
    pub id: String,
    pub kind: MomentKind,
    #[serde(default)]
    pub label: Option<String>,
    pub created_at: i64,
    pub entries: Vec<NoteMomentEntry>,
}

/// Block-lineage edge kind (Variorum `derived_from` / `version_of`) plus the
/// five block-to-block flow links (W34).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeKind {
    DerivedFrom,
    VersionOf,
    /// Parent → child chain link (framework structural `branch` bond).
    Branch,
    // Block links (W34 §4.1 / §10.1).
    Opposes,
    Questions,
    Supports,
    Defines,
    Answers,
    /// One block flows into the next: cause, reason, conclusion, step.
    LeadsTo,
    /// One block is a case of another ("for example", "such as").
    Illustrates,
}

impl EdgeKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            EdgeKind::DerivedFrom => "derived_from",
            EdgeKind::VersionOf => "version_of",
            EdgeKind::Branch => "branch",
            EdgeKind::Opposes => "opposes",
            EdgeKind::Questions => "questions",
            EdgeKind::Supports => "supports",
            EdgeKind::Defines => "defines",
            EdgeKind::Answers => "answers",
            EdgeKind::LeadsTo => "leads_to",
            EdgeKind::Illustrates => "illustrates",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "derived_from" | "derivedfrom" => Some(EdgeKind::DerivedFrom),
            "version_of" | "versionof" => Some(EdgeKind::VersionOf),
            "branch" => Some(EdgeKind::Branch),
            "opposes" | "oppose" => Some(EdgeKind::Opposes),
            "questions" | "question" => Some(EdgeKind::Questions),
            "supports" | "support" => Some(EdgeKind::Supports),
            "defines" | "define" => Some(EdgeKind::Defines),
            "answers" | "answer" => Some(EdgeKind::Answers),
            "leads_to" | "leadsto" | "leads" | "causes" | "led_to" => Some(EdgeKind::LeadsTo),
            "illustrates" | "illustrate" | "example_of" => Some(EdgeKind::Illustrates),
            _ => None,
        }
    }

    /// True for the five block-to-block flow links; false for lineage edges.
    pub fn is_block_link(&self) -> bool {
        matches!(
            self,
            EdgeKind::Opposes
                | EdgeKind::Questions
                | EdgeKind::Supports
                | EdgeKind::Defines
                | EdgeKind::Answers
                | EdgeKind::LeadsTo
                | EdgeKind::Illustrates
        )
    }
}

/// Whether a block link was made by the writer or proposed by inference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkOrigin {
    #[default]
    Explicit,
    Inferred,
}

impl LinkOrigin {
    pub fn as_str(&self) -> &'static str {
        match self {
            LinkOrigin::Explicit => "explicit",
            LinkOrigin::Inferred => "inferred",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "explicit" | "confirmed" => Some(LinkOrigin::Explicit),
            "inferred" | "suggested" => Some(LinkOrigin::Inferred),
            _ => None,
        }
    }
}

/// A block-lineage or block-link edge stored in the note document.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Edge {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(rename = "type")]
    pub kind: EdgeKind,
    pub created_at: i64,
    #[serde(default)]
    pub origin: LinkOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl Edge {
    /// A lineage edge (always explicit, no confidence/reason).
    pub fn lineage(id: impl Into<String>, from: impl Into<String>, to: impl Into<String>, kind: EdgeKind, created_at: i64) -> Self {
        Self {
            id: id.into(),
            from: from.into(),
            to: to.into(),
            kind,
            created_at,
            origin: LinkOrigin::Explicit,
            confidence: None,
            reason: None,
        }
    }
}

/// A block link as the view layer consumes it. `stale` marks an explicit
/// link whose target block no longer exists in the note.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockLinkView {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(rename = "type")]
    pub kind: EdgeKind,
    #[serde(default)]
    pub origin: LinkOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub created_at: i64,
    #[serde(default)]
    pub stale: bool,
}

impl BlockLinkView {
    pub fn from_edge(edge: &Edge, placed: &std::collections::HashSet<String>) -> Self {
        let stale = !placed.contains(&edge.from) || !placed.contains(&edge.to);
        Self {
            id: edge.id.clone(),
            from: edge.from.clone(),
            to: edge.to.clone(),
            kind: edge.kind,
            origin: edge.origin,
            confidence: edge.confidence,
            reason: edge.reason.clone(),
            created_at: edge.created_at,
            stale,
        }
    }
}

/// A reference from a note block to a source passage. Annotations resolve
/// their target block through these when `target_block_id` is absent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct SourceRef {
    pub source_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spine_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plate: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_ms: Option<u64>,
    /// W64 — quotes pulled from a Library book (W56 highlight) name the book
    /// rather than a source note; `source_id` stays empty for those.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub book_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight_id: Option<i64>,
    /// The book reader's locator string (`c3:120:200` / `p254:0:50`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    /// Human locator as the reader showed it ("Chapter 11", "p. 254").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// W107 — a quote pulled from a YouTube video: the video's id (the locator
    /// chip opens the video page at `start_ms`) and its title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// A take with its current text and moment count, for read views.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TakeView {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    pub status: String,
    pub chosen: bool,
    pub text: String,
    pub moment_count: usize,
    pub updated_at: i64,
}

/// A placed block with its chosen take and full take fan.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockView {
    pub id: String,
    pub position: usize,
    pub take_id: String,
    pub text: String,
    pub takes: Vec<TakeView>,
    pub moment_count: usize,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(default)]
    pub depth: usize,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub order_key: String,
    #[serde(default)]
    pub kind: BlockKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_of: Option<BranchAnchor>,
    /// Block links incident to this block (outgoing and incoming).
    #[serde(default)]
    pub links: Vec<BlockLinkView>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_refs: Vec<SourceRef>,
    /// Section this block is grouped under, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    /// W64 — a quote's synthesis in the writer's own words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synthesis: Option<String>,
}

/// A note read out in full. `embeds` holds every embed reference in the note
/// expanded live from its source.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteView {
    #[serde(flatten)]
    pub note: NoteSummary,
    pub blocks: Vec<BlockView>,
    #[serde(default)]
    pub edges: Vec<Edge>,
    #[serde(default)]
    pub embeds: Vec<crate::reference::EmbedView>,
    pub extra: BTreeMap<String, JsonValue>,
    /// Tags derived from inline `#hashtags` in the note body (not frontmatter).
    #[serde(default)]
    pub inline_tags: Vec<String>,
}

/// One row of the vault tag index: how many notes carry a tag and whether it
/// comes from frontmatter, inline `#hashtags`, or both.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagCount {
    pub tag: String,
    /// Distinct notes carrying the tag (frontmatter or inline).
    pub count: usize,
    #[serde(default)]
    pub frontmatter_count: usize,
    #[serde(default)]
    pub inline_count: usize,
}

/// Outcome of renaming a tag across the whole vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagRenameResult {
    pub from: String,
    pub to: String,
    pub notes_changed: usize,
    #[serde(default)]
    pub note_ids: Vec<String>,
}

/// Outcome of deleting a tag across the whole vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagDeleteResult {
    pub tag: String,
    pub notes_changed: usize,
    #[serde(default)]
    pub note_ids: Vec<String>,
}

/// Input for creating a note.
#[derive(Debug, Clone, Default)]
pub struct NewNote {
    pub title: String,
    pub body: String,
    pub note_type: Option<String>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub extra: BTreeMap<String, JsonValue>,
    pub path: Option<String>,
}

/// Result of importing Markdown into a note.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportStatus {
    Noop,
    Created,
    Updated,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportOutcome {
    pub note_id: String,
    pub path: String,
    pub title: String,
    pub status: ImportStatus,
    pub blocks_added: usize,
    pub blocks_updated: usize,
    pub blocks_removed: usize,
    pub moments_added: usize,
    /// Non-fatal warnings (e.g. dropped frontmatter block_links).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// Events produced when reconciling files on disk with the vault documents.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SyncEvent {
    Created {
        note_id: String,
        path: String,
    },
    Updated {
        note_id: String,
        path: String,
        blocks_changed: usize,
    },
    Moved {
        note_id: String,
        from: String,
        to: String,
    },
    RestoredFromDeletion {
        note_id: String,
        path: String,
    },
    TombstoneEnforced {
        note_id: String,
        path: String,
    },
    DuplicateId {
        note_id: String,
        path: String,
        kept: String,
    },
    Error {
        path: String,
        message: String,
    },
    IndexRebuilt {
        notes: usize,
    },
}

/// A search hit from the FTS5 index.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchHit {
    pub note_id: String,
    pub path: String,
    pub title: String,
    pub snippet: String,
    pub score: f64,
}

/// Derived knowledge-graph export.
///
/// `edges` carries wikilinks, typed frontmatter relations and aggregated
/// note-level Gardener bonds (`bond` / `similar` / `contrasts`). `bonds`
/// holds the block-level typed edges with their evidence; `clusters` holds
/// the bond communities (ideas).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Graph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub unresolved: Vec<UnresolvedLink>,
    #[serde(default)]
    pub bonds: Vec<crate::bonds::Bond>,
    #[serde(default)]
    pub clusters: Vec<crate::bonds::Cluster>,
    /// W68 — concepts as branches of the tree (persisted, not recomputed here).
    #[serde(default)]
    pub concepts: Vec<ConceptBranch>,
}

/// A concept branch as the Canopy sees it: a named, coloured cluster of notes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConceptBranch {
    pub id: String,
    pub name: String,
    pub color: String,
    pub summary: String,
    pub members: Vec<String>,
    pub integration: f64,
    pub distinctness: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub title: String,
    pub path: String,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub updated_ms: i64,
    pub link_count: usize,
    pub backlink_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GraphEdge {
    pub from: String,
    pub to: String,
    pub kind: String,
    pub count: usize,
    /// W67 — `inferred` marks a Gardener suggestion (drawn dashed until the
    /// person confirms it into a typed relation); a written link or relation
    /// leaves this unset (explicit).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnresolvedLink {
    pub from: String,
    pub target: String,
    pub kind: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Backlink {
    pub from_id: String,
    pub from_title: String,
    pub from_path: String,
    pub kind: String,
    pub count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<crate::reference::Anchor>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LinkRef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_id: Option<String>,
    pub target: String,
    pub kind: String,
    pub count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<crate::reference::Anchor>,
}

/// History of one take, for `history` views.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TakeHistory {
    pub take_id: String,
    #[serde(default)]
    pub label: Option<String>,
    pub chosen: bool,
    pub moments: Vec<Moment>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockHistory {
    pub block_id: String,
    pub position: usize,
    pub chosen_take_id: String,
    pub takes: Vec<TakeHistory>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistoryView {
    pub note_id: String,
    pub blocks: Vec<BlockHistory>,
    pub note_moments: Vec<NoteMoment>,
}

/// A note rendered as of a note-moment.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteAtBlock {
    pub block_id: String,
    pub take_id: String,
    pub position: usize,
    pub moment_id: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteAtView {
    pub note_id: String,
    pub note_moment: NoteMoment,
    pub blocks: Vec<NoteAtBlock>,
}

/// Pruning policy for automatic moments.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PruningPolicy {
    Standard,
    Never,
}

impl PruningPolicy {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "standard" => Some(PruningPolicy::Standard),
            "never" => Some(PruningPolicy::Never),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            PruningPolicy::Standard => "standard",
            PruningPolicy::Never => "never",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrunedMoment {
    pub note_id: String,
    pub block_id: String,
    pub take_id: String,
    pub moment_id: String,
    pub created_at: i64,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct PruneReport {
    pub pruned: Vec<PrunedMoment>,
    pub notes_scanned: usize,
}

/// Result of a commit operation: the take moments appended and, when no block
/// was named, the whole-note moment captured.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommitResult {
    pub note_id: String,
    pub moments: Vec<Moment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_moment: Option<NoteMoment>,
}

/// One note's captures during an idle-backstop sweep.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IdleCapture {
    pub note_id: String,
    pub moments: Vec<Moment>,
}

/// A named choice-set for a note: which take each block shows in this
/// reading. Choices are sparse overrides keyed by block id; a block without
/// an override follows the note's default take when the lens is applied.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Lens {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub choices: BTreeMap<String, String>,
    pub created_at: i64,
}

/// A fork (restore-as-copy): a new note minted from a moment of this note.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Fork {
    pub id: String,
    pub note_id: String,
    pub title: String,
    #[serde(default)]
    pub from_moment_id: Option<String>,
    #[serde(default)]
    pub from_label: Option<String>,
    pub created_at: i64,
}
