//! W55 — the local semantic engine.
//!
//! all-MiniLM-L6-v2 (int8 ONNX, 23 MB) runs inside the process through
//! onnxruntime; nothing leaves the machine. Notes are embedded incrementally
//! into the derived index, and search blends the vectors with the FTS5
//! lexical score. With no model present the engine degrades to lexical only —
//! the TF-IDF path in `bonds` stays the zero-model fallback.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use ort::environment;
use ort::session::Session;
use ort::value::Value;
use serde::{Deserialize, Serialize};
use tokenizers::utils::padding::{PaddingParams, PaddingStrategy};
use tokenizers::utils::truncation::TruncationParams;
use tokenizers::{Encoding, Tokenizer};

use crate::error::{AswatthaError, Result};
use crate::index::Index;
use crate::model::SearchHit;
use crate::vault::Vault;

pub const SEMANTIC_MODEL_ID: &str = "all-MiniLM-L6-v2-int8";
pub const SEMANTIC_DIM: usize = 384;
const MAX_TOKENS: usize = 192;

const MODEL_URL: &str =
    "https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/onnx/model_quantized.onnx";
const TOKENIZER_URL: &str =
    "https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/tokenizer.json";

/// Where the model files live. `ASWATTHA_SEMANTIC_DIR` overrides (tests,
/// benchmarks); otherwise `~/.local/share/aswattha/models/<model id>`.
pub fn model_dir() -> PathBuf {
    if let Some(p) = std::env::var_os("ASWATTHA_SEMANTIC_DIR") {
        return PathBuf::from(p);
    }
    let home = crate::paths::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".local/share/aswattha/models")
        .join(SEMANTIC_MODEL_ID)
}

fn model_file(dir: &Path) -> PathBuf {
    dir.join("model.onnx")
}

fn tokenizer_file(dir: &Path) -> PathBuf {
    dir.join("tokenizer.json")
}

/// True when both model files are on disk and the engine can load.
pub fn model_present_in(dir: &Path) -> bool {
    model_file(dir).is_file() && tokenizer_file(dir).is_file()
}

pub fn model_present() -> bool {
    model_present_in(&model_dir())
}

/// One file of the model: where it comes from, where it lands, and the exact
/// size and SHA-256 it must have (the `resolve/main` artefacts are pinned).
struct ModelFile {
    url: &'static str,
    name: &'static str,
    bytes: u64,
    sha256: &'static str,
}

const MODEL_FILES: [ModelFile; 2] = [
    ModelFile {
        url: MODEL_URL,
        name: "model.onnx",
        bytes: 22_972_370,
        sha256: "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
    },
    ModelFile {
        url: TOKENIZER_URL,
        name: "tokenizer.json",
        bytes: 711_661,
        sha256: "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
    },
];

static DL_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static DL_DONE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static DL_TOTAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// `(active, bytes_done, bytes_total)` of an in-flight model download.
pub fn download_progress() -> (bool, u64, u64) {
    use std::sync::atomic::Ordering;
    (
        DL_ACTIVE.load(Ordering::Relaxed),
        DL_DONE.load(Ordering::Relaxed),
        DL_TOTAL.load(Ordering::Relaxed),
    )
}

fn download_error(e: ureq::Error) -> AswatthaError {
    use std::sync::atomic::Ordering;
    DL_ACTIVE.store(false, Ordering::Relaxed);
    match e {
        ureq::Error::HostNotFound | ureq::Error::ConnectionFailed | ureq::Error::Io(_) => {
            AswatthaError::Other(format!(
                "couldn't reach huggingface.co — check your connection and try again ({e})"
            ))
        }
        ureq::Error::StatusCode(code) => AswatthaError::Other(format!(
            "the model host answered {code} — try again in a moment"
        )),
        other => AswatthaError::Other(format!("model download failed: {other}")),
    }
}

