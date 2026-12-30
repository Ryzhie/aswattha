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

pub mod bonds;
pub mod bundle;
pub mod diff;
pub mod doc;
pub mod echo;
pub mod embeds;
pub mod error;
pub mod fractional;
pub mod frontmatter;
pub mod graph;
pub mod growth;
pub mod history;
pub mod index;
pub mod markdown;
pub mod marks;
pub mod model;
pub mod parser;
pub mod projector;
pub mod reference;
pub mod sentences;
pub mod state;
pub mod store;
pub mod tokenize;
pub mod tree;
pub mod ulid;
pub mod vault;

pub use bonds::{
    Bond, BondConfig, BondEvidence, BondKind, BondReport, Cluster, EmbeddingProvider,
    LocalEmbeddingProvider, NoteSimilarity, SharedTerm, TfIdfProvider,
};
pub use bundle::{
    BundleCounts, BundleFormatVersion, BundleManifest, BundleVault, ExportOptions, ExportReport,
    ImportOptions, ImportReport, BUNDLE_FORMAT,
};
pub use diff::{compare, compare_with_budget, DiffResult, DiffRun, DiffRunKind};
pub use doc::NoteDoc;
pub use echo::{EchoOptions, EchoStats, EchoSuggestion};
pub use error::{AswatthaError, Result};
pub use growth::{
    BlockAtDate, GrowthDay, GrowthEvent, GrowthReport, GrowthTotals, NoteAtDate, VaultAtView,
    VaultCounts,
};
pub use marks::{MarkKind, MarkSpan};
pub use model::*;
pub use parser::{
    BlockAnalysis, ChainEdge, ChainLink, ChainRole, Connective, NoteParse, Pos, PosToken,
    SentenceAnalysis, TextAnalysis,
};
pub use reference::{
    Anchor, EmbedBlock, EmbedView, Embedder, LinkSuggestion, Reference, ReferenceStatus,
    ResolvedReference,
};
pub use tokenize::{Token, TokenKind};
pub use tree::{BlockMarks, BlockTokens, BlockTreeNode, BlockTreeView, WordUsage};
pub use vault::{Vault, VaultOptions};
