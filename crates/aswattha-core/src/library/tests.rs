use super::*;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use std::io::Write;
use tempfile::TempDir;

fn le16(v: u16) -> [u8; 2] {
    v.to_le_bytes()
}
fn le32(v: u32) -> [u8; 4] {
    v.to_le_bytes()
}

fn build_zip(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut central: Vec<u8> = Vec::new();
    for (name, data, deflate) in entries {
        let offset = out.len() as u32;
        let (method, stored): (u16, Vec<u8>) = if *deflate {
            let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
            enc.write_all(data).unwrap();
            (8, enc.finish().unwrap())
        } else {
            (0, data.to_vec())
        };
        out.extend_from_slice(&le32(0x0403_4b50));
        out.extend_from_slice(&le16(20));
        out.extend_from_slice(&le16(0));
        out.extend_from_slice(&le16(method));
        out.extend_from_slice(&le16(0));
        out.extend_from_slice(&le16(0));
        out.extend_from_slice(&le32(0));
        out.extend_from_slice(&le32(stored.len() as u32));
        out.extend_from_slice(&le32(data.len() as u32));
        out.extend_from_slice(&le16(name.len() as u16));
        out.extend_from_slice(&le16(0));
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&stored);

        central.extend_from_slice(&le32(0x0201_4b50));
        central.extend_from_slice(&le16(20));
        central.extend_from_slice(&le16(20));
        central.extend_from_slice(&le16(0));
        central.extend_from_slice(&le16(method));
        central.extend_from_slice(&le16(0));
        central.extend_from_slice(&le16(0));
        central.extend_from_slice(&le32(0));
        central.extend_from_slice(&le32(stored.len() as u32));
        central.extend_from_slice(&le32(data.len() as u32));
        central.extend_from_slice(&le16(name.len() as u16));
        central.extend_from_slice(&le16(0));
        central.extend_from_slice(&le16(0));
        central.extend_from_slice(&le16(0));
        central.extend_from_slice(&le16(0));
        central.extend_from_slice(&le32(0));
        central.extend_from_slice(&le32(offset));
        central.extend_from_slice(name.as_bytes());
    }
    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&le32(0x0605_4b50));
    out.extend_from_slice(&le16(0));
    out.extend_from_slice(&le16(0));
    out.extend_from_slice(&le16(entries.len() as u16));
    out.extend_from_slice(&le16(entries.len() as u16));
    out.extend_from_slice(&le32(cd_size));
    out.extend_from_slice(&le32(cd_offset));
    out.extend_from_slice(&le16(0));
    out
}

fn sample_epub(title: &str, author: &str, isbn: &str, extra_tag: &str) -> Vec<u8> {
    let container = r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;
    let opf = format!(
        r##"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:12345678-1234-1234-1234-1234567890ab</dc:identifier>
    <dc:identifier opf:scheme="ISBN">{isbn}</dc:identifier>
    <dc:title id="t1">{title}</dc:title>
    <meta refines="#t1" property="title-type">main</meta>
    <dc:creator id="c1">{author}</dc:creator>
    <meta refines="#c1" property="role">aut</meta>
    <meta refines="#c1" property="file-as">{author}</meta>
    <dc:language>en</dc:language>
    <dc:publisher>Penguin Classics</dc:publisher>
    <dc:date>2019-03-04</dc:date>
    <dc:description>&lt;p&gt;A &lt;b&gt;long&lt;/b&gt; voyage home.&lt;/p&gt;</dc:description>
    <dc:subject>Classics</dc:subject>
    <dc:subject>{extra_tag}</dc:subject>
    <meta name="calibre:series" content="Greek Epics"/>
    <meta name="calibre:series_index" content="1"/>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="cover-img" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="nav"/></spine>
</package>"##
    );
    let cover = b"\xff\xd8\xff\xe0fakejpegbytes\xff\xd9";
    build_zip(&[
        ("mimetype", b"application/epub+zip", false),
        ("META-INF/container.xml", container.as_bytes(), true),
        ("OEBPS/content.opf", opf.as_bytes(), true),
        ("OEBPS/images/cover.jpg", cover, false),
    ])
}

