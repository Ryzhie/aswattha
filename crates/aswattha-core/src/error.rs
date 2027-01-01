//! Error type for the core crate.

use std::path::PathBuf;

/// Errors returned by `aswattha-core`.
#[derive(Debug, thiserror::Error)]
pub enum AswatthaError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid frontmatter: {0}")]
    InvalidFrontmatter(String),
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("loro error: {0}")]
    Loro(String),
    #[error("vault not initialized: {0}")]
    NotInitialized(PathBuf),
    #[error("vault already initialized: {0}")]
    AlreadyInitialized(PathBuf),
    #[error("note not found: {0}")]
    NoteNotFound(String),
    #[error("block not found: {0}")]
    BlockNotFound(String),
    #[error("take not found: {0}")]
    TakeNotFound(String),
    #[error("moment not found: {0}")]
    MomentNotFound(String),
    #[error("note moment not found: {0}")]
    NoteMomentNotFound(String),
    #[error("invalid block text: {0}")]
    InvalidBlockText(String),
    #[error("concept not found: {0}")]
    ConceptNotFound(String),
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
    #[error("other: {0}")]
    Other(String),
}

impl AswatthaError {
    pub fn loro(e: impl std::fmt::Display) -> Self {
        AswatthaError::Loro(e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, AswatthaError>;
