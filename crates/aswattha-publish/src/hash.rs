//! Canonical content hash shared with the study-site publish API.
//!
//! The server computes the same hash in `api/_garden.js` (`contentHash`):
//! a version line followed by `name:byteLength:value\n` for a fixed field
//! order. Tags/aliases/cssclasses are joined with U+001F; `data` and `meta`
//! use a canonical JSON encoding with sorted object keys. The hash is what the
//! publish dialog compares to classify a note as NEW / CHANGED / UNCHANGED.

use serde_json::Value;
use sha2::{Digest, Sha256};

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    hex::encode(h.finalize())
}

/// Compact JSON with object keys sorted recursively (matches the JS
/// `canonicalJson` helper).
pub fn canonical_json(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string()),
        Value::Array(items) => {
            let inner: Vec<String> = items.iter().map(canonical_json).collect();
            format!("[{}]", inner.join(","))
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let inner: Vec<String> = keys
                .iter()
                .map(|k| {
                    let key = serde_json::to_string(*k).unwrap_or_else(|_| "\"\"".to_string());
                    format!("{}:{}", key, canonical_json(&map[*k]))
                })
                .collect();
            format!("{{{}}}", inner.join(","))
        }
    }
}

/// The fields that feed the content hash.
#[derive(Debug, Clone)]
pub struct ContentFields<'a> {
    pub kind: &'a str,
    pub title: &'a str,
    pub description: &'a str,
    pub tags: &'a [String],
    pub aliases: &'a [String],
    pub date: &'a str,
    pub visibility: &'a str,
    pub status: &'a str,
    pub markdown: &'a str,
    pub data: Option<&'a Value>,
    pub cover: Option<&'a str>,
    pub cssclasses: &'a [String],
    pub meta_extra: Option<&'a Value>,
}

const EMPTY_OBJECT: &str = "{}";

pub fn content_hash(fields: &ContentFields<'_>) -> String {
    let mut out = String::from("aswattha-publish-v1\n");
    let mut add = |name: &str, value: &str| {
        out.push_str(name);
        out.push(':');
        out.push_str(&value.len().to_string());
        out.push(':');
        out.push_str(value);
        out.push('\n');
    };
    let join = |items: &[String]| items.join("\u{1f}");
    add("kind", fields.kind);
    add("title", fields.title);
    add("description", fields.description);
    add("tags", &join(fields.tags));
    add("aliases", &join(fields.aliases));
    add("date", fields.date);
    add("visibility", fields.visibility);
    add("status", fields.status);
    add("markdown", fields.markdown);
    let data = match fields.data {
        Some(v) => canonical_json(v),
        None => String::new(),
    };
    add("data", &data);
    add("cover", fields.cover.unwrap_or(""));
    add("cssclasses", &join(fields.cssclasses));
    let meta = match fields.meta_extra {
        Some(v) => canonical_json(v),
        None => EMPTY_OBJECT.to_string(),
    };
    add("meta", &meta);
    sha256_hex(out.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_matches_js_server_vector() {
        // Computed by `contentHash` in study-site/api/_garden.js (Node) for the
        // same inputs; see reports/ORIG-55.md.
        let tags = vec!["a".to_string(), "b".to_string()];
        let aliases = vec!["x".to_string()];
        let css = vec!["essay".to_string()];
        let cover = format!("garden/assets/{}.png", "a".repeat(64));
        let fields = ContentFields {
            kind: "note",
            title: "Hash Vector",
            description: "d",
            tags: &tags,
            aliases: &aliases,
            date: "2026-12-29",
            visibility: "private",
            status: "published",
            markdown: "Hello **world**\n",
            data: None,
            cover: Some(&cover),
            cssclasses: &css,
            meta_extra: None,
        };
        assert_eq!(
            content_hash(&fields),
            "deb3075b9a85a4e4e1e2c95509faa18b3b18733f04e0084829fe31e6bd5d147d"
        );
    }

    #[test]
    fn canonical_json_sorts_keys() {
        let v: Value = serde_json::from_str(r#"{"b":1,"a":{"z":true,"y":[1,"x"]}}"#).unwrap();
        assert_eq!(canonical_json(&v), r#"{"a":{"y":[1,"x"],"z":true},"b":1}"#);
    }

    #[test]
    fn hash_changes_with_status_and_visibility() {
        let none: Vec<String> = Vec::new();
        let base = ContentFields {
            kind: "note",
            title: "T",
            description: "",
            tags: &none,
            aliases: &none,
            date: "2026-12-29",
            visibility: "public",
            status: "published",
            markdown: "body",
            data: None,
            cover: None,
            cssclasses: &none,
            meta_extra: None,
        };
        let h1 = content_hash(&base);
        let h2 = content_hash(&ContentFields {
            visibility: "private",
            ..base.clone()
        });
        let h3 = content_hash(&ContentFields {
            status: "draft",
            ..base
        });
        assert_ne!(h1, h2);
        assert_ne!(h1, h3);
    }
}
