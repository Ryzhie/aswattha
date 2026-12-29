//! Wire types for the publish API (handoffs/ORIG-44/publish-api.json).
//! Field names are camelCase on the wire to match the contract.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const KINDS: &[&str] = &["note", "essay", "moodboard", "canvas", "collection"];
pub const VISIBILITIES: &[&str] = &["private", "unlisted", "public"];
pub const STATUSES: &[&str] = &["draft", "published"];

pub fn default_kind() -> String {
    "note".to_string()
}

pub fn default_visibility() -> String {
    "private".to_string()
}

pub fn default_status() -> String {
    "published".to_string()
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cssclasses: Vec<String>,
    /// Any additional frontmatter keys are preserved under `meta`.
    #[serde(flatten, default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineAsset {
    pub sha256: String,
    pub filename: String,
    pub content_type: String,
    pub data_base64: String,
}

impl InlineAsset {
    pub fn from_bytes(filename: impl Into<String>, content_type: impl Into<String>, bytes: &[u8]) -> Self {
        use base64::Engine as _;
        InlineAsset {
            sha256: crate::hash::sha256_hex(bytes),
            filename: filename.into(),
            content_type: content_type.into(),
            data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishRequest {
    #[serde(default = "default_kind")]
    pub kind: String,
    pub slug: String,
    pub title: String,
    #[serde(default)]
    pub markdown: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(default)]
    pub meta: PublishMeta,
    #[serde(default = "default_visibility")]
    pub visibility: String,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_rev: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub assets: Vec<InlineAsset>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variorum_rev: Option<String>,
}

impl PublishRequest {
    pub fn new(slug: impl Into<String>, title: impl Into<String>, markdown: impl Into<String>) -> Self {
        PublishRequest {
            kind: default_kind(),
            slug: slug.into(),
            title: title.into(),
            markdown: markdown.into(),
            data: None,
            format: None,
            meta: PublishMeta::default(),
            visibility: default_visibility(),
            status: default_status(),
            base_rev: None,
            base_hash: None,
            assets: Vec::new(),
            idempotency_key: None,
            variorum_rev: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishResponse {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub rev: i64,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rolled_back_to: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexNote {
    pub slug: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub updated: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(default)]
    pub rev: i64,
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub links: Vec<String>,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub status: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GardenIndex {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub rev: i64,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub notes: Vec<IndexNote>,
    #[serde(default)]
    pub redirects: BTreeMap<String, String>,
    #[serde(default)]
    pub unchanged: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteAsset {
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub content_type: String,
    #[serde(default)]
    pub size: i64,
    #[serde(default)]
    pub filename: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteResponse {
    #[serde(default)]
    pub ok: bool,
    pub slug: String,
    #[serde(default)]
    pub rev: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub updated: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub markdown: String,
    #[serde(default)]
    pub data: Option<Value>,
    #[serde(default)]
    pub links: Vec<String>,
    #[serde(default)]
    pub backlinks: Vec<String>,
    #[serde(default)]
    pub assets: Vec<NoteAsset>,
    #[serde(default)]
    pub meta: Value,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub cssclasses: Vec<String>,
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub variorum_rev: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub group: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphResponse {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub nodes: Vec<GraphNode>,
    #[serde(default)]
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetUploadResponse {
    #[serde(default)]
    pub ok: bool,
    pub sha256: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub content_type: String,
    #[serde(default)]
    pub size: i64,
    #[serde(default)]
    pub url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnpublishResponse {
    #[serde(default)]
    pub ok: bool,
    pub slug: String,
    #[serde(default)]
    pub status: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResponse {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub deleted: i64,
}
