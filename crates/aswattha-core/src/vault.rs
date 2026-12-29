//! The vault: the high-level API over note documents, the Markdown projector,
//! the derived index, and the capture/history rules.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use crate::diff::{align_blocks, BlockAlign, DiffResult};
use crate::doc::NoteDoc;
use crate::error::{AswatthaError, Result};
use crate::frontmatter::{parse_note_file, ParsedFrontmatter};
use crate::graph;
use crate::history::{self, KEEP_AUTO_MOMENTS, QUIET_RETENTION_MS};
use crate::index::{Index, IndexedLink, IndexedNote, INDEX_SCHEMA};
use crate::markdown::{
    char_to_byte, extract_frontmatter_relations, extract_wikilinks, first_heading, is_single_block,
    parse_blocks, slugify,
};
use crate::model::*;
use crate::projector::{self, write_atomic};
use crate::store::*;
use crate::ulid::{format_rfc3339, new_prefixed, now_ms, ulid};

/// Options for opening or initialising a vault.
#[derive(Debug, Clone)]
pub struct VaultOptions {
    /// Override the derived-state directory (defaults to the per-vault state
    /// dir under `~/.local/state/aswattha/`).
    pub state_dir: Option<PathBuf>,
    /// Reconcile Markdown files with documents on open (default true).
    pub auto_reconcile: bool,
}

impl Default for VaultOptions {
    fn default() -> Self {
        Self {
            state_dir: None,
            auto_reconcile: true,
        }
    }
}

/// A note vault.
pub struct Vault {
    root: PathBuf,
    config: VaultConfig,
    state_dir: PathBuf,
    index: Index,
    pending_events: Vec<SyncEvent>,
}

impl std::fmt::Debug for Vault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Vault")
            .field("root", &self.root)
            .field("name", &self.config.name)
            .finish()
    }
}

struct ApplyStats {
    added: usize,
    updated: usize,
    removed: usize,
    moments_added: usize,
}

impl Vault {
    // ----- lifecycle ----------------------------------------------------

    /// Initialise a new vault at `path`.
    pub fn init(path: impl AsRef<Path>, name: Option<&str>) -> Result<Self> {
        Self::init_with_options(path, name, VaultOptions::default())
    }

