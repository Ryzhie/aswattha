//! YAML frontmatter: parse a note file into frontmatter fields + body, and
//! render canonical frontmatter back out.
//!
//! Canonical key order: `id`, `title`, `type`, `tags`, `aliases`, `created`,
//! `updated`, then any unknown keys sorted. Unknown keys are preserved.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use serde_yaml_ng::{Mapping, Number, Value as YamlValue};

use crate::error::{AswatthaError, Result};

const RESERVED: &[&str] = &[
    "id", "title", "type", "tags", "aliases", "created", "updated",
];

/// Raw frontmatter parsed from a file, before defaults are applied.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedFrontmatter {
    pub id: Option<String>,
    pub title: Option<String>,
    pub note_type: Option<String>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub extra: BTreeMap<String, JsonValue>,
}

/// Canonical frontmatter stored in a note's Loro document and projected to
/// the Markdown file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Frontmatter {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_type: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub created: String,
    pub updated: String,
    #[serde(default)]
    pub extra: BTreeMap<String, JsonValue>,
}

impl Frontmatter {
    pub fn new(
        id: impl Into<String>,
        title: impl Into<String>,
        created: impl Into<String>,
        updated: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            note_type: None,
            tags: Vec::new(),
            aliases: Vec::new(),
            created: created.into(),
            updated: updated.into(),
            extra: BTreeMap::new(),
        }
    }
}

/// Split a note file into `(yaml, body)`. Returns `(None, content)` when the
/// file does not start with a `---` frontmatter fence.
pub fn split_frontmatter(content: &str) -> (Option<&str>, &str) {
    let trimmed = content.strip_prefix('\u{feff}').unwrap_or(content);
    if !(trimmed.starts_with("---\n") || trimmed.starts_with("---\r\n")) {
        return (None, content);
    }
    let first_nl = match trimmed.find('\n') {
        Some(i) => i + 1,
        None => return (None, content),
    };
    let yaml_start = first_nl;
    let mut offset = first_nl;
    while offset <= trimmed.len() {
        let rest = &trimmed[offset..];
        let (line, next) = match rest.find('\n') {
            Some(i) => (&rest[..i], offset + i + 1),
            None => (rest, trimmed.len()),
        };
        let line = line.trim_end_matches('\r');
        if line == "---" || line == "..." {
            let yaml = &trimmed[yaml_start..offset];
            let body = if next <= trimmed.len() {
                &trimmed[next..]
            } else {
                ""
            };
            return (Some(yaml), body);
        }
        if next >= trimmed.len() {
            break;
        }
        offset = next;
    }
    (None, content)
}

/// Parse the YAML text between the frontmatter fences.
pub fn parse_frontmatter(yaml: &str) -> Result<ParsedFrontmatter> {
    if yaml.trim().is_empty() {
        return Ok(ParsedFrontmatter::default());
    }
    let value: YamlValue = serde_yaml_ng::from_str(yaml)
        .map_err(|e| AswatthaError::InvalidFrontmatter(e.to_string()))?;
    let map = match value {
        YamlValue::Null => return Ok(ParsedFrontmatter::default()),
        YamlValue::Mapping(m) => m,
        _ => {
            return Err(AswatthaError::InvalidFrontmatter(
                "frontmatter must be a mapping".into(),
            ))
        }
    };
    let mut out = ParsedFrontmatter::default();
    for (key, value) in map {
        let key = match key {
            YamlValue::String(s) => s,
            other => scalar_to_string(&other).unwrap_or_default(),
        };
        match key.as_str() {
            "id" => out.id = scalar_to_string(&value).filter(|s| !s.trim().is_empty()),
            "title" => out.title = scalar_to_string(&value),
            "type" => out.note_type = scalar_to_string(&value).filter(|s| !s.trim().is_empty()),
            "tags" => out.tags = string_list(&value, true),
            "aliases" => out.aliases = string_list(&value, false),
            "created" => out.created = scalar_to_string(&value),
            "updated" => out.updated = scalar_to_string(&value),
            _ => {
                if !RESERVED.contains(&key.as_str()) {
                    out.extra.insert(key, yaml_to_json(&value));
                }
            }
        }
    }
    Ok(out)
}

/// Parse a whole note file into `(Option<ParsedFrontmatter>, body)` with CRLF
/// normalized to LF in the body.
pub fn parse_note_file(content: &str) -> Result<(Option<ParsedFrontmatter>, String)> {
    let (yaml, body) = split_frontmatter(content);
    let body = body.replace("\r\n", "\n");
    match yaml {
        Some(yaml) => Ok((Some(parse_frontmatter(yaml)?), body)),
        None => Ok((None, body)),
    }
}

