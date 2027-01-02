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
use crate::index::{
    Index, IndexedBlock, IndexedBlockText, IndexedLink, IndexedNote, IndexedToken, INDEX_SCHEMA,
};
use crate::markdown::{
    char_to_byte, extract_frontmatter_relations, extract_references, first_heading,
    is_single_block, parse_outline, rewrite_references, slugify, OutlineBlock,
};
use crate::reference::{block_heading, Reference};
use crate::model::*;
use crate::projector::{self, write_atomic};
use crate::store::*;
use crate::tree::{parents_from_depths, reseed_order_keys};
use crate::ulid::{format_rfc3339, new_prefixed, now_ms, ulid};

/// Options for opening or initialising a vault.
/// Progress reporter for an open or a rebuild: (stage, done, total).
pub type VaultProgressFn<'a> = &'a dyn Fn(&str, usize, usize);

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
    pub(crate) index: Index,
    pending_events: Vec<SyncEvent>,
    /// W55 — lazily loaded MiniLM engine (None until the model is installed).
    pub(crate) semantic: Option<crate::semantic::SemanticEngine>,
    /// W100 — when the engine was last used, so an idle session can let it go.
    pub(crate) semantic_used_at: Option<std::time::Instant>,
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
    warnings: Vec<String>,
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
            semantic: None,
            semantic_used_at: None,
        })
    }

    /// Open an existing vault and reconcile its files with its documents.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        Self::open_with_options(path, VaultOptions::default())
    }

    pub fn open_with_options(path: impl AsRef<Path>, options: VaultOptions) -> Result<Self> {
        Self::open_with_progress(path, options, None)
    }

    /// Open a vault, reporting index rebuild progress as (done, total) notes.
    /// A stale or post-update index rebuilds here; the callback lets the shell
    /// name what is happening instead of freezing on a boot splash.
    pub fn open_with_progress(
        path: impl AsRef<Path>,
        options: VaultOptions,
        progress: Option<VaultProgressFn<'_>>,
    ) -> Result<Self> {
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
            semantic: None,
            semantic_used_at: None,
        };
        let index_ok = vault.index.get_meta("vault_id")?.as_deref()
            == Some(vault.config.vault_id.as_str())
            && vault.index.get_meta("schema_version")?.as_deref() == Some(INDEX_SCHEMA);
        let mut rebuilt = None;
        if !index_ok {
            rebuilt = Some(vault.rebuild_index_with_progress(progress)?);
        } else {
            let docs = vault.all_doc_ids()?;
            let tombstones = vault.load_tombstones()?;
            let live = docs
                .iter()
                .filter(|id| !tombstones.contains_key(*id))
                .count();
            if live != vault.index.note_count()? {
                rebuilt = Some(vault.rebuild_index_with_progress(progress)?);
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

    pub(crate) fn save_doc(&self, doc: &NoteDoc) -> Result<()> {
        let bytes = doc.to_bytes()?;
        write_atomic(&doc_path(&self.root, doc.id()), &bytes)?;
        Ok(())
    }

    pub(crate) fn project_doc_checked(&self, doc: &NoteDoc) -> Result<bool> {
        projector::project_doc(&self.root, doc)
    }

    pub(crate) fn index_doc(&mut self, doc: &NoteDoc) -> Result<()> {
        let note = self.build_indexed_note(doc)?;
        self.index.upsert_note(&note)?;
        let deps = self.dependent_note_ids(doc.id())?;
        self.reindex_transitively(&deps)
    }

    fn ensure_indexed(&mut self, doc: &NoteDoc) -> Result<()> {
        let note = self.build_indexed_note(doc)?;
        match self.index.get_stamp(&note.id)? {
            Some((hash, path)) if hash == note.content_hash && path == note.path => Ok(()),
            _ => {
                self.index.upsert_note(&note)?;
                let deps = self.dependent_note_ids(&note.id)?;
                self.reindex_transitively(&deps)
            }
        }
    }

    /// Notes that embed `note_id` (directly), using the current index.
    fn dependent_note_ids(&self, note_id: &str) -> Result<Vec<String>> {
        let links = self.index.embed_links_from_others(note_id)?;
        if links.is_empty() {
            return Ok(Vec::new());
        }
        let notes = self.index.all_notes()?;
        let owners: Vec<(String, String)> = self.block_owners()?;
        let resolver = graph::Resolver::new(&notes).with_block_owners(&owners);
        let mut out = Vec::new();
        for (from_id, target_raw) in links {
            if resolver.resolve(&target_raw).as_deref() == Some(note_id) {
                out.push(from_id);
            }
        }
        out.sort();
        out.dedup();
        Ok(out)
    }

    /// Re-upsert the given notes and everything that embeds them, transitively
    /// (so transcluded content stays live in search and the token index).
    fn reindex_transitively(&mut self, seeds: &[String]) -> Result<()> {
        let mut queue: std::collections::VecDeque<String> = seeds.iter().cloned().collect();
        let mut visited: HashSet<String> = seeds.iter().cloned().collect();
        while let Some(id) = queue.pop_front() {
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let note = self.build_indexed_note(&doc)?;
            self.index.upsert_note(&note)?;
            for dep in self.dependent_note_ids(&id)? {
                if visited.insert(dep.clone()) {
                    queue.push_back(dep);
                }
            }
        }
        Ok(())
    }

    // ----- lookup / listing ---------------------------------------------

    pub fn list_notes(&mut self) -> Result<Vec<NoteSummary>> {
        let tombstones = self.load_tombstones()?;
        // Sync can drop new note documents straight into the store, so make
        // sure the derived index still covers every live document before
        // answering from it.
        let live_docs = self
            .all_doc_ids()?
            .iter()
            .filter(|id| !tombstones.contains_key(*id))
            .count();
        if live_docs != self.index.note_count()? {
            self.rebuild_index()?;
        }
        let mut out: Vec<NoteSummary> = self
            .index
            .note_summaries()?
            .into_iter()
            .filter(|n| !tombstones.contains_key(&n.id))
            .collect();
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
        let mut doc = NoteDoc::new(&meta)?;
        let blocks = parse_outline(&new.body);
        self.apply_body_import(&mut doc, &blocks, now, "initial")?;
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
        let (_, _, outcome) = self.write_body_read(note_query, body)?;
        Ok(outcome)
    }

    /// Replace a note's body and return the fresh summary, rendered Markdown
    /// and import outcome from the single document load this save already did.
    pub fn write_body_read(
        &mut self,
        note_query: &str,
        body: &str,
    ) -> Result<(NoteSummary, String, ImportOutcome)> {
        let id = self.resolve_note_id(note_query)?;
        let mut doc = self.load_doc(&id)?;
        let blocks = parse_outline(body);
        let now = now_ms();
        let stats = self.apply_body_import(&mut doc, &blocks, now, "edited")?;
        let outcome = if stats.added == 0 && stats.updated == 0 && stats.removed == 0 {
            let meta = doc.meta()?;
            ImportOutcome {
                note_id: id,
                path: meta.path,
                title: meta.title,
                status: ImportStatus::Noop,
                blocks_added: 0,
                blocks_updated: 0,
                blocks_removed: 0,
                moments_added: 0,
                warnings: stats.warnings,
            }
        } else {
            doc.touch(now)?;
            doc.commit();
            self.save_doc(&doc)?;
            self.project_doc_checked(&doc)?;
            self.index_doc(&doc)?;
            let meta = doc.meta()?;
            ImportOutcome {
                note_id: id,
                path: meta.path,
                title: meta.title,
                status: ImportStatus::Updated,
                blocks_added: stats.added,
                blocks_updated: stats.updated,
                blocks_removed: stats.removed,
                moments_added: stats.moments_added,
                warnings: stats.warnings,
            }
        };
        let meta = doc.meta()?;
        let note = NoteSummary::from_meta(&meta, doc.order().len());
        let markdown = projector::render_body(&doc);
        Ok((note, markdown, outcome))
    }

    /// Rename a note's title. Obsidian-style: the file moves to the new slug
    /// filename in the same folder (keeping the ULID id), the old title stays
    /// as an alias, and wiki-links that addressed the note by its old title,
    /// filename or path are rewritten to the new title/path.
    pub fn rename_note(&mut self, note_query: &str, new_title: &str) -> Result<NoteSummary> {
        let new_title = new_title.trim();
        if new_title.is_empty() {
            return Err(AswatthaError::InvalidArgument(
                "title cannot be empty".into(),
            ));
        }
        if new_title.contains('\n') || new_title.contains('\r') {
            return Err(AswatthaError::InvalidArgument(
                "title cannot contain newlines".into(),
            ));
        }
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let mut meta = doc.meta()?;
        let old_title = meta.title.clone();
        if old_title == new_title {
            return Ok(NoteSummary::from_meta(&meta, doc.order().len()));
        }
        let old_path = meta.path.clone();
        let new_path = self.sibling_note_path(&old_path, new_title)?;
        meta.title = new_title.to_string();
        if !old_title.trim().is_empty() && !meta.aliases.iter().any(|a| a == &old_title) {
            meta.aliases.push(old_title.clone());
        }
        meta.path = new_path.clone();
        let now = now_ms();
        meta.updated = format_rfc3339(now);
        meta.updated_ms = now;
        doc.write_meta(&meta)?;
        doc.commit();
        self.save_doc(&doc)?;
        if new_path != old_path {
            let old_md = self.root.join(&old_path);
            if old_md.exists() {
                std::fs::remove_file(old_md)?;
            }
            let old_sidecar = self.root.join(format!("{}.json", old_path));
            if old_sidecar.exists() {
                std::fs::remove_file(old_sidecar)?;
            }
        }
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.rewrite_links_after_note_rename(&old_title, &old_path, new_title, &new_path)?;
        let doc = self.load_doc(&id)?;
        let meta = doc.meta()?;
        Ok(NoteSummary::from_meta(&meta, doc.order().len()))
    }

    /// Allocate the new path for a renamed note: same folder, slug of the new
    /// title, `-2`, `-3`, … on collision. Keeps the current path when the slug
    /// is unchanged.
    fn sibling_note_path(&self, old_path: &str, new_title: &str) -> Result<String> {
        let folder = old_path.rsplit_once('/').map(|(f, _)| f).unwrap_or("");
        let slug = slugify(new_title);
        let base = if folder.is_empty() {
            format!("notes/{slug}")
        } else {
            format!("{folder}/{slug}")
        };
        for n in 1..10_000 {
            let candidate = if n == 1 {
                format!("{base}.md")
            } else {
                format!("{base}-{n}.md")
            };
            if candidate == old_path {
                return Ok(candidate);
            }
            if self.root.join(&candidate).exists() || self.index.path_in_use(&candidate)? {
                continue;
            }
            return Ok(candidate);
        }
        Err(AswatthaError::Other(
            "could not allocate a unique note path".into(),
        ))
    }

    fn rewrite_links_after_note_rename(
        &mut self,
        old_title: &str,
        old_path: &str,
        new_title: &str,
        new_path: &str,
    ) -> Result<()> {
        let old_slug = old_path
            .rsplit('/')
            .next()
            .unwrap_or("")
            .trim_end_matches(".md")
            .to_string();
        let new_slug = new_path
            .rsplit('/')
            .next()
            .unwrap_or("")
            .trim_end_matches(".md")
            .to_string();
        let mut map: HashMap<String, String> = HashMap::new();
        let old_title_key = old_title.trim().to_lowercase();
        if !old_title_key.is_empty() {
            map.insert(old_title_key.clone(), new_title.to_string());
        }
        let old_slug_key = old_slug.to_lowercase();
        if !old_slug_key.is_empty() && old_slug_key != old_title_key {
            map.insert(old_slug_key, new_slug);
        }
        for (old, new) in path_variants(old_path, new_path) {
            map.entry(old.to_lowercase()).or_insert(new);
        }
        self.rewrite_links(|target| {
            let key = target.trim().replace('\\', "/").to_lowercase();
            map.get(&key).cloned()
        })?;
        Ok(())
    }

    /// Rewrite wiki-link targets across every note using `map`; notes whose
    /// body changes are re-imported (preserving block identity) and reindexed.
    fn rewrite_links(&mut self, mut map: impl FnMut(&str) -> Option<String>) -> Result<usize> {
        let tombstones = self.load_tombstones()?;
        let ids = self.all_doc_ids()?;
        let mut changed = 0usize;
        for id in ids {
            if tombstones.contains_key(&id) {
                continue;
            }
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let body = projector::render_body(&doc);
            let next = rewrite_references(&body, |reference| {
                if reference.target.is_empty() {
                    return None;
                }
                let target = map(&reference.target)?;
                if target == reference.target {
                    return None;
                }
                let mut replaced = reference.clone();
                replaced.target = target;
                Some(replaced.syntax())
            });
            if next != body {
                self.set_body(&id, &next)?;
                changed += 1;
            }
        }
        Ok(changed)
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

    // ----- folders ------------------------------------------------------

    /// Create a folder (relative to `notes/`, nested paths allowed). Returns
    /// the refreshed notes + folder tree so empty folders appear immediately.
    pub fn create_folder(&mut self, rel_path: &str) -> Result<VaultTree> {
        let folder = normalize_folder_path(rel_path)?;
        let abs = notes_dir(&self.root).join(&folder);
        if abs.exists() && !abs.is_dir() {
            return Err(AswatthaError::InvalidArgument(format!(
                "a file already exists at notes/{folder}"
            )));
        }
        std::fs::create_dir_all(&abs)?;
        self.vault_tree()
    }

    /// Rename a folder (relative to `notes/`). The directory is renamed on
    /// disk and every note under it has its path rewritten in the document,
    /// projection, index and links; returns the refreshed notes + folder tree.
    pub fn rename_folder(&mut self, path: &str, new_name: &str) -> Result<VaultTree> {
        let folder = normalize_folder_path(path)?;
        let new_name = validate_folder_name(new_name)?;
        let old_dir = notes_dir(&self.root).join(&folder);
        if !old_dir.is_dir() {
            return Err(AswatthaError::InvalidArgument(format!(
                "folder not found: {folder}"
            )));
        }
        let parent = folder.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
        let new_folder = if parent.is_empty() {
            new_name
        } else {
            format!("{parent}/{new_name}")
        };
        if new_folder == folder {
            return self.vault_tree();
        }
        let new_dir = notes_dir(&self.root).join(&new_folder);
        if new_dir.exists() {
            return Err(AswatthaError::InvalidArgument(format!(
                "folder already exists: {new_folder}"
            )));
        }
        if let Some(parent_abs) = new_dir.parent() {
            std::fs::create_dir_all(parent_abs)?;
        }
        std::fs::rename(&old_dir, &new_dir)?;
        let old_prefix = format!("notes/{folder}/");
        let now = now_ms();
        let mut moved: Vec<(String, String)> = Vec::new();
        for id in self.all_doc_ids()? {
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let mut meta = doc.meta()?;
            let Some(rest) = meta.path.strip_prefix(&old_prefix).map(str::to_string) else {
                continue;
            };
            let old_path = meta.path.clone();
            let new_path = format!("notes/{new_folder}/{rest}");
            meta.path = new_path.clone();
            meta.updated = format_rfc3339(now);
            meta.updated_ms = now;
            doc.write_meta(&meta)?;
            doc.commit();
            self.save_doc(&doc)?;
            self.project_doc_checked(&doc)?;
            self.index_doc(&doc)?;
            moved.push((old_path, new_path));
        }
        if !moved.is_empty() {
            let mut map: HashMap<String, String> = HashMap::new();
            for (old_path, new_path) in &moved {
                for (old, new) in path_variants(old_path, new_path) {
                    if old.contains('/') {
                        map.insert(old.to_lowercase(), new);
                    }
                }
            }
            if !map.is_empty() {
                self.rewrite_links(|target| {
                    let key = target.trim().replace('\\', "/").to_lowercase();
                    map.get(&key).cloned()
                })?;
            }
        }
        self.vault_tree()
    }

    /// Every real directory under `notes/` (relative paths, e.g. `01 SPECS`),
    /// excluding hidden/metadata folders and attachments/assets/sources.
    pub fn list_folders(&self) -> Result<Vec<String>> {
        let mut out = Vec::new();
        collect_folders(&notes_dir(&self.root), "", &mut out)?;
        out.sort();
        Ok(out)
    }

    /// Notes plus the real folder list — the sidebar tree's source of truth.
    pub fn vault_tree(&mut self) -> Result<VaultTree> {
        let notes = self.list_notes()?;
        let folders = self.list_folders()?;
        Ok(VaultTree { notes, folders })
    }

    pub fn edit_block(
        &mut self,
        note_query: &str,
        block_query: &str,
        new_text: &str,
    ) -> Result<BlockView> {
        if !is_single_block(new_text) {
            return Err(AswatthaError::InvalidBlockText(
                "note text must be a single non-empty note (no blank lines outside code fences)"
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
            meta.kind = normalize_block_kind(meta.kind, new_text);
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
        let doc = self.load_doc_with_links(&id)?;
        let meta = doc.meta()?;
        let order = doc.order();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let moments = doc.moments();
        let placed: HashSet<String> = order.iter().cloned().collect();
        let all_links = crate::links::block_link_views(&doc.edges(), &placed);
        let mut views = Vec::with_capacity(order.len());
        for (position, block_id) in order.iter().enumerate() {
            if let Some(v) = build_block_view(
                &doc,
                block_id,
                position,
                &blocks,
                &choices,
                &moments,
                &all_links,
            ) {
                views.push(v);
            }
        }
        let summary = NoteSummary::from_meta(&meta, views.len());
        let embeds = self.embeds_for_doc(&doc)?;
        let body = projector::render_body(&doc);
        let inline_tags = crate::tags::extract_inline_tags(&body);
        Ok(NoteView {
            note: summary,
            blocks: views,
            edges: doc.edges(),
            embeds,
            extra: meta.extra.clone(),
            inline_tags,
        })
    }

    /// Load a document and reconcile its block links (inferred links are
    /// recomputed; explicit links are kept). Saves only when edges changed.
    pub(crate) fn load_doc_with_links(&mut self, id: &str) -> Result<NoteDoc> {
        let mut doc = self.load_doc(id)?;
        let before = doc.edges();
        crate::links::reconcile_links(&mut doc)?;
        if doc.edges() != before {
            self.save_doc(&doc)?;
        }
        Ok(doc)
    }

    pub(crate) fn block_view_for(&self, doc: &NoteDoc, block_id: &str) -> Result<BlockView> {
        let order = doc.order();
        let position = order
            .iter()
            .position(|b| b == block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_id.to_string()))?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let moments = doc.moments();
        let placed: HashSet<String> = order.iter().cloned().collect();
        let all_links = crate::links::block_link_views(&doc.edges(), &placed);
        build_block_view(doc, block_id, position, &blocks, &choices, &moments, &all_links)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_id.to_string()))
    }

    // ----- import / projection / rescan ---------------------------------

    pub fn import_file(&mut self, source: &Path) -> Result<ImportOutcome> {
        if source
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("asw"))
        {
            return self.import_asw_file(source);
        }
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

    // ----- .asw stream language (github.com/Ryzhie/asw) ------------------

    /// Project one note to the `.asw` stream language, as canonical text.
    pub fn export_asw(&mut self, note_query: &str) -> Result<String> {
        let view = self.read_note(note_query)?;
        Ok(crate::asw_format::note_to_asw(&view))
    }

    /// Write every note as a `.asw` file under `out`, mirroring the vault's
    /// `notes/` folders. Returns the paths written.
    pub fn export_asw_dir(&mut self, out: &Path) -> Result<Vec<PathBuf>> {
        let notes = self.list_notes()?;
        let mut written = Vec::new();
        for summary in notes {
            let view = self.read_note(&summary.id)?;
            let rel = view
                .note
                .path
                .strip_prefix("notes/")
                .unwrap_or(&view.note.path)
                .to_string();
            let mut path = out.join(rel);
            path.set_extension("asw");
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&path, crate::asw_format::note_to_asw(&view))?;
            written.push(path);
        }
        Ok(written)
    }

    /// Import a `.asw` stream file as a note.
    pub fn import_asw_file(&mut self, source: &Path) -> Result<ImportOutcome> {
        let content = std::fs::read_to_string(source)?;
        self.import_asw(None, &content)
    }

    /// Read an `.asw` stream into a note: one thought per block, depth as the
    /// parent chain, kinds and inline marks restored, block ids kept where the
    /// line id names one, and each `-> kind [[target]]` re-created as an
    /// explicit block link when the target is a block of the note.
    pub fn import_asw(&mut self, rel_path: Option<&str>, content: &str) -> Result<ImportOutcome> {
        let parsed = crate::asw_format::parse_asw(content)
            .map_err(|e| AswatthaError::InvalidArgument(format!("invalid .asw stream: {e}")))?;
        let now = now_ms();
        let title = if parsed.title.trim().is_empty() {
            "Untitled".to_string()
        } else {
            parsed.title.trim().to_string()
        };
        let note_id = parsed
            .id
            .clone()
            .filter(|id| !id.trim().is_empty())
            .filter(|id| !self.doc_exists(id).unwrap_or(false))
            .unwrap_or_else(ulid);
        let rel = match rel_path {
            Some(p) => normalize_note_path(p)?,
            None => self.unique_note_path(&slugify(&title))?,
        };
        if self.index.path_in_use(&rel)? {
            return Err(AswatthaError::InvalidArgument(format!(
                "note path already in use: {rel}"
            )));
        }
        let created_raw = parsed.created.clone().filter(|c| !c.trim().is_empty());
        let created_ms = parse_rfc3339_ms(created_raw.as_deref()).unwrap_or(now);
        let meta = NoteMeta {
            id: note_id.clone(),
            title: title.clone(),
            note_type: parsed.note_type.clone(),
            tags: parsed.tags.clone(),
            aliases: parsed.aliases.clone(),
            created: created_raw.unwrap_or_else(|| format_rfc3339(created_ms)),
            updated: format_rfc3339(now),
            created_ms,
            updated_ms: now,
            extra: BTreeMap::new(),
            path: rel.clone(),
        };
        let mut doc = NoteDoc::new(&meta)?;
        let mut order: Vec<String> = Vec::with_capacity(parsed.blocks.len());
        let mut stack: Vec<String> = Vec::new();
        let mut parents: Vec<Option<String>> = Vec::with_capacity(parsed.blocks.len());
        for block in &parsed.blocks {
            let block_id = match block.id.as_deref() {
                Some(id) if crate::asw_format::is_block_id(id) && !order.iter().any(|b| b == id) => {
                    id.to_string()
                }
                _ => new_prefixed("blk_"),
            };
            let take_id = new_prefixed("tak_");
            let mut meta = BlockMeta::new(&block_id, &take_id, now);
            meta.kind = block.kind;
            meta.step = block.step;
            stack.truncate(block.depth as usize);
            let parent = stack.last().cloned();
            meta.parent = parent.clone();
            meta.branch_of = parent.as_ref().map(|p| BranchAnchor {
                anchor_id: new_prefixed("anc_"),
                block_id: p.clone(),
                span_id: None,
                start: None,
                end: None,
                tier: if block.kind == BlockKind::BranchSpan {
                    BranchTier::Shoot
                } else {
                    BranchTier::Block
                },
            });
            doc.put_block_meta(&meta)?;
            doc.set_choice(&block_id, &take_id)?;
            doc.set_take_text(&take_id, &block.text)?;
            history::append_take_moment(
                &doc,
                &block_id,
                &take_id,
                &block.text,
                MomentKind::Auto,
                Some("imported"),
                now,
            )?;
            stack.push(block_id.clone());
            parents.push(parent);
            order.push(block_id);
        }
        if !order.is_empty() {
            doc.set_order(&order)?;
        }
        for (i, parent) in parents.iter().enumerate() {
            if let Some(p) = parent {
                if p != &order[i] {
                    let edge = Edge::lineage(
                        new_prefixed("edg_"),
                        p.clone(),
                        order[i].clone(),
                        EdgeKind::Branch,
                        now,
                    );
                    doc.add_edge(&edge)?;
                }
            }
        }
        for (i, block) in parsed.blocks.iter().enumerate() {
            for (kind, target) in &block.relations {
                if let Some(to) = order.iter().position(|id| id == target) {
                    if to != i {
                        crate::links::set_link(
                            &doc,
                            &order[i],
                            &order[to],
                            *kind,
                            LinkOrigin::Explicit,
                            None,
                            Some("asw relation".into()),
                        )?;
                    }
                }
            }
        }
        crate::links::reconcile_links(&mut doc)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("imported"), now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(ImportOutcome {
            note_id,
            path: rel,
            title,
            status: ImportStatus::Created,
            blocks_added: order.len(),
            blocks_updated: 0,
            blocks_removed: 0,
            moments_added: order.len() + 1,
            warnings: Vec::new(),
        })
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
        let blocks = parse_outline(&body);

        if let Some(id) = existing_id.clone() {
            if self.doc_exists(&id)? {
                let mut doc = self.load_doc(&id)?;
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
                        warnings: Vec::new(),
                    });
                }
                return self.import_into_doc(&mut doc, parsed.as_ref(), &blocks, &target_rel, now);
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
        let mut extra = parsed.as_ref().map(|p| p.extra.clone()).unwrap_or_default();
        let raw_block_links = extra.remove("block_links");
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
            extra,
            path: rel.clone(),
        };
        let mut doc = NoteDoc::new(&meta)?;
        let mut stats = self.apply_body_import(&mut doc, &blocks, now, "imported")?;
        let mut warnings = std::mem::take(&mut stats.warnings);
        if parse_frontmatter_block_links(&doc, raw_block_links.as_ref(), &mut warnings)? {
            crate::links::reconcile_links(&mut doc)?;
        }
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
            warnings,
        })
    }

    fn import_into_doc(
        &mut self,
        doc: &mut NoteDoc,
        parsed: Option<&ParsedFrontmatter>,
        blocks: &[OutlineBlock],
        rel_path: &str,
        now: i64,
    ) -> Result<ImportOutcome> {
        let mut meta = doc.meta()?;
        let old_path = meta.path.clone();
        let mut raw_block_links = None;
        let has_frontmatter = parsed.is_some();
        if let Some(p) = parsed {
            if let Some(title) = p.title.clone().filter(|t| !t.trim().is_empty()) {
                meta.title = title;
            }
            meta.note_type = p.note_type.clone();
            meta.tags = p.tags.clone();
            meta.aliases = p.aliases.clone();
            let mut extra = p.extra.clone();
            raw_block_links = extra.remove("block_links");
            meta.extra = extra;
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
        if has_frontmatter {
            for e in doc.edges() {
                if e.kind.is_block_link() && e.origin == LinkOrigin::Explicit {
                    doc.remove_edge(&e.id)?;
                }
            }
        }
        let mut warnings = stats.warnings;
        let restored = parse_frontmatter_block_links(doc, raw_block_links.as_ref(), &mut warnings)?;
        if restored || has_frontmatter {
            crate::links::reconcile_links(doc)?;
        }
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
            warnings,
        })
    }

    fn apply_body_import(
        &self,
        doc: &mut NoteDoc,
        new_blocks: &[OutlineBlock],
        now: i64,
        label: &str,
    ) -> Result<ApplyStats> {
        // Inline block-link shorthand (`opposes [[Block text]]`): resolve the
        // target against the other blocks of the same note, strip the
        // shorthand from the block text and record an explicit edge.
        let mut outline: Vec<OutlineBlock> = new_blocks.to_vec();
        let mut pending_inline: Vec<(usize, EdgeKind, usize)> = Vec::new();
        let mut inline_warnings: Vec<String> = Vec::new();
        {
            type ParsedBlock = (String, Vec<(EdgeKind, String)>, String);
            let parsed_blocks: Vec<ParsedBlock> = outline
                .iter()
                .map(|b| {
                    let (cleaned, links) = crate::links::parse_inline_block_links(&b.text);
                    (cleaned, links, b.text.clone())
                })
                .collect();
            let normalized: Vec<String> = parsed_blocks
                .iter()
                .map(|(cleaned, _, _)| normalize_link_target_text(cleaned))
                .collect();
            for i in 0..outline.len() {
                let (cleaned, links, original) = &parsed_blocks[i];
                if links.is_empty() {
                    continue;
                }
                let mut resolved: Vec<(EdgeKind, usize)> = Vec::with_capacity(links.len());
                let mut all_ok = true;
                for (kind, target_text) in links {
                    let want = normalize_link_target_text(target_text);
                    let mut found: Option<usize> = None;
                    if !want.is_empty() {
                        for (j, text) in normalized.iter().enumerate() {
                            if j != i && !text.is_empty() && *text == want {
                                found = Some(j);
                                break;
                            }
                        }
                        if found.is_none() {
                            let prefix: Vec<usize> = normalized
                                .iter()
                                .enumerate()
                                .filter(|(j, text)| {
                                    *j != i
                                        && !text.is_empty()
                                        && (text.starts_with(&want) || want.starts_with(text.as_str()))
                                })
                                .map(|(j, _)| j)
                                .collect();
                            if prefix.len() == 1 {
                                found = Some(prefix[0]);
                            }
                        }
                    }
                    match found {
                        Some(j) => resolved.push((*kind, j)),
                        None => {
                            all_ok = false;
                            inline_warnings.push(format!(
                                "inline link target not found in note: “{target_text}”"
                            ));
                            break;
                        }
                    }
                }
                if all_ok {
                    outline[i].text = cleaned.clone();
                    for (kind, j) in resolved {
                        pending_inline.push((i, kind, j));
                    }
                } else {
                    outline[i].text = original.clone();
                }
            }
        }
        let new_blocks = outline;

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
        let new_texts: Vec<String> = new_blocks.iter().map(|b| b.text.clone()).collect();
        let align = align_blocks(&old_texts, &new_texts);
        let mut new_order: Vec<String> = Vec::with_capacity(new_blocks.len());
        let mut new_depths: Vec<usize> = Vec::with_capacity(new_blocks.len());
        let mut new_outline: Vec<OutlineBlock> = Vec::with_capacity(new_blocks.len());
        let mut new_index_ids: Vec<Option<String>> = vec![None; new_blocks.len()];
        let mut stats = ApplyStats {
            added: 0,
            updated: 0,
            removed: 0,
            moments_added: 0,
            warnings: inline_warnings,
        };
        for a in align {
            match a {
                BlockAlign::Keep { old, new } => {
                    new_order.push(old_order[old].clone());
                    new_depths.push(new_blocks[new].depth);
                    new_outline.push(new_blocks[new].clone());
                    new_index_ids[new] = Some(old_order[old].clone());
                }
                BlockAlign::Replace { old, new } => {
                    let block_id = old_order[old].clone();
                    let take_id =
                        history::chosen_take(&blocks_meta, &choices, &block_id).unwrap_or_default();
                    let text = &new_blocks[new].text;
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
                    new_order.push(block_id.clone());
                    new_depths.push(new_blocks[new].depth);
                    new_outline.push(new_blocks[new].clone());
                    new_index_ids[new] = Some(block_id);
                }
                BlockAlign::Delete { old } => {
                    let block_id = old_order[old].clone();
                    doc.clear_choice(&block_id)?;
                    stats.removed += 1;
                }
                BlockAlign::Insert { new } => {
                    let text = &new_blocks[new].text;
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
                    new_order.push(meta.id.clone());
                    new_depths.push(new_blocks[new].depth);
                    new_outline.push(new_blocks[new].clone());
                    new_index_ids[new] = Some(meta.id);
                    stats.added += 1;
                    stats.moments_added += 1;
                }
            }
        }
        if new_order != old_order {
            doc.set_order(&new_order)?;
        }
        // Derive parent links, kinds, and branch anchors from the outline.
        let desired_parents = parents_from_depths(&new_order, &new_depths);
        let current_blocks = doc.blocks();
        for (i, block_id) in new_order.iter().enumerate() {
            let Some(mut meta) = current_blocks.get(block_id).cloned() else {
                continue;
            };
            let outline = &new_outline[i];
            let parent = desired_parents[i]
                .clone()
                .filter(|p| p != block_id && current_blocks.contains_key(p));
            // Escaped plain blocks keep their literal leading `# `; every
            // other kind normalises against heading text.
            let kind = if outline.kind == BlockKind::Plain {
                BlockKind::Plain
            } else {
                normalize_block_kind(outline.kind, &outline.text)
            };
            let step = if kind == BlockKind::Step {
                outline.step.or(Some(1))
            } else {
                None
            };
            let branch_of = match &parent {
                Some(p) => {
                    let tier = if outline.branch_marker == Some(BlockKind::BranchSpan) {
                        BranchTier::Shoot
                    } else {
                        BranchTier::Block
                    };
                    match &meta.branch_of {
                        Some(existing)
                            if &existing.block_id == p && existing.tier == tier =>
                        {
                            Some(existing.clone())
                        }
                        _ => Some(new_branch_anchor(p, tier, None)),
                    }
                }
                None => None,
            };
            let changed = meta.parent != parent
                || meta.kind != kind
                || meta.step != step
                || meta.branch_of != branch_of;
            if changed {
                meta.parent = parent;
                meta.kind = kind;
                meta.step = step;
                meta.branch_of = branch_of;
                doc.put_block_meta(&meta)?;
            }
        }
        reseed_order_keys(doc)?;
        for (from_idx, kind, to_idx) in pending_inline {
            if let (Some(from_id), Some(to_id)) = (
                new_index_ids[from_idx].clone(),
                new_index_ids[to_idx].clone(),
            ) {
                if from_id != to_id {
                    crate::links::set_link(
                        doc,
                        &from_id,
                        &to_id,
                        kind,
                        LinkOrigin::Explicit,
                        None,
                        Some("inline shorthand".to_string()),
                    )?;
                }
            }
        }
        crate::links::reconcile_links(doc)?;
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
                    let mut doc = match self.load_doc(&id) {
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
                        let blocks = parse_outline(&f.body);
                        let outcome =
                            self.import_into_doc(&mut doc, f.parsed.as_ref(), &blocks, &f.rel, now)?;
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
                    let mut extra = f
                        .parsed
                        .as_ref()
                        .map(|p| p.extra.clone())
                        .unwrap_or_default();
                    let raw_block_links = extra.remove("block_links");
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
                        extra,
                        path: f.rel.clone(),
                    };
                    let mut doc = NoteDoc::new(&meta)?;
                    let blocks = parse_outline(&f.body);
                    self.apply_body_import(&mut doc, &blocks, now, "imported")?;
                    let mut warnings = Vec::new();
                    if parse_frontmatter_block_links(&doc, raw_block_links.as_ref(), &mut warnings)? {
                        crate::links::reconcile_links(&mut doc)?;
                    }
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
        let dependents = self.dependent_note_ids(&id)?;
        let _ = projector::remove_projection(&self.root, &path);
        let dp = doc_path(&self.root, &id);
        if dp.exists() {
            std::fs::remove_file(dp)?;
        }
        self.index.remove_note(&id)?;
        self.reindex_transitively(&dependents)?;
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
        reseed_order_keys(&doc)?;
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
        crate::tree::ensure_order_keys(&doc)?;
        let now = now_ms();
        let old_order = doc.order();
        let old_blocks = doc.blocks();
        let order_len = old_order.len();
        let pos = index.min(order_len);
        // Inherit the parent of the block currently at `pos`; order the new
        // block between its neighbours among siblings.
        let placed: HashSet<String> = old_order.iter().cloned().collect();
        let parent = old_order
            .get(pos)
            .and_then(|bid| {
                crate::tree::effective_parent(&old_blocks, &placed, bid)
            });
        let siblings = crate::tree::siblings_of(&old_order, &old_blocks, parent.as_deref());
        let (prev_key, next_key) =
            crate::tree::neighbour_keys(&siblings, &old_order, &old_blocks, pos, None);
        let (mut meta, take) = doc.add_block_at(pos, text, now)?;
        meta.parent = parent.clone();
        meta.order_key = crate::fractional::key_between(prev_key.as_deref(), next_key.as_deref());
        meta.kind = normalize_block_kind(BlockKind::Plain, text);
        meta.branch_of = parent
            .as_deref()
            .map(|p| new_branch_anchor(p, BranchTier::Block, None));
        doc.put_block_meta(&meta)?;
        crate::tree::rebuild_flat_order(&doc)?;
        history::append_take_moment(
            &doc,
            &meta.id,
            &take.id,
            text,
            MomentKind::Auto,
            Some("inserted"),
            now,
        )?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("insert note"), now)?;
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
        // Children of a deleted block move up to its parent.
        let blocks = doc.blocks();
        let parent = blocks.get(&block_id).and_then(|m| m.parent.clone());
        let index = doc
            .order()
            .iter()
            .position(|b| b == &block_id)
            .unwrap_or(0);
        let mut promoted: Vec<String> = Vec::new();
        for (id, meta) in blocks.iter() {
            if meta.parent.as_deref() == Some(block_id.as_str()) {
                let mut m = meta.clone();
                m.parent = parent.clone().filter(|p| p != id);
                m.branch_of = m
                    .parent
                    .as_deref()
                    .map(|p| new_branch_anchor(p, BranchTier::Block, None));
                doc.put_block_meta(&m)?;
                promoted.push(id.clone());
            }
        }
        if doc.unplace_block(&block_id)?.is_none() {
            return Err(AswatthaError::BlockNotFound(block_query.to_string()));
        }
        // Undo record: the block's meta and text stay in the document as
        // history, so a restore only has to re-place it where it sat.
        doc.trash_put(
            &block_id,
            &crate::model::TrashRecord {
                index,
                children: promoted,
            },
        )?;
        reseed_order_keys(&doc)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("delete note"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(())
    }

    /// Undo a delete: put the block back at the index it was removed from,
    /// hand its promoted children back, and return it to the note.
    pub fn restore_block(&mut self, note_query: &str, block_id: &str) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let Some(meta) = doc.block(block_id) else {
            return Err(AswatthaError::BlockNotFound(block_id.to_string()));
        };
        if doc.order().iter().any(|b| b == block_id) {
            return self.block_view_for(&doc, block_id);
        }
        let now = now_ms();
        let record = doc.trash_get(block_id).unwrap_or_default();
        let index = record.index.min(doc.order().len());
        doc.insert_order_at(index, block_id)?;
        if !doc.choices().contains_key(block_id) {
            doc.set_choice(block_id, &meta.default_take)?;
        }
        let parent = meta.parent.clone();
        let placed: HashSet<String> = doc.order().into_iter().collect();
        let mut blocks = doc.blocks();
        for child in &record.children {
            let Some(m) = blocks.get(child) else { continue };
            if m.parent != parent || !placed.contains(child) {
                continue;
            }
            let mut m = m.clone();
            m.parent = Some(block_id.to_string());
            m.branch_of = Some(new_branch_anchor(block_id, BranchTier::Block, None));
            doc.put_block_meta(&m)?;
            blocks.insert(child.clone(), m);
        }
        doc.trash_remove(block_id)?;
        reseed_order_keys(&doc)?;
        crate::tree::rebuild_flat_order(&doc)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("restore note"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, block_id)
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
        reseed_order_keys(&doc)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("reorder notes"), now)?;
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
        let (mut new_meta, new_take) = doc.add_block_at(pos + 1, &right, now)?;
        new_meta.parent = meta.parent.clone().filter(|p| p != &new_meta.id);
        new_meta.kind = normalize_block_kind(meta.kind, &right);
        new_meta.step = None;
        new_meta.branch_of = new_meta
            .parent
            .as_deref()
            .map(|p| new_branch_anchor(p, BranchTier::Block, None));
        doc.put_block_meta(&new_meta)?;
        reseed_order_keys(&doc)?;
        history::append_take_moment(
            &doc,
            &new_meta.id,
            &new_take.id,
            &right,
            MomentKind::Auto,
            Some("split"),
            now,
        )?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("split note"), now)?;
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
                "cannot merge a note with itself".into(),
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
                "cannot merge notes into a single note".into(),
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
        // Children of the absorbed block move to the surviving block.
        for (id, m) in blocks.iter() {
            if m.parent.as_deref() == Some(second.as_str()) && id != &first {
                let mut child = m.clone();
                child.parent = Some(first.clone());
                child.branch_of = Some(new_branch_anchor(&first, BranchTier::Block, None));
                doc.put_block_meta(&child)?;
            }
        }
        doc.unplace_block(&second)?;
        reseed_order_keys(&doc)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("merge notes"), now)?;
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
        let edge = Edge::lineage(new_prefixed("edg_"), from_id, to_id, kind, now_ms());
        doc.add_edge(&edge)?;
        doc.commit();
        self.save_doc(&doc)?;
        Ok(edge)
    }

    // ----- block links (W34 §10.1) --------------------------------------

    fn save_link_change(&mut self, doc: &NoteDoc) -> Result<()> {
        let mut meta = doc.meta()?;
        let now = now_ms();
        meta.updated = format_rfc3339(now);
        meta.updated_ms = now;
        doc.write_meta(&meta)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(doc)?;
        self.project_doc_checked(doc)?;
        self.index_doc(doc)?;
        Ok(())
    }

    /// All block links of a note (explicit and inferred), with stale flags.
    pub fn block_links(&mut self, note_query: &str) -> Result<Vec<BlockLinkView>> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc_with_links(&id)?;
        let placed: HashSet<String> = doc.order().into_iter().collect();
        Ok(crate::links::block_link_views(&doc.edges(), &placed))
    }

    /// Set a block link. An explicit link replaces any existing link of the
    /// same `(from, kind)`; an inferred link never overwrites an explicit one.
    pub fn set_block_link(
        &mut self,
        note_query: &str,
        from: &str,
        to: &str,
        kind: EdgeKind,
        origin: LinkOrigin,
    ) -> Result<BlockLinkView> {
        let id = self.resolve_note_id(note_query)?;
        let mut doc = self.load_doc(&id)?;
        crate::links::reconcile_links(&mut doc)?;
        let from_id = resolve_block_id(&doc, from)?;
        let to_id = resolve_block_id(&doc, to)?;
        let edge = crate::links::set_link(&doc, &from_id, &to_id, kind, origin, None, None)?;
        self.save_link_change(&doc)?;
        let placed: HashSet<String> = doc.order().into_iter().collect();
        Ok(BlockLinkView::from_edge(&edge, &placed))
    }

    /// Clear the block link of `(from, kind)`.
    pub fn clear_block_link(
        &mut self,
        note_query: &str,
        from: &str,
        kind: EdgeKind,
    ) -> Result<bool> {
        let id = self.resolve_note_id(note_query)?;
        let mut doc = self.load_doc(&id)?;
        crate::links::reconcile_links(&mut doc)?;
        let from_id = resolve_block_id(&doc, from)?;
        let removed = crate::links::clear_link(&doc, &from_id, kind)?;
        if removed {
            self.save_link_change(&doc)?;
        }
        Ok(removed)
    }

    /// Confirm an inferred link: flips its origin to explicit and persists it.
    pub fn confirm_block_link(&mut self, note_query: &str, edge_id: &str) -> Result<BlockLinkView> {
        let id = self.resolve_note_id(note_query)?;
        let mut doc = self.load_doc(&id)?;
        crate::links::reconcile_links(&mut doc)?;
        let edge = crate::links::confirm_link(&doc, edge_id)?;
        self.save_link_change(&doc)?;
        let placed: HashSet<String> = doc.order().into_iter().collect();
        Ok(BlockLinkView::from_edge(&edge, &placed))
    }

    /// Re-run inference for a note and return its links.
    pub fn infer_block_links(&mut self, note_query: &str) -> Result<Vec<BlockLinkView>> {
        let id = self.resolve_note_id(note_query)?;
        let mut doc = self.load_doc(&id)?;
        crate::links::reconcile_links(&mut doc)?;
        self.save_link_change(&doc)?;
        let placed: HashSet<String> = doc.order().into_iter().collect();
        Ok(crate::links::block_link_views(&doc.edges(), &placed))
    }

    /// The target suggestion for one block and link kind.
    pub fn suggest_block_target(
        &mut self,
        note_query: &str,
        from: &str,
        kind: EdgeKind,
    ) -> Result<Option<crate::links::Suggestion>> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc_with_links(&id)?;
        let from_id = resolve_block_id(&doc, from)?;
        let views = crate::links::doc_block_views(&doc);
        Ok(crate::links::suggest_target(&views, &from_id, kind))
    }

    /// Suggest a note-level relation type for the Relations popover.
    pub fn suggest_relation(
        &mut self,
        from_query: &str,
        to_query: &str,
    ) -> Result<(String, String)> {
        let from_id = self.resolve_note_id(from_query)?;
        let to_id = self.resolve_note_id(to_query)?;
        let from_doc = self.load_doc(&from_id)?;
        let to_doc = self.load_doc(&to_id)?;
        let from_meta = from_doc.meta()?;
        let to_meta = to_doc.meta()?;
        let from_text = format!("{}\n{}", from_meta.title, projector::render_body(&from_doc));
        let to_text = format!("{}\n{}", to_meta.title, projector::render_body(&to_doc));
        Ok(crate::links::suggest_relation_type(&from_text, &to_text))
    }

    // ----- lifecycle states, relations, extra metadata ------------------

    /// Persist metadata changes (state, relations, extra) through the same
    /// save → project → index path every note write takes.
    fn write_meta_checked(&mut self, doc: &NoteDoc, meta: &NoteMeta) -> Result<NoteSummary> {
        doc.write_meta(meta)?;
        doc.commit();
        self.save_doc(doc)?;
        self.project_doc_checked(doc)?;
        self.index_doc(doc)?;
        Ok(NoteSummary::from_meta(meta, doc.order().len()))
    }

    /// Move a note to another lifecycle state, enforcing the entry rules.
    /// Every transition appends to `extra.state_history` and captures a
    /// manual note moment (`state: from → to`) so it shows in History.
    pub fn set_state(
        &mut self,
        note_query: &str,
        to: &str,
        reason: Option<&str>,
        evidence: &crate::state::StateEvidence,
    ) -> Result<NoteSummary> {
        let to_norm = crate::state::normalize_state(Some(to))
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("unknown note state: {to}")))?;
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let mut meta = doc.meta()?;
        let from = crate::state::note_state(&meta);
        if from == to_norm {
            return Ok(NoteSummary::from_meta(&meta, doc.order().len()));
        }
        let body = projector::render_body(&doc);
        crate::state::check_transition(&meta, &body, to_norm, evidence)
            .map_err(AswatthaError::InvalidArgument)?;
        let now = now_ms();
        let reason = reason.map(str::trim).filter(|r| !r.is_empty());
        let mut history_entries = meta
            .extra
            .get("state_history")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut entry = serde_json::Map::new();
        entry.insert("from".into(), serde_json::json!(from));
        entry.insert("to".into(), serde_json::json!(to_norm));
        entry.insert("at".into(), serde_json::json!(now));
        entry.insert("verdict".into(), serde_json::json!("accepted"));
        if let Some(r) = reason {
            entry.insert("reason".into(), serde_json::json!(r));
        }
        history_entries.push(serde_json::Value::Object(entry));
        meta.extra
            .insert("state_history".into(), serde_json::Value::Array(history_entries));
        meta.note_type = Some(to_norm.to_string());
        meta.updated = format_rfc3339(now);
        meta.updated_ms = now;
        doc.write_meta(&meta)?;
        let label = match reason {
            Some(r) => format!("state: {from} → {to_norm} · {r}"),
            None => format!("state: {from} → {to_norm}"),
        };
        history::capture_note_moment(&doc, MomentKind::Manual, Some(&label), now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        Ok(NoteSummary::from_meta(&meta, doc.order().len()))
    }

    /// Replace a note's typed relations, written to frontmatter `relations`
    /// as `kind → [target, ...]`. The graph index picks them up as typed
    /// edges on the next `index_doc`.
    pub fn set_relations(
        &mut self,
        note_query: &str,
        relations: &[(String, String)],
    ) -> Result<NoteSummary> {
        for (kind, target) in relations {
            if kind.trim().is_empty() || target.trim().is_empty() {
                return Err(AswatthaError::InvalidArgument(
                    "a relation needs a type and a target".into(),
                ));
            }
        }
        // W67 — store the canonical id so the same relation reads the same
        // everywhere (synonyms like `extends` collapse onto `expands`).
        let canonical: Vec<(String, String)> = relations
            .iter()
            .map(|(kind, target)| (crate::relations::normalise_kind(kind), target.clone()))
            .collect();
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let mut meta = doc.meta()?;
        let value = crate::state::relations_to_json(&canonical);
        let empty = value.as_object().is_none_or(|o| o.is_empty());
        if empty {
            meta.extra.remove("relations");
        } else {
            meta.extra.insert("relations".into(), value);
        }
        let now = now_ms();
        meta.updated = format_rfc3339(now);
        meta.updated_ms = now;
        self.write_meta_checked(&doc, &meta)
    }

    /// Set or remove one non-reserved frontmatter extra field (`claim`,
    /// `kernel`, `source`, `expect`, `by`, …). `None` removes the key.
    pub fn set_extra(
        &mut self,
        note_query: &str,
        key: &str,
        value: Option<serde_json::Value>,
    ) -> Result<NoteSummary> {
        let key = key.trim();
        if key.is_empty() {
            return Err(AswatthaError::InvalidArgument("extra key is empty".into()));
        }
        if matches!(
            key,
            "id" | "title" | "type" | "tags" | "aliases" | "created" | "updated"
        ) {
            return Err(AswatthaError::InvalidArgument(format!(
                "{key} is a reserved frontmatter key"
            )));
        }
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let mut meta = doc.meta()?;
        match value {
            Some(v) if !v.is_null() => {
                meta.extra.insert(key.to_string(), v);
            }
            _ => {
                meta.extra.remove(key);
            }
        }
        let now = now_ms();
        meta.updated = format_rfc3339(now);
        meta.updated_ms = now;
        self.write_meta_checked(&doc, &meta)
    }

    // ----- tags ----------------------------------------------------------

    /// Replace a note's frontmatter tags (canonical order, normalised and
    /// de-duplicated). Inline `#hashtags` in the body are untouched; the
    /// index, graph and search refresh through the usual write path.
    pub fn set_note_tags(&mut self, note_query: &str, tags: &[String]) -> Result<NoteSummary> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let mut meta = doc.meta()?;
        let next = crate::tags::normalize_tags(tags);
        if next == meta.tags {
            return Ok(NoteSummary::from_meta(&meta, doc.order().len()));
        }
        meta.tags = next;
        let now = now_ms();
        meta.updated = format_rfc3339(now);
        meta.updated_ms = now;
        self.write_meta_checked(&doc, &meta)
    }

    /// Rewrite inline `#tag` occurrences inside one note's blocks.
    fn rewrite_inline_tag_in_doc(
        &self,
        doc: &NoteDoc,
        tag: &str,
        replacement: Option<&str>,
        now: i64,
    ) -> Result<usize> {
        let blocks = doc.blocks();
        let choices = doc.choices();
        let order = doc.order();
        let mut changed = 0usize;
        for block_id in &order {
            let Some(take_id) = history::chosen_take(&blocks, &choices, block_id) else {
                continue;
            };
            let text = doc.take_text(&take_id).unwrap_or_default();
            let next = crate::tags::rewrite_tag_in_text(&text, tag, replacement);
            if next == text {
                continue;
            }
            doc.set_take_text(&take_id, &next)?;
            if let Some(mut meta) = blocks.get(block_id).cloned() {
                meta.updated_at = now;
                if let Some(t) = meta.take_mut(&take_id) {
                    t.updated_at = now;
                }
                doc.put_block_meta(&meta)?;
            }
            changed += 1;
        }
        Ok(changed)
    }

    /// Rename a tag across every note: frontmatter `tags` and inline `#tag`
    /// occurrences in the body are both rewritten, and the index refreshes.
    pub fn rename_tag(&mut self, from: &str, to: &str) -> Result<TagRenameResult> {
        let old = crate::tags::normalize_tag(from).ok_or_else(|| {
            AswatthaError::InvalidArgument(format!("invalid tag name: {from}"))
        })?;
        let new = crate::tags::normalize_tag(to).ok_or_else(|| {
            AswatthaError::InvalidArgument("tag name cannot be empty".into())
        })?;
        if old == new {
            return Ok(TagRenameResult {
                from: old.clone(),
                to: new,
                notes_changed: 0,
                note_ids: Vec::new(),
            });
        }
        let tombstones = self.load_tombstones()?;
        let ids: Vec<String> = self
            .all_doc_ids()?
            .into_iter()
            .filter(|id| !tombstones.contains_key(id))
            .collect();
        let now = now_ms();
        let mut note_ids = Vec::new();
        for id in ids {
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let mut meta = doc.meta()?;
            let mut next_tags: Vec<String> = Vec::new();
            for raw in &meta.tags {
                let norm = crate::tags::normalize_tag(raw)
                    .unwrap_or_else(|| raw.trim().to_lowercase());
                let mapped = if norm == old { new.clone() } else { norm };
                if !next_tags.contains(&mapped) {
                    next_tags.push(mapped);
                }
            }
            let fm_changed = next_tags != meta.tags;
            let inline_changed = self
                .rewrite_inline_tag_in_doc(&doc, &old, Some(&new), now)?
                > 0;
            if !fm_changed && !inline_changed {
                continue;
            }
            if fm_changed {
                meta.tags = next_tags;
                meta.updated = format_rfc3339(now);
                meta.updated_ms = now;
                doc.write_meta(&meta)?;
            }
            if inline_changed {
                doc.touch(now)?;
            }
            doc.commit();
            self.save_doc(&doc)?;
            self.project_doc_checked(&doc)?;
            self.index_doc(&doc)?;
            note_ids.push(id);
        }
        Ok(TagRenameResult {
            from: old,
            to: new,
            notes_changed: note_ids.len(),
            note_ids,
        })
    }

    /// Delete a tag across every note: removes it from frontmatter `tags` and
    /// strips inline `#tag` occurrences from the body.
    pub fn delete_tag(&mut self, tag: &str) -> Result<TagDeleteResult> {
        let target = crate::tags::normalize_tag(tag).ok_or_else(|| {
            AswatthaError::InvalidArgument(format!("invalid tag name: {tag}"))
        })?;
        let tombstones = self.load_tombstones()?;
        let ids: Vec<String> = self
            .all_doc_ids()?
            .into_iter()
            .filter(|id| !tombstones.contains_key(id))
            .collect();
        let now = now_ms();
        let mut note_ids = Vec::new();
        for id in ids {
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let mut meta = doc.meta()?;
            let mut next_tags: Vec<String> = Vec::new();
            for raw in &meta.tags {
                let norm = crate::tags::normalize_tag(raw)
                    .unwrap_or_else(|| raw.trim().to_lowercase());
                if norm != target && !next_tags.contains(&norm) {
                    next_tags.push(norm);
                }
            }
            let fm_changed = next_tags != meta.tags;
            let inline_changed = self.rewrite_inline_tag_in_doc(&doc, &target, None, now)? > 0;
            if !fm_changed && !inline_changed {
                continue;
            }
            if fm_changed {
                meta.tags = next_tags;
                meta.updated = format_rfc3339(now);
                meta.updated_ms = now;
                doc.write_meta(&meta)?;
            }
            if inline_changed {
                doc.touch(now)?;
            }
            doc.commit();
            self.save_doc(&doc)?;
            self.project_doc_checked(&doc)?;
            self.index_doc(&doc)?;
            note_ids.push(id);
        }
        Ok(TagDeleteResult {
            tag: target,
            notes_changed: note_ids.len(),
            note_ids,
        })
    }

    /// Every tag in the vault with note counts (frontmatter + inline).
    pub fn tag_counts(&mut self) -> Result<Vec<TagCount>> {
        self.index.tag_counts()
    }

    /// Ids of notes carrying a tag (frontmatter or inline).
    pub fn notes_with_tag(&mut self, tag: &str) -> Result<Vec<String>> {
        self.index.notes_with_tag(tag)
    }

    // ----- search / graph -----------------------------------------------

    pub fn search(&mut self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        self.index.search(query, limit)
    }

    fn block_owners(&self) -> Result<Vec<(String, String)>> {
        Ok(self
            .index
            .all_blocks()?
            .into_iter()
            .map(|b| (b.block_id, b.note_id))
            .collect())
    }

    pub fn graph(&mut self) -> Result<Graph> {
        let notes = self.index.all_notes()?;
        let links = self.index.all_links()?;
        let owners = self.block_owners()?;
        let graph = graph::build_graph_with_blocks(&notes, &links, &owners);
        let mut graph = self.attach_mind_to_graph(graph)?;
        let store = self.load_concept_store()?;
        crate::concepts::attach_concepts(&mut graph, &store);
        Ok(graph)
    }

    pub fn note_moments_since(&self, since_ms: i64) -> Result<usize> {
        self.index.note_moments_since(since_ms)
    }

    pub fn backlinks(&mut self, note_query: &str) -> Result<Vec<Backlink>> {
        let id = self.resolve_note_id(note_query)?;
        let notes = self.index.all_notes()?;
        let links = self.index.all_links()?;
        let owners = self.block_owners()?;
        Ok(graph::backlinks_with_blocks(&notes, &links, &owners, &id))
    }

    pub fn links(&mut self, note_query: &str) -> Result<Vec<LinkRef>> {
        let id = self.resolve_note_id(note_query)?;
        let notes = self.index.all_notes()?;
        let links = self.index.all_links()?;
        let owners = self.block_owners()?;
        Ok(graph::outgoing_with_blocks(&notes, &links, &owners, &id))
    }

    /// Rebuild the derived index from the vault documents. Two passes so
    /// transcluded content resolves regardless of note order.
    pub fn rebuild_index(&mut self) -> Result<usize> {
        self.rebuild_index_with_progress(None)
    }

    /// Rebuild the index in batched transactions and report (done, total)
    /// notes so a long cold rebuild can show honest progress.
    pub fn rebuild_index_with_progress(&mut self, progress: Option<VaultProgressFn<'_>>) -> Result<usize> {
        self.index.reset()?;
        let tombstones = self.load_tombstones()?;
        let mut docs = Vec::new();
        for id in self.all_doc_ids()? {
            if tombstones.contains_key(&id) {
                continue;
            }
            let doc = match self.load_doc(&id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            docs.push(doc);
        }
        let total = docs.len();
        if let Some(report) = progress {
            report("indexing", 0, total);
        }
        // 64 notes per transaction: one fsync per batch instead of one per note.
        const BATCH: usize = 64;
        for chunk in docs.chunks(BATCH) {
            let mut bases = Vec::with_capacity(chunk.len());
            for doc in chunk {
                bases.push(self.indexed_note_base(doc)?);
            }
            self.index.upsert_notes(&bases)?;
        }
        let mut done = 0usize;
        for chunk in docs.chunks(BATCH) {
            let mut full = Vec::with_capacity(chunk.len());
            for doc in chunk {
                full.push(self.build_indexed_note(doc)?);
            }
            self.index.upsert_notes(&full)?;
            done += chunk.len();
            if let Some(report) = progress {
                report("indexing", done, total);
            }
        }
        self.index.set_meta("vault_id", &self.config.vault_id)?;
        self.index.set_meta("schema_version", INDEX_SCHEMA)?;
        if let Some(report) = progress {
            report("linking", 0, 0);
        }
        self.ensure_bonds()?;
        Ok(total)
    }

    /// Build the full indexed note for `doc`, including live-expanded embed
    /// content in the FTS body and embedded tokens in the token table.
    pub(crate) fn build_indexed_note(&self, doc: &NoteDoc) -> Result<IndexedNote> {
        let mut note = self.indexed_note_base(doc)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let order = doc.order();
        let mut expanded_texts: Vec<String> = Vec::new();
        let mut embedded_tokens: Vec<IndexedToken> = Vec::new();
        for block_id in &order {
            let Some(meta) = blocks.get(block_id) else {
                continue;
            };
            let Some(take_id) = history::chosen_take(&blocks, &choices, block_id) else {
                continue;
            };
            let text = doc.take_text(&take_id).unwrap_or_default();
            let refs: Vec<Reference> = extract_references(&text)
                .into_iter()
                .filter(|r| r.embed)
                .collect();
            for reference in refs {
                let mut visited: HashSet<String> = HashSet::new();
                self.collect_embed_for_index(
                    doc.id(),
                    block_id,
                    &reference,
                    &mut visited,
                    0,
                    &mut expanded_texts,
                    &mut embedded_tokens,
                )?;
                let _ = meta;
            }
        }
        if !expanded_texts.is_empty() {
            note.body.push_str("\n\n");
            note.body.push_str(&expanded_texts.join("\n\n"));
        }
        note.tokens.extend(embedded_tokens);
        Ok(note)
    }

    #[allow(clippy::too_many_arguments)]
    fn collect_embed_for_index(
        &self,
        host_note_id: &str,
        host_block_id: &str,
        reference: &Reference,
        visited: &mut HashSet<String>,
        depth: usize,
        texts: &mut Vec<String>,
        tokens: &mut Vec<IndexedToken>,
    ) -> Result<()> {
        if depth >= 8 {
            return Ok(());
        }
        let resolved = self.resolve_reference_with(host_note_id, reference)?;
        if resolved.status != crate::reference::ReferenceStatus::Resolved {
            return Ok(());
        }
        let Some(target_note_id) = resolved.note_id.clone() else {
            return Ok(());
        };
        let key = format!(
            "{}#{}",
            target_note_id,
            reference
                .anchor
                .as_ref()
                .map(|a| a.key())
                .unwrap_or_else(|| "note".to_string())
        );
        if !visited.insert(key.clone()) {
            return Ok(());
        }
        let doc = match self.load_doc(&target_note_id) {
            Ok(d) => d,
            Err(_) => {
                visited.remove(&key);
                return Ok(());
            }
        };
        let blocks = doc.blocks();
        let choices = doc.choices();
        let mut ordinal = 0usize;
        for block_id in &resolved.block_ids {
            let Some(take_id) = history::chosen_take(&blocks, &choices, block_id) else {
                continue;
            };
            let text = doc.take_text(&take_id).unwrap_or_default();
            for t in doc.take_tokens(&take_id) {
                tokens.push(IndexedToken {
                    block_id: host_block_id.to_string(),
                    take_id: take_id.clone(),
                    ordinal,
                    kind: t.kind.as_str().to_string(),
                    text: t.text,
                    norm: t.norm,
                    start: t.start,
                    end: t.end,
                    embedded: true,
                });
                ordinal += 1;
            }
            texts.push(text.clone());
            let nested: Vec<Reference> = extract_references(&text)
                .into_iter()
                .filter(|r| r.embed)
                .collect();
            for r in nested {
                self.collect_embed_for_index(
                    &target_note_id,
                    block_id,
                    &r,
                    visited,
                    depth + 1,
                    texts,
                    tokens,
                )?;
            }
        }
        visited.remove(&key);
        Ok(())
    }

    /// Base indexed note: own body, links (with anchors), blocks, tokens.
    pub(crate) fn indexed_note_base(&self, doc: &NoteDoc) -> Result<IndexedNote> {
        let meta = doc.meta()?;
        let body = projector::render_body(doc);
        let full = projector::render_note(doc)?;
        let mut link_counts: BTreeMap<(String, String, String, Option<String>), usize> =
            BTreeMap::new();
        for reference in extract_references(&body) {
            let target_raw = reference.index_target(&meta.id);
            let target_key = reference.index_key(&meta.id);
            let kind = reference.link_kind().to_string();
            let anchor = reference.anchor.as_ref().map(|a| a.key());
            *link_counts
                .entry((target_key, target_raw, kind, anchor))
                .or_insert(0) += 1;
        }
        for rel in extract_frontmatter_relations(&meta.extra) {
            let key = rel.target.to_lowercase();
            *link_counts
                .entry((key, rel.target.clone(), rel.kind.clone(), None))
                .or_insert(0) += 1;
        }
        // W64 — a quote thought cites its source: each block's source_refs
        // becomes an "evidence" edge from this stream to the source's note, so
        // the graph carries the borrowed passage back to where it came from.
        {
            let sources = crate::sources::load_sources(self.root());
            if !sources.is_empty() {
                let by_id: std::collections::HashMap<&str, &str> = sources
                    .iter()
                    .map(|s| (s.id.as_str(), s.note_id.as_str()))
                    .collect();
                for block_meta in doc.blocks().values() {
                    for r in &block_meta.source_refs {
                        let Some(note_id) = by_id.get(r.source_id.as_str()) else {
                            continue;
                        };
                        if *note_id == meta.id {
                            continue;
                        }
                        *link_counts
                            .entry((
                                note_id.to_lowercase(),
                                (*note_id).to_string(),
                                "evidence".to_string(),
                                None,
                            ))
                            .or_insert(0) += 1;
                    }
                }
            }
        }
        let links = link_counts
            .into_iter()
            .map(
                |((target_key, target_raw, kind, anchor), count)| IndexedLink {
                    target_key,
                    target_raw,
                    kind,
                    anchor,
                    count,
                },
            )
            .collect();
        let blocks_meta = doc.blocks();
        let choices = doc.choices();
        let order = doc.order();
        let mut blocks = Vec::with_capacity(order.len());
        let mut tokens = Vec::new();
        let mut block_texts = Vec::with_capacity(order.len());
        for (position, block_id) in order.iter().enumerate() {
            let (parent, order_key, kind, created_at, updated_at) = match blocks_meta.get(block_id) {
                Some(m) => (
                    m.parent.clone(),
                    m.order_key.clone(),
                    m.kind.as_str().to_string(),
                    m.created_at,
                    m.updated_at,
                ),
                None => (None, String::new(), "plain".to_string(), 0, 0),
            };
            blocks.push(IndexedBlock {
                id: block_id.clone(),
                parent,
                order_key,
                position,
            });
            let Some(take_id) = history::chosen_take(&blocks_meta, &choices, block_id) else {
                continue;
            };
            let text = doc.take_text(&take_id).unwrap_or_default();
            block_texts.push(IndexedBlockText {
                block_id: block_id.clone(),
                take_id: take_id.clone(),
                text,
                kind,
                created_at,
                updated_at,
            });
            for (ordinal, t) in doc.take_tokens(&take_id).into_iter().enumerate() {
                tokens.push(IndexedToken {
                    block_id: block_id.clone(),
                    take_id: take_id.clone(),
                    ordinal,
                    kind: t.kind.as_str().to_string(),
                    text: t.text,
                    norm: t.norm,
                    start: t.start,
                    end: t.end,
                    embedded: false,
                });
            }
        }
        let mut moment_ms: Vec<i64> = doc.moments().iter().map(|m| m.created_at).collect();
        moment_ms.extend(doc.note_moments().iter().map(|m| m.created_at));
        moment_ms.sort_unstable();
        moment_ms.dedup();
        let inline_tags = crate::tags::normalize_tags(
            tokens
                .iter()
                .filter(|t| t.kind == "tag" && !t.embedded)
                .map(|t| t.norm.clone()),
        );
        let mut note_moment_ms: Vec<i64> = doc.note_moments().iter().map(|m| m.created_at).collect();
        note_moment_ms.sort_unstable();
        note_moment_ms.dedup();
        Ok(IndexedNote {
            id: meta.id.clone(),
            path: meta.path.clone(),
            title: meta.title.clone(),
            body,
            tags: meta.tags.clone(),
            inline_tags,
            aliases: meta.aliases.clone(),
            note_type: meta.note_type.clone(),
            created: meta.created.clone(),
            updated: meta.updated.clone(),
            created_ms: meta.created_ms,
            updated_ms: meta.updated_ms,
            extra: meta.extra.clone(),
            moment_ms,
            note_moment_ms,
            content_hash: sha256_hex(full.as_bytes()),
            links,
            blocks,
            tokens,
            block_texts,
        })
    }

    // ----- takes & lenses (W5) ------------------------------------------

    /// Branch a take: create a new take that inherits `from_take`'s text
    /// (the chosen take when omitted), choose it, and record its origin
    /// moment. The source take is untouched.
    pub fn branch_take(
        &mut self,
        note_query: &str,
        block_query: &str,
        from_take: Option<&str>,
        label: Option<&str>,
    ) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let mut meta = doc
            .blocks()
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let chosen = history::chosen_take(&doc.blocks(), &doc.choices(), &block_id)
            .unwrap_or_else(|| meta.default_take.clone());
        let source_id = match from_take.map(str::trim).filter(|s| !s.is_empty()) {
            Some(q) => resolve_take_id(&meta, q)?,
            None => chosen,
        };
        let text = doc.take_text(&source_id).unwrap_or_default();
        let now = now_ms();
        let take_id = new_prefixed("tak_");
        let fan_position = meta
            .takes
            .iter()
            .map(|t| t.fan_position + 1)
            .max()
            .unwrap_or(0);
        let mut take = TakeMeta::new(&take_id, now, fan_position);
        take.label = label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        take.parent_take_id = Some(source_id);
        meta.takes.push(take);
        meta.updated_at = now;
        doc.put_block_meta(&meta)?;
        doc.set_take_text(&take_id, &text)?;
        doc.set_choice(&block_id, &take_id)?;
        history::append_take_moment(
            &doc,
            &block_id,
            &take_id,
            &text,
            MomentKind::Auto,
            Some("branched"),
            now,
        )?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }

    /// Create a new blank take for a block (a distinct gesture from
    /// branching): empty text, no parent, chosen so typing lands in it.
    pub fn new_blank_take(
        &mut self,
        note_query: &str,
        block_query: &str,
        label: Option<&str>,
    ) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let mut meta = doc
            .blocks()
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let now = now_ms();
        let take_id = new_prefixed("tak_");
        let fan_position = meta
            .takes
            .iter()
            .map(|t| t.fan_position + 1)
            .max()
            .unwrap_or(0);
        let mut take = TakeMeta::new(&take_id, now, fan_position);
        take.label = label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        meta.takes.push(take);
        meta.updated_at = now;
        doc.put_block_meta(&meta)?;
        doc.set_take_text(&take_id, "")?;
        doc.set_choice(&block_id, &take_id)?;
        history::append_take_moment(
            &doc,
            &block_id,
            &take_id,
            "",
            MomentKind::Auto,
            Some("new blank take"),
            now,
        )?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }

    /// Choose which take a block shows (the choice lives on the pointer;
    /// choosing writes no history).
    pub fn choose_take(
        &mut self,
        note_query: &str,
        block_query: &str,
        take_query: &str,
    ) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let mut meta = doc
            .blocks()
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let take_id = resolve_take_id(&meta, take_query)?;
        let now = now_ms();
        doc.set_choice(&block_id, &take_id)?;
        meta.updated_at = now;
        if let Some(t) = meta.take_mut(&take_id) {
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

    /// Label or unlabel a take.
    pub fn label_take(
        &mut self,
        note_query: &str,
        block_query: &str,
        take_query: &str,
        label: Option<&str>,
    ) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let mut meta = doc
            .blocks()
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let take_id = resolve_take_id(&meta, take_query)?;
        let now = now_ms();
        if let Some(t) = meta.take_mut(&take_id) {
            t.label = label
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            t.updated_at = now;
        }
        doc.put_block_meta(&meta)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }

    /// Named choice-sets (lenses) saved on the note.
    pub fn lenses(&mut self, note_query: &str) -> Result<Vec<Lens>> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        Ok(doc.lenses())
    }

    /// Save the note's current reading as a named lens. Overrides are the
    /// blocks whose chosen take differs from the block's default take; a
    /// block without an override follows the note's default take when the
    /// lens is applied.
    pub fn save_lens(&mut self, note_query: &str, name: &str) -> Result<Lens> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AswatthaError::InvalidArgument(
                "a lens needs a name".into(),
            ));
        }
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let order = doc.order();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let mut lens_choices = BTreeMap::new();
        for block_id in &order {
            let Some(meta) = blocks.get(block_id) else {
                continue;
            };
            let chosen = history::chosen_take(&blocks, &choices, block_id)
                .unwrap_or_else(|| meta.default_take.clone());
            if chosen != meta.default_take {
                lens_choices.insert(block_id.clone(), chosen);
            }
        }
        let now = now_ms();
        let lens = Lens {
            id: new_prefixed("lens_"),
            name: name.to_string(),
            choices: lens_choices,
            created_at: now,
        };
        doc.put_lens(&lens)?;
        doc.commit();
        self.save_doc(&doc)?;
        Ok(lens)
    }

    /// Apply a saved lens: overridden blocks switch to the lens's take,
    /// un-overridden blocks follow their default take. `"default"` resets
    /// every block to its default take.
    pub fn apply_lens(&mut self, note_query: &str, lens_query: &str) -> Result<NoteView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let order = doc.order();
        let blocks = doc.blocks();
        let q = lens_query.trim();
        if q.eq_ignore_ascii_case("default") {
            for block_id in &order {
                if let Some(meta) = blocks.get(block_id) {
                    doc.set_choice(block_id, &meta.default_take)?;
                }
            }
        } else {
            let lenses = doc.lenses();
            let lens = lenses
                .iter()
                .find(|l| l.id == q)
                .or_else(|| lenses.iter().find(|l| !q.is_empty() && l.id.starts_with(q)))
                .or_else(|| lenses.iter().find(|l| l.name.eq_ignore_ascii_case(q)))
                .ok_or_else(|| AswatthaError::InvalidArgument(format!("lens not found: {lens_query}")))?;
            for block_id in &order {
                let Some(meta) = blocks.get(block_id) else {
                    continue;
                };
                let target = lens
                    .choices
                    .get(block_id)
                    .filter(|t| meta.take(t).is_some())
                    .cloned()
                    .unwrap_or_else(|| meta.default_take.clone());
                doc.set_choice(block_id, &target)?;
            }
        }
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.read_note(&id)
    }

    /// Fork (restore-as-copy): mint a new note from a version (or `now`)
    /// and record the fork on this note so the timeline can draw its branch.
    pub fn fork_note(
        &mut self,
        note_query: &str,
        version_query: Option<&str>,
    ) -> Result<NoteSummary> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let meta = doc.meta()?;
        let now = now_ms();
        let version = version_query
            .map(str::trim)
            .filter(|q| !q.is_empty() && !q.eq_ignore_ascii_case("now"));
        let (body, from_moment_id, from_label) = match version {
            Some(q) => {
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
                (
                    crate::markdown::render_blocks(&texts),
                    Some(nm.id.clone()),
                    nm.label.clone(),
                )
            }
            None => (projector::render_body(&doc), None, None),
        };
        let title = format!("{} (fork)", meta.title);
        let new = self.create_note(NewNote {
            title,
            body,
            note_type: meta.note_type.clone(),
            tags: meta.tags.clone(),
            ..Default::default()
        })?;
        let fork = Fork {
            id: new_prefixed("frk_"),
            note_id: new.id.clone(),
            title: new.title.clone(),
            from_moment_id,
            from_label,
            created_at: now,
        };
        doc.add_fork(&fork)?;
        doc.commit();
        self.save_doc(&doc)?;
        Ok(new)
    }

    /// Forks minted from this note.
    pub fn forks(&mut self, note_query: &str) -> Result<Vec<Fork>> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        Ok(doc.forks())
    }
}