    pub fn init_with_options(
        path: impl AsRef<Path>,
        name: Option<&str>,
        options: VaultOptions,
    ) -> Result<Self> {
        let root = path.as_ref().to_path_buf();
        if config_path(&root).exists() {
            return Err(AswatthaError::AlreadyInitialized(root));
        }
        std::fs::create_dir_all(meta_dir(&root))?;
        std::fs::create_dir_all(store_dir(&root))?;
        std::fs::create_dir_all(notes_dir(&root))?;
        let created_at = now_ms();
        let name = name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| root.file_name().map(|n| n.to_string_lossy().to_string()))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "aswattha".to_string());
        let config = VaultConfig {
            schema: VAULT_SCHEMA,
            vault_id: ulid(),
            name,
            created_at,
            settings: VaultSettings::default(),
        };
        write_atomic(
            &config_path(&root),
            serde_json::to_string_pretty(&config)?.as_bytes(),
        )?;
        let tombstones: BTreeMap<String, Tombstone> = BTreeMap::new();
        write_atomic(
            &tombstones_path(&root),
            serde_json::to_string_pretty(&tombstones)?.as_bytes(),
        )?;
        let state_dir = options
            .state_dir
            .unwrap_or_else(|| default_state_dir(&config.vault_id));
        let mut index = Index::open(&state_dir.join("index.sqlite"))?;
        index.reset()?;
        index.set_meta("vault_id", &config.vault_id)?;
        index.set_meta("schema_version", INDEX_SCHEMA)?;
        Ok(Vault {
            root,
            config,
            state_dir,
            index,
            pending_events: Vec::new(),
        })
    }

    /// Open an existing vault and reconcile its files with its documents.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        Self::open_with_options(path, VaultOptions::default())
    }

    pub fn open_with_options(path: impl AsRef<Path>, options: VaultOptions) -> Result<Self> {
        let root = path.as_ref().to_path_buf();
        let cfg_path = config_path(&root);
        if !cfg_path.exists() {
            return Err(AswatthaError::NotInitialized(root));
        }
        let config: VaultConfig = serde_json::from_str(&std::fs::read_to_string(&cfg_path)?)?;
        if config.schema > VAULT_SCHEMA {
            return Err(AswatthaError::Other(format!(
                "vault schema {} is newer than supported {}",
                config.schema, VAULT_SCHEMA
            )));
        }
        let state_dir = options
            .state_dir
            .unwrap_or_else(|| default_state_dir(&config.vault_id));
        let index = Index::open(&state_dir.join("index.sqlite"))?;
        let mut vault = Vault {
            root,
            config,
            state_dir,
            index,
            pending_events: Vec::new(),
        };
        let index_ok = vault.index.get_meta("vault_id")?.as_deref()
            == Some(vault.config.vault_id.as_str())
            && vault.index.get_meta("schema_version")?.as_deref() == Some(INDEX_SCHEMA);
        let mut rebuilt = None;
        if !index_ok {
            rebuilt = Some(vault.rebuild_index()?);
        } else {
            let docs = vault.all_doc_ids()?;
            let tombstones = vault.load_tombstones()?;
            let live = docs
                .iter()
                .filter(|id| !tombstones.contains_key(*id))
                .count();
            if live != vault.index.note_count()? {
                rebuilt = Some(vault.rebuild_index()?);
            }
        }
        if let Some(notes) = rebuilt {
            vault.pending_events.push(SyncEvent::IndexRebuilt { notes });
        }
        if options.auto_reconcile {
            let events = vault.reconcile()?;
            vault.pending_events.extend(events);
        }
        Ok(vault)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn state_dir(&self) -> &Path {
        &self.state_dir
    }

    pub fn index_path(&self) -> PathBuf {
        self.state_dir.join("index.sqlite")
    }

    pub fn config(&self) -> &VaultConfig {
        &self.config
    }

    pub fn name(&self) -> &str {
        &self.config.name
    }

    pub fn pending_events(&self) -> &[SyncEvent] {
        &self.pending_events
    }

    pub fn take_events(&mut self) -> Vec<SyncEvent> {
        std::mem::take(&mut self.pending_events)
    }

    pub fn set_history_pruning(&mut self, policy: PruningPolicy) -> Result<()> {
        self.config.settings.history_pruning = policy;
        self.save_config()
    }

    fn save_config(&self) -> Result<()> {
        write_atomic(
            &config_path(&self.root),
            serde_json::to_string_pretty(&self.config)?.as_bytes(),
        )?;
        Ok(())
    }

    // ----- store helpers ------------------------------------------------

    fn load_tombstones(&self) -> Result<BTreeMap<String, Tombstone>> {
        let p = tombstones_path(&self.root);
        if !p.exists() {
            return Ok(BTreeMap::new());
        }
        Ok(serde_json::from_str(&std::fs::read_to_string(p)?)?)
    }

    fn save_tombstones(&self, tombstones: &BTreeMap<String, Tombstone>) -> Result<()> {
        write_atomic(
            &tombstones_path(&self.root),
            serde_json::to_string_pretty(tombstones)?.as_bytes(),
        )?;
        Ok(())
    }

    pub fn all_doc_ids(&self) -> Result<Vec<String>> {
        let dir = store_dir(&self.root);
        let mut ids = Vec::new();
        if !dir.exists() {
            return Ok(ids);
        }
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(id) = note_id_from_filename(&name) {
                ids.push(id);
            }
        }
        ids.sort();
        Ok(ids)
    }

    fn doc_exists(&self, note_id: &str) -> Result<bool> {
        Ok(doc_path(&self.root, note_id).exists())
    }

    pub fn load_doc(&self, note_id: &str) -> Result<NoteDoc> {
        let p = doc_path(&self.root, note_id);
        if !p.exists() {
            return Err(AswatthaError::NoteNotFound(note_id.to_string()));
        }
        let bytes = std::fs::read(&p)?;
        NoteDoc::from_bytes(&bytes)
    }

    fn save_doc(&self, doc: &NoteDoc) -> Result<()> {
        let bytes = doc.to_bytes()?;
        write_atomic(&doc_path(&self.root, doc.id()), &bytes)?;
        Ok(())
    }

    fn project_doc_checked(&self, doc: &NoteDoc) -> Result<bool> {
        projector::project_doc(&self.root, doc)
    }

    fn index_doc(&mut self, doc: &NoteDoc) -> Result<()> {
        let note = indexed_note_from_doc(doc)?;
        self.index.upsert_note(&note)?;
        Ok(())
    }

    fn ensure_indexed(&mut self, doc: &NoteDoc) -> Result<()> {
        let note = indexed_note_from_doc(doc)?;
        match self.index.get_stamp(&note.id)? {
            Some((hash, path)) if hash == note.content_hash && path == note.path => Ok(()),
            _ => self.index.upsert_note(&note),
        }
    }

    // ----- lookup / listing ---------------------------------------------

    pub fn list_notes(&mut self) -> Result<Vec<NoteSummary>> {
        let tombstones = self.load_tombstones()?;
        let ids = self.all_doc_ids()?;
        let mut out = Vec::new();
        for id in ids {
            if tombstones.contains_key(&id) {
                continue;
            }
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let meta = doc.meta()?;
            out.push(NoteSummary::from_meta(&meta, doc.order().len()));
        }
        out.sort_by(|a, b| {
            b.updated_ms
                .cmp(&a.updated_ms)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }

    /// Resolve a note by id, path, title, alias, slug, or unique id prefix.
    pub fn resolve_note(&mut self, query: &str) -> Result<NoteSummary> {
        let q = query.trim();
        if q.is_empty() {
            return Err(AswatthaError::InvalidArgument("empty note query".into()));
        }
        let notes = self.list_notes()?;
        if let Some(n) = notes.iter().find(|n| n.id == q) {
            return Ok(n.clone());
        }
        let norm_q = q.replace('\\', "/");
        let candidates = [
            norm_q.clone(),
            format!("{norm_q}.md"),
            format!("notes/{norm_q}"),
            format!("notes/{norm_q}.md"),
        ];
        if let Some(n) = notes.iter().find(|n| candidates.contains(&n.path)) {
            return Ok(n.clone());
        }
        let ql = q.to_lowercase();
        let mut matches: Vec<&NoteSummary> = notes
            .iter()
            .filter(|n| n.title.trim().to_lowercase() == ql)
            .collect();
        if matches.is_empty() {
            matches = notes
                .iter()
                .filter(|n| n.aliases.iter().any(|a| a.trim().to_lowercase() == ql))
                .collect();
        }
        if matches.is_empty() {
            let qs = slugify(q);
            matches = notes
                .iter()
                .filter(|n| {
                    slugify(&n.title) == qs
                        || n.path.rsplit('/').next().map(|f| f.trim_end_matches(".md"))
                            == Some(qs.as_str())
                })
                .collect();
        }
        if matches.is_empty() && q.chars().count() >= 4 {
            matches = notes
                .iter()
                .filter(|n| n.id.starts_with(q) || n.id.to_lowercase().starts_with(&ql))
                .collect();
        }
        if matches.is_empty() {
            return Err(AswatthaError::NoteNotFound(query.to_string()));
        }
        let mut sorted = matches;
        sorted.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(sorted[0].clone())
    }

    pub fn resolve_note_id(&mut self, query: &str) -> Result<String> {
        Ok(self.resolve_note(query)?.id)
    }

    // ----- note creation / editing --------------------------------------

    fn unique_note_path(&self, slug: &str) -> Result<String> {
        let base = slug.trim_matches('-');
        let base = if base.is_empty() { "note" } else { base };
        for n in 1..10_000 {
            let name = if n == 1 {
                base.to_string()
            } else {
                format!("{base}-{n}")
            };
            let rel = format!("notes/{name}.md");
            if !self.root.join(&rel).exists() && !self.index.path_in_use(&rel)? {
                return Ok(rel);
            }
        }
        Err(AswatthaError::Other(
            "could not allocate a unique note path".into(),
        ))
    }

    pub fn create_note(&mut self, new: NewNote) -> Result<NoteSummary> {
        let now = now_ms();
        let title = new.title.trim().to_string();
        let title = if title.is_empty() {
            "Untitled".to_string()
        } else {
            title
        };
        let rel = match &new.path {
            Some(p) => normalize_note_path(p)?,
            None => self.unique_note_path(&slugify(&title))?,
        };
        if self.root.join(&rel).exists() || self.index.path_in_use(&rel)? {
            return Err(AswatthaError::InvalidArgument(format!(
                "note path already in use: {rel}"
            )));
        }
        let id = ulid();
        let meta = NoteMeta {
            id,
            title,
            note_type: new.note_type,
            tags: new.tags,
            aliases: new.aliases,
            created: format_rfc3339(now),
            updated: format_rfc3339(now),
            created_ms: now,
            updated_ms: now,
            extra: new.extra,
            path: rel,
        };
        let doc = NoteDoc::new(&meta)?;
        let blocks = parse_blocks(&new.body);
        self.apply_body_import(&doc, &blocks, now, "initial")?;
        if doc.note_moments().is_empty() {
            history::capture_note_moment(&doc, MomentKind::Auto, Some("initial"), now)?;
        }
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        let meta = doc.meta()?;
        Ok(NoteSummary::from_meta(&meta, doc.order().len()))
    }

    /// Replace a note's body with Markdown, preserving block identity for
    /// unchanged and in-place-edited blocks (same alignment as file import).
    pub fn set_body(&mut self, note_query: &str, body: &str) -> Result<ImportOutcome> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let blocks = parse_blocks(body);
        let now = now_ms();
        let stats = self.apply_body_import(&doc, &blocks, now, "edited")?;
        let meta = doc.meta()?;
        if stats.added == 0 && stats.updated == 0 && stats.removed == 0 {
            return Ok(ImportOutcome {
                note_id: id,
                path: meta.path,
                title: meta.title,
                status: ImportStatus::Noop,
                blocks_added: 0,
                blocks_updated: 0,
                blocks_removed: 0,
                moments_added: 0,
            });
        }
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(ImportOutcome {
            note_id: id,
            path: meta.path,
            title: meta.title,
            status: ImportStatus::Updated,
            blocks_added: stats.added,
            blocks_updated: stats.updated,
            blocks_removed: stats.removed,
            moments_added: stats.moments_added,
        })
    }

    /// Rename a note's title. The old title is kept as an alias so existing
    /// wiki-links keep resolving; the file path and note id are unchanged.
    pub fn rename_note(&mut self, note_query: &str, new_title: &str) -> Result<NoteSummary> {
        let new_title = new_title.trim();
        if new_title.is_empty() {
            return Err(AswatthaError::InvalidArgument(
                "title cannot be empty".into(),
            ));
        }
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let mut meta = doc.meta()?;
        let old_title = meta.title.clone();
        if old_title == new_title {
            return Ok(NoteSummary::from_meta(&meta, doc.order().len()));
        }
        meta.title = new_title.to_string();
        if !old_title.trim().is_empty() && !meta.aliases.iter().any(|a| a == &old_title) {
            meta.aliases.push(old_title);
        }
        let now = now_ms();
        meta.updated = format_rfc3339(now);
        meta.updated_ms = now;
        doc.write_meta(&meta)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(NoteSummary::from_meta(&meta, doc.order().len()))
    }

    /// Move a note to a new vault-relative path, keeping its id and links.
    pub fn move_note(&mut self, note_query: &str, new_path: &str) -> Result<NoteSummary> {
        let rel = normalize_note_path(new_path)?;
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let mut meta = doc.meta()?;
        if rel == meta.path {
            return Ok(NoteSummary::from_meta(&meta, doc.order().len()));
        }
        if self.index.path_in_use(&rel)? {
            return Err(AswatthaError::InvalidArgument(format!(
                "note path already in use: {rel}"
            )));
        }
        if self.root.join(&rel).exists() {
            return Err(AswatthaError::InvalidArgument(format!(
                "file already exists at {rel}"
            )));
        }
        let old_path = meta.path.clone();
        meta.path = rel.clone();
        let now = now_ms();
        meta.updated = format_rfc3339(now);
        meta.updated_ms = now;
        doc.write_meta(&meta)?;
        doc.commit();
        self.save_doc(&doc)?;
        let old_md = self.root.join(&old_path);
        if old_md.exists() {
            std::fs::remove_file(old_md)?;
        }
        let old_sidecar = self.root.join(format!("{}.json", old_path));
        if old_sidecar.exists() {
            std::fs::remove_file(old_sidecar)?;
        }
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(NoteSummary::from_meta(&meta, doc.order().len()))
    }

    pub fn edit_block(
        &mut self,
        note_query: &str,
        block_query: &str,
        new_text: &str,
    ) -> Result<BlockView> {
        if !is_single_block(new_text) {
            return Err(AswatthaError::InvalidBlockText(
                "block text must be a single non-empty block (no blank lines outside code fences)"
                    .into(),
            ));
        }
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let take_id = history::chosen_take(&blocks, &choices, &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let current = doc.take_text(&take_id).unwrap_or_default();
        if current == new_text {
            return self.block_view_for(&doc, &block_id);
        }
        let now = now_ms();
        doc.set_take_text(&take_id, new_text)?;
        if let Some(mut meta) = blocks.get(&block_id).cloned() {
            meta.updated_at = now;
            if let Some(t) = meta.take_mut(&take_id) {
                t.updated_at = now;
            }
            doc.put_block_meta(&meta)?;
        }
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }

    pub fn read_note(&mut self, note_query: &str) -> Result<NoteView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let meta = doc.meta()?;
        let order = doc.order();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let moments = doc.moments();
        let mut views = Vec::with_capacity(order.len());
        for (position, block_id) in order.iter().enumerate() {
            if let Some(v) = build_block_view(&doc, block_id, position, &blocks, &choices, &moments)
            {
                views.push(v);
            }
        }
        let summary = NoteSummary::from_meta(&meta, views.len());
        Ok(NoteView {
            note: summary,
            blocks: views,
            edges: doc.edges(),
        })
    }

    fn block_view_for(&self, doc: &NoteDoc, block_id: &str) -> Result<BlockView> {
        let order = doc.order();
        let position = order
            .iter()
            .position(|b| b == block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_id.to_string()))?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let moments = doc.moments();
        build_block_view(doc, block_id, position, &blocks, &choices, &moments)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_id.to_string()))
    }

    // ----- import / projection / rescan ---------------------------------

    pub fn import_file(&mut self, source: &Path) -> Result<ImportOutcome> {
        let content = std::fs::read_to_string(source)?;
        let (parsed, _) = parse_note_file(&content)?;
        let parsed = parsed.unwrap_or_default();
        let existing_id = parsed
            .id
            .clone()
            .filter(|s| !s.trim().is_empty())
            .filter(|id| self.doc_exists(id).unwrap_or(false));
        let rel = if let Some(id) = existing_id {
            self.load_doc(&id)?.meta()?.path
        } else {
            let stem = source
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let base = parsed
                .title
                .clone()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or(stem);
            self.unique_note_path(&slugify(&base))?
        };
        self.import_markdown(Some(&rel), &content)
    }

    pub fn import_markdown(
        &mut self,
        rel_path: Option<&str>,
        content: &str,
    ) -> Result<ImportOutcome> {
        let now = now_ms();
        let (parsed, body) = parse_note_file(content)?;
        let existing_id = parsed
            .as_ref()
            .and_then(|p| p.id.clone())
            .filter(|s| !s.trim().is_empty());
        let blocks = parse_blocks(&body);

        if let Some(id) = existing_id.clone() {
            if self.doc_exists(&id)? {
                let doc = self.load_doc(&id)?;
                let meta = doc.meta()?;
                let target_rel = match rel_path {
                    Some(p) => normalize_note_path(p)?,
                    None => meta.path.clone(),
                };
                if target_rel != meta.path && self.index.path_in_use(&target_rel)? {
                    return Err(AswatthaError::InvalidArgument(format!(
                        "note path already in use: {target_rel}"
                    )));
                }
                if target_rel == meta.path && projector::render_note(&doc)? == content {
                    return Ok(ImportOutcome {
                        note_id: id,
                        path: meta.path,
                        title: meta.title,
                        status: ImportStatus::Noop,
                        blocks_added: 0,
                        blocks_updated: 0,
                        blocks_removed: 0,
                        moments_added: 0,
                    });
                }
                return self.import_into_doc(&doc, parsed.as_ref(), &blocks, &target_rel, now);
            }
        }

        // New note.
        let title = derive_title(parsed.as_ref(), &body, "Untitled");
        let id = existing_id.unwrap_or_else(ulid);
        let rel = match rel_path {
            Some(p) => normalize_note_path(p)?,
            None => self.unique_note_path(&slugify(&title))?,
        };
        if self.index.path_in_use(&rel)? {
            return Err(AswatthaError::InvalidArgument(format!(
                "note path already in use: {rel}"
            )));
        }
        let created_raw = parsed
            .as_ref()
            .and_then(|p| p.created.clone())
            .filter(|s| !s.trim().is_empty());
        let created_ms = parse_rfc3339_ms(created_raw.as_deref()).unwrap_or(now);
        let meta = NoteMeta {
            id,
            title,
            note_type: parsed.as_ref().and_then(|p| p.note_type.clone()),
            tags: parsed.as_ref().map(|p| p.tags.clone()).unwrap_or_default(),
            aliases: parsed
                .as_ref()
                .map(|p| p.aliases.clone())
                .unwrap_or_default(),
            created: created_raw.unwrap_or_else(|| format_rfc3339(created_ms)),
            updated: format_rfc3339(now),
            created_ms,
            updated_ms: now,
            extra: parsed.as_ref().map(|p| p.extra.clone()).unwrap_or_default(),
            path: rel.clone(),
        };
        let doc = NoteDoc::new(&meta)?;
        let stats = self.apply_body_import(&doc, &blocks, now, "imported")?;
        if doc.note_moments().is_empty() {
            history::capture_note_moment(&doc, MomentKind::Auto, Some("initial"), now)?;
        }
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(ImportOutcome {
            note_id: meta.id,
            path: rel,
            title: meta.title,
            status: ImportStatus::Created,
            blocks_added: stats.added,
            blocks_updated: stats.updated,
            blocks_removed: stats.removed,
            moments_added: stats.moments_added,
        })
    }

    fn import_into_doc(
        &mut self,
        doc: &NoteDoc,
        parsed: Option<&ParsedFrontmatter>,
        blocks: &[String],
        rel_path: &str,
        now: i64,
    ) -> Result<ImportOutcome> {
        let mut meta = doc.meta()?;
        let old_path = meta.path.clone();
        if let Some(p) = parsed {
            if let Some(title) = p.title.clone().filter(|t| !t.trim().is_empty()) {
                meta.title = title;
            }
            meta.note_type = p.note_type.clone();
            meta.tags = p.tags.clone();
            meta.aliases = p.aliases.clone();
            meta.extra = p.extra.clone();
            if let Some(created) = p.created.clone().filter(|s| !s.trim().is_empty()) {
                if let Some(ms) = parse_rfc3339_ms(Some(&created)) {
                    meta.created_ms = ms;
                }
                meta.created = created;
            }
        }
        meta.path = rel_path.to_string();
        meta.updated = format_rfc3339(now);
        meta.updated_ms = now;

        let stats = self.apply_body_import(doc, blocks, now, "imported")?;
        doc.write_meta(&meta)?;
        doc.commit();
        self.save_doc(doc)?;
        self.project_doc_checked(doc)?;
        if old_path != rel_path {
            let old_sidecar = self.root.join(format!("{}.json", old_path));
            if old_sidecar.exists() {
                let _ = std::fs::remove_file(old_sidecar);
            }
        }
        self.index_doc(doc)?;
        Ok(ImportOutcome {
            note_id: meta.id,
            path: meta.path,
            title: meta.title,
            status: ImportStatus::Updated,
            blocks_added: stats.added,
            blocks_updated: stats.updated,
            blocks_removed: stats.removed,
            moments_added: stats.moments_added,
        })
    }

    fn apply_body_import(
        &self,
        doc: &NoteDoc,
        new_blocks: &[String],
        now: i64,
        label: &str,
    ) -> Result<ApplyStats> {
        let old_order = doc.order();
        let blocks_meta = doc.blocks();
        let choices = doc.choices();
        let old_texts: Vec<String> = old_order
            .iter()
            .map(|bid| {
                history::chosen_take(&blocks_meta, &choices, bid)
                    .and_then(|t| doc.take_text(&t))
                    .unwrap_or_default()
            })
            .collect();
        let align = align_blocks(&old_texts, new_blocks);
        let mut new_order: Vec<String> = Vec::with_capacity(new_blocks.len());
        let mut stats = ApplyStats {
            added: 0,
            updated: 0,
            removed: 0,
            moments_added: 0,
        };
        for a in align {
            match a {
                BlockAlign::Keep { old, .. } => {
                    new_order.push(old_order[old].clone());
                }
                BlockAlign::Replace { old, new } => {
                    let block_id = old_order[old].clone();
                    let take_id =
                        history::chosen_take(&blocks_meta, &choices, &block_id).unwrap_or_default();
                    let text = &new_blocks[new];
                    if doc.take_text(&take_id).as_deref() != Some(text.as_str()) {
                        doc.set_take_text(&take_id, text)?;
                        if let Some(mut meta) = blocks_meta.get(&block_id).cloned() {
                            meta.updated_at = now;
                            if let Some(t) = meta.take_mut(&take_id) {
                                t.updated_at = now;
                            }
                            doc.put_block_meta(&meta)?;
                        }
                        history::append_take_moment(
                            doc,
                            &block_id,
                            &take_id,
                            text,
                            MomentKind::Auto,
                            Some(label),
                            now,
                        )?;
                        stats.updated += 1;
                        stats.moments_added += 1;
                    }
                    new_order.push(block_id);
                }
                BlockAlign::Delete { old } => {
                    let block_id = old_order[old].clone();
                    doc.clear_choice(&block_id)?;
                    stats.removed += 1;
                }
                BlockAlign::Insert { new } => {
                    let text = &new_blocks[new];
                    let (meta, take) = doc.create_block(text, now)?;
                    history::append_take_moment(
                        doc,
                        &meta.id,
                        &take.id,
                        text,
                        MomentKind::Auto,
                        Some(label),
                        now,
                    )?;
                    new_order.push(meta.id);
                    stats.added += 1;
                    stats.moments_added += 1;
                }
            }
        }
        if new_order != old_order {
            doc.set_order(&new_order)?;
        }
        if stats.added > 0 || stats.removed > 0 {
            history::capture_note_moment(doc, MomentKind::Auto, Some(label), now)?;
        }
        Ok(stats)
    }

    /// Reconcile Markdown files on disk with the vault documents and index.
    /// Returns the events produced; external deletions are restored from the
    /// document, external edits are imported with block identity preserved.
    pub fn rescan(&mut self) -> Result<Vec<SyncEvent>> {
        let events = self.reconcile()?;
        self.pending_events.extend(events.clone());
        Ok(events)
    }

    fn reconcile(&mut self) -> Result<Vec<SyncEvent>> {
        let mut events = Vec::new();
        let tombstones = self.load_tombstones()?;
        let doc_ids = self.all_doc_ids()?;
        let mut doc_metas: HashMap<String, NoteMeta> = HashMap::new();
        for id in &doc_ids {
            if tombstones.contains_key(id) {
                let _ = std::fs::remove_file(doc_path(&self.root, id));
                continue;
            }
            match self.load_doc(id).and_then(|doc| doc.meta()) {
                Ok(meta) => {
                    doc_metas.insert(id.clone(), meta);
                }
                Err(e) => events.push(SyncEvent::Error {
                    path: format!(".aswattha/store/{}", doc_filename(id)),
                    message: e.to_string(),
                }),
            }
        }
        let mut doc_by_path: HashMap<String, String> = HashMap::new();
        for (id, meta) in &doc_metas {
            if !meta.path.is_empty() {
                doc_by_path.insert(meta.path.clone(), id.clone());
            }
        }

        struct FileInfo {
            rel: String,
            content: String,
            parsed: Option<ParsedFrontmatter>,
            body: String,
            id: Option<String>,
        }

        let mut rel_paths = Vec::new();
        collect_markdown_files(&notes_dir(&self.root), "notes", &mut rel_paths)?;
        rel_paths.sort();

        let mut files: Vec<FileInfo> = Vec::new();
        let mut seen_ids: HashMap<String, String> = HashMap::new();
        let mut present_paths: HashSet<String> = HashSet::new();
        for rel in rel_paths {
            let abs = self.root.join(&rel);
            let content = match std::fs::read_to_string(&abs) {
                Ok(c) => c,
                Err(e) => {
                    events.push(SyncEvent::Error {
                        path: rel,
                        message: e.to_string(),
                    });
                    continue;
                }
            };
            let (parsed, body) = match parse_note_file(&content) {
                Ok(x) => x,
                Err(e) => {
                    events.push(SyncEvent::Error {
                        path: rel,
                        message: e.to_string(),
                    });
                    continue;
                }
            };
            let id = parsed
                .as_ref()
                .and_then(|p| p.id.clone())
                .filter(|s| !s.trim().is_empty());
            if let Some(ref id) = id {
                if tombstones.contains_key(id) {
                    let _ = projector::remove_projection(&self.root, &rel);
                    events.push(SyncEvent::TombstoneEnforced {
                        note_id: id.clone(),
                        path: rel,
                    });
                    continue;
                }
                if let Some(kept) = seen_ids.get(id) {
                    events.push(SyncEvent::DuplicateId {
                        note_id: id.clone(),
                        path: rel,
                        kept: kept.clone(),
                    });
                    continue;
                }
                seen_ids.insert(id.clone(), rel.clone());
            }
            present_paths.insert(rel.clone());
            files.push(FileInfo {
                rel,
                content,
                parsed,
                body,
                id,
            });
        }

        let mut handled_ids: HashSet<String> = HashSet::new();
        for f in files {
            let now = now_ms();
            let existing_id = match &f.id {
                Some(id) if doc_metas.contains_key(id) => Some(id.clone()),
                Some(_) => None,
                None => doc_by_path.get(&f.rel).cloned(),
            };
            match existing_id {
                Some(id) => {
                    handled_ids.insert(id.clone());
                    let doc = match self.load_doc(&id) {
                        Ok(d) => d,
                        Err(e) => {
                            events.push(SyncEvent::Error {
                                path: f.rel,
                                message: e.to_string(),
                            });
                            continue;
                        }
                    };
                    let old_path = doc.meta()?.path;
                    let rendered = projector::render_note(&doc)?;
                    let path_changed = old_path != f.rel;
                    if f.content == rendered && !path_changed {
                        self.project_doc_checked(&doc)?;
                        self.ensure_indexed(&doc)?;
                    } else if f.content == rendered && path_changed {
                        let mut meta = doc.meta()?;
                        meta.path = f.rel.clone();
                        doc.write_meta(&meta)?;
                        doc.commit();
                        self.save_doc(&doc)?;
                        let old_sidecar = self.root.join(format!("{}.json", old_path));
                        if old_sidecar.exists() {
                            let _ = std::fs::remove_file(old_sidecar);
                        }
                        self.project_doc_checked(&doc)?;
                        self.index_doc(&doc)?;
                        events.push(SyncEvent::Moved {
                            note_id: id,
                            from: old_path,
                            to: f.rel,
                        });
                    } else {
                        let blocks = parse_blocks(&f.body);
                        let outcome =
                            self.import_into_doc(&doc, f.parsed.as_ref(), &blocks, &f.rel, now)?;
                        if path_changed {
                            events.push(SyncEvent::Moved {
                                note_id: id.clone(),
                                from: old_path,
                                to: f.rel.clone(),
                            });
                        }
                        events.push(SyncEvent::Updated {
                            note_id: id,
                            path: f.rel,
                            blocks_changed: outcome.blocks_added
                                + outcome.blocks_updated
                                + outcome.blocks_removed,
                        });
                    }
                }
                None => {
                    let title = derive_title(
                        f.parsed.as_ref(),
                        &f.body,
                        &self
                            .root
                            .join(&f.rel)
                            .file_stem()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_else(|| "Untitled".to_string()),
                    );
                    let id = f.id.clone().unwrap_or_else(ulid);
                    let created_raw = f
                        .parsed
                        .as_ref()
                        .and_then(|p| p.created.clone())
                        .filter(|s| !s.trim().is_empty());
                    let created_ms = parse_rfc3339_ms(created_raw.as_deref()).unwrap_or(now);
                    let meta = NoteMeta {
                        id: id.clone(),
                        title,
                        note_type: f.parsed.as_ref().and_then(|p| p.note_type.clone()),
                        tags: f
                            .parsed
                            .as_ref()
                            .map(|p| p.tags.clone())
                            .unwrap_or_default(),
                        aliases: f
                            .parsed
                            .as_ref()
                            .map(|p| p.aliases.clone())
                            .unwrap_or_default(),
                        created: created_raw.unwrap_or_else(|| format_rfc3339(created_ms)),
                        updated: format_rfc3339(now),
                        created_ms,
                        updated_ms: now,
                        extra: f
                            .parsed
                            .as_ref()
                            .map(|p| p.extra.clone())
                            .unwrap_or_default(),
                        path: f.rel.clone(),
                    };
                    let doc = NoteDoc::new(&meta)?;
                    let blocks = parse_blocks(&f.body);
                    self.apply_body_import(&doc, &blocks, now, "imported")?;
                    if doc.note_moments().is_empty() {
                        history::capture_note_moment(&doc, MomentKind::Auto, Some("initial"), now)?;
                    }
                    doc.commit();
                    self.save_doc(&doc)?;
                    self.project_doc_checked(&doc)?;
                    self.index_doc(&doc)?;
                    handled_ids.insert(id.clone());
                    doc_metas.insert(id.clone(), meta);
                    doc_by_path.insert(f.rel.clone(), id.clone());
                    events.push(SyncEvent::Created {
                        note_id: id,
                        path: f.rel,
                    });
                }
            }
        }

        // Docs with no matching file: restore from the document (external
        // deletion never deletes), or move aside if another note took the path.
        let tombstones = self.load_tombstones()?;
        for id in self.all_doc_ids()? {
            if tombstones.contains_key(&id) || handled_ids.contains(&id) {
                continue;
            }
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let meta = doc.meta()?;
            if present_paths.contains(&meta.path) {
                let new_path = self.unique_note_path(&slugify(&meta.title))?;
                let mut new_meta = meta.clone();
                new_meta.path = new_path.clone();
                doc.write_meta(&new_meta)?;
                doc.commit();
                self.save_doc(&doc)?;
                self.project_doc_checked(&doc)?;
                self.index_doc(&doc)?;
                events.push(SyncEvent::Moved {
                    note_id: id,
                    from: meta.path,
                    to: new_path,
                });
            } else {
                self.project_doc_checked(&doc)?;
                self.index_doc(&doc)?;
                events.push(SyncEvent::RestoredFromDeletion {
                    note_id: id,
                    path: meta.path,
                });
            }
        }
        Ok(events)
    }

    // ----- deletion -----------------------------------------------------

    pub fn delete_note(&mut self, note_query: &str) -> Result<()> {
        let summary = self.resolve_note(note_query)?;
        let id = summary.id;
        let doc = self.load_doc(&id).ok();
        let meta = doc.as_ref().and_then(|d| d.meta().ok());
        let path = meta
            .as_ref()
            .map(|m| m.path.clone())
            .unwrap_or(summary.path);
        let title = meta
            .as_ref()
            .map(|m| m.title.clone())
            .unwrap_or(summary.title);
        let now = now_ms();
        let _ = projector::remove_projection(&self.root, &path);
        let dp = doc_path(&self.root, &id);
        if dp.exists() {
            std::fs::remove_file(dp)?;
        }
        self.index.remove_note(&id)?;
        let mut tombstones = self.load_tombstones()?;
        tombstones.insert(
            id.clone(),
            Tombstone {
                id: id.clone(),
                title,
                path,
                deleted_at: now,
            },
        );
        self.save_tombstones(&tombstones)?;
        Ok(())
    }

    // ----- history ------------------------------------------------------

    pub fn commit(
        &mut self,
        note_query: &str,
        block_query: Option<&str>,
        label: Option<&str>,
        kind: MomentKind,
    ) -> Result<CommitResult> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let now = now_ms();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let order = doc.order();
        let mut moments = Vec::new();
        let mut note_moment = None;
        match block_query {
            Some(bq) => {
                let block_id = resolve_block_id(&doc, bq)?;
                let take_id = history::chosen_take(&blocks, &choices, &block_id)
                    .ok_or_else(|| AswatthaError::BlockNotFound(bq.to_string()))?;
                let text = doc.take_text(&take_id).unwrap_or_default();
                let m = history::append_take_moment(
                    &doc, &block_id, &take_id, &text, kind, label, now,
                )?;
                if let Some(mut meta) = blocks.get(&block_id).cloned() {
                    meta.updated_at = now;
                    if let Some(t) = meta.take_mut(&take_id) {
                        t.updated_at = now;
                    }
                    doc.put_block_meta(&meta)?;
                }
                moments.push(m);
            }
            None => {
                for block_id in &order {
                    let Some(take_id) = history::chosen_take(&blocks, &choices, block_id) else {
                        continue;
                    };
                    if kind == MomentKind::Auto && !history::take_is_dirty(&doc, &take_id) {
                        continue;
                    }
                    let text = doc.take_text(&take_id).unwrap_or_default();
                    let m = history::append_take_moment(
                        &doc, block_id, &take_id, &text, kind, label, now,
                    )?;
                    moments.push(m);
                }
                let nm = history::capture_note_moment(&doc, kind, label, now)?;
                note_moment = Some(nm);
            }
        }
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(CommitResult {
            note_id: id,
            moments,
            note_moment,
        })
    }

    pub fn restore(
        &mut self,
        note_query: &str,
        block_query: &str,
        moment_query: &str,
    ) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let block_meta = blocks
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let moment = resolve_block_moment(&doc, &block_meta, moment_query)?;
        let target_take = moment.take_id.clone();
        if block_meta.take(&target_take).is_none() {
            return Err(AswatthaError::TakeNotFound(target_take));
        }
        let now = now_ms();
        let current = doc.take_text(&target_take).unwrap_or_default();
        if current != moment.text {
            // Save where it is now first: none of its words are lost.
            history::append_take_moment(
                &doc,
                &block_id,
                &target_take,
                &current,
                MomentKind::Auto,
                Some("before restore"),
                now,
            )?;
            doc.set_take_text(&target_take, &moment.text)?;
        }
        doc.set_choice(&block_id, &target_take)?;
        let mut meta = block_meta;
        meta.updated_at = now;
        if let Some(t) = meta.take_mut(&target_take) {
            t.updated_at = now;
        }
        doc.put_block_meta(&meta)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }

    pub fn history(&mut self, note_query: &str, block_query: Option<&str>) -> Result<HistoryView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let order = doc.order();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let moments = doc.moments();
        let filter = match block_query {
            Some(bq) => Some(resolve_block_id(&doc, bq)?),
            None => None,
        };
        let mut block_histories = Vec::new();
        for (position, block_id) in order.iter().enumerate() {
            if let Some(ref f) = filter {
                if f != block_id {
                    continue;
                }
            }
            let Some(meta) = blocks.get(block_id) else {
                continue;
            };
            let chosen = history::chosen_take(&blocks, &choices, block_id)
                .unwrap_or_else(|| meta.default_take.clone());
            let takes = meta
                .takes
                .iter()
                .map(|t| TakeHistory {
                    take_id: t.id.clone(),
                    label: t.label.clone(),
                    chosen: t.id == chosen,
                    moments: moments
                        .iter()
                        .filter(|m| m.take_id == t.id)
                        .cloned()
                        .collect(),
                })
                .collect();
            block_histories.push(BlockHistory {
                block_id: block_id.clone(),
                position,
                chosen_take_id: chosen,
                takes,
            });
        }
        if let Some(f) = filter {
            if block_histories.is_empty() {
                return Err(AswatthaError::BlockNotFound(f));
            }
        }
        Ok(HistoryView {
            note_id: id,
            blocks: block_histories,
            note_moments: doc.note_moments(),
        })
    }

    pub fn compare_moments(
        &mut self,
        note_query: &str,
        block_query: &str,
        from: &str,
        to: &str,
    ) -> Result<DiffResult> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let block_meta = blocks
            .get(&block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let chosen = history::chosen_take(&blocks, &doc.choices(), &block_id).unwrap_or_default();
        let text_for = |q: &str| -> Result<String> {
            if q.eq_ignore_ascii_case("now") {
                Ok(doc.take_text(&chosen).unwrap_or_default())
            } else {
                Ok(resolve_block_moment(&doc, block_meta, q)?.text)
            }
        };
        let old = text_for(from)?;
        let new = text_for(to)?;
        Ok(crate::diff::compare(&old, &new))
    }

    pub fn capture_quiet(&mut self, note_query: &str) -> Result<Vec<Moment>> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let now = now_ms();
        let captured = history::capture_quiet(&doc, now)?;
        if captured.is_empty() {
            return Ok(captured);
        }
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(captured)
    }

    pub fn capture_note_moment(
        &mut self,
        note_query: &str,
        label: Option<&str>,
        kind: MomentKind,
    ) -> Result<NoteMoment> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let now = now_ms();
        let nm = history::capture_note_moment(&doc, kind, label, now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(nm)
    }

    pub fn note_at(&mut self, note_query: &str, note_moment_query: &str) -> Result<NoteAtView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let nm = find_note_moment(&doc, note_moment_query)?;
        let moments: HashMap<String, Moment> = doc
            .moments()
            .into_iter()
            .map(|m| (m.id.clone(), m))
            .collect();
        let blocks = nm
            .entries
            .iter()
            .map(|e| NoteAtBlock {
                block_id: e.block_id.clone(),
                take_id: e.take_id.clone(),
                position: e.position,
                moment_id: e.moment_id.clone(),
                text: moments
                    .get(&e.moment_id)
                    .map(|m| m.text.clone())
                    .unwrap_or_default(),
            })
            .collect();
        Ok(NoteAtView {
            note_id: id,
            note_moment: nm,
            blocks,
        })
    }

    /// Idle backstop sweep: notes untouched for `idle_ms` with dirty takes
    /// gain one auto moment per dirty take. A second sweep adds none.
    pub fn sweep_idle(&mut self, idle_ms: i64, now_ms_arg: i64) -> Result<Vec<IdleCapture>> {
        let mut out = Vec::new();
        let tombstones = self.load_tombstones()?;
        // Low-water-mark: a note untouched since before the previous sweep's
        // idle window was already considered by that sweep and cannot have
        // become dirty again without being touched, so skip it without
        // loading its document.
        let low_water = self
            .config
            .settings
            .last_idle_sweep_ms
            .map(|last| last.saturating_sub(idle_ms));
        for id in self.all_doc_ids()? {
            if tombstones.contains_key(&id) {
                continue;
            }
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let meta = doc.meta()?;
            if meta.updated_ms > now_ms_arg.saturating_sub(idle_ms) {
                continue;
            }
            if let Some(lw) = low_water {
                if meta.updated_ms <= lw {
                    continue;
                }
            }
            let captured = history::capture_quiet(&doc, now_ms_arg)?;
            if captured.is_empty() {
                continue;
            }
            doc.touch(now_ms_arg)?;
            doc.commit();
            self.save_doc(&doc)?;
            self.project_doc_checked(&doc)?;
            self.index_doc(&doc)?;
            out.push(IdleCapture {
                note_id: id,
                moments: captured,
            });
        }
        self.config.settings.last_idle_sweep_ms = Some(now_ms_arg);
        self.save_config()?;
        Ok(out)
    }

    /// Prune quiet auto moments older than 90 days beyond the newest 10 per
    /// take. Manual moments are never pruned; moments pinned by note-moments
    /// are never pruned; `Never` policy prunes nothing.
    pub fn prune(&mut self, now_ms_arg: i64, policy: Option<PruningPolicy>) -> Result<PruneReport> {
        let policy = policy.unwrap_or(self.config.settings.history_pruning);
        let mut report = PruneReport::default();
        let tombstones = self.load_tombstones()?;
        for id in self.all_doc_ids()? {
            if tombstones.contains_key(&id) {
                continue;
            }
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            report.notes_scanned += 1;
            if policy == PruningPolicy::Never {
                continue;
            }
            let candidates =
                history::prune_candidates(&doc, now_ms_arg, KEEP_AUTO_MOMENTS, QUIET_RETENTION_MS);
            if candidates.is_empty() {
                continue;
            }
            for m in &candidates {
                doc.delete_moment(&m.id)?;
                report.pruned.push(PrunedMoment {
                    note_id: id.clone(),
                    block_id: m.block_id.clone(),
                    take_id: m.take_id.clone(),
                    moment_id: m.id.clone(),
                    created_at: m.created_at,
                    label: m.label.clone(),
                });
            }
            doc.commit();
            self.save_doc(&doc)?;
            self.project_doc_checked(&doc)?;
            self.index_doc(&doc)?;
        }
        Ok(report)
    }

    /// Compare the rendered bodies of two whole-note versions (or "now").
    pub fn compare_versions(
        &mut self,
        note_query: &str,
        from: &str,
        to: &str,
    ) -> Result<DiffResult> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let body_for = |q: &str| -> Result<String> {
            if q.eq_ignore_ascii_case("now") {
                Ok(projector::render_body(&doc))
            } else {
                let nm = find_note_moment(&doc, q)?;
                let moments: HashMap<String, Moment> = doc
                    .moments()
                    .into_iter()
                    .map(|m| (m.id.clone(), m))
                    .collect();
                let texts: Vec<String> = nm
                    .entries
                    .iter()
                    .map(|e| {
                        moments
                            .get(&e.moment_id)
                            .map(|m| m.text.clone())
                            .unwrap_or_default()
                    })
                    .collect();
                Ok(crate::markdown::render_blocks(&texts))
            }
        };
        let old = body_for(from)?;
        let new = body_for(to)?;
        Ok(crate::diff::compare(&old, &new))
    }

    /// Restore a note to a saved whole-note version. Saves the current state
    /// first (as an automatic note-moment plus per-take insurance moments),
    /// restores placements, choices, and pinned texts, then records the
    /// restored state as its own manual version. History is append-only.
    pub fn restore_version(&mut self, note_query: &str, version_query: &str) -> Result<NoteAtView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let nm = find_note_moment(&doc, version_query)?;
        let now = now_ms();
        history::capture_note_moment(&doc, MomentKind::Auto, Some("before restore"), now)?;
        let moments: HashMap<String, Moment> = doc
            .moments()
            .into_iter()
            .map(|m| (m.id.clone(), m))
            .collect();
        let blocks_meta = doc.blocks();
        let mut new_order: Vec<String> = Vec::new();
        for entry in &nm.entries {
            let Some(pinned) = moments.get(&entry.moment_id) else {
                return Err(AswatthaError::MomentNotFound(entry.moment_id.clone()));
            };
            let mut meta = blocks_meta
                .get(&entry.block_id)
                .cloned()
                .ok_or_else(|| AswatthaError::BlockNotFound(entry.block_id.clone()))?;
            if meta.take(&entry.take_id).is_none() {
                return Err(AswatthaError::TakeNotFound(entry.take_id.clone()));
            }
            let current = doc.take_text(&entry.take_id).unwrap_or_default();
            if current != pinned.text {
                history::append_take_moment(
                    &doc,
                    &entry.block_id,
                    &entry.take_id,
                    &current,
                    MomentKind::Auto,
                    Some("before restore"),
                    now,
                )?;
                doc.set_take_text(&entry.take_id, &pinned.text)?;
            }
            doc.set_choice(&entry.block_id, &entry.take_id)?;
            meta.updated_at = now;
            if let Some(t) = meta.take_mut(&entry.take_id) {
                t.updated_at = now;
            }
            doc.put_block_meta(&meta)?;
            new_order.push(entry.block_id.clone());
        }
        doc.set_order(&new_order)?;
        let label = match &nm.label {
            Some(l) => format!("restored from {l}"),
            None => format!("restored from {}", nm.id),
        };
        let restored = history::capture_note_moment(&doc, MomentKind::Manual, Some(&label), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.note_at(&id, &restored.id)
    }

    /// Daily auto backstop: capture an automatic whole-note moment for every
    /// note whose newest note-moment is at least 24 hours old.
    pub fn daily_backstop(&mut self, now_ms_arg: i64) -> Result<Vec<NoteMoment>> {
        let day_ms = 24 * 60 * 60 * 1000i64;
        let tombstones = self.load_tombstones()?;
        let mut out = Vec::new();
        for id in self.all_doc_ids()? {
            if tombstones.contains_key(&id) {
                continue;
            }
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let latest = doc.note_moments().last().map(|m| m.created_at);
            let due = match latest {
                Some(t) => now_ms_arg.saturating_sub(t) >= day_ms,
                None => true,
            };
            if !due {
                continue;
            }
            let nm = history::capture_note_moment(
                &doc,
                MomentKind::Auto,
                Some("daily backstop"),
                now_ms_arg,
            )?;
            doc.commit();
            self.save_doc(&doc)?;
            self.project_doc_checked(&doc)?;
            self.index_doc(&doc)?;
            out.push(nm);
        }
        Ok(out)
    }

    // ----- structural acts ----------------------------------------------

    pub fn insert_block(
        &mut self,
        note_query: &str,
        index: usize,
        text: &str,
    ) -> Result<BlockView> {
        if !is_single_block(text) {
            return Err(AswatthaError::InvalidBlockText(text.to_string()));
        }
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let now = now_ms();
        let order_len = doc.order().len();
        let pos = index.min(order_len);
        let (meta, take) = doc.add_block_at(pos, text, now)?;
        history::append_take_moment(
            &doc,
            &meta.id,
            &take.id,
            text,
            MomentKind::Auto,
            Some("inserted"),
            now,
        )?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("insert block"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &meta.id)
    }

    pub fn delete_block(&mut self, note_query: &str, block_query: &str) -> Result<()> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let now = now_ms();
        if doc.unplace_block(&block_id)?.is_none() {
            return Err(AswatthaError::BlockNotFound(block_query.to_string()));
        }
        history::capture_note_moment(&doc, MomentKind::Auto, Some("delete block"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(())
    }

    pub fn move_block(
        &mut self,
        note_query: &str,
        block_query: &str,
        new_index: usize,
    ) -> Result<()> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let now = now_ms();
        if !doc.move_block(&block_id, new_index)? {
            return Err(AswatthaError::BlockNotFound(block_query.to_string()));
        }
        history::capture_note_moment(&doc, MomentKind::Auto, Some("reorder blocks"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(())
    }

    pub fn split_block(
        &mut self,
        note_query: &str,
        block_query: &str,
        char_index: usize,
    ) -> Result<(BlockView, BlockView)> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let block_meta = blocks
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let take_id = history::chosen_take(&blocks, &choices, &block_id)
            .unwrap_or_else(|| block_meta.default_take.clone());
        let text = doc.take_text(&take_id).unwrap_or_default();
        let byte = char_to_byte(&text, char_index);
        let left = text[..byte].trim_end().to_string();
        let right = text[byte..].trim_start().to_string();
        if !is_single_block(&left) || !is_single_block(&right) {
            return Err(AswatthaError::InvalidBlockText(
                "split point must leave two non-empty single blocks".into(),
            ));
        }
        let now = now_ms();
        let pos = doc
            .order()
            .iter()
            .position(|b| b == &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        doc.set_take_text(&take_id, &left)?;
        let mut meta = block_meta;
        meta.updated_at = now;
        if let Some(t) = meta.take_mut(&take_id) {
            t.updated_at = now;
        }
        doc.put_block_meta(&meta)?;
        let (new_meta, new_take) = doc.add_block_at(pos + 1, &right, now)?;
        history::append_take_moment(
            &doc,
            &new_meta.id,
            &new_take.id,
            &right,
            MomentKind::Auto,
            Some("split"),
            now,
        )?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("split block"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok((
            self.block_view_for(&doc, &block_id)?,
            self.block_view_for(&doc, &new_meta.id)?,
        ))
    }

    pub fn merge_blocks(
        &mut self,
        note_query: &str,
        first_query: &str,
        second_query: &str,
    ) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let first = resolve_block_id(&doc, first_query)?;
        let second = resolve_block_id(&doc, second_query)?;
        if first == second {
            return Err(AswatthaError::InvalidArgument(
                "cannot merge a block with itself".into(),
            ));
        }
        let order = doc.order();
        let p1 = order
            .iter()
            .position(|b| b == &first)
            .ok_or_else(|| AswatthaError::BlockNotFound(first_query.to_string()))?;
        let p2 = order
            .iter()
            .position(|b| b == &second)
            .ok_or_else(|| AswatthaError::BlockNotFound(second_query.to_string()))?;
        if p2 != p1 + 1 {
            return Err(AswatthaError::InvalidArgument(
                "blocks to merge must be adjacent, first before second".into(),
            ));
        }
        let blocks = doc.blocks();
        let choices = doc.choices();
        let take1 = history::chosen_take(&blocks, &choices, &first)
            .ok_or_else(|| AswatthaError::BlockNotFound(first.clone()))?;
        let take2 = history::chosen_take(&blocks, &choices, &second)
            .ok_or_else(|| AswatthaError::BlockNotFound(second.clone()))?;
        let text1 = doc.take_text(&take1).unwrap_or_default();
        let text2 = doc.take_text(&take2).unwrap_or_default();
        let newline = format!("{text1}\n{text2}");
        let spaced = format!("{text1} {text2}");
        let merged = if is_single_block(&newline) {
            newline
        } else if is_single_block(&spaced) {
            spaced
        } else {
            return Err(AswatthaError::InvalidBlockText(
                "cannot merge blocks into a single block".into(),
            ));
        };
        let now = now_ms();
        doc.set_take_text(&take1, &merged)?;
        let mut meta1 = blocks
            .get(&first)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(first.clone()))?;
        meta1.updated_at = now;
        if let Some(t) = meta1.take_mut(&take1) {
            t.updated_at = now;
        }
        doc.put_block_meta(&meta1)?;
        doc.unplace_block(&second)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("merge blocks"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &first)
    }

    pub fn add_edge(
        &mut self,
        note_query: &str,
        from: &str,
        to: &str,
        kind: EdgeKind,
    ) -> Result<Edge> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let from_id = resolve_any_block_id(&doc, from)?;
        let to_id = resolve_any_block_id(&doc, to)?;
        let edge = Edge {
            id: new_prefixed("edg_"),
            from: from_id,
            to: to_id,
            kind,
            created_at: now_ms(),
        };
        doc.add_edge(&edge)?;
        doc.commit();
        self.save_doc(&doc)?;
        Ok(edge)
    }

    // ----- search / graph -----------------------------------------------

    pub fn search(&mut self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        self.index.search(query, limit)
    }

    pub fn graph(&mut self) -> Result<Graph> {
        let notes = self.index.all_notes()?;
        let links = self.index.all_links()?;
        Ok(graph::build_graph(&notes, &links))
    }

    pub fn backlinks(&mut self, note_query: &str) -> Result<Vec<Backlink>> {
        let id = self.resolve_note_id(note_query)?;
        let notes = self.index.all_notes()?;
        let links = self.index.all_links()?;
        Ok(graph::backlinks(&notes, &links, &id))
    }

    pub fn links(&mut self, note_query: &str) -> Result<Vec<LinkRef>> {
        let id = self.resolve_note_id(note_query)?;
        let notes = self.index.all_notes()?;
        let links = self.index.all_links()?;
        Ok(graph::outgoing(&notes, &links, &id))
    }

    /// Rebuild the derived index from the vault documents.
    pub fn rebuild_index(&mut self) -> Result<usize> {
        self.index.reset()?;
        let tombstones = self.load_tombstones()?;
        let mut count = 0;
        for id in self.all_doc_ids()? {
            if tombstones.contains_key(&id) {
                continue;
            }
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let note = indexed_note_from_doc(&doc)?;
            self.index.upsert_note(&note)?;
            count += 1;
        }
        self.index.set_meta("vault_id", &self.config.vault_id)?;
        self.index.set_meta("schema_version", INDEX_SCHEMA)?;
        Ok(count)
    }
}