/// Render canonical frontmatter, including the opening and closing fences.
pub fn render_frontmatter(fm: &Frontmatter) -> String {
    let mut map = Mapping::new();
    map.insert(
        YamlValue::String("id".into()),
        YamlValue::String(fm.id.clone()),
    );
    map.insert(
        YamlValue::String("title".into()),
        YamlValue::String(fm.title.clone()),
    );
    if let Some(t) = &fm.note_type {
        map.insert(
            YamlValue::String("type".into()),
            YamlValue::String(t.clone()),
        );
    }
    if !fm.tags.is_empty() {
        map.insert(
            YamlValue::String("tags".into()),
            YamlValue::Sequence(
                fm.tags
                    .iter()
                    .map(|s| YamlValue::String(s.clone()))
                    .collect(),
            ),
        );
    }
    if !fm.aliases.is_empty() {
        map.insert(
            YamlValue::String("aliases".into()),
            YamlValue::Sequence(
                fm.aliases
                    .iter()
                    .map(|s| YamlValue::String(s.clone()))
                    .collect(),
            ),
        );
    }
    map.insert(
        YamlValue::String("created".into()),
        YamlValue::String(fm.created.clone()),
    );
    map.insert(
        YamlValue::String("updated".into()),
        YamlValue::String(fm.updated.clone()),
    );
    for (key, value) in &fm.extra {
        if RESERVED.contains(&key.as_str()) {
            continue;
        }
        map.insert(YamlValue::String(key.clone()), json_to_yaml(value));
    }
    let yaml = serde_yaml_ng::to_string(&YamlValue::Mapping(map)).unwrap_or_default();
    let yaml = yaml.trim_end_matches('\n');
    format!("---\n{yaml}\n---\n")
}

/// Render a complete canonical note file (frontmatter + body). The body must
/// already be canonical (blocks joined by blank lines, single trailing LF).
pub fn render_file(fm: &Frontmatter, body: &str) -> String {
    format!("{}{}", render_frontmatter(fm), body)
}

fn scalar_to_string(v: &YamlValue) -> Option<String> {
    match v {
        YamlValue::String(s) => Some(s.clone()),
        YamlValue::Number(n) => Some(n.to_string()),
        YamlValue::Bool(b) => Some(b.to_string()),
        YamlValue::Null => None,
        _ => serde_yaml_ng::to_string(v)
            .ok()
            .map(|s| s.trim().to_string()),
    }
}

fn string_list(v: &YamlValue, split_commas: bool) -> Vec<String> {
    match v {
        YamlValue::Sequence(seq) => seq
            .iter()
            .filter_map(scalar_to_string)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect(),
        YamlValue::String(s) => {
            if split_commas {
                s.split(',')
                    .map(|p| p.trim().to_string())
                    .filter(|p| !p.is_empty())
                    .collect()
            } else {
                let t = s.trim();
                if t.is_empty() {
                    Vec::new()
                } else {
                    vec![t.to_string()]
                }
            }
        }
        YamlValue::Null => Vec::new(),
        other => scalar_to_string(other).into_iter().collect(),
    }
}

fn yaml_to_json(v: &YamlValue) -> JsonValue {
    match v {
        YamlValue::Null => JsonValue::Null,
        YamlValue::Bool(b) => JsonValue::Bool(*b),
        YamlValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                JsonValue::from(i)
            } else if let Some(u) = n.as_u64() {
                JsonValue::from(u)
            } else {
                n.as_f64().map(JsonValue::from).unwrap_or(JsonValue::Null)
            }
        }
        YamlValue::String(s) => JsonValue::String(s.clone()),
        YamlValue::Sequence(seq) => JsonValue::Array(seq.iter().map(yaml_to_json).collect()),
        YamlValue::Mapping(m) => {
            let mut out = serde_json::Map::new();
            for (k, val) in m {
                let key = match k {
                    YamlValue::String(s) => s.clone(),
                    other => serde_yaml_ng::to_string(other)
                        .unwrap_or_default()
                        .trim()
                        .to_string(),
                };
                out.insert(key, yaml_to_json(val));
            }
            JsonValue::Object(out)
        }
        YamlValue::Tagged(t) => yaml_to_json(&t.value),
    }
}

