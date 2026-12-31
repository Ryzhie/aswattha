//! Calibre-compatible `metadata.opf` backup written beside every book folder.
//!
//! The folder stays readable by Calibre and BookOrbit because the sidecar
//! carries the same fields the database holds: title, creators with file-as,
//! identifiers, language, publisher, date, subjects, series and cover.

pub fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

#[derive(Debug, Clone, Default)]
pub struct OpfRecord {
    pub uuid: String,
    pub title: String,
    pub sort_title: Option<String>,
    pub subtitle: Option<String>,
    pub authors: Vec<(String, String)>,
    pub language: Option<String>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub description: Option<String>,
    pub tags: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub isbn10: Option<String>,
    pub isbn13: Option<String>,
    pub identifiers: Vec<(String, String)>,
    pub rating: Option<i64>,
    pub page_count: Option<i64>,
    pub cover_file: Option<String>,
    pub formats: Vec<String>,
}

pub fn render_opf(rec: &OpfRecord) -> String {
    let mut out = String::new();
    out.push_str("<?xml version='1.0' encoding='utf-8'?>\n");
    out.push_str("<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"2.0\" unique-identifier=\"uuid_id\">\n");
    out.push_str("  <metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:opf=\"http://www.idpf.org/2007/opf\">\n");
    out.push_str(&format!("    <dc:title>{}</dc:title>\n", xml_escape(&rec.title)));
    if let Some(sub) = rec.subtitle.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&format!("    <dc:title>{}</dc:title>\n", xml_escape(sub)));
    }
    if let Some(sort) = rec.sort_title.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&format!(
            "    <meta name=\"calibre:title_sort\" content=\"{}\"/>\n",
            xml_escape(sort)
        ));
    }
    for (name, sort) in &rec.authors {
        out.push_str(&format!(
            "    <dc:creator opf:file-as=\"{}\" opf:role=\"aut\">{}</dc:creator>\n",
            xml_escape(sort),
            xml_escape(name)
        ));
    }
    out.push_str("    <dc:contributor opf:role=\"bkp\">Aswattha</dc:contributor>\n");
    out.push_str(&format!(
        "    <dc:identifier id=\"uuid_id\" opf:scheme=\"uuid\">{}</dc:identifier>\n",
        xml_escape(&rec.uuid)
    ));
    if let Some(isbn) = rec.isbn13.as_deref().or(rec.isbn10.as_deref()) {
        out.push_str(&format!(
            "    <dc:identifier opf:scheme=\"ISBN\">{}</dc:identifier>\n",
            xml_escape(isbn)
        ));
    }
    for (kind, value) in &rec.identifiers {
        if kind == "uuid" || kind == "isbn" {
            continue;
        }
        out.push_str(&format!(
            "    <dc:identifier opf:scheme=\"{}\">{}</dc:identifier>\n",
            xml_escape(kind),
            xml_escape(value)
        ));
    }
    if let Some(lang) = rec.language.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&format!("    <dc:language>{}</dc:language>\n", xml_escape(lang)));
    }
    if let Some(pubr) = rec.publisher.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&format!("    <dc:publisher>{}</dc:publisher>\n", xml_escape(pubr)));
    }
    if let Some(date) = rec.published_date.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&format!("    <dc:date>{}</dc:date>\n", xml_escape(date)));
    }
    if let Some(desc) = rec.description.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&format!("    <dc:description>{}</dc:description>\n", xml_escape(desc)));
    }
    for tag in &rec.tags {
        out.push_str(&format!("    <dc:subject>{}</dc:subject>\n", xml_escape(tag)));
    }
    if let Some(series) = rec.series.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&format!(
            "    <meta name=\"calibre:series\" content=\"{}\"/>\n",
            xml_escape(series)
        ));
        if let Some(index) = rec.series_index {
            out.push_str(&format!(
                "    <meta name=\"calibre:series_index\" content=\"{}\"/>\n",
                format_index(index)
            ));
        }
    }
    if let Some(rating) = rec.rating {
        out.push_str(&format!("    <meta name=\"calibre:rating\" content=\"{}\"/>\n", rating.clamp(0, 10)));
    }
    if let Some(pages) = rec.page_count {
        out.push_str(&format!("    <meta name=\"calibre:pages\" content=\"{}\"/>\n", pages.max(0)));
    }
    if let Some(cover) = rec.cover_file.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&format!("    <meta name=\"cover\" content=\"{}\"/>\n", xml_escape(cover)));
    }
    out.push_str("  </metadata>\n");
    out.push_str("  <manifest>\n");
    if let Some(cover) = rec.cover_file.as_deref().filter(|s| !s.is_empty()) {
        let media = if cover.to_lowercase().ends_with(".png") {
            "image/png"
        } else if cover.to_lowercase().ends_with(".webp") {
            "image/webp"
        } else if cover.to_lowercase().ends_with(".gif") {
            "image/gif"
        } else {
            "image/jpeg"
        };
        out.push_str(&format!(
            "    <item id=\"cover\" href=\"{}\" media-type=\"{}\"/>\n",
            xml_escape(cover),
            media
        ));
    }
    out.push_str("  </manifest>\n");
    out.push_str("  <guide>\n");
    if let Some(cover) = rec.cover_file.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&format!(
            "    <reference type=\"cover\" title=\"Cover\" href=\"{}\"/>\n",
            xml_escape(cover)
        ));
    }
    out.push_str("  </guide>\n");
    out.push_str("</package>\n");
    out
}

pub fn format_index(index: f64) -> String {
    if (index.fract()).abs() < 1e-9 {
        format!("{}", index as i64)
    } else {
        let s = format!("{index:.2}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}
