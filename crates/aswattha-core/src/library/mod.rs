//! The book library, on the BookOrbit + Calibre model.
//!
//! * On disk: `<vault>/Library/<Author>/<Title> (<id>)/` holding the book
//!   file (`<Title> - <Author>.<ext>`), `cover.jpg` and a Calibre-compatible
//!   `metadata.opf`.
//! * Index: `<vault>/Library/metadata.db` (SQLite) with `books`, `authors`,
//!   `series`, `tags`, `identifiers`, `formats`, `collections`, `book_status`,
//!   `progress` and `highlights`.
//! * Import: EPUB package OPF, PDF Info/XMP metadata, cover extraction,
//!   KOReader partial-MD5 fingerprint and hash/ISBN/title-author dedupe.
//! * Reading state: BookOrbit's eight statuses with auto derivation from
//!   progress (reading at 0.25%, finished at 98%) and manual override.

pub mod extract;
pub mod opf;
pub mod read;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{AswatthaError, Result};
use crate::ulid::{new_prefixed, now_ms};

use extract::{extract_metadata, extension_of, is_content_format, partial_md5, sanitize_component, sort_title_for, write_cover, ExtractedMeta};
use opf::{render_opf, OpfRecord};

pub const LIBRARY_DIR: &str = "Library";
pub const LIBRARY_DB: &str = "metadata.db";
pub const SCHEMA_VERSION: i64 = 3;