fn sha256_file(path: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// First-run download of the model. The caller (a person pressing the
/// switch in Settings, or the CLI `semantic install`) consents; the files
/// are written next to the app state and never uploaded anywhere.
///
/// Streamed in 64 KB chunks to a `.part` file with no body-size cap (the
/// 23 MB weights exceed default HTTP client read limits), then checked
/// against the pinned size and SHA-256 before the atomic rename. Progress is
/// readable through [`download_progress`].
pub fn install_model(dir: &Path) -> Result<u64> {
    use std::io::{Read, Write};
    use std::sync::atomic::Ordering;
    std::fs::create_dir_all(dir)?;
    if model_present_in(dir) {
        return Ok(0);
    }
    let total: u64 = MODEL_FILES.iter().map(|f| f.bytes).sum();
    DL_DONE.store(0, Ordering::Relaxed);
    DL_TOTAL.store(total, Ordering::Relaxed);
    DL_ACTIVE.store(true, Ordering::Relaxed);

    let outcome = (|| -> Result<u64> {
        let mut bytes = 0u64;
        for f in &MODEL_FILES {
            let target = dir.join(f.name);
            let part = target.with_extension("part");
            let mut resp = ureq::get(f.url).call().map_err(download_error)?;
            {
                let mut reader = resp.body_mut().as_reader();
                let mut file = std::fs::File::create(&part)?;
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    let n = reader.read(&mut buf).map_err(|e| {
                        AswatthaError::Other(format!("download interrupted — try again ({e})"))
                    })?;
                    if n == 0 {
                        break;
                    }
                    file.write_all(&buf[..n])?;
                    bytes += n as u64;
                    DL_DONE.fetch_add(n as u64, Ordering::Relaxed);
                }
                file.sync_all().ok();
            }
            let got = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
            if got != f.bytes {
                let _ = std::fs::remove_file(&part);
                return Err(AswatthaError::Other(format!(
                    "downloaded {} was {got} bytes, expected {} — removed, try again",
                    f.name, f.bytes
                )));
            }
            let sha = sha256_file(&part)?;
            if !sha.eq_ignore_ascii_case(f.sha256) {
                let _ = std::fs::remove_file(&part);
                return Err(AswatthaError::Other(format!(
                    "downloaded {} did not match its checksum — removed, try again",
                    f.name
                )));
            }
            std::fs::rename(&part, &target)?;
        }
        Ok(bytes)
    })();

    DL_ACTIVE.store(false, Ordering::Relaxed);
    outcome
}

/// The loaded encoder: MiniLM tokenizer + quantised ONNX session.
pub struct SemanticEngine {
    session: Mutex<Session>,
    tokenizer: Tokenizer,
}

impl std::fmt::Debug for SemanticEngine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SemanticEngine(minilm)").map_err(|_| std::fmt::Error {})
    }
}

fn eng(e: impl std::fmt::Display) -> AswatthaError {
    AswatthaError::Other(format!("semantic engine: {e}"))
}

/// ONNX Runtime allows one environment per process; keep ours for good.
fn ort_env() -> Result<&'static environment::Environment> {
    static ENV: std::sync::OnceLock<environment::Environment> = std::sync::OnceLock::new();
    if let Some(env) = ENV.get() {
        return Ok(env);
    }
    let built = environment::init().build().map_err(eng)?;
    let _ = ENV.set(built);
    ENV.get()
        .ok_or_else(|| AswatthaError::Other("semantic engine: environment unavailable".into()))
}