fn json_to_yaml(v: &JsonValue) -> YamlValue {
    match v {
        JsonValue::Null => YamlValue::Null,
        JsonValue::Bool(b) => YamlValue::Bool(*b),
        JsonValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                YamlValue::Number(Number::from(i))
            } else if let Some(u) = n.as_u64() {
                YamlValue::Number(Number::from(u))
            } else {
                YamlValue::Number(Number::from(n.as_f64().unwrap_or(0.0)))
            }
        }
        JsonValue::String(s) => YamlValue::String(s.clone()),
        JsonValue::Array(a) => YamlValue::Sequence(a.iter().map(json_to_yaml).collect()),
        JsonValue::Object(o) => {
            let mut m = Mapping::new();
            for (k, val) in o {
                m.insert(YamlValue::String(k.clone()), json_to_yaml(val));
            }
            YamlValue::Mapping(m)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn splits_frontmatter_and_body() {
        let src = "---\nid: 01ARZ3NDEKTSV4RRFFQ69G5FAV\ntitle: Hello\n---\nBody text\n";
        let (yaml, body) = split_frontmatter(src);
        assert!(yaml.unwrap().contains("title: Hello"));
        assert_eq!(body, "Body text\n");
    }

    #[test]
    fn no_frontmatter_returns_whole_content() {
        let src = "# Heading\n\nJust body\n";
        let (yaml, body) = split_frontmatter(src);
        assert!(yaml.is_none());
        assert_eq!(body, src);
    }

    #[test]
    fn parses_fields_and_preserves_extra() {
        let yaml = "id: abc\ntitle: My Note\ntype: concept\ntags: [maths, physics]\naliases:\n  - MN\ncreated: 2026-12-01T10:00:00Z\nupdated: 2026-12-02T10:00:00Z\nstatus: draft\nrating: 4\nmeta:\n  source: book\n";
        let p = parse_frontmatter(yaml).unwrap();
        assert_eq!(p.id.as_deref(), Some("abc"));
        assert_eq!(p.title.as_deref(), Some("My Note"));
        assert_eq!(p.note_type.as_deref(), Some("concept"));
        assert_eq!(p.tags, vec!["maths", "physics"]);
        assert_eq!(p.aliases, vec!["MN"]);
        assert_eq!(p.extra.get("status"), Some(&json!("draft")));
        assert_eq!(p.extra.get("rating"), Some(&json!(4)));
        assert_eq!(p.extra.get("meta"), Some(&json!({"source": "book"})));
    }

    #[test]
    fn scalar_tags_split_on_commas() {
        let p = parse_frontmatter("tags: maths, physics").unwrap();
        assert_eq!(p.tags, vec!["maths", "physics"]);
    }

    #[test]
    fn canonical_render_roundtrips() {
        let mut fm = Frontmatter::new(
            "01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "Hello: world",
            "2026-12-29T15:00:00Z",
            "2026-12-29T15:00:00Z",
        );
        fm.tags = vec!["a".into(), "b".into()];
        fm.aliases = vec!["Hi".into()];
        fm.note_type = Some("note".into());
        fm.extra.insert("zebra".into(), json!("yes"));
        fm.extra.insert("alpha".into(), json!([1, 2, 3]));
        let rendered = render_file(&fm, "First paragraph.\n\nSecond paragraph.\n");
        let (yaml, body) = split_frontmatter(&rendered);
        assert!(yaml.is_some());
        assert_eq!(body, "First paragraph.\n\nSecond paragraph.\n");
        let p = parse_frontmatter(yaml.unwrap()).unwrap();
        assert_eq!(p.id.as_deref(), Some(fm.id.as_str()));
        assert_eq!(p.title.as_deref(), Some(fm.title.as_str()));
        assert_eq!(p.tags, fm.tags);
        assert_eq!(p.aliases, fm.aliases);
        assert_eq!(p.note_type, fm.note_type);
        assert_eq!(p.extra, fm.extra);
        // deterministic: rendering twice gives identical bytes
        assert_eq!(render_frontmatter(&fm), render_frontmatter(&fm));
        // alpha sorts before zebra
        let yaml = yaml.unwrap();
        let alpha_pos = yaml.find("alpha:").unwrap();
        let zebra_pos = yaml.find("zebra:").unwrap();
        assert!(alpha_pos < zebra_pos);
    }

    #[test]
    fn yaml_quotes_ambiguous_strings() {
        let mut fm = Frontmatter::new(
            "id1",
            "true",
            "2026-12-29T15:00:00Z",
            "2026-12-29T15:00:00Z",
        );
        fm.extra.insert("flag".into(), json!(true));
        let out = render_frontmatter(&fm);
        let p = parse_frontmatter(split_frontmatter(&out).0.unwrap()).unwrap();
        assert_eq!(p.title.as_deref(), Some("true"));
        assert_eq!(p.extra.get("flag"), Some(&json!(true)));
    }

    #[test]
    fn rejects_non_mapping_frontmatter() {
        assert!(parse_frontmatter("- a\n- b\n").is_err());
    }
}
