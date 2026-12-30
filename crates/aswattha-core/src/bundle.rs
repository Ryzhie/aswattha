//! Vault Archive — versioned export/import bundles (framework §13.3).
//!
//! Format `aswattha-vault/1`: a POSIX ustar tar (no compression, readable
//! with `tar`) containing:
//! * `manifest.json` — format + version, schema, app version, vault info,
//!   counts and a SHA-256 checksum for every file;
//! * `notes/` — the Markdown projection (+ sidecars);
//! * `boards/`, `attachments/` — when present;
//! * `.aswattha/` — `vault.json`, `tombstones.json`, the Loro document store
//!   and metadata sidecars (`elements.json`, `register.json`, ...), never
//!   secrets (keyrings, sync state, identity keys).
//!
//! ULID ids are the anchor: imports merge by id, never by path or title.
//! Older bundles (`aswattha-vault/0`) are upgraded on import; a newer major
//! format is refused with a clear message. Import is idempotent and rebuilds
//! the derived index (including bonds, Echo, Parser and growth events).

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};

use crate::doc::NoteDoc;
use crate::error::{AswatthaError, Result};
use crate::frontmatter::parse_note_file;
use crate::model::ImportStatus;
use crate::projector::{self, write_atomic};
use crate::store::{
    doc_path, note_id_from_filename, sha256_hex, tombstones_path, Tombstone,
};
use crate::ulid::{format_rfc3339, now_ms};
use crate::vault::Vault;

pub const BUNDLE_FORMAT: &str = "aswattha-vault/1";
pub const BUNDLE_MAJOR: u32 = 1;
pub const BUNDLE_MINOR: u32 = 0;
pub const MANIFEST_PATH: &str = "manifest.json";

// ----- public types -----------------------------------------------------

/// Export options.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportOptions {
    /// Include `.aswattha/store/*.loro` (the Loro documents) for exact
    /// round-trips. Markdown is always included.
    pub include_store: bool,
    /// Include per-note `.md.json` sidecars.
    pub include_sidecars: bool,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            include_store: true,
            include_sidecars: true,
        }
    }
}

/// Import options.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ImportOptions {
    /// Validate and report what would change without writing anything.
    pub dry_run: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BundleFormatVersion {
    pub major: u32,
    pub minor: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BundleVault {
    pub id: String,
    pub name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct BundleCounts {
    pub notes: usize,
    pub blocks: usize,
    pub boards: usize,
    pub documents: usize,
    pub files: usize,
    pub words: usize,
}

/// `manifest.json` in a bundle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BundleManifest {
    pub format: String,
    pub format_version: BundleFormatVersion,
    pub schema: u32,
    pub app_version: String,
    pub created_at: String,
    pub vault: BundleVault,
    pub counts: BundleCounts,
    pub checksums: BTreeMap<String, String>,
}

/// Result of exporting a vault bundle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportReport {
    pub path: String,
    pub format: String,
    pub files: usize,
    pub notes: usize,
    pub blocks: usize,
    pub boards: usize,
    pub documents: usize,
    pub bytes: usize,
}

/// Result of importing (or dry-running) a vault bundle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ImportReport {
    pub format: String,
    pub major: u32,
    /// Set when an older bundle was upgraded on import.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub migrated_from: Option<String>,
    pub dry_run: bool,
    pub notes_added: usize,
    pub notes_updated: usize,
    pub notes_unchanged: usize,
    pub notes_skipped: usize,
    pub boards_imported: usize,
    pub boards_unchanged: usize,
    pub boards_conflicted: usize,
    pub metadata_imported: usize,
    pub metadata_unchanged: usize,
    pub metadata_conflicted: usize,
    pub tombstones_imported: usize,
    pub checksums_verified: usize,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default)]
    pub dropped: Vec<String>,
}

// ----- minimal ustar tar ------------------------------------------------

fn write_str(field: &mut [u8], s: &str) {
    let bytes = s.as_bytes();
    let n = bytes.len().min(field.len());
    field[..n].copy_from_slice(&bytes[..n]);
}

