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

pub mod diff;
pub mod doc;
pub mod error;
pub mod frontmatter;
pub mod graph;
pub mod history;
pub mod index;
pub mod markdown;
pub mod model;
pub mod projector;
pub mod store;
pub mod ulid;
pub mod vault;

pub use diff::{compare, compare_with_budget, DiffResult, DiffRun, DiffRunKind};
pub use doc::NoteDoc;
pub use error::{AswatthaError, Result};
pub use model::*;
pub use vault::{Vault, VaultOptions};
