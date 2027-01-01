//! Blocking HTTP client for the Aswattha publish API on study.ryzhe.me.
//!
//! - Bearer auth (`Authorization: Bearer <token>`); tokens are never put in
//!   a query string.
//! - Retries network errors, 429 and 5xx with exponential backoff, reusing
//!   the same idempotency key so a retried publish replays instead of
//!   creating a second revision.
//! - `baseRev` conflicts surface as `PublishError::Conflict` with the current
//!   remote revision and hash so the UI can show a diff/rebase dialog.

use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use aswattha_core::ulid::ulid;

use crate::error::PublishError;
use crate::model::{
    AssetUploadResponse, DeleteResponse, GardenIndex, GraphResponse, InlineAsset, NoteResponse,
    PublishRequest, PublishResponse, UnpublishResponse,
};

pub const DEFAULT_BASE_URL: &str = "https://study.ryzhe.me";

#[derive(Debug, Clone, Copy)]
pub struct RetryPolicy {
    pub max_attempts: u32,
    pub base_delay_ms: u64,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        RetryPolicy {
            max_attempts: 4,
            base_delay_ms: 300,
        }
    }
}

impl RetryPolicy {
    pub fn none() -> Self {
        RetryPolicy {
            max_attempts: 1,
            base_delay_ms: 0,
        }
    }

    fn delay_for(&self, attempt: u32) -> Duration {
        let exp = attempt.saturating_sub(1).min(6);
        let ms = self.base_delay_ms.saturating_mul(1u64 << exp).min(10_000);
        Duration::from_millis(ms)
    }
}

