//! Aswattha's publish crate: renders selected notes and pushes them to the
//! study site's garden API (https://study.ryzhe.me/api/publish).
//!
//! Publishing is one-way and explicit — the vault stays the source of truth;
//! the site is fruit of the tree.
//!
//! * [`client::PublishClient`] — blocking bearer-auth client with retries,
//!   idempotency keys and `baseRev` conflict handling.
//! * [`diff::compute_diff`] — the NEW / CHANGED / UNCHANGED / REMOVED diff the
//!   publish dialog shows, plus "Add linked" and the opt-in auto-publish gate.
//! * [`hash::content_hash`] — canonical content hash shared with the server.
//! * [`model`] — wire types for the publish API contract
//!   (`handoffs/ORIG-44/publish-api.json`).

pub mod client;
pub mod diff;
pub mod error;
pub mod hash;
pub mod model;

pub use client::{default_base_url, inline_asset, resolve_token, PublishClient, RetryPolicy};
pub use diff::{
    collect_all_local_notes, collect_local_notes, compute_diff, is_valid_slug, resolve_local_links,
    should_auto_publish, slug_for_title, ChangeKind, DiffEntry, LocalNote, PublishDiff,
};
pub use error::PublishError;
pub use hash::{canonical_json, content_hash, ContentFields};
pub use model::{
    AssetUploadResponse, DeleteResponse, GardenIndex, GraphEdge, GraphNode, GraphResponse,
    IndexNote, InlineAsset, NoteAsset, NoteResponse, PublishMeta, PublishRequest, PublishResponse,
    UnpublishResponse,
};
