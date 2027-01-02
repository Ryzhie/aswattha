//! W112 — Input · Books: the reading list and its highlights, kept per vault
//! in `.aswattha/books.json`.
//!
//! A book is a title, an author, whether it is being read or finished, and
//! how many pages have been read. A highlight is a typed quote that belongs
//! to a book, with an optional page and an optional one-line thought. The
//! resurfacing schedule itself is deterministic and lives in the app
//! (`apps/desktop/src/lib/reading.ts`); this store keeps what the two
//! "keep in mind" / "let it go" actions change so it survives a restart.

use std::path::{Path, PathBuf};

use aswattha_core::ulid::{new_prefixed, now_ms};
use serde::{Deserialize, Serialize};

use crate::{AppError, AppResult, AppState};

pub const READING_SCHEMA: u32 = 1;

fn default_schema() -> u32 {
    READING_SCHEMA
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReadingBook {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
    /// `reading` | `finished`
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub pages_read: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages_total: Option<u32>,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
}

fn default_status() -> String {
    "reading".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReadingHighlight {
    pub id: String,
    pub book_id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thought: Option<String>,
    pub created_at: i64,
    /// How many times the highlight has been kept in mind — each keep pushes
    /// its next resurfacing further out.
    #[serde(default)]
    pub times_kept: u32,
    /// When it was last kept in mind; the spaced schedule starts from here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_at: Option<i64>,
    #[serde(default)]
    pub archived: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReadingState {
    #[serde(default = "default_schema")]
    pub schema: u32,
    #[serde(default)]
    pub books: Vec<ReadingBook>,
    #[serde(default)]
    pub highlights: Vec<ReadingHighlight>,
}

impl Default for ReadingState {
    fn default() -> Self {
        ReadingState { schema: READING_SCHEMA, books: Vec::new(), highlights: Vec::new() }
    }
}

/// Add a book to a state without touching disk (the pure half, reused by the
/// app methods and the tests). Returns the new book's id.
pub fn add_book_to(
    state: &mut ReadingState,
    title: &str,
    author: &str,
    now: i64,
) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("A book needs a title.".into());
    }
    let id = new_prefixed("bk_");
    state.books.push(ReadingBook {
        id: id.clone(),
        title: title.to_string(),
        author: author.trim().to_string(),
        status: "reading".to_string(),
        pages_read: 0,
        pages_total: None,
        created_at: now,
        started_at: Some(now),
        finished_at: None,
    });
    Ok(id)
}

/// Change a book: its status, its pages read, its page count, its title or
/// its author. Passing `None` leaves that field as it was.
pub fn set_book_in(
    state: &mut ReadingState,
    id: &str,
    patch: &BookPatch,
    now: i64,
) -> Result<(), String> {
    let book = state
        .books
        .iter_mut()
        .find(|b| b.id == id)
        .ok_or_else(|| format!("book not found: {id}"))?;
    if let Some(title) = patch.title.as_deref() {
        let title = title.trim();
        if title.is_empty() {
            return Err("A book needs a title.".into());
        }
        book.title = title.to_string();
    }
    if let Some(author) = patch.author.as_deref() {
        book.author = author.trim().to_string();
    }
    if let Some(pages) = patch.pages_read {
        book.pages_read = pages;
    }
    if let Some(total) = patch.pages_total {
        book.pages_total = if total == 0 { None } else { Some(total) };
    }
    if let Some(status) = patch.status.as_deref() {
        let status = status.trim();
        match status {
            "reading" => {
                book.status = "reading".into();
                book.finished_at = None;
                if book.started_at.is_none() {
                    book.started_at = Some(now);
                }
            }
            "finished" => {
                book.status = "finished".into();
                book.finished_at = Some(now);
            }
            other => return Err(format!("not a book status: {other}")),
        }
    }
    Ok(())
}

/// Attach a highlight to a book. Bumps the book's pages-read to the highlight's
/// page when the quote sits beyond it.
pub fn add_highlight_to(
    state: &mut ReadingState,
    book_id: &str,
    text: &str,
    page: Option<u32>,
    thought: Option<&str>,
    now: i64,
) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("A highlight needs a quote.".into());
    }
    let page = page.filter(|p| *p > 0);
    if let Some(book) = state.books.iter_mut().find(|b| b.id == book_id) {
        if let Some(p) = page {
            if p > book.pages_read {
                book.pages_read = p;
            }
        }
    } else {
        return Err(format!("book not found: {book_id}"));
    }
    let id = new_prefixed("hl_");
    state.highlights.push(ReadingHighlight {
        id: id.clone(),
        book_id: book_id.to_string(),
        text: text.to_string(),
        page,
        thought: thought.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
        created_at: now,
        times_kept: 0,
        kept_at: None,
        archived: false,
        archived_at: None,
    });
    Ok(id)
}