fn sample_pdf(title: &str, author: &str) -> Vec<u8> {
    format!(
        "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] >>\nendobj\n6 0 obj\n<< /Title ({title}) /Author ({author}) /Keywords (focus; craft) /CreationDate (D:20160105000000Z) >>\nendobj\ntrailer\n<< /Info 6 0 R >>\n%%EOF"
    )
    .into_bytes()
}

fn library() -> (TempDir, BookLibrary) {
    let dir = TempDir::new().unwrap();
    let lib = BookLibrary::open(dir.path()).unwrap();
    (dir, lib)
}

#[test]
fn import_epub_creates_calibre_layout_and_index() {
    let (dir, lib) = library();
    let bytes = sample_epub("The Odyssey", "Homer", "9780140268867", "Epic");
    let res = lib.import_bytes("01. The_Odyssey_(2019).epub", &bytes);
    assert_eq!(res.status, "added", "{res:?}");
    let id = res.book_id.unwrap();

    let folder = dir.path().join("Library/Homer/The Odyssey (1)");
    assert!(folder.join("The Odyssey - Homer.epub").exists());
    assert!(folder.join("cover.jpg").exists());
    let opf = fs::read_to_string(folder.join("metadata.opf")).unwrap();
    assert!(opf.contains("<dc:title>The Odyssey</dc:title>"));
    assert!(opf.contains("calibre:series"));
    assert!(opf.contains("9780140268867"));

    let detail = lib.detail(id).unwrap();
    assert_eq!(detail.book.title, "The Odyssey");
    assert_eq!(detail.book.authors, vec!["Homer".to_string()]);
    assert_eq!(detail.book.series.as_deref(), Some("Greek Epics"));
    assert_eq!(detail.book.series_index, Some(1.0));
    assert_eq!(detail.book.tags, vec!["Classics".to_string(), "Epic".to_string()]);
    assert_eq!(detail.book.published_year, Some(2019));
    assert_eq!(detail.book.language.as_deref(), Some("en"));
    assert_eq!(detail.publisher.as_deref(), Some("Penguin Classics"));
    assert_eq!(detail.isbn13.as_deref(), Some("9780140268867"));
    assert_eq!(detail.isbn10.as_deref(), Some("0140268863"));
    assert_eq!(detail.description.as_deref(), Some("A long voyage home."));
    assert!(detail.book.has_cover);
    assert_eq!(detail.book.primary_format.as_deref(), Some("epub"));
    assert_eq!(detail.book.status, "unread");
    assert_eq!(detail.book.status_source, "auto");
    assert!(detail.identifiers.iter().any(|i| i.kind == "uuid" && i.value.contains("12345678")));
    assert!(detail.files.iter().any(|f| f.format == "epub" && f.file_path == "The Odyssey - Homer.epub"));
    assert_eq!(detail.relative_path, "Library/Homer/The Odyssey (1)");
    assert!(detail.metadata_opf.ends_with("metadata.opf"));
    assert_eq!(detail.progress.percent, 0.0);
    assert!(detail.highlights.is_empty());
    assert_eq!(detail.book.file_hash.as_deref(), Some(partial_md5(&bytes).as_str()));

    let cover = lib.cover(id).unwrap().expect("cover");
    assert_eq!(cover.mime, "image/jpeg");
    assert_eq!(base64_encode(b"hello"), "aGVsbG8=");
    assert_eq!(base64_encode(b"hi"), "aGk=");

    let view = lib.view(&BookFilter::default()).unwrap();
    assert_eq!(view.total, 1);
    assert_eq!(view.stats.books, 1);
    assert_eq!(view.stats.unread, 1);
    assert_eq!(view.authors.len(), 1);
    assert_eq!(view.authors[0].name, "Homer");
    assert_eq!(view.series[0].name, "Greek Epics");
    assert_eq!(view.tags.len(), 2);
    assert!(view.library_path.ends_with("Library"));
}