impl SemanticEngine {
    pub fn load(dir: &Path) -> Result<Self> {
        let tok_path = tokenizer_file(dir);
        let mut tokenizer = Tokenizer::from_file(&tok_path).map_err(eng)?;
        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: MAX_TOKENS,
                ..Default::default()
            }))
            .map_err(eng)?;
        tokenizer.with_padding(Some(PaddingParams {
            strategy: PaddingStrategy::BatchLongest,
            ..Default::default()
        }));
        let env = ort_env()?;
        let session = Session::builder(env)
            .map_err(eng)?
            .commit_from_file(model_file(dir))
            .map_err(eng)?;
        Ok(SemanticEngine {
            session: Mutex::new(session),
            tokenizer,
        })
    }

    /// Load from the default model directory, or `None` when not installed.
    pub fn load_default() -> Option<Self> {
        let dir = model_dir();
        if !model_present_in(&dir) {
            return None;
        }
        Self::load(&dir).ok()
    }

    /// Mean-pooled, L2-normalised embeddings, one per input text.
    pub fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        let refs: Vec<&str> = texts.iter().map(|s| s.as_str()).collect();
        let encs: Vec<Encoding> = self
            .tokenizer
            .encode_batch(refs, true)
            .map_err(eng)?;
        let batch = encs.len();
        let seq = encs.iter().map(|e| e.get_ids().len()).max().unwrap_or(1).max(1);
        let mut ids = vec![0i64; batch * seq];
        let mut mask = vec![0i64; batch * seq];
        for (b, enc) in encs.iter().enumerate() {
            for (t, (&id, &m)) in enc
                .get_ids()
                .iter()
                .zip(enc.get_attention_mask().iter())
                .enumerate()
            {
                ids[b * seq + t] = id as i64;
                mask[b * seq + t] = m as i64;
            }
        }
        let types = vec![0i64; batch * seq];
        let inputs = ort::inputs![
            "input_ids" => Value::from_array(([batch, seq], ids)).map_err(eng)?,
            "attention_mask" => Value::from_array(([batch, seq], mask.clone())).map_err(eng)?,
            "token_type_ids" => Value::from_array(([batch, seq], types)).map_err(eng)?,
        ];
        let mut sess = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let out = sess.run(inputs).map_err(eng)?;
        let (shape, data) = out[0].try_extract_tensor::<f32>().map_err(eng)?;
        let dim = *shape.last().unwrap_or(&0) as usize;
        if dim != SEMANTIC_DIM {
            return Err(eng(format!("unexpected embedding dim {dim}")));
        }
        let mut out_vecs: Vec<Vec<f32>> = Vec::with_capacity(batch);
        for b in 0..batch {
            let row = &data[b * seq * dim..(b + 1) * seq * dim];
            let mut pooled = vec![0f32; dim];
            let mut count = 0f32;
            for t in 0..seq {
                if mask[b * seq + t] == 0 {
                    continue;
                }
                count += 1.0;
                for (j, v) in row[t * dim..(t + 1) * dim].iter().enumerate() {
                    pooled[j] += *v;
                }
            }
            let count = count.max(1.0);
            let norm: f32 = pooled.iter().map(|x| (x / count) * (x / count)).sum::<f32>().sqrt();
            let inv = if norm > 0.0 { 1.0 / norm } else { 0.0 };
            for v in pooled.iter_mut() {
                *v = (*v / count) * inv;
            }
            out_vecs.push(pooled);
        }
        Ok(out_vecs)
    }

    pub fn embed_one(&self, text: &str) -> Result<Vec<f32>> {
        let mut v = self.embed(&[text.to_string()])?;
        Ok(v.pop().unwrap_or_default())
    }
}

pub fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    let (mut dot, mut na, mut nb) = (0f32, 0f32, 0f32);
    for i in 0..n {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    if na == 0.0 || nb == 0.0 {
        0.0
    } else {
        dot / (na.sqrt() * nb.sqrt())
    }
}

