//! Error type for the publish client.

use thiserror::Error;

#[derive(Debug, Error)]
pub enum PublishError {
    #[error("unauthorized: {0}")]
    Auth(String),
    #[error("forbidden: {0}")]
    Forbidden(String),
    #[error("conflict: remote revision is {current_rev} (hash {current_hash:?})")]
    Conflict {
        current_rev: i64,
        current_hash: Option<String>,
    },
    #[error("validation failed: {0}")]
    Validation(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("http {status}: {body}")]
    Http { status: u16, body: String },
    #[error("network error: {0}")]
    Network(String),
    #[error("could not decode response: {0}")]
    Decode(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("vault error: {0}")]
    Vault(String),
}

impl PublishError {
    pub fn is_conflict(&self) -> bool {
        matches!(self, PublishError::Conflict { .. })
    }
}

impl From<aswattha_core::AswatthaError> for PublishError {
    fn from(e: aswattha_core::AswatthaError) -> Self {
        PublishError::Vault(e.to_string())
    }
}
