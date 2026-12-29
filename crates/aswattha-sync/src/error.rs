//! Error type for the sync crate.

use std::path::PathBuf;

/// Errors returned by `aswattha-sync`.
#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("core error: {0}")]
    Core(#[from] aswattha_core::AswatthaError),
    #[error("loro error: {0}")]
    Loro(String),
    #[error("crypto error: {0}")]
    Crypto(String),
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("transport error: {0}")]
    Transport(String),
    #[error("git error: {0}")]
    Git(String),
    #[error("vault not initialized: {0}")]
    NotInitialized(PathBuf),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("permission denied: {0}")]
    PermissionDenied(String),
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
    #[error("other: {0}")]
    Other(String),
}

impl SyncError {
    pub fn loro(e: impl std::fmt::Display) -> Self {
        SyncError::Loro(e.to_string())
    }

    pub fn crypto(e: impl std::fmt::Display) -> Self {
        SyncError::Crypto(e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, SyncError>;
