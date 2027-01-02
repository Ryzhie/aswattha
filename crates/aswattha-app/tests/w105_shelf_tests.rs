//! W105 Shelf Spin — the app path: typed lines → matched (catalogue or
//! library) → saved as books (`source = "shelf"`), never duplicated.

use aswattha_app::shelf::{ShelfBookInput, ShelfOcrInput};
use aswattha_app::AppState;
use aswattha_core::shelf::ShelfLine;

fn open_state() -> (tempfile::TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("W105 shelf test")).unwrap();
    (dir, state)
}

#[test]
fn shelf_lines_match_save_and_are_not_duplicated() {
    let (_dir, state) = open_state();

    let read = state
        .shelf_ocr(ShelfOcrInput {
            text: Some("THE JOY OF X\nHow to Solve It\nA JAR OF PENS\n".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(read.lines.len(), 3);

    let matches = state.shelf_match(read.lines.clone()).unwrap();
    assert_eq!(matches.len(), 2, "matches: {:?}", matches);
    assert!(matches.iter().any(|m| m.title == "The Joy of X" && m.author == "Steven Strogatz"));
    assert!(matches.iter().any(|m| m.title == "How to Solve It" && m.source == "catalogue"));

    let report = state
        .shelf_save_books(vec![
            ShelfBookInput {
                title: "The Joy of X".into(),
                author: "Steven Strogatz".into(),
            },
            ShelfBookInput {
                title: "How to Solve It".into(),
                author: "George Pólya".into(),
            },
        ])
        .unwrap();
    assert_eq!(report.created, 2);
    assert_eq!(report.existing, 0);

    let view = state.books_view(Default::default()).unwrap();
    assert_eq!(view.books.len(), 2);
    assert!(view.books.iter().all(|b| b.source == "shelf"));
    let joy = view.books.iter().find(|b| b.title == "The Joy of X").unwrap();
    assert_eq!(joy.authors, vec!["Steven Strogatz".to_string()]);

    // The library now wins the match and carries the book id.
    let again = state
        .shelf_match(vec![ShelfLine {
            text: "JOY OF X".into(),
            confidence: 90.0,
            angle: 0,
        }])
        .unwrap();
    assert_eq!(again.len(), 1);
    assert_eq!(again[0].book_id, Some(joy.id));
    assert_eq!(again[0].source, "library");

    // Saving the same title again files nothing new.
    let report = state
        .shelf_save_books(vec![ShelfBookInput {
            title: "The joy of x".into(),
            author: String::new(),
        }])
        .unwrap();
    assert_eq!(report.created, 0);
    assert_eq!(report.existing, 1);
    assert_eq!(report.saved[0].id, joy.id);
    assert_eq!(state.books_view(Default::default()).unwrap().books.len(), 2);
}