fn write_octal(field: &mut [u8], value: u64) {
    let width = field.len() - 1;
    let s = format!("{:0width$o}", value, width = width);
    let bytes = s.as_bytes();
    let n = bytes.len().min(width);
    field[..n].copy_from_slice(&bytes[..n]);
    field[width] = 0;
}

fn parse_octal(field: &[u8]) -> u64 {
    let mut s = String::new();
    for b in field {
        if *b == 0 || *b == b' ' {
            continue;
        }
        s.push(*b as char);
    }
    u64::from_str_radix(s.trim(), 8).unwrap_or(0)
}

fn split_ustar_path(path: &str) -> Result<(String, String)> {
    if path.len() <= 100 {
        return Ok((path.to_string(), String::new()));
    }
    // Find a split point where the suffix fits the 100-byte name field and
    // the prefix fits the 155-byte prefix field.
    for (i, ch) in path.char_indices().rev() {
        if ch == '/' && path.len() - i - 1 <= 100 && i <= 155 {
            return Ok((path[i + 1..].to_string(), path[..i].to_string()));
        }
    }
    Err(AswatthaError::InvalidArgument(format!(
        "bundle path too long for tar: {path}"
    )))
}

fn tar_header(path: &str, size: usize) -> Result<[u8; 512]> {
    let (name, prefix) = split_ustar_path(path)?;
    let mut header = [0u8; 512];
    write_str(&mut header[0..100], &name);
    write_octal(&mut header[100..108], 0o644);
    write_octal(&mut header[108..116], 0);
    write_octal(&mut header[116..124], 0);
    write_octal(&mut header[124..136], size as u64);
    write_octal(&mut header[136..148], 0);
    header[148..156].fill(b' ');
    header[156] = b'0';
    header[257..263].copy_from_slice(b"ustar\0");
    header[263..265].copy_from_slice(b"00");
    write_str(&mut header[345..500], &prefix);
    let sum: u32 = header.iter().map(|b| *b as u32).sum();
    let chk = format!("{:06o}\0 ", sum);
    header[148..156].copy_from_slice(chk.as_bytes());
    Ok(header)
}