// ----- free helpers -----------------------------------------------------

fn derive_title(parsed: Option<&ParsedFrontmatter>, body: &str, fallback: &str) -> String {
    parsed
        .and_then(|p| p.title.clone())
        .filter(|t| !t.trim().is_empty())
        .or_else(|| first_heading(body))
        .unwrap_or_else(|| fallback.to_string())
}

fn parse_rfc3339_ms(s: Option<&str>) -> Option<i64> {
    let s = s?.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return Some(dt.timestamp_millis());
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Some(d.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis());
    }
    None
}

fn normalize_note_path(input: &str) -> Result<String> {
    let p = input.trim().replace('\\', "/");
    if p.is_empty() || p.starts_with('/') || p.contains("..") {
        return Err(AswatthaError::InvalidArgument(format!(
            "invalid note path: {input}"
        )));
    }
    let mut p = p.trim_start_matches("./").to_string();
    if !p.starts_with("notes/") {
        p = format!("notes/{p}");
    }
    if !p.ends_with(".md") {
        p.push_str(".md");
    }
    for seg in p.split('/') {
        if seg.is_empty() || seg.starts_with('.') {
            return Err(AswatthaError::InvalidArgument(format!(
                "invalid note path: {input}"
            )));
        }
    }
    Ok(p)
}