#[test]
fn dedupe_by_hash_isbn_and_title_author() {
    let (_dir, lib) = library();
    let bytes = sample_epub("The Odyssey", "Homer", "9780140268867", "Epic");
    let first = lib.import_bytes("odyssey.epub", &bytes);
    assert_eq!(first.status, "added");
    let same = lib.import_bytes("another-name.epub", &bytes);
    assert_eq!(same.status, "duplicate");
    assert_eq!(same.reason.as_deref(), Some("file_hash"));
    assert_eq!(same.duplicate_of, first.book_id);

    let mut other = bytes.clone();
    other.extend_from_slice(b"extra");
    let mut other = other[..bytes.len()].to_vec();
    other.push(0);
    let other = {
        let mut v = sample_epub("The Odyssey", "Homer", "9780140268867", "Different");
        v.push(0);
        v
    };
    let _ = other;
    // Different content, same ISBN → duplicate by ISBN.
    let isbn_dup = {
        let bytes2 = build_zip(&[
            ("mimetype", b"application/epub+zip", false),
            (
                "META-INF/container.xml",
                br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#,
                false,
            ),
            (
                "content.opf",
                br#"<package><metadata xmlns:dc="x"><dc:title>Odyssey Copy</dc:title><dc:creator>Homer</dc:creator><dc:identifier opf:scheme="ISBN">9780140268867</dc:identifier></metadata></package>"#,
                false,
            ),
        ]);
        lib.import_bytes("odyssey-copy.epub", &bytes2)
    };
    assert_eq!(isbn_dup.status, "duplicate");
    assert_eq!(isbn_dup.reason.as_deref(), Some("isbn"));

    // Different content, no ISBN, same title+author → duplicate by title_author.
    let ta_dup = {
        let bytes3 = build_zip(&[
            ("mimetype", b"application/epub+zip", false),
            (
                "META-INF/container.xml",
                br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#,
                false,
            ),
            (
                "content.opf",
                br#"<package><metadata xmlns:dc="x"><dc:title>The  Odyssey!</dc:title><dc:creator>Homer</dc:creator></metadata></package>"#,
                false,
            ),
        ]);
        lib.import_bytes("odyssey-2.epub", &bytes3)
    };
    assert_eq!(ta_dup.status, "duplicate");
    assert_eq!(ta_dup.reason.as_deref(), Some("title_author"));

    let view = lib.view(&BookFilter::default()).unwrap();
    assert_eq!(view.total, 1);
}

#[test]
fn pdf_import_extracts_info_and_pages() {
    let (_dir, lib) = library();
    let pdf = sample_pdf("Deep Work", "Cal Newport");
    let res = lib.import_bytes("deep_work.pdf", &pdf);
    assert_eq!(res.status, "added", "{res:?}");
    let detail = lib.detail(res.book_id.unwrap()).unwrap();
    assert_eq!(detail.book.title, "Deep Work");
    assert_eq!(detail.book.authors, vec!["Cal Newport".to_string()]);
    assert_eq!(detail.book.page_count, Some(3));
    assert_eq!(detail.book.published_year, Some(2016));
    assert_eq!(detail.book.tags, vec!["craft".to_string(), "focus".to_string()]);
    assert_eq!(detail.book.primary_format.as_deref(), Some("pdf"));
    assert!(detail.absolute_path.ends_with("Cal Newport/Deep Work (1)"));
}

#[test]
fn pdf_without_useful_info_falls_back_to_filename() {
    let (_dir, lib) = library();
    let pdf = b"%PDF-1.4\n1 0 obj\n<< /Title (Microsoft Word - draft.doc) >>\nendobj\ntrailer\n<< /Info 1 0 R >>\n%%EOF";
    let res = lib.import_bytes("07 - Thinking, Fast and Slow (2011).pdf", pdf);
    assert_eq!(res.status, "added", "{res:?}");
    let detail = lib.detail(res.book_id.unwrap()).unwrap();
    assert_eq!(detail.book.title, "Thinking, Fast and Slow");
    assert_eq!(detail.book.published_year, Some(2011));
    assert!(detail.book.authors.is_empty());
}

#[test]
fn unsupported_format_is_rejected() {
    let (_dir, lib) = library();
    let res = lib.import_bytes("notes.docx", b"whatever");
    assert_eq!(res.status, "error");
    assert!(res.message.unwrap().contains("unsupported format"));
}