pub fn default_base_url() -> String {
    std::env::var("ASWATTHA_PUBLISH_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_BASE_URL.to_string())
}

fn read_token_file(path: &Path) -> Result<String, PublishError> {
    let raw = std::fs::read_to_string(path).map_err(|e| {
        PublishError::Auth(format!(
            "could not read publish token file {}: {e}",
            path.display()
        ))
    })?;
    let token = raw.trim().to_string();
    if token.is_empty() {
        return Err(PublishError::Auth(format!(
            "publish token file {} is empty",
            path.display()
        )));
    }
    Ok(token)
}

/// Resolve the bearer token: explicit value, explicit file, env var, env
/// file, then the conventional token locations.
pub fn resolve_token(
    explicit: Option<&str>,
    token_file: Option<&Path>,
) -> Result<String, PublishError> {
    if let Some(t) = explicit.map(str::trim).filter(|t| !t.is_empty()) {
        return Ok(t.to_string());
    }
    if let Some(path) = token_file {
        return read_token_file(path);
    }
    if let Ok(t) = std::env::var("ASWATTHA_PUBLISH_TOKEN") {
        let t = t.trim().to_string();
        if !t.is_empty() {
            return Ok(t);
        }
    }
    if let Ok(p) = std::env::var("ASWATTHA_PUBLISH_TOKEN_FILE") {
        let p = p.trim();
        if !p.is_empty() {
            return read_token_file(Path::new(p));
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        if !xdg.trim().is_empty() {
            candidates.push(PathBuf::from(xdg).join("aswattha/publish-token"));
        }
    }
    if let Some(appdata) = aswattha_core::paths::roaming_app_data() {
        candidates.push(appdata.join("aswattha/publish-token"));
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            let home = PathBuf::from(home);
            candidates.push(home.join(".config/aswattha/publish-token"));
            candidates.push(home.join(".capy/work/aswattha-publish-token.txt"));
        }
    }
    for c in candidates {
        if c.is_file() {
            return read_token_file(&c);
        }
    }
    Err(PublishError::Auth(
        "no publish token found: pass --token/--token-file, set ASWATTHA_PUBLISH_TOKEN, or write ~/.config/aswattha/publish-token".into(),
    ))
}

fn encode_query(v: &str) -> String {
    let mut out = String::new();
    for b in v.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn build_url(base: &str, path: &str, query: &[(&str, String)]) -> String {
    let mut url = format!("{}{}", base.trim_end_matches('/'), path);
    if !query.is_empty() {
        url.push('?');
        let pairs: Vec<String> = query
            .iter()
            .map(|(k, v)| format!("{}={}", encode_query(k), encode_query(v)))
            .collect();
        url.push_str(&pairs.join("&"));
    }
    url
}

fn map_error(status: u16, text: &str) -> PublishError {
    let parsed: Option<Value> = serde_json::from_str(text).ok();
    let error = parsed
        .as_ref()
        .and_then(|v| v.get("error"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let detail = parsed
        .as_ref()
        .and_then(|v| v.get("detail"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    match status {
        401 => PublishError::Auth(detail.unwrap_or_else(|| text.to_string())),
        403 => PublishError::Forbidden(detail.unwrap_or_else(|| text.to_string())),
        404 => PublishError::NotFound(detail.unwrap_or_else(|| text.to_string())),
        409 => {
            let current_rev = parsed
                .as_ref()
                .and_then(|v| v.get("currentRev"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let current_hash = parsed
                .as_ref()
                .and_then(|v| v.get("currentHash"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            PublishError::Conflict {
                current_rev,
                current_hash,
            }
        }
        400 | 413 | 422 => PublishError::Validation(match detail {
            Some(d) if !error.is_empty() => format!("{error}: {d}"),
            Some(d) => d,
            None if !text.is_empty() => text.to_string(),
            None => format!("HTTP {status}"),
        }),
        _ => PublishError::Http {
            status,
            body: text.to_string(),
        },
    }
}

pub struct PublishClient {
    base_url: String,
    token: String,
    agent: ureq::Agent,
    retry: RetryPolicy,
}

impl std::fmt::Debug for PublishClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PublishClient")
            .field("base_url", &self.base_url)
            .field("token", &"<redacted>")
            .field("retry", &self.retry)
            .finish()
    }
}

impl PublishClient {
    pub fn new(base_url: impl Into<String>, token: impl Into<String>) -> Self {
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(45)))
            .build();
        PublishClient {
            base_url: base_url.into(),
            token: token.into(),
            agent: config.into(),
            retry: RetryPolicy::default(),
        }
    }

    /// Build from `ASWATTHA_PUBLISH_URL` (default study.ryzhe.me) and the
    /// resolved token.
    pub fn from_env() -> Result<Self, PublishError> {
        let token = resolve_token(None, None)?;
        Ok(Self::new(default_base_url(), token))
    }

    pub fn with_retry(mut self, policy: RetryPolicy) -> Self {
        self.retry = policy;
        self
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    fn send_once(
        &self,
        method: &str,
        path: &str,
        query: &[(&str, String)],
        body: Option<&[u8]>,
        token: &str,
    ) -> Result<(u16, String), PublishError> {
        let url = build_url(&self.base_url, path, query);
        let auth = format!("Bearer {token}");
        let response = match method {
            "GET" => self
                .agent
                .get(&url)
                .header("Authorization", &auth)
                .header("Accept", "application/json")
                .call(),
            "POST" => self
                .agent
                .post(&url)
                .header("Authorization", &auth)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .send(body.unwrap_or(b"{}")),
            "DELETE" => self
                .agent
                .delete(&url)
                .header("Authorization", &auth)
                .header("Accept", "application/json")
                .call(),
            other => {
                return Err(PublishError::Validation(format!(
                    "unsupported method {other}"
                )))
            }
        };
        let mut resp = match response {
            Ok(r) => r,
            Err(ureq::Error::StatusCode(code)) => {
                return Ok((code, String::new()));
            }
            Err(e) => return Err(PublishError::Network(e.to_string())),
        };
        let status = resp.status().as_u16();
        let text = resp
            .body_mut()
            .read_to_string()
            .map_err(|e| PublishError::Network(e.to_string()))?;
        Ok((status, text))
    }

    fn send_with_retry(
        &self,
        method: &str,
        path: &str,
        query: &[(&str, String)],
        body: Option<&[u8]>,
        token: &str,
    ) -> Result<(u16, String), PublishError> {
        let attempts = self.retry.max_attempts.max(1);
        let mut attempt = 0u32;
        loop {
            attempt += 1;
            match self.send_once(method, path, query, body, token) {
                Ok((status, text)) => {
                    let retryable = status == 429 || (500..=599).contains(&status);
                    if retryable && attempt < attempts {
                        let delay = self.retry.delay_for(attempt);
                        if !delay.is_zero() {
                            std::thread::sleep(delay);
                        }
                        continue;
                    }
                    return Ok((status, text));
                }
                Err(PublishError::Network(msg)) => {
                    if attempt < attempts {
                        let delay = self.retry.delay_for(attempt);
                        if !delay.is_zero() {
                            std::thread::sleep(delay);
                        }
                        continue;
                    }
                    return Err(PublishError::Network(msg));
                }
                Err(e) => return Err(e),
            }
        }
    }

    fn request_json<T: DeserializeOwned>(
        &self,
        method: &str,
        path: &str,
        query: &[(&str, String)],
        body: Option<&Value>,
        token_override: Option<&str>,
    ) -> Result<T, PublishError> {
        let bytes = match body {
            Some(v) => Some(serde_json::to_vec(v)?),
            None => None,
        };
        let token = token_override.unwrap_or(&self.token);
        let (status, text) = self.send_with_retry(method, path, query, bytes.as_deref(), token)?;
        if (200..300).contains(&status) {
            return serde_json::from_str::<T>(&text)
                .map_err(|e| PublishError::Decode(format!("{e}: {}", text.chars().take(200).collect::<String>())));
        }
        Err(map_error(status, &text))
    }

    // ----- publishing ------------------------------------------------------

    /// `POST /api/publish`. An idempotency key is generated when absent and
    /// reused across retries, so a network failure cannot double-publish.
    pub fn publish(&self, request: &PublishRequest) -> Result<PublishResponse, PublishError> {
        let mut req = request.clone();
        if req.idempotency_key.is_none() {
            req.idempotency_key = Some(format!("pub-{}", ulid()));
        }
        let body = serde_json::to_value(&req)?;
        self.request_json("POST", "/api/publish", &[], Some(&body), None)
    }

    /// `POST /api/publish/preview` — save a draft revision without touching
    /// the live index; returns a signed `previewUrl`.
    pub fn preview(&self, request: &PublishRequest) -> Result<PublishResponse, PublishError> {
        let mut req = request.clone();
        req.status = "draft".to_string();
        if req.idempotency_key.is_none() {
            req.idempotency_key = Some(format!("prv-{}", ulid()));
        }
        let body = serde_json::to_value(&req)?;
        self.request_json("POST", "/api/publish/preview", &[], Some(&body), None)
    }

    pub fn unpublish(&self, slug: &str) -> Result<UnpublishResponse, PublishError> {
        let body = json!({ "slug": slug });
        self.request_json("POST", "/api/unpublish", &[], Some(&body), None)
    }

    pub fn rollback(&self, slug: &str, rev: i64) -> Result<PublishResponse, PublishError> {
        let body = json!({ "slug": slug, "rev": rev });
        self.request_json("POST", "/api/rollback", &[], Some(&body), None)
    }

    /// `DELETE /api/publish?slug=...` — admin-only hard delete. Uses
    /// `admin_token` when given, otherwise the client's own token (single
    /// token for slice 1).
    pub fn delete(&self, slug: &str, admin_token: Option<&str>) -> Result<DeleteResponse, PublishError> {
        let query = vec![("slug", slug.to_string())];
        self.request_json("DELETE", "/api/publish", &query, None, admin_token)
    }

    /// `POST /api/publish/asset` — upload one asset (base64, <= 4 MB).
    pub fn upload_asset(
        &self,
        filename: &str,
        content_type: &str,
        bytes: &[u8],
    ) -> Result<AssetUploadResponse, PublishError> {
        let body = json!({
            "filename": filename,
            "contentType": content_type,
            "dataBase64": base64::engine::general_purpose::STANDARD.encode(bytes),
        });
        self.request_json("POST", "/api/publish/asset", &[], Some(&body), None)
    }

    // ----- reading ---------------------------------------------------------

    pub fn fetch_index(&self) -> Result<GardenIndex, PublishError> {
        self.request_json("GET", "/api/garden", &[], None, None)
    }

    pub fn fetch_index_since(&self, rev: i64) -> Result<GardenIndex, PublishError> {
        let query = vec![("since", rev.to_string())];
        self.request_json("GET", "/api/garden", &query, None, None)
    }

    pub fn fetch_note(
        &self,
        slug: &str,
        rev: Option<i64>,
        preview: Option<&str>,
    ) -> Result<NoteResponse, PublishError> {
        let mut query = vec![("slug", slug.to_string())];
        if let Some(r) = rev {
            query.push(("rev", r.to_string()));
        }
        if let Some(p) = preview {
            query.push(("preview", p.to_string()));
        }
        self.request_json("GET", "/api/garden", &query, None, None)
    }

    pub fn graph(&self) -> Result<GraphResponse, PublishError> {
        self.request_json("GET", "/api/garden/graph", &[], None, None)
    }
}

/// Convenience: inline asset from raw bytes with computed sha256.
pub fn inline_asset(filename: &str, content_type: &str, bytes: &[u8]) -> InlineAsset {
    InlineAsset::from_bytes(filename, content_type, bytes)
}