fn collect_markdown_files(dir: &Path, prefix: &str, out: &mut Vec<String>) -> Result<()> {
    if !dir.exists() {
        return Ok(());
    }
    let mut entries: Vec<_> = std::fs::read_dir(dir)?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let ft = entry.file_type()?;
        let rel = format!("{prefix}/{name}");
        if ft.is_dir() {
            collect_markdown_files(&entry.path(), &rel, out)?;
        } else if ft.is_file() && name.ends_with(".md") {
            out.push(rel);
        }
    }
    Ok(())
}

fn resolve_block_id(doc: &NoteDoc, query: &str) -> Result<String> {
    let q = query.trim();
    let order = doc.order();
    if order.iter().any(|id| id == q) {
        return Ok(q.to_string());
    }
    if q.is_empty() {
        return Err(AswatthaError::BlockNotFound(query.to_string()));
    }
    let matches: Vec<&String> = order.iter().filter(|id| id.starts_with(q)).collect();
    match matches.len() {
        1 => Ok(matches[0].clone()),
        0 => Err(AswatthaError::BlockNotFound(query.to_string())),
        _ => Err(AswatthaError::InvalidArgument(format!(
            "ambiguous block id prefix: {query}"
        ))),
    }
}

fn resolve_any_block_id(doc: &NoteDoc, query: &str) -> Result<String> {
    let q = query.trim();
    let blocks = doc.blocks();
    if blocks.contains_key(q) {
        return Ok(q.to_string());
    }
    if q.is_empty() {
        return Err(AswatthaError::BlockNotFound(query.to_string()));
    }
    let matches: Vec<&String> = blocks.keys().filter(|id| id.starts_with(q)).collect();
    match matches.len() {
        1 => Ok(matches[0].clone()),
        0 => Err(AswatthaError::BlockNotFound(query.to_string())),
        _ => Err(AswatthaError::InvalidArgument(format!(
            "ambiguous block id prefix: {query}"
        ))),
    }
}