/// Write a deterministic ustar archive from a path → bytes map.
pub fn write_bundle_archive(files: &BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>> {
    write_tar(files)
}

fn write_tar(files: &BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>> {
    let mut out: Vec<u8> = Vec::new();
    for (path, data) in files {
        let header = tar_header(path, data.len())?;
        out.write_all(&header)?;
        out.write_all(data)?;
        let pad = (512 - (data.len() % 512)) % 512;
        if pad > 0 {
            out.write_all(&vec![0u8; pad])?;
        }
    }
    out.write_all(&[0u8; 1024])?;
    Ok(out)
}

fn read_str(field: &[u8]) -> String {
    let end = field.iter().position(|b| *b == 0).unwrap_or(field.len());
    String::from_utf8_lossy(&field[..end]).trim().to_string()
}

/// Read a ustar archive into a path → bytes map.
pub fn read_bundle_archive(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>> {
    read_tar(bytes)
}

fn read_tar(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut out: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut off = 0usize;
    while off + 512 <= bytes.len() {
        let header = &bytes[off..off + 512];
        if header.iter().all(|b| *b == 0) {
            break;
        }
        // Verify the header checksum.
        let stored_sum = parse_octal(&header[148..156]);
        let mut sum: u32 = 0;
        for (i, b) in header.iter().enumerate() {
            if (148..156).contains(&i) {
                sum += b' ' as u32;
            } else {
                sum += *b as u32;
            }
        }
        if stored_sum != sum as u64 {
            return Err(AswatthaError::InvalidArgument(
                "corrupt bundle: tar header checksum mismatch".into(),
            ));
        }
        let size = parse_octal(&header[124..136]) as usize;
        let typeflag = header[156];
        let name = read_str(&header[0..100]);
        let prefix = read_str(&header[345..500]);
        let path = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        off += 512;
        if off + size > bytes.len() {
            return Err(AswatthaError::InvalidArgument(format!(
                "corrupt bundle: truncated file {path}"
            )));
        }
        let data = bytes[off..off + size].to_vec();
        off += size;
        let pad = (512 - (size % 512)) % 512;
        off += pad;
        if typeflag == b'0' || typeflag == 0 {
            if path.is_empty() {
                continue;
            }
            if out.insert(path.clone(), data).is_some() {
                return Err(AswatthaError::InvalidArgument(format!(
                    "corrupt bundle: duplicate path {path}"
                )));
            }
        }
    }
    Ok(out)
}

// ----- file collection --------------------------------------------------

fn is_excluded_meta(rel: &str) -> bool {
    let lower = rel.to_lowercase();
    if lower.starts_with(".aswattha/sync/")
        || lower.starts_with(".aswattha/state/")
        || lower == ".aswattha/sync"
        || lower == ".aswattha/state"
    {
        return true;
    }
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    name.contains("keyring")
        || name.contains("secret")
        || name.contains("token")
        || name.contains("identity")
        || name == "keys.json"
        || name.ends_with(".key")
        || name.ends_with(".pem")
        || name == "bridge_state.json"
}

fn walk_files(
    root: &Path,
    rel_dir: &str,
    out: &mut Vec<(String, PathBuf)>,
    skip: &dyn Fn(&str) -> bool,
) -> Result<()> {
    let dir = root.join(rel_dir);
    if !dir.is_dir() {
        return Ok(());
    }
    let mut entries: Vec<_> = std::fs::read_dir(&dir)?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if name.contains(".tmp") {
            continue;
        }
        let ft = entry.file_type()?;
        let rel = format!("{rel_dir}/{name}");
        if ft.is_dir() {
            walk_files(root, &rel, out, skip)?;
        } else if ft.is_file() {
            if skip(&rel) {
                continue;
            }
            out.push((rel, entry.path()));
        }
    }
    Ok(())
}

fn collect_bundle_files(
    root: &Path,
    options: &ExportOptions,
) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut list: Vec<(String, PathBuf)> = Vec::new();
    let no_skip = |_: &str| false;
    walk_files(root, "notes", &mut list, &no_skip)?;
    walk_files(root, "boards", &mut list, &no_skip)?;
    walk_files(root, "attachments", &mut list, &no_skip)?;
    walk_files(root, ".aswattha", &mut list, &|rel| {
        if is_excluded_meta(rel) {
            return true;
        }
        if !options.include_store && rel.starts_with(".aswattha/store/") {
            return true;
        }
        if rel == ".aswattha/manifest.json" || rel == ".aswattha/README.md" {
            return false;
        }
        false
    })?;
    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for (rel, abs) in list {
        if !options.include_sidecars && rel.starts_with("notes/") && rel.ends_with(".md.json") {
            continue;
        }
        let bytes = std::fs::read(&abs)?;
        files.insert(rel, bytes);
    }
    Ok(files)
}

fn word_count(text: &str) -> usize {
    text.split_whitespace()
        .filter(|w| w.chars().any(|c| c.is_alphanumeric()))
        .count()
}

fn count_notes(files: &BTreeMap<String, Vec<u8>>) -> usize {
    files
        .keys()
        .filter(|p| p.starts_with("notes/") && p.ends_with(".md"))
        .count()
}

fn count_boards(files: &BTreeMap<String, Vec<u8>>) -> usize {
    files.keys().filter(|p| p.starts_with("boards/")).count()
}

fn count_docs(files: &BTreeMap<String, Vec<u8>>) -> usize {
    files
        .keys()
        .filter(|p| p.starts_with(".aswattha/store/") && p.ends_with(".loro"))
        .count()
}

fn checksums_for(files: &BTreeMap<String, Vec<u8>>) -> BTreeMap<String, String> {
    files
        .iter()
        .map(|(p, b)| (p.clone(), sha256_hex(b)))
        .collect()
}

// ----- manifest validation + migrations ---------------------------------

fn parse_major(manifest: &JsonValue) -> Result<u32> {
    if let Some(fmt) = manifest.get("format").and_then(|v| v.as_str()) {
        let trimmed = fmt.trim();
        let rest = trimmed
            .strip_prefix("aswattha-vault/")
            .ok_or_else(|| {
                AswatthaError::InvalidArgument(format!(
                    "unsupported bundle format '{trimmed}' (expected aswattha-vault/1)"
                ))
            })?;
        let major = rest
            .split('.')
            .next()
            .and_then(|s| s.parse::<u32>().ok())
            .ok_or_else(|| {
                AswatthaError::InvalidArgument(format!(
                    "unsupported bundle format '{trimmed}' (expected aswattha-vault/1)"
                ))
            })?;
        return Ok(major);
    }
    if let Some(major) = manifest
        .get("format_version")
        .and_then(|v| v.get("major"))
        .and_then(|v| v.as_u64())
    {
        return Ok(major as u32);
    }
    if let Some(v) = manifest.get("version").and_then(|v| v.as_u64()) {
        return Ok(v as u32);
    }
    if manifest.get("format_major").and_then(|v| v.as_u64()).is_some() {
        return Ok(manifest.get("format_major").unwrap().as_u64().unwrap() as u32);
    }
    // A manifest without any version marker is treated as legacy v0.
    Ok(0)
}

fn recompute_manifest_v1(
    files: &BTreeMap<String, Vec<u8>>,
    existing: &JsonValue,
) -> JsonValue {
    let vault = existing
        .get("vault")
        .cloned()
        .unwrap_or_else(|| json!({"id": "unknown", "name": "imported", "created_at": ""}));
    let created_at = existing
        .get("created_at")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format_rfc3339(now_ms()));
    let schema = existing.get("schema").and_then(|v| v.as_u64()).unwrap_or(1);
    let app_version = existing
        .get("app_version")
        .and_then(|v| v.as_str())
        .unwrap_or("0.0.0")
        .to_string();
    let counts = json!({
        "notes": count_notes(files),
        "blocks": existing.get("counts").and_then(|c| c.get("blocks")).and_then(|v| v.as_u64()).unwrap_or(0),
        "boards": count_boards(files),
        "documents": count_docs(files),
        "files": files.len(),
        "words": existing.get("counts").and_then(|c| c.get("words")).and_then(|v| v.as_u64()).unwrap_or(0),
    });
    json!({
        "format": BUNDLE_FORMAT,
        "format_version": {"major": BUNDLE_MAJOR, "minor": BUNDLE_MINOR},
        "schema": schema,
        "app_version": app_version,
        "created_at": created_at,
        "vault": vault,
        "counts": counts,
        "checksums": checksums_for(files),
    })
}