pub fn delete_highlight_in(state: &mut ReadingState, id: &str) -> Result<(), String> {
    let before = state.highlights.len();
    state.highlights.retain(|h| h.id != id);
    if state.highlights.len() == before {
        return Err(format!("highlight not found: {id}"));
    }
    Ok(())
}

/// "Keep in mind" — the highlight is snoozed: its next resurfacing moves one
/// step out along the spaced schedule.
pub fn keep_highlight_in(state: &mut ReadingState, id: &str, now: i64) -> Result<(), String> {
    let h = state
        .highlights
        .iter_mut()
        .find(|h| h.id == id)
        .ok_or_else(|| format!("highlight not found: {id}"))?;
    h.times_kept = h.times_kept.saturating_add(1);
    h.kept_at = Some(now);
    Ok(())
}

/// "Let it go" — the highlight is archived and never comes back.
pub fn archive_highlight_in(state: &mut ReadingState, id: &str, now: i64) -> Result<(), String> {
    let h = state
        .highlights
        .iter_mut()
        .find(|h| h.id == id)
        .ok_or_else(|| format!("highlight not found: {id}"))?;
    h.archived = true;
    h.archived_at = Some(now);
    Ok(())
}

// ----- storage -------------------------------------------------------------

pub fn store_path(root: &Path) -> PathBuf {
    root.join(".aswattha").join("books.json")
}

pub fn load_state(root: &Path) -> ReadingState {
    let mut state: ReadingState = std::fs::read_to_string(store_path(root))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if state.schema == 0 {
        state.schema = READING_SCHEMA;
    }
    state
}

pub fn save_state(root: &Path, state: &ReadingState) -> Result<(), String> {
    let path = store_path(root);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(())
}