fn find_note_moment(doc: &NoteDoc, query: &str) -> Result<NoteMoment> {
    let note_moments = doc.note_moments();
    let q = query.trim();
    if q.is_empty() {
        return Err(AswatthaError::NoteMomentNotFound(query.to_string()));
    }
    if let Some(m) = note_moments.iter().find(|m| m.id == q) {
        return Ok(m.clone());
    }
    let by_label: Vec<&NoteMoment> = note_moments
        .iter()
        .filter(|m| m.label.as_deref() == Some(q))
        .collect();
    match by_label.len() {
        1 => return Ok(by_label[0].clone()),
        n if n > 1 => {
            return Err(AswatthaError::InvalidArgument(format!(
                "ambiguous note moment label: {query}"
            )))
        }
        _ => {}
    }
    let matches: Vec<&NoteMoment> = note_moments
        .iter()
        .filter(|m| m.id.starts_with(q))
        .collect();
    match matches.len() {
        1 => Ok(matches[0].clone()),
        0 => Err(AswatthaError::NoteMomentNotFound(query.to_string())),
        _ => Err(AswatthaError::InvalidArgument(format!(
            "ambiguous note moment id prefix: {query}"
        ))),
    }
}

fn resolve_block_moment(doc: &NoteDoc, block: &BlockMeta, query: &str) -> Result<Moment> {
    let take_ids: HashSet<&str> = block.takes.iter().map(|t| t.id.as_str()).collect();
    let moments: Vec<Moment> = doc
        .moments()
        .into_iter()
        .filter(|m| take_ids.contains(m.take_id.as_str()))
        .collect();
    let q = query.trim();
    if let Some(m) = moments.iter().find(|m| m.id == q) {
        return Ok(m.clone());
    }
    if q.is_empty() {
        return Err(AswatthaError::MomentNotFound(query.to_string()));
    }
    let matches: Vec<&Moment> = moments.iter().filter(|m| m.id.starts_with(q)).collect();
    match matches.len() {
        1 => Ok(matches[0].clone()),
        0 => Err(AswatthaError::MomentNotFound(query.to_string())),
        _ => Err(AswatthaError::InvalidArgument(format!(
            "ambiguous moment id prefix: {query}"
        ))),
    }
}