fn validate_and_upgrade(
    files: &BTreeMap<String, Vec<u8>>,
    manifest_value: JsonValue,
) -> Result<(BundleManifest, Option<String>)> {
    let major = parse_major(&manifest_value)?;
    if major > BUNDLE_MAJOR {
        return Err(AswatthaError::InvalidArgument(format!(
            "bundle format aswattha-vault/{major} is newer than supported aswattha-vault/{BUNDLE_MAJOR} — update the app"
        )));
    }
    let (upgraded_value, migrated_from) = if major < BUNDLE_MAJOR {
        let from = manifest_value
            .get("format")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("aswattha-vault/{major}"));
        (recompute_manifest_v1(files, &manifest_value), Some(from))
    } else {
        // v1: fill in missing optional metadata without changing content.
        let mut v = manifest_value;
        if v.get("format_version").is_none() {
            if let Some(obj) = v.as_object_mut() {
                obj.insert(
                    "format_version".into(),
                    json!({"major": BUNDLE_MAJOR, "minor": BUNDLE_MINOR}),
                );
            }
        }
        if v.get("checksums").and_then(|c| c.as_object()).map(|o| o.is_empty()).unwrap_or(true) {
            let checksums = checksums_for(files);
            if let Some(obj) = v.as_object_mut() {
                obj.insert("checksums".into(), json!(checksums));
            }
        }
        (v, None)
    };
    let manifest: BundleManifest = serde_json::from_value(upgraded_value.clone()).map_err(|e| {
        AswatthaError::InvalidArgument(format!("invalid bundle manifest: {e}"))
    })?;
    let major_check = manifest.format_version.major;
    if major_check > BUNDLE_MAJOR {
        return Err(AswatthaError::InvalidArgument(format!(
            "bundle format aswattha-vault/{major_check} is newer than supported aswattha-vault/{BUNDLE_MAJOR} — update the app"
        )));
    }
    // Verify checksums.
    for (path, expected) in &manifest.checksums {
        let Some(bytes) = files.get(path) else {
            return Err(AswatthaError::InvalidArgument(format!(
                "bundle is missing file listed in manifest: {path}"
            )));
        };
        let actual = sha256_hex(bytes);
        if &actual != expected {
            return Err(AswatthaError::InvalidArgument(format!(
                "bundle checksum mismatch for {path}"
            )));
        }
    }
    Ok((manifest, migrated_from))
}