pub const READ_STATUSES: &[&str] = &["unread", "want_to_read", "reading", "on_hold", "rereading", "read", "skimmed", "abandoned"];
pub const READING_THRESHOLD: f64 = 0.25;
pub const FINISH_THRESHOLD: f64 = 98.0;
/// Highlight styles. W96 adds the page-annotation kinds: ink strokes, sticky
/// notes and the snapshot crops sent to a board (their geometry rides in the
/// locator, so they carry no quoted text of their own).
pub const HIGHLIGHT_STYLES: &[&str] = &["highlight", "underline", "strikethrough", "squiggly", "ink", "note", "snapshot"];
pub const FORMAT_PRIORITY: &[&str] = &["epub", "pdf", "mobi", "azw3", "azw", "fb2", "cbz", "cbr", "cb7"];

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS library_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS series (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  sort_name TEXT COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS authors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  sort_name TEXT COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT 'Unknown' COLLATE NOCASE,
  sort_title TEXT COLLATE NOCASE,
  subtitle TEXT,
  description TEXT,
  publisher TEXT,
  published_date TEXT,
  published_year INTEGER,
  language TEXT,
  page_count INTEGER,
  series_id INTEGER REFERENCES series(id) ON DELETE SET NULL,
  series_index REAL,
  rating INTEGER CHECK (rating IS NULL OR (rating >= 1 AND rating <= 10)),
  isbn10 TEXT,
  isbn13 TEXT,
  path TEXT NOT NULL DEFAULT '',
  cover TEXT,
  cover_updated_at INTEGER,
  primary_format TEXT,
  added_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present', 'missing')),
  source TEXT NOT NULL DEFAULT 'import'
);
CREATE TABLE IF NOT EXISTS book_authors (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (book_id, author_id)
);
CREATE TABLE IF NOT EXISTS book_tags (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, tag_id)
);
CREATE TABLE IF NOT EXISTS identifiers (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  type TEXT NOT NULL COLLATE NOCASE,
  value TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (book_id, type)
);
CREATE TABLE IF NOT EXISTS formats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  format TEXT NOT NULL COLLATE NOCASE,
  file_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  file_hash TEXT,
  role TEXT NOT NULL DEFAULT 'content' CHECK (role IN ('content', 'cover', 'metadata', 'supplement')),
  UNIQUE (book_id, format)
);
CREATE TABLE IF NOT EXISTS collections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS collection_books (
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (collection_id, book_id)
);
CREATE TABLE IF NOT EXISTS book_status (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','want_to_read','reading','on_hold','rereading','read','skimmed','abandoned')),
  source TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto','manual')),
  started_at INTEGER,
  finished_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS progress (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  percent REAL NOT NULL DEFAULT 0 CHECK (percent >= 0 AND percent <= 100),
  location TEXT,
  page INTEGER,
  updated_at INTEGER NOT NULL,
  last_read_at INTEGER
);
CREATE TABLE IF NOT EXISTS highlights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  note TEXT,
  color TEXT NOT NULL DEFAULT 'yellow',
  style TEXT NOT NULL DEFAULT 'highlight' CHECK (style IN ('highlight','underline','strikethrough','squiggly','ink','note','snapshot')),
  chapter TEXT,
  location TEXT,
  page INTEGER,
  starred INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_books_sort_title ON books(sort_title COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_books_series ON books(series_id);
CREATE INDEX IF NOT EXISTS idx_formats_book ON formats(book_id);
CREATE INDEX IF NOT EXISTS idx_formats_hash ON formats(file_hash);
CREATE INDEX IF NOT EXISTS idx_highlights_book ON highlights(book_id);
CREATE INDEX IF NOT EXISTS idx_collection_books_book ON collection_books(book_id);
CREATE INDEX IF NOT EXISTS idx_book_authors_author ON book_authors(author_id);
CREATE INDEX IF NOT EXISTS idx_book_tags_tag ON book_tags(tag_id);
"#;

// ----- public types ----------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookCard {
    pub id: i64,
    pub uuid: String,
    pub title: String,
    pub sort_title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub author_sort: String,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub tags: Vec<String>,
    pub formats: Vec<String>,
    pub primary_format: Option<String>,
    pub published_year: Option<i64>,
    pub language: Option<String>,
    pub page_count: Option<i64>,
    pub rating: Option<i64>,
    pub has_cover: bool,
    pub cover_updated_at: Option<i64>,
    pub status: String,
    pub status_source: String,
    pub progress: f64,
    pub last_read_at: Option<i64>,
    pub highlight_count: i64,
    pub collection_ids: Vec<i64>,
    pub added_at: i64,
    pub updated_at: i64,
    pub present: bool,
    pub file_hash: Option<String>,
    pub size_bytes: Option<i64>,
    pub path: String,
    pub file_name: Option<String>,
    pub isbn: Option<String>,
    /// Where the record came from: `import` for a book file, `shelf` for a
    /// title recognised from a Shelf Spin photo.
    #[serde(default = "default_book_source")]
    pub source: String,
}

fn default_book_source() -> String {
    "import".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookIdentifier {
    pub kind: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookFormatFile {
    pub format: String,
    pub file_path: String,
    pub size_bytes: i64,
    pub file_hash: Option<String>,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookStatus {
    pub status: String,
    pub source: String,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    pub updated_at: i64,
}

impl Default for BookStatus {
    fn default() -> Self {
        Self {
            status: "unread".into(),
            source: "auto".into(),
            started_at: None,
            finished_at: None,
            updated_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookProgress {
    pub percent: f64,
    pub location: Option<String>,
    pub page: Option<i64>,
    pub updated_at: i64,
    pub last_read_at: Option<i64>,
}

impl Default for BookProgress {
    fn default() -> Self {
        Self {
            percent: 0.0,
            location: None,
            page: None,
            updated_at: 0,
            last_read_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookHighlight {
    pub id: i64,
    pub book_id: i64,
    pub text: String,
    pub note: Option<String>,
    pub color: String,
    pub style: String,
    pub chapter: Option<String>,
    pub location: Option<String>,
    pub page: Option<i64>,
    pub starred: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookCollection {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    pub book_count: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookDetail {
    pub book: BookCard,
    pub description: Option<String>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub isbn10: Option<String>,
    pub isbn13: Option<String>,
    pub identifiers: Vec<BookIdentifier>,
    pub files: Vec<BookFormatFile>,
    pub collections: Vec<BookCollection>,
    pub status: BookStatus,
    pub progress: BookProgress,
    pub highlights: Vec<BookHighlight>,
    pub metadata_opf: String,
    pub cover_path: Option<String>,
    pub relative_path: String,
    pub absolute_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FacetCount {
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LibraryStats {
    pub books: i64,
    pub authors: i64,
    pub series: i64,
    pub tags: i64,
    pub collections: i64,
    pub highlights: i64,
    pub reading: i64,
    pub finished: i64,
    pub unread: i64,
    pub want_to_read: i64,
    pub formats: Vec<FacetCount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryView {
    pub books: Vec<BookCard>,
    pub total: i64,
    pub authors: Vec<FacetCount>,
    pub series: Vec<FacetCount>,
    pub tags: Vec<FacetCount>,
    pub collections: Vec<BookCollection>,
    pub statuses: Vec<FacetCount>,
    pub formats: Vec<FacetCount>,
    pub stats: LibraryStats,
    pub library_path: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BookFilter {
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub series: Option<String>,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub collection: Option<i64>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub sort: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportResult {
    pub filename: String,
    pub status: String,
    pub book_id: Option<i64>,
    pub title: Option<String>,
    pub duplicate_of: Option<i64>,
    pub reason: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ImportReport {
    pub added: i64,
    pub duplicates: i64,
    pub errors: i64,
    #[serde(default)]
    pub cancelled: i64,
    pub results: Vec<ImportResult>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BookPatch {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub authors: Option<Vec<String>>,
    #[serde(default)]
    pub series: Option<String>,
    #[serde(default)]
    pub series_index: Option<f64>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub published_date: Option<String>,
    #[serde(default)]
    pub published_year: Option<i64>,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub isbn10: Option<String>,
    #[serde(default)]
    pub isbn13: Option<String>,
    #[serde(default)]
    pub rating: Option<i64>,
    #[serde(default)]
    pub page_count: Option<i64>,
    #[serde(default)]
    pub sort_title: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct NewHighlightInput {
    pub book_id: i64,
    pub text: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub style: Option<String>,
    #[serde(default)]
    pub chapter: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub page: Option<i64>,
    #[serde(default)]
    pub starred: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct HighlightPatch {
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub style: Option<String>,
    #[serde(default)]
    pub chapter: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub page: Option<i64>,
    #[serde(default)]
    pub starred: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoverData {
    pub mime: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ScanReport {
    pub adopted: i64,
    pub formats_added: i64,
    pub marked_missing: i64,
    pub restored: i64,
    pub folders_scanned: i64,
}

/// v2 — the highlights table's CHECK learns the page-annotation styles (ink,
/// note, snapshot). SQLite cannot drop a constraint, so the table is rebuilt
/// with every row carried over.
fn migrate_books_source(conn: &Connection) -> Result<()> {
    let has = conn
        .prepare("PRAGMA table_info(books)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|name| name == "source");
    if !has {
        conn.execute_batch("ALTER TABLE books ADD COLUMN source TEXT NOT NULL DEFAULT 'import';")?;
    }
    Ok(())
}

fn migrate_highlights_v2(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "BEGIN;
         DROP TABLE IF EXISTS highlights_v2;
         CREATE TABLE highlights_v2 (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
           text TEXT NOT NULL,
           note TEXT,
           color TEXT NOT NULL DEFAULT 'yellow',
           style TEXT NOT NULL DEFAULT 'highlight' CHECK (style IN ('highlight','underline','strikethrough','squiggly','ink','note','snapshot')),
           chapter TEXT,
           location TEXT,
           page INTEGER,
           starred INTEGER NOT NULL DEFAULT 0,
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL
         );
         INSERT INTO highlights_v2 (id, book_id, text, note, color, style, chapter, location, page, starred, created_at, updated_at)
           SELECT id, book_id, text, note, color, style, chapter, location, page, starred, created_at, updated_at FROM highlights;
         DROP TABLE highlights;
         ALTER TABLE highlights_v2 RENAME TO highlights;
         CREATE INDEX IF NOT EXISTS idx_highlights_book ON highlights(book_id);
         COMMIT;",
    )?;
    Ok(())
}

// ----- library handle --------------------------------------------------------

#[derive(Debug, Clone)]
pub struct BookLibrary {
    root: PathBuf,
}

impl BookLibrary {
    pub fn open(vault_root: &Path) -> Result<Self> {
        let root = vault_root.join(LIBRARY_DIR);
        fs::create_dir_all(&root)?;
        let conn = Connection::open(root.join(LIBRARY_DB))?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.execute_batch(SCHEMA_SQL)?;
        let version: Option<String> = conn
            .query_row("SELECT value FROM library_meta WHERE key = 'schema_version'", [], |r| r.get(0))
            .optional()?;
        match version {
            None => {
                conn.execute(
                    "INSERT OR REPLACE INTO library_meta(key, value) VALUES ('schema_version', ?1)",
                    params![SCHEMA_VERSION.to_string()],
                )?;
                conn.execute(
                    "INSERT OR IGNORE INTO library_meta(key, value) VALUES ('created_at', ?1)",
                    params![now_ms().to_string()],
                )?;
            }
            Some(v) => {
                let vnum = v.parse::<i64>().unwrap_or(0);
                if vnum < SCHEMA_VERSION {
                    if vnum < 2 {
                        migrate_highlights_v2(&conn)?;
                    }
                    if vnum < 3 {
                        migrate_books_source(&conn)?;
                    }
                    conn.execute(
                        "INSERT OR REPLACE INTO library_meta(key, value) VALUES ('schema_version', ?1)",
                        params![SCHEMA_VERSION.to_string()],
                    )?;
                }
            }
        }
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    // ----- shelf spin -------------------------------------------------------

    /// Every book already in the library, in the shape the shelf matcher uses.
    pub fn shelf_candidates(&self) -> Result<Vec<crate::shelf::ShelfCandidate>> {
        let conn = self.conn()?;
        let cards = load_cards(&conn)?;
        Ok(cards
            .into_iter()
            .map(|c| crate::shelf::ShelfCandidate {
                title: c.title,
                author: c.authors.first().cloned().unwrap_or_default(),
                book_id: Some(c.id),
                source: "library".into(),
            })
            .collect())
    }

    /// File one title recognised from a shelf photo as a library book
    /// (`source = 'shelf'`). A title already in the library is returned as-is —
    /// the shelf never duplicates a book. Returns `(id, created)`.
    pub fn add_shelf_book(&self, title: &str, author: &str) -> Result<(i64, bool)> {
        let title = title.trim();
        if title.is_empty() {
            return Err(AswatthaError::InvalidArgument("a shelf book needs a title".into()));
        }
        let author = author.trim();
        let conn = self.conn()?;
        let cards = load_cards(&conn)?;
        let wanted = crate::shelf::normalise_title(title);
        if let Some(hit) = cards.iter().find(|c| crate::shelf::normalise_title(&c.title) == wanted) {
            return Ok((hit.id, false));
        }
        if let Some(hit) = cards.iter().find(|c| crate::shelf::title_score(title, &c.title) >= 0.9) {
            return Ok((hit.id, false));
        }
        let now = now_ms();
        let uuid = new_prefixed("bk_");
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO books (uuid, title, sort_title, added_at, updated_at, status, source, path) VALUES (?1, ?2, ?3, ?4, ?4, 'present', 'shelf', '')",
            params![uuid, title, sort_title_for(title), now],
        )?;
        let id = tx.last_insert_rowid();
        if !author.is_empty() {
            let author_id = upsert_author(&tx, author, &extract::author_sort_name(author))?;
            tx.execute(
                "INSERT OR IGNORE INTO book_authors (book_id, author_id, position) VALUES (?1, ?2, 0)",
                params![id, author_id],
            )?;
        }
        write_opf_for(&tx, &self.root, id)?;
        tx.commit()?;
        Ok((id, true))
    }

    fn conn(&self) -> Result<Connection> {
        let conn = Connection::open(self.root.join(LIBRARY_DB))?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.busy_timeout(std::time::Duration::from_millis(3000))?;
        Ok(conn)
    }

    // ----- reading ----------------------------------------------------------

    pub fn view(&self, filter: &BookFilter) -> Result<LibraryView> {
        let conn = self.conn()?;
        let all = load_cards(&conn)?;
        let collections = load_collections(&conn)?;

        let authors = facet_counts(all.iter().flat_map(|b| b.authors.iter().cloned()));
        let series = facet_counts(all.iter().filter_map(|b| b.series.clone()));
        let tags = facet_counts(all.iter().flat_map(|b| b.tags.iter().cloned()));
        let formats = facet_counts(all.iter().flat_map(|b| b.formats.iter().map(|f| f.to_uppercase())));
        let statuses = facet_counts(all.iter().map(|b| b.status.clone()));

        let mut stats = LibraryStats {
            books: all.len() as i64,
            authors: authors.len() as i64,
            series: series.len() as i64,
            tags: tags.len() as i64,
            collections: collections.len() as i64,
            highlights: all.iter().map(|b| b.highlight_count).sum(),
            formats: formats.clone(),
            ..Default::default()
        };
        for b in &all {
            match b.status.as_str() {
                "reading" | "rereading" => stats.reading += 1,
                "read" => stats.finished += 1,
                "unread" => stats.unread += 1,
                "want_to_read" => stats.want_to_read += 1,
                _ => {}
            }
        }

        let query = filter.query.as_deref().map(|q| q.trim().to_lowercase()).filter(|q| !q.is_empty());
        let mut books: Vec<BookCard> = all
            .into_iter()
            .filter(|b| {
                if let Some(a) = filter.author.as_deref().filter(|s| !s.is_empty()) {
                    if !b.authors.iter().any(|x| x.eq_ignore_ascii_case(a)) {
                        return false;
                    }
                }
                if let Some(s) = filter.series.as_deref().filter(|s| !s.is_empty()) {
                    if b.series.as_deref().map(|x| x.eq_ignore_ascii_case(s)) != Some(true) {
                        return false;
                    }
                }
                if let Some(t) = filter.tag.as_deref().filter(|s| !s.is_empty()) {
                    if !b.tags.iter().any(|x| x.eq_ignore_ascii_case(t)) {
                        return false;
                    }
                }
                if let Some(c) = filter.collection {
                    if !b.collection_ids.contains(&c) {
                        return false;
                    }
                }
                if let Some(s) = filter.status.as_deref().filter(|s| !s.is_empty()) {
                    if b.status != s {
                        return false;
                    }
                }
                if let Some(f) = filter.format.as_deref().filter(|s| !s.is_empty()) {
                    if !b.formats.iter().any(|x| x.eq_ignore_ascii_case(f)) {
                        return false;
                    }
                }
                if let Some(q) = &query {
                    let hay = format!(
                        "{} {} {} {} {} {} {}",
                        b.title,
                        b.subtitle.clone().unwrap_or_default(),
                        b.authors.join(" "),
                        b.series.clone().unwrap_or_default(),
                        b.tags.join(" "),
                        b.primary_format.clone().unwrap_or_default(),
                        b.isbn.clone().unwrap_or_default()
                    )
                    .to_lowercase();
                    if !hay.contains(q) {
                        return false;
                    }
                }
                true
            })
            .collect();

        sort_books(&mut books, filter.sort.as_deref().unwrap_or("title"));

        Ok(LibraryView {
            total: books.len() as i64,
            books,
            authors,
            series,
            tags,
            collections,
            statuses,
            formats,
            stats,
            library_path: self.root.display().to_string(),
        })
    }

    pub fn detail(&self, id: i64) -> Result<BookDetail> {
        let conn = self.conn()?;
        self.detail_with(&conn, id)
    }

    fn detail_with(&self, conn: &Connection, id: i64) -> Result<BookDetail> {
        let cards = load_cards(conn)?;
        let book = cards
            .into_iter()
            .find(|b| b.id == id)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("book not found: {id}")))?;
        #[allow(clippy::type_complexity)]
        let (description, publisher, published_date, isbn10, isbn13): (Option<String>, Option<String>, Option<String>, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT description, publisher, published_date, isbn10, isbn13 FROM books WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?;
        let mut stmt = conn.prepare("SELECT type, value FROM identifiers WHERE book_id = ?1 ORDER BY type")?;
        let identifiers = stmt
            .query_map(params![id], |r| {
                Ok(BookIdentifier {
                    kind: r.get(0)?,
                    value: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut fstmt = conn.prepare("SELECT format, file_path, size_bytes, file_hash, role FROM formats WHERE book_id = ?1 ORDER BY id")?;
        let files = fstmt
            .query_map(params![id], |r| {
                Ok(BookFormatFile {
                    format: r.get(0)?,
                    file_path: r.get(1)?,
                    size_bytes: r.get(2)?,
                    file_hash: r.get(3)?,
                    role: r.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let status = load_status(conn, id)?.unwrap_or_default();
        let progress = load_progress(conn, id)?.unwrap_or_default();
        let highlights = load_highlights(conn, id)?;
        let book_collections: Vec<BookCollection> = load_collections(conn)?
            .into_iter()
            .filter(|c| book.collection_ids.contains(&c.id))
            .collect();
        let cover_path = conn
            .query_row("SELECT cover FROM books WHERE id = ?1", params![id], |r| r.get::<_, Option<String>>(0))?
            .map(|c| format!("{}/{}", book.path, c));
        let relative_path = format!("{LIBRARY_DIR}/{}", book.path);
        let absolute_path = self.root.join(&book.path).display().to_string();
        let metadata_opf = format!("{relative_path}/metadata.opf");
        Ok(BookDetail {
            book,
            description,
            publisher,
            published_date,
            isbn10,
            isbn13,
            identifiers,
            files,
            collections: book_collections,
            status,
            progress,
            highlights,
            metadata_opf,
            cover_path,
            relative_path,
            absolute_path,
        })
    }

    pub fn cover(&self, book_id: i64) -> Result<Option<CoverData>> {
        let conn = self.conn()?;
        let row: Option<(String, Option<String>)> = conn
            .query_row("SELECT path, cover FROM books WHERE id = ?1", params![book_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        let Some((path, Some(cover))) = row else {
            return Ok(None);
        };
        let file = self.root.join(&path).join(&cover);
        let Ok(bytes) = fs::read(&file) else {
            return Ok(None);
        };
        let mime = match extension_of(&cover).as_str() {
            "png" => "image/png",
            "webp" => "image/webp",
            "gif" => "image/gif",
            _ => "image/jpeg",
        };
        Ok(Some(CoverData {
            mime: mime.into(),
            data_base64: base64_encode(&bytes),
        }))
    }

    // ----- import -----------------------------------------------------------

    pub fn import_path(&self, path: &Path) -> ImportResult {
        self.import_path_cancellable(path, None)
    }

    fn import_path_cancellable(&self, path: &Path, cancel: Option<&AtomicBool>) -> ImportResult {
        let filename = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| path.display().to_string());
        if cancelled(cancel) {
            return cancelled_result(filename);
        }
        match fs::read(path) {
            Ok(bytes) => self.import_bytes_cancellable(&filename, &bytes, cancel),
            Err(e) => ImportResult {
                filename,
                status: "error".into(),
                book_id: None,
                title: None,
                duplicate_of: None,
                reason: None,
                message: Some(format!("could not read file: {e}")),
            },
        }
    }

    pub fn import_paths(&self, paths: &[String]) -> ImportReport {
        self.import_paths_cancellable(paths, None)
    }

    pub fn import_paths_cancellable(&self, paths: &[String], cancel: Option<&AtomicBool>) -> ImportReport {
        let mut report = ImportReport::default();
        for (index, p) in paths.iter().enumerate() {
            if cancelled(cancel) {
                for rest in &paths[index..] {
                    let res = cancelled_result(filename_of(Path::new(rest)));
                    tally(&mut report, &res);
                    report.results.push(res);
                }
                break;
            }
            let res = self.import_path_cancellable(Path::new(p), cancel);
            tally(&mut report, &res);
            report.results.push(res);
        }
        report
    }

    pub fn import_bytes(&self, filename: &str, bytes: &[u8]) -> ImportResult {
        self.import_bytes_cancellable(filename, bytes, None)
    }

    pub fn import_bytes_cancellable(&self, filename: &str, bytes: &[u8], cancel: Option<&AtomicBool>) -> ImportResult {
        let base = filename.rsplit(['/', '\\']).next().unwrap_or(filename).to_string();
        let ext = extension_of(&base);
        if !is_content_format(&ext) {
            return ImportResult {
                filename: base,
                status: "error".into(),
                book_id: None,
                title: None,
                duplicate_of: None,
                reason: None,
                message: Some(format!("unsupported format .{ext} — books can be EPUB, PDF, MOBI, AZW3, FB2 or CBZ/CBR")),
            };
        }
        if bytes.is_empty() {
            return ImportResult {
                filename: base,
                status: "error".into(),
                book_id: None,
                title: None,
                duplicate_of: None,
                reason: None,
                message: Some("the file is empty".into()),
            };
        }
        let hash = partial_md5(bytes);
        let size = bytes.len() as i64;
        let meta = extract_metadata(&base, bytes);
        if cancelled(cancel) {
            return cancelled_result(base);
        }
        match self.import_extracted(&base, &ext, bytes, &meta, &hash, size) {
            Ok(ImportOutcome::Added { id, title }) => ImportResult {
                filename: base,
                status: "added".into(),
                book_id: Some(id),
                title: Some(title),
                duplicate_of: None,
                reason: None,
                message: None,
            },
            Ok(ImportOutcome::Duplicate { id, title, reason }) => ImportResult {
                filename: base,
                status: "duplicate".into(),
                book_id: Some(id),
                title: Some(title),
                duplicate_of: Some(id),
                reason: Some(reason),
                message: None,
            },
            Err(e) => ImportResult {
                filename: base,
                status: "error".into(),
                book_id: None,
                title: None,
                duplicate_of: None,
                reason: None,
                message: Some(e.to_string()),
            },
        }
    }

    fn import_extracted(
        &self,
        filename: &str,
        ext: &str,
        bytes: &[u8],
        meta: &ExtractedMeta,
        hash: &str,
        size: i64,
    ) -> Result<ImportOutcome> {
        let conn = self.conn()?;
        if let Some(hit) = find_duplicate(&conn, hash, size, meta)? {
            return Ok(ImportOutcome::Duplicate {
                id: hit.0,
                title: hit.1,
                reason: hit.2,
            });
        }
        let now = now_ms();
        let title = meta
            .title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| extract::parse_filename(filename).0);
        let first_author = meta
            .authors
            .first()
            .cloned()
            .unwrap_or_else(|| "Unknown Author".to_string());
        let uuid = new_prefixed("bk_");

        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO books (uuid, title, sort_title, added_at, updated_at, status) VALUES (?1, ?2, ?3, ?4, ?4, 'present')",
            params![uuid, title, meta.sort_title.clone().unwrap_or_else(|| sort_title_for(&title)), now],
        )?;
        let id = tx.last_insert_rowid();
        let rel_dir = format!(
            "{}/{} ({})",
            sanitize_component(&first_author),
            sanitize_component(&title),
            id
        );
        let stem = format!("{} - {}", sanitize_component(&title), sanitize_component(&first_author));
        let file_name = format!("{stem}.{ext}");

        let dir = self.root.join(&rel_dir);
        if let Err(e) = fs::create_dir_all(&dir) {
            let _ = tx.rollback();
            return Err(e.into());
        }
        if let Err(e) = fs::write(dir.join(&file_name), bytes) {
            let _ = fs::remove_dir_all(&dir);
            return Err(e.into());
        }
        let mut cover_name: Option<String> = None;
        if let Some(cover) = &meta.cover {
            match write_cover(&dir, cover) {
                Ok(name) => cover_name = Some(name),
                Err(_) => {
                    let _ = fs::remove_file(dir.join(format!("cover.{}", cover.ext)));
                }
            }
        }
        let result = (|| -> Result<()> {
            tx.execute(
                "UPDATE books SET title = ?1, sort_title = ?2, subtitle = ?3, description = ?4, publisher = ?5, published_date = ?6,
                 published_year = ?7, language = ?8, page_count = ?9, isbn10 = ?10, isbn13 = ?11, path = ?12, cover = ?13,
                 cover_updated_at = ?14, primary_format = ?15, updated_at = ?16 WHERE id = ?17",
                params![
                    title,
                    meta.sort_title.clone().unwrap_or_else(|| sort_title_for(&title)),
                    meta.subtitle.clone(),
                    meta.description.clone(),
                    meta.publisher.clone(),
                    meta.published_date.clone(),
                    meta.published_year,
                    meta.language.clone(),
                    meta.page_count,
                    meta.isbn10.clone(),
                    meta.isbn13.clone(),
                    rel_dir,
                    cover_name,
                    cover_name.as_ref().map(|_| now),
                    ext,
                    now,
                    id
                ],
            )?;
            tx.execute(
                "INSERT INTO formats (book_id, format, file_path, size_bytes, file_hash, role) VALUES (?1, ?2, ?3, ?4, ?5, 'content')",
                params![id, ext, file_name, size, hash],
            )?;
            link_metadata(&tx, id, meta)?;
            Ok(())
        })();
        if let Err(e) = result {
            let _ = tx.rollback();
            let _ = fs::remove_dir_all(&dir);
            return Err(e);
        }
        write_opf_for(&tx, &self.root, id)?;
        tx.commit()?;
        Ok(ImportOutcome::Added { id, title })
    }

    // ----- metadata edit + rename -------------------------------------------

    pub fn update_book(&self, id: i64, patch: &BookPatch) -> Result<BookDetail> {
        let conn = self.conn()?;
        let (old_title, old_path, old_series_id): (String, String, Option<i64>) = conn
            .query_row(
                "SELECT title, path, series_id FROM books WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("book not found: {id}")))?;
        let current_authors = load_author_names(&conn, id)?;
        let new_title = match patch.title.as_deref() {
            Some(t) if !t.trim().is_empty() => t.trim().to_string(),
            Some(_) => return Err(AswatthaError::InvalidArgument("a book needs a title".into())),
            None => old_title.clone(),
        };
        let new_authors: Vec<String> = match &patch.authors {
            Some(list) => {
                let mut seen = Vec::new();
                for a in list {
                    let t = a.trim();
                    if !t.is_empty() && !seen.iter().any(|x: &String| x.eq_ignore_ascii_case(t)) {
                        seen.push(t.to_string());
                    }
                }
                seen
            }
            None => current_authors.clone(),
        };
        let sort_title = patch
            .sort_title
            .as_deref()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| sort_title_for(&new_title));

        let now = now_ms();
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE books SET title = ?1, sort_title = ?2, updated_at = ?3 WHERE id = ?4",
            params![new_title, sort_title, now, id],
        )?;
        if let Some(v) = &patch.subtitle {
            set_opt_text(&tx, "subtitle", id, v)?;
        }
        if let Some(v) = &patch.description {
            set_opt_text(&tx, "description", id, v)?;
        }
        if let Some(v) = &patch.publisher {
            set_opt_text(&tx, "publisher", id, v)?;
        }
        if let Some(v) = &patch.published_date {
            set_opt_text(&tx, "published_date", id, v)?;
        }
        if let Some(v) = patch.published_year {
            if v <= 0 {
                tx.execute("UPDATE books SET published_year = NULL WHERE id = ?1", params![id])?;
            } else {
                tx.execute("UPDATE books SET published_year = ?1 WHERE id = ?2", params![v, id])?;
            }
        }
        if let Some(v) = &patch.language {
            set_opt_text(&tx, "language", id, v)?;
        }
        if let Some(v) = &patch.isbn10 {
            set_opt_text(&tx, "isbn10", id, v)?;
        }
        if let Some(v) = &patch.isbn13 {
            set_opt_text(&tx, "isbn13", id, v)?;
        }
        if let Some(v) = patch.rating {
            let rating = if v <= 0 { None } else { Some(v.clamp(1, 10)) };
            tx.execute("UPDATE books SET rating = ?1 WHERE id = ?2", params![rating, id])?;
        }
        if let Some(v) = patch.page_count {
            let pages = if v <= 0 { None } else { Some(v) };
            tx.execute("UPDATE books SET page_count = ?1 WHERE id = ?2", params![pages, id])?;
        }

        // Authors
        if patch.authors.is_some() {
            tx.execute("DELETE FROM book_authors WHERE book_id = ?1", params![id])?;
            for (i, name) in new_authors.iter().enumerate() {
                let author_id = upsert_author(&tx, name, &extract::author_sort_name(name))?;
                tx.execute(
                    "INSERT OR IGNORE INTO book_authors (book_id, author_id, position) VALUES (?1, ?2, ?3)",
                    params![id, author_id, i as i64],
                )?;
            }
        }

        // Tags
        if let Some(tags) = &patch.tags {
            tx.execute("DELETE FROM book_tags WHERE book_id = ?1", params![id])?;
            for tag in tags {
                let t = tag.trim();
                if t.is_empty() {
                    continue;
                }
                let tag_id = upsert_tag(&tx, t)?;
                tx.execute(
                    "INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?1, ?2)",
                    params![id, tag_id],
                )?;
            }
        }

        // Series
        let new_series_id: Option<i64> = match patch.series.as_deref() {
            Some("") => None,
            Some(name) if !name.trim().is_empty() => Some(upsert_series(&tx, name.trim())?),
            _ => old_series_id,
        };
        tx.execute(
            "UPDATE books SET series_id = ?1 WHERE id = ?2",
            params![new_series_id, id],
        )?;
        if new_series_id.is_none() {
            tx.execute("UPDATE books SET series_index = NULL WHERE id = ?1", params![id])?;
        } else if let Some(idx) = patch.series_index {
            let value = if idx > 0.0 { Some(idx) } else { None };
            tx.execute("UPDATE books SET series_index = ?1 WHERE id = ?2", params![value, id])?;
        } else if patch.series.is_some() && old_series_id != new_series_id {
            tx.execute("UPDATE books SET series_index = 1 WHERE id = ?1", params![id])?;
        }

        // Rename folder and file when title or first author changed (Calibre set_path).
        let first_author = new_authors.first().cloned().unwrap_or_else(|| "Unknown Author".to_string());
        let new_path = format!(
            "{}/{} ({})",
            sanitize_component(&first_author),
            sanitize_component(&new_title),
            id
        );
        let new_stem = format!(
            "{} - {}",
            sanitize_component(&new_title),
            sanitize_component(&first_author)
        );
        let old_dir = self.root.join(&old_path);
        let new_dir = self.root.join(&new_path);
        if new_path != old_path {
            if old_dir.exists() {
                if let Some(parent) = new_dir.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::rename(&old_dir, &new_dir)?;
                if let Some(old_parent) = old_dir.parent() {
                    if old_parent != self.root && old_parent.starts_with(&self.root) {
                        if let Ok(mut entries) = fs::read_dir(old_parent) {
                            if entries.next().is_none() {
                                let _ = fs::remove_dir(old_parent);
                            }
                        }
                    }
                }
            } else {
                fs::create_dir_all(&new_dir)?;
            }
            tx.execute("UPDATE books SET path = ?1 WHERE id = ?2", params![new_path, id])?;
        }
        let files: Vec<(String, String)> = {
            let mut stmt = tx.prepare("SELECT format, file_path FROM formats WHERE book_id = ?1")?;
            let rows = stmt
                .query_map(params![id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        for (format, old_file) in files {
            let new_file = format!("{new_stem}.{format}");
            if new_file != old_file {
                let from = new_dir.join(&old_file);
                let to = new_dir.join(&new_file);
                if from.exists() {
                    fs::rename(&from, &to)?;
                }
                tx.execute(
                    "UPDATE formats SET file_path = ?1 WHERE book_id = ?2 AND format = ?3",
                    params![new_file, id, format],
                )?;
            }
        }
        write_opf_for(&tx, &self.root, id)?;
        tx.commit()?;
        self.detail_with(&conn, id)
    }

    // ----- status + progress ------------------------------------------------

    pub fn set_status(&self, book_id: i64, status: &str, source: Option<&str>) -> Result<BookDetail> {
        let status = status.trim();
        if !READ_STATUSES.contains(&status) {
            return Err(AswatthaError::InvalidArgument(format!("unknown reading status: {status}")));
        }
        let source = match source.unwrap_or("manual") {
            "auto" => "auto",
            "manual" => "manual",
            other => return Err(AswatthaError::InvalidArgument(format!("unknown status source: {other}"))),
        };
        let conn = self.conn()?;
        ensure_book(&conn, book_id)?;
        let existing = load_status(&conn, book_id)?;
        let next = apply_status(existing.as_ref(), status, source, now_ms());
        upsert_status(&conn, book_id, &next)?;
        self.detail_with(&conn, book_id)
    }

    pub fn set_progress(&self, book_id: i64, percent: f64, location: Option<String>, page: Option<i64>) -> Result<BookDetail> {
        let conn = self.conn()?;
        ensure_book(&conn, book_id)?;
        let percent = if percent.is_finite() { percent.clamp(0.0, 100.0) } else { 0.0 };
        let existing_progress = load_progress(&conn, book_id)?;
        let location = location.or_else(|| existing_progress.as_ref().and_then(|p| p.location.clone()));
        let page = page.or_else(|| existing_progress.as_ref().and_then(|p| p.page));
        let now = now_ms();
        conn.execute(
            "INSERT INTO progress (book_id, percent, location, page, updated_at, last_read_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
             ON CONFLICT(book_id) DO UPDATE SET percent = excluded.percent, location = excluded.location, page = excluded.page,
             updated_at = excluded.updated_at, last_read_at = excluded.last_read_at",
            params![book_id, percent, location, page, now],
        )?;
        let derived = if percent >= FINISH_THRESHOLD {
            "read"
        } else if percent >= READING_THRESHOLD {
            "reading"
        } else {
            "unread"
        };
        let existing = load_status(&conn, book_id)?;
        let keep_manual = existing
            .as_ref()
            .is_some_and(|s| s.source == "manual" && (s.status != "want_to_read" || derived == "unread"));
        if !keep_manual && existing.as_ref().map(|s| s.status.as_str()) != Some(derived) {
            let next = apply_status(existing.as_ref(), derived, "auto", now);
            upsert_status(&conn, book_id, &next)?;
        }
        self.detail_with(&conn, book_id)
    }

    // ----- highlights -------------------------------------------------------

    pub fn add_highlight(&self, input: &NewHighlightInput) -> Result<BookHighlight> {
        let style = validate_style(input.style.as_deref())?;
        let text = input.text.trim();
        if text.is_empty() && !matches!(style.as_str(), "ink" | "snapshot") {
            return Err(AswatthaError::InvalidArgument("a highlight needs some text".into()));
        }
        let color = input.color.as_deref().map(|c| c.trim()).filter(|c| !c.is_empty()).unwrap_or("yellow").to_string();
        let conn = self.conn()?;
        ensure_book(&conn, input.book_id)?;
        let now = now_ms();
        conn.execute(
            "INSERT INTO highlights (book_id, text, note, color, style, chapter, location, page, starred, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![
                input.book_id,
                text,
                clean_opt(input.note.as_deref()),
                color,
                style,
                clean_opt(input.chapter.as_deref()),
                clean_opt(input.location.as_deref()),
                input.page,
                input.starred.unwrap_or(false) as i64,
                now
            ],
        )?;
        let id = conn.last_insert_rowid();
        load_highlight(&conn, id)
    }

    pub fn update_highlight(&self, id: i64, patch: &HighlightPatch) -> Result<BookHighlight> {
        let conn = self.conn()?;
        let current = load_highlight(&conn, id)?;
        let text = match patch.text.as_deref() {
            Some(t) if !t.trim().is_empty() => t.trim().to_string(),
            Some(_) => return Err(AswatthaError::InvalidArgument("a highlight needs some text".into())),
            None => current.text.clone(),
        };
        let color = patch
            .color
            .as_deref()
            .map(|c| c.trim())
            .filter(|c| !c.is_empty())
            .map(|c| c.to_string())
            .unwrap_or_else(|| current.color.clone());
        let style = match patch.style.as_deref() {
            Some(s) => validate_style(Some(s))?,
            None => current.style.clone(),
        };
        let note = match &patch.note {
            Some(n) => clean_opt(Some(n.as_str())),
            None => current.note.clone(),
        };
        let chapter = match &patch.chapter {
            Some(c) => clean_opt(Some(c.as_str())),
            None => current.chapter.clone(),
        };
        let location = match &patch.location {
            Some(l) => clean_opt(Some(l.as_str())),
            None => current.location.clone(),
        };
        let page = patch.page.or(current.page);
        let starred = patch.starred.unwrap_or(current.starred);
        conn.execute(
            "UPDATE highlights SET text = ?1, note = ?2, color = ?3, style = ?4, chapter = ?5, location = ?6, page = ?7, starred = ?8, updated_at = ?9 WHERE id = ?10",
            params![text, note, color, style, chapter, location, page, starred as i64, now_ms(), id],
        )?;
        load_highlight(&conn, id)
    }

    pub fn delete_highlight(&self, id: i64) -> Result<bool> {
        let conn = self.conn()?;
        let changed = conn.execute("DELETE FROM highlights WHERE id = ?1", params![id])?;
        Ok(changed > 0)
    }

    // ----- collections ------------------------------------------------------

    pub fn create_collection(&self, name: &str, description: Option<&str>) -> Result<BookCollection> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AswatthaError::InvalidArgument("a collection needs a name".into()));
        }
        let conn = self.conn()?;
        let exists: Option<i64> = conn
            .query_row("SELECT id FROM collections WHERE name = ?1 COLLATE NOCASE", params![name], |r| r.get(0))
            .optional()?;
        if exists.is_some() {
            return Err(AswatthaError::InvalidArgument(format!("a collection named “{name}” already exists")));
        }
        let now = now_ms();
        conn.execute(
            "INSERT INTO collections (name, description, created_at) VALUES (?1, ?2, ?3)",
            params![name, clean_opt(description), now],
        )?;
        let id = conn.last_insert_rowid();
        Ok(BookCollection {
            id,
            name: name.to_string(),
            description: clean_opt(description),
            book_count: 0,
            created_at: now,
        })
    }

    pub fn delete_collection(&self, id: i64) -> Result<bool> {
        let conn = self.conn()?;
        let changed = conn.execute("DELETE FROM collections WHERE id = ?1", params![id])?;
        Ok(changed > 0)
    }

    pub fn set_book_collections(&self, book_id: i64, collection_ids: &[i64]) -> Result<BookDetail> {
        let conn = self.conn()?;
        ensure_book(&conn, book_id)?;
        let now = now_ms();
        let tx = conn.unchecked_transaction()?;
        tx.execute("DELETE FROM collection_books WHERE book_id = ?1", params![book_id])?;
        for (i, cid) in collection_ids.iter().enumerate() {
            let exists: Option<i64> = tx
                .query_row("SELECT id FROM collections WHERE id = ?1", params![cid], |r| r.get(0))
                .optional()?;
            if exists.is_some() {
                tx.execute(
                    "INSERT OR IGNORE INTO collection_books (collection_id, book_id, position, added_at) VALUES (?1, ?2, ?3, ?4)",
                    params![cid, book_id, i as i64, now],
                )?;
            }
        }
        tx.commit()?;
        self.detail_with(&conn, book_id)
    }

    // ----- remove + rescan --------------------------------------------------

    pub fn remove_book(&self, id: i64) -> Result<bool> {
        let conn = self.conn()?;
        let path: Option<String> = conn
            .query_row("SELECT path FROM books WHERE id = ?1", params![id], |r| r.get(0))
            .optional()?;
        let Some(path) = path else {
            return Ok(false);
        };
        conn.execute("DELETE FROM books WHERE id = ?1", params![id])?;
        if !path.is_empty() {
            let dir = self.root.join(&path);
            if dir.starts_with(&self.root) && dir.exists() {
                let _ = fs::remove_dir_all(&dir);
                if let Some(parent) = dir.parent() {
                    if parent != self.root && parent.starts_with(&self.root) {
                        if let Ok(mut entries) = fs::read_dir(parent) {
                            if entries.next().is_none() {
                                let _ = fs::remove_dir(parent);
                            }
                        }
                    }
                }
            }
        }
        Ok(true)
    }

    pub fn rescan(&self) -> Result<ScanReport> {
        let conn = self.conn()?;
        let mut report = ScanReport::default();
        let mut known: HashMap<String, i64> = HashMap::new();
        {
            let mut stmt = conn.prepare("SELECT id, path FROM books")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (id, path) = row?;
                known.insert(path, id);
            }
        }
        let mut seen_paths: Vec<String> = Vec::new();
        let mut author_dirs: Vec<PathBuf> = Vec::new();
        if let Ok(rd) = fs::read_dir(&self.root) {
            for entry in rd.flatten() {
                let p = entry.path();
                let name = entry.file_name().to_string_lossy().to_string();
                if p.is_dir() && !name.starts_with('.') && name != "Inbox" {
                    author_dirs.push(p);
                }
            }
        }
        author_dirs.sort();
        for author_dir in author_dirs {
            let author_name = author_dir.file_name().unwrap_or_default().to_string_lossy().to_string();
            let mut book_dirs: Vec<PathBuf> = Vec::new();
            if let Ok(rd) = fs::read_dir(&author_dir) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    let name = entry.file_name().to_string_lossy().to_string();
                    if p.is_dir() && !name.starts_with('.') {
                        book_dirs.push(p);
                    }
                }
            }
            book_dirs.sort();
            for book_dir in book_dirs {
                let dir_name = book_dir.file_name().unwrap_or_default().to_string_lossy().to_string();
                let rel_path = format!("{author_name}/{dir_name}");
                let content = pick_content_file(&book_dir);
                let Some((file_name, ext)) = content else {
                    continue;
                };
                report.folders_scanned += 1;
                seen_paths.push(rel_path.clone());
                if let Some(&book_id) = known.get(&rel_path) {
                    let existing: Option<(String, String)> = conn
                        .query_row(
                            "SELECT format, file_path FROM formats WHERE book_id = ?1",
                            params![book_id],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .optional()?;
                    let has_this = existing.as_ref().is_some_and(|(f, fp)| f.eq_ignore_ascii_case(&ext) && fp == &file_name);
                    if !has_this {
                        let full = book_dir.join(&file_name);
                        if let Ok(bytes) = fs::read(&full) {
                            let hash = partial_md5(&bytes);
                            conn.execute(
                                "INSERT OR REPLACE INTO formats (book_id, format, file_path, size_bytes, file_hash, role) VALUES (?1, ?2, ?3, ?4, ?5, 'content')",
                                params![book_id, ext, file_name, bytes.len() as i64, hash],
                            )?;
                            conn.execute(
                                "UPDATE books SET primary_format = COALESCE(primary_format, ?1), updated_at = ?2 WHERE id = ?3",
                                params![ext, now_ms(), book_id],
                            )?;
                            report.formats_added += 1;
                        }
                    }
                    conn.execute("UPDATE books SET status = 'present' WHERE id = ?1 AND status = 'missing'", params![book_id])?;
                } else {
                    let full = book_dir.join(&file_name);
                    let Ok(bytes) = fs::read(&full) else {
                        continue;
                    };
                    let meta = extract_metadata(&file_name, &bytes);
                    let hash = partial_md5(&bytes);
                    if let Some(hit) = find_duplicate(&conn, &hash, bytes.len() as i64, &meta)? {
                        let _ = hit;
                        continue;
                    }
                    let title = meta.title.clone().unwrap_or_else(|| extract::parse_filename(&file_name).0);
                    let now = now_ms();
                    let uuid = new_prefixed("bk_");
                    let tx = conn.unchecked_transaction()?;
                    tx.execute(
                        "INSERT INTO books (uuid, title, sort_title, subtitle, description, publisher, published_date, published_year, language,
                         page_count, isbn10, isbn13, path, primary_format, added_at, updated_at, status)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15, 'present')",
                        params![
                            uuid,
                            title,
                            meta.sort_title.clone().unwrap_or_else(|| sort_title_for(&title)),
                            meta.subtitle.clone(),
                            meta.description.clone(),
                            meta.publisher.clone(),
                            meta.published_date.clone(),
                            meta.published_year,
                            meta.language.clone(),
                            meta.page_count,
                            meta.isbn10.clone(),
                            meta.isbn13.clone(),
                            rel_path,
                            ext,
                            now
                        ],
                    )?;
                    let id = tx.last_insert_rowid();
                    tx.execute(
                        "INSERT INTO formats (book_id, format, file_path, size_bytes, file_hash, role) VALUES (?1, ?2, ?3, ?4, ?5, 'content')",
                        params![id, ext, file_name, bytes.len() as i64, hash],
                    )?;
                    let mut meta_owned = meta.clone();
                    if meta_owned.authors.is_empty() && author_name != "Unknown Author" && author_name != "Unknown" {
                        meta_owned.authors.push(author_name.clone());
                        meta_owned.author_sorts.push(extract::author_sort_name(&author_name));
                    }
                    link_metadata(&tx, id, &meta_owned)?;
                    if let Some(cover) = &meta.cover {
                        if let Ok(name) = write_cover(&book_dir, cover) {
                            tx.execute(
                                "UPDATE books SET cover = ?1, cover_updated_at = ?2 WHERE id = ?3",
                                params![name, now, id],
                            )?;
                        }
                    }
                    write_opf_for(&tx, &self.root, id)?;
                    tx.commit()?;
                    report.adopted += 1;
                }
            }
        }
        let mut missing_ids: Vec<i64> = Vec::new();
        for (path, id) in &known {
            if !seen_paths.contains(path) {
                missing_ids.push(*id);
            }
        }
        for id in missing_ids {
            let changed = conn.execute("UPDATE books SET status = 'missing' WHERE id = ?1 AND status = 'present'", params![id])?;
            if changed > 0 {
                report.marked_missing += 1;
            }
        }
        Ok(report)
    }
}

// ----- helpers ---------------------------------------------------------------

enum ImportOutcome {
    Added { id: i64, title: String },
    Duplicate { id: i64, title: String, reason: String },
}

fn tally(report: &mut ImportReport, res: &ImportResult) {
    match res.status.as_str() {
        "added" => report.added += 1,
        "duplicate" => report.duplicates += 1,
        "cancelled" => report.cancelled += 1,
        _ => report.errors += 1,
    }
}

fn cancelled(cancel: Option<&AtomicBool>) -> bool {
    cancel.is_some_and(|flag| flag.load(Ordering::Relaxed))
}

fn filename_of(path: &Path) -> String {
    path.file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string())
}

fn cancelled_result(filename: String) -> ImportResult {
    ImportResult {
        filename,
        status: "cancelled".into(),
        book_id: None,
        title: None,
        duplicate_of: None,
        reason: None,
        message: Some("Import cancelled".into()),
    }
}

fn ensure_book(conn: &Connection, id: i64) -> Result<()> {
    let exists: Option<i64> = conn.query_row("SELECT id FROM books WHERE id = ?1", params![id], |r| r.get(0)).optional()?;
    if exists.is_none() {
        return Err(AswatthaError::InvalidArgument(format!("book not found: {id}")));
    }
    Ok(())
}

fn clean_opt(value: Option<&str>) -> Option<String> {
    value.map(|s| s.trim()).filter(|s| !s.is_empty()).map(|s| s.to_string())
}

fn set_opt_text(conn: &Connection, column: &str, id: i64, value: &str) -> Result<()> {
    let v = clean_opt(Some(value));
    let sql = format!("UPDATE books SET {column} = ?1 WHERE id = ?2");
    conn.execute(&sql, params![v, id])?;
    Ok(())
}

fn validate_style(style: Option<&str>) -> Result<String> {
    let s = style.map(|x| x.trim().to_lowercase()).filter(|x| !x.is_empty()).unwrap_or_else(|| "highlight".into());
    if !HIGHLIGHT_STYLES.contains(&s.as_str()) {
        return Err(AswatthaError::InvalidArgument(format!("unknown highlight style: {s}")));
    }
    Ok(s)
}

fn apply_status(existing: Option<&BookStatus>, status: &str, source: &str, now: i64) -> BookStatus {
    let (prev_started, prev_finished) = existing.map(|s| (s.started_at, s.finished_at)).unwrap_or((None, None));
    let (started_at, finished_at) = match status {
        "unread" | "want_to_read" => (None, None),
        "read" => (prev_started.or(Some(now)), prev_finished.or(Some(now))),
        _ => (prev_started.or(Some(now)), None),
    };
    BookStatus {
        status: status.to_string(),
        source: source.to_string(),
        started_at,
        finished_at,
        updated_at: now,
    }
}

fn upsert_status(conn: &Connection, book_id: i64, s: &BookStatus) -> Result<()> {
    conn.execute(
        "INSERT INTO book_status (book_id, status, source, started_at, finished_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(book_id) DO UPDATE SET status = excluded.status, source = excluded.source, started_at = excluded.started_at,
         finished_at = excluded.finished_at, updated_at = excluded.updated_at",
        params![book_id, s.status, s.source, s.started_at, s.finished_at, s.updated_at],
    )?;
    Ok(())
}

fn load_status(conn: &Connection, book_id: i64) -> Result<Option<BookStatus>> {
    Ok(conn
        .query_row(
            "SELECT status, source, started_at, finished_at, updated_at FROM book_status WHERE book_id = ?1",
            params![book_id],
            |r| {
                Ok(BookStatus {
                    status: r.get(0)?,
                    source: r.get(1)?,
                    started_at: r.get(2)?,
                    finished_at: r.get(3)?,
                    updated_at: r.get(4)?,
                })
            },
        )
        .optional()?)
}

fn load_progress(conn: &Connection, book_id: i64) -> Result<Option<BookProgress>> {
    Ok(conn
        .query_row(
            "SELECT percent, location, page, updated_at, last_read_at FROM progress WHERE book_id = ?1",
            params![book_id],
            |r| {
                Ok(BookProgress {
                    percent: r.get(0)?,
                    location: r.get(1)?,
                    page: r.get(2)?,
                    updated_at: r.get(3)?,
                    last_read_at: r.get(4)?,
                })
            },
        )
        .optional()?)
}

fn load_highlight(conn: &Connection, id: i64) -> Result<BookHighlight> {
    conn.query_row(
        "SELECT id, book_id, text, note, color, style, chapter, location, page, starred, created_at, updated_at FROM highlights WHERE id = ?1",
        params![id],
        |r| {
            Ok(BookHighlight {
                id: r.get(0)?,
                book_id: r.get(1)?,
                text: r.get(2)?,
                note: r.get(3)?,
                color: r.get(4)?,
                style: r.get(5)?,
                chapter: r.get(6)?,
                location: r.get(7)?,
                page: r.get(8)?,
                starred: r.get::<_, i64>(9)? != 0,
                created_at: r.get(10)?,
                updated_at: r.get(11)?,
            })
        },
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => AswatthaError::InvalidArgument(format!("highlight not found: {id}")),
        other => other.into(),
    })
}

fn load_highlights(conn: &Connection, book_id: i64) -> Result<Vec<BookHighlight>> {
    let mut stmt = conn.prepare(
        "SELECT id, book_id, text, note, color, style, chapter, location, page, starred, created_at, updated_at FROM highlights WHERE book_id = ?1 ORDER BY created_at DESC, id DESC",
    )?;
    let rows = stmt
        .query_map(params![book_id], |r| {
            Ok(BookHighlight {
                id: r.get(0)?,
                book_id: r.get(1)?,
                text: r.get(2)?,
                note: r.get(3)?,
                color: r.get(4)?,
                style: r.get(5)?,
                chapter: r.get(6)?,
                location: r.get(7)?,
                page: r.get(8)?,
                starred: r.get::<_, i64>(9)? != 0,
                created_at: r.get(10)?,
                updated_at: r.get(11)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn load_collections(conn: &Connection) -> Result<Vec<BookCollection>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.name, c.description, c.created_at, (SELECT COUNT(*) FROM collection_books cb WHERE cb.collection_id = c.id)
         FROM collections c ORDER BY c.name COLLATE NOCASE",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(BookCollection {
                id: r.get(0)?,
                name: r.get(1)?,
                description: r.get(2)?,
                created_at: r.get(3)?,
                book_count: r.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn load_author_names(conn: &Connection, book_id: i64) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = ?1 ORDER BY ba.position, a.name",
    )?;
    let rows = stmt.query_map(params![book_id], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn upsert_author(conn: &Connection, name: &str, sort: &str) -> Result<i64> {
    conn.execute(
        "INSERT OR IGNORE INTO authors (name, sort_name) VALUES (?1, ?2)",
        params![name, sort],
    )?;
    let id: i64 = conn.query_row("SELECT id FROM authors WHERE name = ?1 COLLATE NOCASE", params![name], |r| r.get(0))?;
    Ok(id)
}

fn upsert_series(conn: &Connection, name: &str) -> Result<i64> {
    conn.execute(
        "INSERT OR IGNORE INTO series (name, sort_name) VALUES (?1, ?2)",
        params![name, sort_title_for(name)],
    )?;
    let id: i64 = conn.query_row("SELECT id FROM series WHERE name = ?1 COLLATE NOCASE", params![name], |r| r.get(0))?;
    Ok(id)
}

fn upsert_tag(conn: &Connection, name: &str) -> Result<i64> {
    conn.execute("INSERT OR IGNORE INTO tags (name) VALUES (?1)", params![name])?;
    let id: i64 = conn.query_row("SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE", params![name], |r| r.get(0))?;
    Ok(id)
}

fn link_metadata(tx: &rusqlite::Transaction<'_>, book_id: i64, meta: &ExtractedMeta) -> Result<()> {
    for (i, name) in meta.authors.iter().enumerate() {
        let sort = meta
            .author_sorts
            .get(i)
            .cloned()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| extract::author_sort_name(name));
        let author_id = upsert_author(tx, name, &sort)?;
        tx.execute(
            "INSERT OR IGNORE INTO book_authors (book_id, author_id, position) VALUES (?1, ?2, ?3)",
            params![book_id, author_id, i as i64],
        )?;
    }
    if let Some(series) = meta.series.as_deref().filter(|s| !s.trim().is_empty()) {
        let series_id = upsert_series(tx, series.trim())?;
        tx.execute(
            "UPDATE books SET series_id = ?1, series_index = ?2 WHERE id = ?3",
            params![series_id, meta.series_index.or(Some(1.0)), book_id],
        )?;
    }
    for tag in &meta.tags {
        let t = tag.trim();
        if t.is_empty() {
            continue;
        }
        let tag_id = upsert_tag(tx, t)?;
        tx.execute(
            "INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?1, ?2)",
            params![book_id, tag_id],
        )?;
    }
    if let Some(isbn) = meta.isbn13.as_deref().or(meta.isbn10.as_deref()) {
        tx.execute(
            "INSERT OR IGNORE INTO identifiers (book_id, type, value) VALUES (?1, 'isbn', ?2)",
            params![book_id, isbn],
        )?;
    }
    for (kind, value) in &meta.identifiers {
        let kind = kind.trim().to_lowercase();
        let value = value.trim();
        if kind.is_empty() || value.is_empty() {
            continue;
        }
        tx.execute(
            "INSERT OR IGNORE INTO identifiers (book_id, type, value) VALUES (?1, ?2, ?3)",
            params![book_id, kind, value],
        )?;
    }
    Ok(())
}

fn write_opf_for(conn: &Connection, root: &Path, book_id: i64) -> Result<()> {
    #[allow(clippy::type_complexity)]
    let (uuid, title, sort_title, subtitle, description, publisher, published_date, isbn10, isbn13, path, cover, rating, page_count, series_name, series_index): (
        String, String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, String, Option<String>, Option<i64>, Option<i64>, Option<String>, Option<f64>,
    ) = conn.query_row(
        "SELECT b.uuid, b.title, b.sort_title, b.subtitle, b.description, b.publisher, b.published_date, b.isbn10, b.isbn13, b.path, b.cover, b.rating, b.page_count, s.name, b.series_index
         FROM books b LEFT JOIN series s ON s.id = b.series_id WHERE b.id = ?1",
        params![book_id],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
                r.get(9)?,
                r.get(10)?,
                r.get(11)?,
                r.get(12)?,
                r.get(13)?,
                r.get(14)?,
            ))
        },
    )?;
    let mut authors: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT a.name, COALESCE(a.sort_name, a.name) FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = ?1 ORDER BY ba.position, a.name",
        )?;
        let rows = stmt.query_map(params![book_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            authors.push(row?);
        }
    }
    let mut tags: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = ?1 ORDER BY t.name COLLATE NOCASE")?;
        let rows = stmt.query_map(params![book_id], |r| r.get::<_, String>(0))?;
        for row in rows {
            tags.push(row?);
        }
    }
    let mut identifiers: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT type, value FROM identifiers WHERE book_id = ?1 ORDER BY type")?;
        let rows = stmt.query_map(params![book_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            identifiers.push(row?);
        }
    }
    let mut formats: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT format FROM formats WHERE book_id = ?1 ORDER BY id")?;
        let rows = stmt.query_map(params![book_id], |r| r.get::<_, String>(0))?;
        for row in rows {
            formats.push(row?);
        }
    }
    let rec = OpfRecord {
        uuid,
        title,
        sort_title,
        subtitle,
        authors,
        language: None,
        publisher,
        published_date,
        description,
        tags,
        series: series_name,
        series_index,
        isbn10,
        isbn13,
        identifiers,
        rating,
        page_count,
        cover_file: cover,
        formats,
    };
    let dir = root.join(&path);
    if dir.exists() {
        fs::write(dir.join("metadata.opf"), render_opf(&rec))?;
    }
    Ok(())
}

fn pick_content_file(dir: &Path) -> Option<(String, String)> {
    let mut candidates: Vec<(u8, String, String)> = Vec::new();
    let rd = fs::read_dir(dir).ok()?;
    for entry in rd.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let ext = extension_of(&name);
        if !is_content_format(&ext) {
            continue;
        }
        let rank = FORMAT_PRIORITY.iter().position(|f| *f == ext).unwrap_or(99) as u8;
        candidates.push((rank, name, ext));
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    candidates.into_iter().next().map(|(_, name, ext)| (name, ext))
}

fn find_duplicate(conn: &Connection, hash: &str, size: i64, meta: &ExtractedMeta) -> Result<Option<(i64, String, String)>> {
    let by_hash: Option<(i64, String)> = conn
        .query_row(
            "SELECT b.id, b.title FROM formats f JOIN books b ON b.id = f.book_id WHERE f.file_hash = ?1 AND f.size_bytes = ?2 LIMIT 1",
            params![hash, size],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((id, title)) = by_hash {
        return Ok(Some((id, title, "file_hash".into())));
    }
    if let Some(isbn) = meta.isbn13.as_deref() {
        let by_isbn: Option<(i64, String)> = conn
            .query_row(
                "SELECT id, title FROM books WHERE isbn13 = ?1 OR isbn10 = ?2 LIMIT 1",
                params![isbn, meta.isbn10.clone().unwrap_or_default()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, title)) = by_isbn {
            return Ok(Some((id, title, "isbn".into())));
        }
    }
    let title_key = normalize_key(meta.title.as_deref().unwrap_or(""));
    let author_key = meta.authors.first().map(|a| normalize_key(a)).unwrap_or_default();
    if !title_key.is_empty() && !author_key.is_empty() {
        let mut stmt = conn.prepare(
            "SELECT b.id, b.title, a.name FROM books b
             JOIN book_authors ba ON ba.book_id = b.id AND ba.position = 0
             JOIN authors a ON a.id = ba.author_id",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        for row in rows {
            let (id, title, author) = row?;
            if normalize_key(&title) == title_key && normalize_key(&author) == author_key {
                return Ok(Some((id, title, "title_author".into())));
            }
        }
    }
    Ok(None)
}

fn normalize_key(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

struct BookRow {
    card: BookCard,
}

fn load_cards(conn: &Connection) -> Result<Vec<BookCard>> {
    let rows = load_book_rows(conn)?;
    Ok(rows.into_iter().map(|r| r.card).collect())
}

fn load_book_rows(conn: &Connection) -> Result<Vec<BookRow>> {
    let mut authors_map: HashMap<i64, Vec<String>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT ba.book_id, a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id ORDER BY ba.book_id, ba.position, a.name",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (book_id, name) = row?;
            authors_map.entry(book_id).or_default().push(name);
        }
    }
    let mut tags_map: HashMap<i64, Vec<String>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT bt.book_id, t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id ORDER BY bt.book_id, t.name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (book_id, name) = row?;
            tags_map.entry(book_id).or_default().push(name);
        }
    }
    struct FmtRow {
        format: String,
        file_path: String,
        size_bytes: i64,
        file_hash: Option<String>,
    }
    let mut formats_map: HashMap<i64, Vec<FmtRow>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT book_id, format, file_path, size_bytes, file_hash FROM formats WHERE role = 'content' ORDER BY id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                FmtRow {
                    format: r.get(1)?,
                    file_path: r.get(2)?,
                    size_bytes: r.get(3)?,
                    file_hash: r.get(4)?,
                },
            ))
        })?;
        for row in rows {
            let (book_id, f) = row?;
            formats_map.entry(book_id).or_default().push(f);
        }
    }
    let mut status_map: HashMap<i64, (String, String)> = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT book_id, status, source FROM book_status")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        for row in rows {
            let (id, status, source) = row?;
            status_map.insert(id, (status, source));
        }
    }
    let mut progress_map: HashMap<i64, (f64, Option<i64>)> = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT book_id, percent, last_read_at FROM progress")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?, r.get::<_, Option<i64>>(2)?)))?;
        for row in rows {
            let (id, pct, last) = row?;
            progress_map.insert(id, (pct, last));
        }
    }
    let mut highlight_counts: HashMap<i64, i64> = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT book_id, COUNT(*) FROM highlights GROUP BY book_id")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
        for row in rows {
            let (id, count) = row?;
            highlight_counts.insert(id, count);
        }
    }
    let mut collections_map: HashMap<i64, Vec<i64>> = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT book_id, collection_id FROM collection_books ORDER BY collection_id")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
        for row in rows {
            let (book_id, cid) = row?;
            collections_map.entry(book_id).or_default().push(cid);
        }
    }

    let mut stmt = conn.prepare(
        "SELECT b.id, b.uuid, b.title, b.sort_title, b.subtitle, b.series_index, s.name, b.published_year, b.language, b.page_count,
                b.rating, b.cover, b.cover_updated_at, b.primary_format, b.added_at, b.updated_at, b.status, b.path, b.isbn13, b.isbn10, b.source
         FROM books b LEFT JOIN series s ON s.id = b.series_id",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<f64>>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<i64>>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, Option<i64>>(9)?,
                r.get::<_, Option<i64>>(10)?,
                r.get::<_, Option<String>>(11)?,
                r.get::<_, Option<i64>>(12)?,
                r.get::<_, Option<String>>(13)?,
                r.get::<_, i64>(14)?,
                r.get::<_, i64>(15)?,
                r.get::<_, String>(16)?,
                r.get::<_, String>(17)?,
                r.get::<_, Option<String>>(18)?,
                r.get::<_, Option<String>>(19)?,
                r.get::<_, Option<String>>(20)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let (
            id, uuid, title, sort_title, subtitle, series_index, series, published_year, language, page_count, rating, cover, cover_updated_at,
            primary_format, added_at, updated_at, status, path, isbn13, isbn10, source,
        ) = row;
        let mut formats = formats_map.remove(&id).unwrap_or_default();
        formats.sort_by_key(|f| {
            let lf = f.format.to_lowercase();
            FORMAT_PRIORITY.iter().position(|p| *p == lf).unwrap_or(99)
        });
        let format_names: Vec<String> = formats.iter().map(|f| f.format.to_lowercase()).collect();
        let primary = formats
            .iter()
            .find(|f| Some(f.format.to_lowercase()) == primary_format.as_ref().map(|p| p.to_lowercase()))
            .or_else(|| formats.first());
        let (file_hash, size_bytes, file_name) = match primary {
            Some(f) => (f.file_hash.clone(), Some(f.size_bytes), Some(f.file_path.clone())),
            None => (None, None, None),
        };
        let authors = authors_map.remove(&id).unwrap_or_default();
        let author_sort = authors
            .first()
            .map(|a| extract::author_sort_name(a))
            .unwrap_or_default();
        let (status_name, status_source) = status_map.remove(&id).unwrap_or_else(|| ("unread".into(), "auto".into()));
        let (progress, last_read_at) = progress_map.remove(&id).unwrap_or((0.0, None));
        out.push(BookRow {
            card: BookCard {
                id,
                uuid,
                title: title.clone(),
                sort_title: sort_title.unwrap_or_else(|| sort_title_for(&title)),
                subtitle,
                authors,
                author_sort,
                series,
                series_index,
                tags: tags_map.remove(&id).unwrap_or_default(),
                formats: format_names,
                primary_format: primary_format.map(|p| p.to_lowercase()).or_else(|| primary.map(|f| f.format.to_lowercase())),
                published_year,
                language,
                page_count,
                rating,
                has_cover: cover.is_some(),
                cover_updated_at,
                status: status_name,
                status_source,
                progress,
                last_read_at,
                highlight_count: highlight_counts.remove(&id).unwrap_or(0),
                collection_ids: collections_map.remove(&id).unwrap_or_default(),
                added_at,
                updated_at,
                present: status == "present",
                file_hash,
                size_bytes,
                path,
                file_name,
                isbn: isbn13.or(isbn10),
                source: source.unwrap_or_else(|| "import".into()),
            },
        });
    }
    Ok(out)
}

fn facet_counts<I: Iterator<Item = String>>(items: I) -> Vec<FacetCount> {
    let mut map: HashMap<String, (String, i64)> = HashMap::new();
    for item in items {
        let key = item.to_lowercase();
        let entry = map.entry(key).or_insert_with(|| (item.clone(), 0));
        entry.1 += 1;
    }
    let mut list: Vec<FacetCount> = map.into_values().map(|(name, count)| FacetCount { name, count }).collect();
    list.sort_by_key(|a| a.name.to_lowercase());
    list
}

fn sort_books(books: &mut [BookCard], sort: &str) {
    match sort {
        "author" => books.sort_by(|a, b| {
            a.author_sort
                .to_lowercase()
                .cmp(&b.author_sort.to_lowercase())
                .then_with(|| a.series_index.unwrap_or(f64::MAX).partial_cmp(&b.series_index.unwrap_or(f64::MAX)).unwrap_or(std::cmp::Ordering::Equal))
                .then_with(|| a.sort_title.to_lowercase().cmp(&b.sort_title.to_lowercase()))
        }),
        "added" => books.sort_by(|a, b| b.added_at.cmp(&a.added_at).then_with(|| b.id.cmp(&a.id))),
        "recent" => books.sort_by(|a, b| {
            b.last_read_at
                .unwrap_or(0)
                .cmp(&a.last_read_at.unwrap_or(0))
                .then_with(|| b.added_at.cmp(&a.added_at))
        }),
        "year" => books.sort_by(|a, b| {
            b.published_year
                .unwrap_or(0)
                .cmp(&a.published_year.unwrap_or(0))
                .then_with(|| a.sort_title.to_lowercase().cmp(&b.sort_title.to_lowercase()))
        }),
        _ => books.sort_by(|a, b| {
            a.sort_title
                .to_lowercase()
                .cmp(&b.sort_title.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
        }),
    }
}

pub fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(test)]
mod tests;