fn build_block_view(
    doc: &NoteDoc,
    block_id: &str,
    position: usize,
    blocks: &BTreeMap<String, BlockMeta>,
    choices: &BTreeMap<String, String>,
    moments: &[Moment],
) -> Option<BlockView> {
    let meta = blocks.get(block_id)?;
    let chosen = history::chosen_take(blocks, choices, block_id)?;
    let text = doc.take_text(&chosen).unwrap_or_default();
    let takes: Vec<TakeView> = meta
        .takes
        .iter()
        .map(|t| TakeView {
            id: t.id.clone(),
            label: t.label.clone(),
            status: t.status.clone(),
            chosen: t.id == chosen,
            text: doc.take_text(&t.id).unwrap_or_default(),
            moment_count: moments.iter().filter(|m| m.take_id == t.id).count(),
            updated_at: t.updated_at,
        })
        .collect();
    let moment_count = takes.iter().map(|t| t.moment_count).sum();
    Some(BlockView {
        id: block_id.to_string(),
        position,
        take_id: chosen,
        text,
        takes,
        moment_count,
        updated_at: meta.updated_at,
    })
}

fn indexed_note_from_doc(doc: &NoteDoc) -> Result<IndexedNote> {
    let meta = doc.meta()?;
    let body = projector::render_body(doc);
    let full = projector::render_note(doc)?;
    let mut link_counts: BTreeMap<(String, String, String), usize> = BTreeMap::new();
    for wl in extract_wikilinks(&body) {
        let key = wl.target.to_lowercase();
        *link_counts
            .entry((key, wl.target.clone(), wl.kind.as_str().to_string()))
            .or_insert(0) += 1;
    }
    for rel in extract_frontmatter_relations(&meta.extra) {
        let key = rel.target.to_lowercase();
        *link_counts
            .entry((key, rel.target.clone(), rel.kind.clone()))
            .or_insert(0) += 1;
    }
    let links = link_counts
        .into_iter()
        .map(|((target_key, target_raw, kind), count)| IndexedLink {
            target_key,
            target_raw,
            kind,
            count,
        })
        .collect();
    Ok(IndexedNote {
        id: meta.id.clone(),
        path: meta.path.clone(),
        title: meta.title.clone(),
        body,
        tags: meta.tags.clone(),
        aliases: meta.aliases.clone(),
        note_type: meta.note_type.clone(),
        created: meta.created.clone(),
        updated: meta.updated.clone(),
        updated_ms: meta.updated_ms,
        content_hash: sha256_hex(full.as_bytes()),
        links,
    })
}
