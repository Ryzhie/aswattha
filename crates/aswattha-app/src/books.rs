//! Book-library app-service methods: the BookOrbit + Calibre model backed by
//! `<vault>/Library/` and its SQLite `metadata.db`.

use aswattha_core::library::read::{BookFile, BookRead, PageImage};
use aswattha_core::library::{
    BookCollection, BookDetail, BookFilter, BookHighlight, BookLibrary, BookPatch, CoverData, HighlightPatch, ImportReport, ImportResult,
    LibraryView, NewHighlightInput, ScanReport,
};
use serde::{Deserialize, Serialize};

use crate::library::decode_base64;
use crate::{AppError, AppResult, AppState};

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ImportBookInput {
    pub filename: String,
    #[serde(default)]
    pub data_base64: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BookStatusInput {
    pub id: i64,
    pub status: String,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BookProgressInput {
    pub id: i64,
    pub percent: f64,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub page: Option<i64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CollectionInput {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectionRefInput {
    pub book_id: i64,
    pub collection_ids: Vec<i64>,
}

impl AppState {
    fn book_library(&self) -> AppResult<BookLibrary> {
        let root = self.vault_root()?;
        Ok(BookLibrary::open(&root)?)
    }

    pub fn books_view(&self, filter: BookFilter) -> AppResult<LibraryView> {
        Ok(self.book_library()?.view(&filter)?)
    }

    pub fn book_detail(&self, id: i64) -> AppResult<BookDetail> {
        Ok(self.book_library()?.detail(id)?)
    }

    pub fn book_import_paths(&self, paths: Vec<String>) -> AppResult<ImportReport> {
        self.reset_import_cancel();
        let lib = self.book_library()?;
        Ok(lib.import_paths_cancellable(&paths, Some(self.import_cancel_flag())))
    }

    pub fn book_import_file(&self, input: ImportBookInput) -> AppResult<ImportResult> {
        let b64 = input
            .data_base64
            .as_deref()
            .ok_or_else(|| AppError::Invalid("no file data was provided".into()))?;
        let bytes = decode_base64(b64)?;
        self.reset_import_cancel();
        let lib = self.book_library()?;
        Ok(lib.import_bytes_cancellable(&input.filename, &bytes, Some(self.import_cancel_flag())))
    }

    pub fn book_update(&self, id: i64, patch: BookPatch) -> AppResult<BookDetail> {
        Ok(self.book_library()?.update_book(id, &patch)?)
    }

    pub fn book_set_status(&self, input: BookStatusInput) -> AppResult<BookDetail> {
        Ok(self
            .book_library()?
            .set_status(input.id, &input.status, input.source.as_deref())?)
    }

    pub fn book_set_progress(&self, input: BookProgressInput) -> AppResult<BookDetail> {
        Ok(self
            .book_library()?
            .set_progress(input.id, input.percent, input.location, input.page)?)
    }

    pub fn book_add_highlight(&self, input: NewHighlightInput) -> AppResult<BookHighlight> {
        Ok(self.book_library()?.add_highlight(&input)?)
    }

    pub fn book_update_highlight(&self, id: i64, patch: HighlightPatch) -> AppResult<BookHighlight> {
        Ok(self.book_library()?.update_highlight(id, &patch)?)
    }

    pub fn book_delete_highlight(&self, id: i64) -> AppResult<bool> {
        Ok(self.book_library()?.delete_highlight(id)?)
    }

    pub fn book_collection_create(&self, name: &str, description: Option<&str>) -> AppResult<BookCollection> {
        Ok(self.book_library()?.create_collection(name, description)?)
    }

    pub fn book_collection_delete(&self, id: i64) -> AppResult<bool> {
        Ok(self.book_library()?.delete_collection(id)?)
    }

    pub fn book_set_collections(&self, book_id: i64, collection_ids: &[i64]) -> AppResult<BookDetail> {
        Ok(self.book_library()?.set_book_collections(book_id, collection_ids)?)
    }

    pub fn book_remove(&self, id: i64) -> AppResult<bool> {
        Ok(self.book_library()?.remove_book(id)?)
    }

    pub fn book_cover(&self, id: i64) -> AppResult<Option<CoverData>> {
        Ok(self.book_library()?.cover(id)?)
    }

    pub fn book_rescan(&self) -> AppResult<ScanReport> {
        Ok(self.book_library()?.rescan()?)
    }

    pub fn book_read(&self, id: i64) -> AppResult<BookRead> {
        Ok(self.book_library()?.read_book(id)?)
    }

    pub fn book_file(&self, id: i64) -> AppResult<BookFile> {
        Ok(self.book_library()?.book_file(id)?)
    }

    pub fn book_page_image(&self, id: i64, page: i64, dpi: Option<u32>) -> AppResult<PageImage> {
        Ok(self.book_library()?.page_image(id, page, dpi.unwrap_or(120))?)
    }
}
