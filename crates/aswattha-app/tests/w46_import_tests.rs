//! W46 regression tests: importing real small EPUB + PDF files through the
//! app-layer book import path, plus the cancellation flag.

use std::path::PathBuf;

use aswattha_app::AppState;
use aswattha_core::library::BookFilter;

fn fixture(name: &str) -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
        .to_string_lossy()
        .to_string()
}

#[test]
fn book_import_paths_imports_real_epub_and_pdf_files() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    let state = AppState::new();
    state.create(vault.to_str().unwrap(), Some("W46 import test")).unwrap();

    let report = state
        .book_import_paths(vec![fixture("w46-small.epub"), fixture("w46-small.pdf")])
        .unwrap();
    assert_eq!(report.added, 2, "{report:?}");
    assert_eq!(report.duplicates, 0, "{report:?}");
    assert_eq!(report.errors, 0, "{report:?}");
    assert_eq!(report.cancelled, 0, "{report:?}");
    assert_eq!(report.results.len(), 2);
    assert_eq!(report.results[0].title.as_deref(), Some("Small Test Book"));
    assert_eq!(report.results[1].title.as_deref(), Some("Small Test Paper"));

    let view = state.books_view(BookFilter::default()).unwrap();
    assert_eq!(view.total, 2);
    assert!(view.books.iter().any(|b| b.primary_format.as_deref() == Some("epub")));
    assert!(view.books.iter().any(|b| b.primary_format.as_deref() == Some("pdf")));
    for book in &view.books {
        let folder = vault.join("Library").join(&book.path);
        assert!(folder.join("metadata.opf").exists(), "missing metadata.opf in {}", folder.display());
    }
    assert!(vault.join("Library/metadata.db").exists());
}

#[test]
fn book_import_cancel_flag_resets_for_the_next_import() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    let state = AppState::new();
    state.create(vault.to_str().unwrap(), Some("W46 cancel test")).unwrap();

    assert!(state.book_import_cancel());
    assert!(!state.book_import_cancel());

    let report = state.book_import_paths(vec![fixture("w46-small.epub")]).unwrap();
    assert_eq!(report.added, 1, "{report:?}");
    assert_eq!(report.cancelled, 0, "{report:?}");
}