fn f32_blob(vec: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vec.len() * 4);
    for v in vec {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

fn blob_f32(blob: &[u8]) -> Vec<f32> {
    blob.as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
        .collect()
}

// ----- vector store (in the derived index) ---------------------------------

impl Index {
    /// Upsert vectors for notes: (note_id, content_hash, vector).
    pub fn put_note_vectors(
        &mut self,
        model: &str,
        rows: &[(String, String, Vec<f32>)],
    ) -> Result<()> {
        if rows.is_empty() {
            return Ok(());
        }
        let now = crate::ulid::now_ms();
        let tx = self.conn.transaction()?;
        for (note_id, hash, vec) in rows {
            tx.execute(
                "INSERT INTO note_vectors (note_id, model, dim, vec, content_hash, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(note_id) DO UPDATE SET
                   model = excluded.model, dim = excluded.dim, vec = excluded.vec,
                   content_hash = excluded.content_hash, updated_at = excluded.updated_at",
                rusqlite::params![note_id, model, vec.len() as i64, f32_blob(vec), hash, now],
            )?;
        }
        tx.execute(
            "DELETE FROM note_vectors WHERE note_id NOT IN (SELECT id FROM notes)",
            [],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Notes whose stored vector is missing or stale for this model.
    pub fn notes_missing_vectors(
        &self,
        model: &str,
        limit: usize,
    ) -> Result<Vec<(String, String, String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT n.id, n.title, n.body, n.content_hash FROM notes n
             LEFT JOIN note_vectors v ON v.note_id = n.id AND v.model = ?1
             WHERE v.note_id IS NULL OR v.content_hash != n.content_hash
             ORDER BY n.id LIMIT ?2",
        )?;
        let rows = stmt.query_map(rusqlite::params![model, limit as i64], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn note_vector_count(&self, model: &str) -> Result<(usize, usize)> {
        let total: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
        let embedded: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM notes n JOIN note_vectors v ON v.note_id = n.id
             WHERE v.model = ?1 AND v.content_hash = n.content_hash",
            rusqlite::params![model],
            |r| r.get(0),
        )?;
        Ok((total as usize, embedded as usize))
    }

    /// All vectors for a model: (note_id, vector).
    pub fn note_vectors(&self, model: &str) -> Result<Vec<(String, Vec<f32>)>> {
        let mut stmt = self.conn.prepare(
            "SELECT note_id, vec FROM note_vectors WHERE model = ?1 ORDER BY note_id",
        )?;
        let rows = stmt.query_map(rusqlite::params![model], |row| {
            let id: String = row.get(0)?;
            let blob: Vec<u8> = row.get(1)?;
            Ok((id, blob))
        })?;
        let mut out = Vec::new();
        for r in rows {
            let (id, blob) = r?;
            out.push((id, blob_f32(&blob)));
        }
        Ok(out)
    }

    /// Rank every embedded note against a query vector.
    pub fn vector_scores(&self, model: &str, query: &[f32]) -> Result<Vec<(String, f32)>> {
        let mut scored: Vec<(String, f32)> = self
            .note_vectors(model)?
            .into_iter()
            .map(|(id, vec)| {
                let s = cosine(query, &vec);
                (id, s)
            })
            .collect();
        scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        Ok(scored)
    }

    /// Tags per note (frontmatter + inline), first source wins.
    pub fn note_tags_map(&self) -> Result<std::collections::BTreeMap<String, Vec<String>>> {
        let mut stmt = self
            .conn
            .prepare("SELECT note_id, tag FROM note_tags ORDER BY note_id, tag")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut out: std::collections::BTreeMap<String, Vec<String>> = std::collections::BTreeMap::new();
        for r in rows {
            let (id, tag) = r?;
            let e = out.entry(id).or_default();
            if !e.contains(&tag) {
                e.push(tag);
            }
        }
        Ok(out)
    }

    pub fn note_title_body(&self, note_id: &str) -> Result<Option<(String, String)>> {
        use rusqlite::OptionalExtension;
        Ok(self
            .conn
            .query_row(
                "SELECT title, body FROM notes WHERE id = ?1",
                rusqlite::params![note_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?)
    }
}

// ----- vault-level operations ----------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticStatus {
    pub model: String,
    pub model_dir: String,
    pub installed: bool,
    pub dim: usize,
    pub notes: usize,
    pub embedded: usize,
    pub pending: usize,
    /// True while the model files are being downloaded (Settings progress line).
    #[serde(default)]
    pub downloading: bool,
    #[serde(default)]
    pub downloaded: u64,
    #[serde(default)]
    pub total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticIndexReport {
    pub embedded: usize,
    pub remaining: usize,
    pub notes: usize,
    pub ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagSuggestion {
    pub tag: String,
    pub note_ids: Vec<String>,
    pub terms: Vec<String>,
    pub score: f32,
}

impl Vault {
    /// Lazily load the engine for this vault session. `None` until the model
    /// is installed (the app offers the install; the CLI has `semantic install`).
    pub fn semantic_engine(&mut self) -> Option<&SemanticEngine> {
        if self.semantic.is_none() {
            self.semantic = SemanticEngine::load_default();
        }
        if self.semantic.is_some() {
            self.semantic_used_at = Some(Instant::now());
        }
        self.semantic.as_ref()
    }

    /// W100 — the MiniLM session holds a few hundred MB of working memory.
    /// Let it go once nothing has asked for an embedding for `idle`, so a
    /// machine with modest RAM keeps only what the current screen needs.
    /// Returns true when an engine was released.
    pub fn release_idle_semantic(&mut self, idle: std::time::Duration) -> bool {
        let stale = self
            .semantic_used_at
            .map(|t| t.elapsed() >= idle)
            .unwrap_or(false);
        if stale {
            self.semantic = None;
            self.semantic_used_at = None;
            true
        } else {
            false
        }
    }

    pub fn semantic_status(&mut self) -> Result<SemanticStatus> {
        self.release_idle_semantic(std::time::Duration::from_secs(180));
        let dir = model_dir();
        let installed = model_present_in(&dir);
        let (notes, embedded) = self.index.note_vector_count(SEMANTIC_MODEL_ID)?;
        let (downloading, downloaded, total) = download_progress();
        Ok(SemanticStatus {
            model: SEMANTIC_MODEL_ID.to_string(),
            model_dir: dir.display().to_string(),
            installed,
            dim: SEMANTIC_DIM,
            notes,
            embedded,
            pending: notes.saturating_sub(embedded),
            downloading,
            downloaded,
            total,
        })
    }

    /// Embed up to `limit` notes whose stored vector is missing or stale.
    /// Incremental: unchanged notes cost one hash comparison and nothing else.
    pub fn semantic_vectorise(&mut self, limit: usize) -> Result<SemanticIndexReport> {
        let t0 = Instant::now();
        let Some(engine) = self.semantic_engine() else {
            return Err(AswatthaError::Other(
                "semantic model not installed — run `aswattha semantic install`".into(),
            ));
        };
        let engine_ptr = engine as *const SemanticEngine;
        let max = if limit == 0 { 64 } else { limit };
        let pending = self.index.notes_missing_vectors(SEMANTIC_MODEL_ID, max)?;
        let mut embedded = 0usize;
        for chunk in pending.chunks(16) {
            let texts: Vec<String> = chunk
                .iter()
                .map(|(_, title, body, _)| format!("{title}\n{body}"))
                .collect();
            // SAFETY: engine lives for the whole method; the raw pointer only
            // sidesteps borrowing `self` while `self.index` is mutated.
            let vecs = unsafe { &*engine_ptr }.embed(&texts)?;
            let rows: Vec<(String, String, Vec<f32>)> = chunk
                .iter()
                .zip(vecs)
                .map(|((id, _, _, hash), vec)| (id.clone(), hash.clone(), vec))
                .collect();
            embedded += rows.len();
            self.index.put_note_vectors(SEMANTIC_MODEL_ID, &rows)?;
        }
        let (notes, done) = self.index.note_vector_count(SEMANTIC_MODEL_ID)?;
        Ok(SemanticIndexReport {
            embedded,
            remaining: notes.saturating_sub(done),
            notes,
            ms: t0.elapsed().as_millis() as u64,
        })
    }

    fn semantic_hits(&mut self, query: &str, limit: usize) -> Result<Vec<(String, f32)>> {
        let Some(engine) = self.semantic_engine() else {
            return Ok(Vec::new());
        };
        let qv = engine.embed_one(query)?;
        let mut scored = self.index.vector_scores(SEMANTIC_MODEL_ID, &qv)?;
        scored.truncate(limit);
        Ok(scored)
    }

    /// Pure vector search: "what do I mean", not "what did I write".
    pub fn semantic_search(&mut self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        let limit = limit.max(1);
        let scored = self.semantic_hits(query, limit)?;
        let mut out = Vec::with_capacity(scored.len());
        for (id, score) in scored {
            if let Some((title, body)) = self.index.note_title_body(&id)? {
                out.push(SearchHit {
                    note_id: id.clone(),
                    path: self.index.note_path(&id)?.unwrap_or_default(),
                    title,
                    snippet: excerpt(&body, 160),
                    score: score as f64,
                });
            }
        }
        Ok(out)
    }

    /// Hybrid search: FTS5 lexical score blended with the semantic score.
    /// Lexical-only and semantic-only hits both survive; matches on both
    /// float to the top. With no model installed this is plain FTS.
    pub fn search_hybrid(&mut self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        let limit = limit.max(1);
        let lexical = self.index.search(query, limit * 4)?;
        let semantic = self.semantic_hits(query, limit * 4)?;
        if semantic.is_empty() {
            let mut out = lexical;
            out.truncate(limit);
            return Ok(out);
        }
        let lex_max = lexical
            .iter()
            .map(|h| h.score.abs())
            .fold(0.0f64, f64::max)
            .max(1e-9);
        let mut merged: Vec<SearchHit> = Vec::new();
        let mut by_id: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        for h in &lexical {
            let norm = (h.score.abs() / lex_max).clamp(0.0, 1.0);
            let mut hit = h.clone();
            hit.score = 0.45 * norm;
            by_id.insert(hit.note_id.clone(), merged.len());
            merged.push(hit);
        }
        for (id, sim) in &semantic {
            let s = ((*sim as f64) + 1.0) / 2.0;
            if let Some(&i) = by_id.get(id) {
                merged[i].score += 0.55 * s;
            } else if let Some((title, body)) = self.index.note_title_body(id)? {
                by_id.insert(id.clone(), merged.len());
                merged.push(SearchHit {
                    note_id: id.clone(),
                    path: self.index.note_path(id)?.unwrap_or_default(),
                    title,
                    snippet: excerpt(&body, 160),
                    score: 0.55 * s,
                });
            }
        }
        merged.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
        merged.truncate(limit);
        Ok(merged)
    }

    /// Cluster the embedded notes and propose one tag per cluster: the tag
    /// the cluster's members already share most often, else the term that
    /// marks them out. One tap in the UI applies a suggestion.
    pub fn semantic_tag_suggestions(&mut self) -> Result<Vec<TagSuggestion>> {
        let vectors = self.index.note_vectors(SEMANTIC_MODEL_ID)?;
        if vectors.len() < 3 {
            return Ok(Vec::new());
        }
        let tags = self.index.note_tags_map()?;
        let k = ((vectors.len() as f64 / 6.0).sqrt().round() as usize).clamp(2, 10).min(vectors.len());
        let (assign, centroids) = kmeans(&vectors, k);
        let mut clusters: Vec<Vec<usize>> = vec![Vec::new(); k];
        for (i, &c) in assign.iter().enumerate() {
            clusters[c].push(i);
        }
        let mut out = Vec::new();
        for (c, members) in clusters.iter().enumerate() {
            if members.len() < 2 {
                continue;
            }
            let mut counts: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
            for &m in members {
                if let Some(ts) = tags.get(&vectors[m].0) {
                    for t in ts {
                        *counts.entry(t.as_str()).or_insert(0) += 1;
                    }
                }
            }
            let best_tag = counts
                .iter()
                .max_by(|a, b| a.1.cmp(b.1).then_with(|| a.0.cmp(b.0)))
                .map(|(t, n)| ((*t).to_string(), *n));
            let terms = cluster_terms(self, members, &vectors);
            let label = match best_tag {
                Some((tag, n)) if n * 2 >= members.len() => tag,
                _ => terms.first().cloned().unwrap_or_else(|| "cluster".into()),
            };
            let cohesion: f32 = members
                .iter()
                .map(|&m| cosine(&vectors[m].1, &centroids[c]))
                .sum::<f32>()
                / members.len() as f32;
            let mut note_ids: Vec<String> = members.iter().map(|&m| vectors[m].0.clone()).collect();
            note_ids.sort();
            out.push(TagSuggestion {
                tag: label,
                note_ids,
                terms,
                score: cohesion,
            });
        }
        out.sort_by(|a, b| b.note_ids.len().cmp(&a.note_ids.len()).then_with(|| a.tag.cmp(&b.tag)));
        Ok(out)
    }
}

fn excerpt(body: &str, max: usize) -> String {
    let cleaned: String = body.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.chars().count() <= max {
        cleaned
    } else {
        let cut: String = cleaned.chars().take(max).collect();
        format!("{}…", cut.trim_end())
    }
}

/// Deterministic k-means: seed with the vector nearest the mean, then
/// farthest-point; Lloyd iterations until assignments stop moving.
fn kmeans(vectors: &[(String, Vec<f32>)], k: usize) -> (Vec<usize>, Vec<Vec<f32>>) {
    let n = vectors.len();
    let dim = vectors[0].1.len();
    let mut mean = vec![0f32; dim];
    for (_, v) in vectors {
        for (j, x) in v.iter().enumerate() {
            mean[j] += x;
        }
    }
    for x in mean.iter_mut() {
        *x /= n as f32;
    }
    let mut centroids: Vec<Vec<f32>> = Vec::with_capacity(k);
    let first = (0..n)
        .max_by(|&a, &b| {
            cosine(&vectors[a].1, &mean)
                .partial_cmp(&cosine(&vectors[b].1, &mean))
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.cmp(&a))
        })
        .unwrap_or(0);
    centroids.push(vectors[first].1.clone());
    while centroids.len() < k {
        let next = (0..n)
            .max_by(|&a, &b| {
                let da = centroids.iter().map(|c| cosine(&vectors[a].1, c)).fold(-2f32, f32::max);
                let db = centroids.iter().map(|c| cosine(&vectors[b].1, c)).fold(-2f32, f32::max);
                da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal).then_with(|| b.cmp(&a))
            })
            .unwrap_or(0);
        centroids.push(vectors[next].1.clone());
    }
    let mut assign = vec![usize::MAX; n];
    for _ in 0..16 {
        let mut changed = false;
        for i in 0..n {
            let best = (0..k)
                .max_by(|&a, &b| {
                    cosine(&vectors[i].1, &centroids[a])
                        .partial_cmp(&cosine(&vectors[i].1, &centroids[b]))
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| b.cmp(&a))
                })
                .unwrap_or(0);
            if assign[i] != best {
                assign[i] = best;
                changed = true;
            }
        }
        if !changed {
            break;
        }
        for (c, centroid) in centroids.iter_mut().enumerate() {
            let mut sum = vec![0f32; dim];
            let mut count = 0f32;
            for i in 0..n {
                if assign[i] == c {
                    for (j, x) in vectors[i].1.iter().enumerate() {
                        sum[j] += x;
                    }
                    count += 1.0;
                }
            }
            if count > 0.0 {
                let norm: f32 = sum.iter().map(|x| x * x).sum::<f32>().sqrt();
                if norm > 0.0 {
                    for x in sum.iter_mut() {
                        *x /= norm;
                    }
                }
                *centroid = sum;
            }
        }
    }
    (assign, centroids)
}

/// Two or three words that mark a cluster out from the rest of the vault.
fn cluster_terms(vault: &Vault, members: &[usize], vectors: &[(String, Vec<f32>)]) -> Vec<String> {
    let stop = |w: &str| {
        matches!(
            w,
            "the" | "and" | "for" | "with" | "this" | "that" | "from" | "into" | "your" | "what"
                | "when" | "which" | "they" | "them" | "their" | "there" | "then" | "than"
                | "have" | "does" | "about" | "just" | "like" | "some" | "most" | "more"
                | "note" | "notes" | "block" | "blocks" | "one" | "two" | "its" | "it's"
        )
    };
    let words = |id: &str| -> Vec<String> {
        vault
            .index
            .note_title_body(id)
            .ok()
            .flatten()
            .map(|(title, _)| title.to_lowercase())
            .unwrap_or_default()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.len() > 3 && !stop(w))
            .map(|w| w.to_string())
            .collect()
    };
    let mut inside: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for &m in members {
        for w in words(&vectors[m].0) {
            *inside.entry(w).or_insert(0) += 1;
        }
    }
    let mut candidates: Vec<(String, f32)> = inside
        .into_iter()
        .map(|(w, n)| (w, n as f32 / members.len() as f32))
        .collect();
    candidates.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.0.cmp(&b.0)));
    candidates.into_iter().take(3).map(|(w, _)| w).collect()
}