// ----- Vault export/import ---------------------------------------------

impl Vault {
    /// Export the vault as an `aswattha-vault/1` tar bundle.
    pub fn export_bundle(&mut self, path: impl AsRef<Path>) -> Result<ExportReport> {
        self.export_bundle_with(path, &ExportOptions::default())
    }

    pub fn export_bundle_with(
        &mut self,
        path: impl AsRef<Path>,
        options: &ExportOptions,
    ) -> Result<ExportReport> {
        let path = path.as_ref();
        let files = collect_bundle_files(self.root(), options)?;
        let notes = count_notes(&files);
        let boards = count_boards(&files);
        let documents = count_docs(&files);
        let blocks = self.index.all_blocks()?.len();
        let words: usize = {
            let mut stmt = self.index.conn.prepare("SELECT text FROM block_texts")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            let mut total = 0usize;
            for t in rows {
                total += word_count(&t?);
            }
            total
        };
        let manifest = BundleManifest {
            format: BUNDLE_FORMAT.to_string(),
            format_version: BundleFormatVersion {
                major: BUNDLE_MAJOR,
                minor: BUNDLE_MINOR,
            },
            schema: self.config().schema,
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            created_at: format_rfc3339(now_ms()),
            vault: BundleVault {
                id: self.config().vault_id.clone(),
                name: self.config().name.clone(),
                created_at: format_rfc3339(self.config().created_at),
            },
            counts: BundleCounts {
                notes,
                blocks,
                boards,
                documents,
                files: files.len(),
                words,
            },
            checksums: checksums_for(&files),
        };
        let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;
        let mut all = files.clone();
        all.insert(MANIFEST_PATH.to_string(), manifest_bytes);
        let tar = write_tar(&all)?;
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        write_atomic(path, &tar)?;
        Ok(ExportReport {
            path: path.display().to_string(),
            format: BUNDLE_FORMAT.to_string(),
            files: all.len(),
            notes,
            blocks,
            boards,
            documents,
            bytes: tar.len(),
        })
    }

    /// Import an `aswattha-vault/*` bundle into this vault. Validates the
    /// manifest and checksums, upgrades older bundles, merges documents by
    /// ULID id, preserves unknown metadata, and rebuilds the derived index.
    pub fn import_bundle(&mut self, path: impl AsRef<Path>) -> Result<ImportReport> {
        self.import_bundle_with(path, &ImportOptions::default())
    }