#[test]
fn progress_drives_auto_status_and_manual_is_protected() {
    let (_dir, lib) = library();
    let id = lib.import_bytes("odyssey.epub", &sample_epub("The Odyssey", "Homer", "9780140268867", "Epic")).book_id.unwrap();

    let d = lib.set_progress(id, 10.0, None, None).unwrap();
    assert_eq!(d.status.status, "reading");
    assert_eq!(d.status.source, "auto");
    assert!(d.status.started_at.is_some());
    assert_eq!(d.progress.percent, 10.0);

    let d = lib.set_progress(id, 98.5, Some("epubcfi(/6/4)".into()), None).unwrap();
    assert_eq!(d.status.status, "read");
    assert_eq!(d.status.source, "auto");
    assert!(d.status.finished_at.is_some());
    assert_eq!(d.progress.location.as_deref(), Some("epubcfi(/6/4)"));

    // Manual status holds against later progress.
    let d = lib.set_status(id, "on_hold", None).unwrap();
    assert_eq!(d.status.status, "on_hold");
    assert_eq!(d.status.source, "manual");
    let d = lib.set_progress(id, 50.0, None, None).unwrap();
    assert_eq!(d.status.status, "on_hold");

    // want_to_read yields to derived reading, per BookOrbit's rule.
    let d = lib.set_status(id, "want_to_read", None).unwrap();
    assert_eq!(d.status.status, "want_to_read");
    let d = lib.set_progress(id, 5.0, None, None).unwrap();
    assert_eq!(d.status.status, "reading");
    assert_eq!(d.status.source, "auto");

    // Back to zero returns to unread (auto).
    let d = lib.set_progress(id, 0.0, None, None).unwrap();
    assert_eq!(d.status.status, "unread");

    // Invalid status rejected.
    assert!(lib.set_status(id, "napping", None).is_err());
}