// ----- free helpers -----------------------------------------------------

fn normalize_link_target_text(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Restore explicit block links from frontmatter `block_links`. Entries whose
/// from/to is missing or unknown are dropped with a warning.
fn parse_frontmatter_block_links(
    doc: &NoteDoc,
    raw: Option<&serde_json::Value>,
    warnings: &mut Vec<String>,
) -> Result<bool> {
    let Some(raw) = raw else {
        return Ok(false);
    };
    let Some(items) = raw.as_array() else {
        warnings.push("block_links frontmatter is not a list; ignored".to_string());
        return Ok(false);
    };
    let blocks = doc.blocks();
    let placed: HashSet<String> = doc.order().into_iter().collect();
    let mut any = false;
    for (idx, item) in items.iter().enumerate() {
        let from = item
            .get("from")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let to = item
            .get("to")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let kind_raw = item
            .get("type")
            .or_else(|| item.get("kind"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if from.is_empty() || to.is_empty() {
            warnings.push(format!("block_links[{idx}]: missing from/to; dropped"));
            continue;
        }
        let Some(kind) = EdgeKind::parse(kind_raw).filter(|k| k.is_block_link()) else {
            warnings.push(format!("block_links[{idx}]: unknown type “{kind_raw}”; dropped"));
            continue;
        };
        if from == to {
            warnings.push(format!("block_links[{idx}]: self link dropped"));
            continue;
        }
        if !blocks.contains_key(&from)
            || !blocks.contains_key(&to)
            || !placed.contains(&from)
            || !placed.contains(&to)
        {
            warnings.push(format!("block_links[{idx}]: block {from} → {to} not found; dropped"));
            continue;
        }
        crate::links::set_link(doc, &from, &to, kind, LinkOrigin::Explicit, None, None)?;
        any = true;
    }
    Ok(any)
}

pub(crate) fn normalize_block_kind(kind: BlockKind, text: &str) -> BlockKind {
    if block_heading(text).is_some() {
        BlockKind::Heading
    } else if kind == BlockKind::Heading {
        BlockKind::Plain
    } else {
        kind
    }
}

pub(crate) fn new_branch_anchor(
    parent_id: &str,
    tier: BranchTier,
    span: Option<(usize, usize)>,
) -> BranchAnchor {
    let (span_id, start, end) = match span {
        Some((s, e)) => (Some(new_prefixed("spn_")), Some(s), Some(e)),
        None => (None, None, None),
    };
    BranchAnchor {
        anchor_id: new_prefixed("anc_"),
        block_id: parent_id.to_string(),
        span_id,
        start,
        end,
        tier,
    }
}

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

/// Folder names that never appear in the note tree (metadata, attachments,
/// library sources, VCS and other hidden directories).
fn is_reserved_folder_name(name: &str) -> bool {
    if name.is_empty() || name.starts_with('.') {
        return true;
    }
    matches!(
        name.to_lowercase().as_str(),
        "attachments" | "assets" | "sources"
    )
}

/// Validate a single folder name (no separators, no traversal, not hidden).
fn validate_folder_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." {
        return Err(AswatthaError::InvalidArgument(
            "folder name cannot be empty".into(),
        ));
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(AswatthaError::InvalidArgument(format!(
            "folder name cannot contain slashes: {name}"
        )));
    }
    if name.starts_with('.') {
        return Err(AswatthaError::InvalidArgument(format!(
            "folder name cannot start with '.': {name}"
        )));
    }
    if is_reserved_folder_name(name) {
        return Err(AswatthaError::InvalidArgument(format!(
            "reserved folder name: {name}"
        )));
    }
    Ok(name.to_string())
}

/// Normalize a folder path relative to `notes/`. Rejects absolute paths,
/// traversal, hidden/reserved segments and empty names.
fn normalize_folder_path(input: &str) -> Result<String> {
    let raw = input.trim().replace('\\', "/");
    if raw.is_empty() {
        return Err(AswatthaError::InvalidArgument(
            "folder path cannot be empty".into(),
        ));
    }
    if raw.starts_with('/') {
        return Err(AswatthaError::InvalidArgument(format!(
            "folder path must be relative: {input}"
        )));
    }
    let trimmed = raw.trim_end_matches('/');
    let trimmed = trimmed.strip_prefix("./").unwrap_or(trimmed);
    let trimmed = if trimmed == "notes" {
        ""
    } else {
        trimmed.strip_prefix("notes/").unwrap_or(trimmed)
    };
    if trimmed.is_empty() {
        return Err(AswatthaError::InvalidArgument(
            "folder path cannot be empty".into(),
        ));
    }
    let mut segs = Vec::new();
    for seg in trimmed.split('/') {
        segs.push(validate_folder_name(seg)?);
    }
    Ok(segs.join("/"))
}

/// Path spellings that can address a note in a wiki-link, paired old → new:
/// with/without `.md` and with/without the `notes/` prefix.
fn path_variants(old_path: &str, new_path: &str) -> Vec<(String, String)> {
    let old_norm = old_path.replace('\\', "/");
    let new_norm = new_path.replace('\\', "/");
    let old_no_ext = old_norm.strip_suffix(".md").unwrap_or(&old_norm).to_string();
    let new_no_ext = new_norm.strip_suffix(".md").unwrap_or(&new_norm).to_string();
    let old_rel = old_norm.strip_prefix("notes/").unwrap_or(&old_norm).to_string();
    let new_rel = new_norm.strip_prefix("notes/").unwrap_or(&new_norm).to_string();
    let old_rel_no_ext = old_rel.strip_suffix(".md").unwrap_or(&old_rel).to_string();
    let new_rel_no_ext = new_rel.strip_suffix(".md").unwrap_or(&new_rel).to_string();
    vec![
        (old_norm.clone(), new_norm.clone()),
        (old_no_ext, new_no_ext),
        (old_rel, new_rel),
        (old_rel_no_ext, new_rel_no_ext),
    ]
}

fn collect_folders(dir: &Path, prefix: &str, out: &mut Vec<String>) -> Result<()> {
    if !dir.exists() {
        return Ok(());
    }
    let mut entries: Vec<_> = std::fs::read_dir(dir)?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_reserved_folder_name(&name) {
            continue;
        }
        let ft = entry.file_type()?;
        if ft.is_dir() {
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            out.push(rel.clone());
            collect_folders(&entry.path(), &rel, out)?;
        }
    }
    Ok(())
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

pub(crate) fn resolve_block_id(doc: &NoteDoc, query: &str) -> Result<String> {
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

pub(crate) fn resolve_any_block_id(doc: &NoteDoc, query: &str) -> Result<String> {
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

fn resolve_take_id(meta: &BlockMeta, query: &str) -> Result<String> {
    let q = query.trim();
    if meta.takes.iter().any(|t| t.id == q) {
        return Ok(q.to_string());
    }
    if q.is_empty() {
        return Err(AswatthaError::TakeNotFound(query.to_string()));
    }
    let matches: Vec<&TakeMeta> = meta.takes.iter().filter(|t| t.id.starts_with(q)).collect();
    match matches.len() {
        1 => Ok(matches[0].id.clone()),
        0 => Err(AswatthaError::TakeNotFound(query.to_string())),
        _ => Err(AswatthaError::InvalidArgument(format!(
            "ambiguous take id prefix: {query}"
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
    all_links: &[BlockLinkView],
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
    let depth = crate::projector::block_depth(blocks, block_id);
    Some(BlockView {
        id: block_id.to_string(),
        position,
        take_id: chosen,
        text,
        takes,
        moment_count,
        updated_at: meta.updated_at,
        parent: meta.parent.clone(),
        depth,
        order_key: meta.order_key.clone(),
        kind: meta.kind,
        step: meta.step,
        branch_of: meta.branch_of.clone(),
        links: crate::links::links_for_block(all_links, block_id),
        source_refs: meta.source_refs.clone(),
        section: meta.section.clone(),
        synthesis: meta.synthesis.clone(),
    })
}