    pub fn import_bundle_with(
        &mut self,
        path: impl AsRef<Path>,
        options: &ImportOptions,
    ) -> Result<ImportReport> {
        let path = path.as_ref();
        let bytes = std::fs::read(path)?;
        let mut files = read_tar(&bytes)?;
        let manifest_raw = files
            .remove(MANIFEST_PATH)
            .ok_or_else(|| {
                AswatthaError::InvalidArgument(format!(
                    "not an Aswattha vault bundle: missing {MANIFEST_PATH}"
                ))
            })?;
        let manifest_value: JsonValue = serde_json::from_slice(&manifest_raw).map_err(|e| {
            AswatthaError::InvalidArgument(format!("invalid bundle manifest: {e}"))
        })?;
        let (manifest, migrated_from) = validate_and_upgrade(&files, manifest_value)?;
        let mut report = ImportReport {
            format: manifest.format.clone(),
            major: manifest.format_version.major,
            migrated_from,
            dry_run: options.dry_run,
            checksums_verified: manifest.checksums.len(),
            ..ImportReport::default()
        };

        // Collect store documents.
        let mut docs: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        for (p, data) in &files {
            if p.starts_with(".aswattha/store/") && p.ends_with(".loro") {
                let name = p.rsplit('/').next().unwrap_or(p);
                let Some(id) = note_id_from_filename(name) else {
                    return Err(AswatthaError::InvalidArgument(format!(
                        "invalid document filename in bundle: {p}"
                    )));
                };
                NoteDoc::from_bytes(data).map_err(|e| {
                    AswatthaError::InvalidArgument(format!(
                        "invalid note document {p} in bundle: {e}"
                    ))
                })?;
                docs.insert(id, data.clone());
            }
        }
        // Collect markdown notes by id.
        let mut notes_by_id: BTreeMap<String, (String, String)> = BTreeMap::new();
        let mut orphan_notes: Vec<(String, String)> = Vec::new();
        for (p, data) in &files {
            if p.starts_with("notes/") && p.ends_with(".md") {
                let content = String::from_utf8(data.clone()).map_err(|_| {
                    AswatthaError::InvalidArgument(format!("note is not UTF-8: {p}"))
                })?;
                let (parsed, _) = parse_note_file(&content).map_err(|e| {
                    AswatthaError::InvalidArgument(format!("invalid note {p}: {e}"))
                })?;
                match parsed.and_then(|p| p.id) {
                    Some(id) if !id.trim().is_empty() => {
                        notes_by_id.insert(id, (p.clone(), content));
                    }
                    _ => orphan_notes.push((p.clone(), content)),
                }
            }
        }

        // Tombstones: bundle + target.
        let bundle_tombstones: BTreeMap<String, Tombstone> = files
            .get(".aswattha/tombstones.json")
            .and_then(|b| serde_json::from_slice(b).ok())
            .unwrap_or_default();
        let target_tombstones: BTreeMap<String, Tombstone> =
            std::fs::read_to_string(tombstones_path(self.root()))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
        let mut merged_tombstones = target_tombstones.clone();
        for (id, t) in &bundle_tombstones {
            match merged_tombstones.get(id) {
                Some(existing) if existing.deleted_at <= t.deleted_at => {}
                _ => {
                    merged_tombstones.insert(id.clone(), t.clone());
                    report.tombstones_imported += 1;
                }
            }
        }
        let target_tombstones_all = merged_tombstones.clone();

        // --- store documents -------------------------------------------
        for (id, data) in &docs {
            if target_tombstones_all.contains_key(id) {
                report.notes_skipped += 1;
                report
                    .warnings
                    .push(format!("skipped tombstoned note {id}"));
                continue;
            }
            let exists = doc_path(self.root(), id).exists();
            if exists {
                let existing = self.load_doc(id)?;
                let before_md = projector::render_note(&existing)?;
                let incoming = NoteDoc::from_bytes(data)?;
                let incoming_md = projector::render_note(&incoming)?;
                if options.dry_run {
                    if before_md == incoming_md {
                        report.notes_unchanged += 1;
                    } else {
                        report.notes_updated += 1;
                    }
                } else {
                    existing.import(data)?;
                    existing.commit();
                    let after_md = projector::render_note(&existing)?;
                    self.save_doc(&existing)?;
                    self.project_doc_checked(&existing)?;
                    self.index_doc(&existing)?;
                    if before_md == after_md {
                        report.notes_unchanged += 1;
                    } else {
                        report.notes_updated += 1;
                    }
                }
            } else if options.dry_run {
                report.notes_added += 1;
            } else {
                write_atomic(&doc_path(self.root(), id), data)?;
                let doc = self.load_doc(id)?;
                self.project_doc_checked(&doc)?;
                self.index_doc(&doc)?;
                report.notes_added += 1;
            }
        }
        // --- markdown-only notes (v0 bundles / no store) ----------------
        for (id, (rel, content)) in &notes_by_id {
            if docs.contains_key(id) {
                continue;
            }
            if target_tombstones_all.contains_key(id) {
                report.notes_skipped += 1;
                continue;
            }
            let exists = self.resolve_note_id(id).is_ok();
            if options.dry_run {
                if exists {
                    let current = self.read_note(id).ok();
                    let current_md = current.and_then(|v| {
                        let path = v.note.path.clone();
                        std::fs::read_to_string(self.root().join(path)).ok()
                    });
                    if current_md.as_deref() == Some(content.as_str()) {
                        report.notes_unchanged += 1;
                    } else {
                        report.notes_updated += 1;
                    }
                } else {
                    report.notes_added += 1;
                }
            } else {
                let outcome = self.import_markdown(Some(rel), content)?;
                match outcome.status {
                    ImportStatus::Created => report.notes_added += 1,
                    ImportStatus::Updated => report.notes_updated += 1,
                    ImportStatus::Noop => report.notes_unchanged += 1,
                }
            }
        }
        // --- notes without a frontmatter id -----------------------------
        for (rel, content) in &orphan_notes {
            if options.dry_run {
                report.notes_added += 1;
                continue;
            }
            let outcome = self.import_markdown(Some(rel), content)?;
            match outcome.status {
                ImportStatus::Created => report.notes_added += 1,
                ImportStatus::Updated => report.notes_updated += 1,
                ImportStatus::Noop => report.notes_unchanged += 1,
            }
        }

        // --- boards / attachments ---------------------------------------
        let copy_file = |rel: &str, data: &[u8], imported: &mut usize, unchanged: &mut usize, conflicted: &mut usize, warnings: &mut Vec<String>| -> Result<()> {
            let target = self.root().join(rel);
            if target.exists() {
                let existing = std::fs::read(&target)?;
                if existing == data {
                    *unchanged += 1;
                } else {
                    *conflicted += 1;
                    let hash = sha256_hex(data);
                    let suffix = format!("imported-{}", &hash[..8]);
                    let alt = PathBuf::from(format!("{}.{}", target.display(), suffix));
                    if !options.dry_run && !alt.exists() {
                        if let Some(parent) = alt.parent() {
                            std::fs::create_dir_all(parent)?;
                        }
                        write_atomic(&alt, data)?;
                    }
                    warnings.push(format!(
                        "{rel} differs from the local copy; kept both (imported as {})",
                        alt.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
                    ));
                }
            } else {
                *imported += 1;
                if !options.dry_run {
                    if let Some(parent) = target.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    write_atomic(&target, data)?;
                }
            }
            Ok(())
        };
        for (p, data) in &files {
            if p.starts_with("boards/") {
                copy_file(
                    p,
                    data,
                    &mut report.boards_imported,
                    &mut report.boards_unchanged,
                    &mut report.boards_conflicted,
                    &mut report.warnings,
                )?;
            } else if p.starts_with("attachments/") {
                copy_file(
                    p,
                    data,
                    &mut report.metadata_imported,
                    &mut report.metadata_unchanged,
                    &mut report.metadata_conflicted,
                    &mut report.warnings,
                )?;
            }
        }

        // --- metadata sidecars ------------------------------------------
        for (p, data) in &files {
            if !p.starts_with(".aswattha/") {
                if !(p.starts_with("notes/") || p.starts_with("boards/") || p.starts_with("attachments/")) {
                    report.dropped.push(format!("{p} (unknown location)"));
                }
                continue;
            }
            if p.starts_with(".aswattha/store/")
                || p == ".aswattha/tombstones.json"
                || p == ".aswattha/vault.json"
            {
                continue;
            }
            if is_excluded_meta(p) {
                report.dropped.push(format!("{p} (local/secret metadata)"));
                continue;
            }
            let target = self.root().join(p);
            if target.exists() {
                let existing = std::fs::read(&target)?;
                if existing == *data {
                    report.metadata_unchanged += 1;
                } else {
                    report.metadata_conflicted += 1;
                    let hash = sha256_hex(data);
                    let alt = PathBuf::from(format!("{}.imported-{}", target.display(), &hash[..8]));
                    if !options.dry_run && !alt.exists() {
                        if let Some(parent) = alt.parent() {
                            std::fs::create_dir_all(parent)?;
                        }
                        write_atomic(&alt, data)?;
                    }
                    report.warnings.push(format!(
                        "{p} differs from the local copy; kept both"
                    ));
                }
            } else {
                report.metadata_imported += 1;
                if !options.dry_run {
                    if let Some(parent) = target.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    write_atomic(&target, data)?;
                }
            }
        }
        // --- tombstones --------------------------------------------------
        if !options.dry_run && report.tombstones_imported > 0 {
            let path_t = tombstones_path(self.root());
            if let Some(parent) = path_t.parent() {
                std::fs::create_dir_all(parent)?;
            }
            write_atomic(
                &path_t,
                serde_json::to_string_pretty(&merged_tombstones)?.as_bytes(),
            )?;
        }

        // --- rebuild derived state --------------------------------------
        if !options.dry_run {
            self.rebuild_index()?;
            self.ensure_bonds()?;
        }
        Ok(report)
    }