#[test]
fn highlights_crud_and_counts() {
    let (_dir, lib) = library();
    let id = lib.import_bytes("odyssey.epub", &sample_epub("The Odyssey", "Homer", "9780140268867", "Epic")).book_id.unwrap();
    let h = lib
        .add_highlight(&NewHighlightInput {
            book_id: id,
            text: "Sing, goddess, of the rage of Achilles".into(),
            note: Some("opening line".into()),
            color: Some("blue".into()),
            chapter: Some("Book 1".into()),
            page: Some(1),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(h.color, "blue");
    assert_eq!(h.style, "highlight");
    assert!(!h.starred);

    let updated = lib
        .update_highlight(
            h.id,
            &HighlightPatch {
                starred: Some(true),
                note: Some("famous".into()),
                color: Some("pink".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(updated.starred);
    assert_eq!(updated.note.as_deref(), Some("famous"));
    assert_eq!(updated.color, "pink");

    let view = lib.view(&BookFilter::default()).unwrap();
    assert_eq!(view.books[0].highlight_count, 1);
    assert_eq!(view.stats.highlights, 1);

    assert!(lib.delete_highlight(h.id).unwrap());
    assert!(!lib.delete_highlight(h.id).unwrap());
    assert!(lib.detail(id).unwrap().highlights.is_empty());
    assert!(lib.add_highlight(&NewHighlightInput { book_id: id, text: "  ".into(), ..Default::default() }).is_err());
    assert!(lib
        .add_highlight(&NewHighlightInput { book_id: id, text: "ok".into(), style: Some("wavy".into()), ..Default::default() })
        .is_err());

    // W96 — page annotations: ink and snapshots carry their geometry in the
    // locator and no quoted text of their own.
    let ink = lib
        .add_highlight(&NewHighlightInput {
            book_id: id,
            text: String::new(),
            style: Some("ink".into()),
            color: Some("amber".into()),
            location: Some("p3:ink:pen:amber:m:0.1,0.2 0.3,0.4".into()),
            page: Some(3),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(ink.style, "ink");
    let snap = lib
        .add_highlight(&NewHighlightInput {
            book_id: id,
            text: String::new(),
            style: Some("snapshot".into()),
            location: Some("p3:snap:0.1,0.2,0.4,0.3".into()),
            page: Some(3),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(snap.style, "snapshot");
    // a text highlight still needs its text
    assert!(lib.add_highlight(&NewHighlightInput { book_id: id, text: String::new(), style: Some("note".into()), ..Default::default() }).is_err());
}

#[test]
fn collections_and_filters() {
    let (_dir, lib) = library();
    let a = lib.import_bytes("odyssey.epub", &sample_epub("The Odyssey", "Homer", "9780140268867", "Epic")).book_id.unwrap();
    let b = lib.import_bytes("deep_work.pdf", &sample_pdf("Deep Work", "Cal Newport")).book_id.unwrap();

    let col = lib.create_collection("Great Books", Some("to reread")).unwrap();
    assert_eq!(col.name, "Great Books");
    assert!(lib.create_collection("great books", None).is_err());
    let d = lib.set_book_collections(a, &[col.id]).unwrap();
    assert_eq!(d.collections.len(), 1);
    assert_eq!(d.book.collection_ids, vec![col.id]);

    let view = lib.view(&BookFilter::default()).unwrap();
    assert_eq!(view.total, 2);
    assert_eq!(view.collections[0].book_count, 1);
    assert_eq!(view.statuses.len(), 1);

    let by_col = lib.view(&BookFilter { collection: Some(col.id), ..Default::default() }).unwrap();
    assert_eq!(by_col.books.len(), 1);
    assert_eq!(by_col.books[0].id, a);

    let by_author = lib.view(&BookFilter { author: Some("cal newport".into()), ..Default::default() }).unwrap();
    assert_eq!(by_author.books.len(), 1);
    assert_eq!(by_author.books[0].id, b);

    let by_series = lib.view(&BookFilter { series: Some("Greek Epics".into()), ..Default::default() }).unwrap();
    assert_eq!(by_series.books.len(), 1);

    let by_tag = lib.view(&BookFilter { tag: Some("focus".into()), ..Default::default() }).unwrap();
    assert_eq!(by_tag.books.len(), 1);

    let by_format = lib.view(&BookFilter { format: Some("pdf".into()), ..Default::default() }).unwrap();
    assert_eq!(by_format.books.len(), 1);

    let by_query = lib.view(&BookFilter { query: Some("odyssey".into()), ..Default::default() }).unwrap();
    assert_eq!(by_query.books.len(), 1);

    let by_isbn = lib.view(&BookFilter { query: Some("9780140268867".into()), ..Default::default() }).unwrap();
    assert_eq!(by_isbn.books.len(), 1);

    lib.set_progress(a, 40.0, None, None).unwrap();
    let reading = lib.view(&BookFilter { status: Some("reading".into()), ..Default::default() }).unwrap();
    assert_eq!(reading.books.len(), 1);
    assert_eq!(reading.books[0].id, a);

    let by_author_sort = lib.view(&BookFilter { sort: Some("author".into()), ..Default::default() }).unwrap();
    assert_eq!(by_author_sort.books[0].authors, vec!["Homer".to_string()]);
    assert_eq!(by_author_sort.books[1].authors, vec!["Cal Newport".to_string()]);

    assert!(lib.delete_collection(col.id).unwrap());
    assert!(lib.detail(a).unwrap().collections.is_empty());
}

#[test]
fn update_metadata_renames_folder_and_file() {
    let (dir, lib) = library();
    let id = lib.import_bytes("odyssey.epub", &sample_epub("The Odyssey", "Homer", "9780140268867", "Epic")).book_id.unwrap();
    let detail = lib
        .update_book(
            id,
            &BookPatch {
                title: Some("Odyssey: A New Translation".into()),
                subtitle: Some("Translated by Emily Wilson".into()),
                authors: Some(vec!["Emily Wilson".into(), "Homer".into()]),
                series: Some("Greek Epics".into()),
                series_index: Some(2.0),
                tags: Some(vec!["Classics".into(), "Translation".into()]),
                publisher: Some("Norton".into()),
                published_year: Some(2017),
                language: Some("en".into()),
                isbn13: Some("9780393356250".into()),
                rating: Some(9),
                page_count: Some(582),
                description: Some("A fresh translation.".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(detail.book.title, "Odyssey: A New Translation");
    assert_eq!(detail.book.authors, vec!["Emily Wilson".to_string(), "Homer".to_string()]);
    assert_eq!(detail.book.series_index, Some(2.0));
    assert_eq!(detail.book.tags, vec!["Classics".to_string(), "Translation".to_string()]);
    assert_eq!(detail.book.rating, Some(9));
    assert_eq!(detail.book.page_count, Some(582));
    assert_eq!(detail.book.subtitle.as_deref(), Some("Translated by Emily Wilson"));
    let new_dir = dir.path().join("Library/Emily Wilson/Odyssey A New Translation (1)");
    assert!(new_dir.join("Odyssey A New Translation - Emily Wilson.epub").exists());
    assert!(new_dir.join("cover.jpg").exists());
    assert!(!dir.path().join("Library/Homer").exists());
    let opf = fs::read_to_string(new_dir.join("metadata.opf")).unwrap();
    assert!(opf.contains("Odyssey: A New Translation"));
    assert!(opf.contains("Emily Wilson"));
    assert!(opf.contains("calibre:series_index"));
    assert!(opf.contains("Norton"));

    // Clearing series and rating.
    let detail = lib
        .update_book(
            id,
            &BookPatch {
                series: Some(String::new()),
                rating: Some(0),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(detail.book.series.is_none());
    assert!(detail.book.series_index.is_none());
    assert!(detail.book.rating.is_none());
}

#[test]
fn remove_book_deletes_folder_and_rows() {
    let (dir, lib) = library();
    let id = lib.import_bytes("odyssey.epub", &sample_epub("The Odyssey", "Homer", "9780140268867", "Epic")).book_id.unwrap();
    assert!(dir.path().join("Library/Homer/The Odyssey (1)").exists());
    assert!(lib.remove_book(id).unwrap());
    assert!(!dir.path().join("Library/Homer/The Odyssey (1)").exists());
    assert!(!dir.path().join("Library/Homer").exists());
    assert!(lib.detail(id).is_err());
    assert!(!lib.remove_book(id).unwrap());
    let view = lib.view(&BookFilter::default()).unwrap();
    assert_eq!(view.total, 0);
}

#[test]
fn rescan_adopts_folder_and_marks_missing() {
    let (dir, lib) = library();
    let bytes = sample_epub("Republic", "Plato", "9780140455113", "Philosophy");
    let folder = dir.path().join("Library/Plato/Republic (42)");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("Republic - Plato.epub"), &bytes).unwrap();

    let report = lib.rescan().unwrap();
    assert_eq!(report.adopted, 1);
    assert_eq!(report.folders_scanned, 1);
    let view = lib.view(&BookFilter::default()).unwrap();
    assert_eq!(view.total, 1);
    assert_eq!(view.books[0].path, "Plato/Republic (42)");
    assert_eq!(view.books[0].title, "Republic");
    assert_eq!(view.books[0].authors, vec!["Plato".to_string()]);
    assert!(folder.join("cover.jpg").exists());
    assert!(folder.join("metadata.opf").exists());

    // A second scan is a no-op.
    let again = lib.rescan().unwrap();
    assert_eq!(again.adopted, 0);
    assert_eq!(again.folders_scanned, 1);

    // Removing the folder marks the book missing, not deleted.
    fs::remove_dir_all(dir.path().join("Library/Plato")).unwrap();
    let report = lib.rescan().unwrap();
    assert_eq!(report.marked_missing, 1);
    let view = lib.view(&BookFilter::default()).unwrap();
    assert!(!view.books[0].present);
}

#[test]
fn zip_reader_reads_deflated_entries() {
    let bytes = sample_epub("Deflated", "Someone", "9780000000002", "Test");
    let meta = extract_metadata("deflated.epub", &bytes);
    assert_eq!(meta.title.as_deref(), Some("Deflated"));
    assert_eq!(meta.authors, vec!["Someone".to_string()]);
    assert!(meta.cover.is_some());
}

#[test]
fn import_paths_tallies_report() {
    let dir = TempDir::new().unwrap();
    let lib = BookLibrary::open(dir.path()).unwrap();
    let src = TempDir::new().unwrap();
    let epub_path = src.path().join("odyssey.epub");
    fs::write(&epub_path, sample_epub("The Odyssey", "Homer", "9780140268867", "Epic")).unwrap();
    let pdf_path = src.path().join("deep_work.pdf");
    fs::write(&pdf_path, sample_pdf("Deep Work", "Cal Newport")).unwrap();
    let missing = src.path().join("nope.epub");
    let report = lib.import_paths(&[
        epub_path.display().to_string(),
        pdf_path.display().to_string(),
        epub_path.display().to_string(),
        missing.display().to_string(),
    ]);
    assert_eq!(report.added, 2);
    assert_eq!(report.duplicates, 1);
    assert_eq!(report.errors, 1);
    assert_eq!(report.cancelled, 0);
    assert_eq!(report.results.len(), 4);
    assert_eq!(lib.view(&BookFilter::default()).unwrap().total, 2);
}

#[test]
fn cancelled_import_paths_leave_the_library_untouched() {
    let dir = TempDir::new().unwrap();
    let lib = BookLibrary::open(dir.path()).unwrap();
    let src = TempDir::new().unwrap();
    let epub_path = src.path().join("odyssey.epub");
    fs::write(&epub_path, sample_epub("The Odyssey", "Homer", "9780140268867", "Epic")).unwrap();
    let pdf_path = src.path().join("deep_work.pdf");
    fs::write(&pdf_path, sample_pdf("Deep Work", "Cal Newport")).unwrap();
    let flag = AtomicBool::new(true);
    let report = lib.import_paths_cancellable(
        &[epub_path.display().to_string(), pdf_path.display().to_string()],
        Some(&flag),
    );
    assert_eq!(report.added, 0);
    assert_eq!(report.errors, 0);
    assert_eq!(report.cancelled, 2);
    assert!(report.results.iter().all(|r| r.status == "cancelled" && r.message.as_deref() == Some("Import cancelled")));
    assert_eq!(lib.view(&BookFilter::default()).unwrap().total, 0);
    assert!(!dir.path().join("Library").join("metadata.db").exists() || lib.view(&BookFilter::default()).unwrap().books.is_empty());
}


fn reading_epub() -> Vec<u8> {
    let container = r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;
    let opf = r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:00000000-0000-0000-0000-000000000001</dc:identifier>
    <dc:title>The Slip-Box</dc:title>
    <dc:creator>N. Luhmann</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>"#;
    let ch1 = r#"<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title><style>p{color:red}</style></head><body><h1>Thinking in writing</h1><p onclick="x()">The work of thinking is done on paper.</p><script>alert(1)</script><p>A note is a settled sentence.</p></body></html>"#;
    let ch2 = r#"<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h2>The slip-box</h2><p>To put a new note into the slip-box, ask what it connects to.</p></body></html>"#;
    build_zip(&[
        ("mimetype", b"application/epub+zip", false),
        ("META-INF/container.xml", container.as_bytes(), true),
        ("OEBPS/content.opf", opf.as_bytes(), true),
        ("OEBPS/ch1.xhtml", ch1.as_bytes(), true),
        ("OEBPS/ch2.xhtml", ch2.as_bytes(), true),
    ])
}

#[test]
fn read_epub_reflows_chapters_sanitized_with_plain_text() {
    use crate::library::read::BookRead;
    let (_dir, lib) = library();
    let id = lib.import_bytes("slip-box.epub", &reading_epub()).book_id.unwrap();
    let read: BookRead = lib.read_book(id).unwrap();
    assert_eq!(read.format, "epub");
    assert_eq!(read.mode, "reflow");
    assert_eq!(read.chapters.len(), 2);
    assert_eq!(read.chapters[0].title, "Thinking in writing");
    assert_eq!(read.chapters[1].title, "The slip-box");
    let html = read.chapters[0].html.as_deref().unwrap();
    assert!(!html.contains("<script"), "scripts are stripped");
    assert!(!html.contains("onclick"), "event handlers are stripped");
    assert!(html.contains("The work of thinking is done on paper."));
    assert!(read.chapters[0].text.contains("A note is a settled sentence."));
    assert!(read.chapters[0].page.is_none());

    // resume comes from the stored progress location
    lib.set_progress(id, 50.0, Some("c1".into()), None).unwrap();
    let again = lib.read_book(id).unwrap();
    let resume = again.resume.expect("resume point");
    assert_eq!(resume.chapter, 1);

    // page images are a PDF-only feature
    assert!(lib.page_image(id, 1, 100).is_err());
}

#[test]
fn book_file_returns_the_books_own_bytes() {
    let (_dir, lib) = library();
    let bytes = sample_pdf("Deep Work", "Cal Newport");
    let id = lib.import_bytes("deep-work.pdf", &bytes).book_id.unwrap();
    let file = lib.book_file(id).unwrap();
    assert_eq!(file.mime, "application/pdf");
    assert_eq!(file.size_bytes, bytes.len());
    assert_eq!(file.data_base64, super::base64_encode(&bytes));

    let epub = lib.import_bytes("slip-box.epub", &reading_epub()).book_id.unwrap();
    let file = lib.book_file(epub).unwrap();
    assert_eq!(file.mime, "application/epub+zip");
}