// ----- the app surface -----------------------------------------------------

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BookPatch {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub pages_read: Option<u32>,
    #[serde(default)]
    pub pages_total: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct HighlightAddInput {
    pub book_id: String,
    pub text: String,
    #[serde(default)]
    pub page: Option<u32>,
    #[serde(default)]
    pub thought: Option<String>,
}

impl AppState {
    fn reading_root(&self) -> AppResult<PathBuf> {
        let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let vault = guard.as_ref().ok_or(AppError::NoVault)?;
        Ok(vault.root().to_path_buf())
    }

    pub fn reading_state(&self) -> AppResult<ReadingState> {
        Ok(load_state(&self.reading_root()?))
    }

    pub fn reading_add_book(&self, title: &str, author: &str) -> AppResult<ReadingState> {
        let root = self.reading_root()?;
        let mut state = load_state(&root);
        add_book_to(&mut state, title, author, now_ms()).map_err(AppError::Invalid)?;
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn reading_set_book(&self, patch: BookPatch) -> AppResult<ReadingState> {
        let root = self.reading_root()?;
        let mut state = load_state(&root);
        set_book_in(&mut state, &patch.id, &patch, now_ms()).map_err(AppError::Invalid)?;
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn reading_add_highlight(&self, input: HighlightAddInput) -> AppResult<ReadingState> {
        let root = self.reading_root()?;
        let mut state = load_state(&root);
        add_highlight_to(
            &mut state,
            &input.book_id,
            &input.text,
            input.page,
            input.thought.as_deref(),
            now_ms(),
        )
        .map_err(AppError::Invalid)?;
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn reading_delete_highlight(&self, id: &str) -> AppResult<ReadingState> {
        let root = self.reading_root()?;
        let mut state = load_state(&root);
        delete_highlight_in(&mut state, id).map_err(AppError::Invalid)?;
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn reading_keep_highlight(&self, id: &str) -> AppResult<ReadingState> {
        let root = self.reading_root()?;
        let mut state = load_state(&root);
        keep_highlight_in(&mut state, id, now_ms()).map_err(AppError::Invalid)?;
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn reading_archive_highlight(&self, id: &str) -> AppResult<ReadingState> {
        let root = self.reading_root()?;
        let mut state = load_state(&root);
        archive_highlight_in(&mut state, id, now_ms()).map_err(AppError::Invalid)?;
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn store_round_trips_books_and_highlights() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = ReadingState::default();
        let book_id = add_book_to(&mut state, "  The Beginning of Infinity ", "David Deutsch", 10).unwrap();
        assert_eq!(state.books[0].title, "The Beginning of Infinity");
        assert_eq!(state.books[0].author, "David Deutsch");
        assert_eq!(state.books[0].status, "reading");
        assert_eq!(state.books[0].started_at, Some(10));
        assert_eq!(state.books[0].finished_at, None);

        set_book_in(
            &mut state,
            &book_id,
            &BookPatch { pages_read: Some(42), ..Default::default() },
            11,
        )
        .unwrap();
        let hl = add_highlight_to(
            &mut state,
            &book_id,
            "  Problems are inevitable. Problems are soluble.  ",
            Some(37),
            Some("  Every stuck moment is a problem to dissolve. "),
            12,
        )
        .unwrap();
        // adding a highlight at p. 37 moves the book's pages read forward to 37
        assert_eq!(state.books[0].pages_read, 42);
        let hl2 = add_highlight_to(&mut state, &book_id, "A second quote", Some(60), None, 13).unwrap();
        assert_eq!(state.books[0].pages_read, 60);

        save_state(root, &state).unwrap();
        // the file lands where the brief says it does
        let path = root.join(".aswattha").join("books.json");
        assert!(path.exists());

        let back = load_state(root);
        assert_eq!(back.schema, READING_SCHEMA);
        assert_eq!(back.books.len(), 1);
        assert_eq!(back.books[0].pages_read, 60);
        assert_eq!(back.highlights.len(), 2);
        let first = back.highlights.iter().find(|h| h.id == hl).unwrap();
        assert_eq!(first.text, "Problems are inevitable. Problems are soluble.");
        assert_eq!(first.page, Some(37));
        assert_eq!(first.thought.as_deref(), Some("Every stuck moment is a problem to dissolve."));
        assert!(!first.archived);
        let second = back.highlights.iter().find(|h| h.id == hl2).unwrap();
        assert_eq!(second.thought, None);
    }

    #[test]
    fn a_missing_or_corrupt_file_is_an_empty_vault() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_state(dir.path()), ReadingState::default());
        std::fs::create_dir_all(dir.path().join(".aswattha")).unwrap();
        std::fs::write(store_path(dir.path()), "{ not json").unwrap();
        assert_eq!(load_state(dir.path()), ReadingState::default());
    }

    #[test]
    fn a_book_moves_between_reading_and_finished() {
        let mut state = ReadingState::default();
        let id = add_book_to(&mut state, "Meditations", "Marcus Aurelius", 1).unwrap();
        set_book_in(&mut state, &id, &BookPatch { status: Some("finished".into()), ..Default::default() }, 50).unwrap();
        assert_eq!(state.books[0].status, "finished");
        assert_eq!(state.books[0].finished_at, Some(50));
        set_book_in(&mut state, &id, &BookPatch { status: Some("reading".into()), ..Default::default() }, 90).unwrap();
        assert_eq!(state.books[0].status, "reading");
        assert_eq!(state.books[0].finished_at, None);
        // the original start date is kept
        assert_eq!(state.books[0].started_at, Some(1));
        assert!(set_book_in(&mut state, &id, &BookPatch { status: Some("gone".into()), ..Default::default() }, 90).is_err());
        assert!(set_book_in(&mut state, &id, &BookPatch { title: Some("   ".into()), ..Default::default() }, 90).is_err());
        assert!(set_book_in(&mut state, "bk_nope", &BookPatch { pages_read: Some(1), ..Default::default() }, 90).is_err());
        // pages total of zero clears it
        set_book_in(&mut state, &id, &BookPatch { pages_total: Some(300), ..Default::default() }, 91).unwrap();
        assert_eq!(state.books[0].pages_total, Some(300));
        set_book_in(&mut state, &id, &BookPatch { pages_total: Some(0), ..Default::default() }, 92).unwrap();
        assert_eq!(state.books[0].pages_total, None);
    }

    #[test]
    fn a_book_needs_a_title_and_a_highlight_needs_a_quote_and_a_book() {
        let mut state = ReadingState::default();
        assert!(add_book_to(&mut state, "   ", "Someone", 1).is_err());
        assert!(state.books.is_empty());
        let id = add_book_to(&mut state, "Thinking, Fast and Slow", "Daniel Kahneman", 1).unwrap();
        assert!(add_highlight_to(&mut state, &id, "   ", Some(1), None, 2).is_err());
        assert!(add_highlight_to(&mut state, "bk_missing", "A quote", None, None, 2).is_err());
        assert!(state.highlights.is_empty());
        // page 0 is treated as no page
        let hl = add_highlight_to(&mut state, &id, "Nothing is as important as you think", Some(0), Some("   "), 2).unwrap();
        let h = state.highlights.iter().find(|h| h.id == hl).unwrap();
        assert_eq!(h.page, None);
        assert_eq!(h.thought, None);
        assert_eq!(state.books[0].pages_read, 0);
    }

    #[test]
    fn keeping_and_letting_go_change_the_highlight() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = ReadingState::default();
        let book_id = add_book_to(&mut state, "Meditations", "Marcus Aurelius", 1).unwrap();
        let a = add_highlight_to(&mut state, &book_id, "The happiness of your life depends on the quality of your thoughts.", None, None, 2).unwrap();
        let b = add_highlight_to(&mut state, &book_id, "Waste no more time arguing what a good man should be. Be one.", None, None, 2).unwrap();

        keep_highlight_in(&mut state, &a, 100).unwrap();
        keep_highlight_in(&mut state, &a, 200).unwrap();
        let kept = state.highlights.iter().find(|h| h.id == a).unwrap();
        assert_eq!(kept.times_kept, 2);
        assert_eq!(kept.kept_at, Some(200));
        assert!(!kept.archived);

        archive_highlight_in(&mut state, &b, 300).unwrap();
        let gone = state.highlights.iter().find(|h| h.id == b).unwrap();
        assert!(gone.archived);
        assert_eq!(gone.archived_at, Some(300));

        save_state(root, &state).unwrap();
        let back = load_state(root);
        assert_eq!(back.highlights.iter().find(|h| h.id == a).unwrap().times_kept, 2);
        assert!(back.highlights.iter().find(|h| h.id == b).unwrap().archived);

        delete_highlight_in(&mut state, &a).unwrap();
        assert_eq!(state.highlights.len(), 1);
        assert!(delete_highlight_in(&mut state, &a).is_err());
        assert!(keep_highlight_in(&mut state, "hl_missing", 1).is_err());
        assert!(archive_highlight_in(&mut state, "hl_missing", 1).is_err());
    }
}