    /// Inspect a bundle without importing: manifest summary + validation.
    pub fn inspect_bundle(path: impl AsRef<Path>) -> Result<BundleManifest> {
        let bytes = std::fs::read(path.as_ref())?;
        let mut files = read_tar(&bytes)?;
        let manifest_raw = files.remove(MANIFEST_PATH).ok_or_else(|| {
            AswatthaError::InvalidArgument(format!(
                "not an Aswattha vault bundle: missing {MANIFEST_PATH}"
            ))
        })?;
        let manifest_value: JsonValue = serde_json::from_slice(&manifest_raw).map_err(|e| {
            AswatthaError::InvalidArgument(format!("invalid bundle manifest: {e}"))
        })?;
        let (manifest, _) = validate_and_upgrade(&files, manifest_value)?;
        Ok(manifest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tar_round_trips_files_including_long_paths() {
        let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        files.insert("manifest.json".into(), b"{}".to_vec());
        files.insert("notes/hello.md".into(), b"# Hello\n".to_vec());
        let long = format!("notes/{}/deep.md", "a".repeat(80));
        files.insert(long.clone(), vec![b'x'; 700]);
        let tar = write_tar(&files).unwrap();
        let back = read_tar(&tar).unwrap();
        assert_eq!(back, files);
    }

    #[test]
    fn detects_newer_major_and_upgrades_v0() {
        let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        files.insert("notes/a.md".into(), b"---\nid: X\ntitle: A\n---\nHi\n".to_vec());
        let newer = json!({"format": "aswattha-vault/2", "format_version": {"major": 2, "minor": 0}});
        let err = validate_and_upgrade(&files, newer).unwrap_err();
        assert!(err.to_string().contains("newer than supported"));
        let v0 = json!({"version": 0, "format": "aswattha-vault/0", "created_at": "2026-01-01T00:00:00Z"});
        let (manifest, migrated) = validate_and_upgrade(&files, v0).unwrap();
        assert_eq!(manifest.format, "aswattha-vault/1");
        assert_eq!(manifest.format_version.major, 1);
        assert_eq!(migrated.as_deref(), Some("aswattha-vault/0"));
        assert_eq!(manifest.counts.notes, 1);
        assert!(manifest.checksums.contains_key("notes/a.md"));
    }
}
