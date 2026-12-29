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

/// Block identity anchor plus its fan of takes. A block owns its takes; the
/// note's ordered placements choose one take per block.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockMeta {
    pub id: String,
    pub takes: Vec<TakeMeta>,
    pub default_take: String,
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

/// Block-lineage edge kind (Variorum `derived_from` / `version_of`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeKind {
    DerivedFrom,
    VersionOf,
}

impl EdgeKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            EdgeKind::DerivedFrom => "derived_from",
            EdgeKind::VersionOf => "version_of",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "derived_from" => Some(EdgeKind::DerivedFrom),
            "version_of" => Some(EdgeKind::VersionOf),
            _ => None,
        }
    }
}

/// A block-lineage edge stored in the note document.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Edge {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(rename = "type")]
    pub kind: EdgeKind,
    pub created_at: i64,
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
}

/// A note read out in full.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteView {
    #[serde(flatten)]
    pub note: NoteSummary,
    pub blocks: Vec<BlockView>,
    #[serde(default)]
    pub edges: Vec<Edge>,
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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Graph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub unresolved: Vec<UnresolvedLink>,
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
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LinkRef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_id: Option<String>,
    pub target: String,
    pub kind: String,
    pub count: usize,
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