// ----- optional cloud tier: cache + usage ----------------------------------

fn today_key() -> String {
    chrono::Utc::now().format("%Y-%m-%d").to_string()
}

impl Index {
    pub fn ai_cache_get(&self, key: &str) -> Result<Option<String>> {
        use rusqlite::OptionalExtension;
        Ok(self
            .conn
            .query_row(
                "SELECT value FROM ai_cache WHERE key = ?1",
                rusqlite::params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()?)
    }

    pub fn ai_cache_put(
        &mut self,
        key: &str,
        task: &str,
        note_id: Option<&str>,
        value: &str,
    ) -> Result<()> {
        self.conn.execute(
            "INSERT INTO ai_cache (key, task, note_id, value, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, created_at = excluded.created_at",
            rusqlite::params![key, task, note_id, value, crate::ulid::now_ms()],
        )?;
        Ok(())
    }

    pub fn ai_cache_entries(&self) -> Result<usize> {
        let n: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM ai_cache", [], |r| r.get(0))?;
        Ok(n as usize)
    }

    pub fn ai_usage_today(&self, day: &str) -> Result<usize> {
        use rusqlite::OptionalExtension;
        let n: Option<i64> = self
            .conn
            .query_row(
                "SELECT calls FROM ai_usage WHERE day = ?1",
                rusqlite::params![day],
                |r| r.get(0),
            )
            .optional()?;
        Ok(n.unwrap_or(0) as usize)
    }

    pub fn ai_usage_bump(&mut self, day: &str) -> Result<usize> {
        self.conn.execute(
            "INSERT INTO ai_usage (day, calls) VALUES (?1, 1)
             ON CONFLICT(day) DO UPDATE SET calls = calls + 1",
            rusqlite::params![day],
        )?;
        self.ai_usage_today(day)
    }
}

impl Vault {
    /// Title, body and a content hash for a note — what the cloud tier
    /// hashes so the same call is never sent twice.
    pub fn note_text_hash(&self, note_id: &str) -> Result<Option<(String, String, String)>> {
        Ok(self.index.note_title_body(note_id)?.map(|(title, body)| {
            let hash = format!("{:x}", md5::compute(format!("{title}\n{body}")));
            (title, body, hash)
        }))
    }

    pub fn ai_cache_get(&self, key: &str) -> Result<Option<String>> {
        self.index.ai_cache_get(key)
    }

    pub fn ai_cache_put(
        &mut self,
        key: &str,
        task: &str,
        note_id: Option<&str>,
        value: &str,
    ) -> Result<()> {
        self.index.ai_cache_put(key, task, note_id, value)
    }

    pub fn ai_usage_today(&self) -> Result<usize> {
        self.index.ai_usage_today(&today_key())
    }

    pub fn ai_usage_bump(&mut self) -> Result<usize> {
        self.index.ai_usage_bump(&today_key())
    }

    pub fn ai_cache_entries(&self) -> Result<usize> {
        self.index.ai_cache_entries()
    }
}
