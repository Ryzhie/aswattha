//! W117 — Plugins: local plugin folders in `.aswattha/plugins/<id>/plugin.json`.
//!
//! A plugin is a folder with a manifest. The manifest lists plain commands —
//! a seeded note, a block of text to insert, or a URL to open — and nothing
//! else: there is no scripting engine and no code is executed from a plugin
//! folder. A manifest that cannot be read or does not fit the schema is
//! skipped with one plain line and never takes the other plugins down with it.
//! The full schema lives in `docs/plugins.md`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{AppError, AppResult, AppState};

/// The folder id of the example plugin written by Settings → Modules.
pub const EXAMPLE_PLUGIN_ID: &str = "reading-notes";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginCommand {
    pub id: String,
    pub title: String,
    /// `note` | `template` | `url`
    pub kind: String,
    /// A `note` command's title — the note is opened when it exists, else made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_title: Option<String>,
    /// A `note` command's starting text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    /// A `template` command's text, inserted at the end of the current stream.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// A `url` command's address (http or https only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub commands: Vec<PluginCommand>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SkippedPlugin {
    pub folder: String,
    /// One plain line: why the plugin was left out.
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct PluginList {
    /// The plugins folder, so the app can show it and open it.
    pub dir: String,
    pub plugins: Vec<PluginInfo>,
    pub skipped: Vec<SkippedPlugin>,
}

fn is_kebab(text: &str) -> bool {
    !text.is_empty()
        && text
            .split('-')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()))
}

fn required_text(map: &serde_json::Map<String, Value>, key: &str) -> Result<String, String> {
    match map.get(key) {
        Some(Value::String(s)) if !s.trim().is_empty() => Ok(s.trim().to_string()),
        Some(Value::String(_)) => Err(format!("`{key}` is empty")),
        Some(_) => Err(format!("`{key}` must be text")),
        None => Err(format!("`{key}` is missing")),
    }
}

fn optional_text(map: &serde_json::Map<String, Value>, key: &str) -> Result<Option<String>, String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(format!("`{key}` must be text")),
    }
}

fn parse_command(index: usize, value: &Value) -> Result<PluginCommand, String> {
    let at = format!("command {}", index + 1);
    let Some(map) = value.as_object() else {
        return Err(format!("{at} must be an object"));
    };
    let id = required_text(map, "id").map_err(|e| format!("{at} {e}"))?;
    if !is_kebab(&id) {
        return Err(format!("{at} id \"{id}\" is not kebab-case (lower-case letters, digits, dashes)"));
    }
    let title = required_text(map, "title").map_err(|e| format!("{at} {e}"))?;
    let kind = required_text(map, "kind").map_err(|e| format!("{at} {e}"))?;
    let mut command = PluginCommand {
        id,
        title,
        kind: kind.clone(),
        note_title: None,
        template: None,
        text: None,
        url: None,
    };
    match kind.as_str() {
        "note" => {
            if let Some(note_title) = optional_text(map, "note_title").map_err(|e| format!("{at} {e}"))? {
                if note_title.trim().is_empty() {
                    return Err(format!("{at} `note_title` is empty"));
                }
                command.note_title = Some(note_title.trim().to_string());
            }
            // The template may be empty text — a blank note is a valid seed.
            command.template = Some(optional_text(map, "template").map_err(|e| format!("{at} {e}"))?.unwrap_or_default());
        }
        "template" => {
            let text = required_text(map, "text").map_err(|e| format!("{at} {e}"))?;
            command.text = Some(text);
        }
        "url" => {
            let url = required_text(map, "url").map_err(|e| format!("{at} {e}"))?;
            let lower = url.to_ascii_lowercase();
            if !(lower.starts_with("http://") || lower.starts_with("https://")) {
                return Err(format!("{at} url must start with http:// or https://"));
            }
            command.url = Some(url);
        }
        other => {
            return Err(format!("{at} kind \"{other}\" — expected note, template or url"));
        }
    }
    Ok(command)
}

/// Validate one manifest's JSON text against the plugin schema. Unknown
/// fields are tolerated. Every error is one plain line, ready to show.
pub fn parse_manifest(folder: &str, raw: &str) -> Result<PluginInfo, String> {
    let value: Value = serde_json::from_str(raw).map_err(|_| "plugin.json is not valid JSON".to_string())?;
    let Some(map) = value.as_object() else {
        return Err("plugin.json must be a JSON object".to_string());
    };
    let id = required_text(map, "id").map_err(|e| format!("plugin.json {e}"))?;
    if !is_kebab(&id) {
        return Err(format!("id \"{id}\" is not kebab-case (lower-case letters, digits, dashes)"));
    }
    if id != folder {
        return Err(format!("id \"{id}\" does not match its folder name \"{folder}\""));
    }
    let name = required_text(map, "name").map_err(|e| format!("plugin.json {e}"))?;
    let version = required_text(map, "version").map_err(|e| format!("plugin.json {e}"))?;
    let description = optional_text(map, "description")
        .map_err(|e| format!("plugin.json {e}"))?
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let Some(commands_value) = map.get("commands") else {
        return Err("plugin.json has no `commands` list".to_string());
    };
    let Some(commands_array) = commands_value.as_array() else {
        return Err("`commands` must be a list".to_string());
    };
    let mut commands: Vec<PluginCommand> = Vec::with_capacity(commands_array.len());
    for (index, raw_command) in commands_array.iter().enumerate() {
        let command = parse_command(index, raw_command)?;
        if commands.iter().any(|c| c.id == command.id) {
            return Err(format!("command id \"{}\" appears twice", command.id));
        }
        commands.push(command);
    }
    Ok(PluginInfo {
        id,
        name,
        version,
        description,
        commands,
    })
}

pub fn plugins_dir(root: &Path) -> PathBuf {
    root.join(".aswattha").join("plugins")
}

fn read_plugin(folder_dir: &Path, folder: &str) -> Result<PluginInfo, String> {
    let manifest = folder_dir.join("plugin.json");
    let raw = std::fs::read_to_string(&manifest).map_err(|_| "no plugin.json".to_string())?;
    parse_manifest(folder, &raw)
}

/// List every plugin folder under `.aswattha/plugins`. A folder whose manifest
/// is missing or wrong is skipped with one plain line; the rest still load.
pub fn list_plugins(root: &Path) -> PluginList {
    let dir = plugins_dir(root);
    let mut list = PluginList {
        dir: dir.to_string_lossy().to_string(),
        plugins: Vec::new(),
        skipped: Vec::new(),
    };
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return list;
    };
    let mut folders: Vec<(String, PathBuf)> = entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                None
            } else {
                Some((name, entry.path()))
            }
        })
        .collect();
    folders.sort_by(|a, b| a.0.cmp(&b.0));
    for (folder, path) in folders {
        match read_plugin(&path, &folder) {
            Ok(plugin) => list.plugins.push(plugin),
            Err(reason) => list.skipped.push(SkippedPlugin { folder, reason }),
        }
    }
    list.plugins.sort_by(|a, b| a.id.cmp(&b.id));
    list
}

/// The example plugin: a reading note and a reading log, in every command
/// kind the schema knows, so the shape is visible with zero docs.
pub fn example_manifest() -> String {
    let manifest = serde_json::json!({
        "id": EXAMPLE_PLUGIN_ID,
        "name": "Reading notes",
        "version": "0.1.0",
        "description": "A small reading companion — a seeded reading note, a two-line log to drop into any stream, and a link to the free library.",
        "commands": [
            {
                "id": "new-reading-note",
                "title": "New reading note",
                "kind": "note",
                "note_title": "Reading note — {{date}}",
                "template": "# Reading note\n\nWhat I read:\n\n\nWhat it argues:\n\n\nOne line to keep:\n"
            },
            {
                "id": "log-reading",
                "title": "Insert a reading log",
                "kind": "template",
                "text": "What I read:\nI want from it:"
            },
            {
                "id": "open-gutenberg",
                "title": "Open Project Gutenberg",
                "kind": "url",
                "url": "https://www.gutenberg.org/"
            }
        ]
    });
    serde_json::to_string_pretty(&manifest).unwrap_or_default()
}

/// Write the example plugin into `.aswattha/plugins/reading-notes/plugin.json`.
/// Running it again rewrites the same file; nothing else is touched.
pub fn create_example_plugin(root: &Path) -> Result<(), String> {
    let dir = plugins_dir(root).join(EXAMPLE_PLUGIN_ID);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let manifest = dir.join("plugin.json");
    std::fs::write(&manifest, format!("{}\n", example_manifest()))
        .map_err(|e| format!("Could not write {}: {e}", manifest.display()))?;
    Ok(())
}

impl AppState {
    pub fn plugins_list(&self) -> AppResult<PluginList> {
        Ok(list_plugins(&self.vault_root()?))
    }

    pub fn plugins_create_example(&self) -> AppResult<PluginList> {
        let root = self.vault_root()?;
        create_example_plugin(&root).map_err(AppError::Invalid)?;
        Ok(list_plugins(&root))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(id: &str) -> String {
        serde_json::json!({
            "id": id,
            "name": "Word count",
            "version": "0.1.0",
            "description": "A tiny example.",
            "future_field": {"tolerated": true},
            "commands": [
                {"id": "seed", "title": "Make a note", "kind": "note", "note_title": "Counts", "template": "Words: "},
                {"id": "log", "title": "Insert a line", "kind": "template", "text": "One line", "extra": 1},
                {"id": "site", "title": "Open a site", "kind": "url", "url": "https://example.org/x"}
            ]
        })
        .to_string()
    }

    fn write_plugin(root: &Path, folder: &str, raw: &str) {
        let dir = plugins_dir(root).join(folder);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("plugin.json"), raw).unwrap();
    }

    #[test]
    fn a_valid_manifest_with_unknown_fields_is_accepted() {
        let parsed = parse_manifest("word-count", &manifest("word-count")).unwrap();
        assert_eq!(parsed.id, "word-count");
        assert_eq!(parsed.name, "Word count");
        assert_eq!(parsed.version, "0.1.0");
        assert_eq!(parsed.description, "A tiny example.");
        assert_eq!(parsed.commands.len(), 3);
        assert_eq!(parsed.commands[0].kind, "note");
        assert_eq!(parsed.commands[0].note_title.as_deref(), Some("Counts"));
        assert_eq!(parsed.commands[0].template.as_deref(), Some("Words: "));
        assert_eq!(parsed.commands[1].kind, "template");
        assert_eq!(parsed.commands[1].text.as_deref(), Some("One line"));
        assert_eq!(parsed.commands[2].kind, "url");
        assert_eq!(parsed.commands[2].url.as_deref(), Some("https://example.org/x"));
    }

    #[test]
    fn a_bad_manifest_is_one_plain_line() {
        let cases: Vec<(&str, String, &str, &str)> = vec![
            ("broken-json", "{ not json".to_string(), "broken-json", "not valid JSON"),
            ("not-object", "[1, 2]".to_string(), "not-object", "JSON object"),
            ("bad-id", manifest("Word_Count"), "bad-id", "kebab-case"),
            ("wrong-folder", manifest("other-thing"), "wrong-folder", "does not match its folder"),
            ("no-name", r#"{"id":"no-name","version":"1"}"#.to_string(), "no-name", "`name` is missing"),
            ("no-commands", r#"{"id":"no-commands","name":"X","version":"1"}"#.to_string(), "no-commands", "no `commands` list"),
            (
                "bad-kind",
                r#"{"id":"bad-kind","name":"X","version":"1","commands":[{"id":"a","title":"A","kind":"run"}]}"#.to_string(),
                "bad-kind",
                "expected note, template or url",
            ),
            (
                "bad-url",
                r#"{"id":"bad-url","name":"X","version":"1","commands":[{"id":"a","title":"A","kind":"url","url":"javascript:alert(1)"}]}"#.to_string(),
                "bad-url",
                "must start with http:// or https://",
            ),
            (
                "no-text",
                r#"{"id":"no-text","name":"X","version":"1","commands":[{"id":"a","title":"A","kind":"template"}]}"#.to_string(),
                "no-text",
                "`text` is missing",
            ),
            (
                "dup",
                r#"{"id":"dup","name":"X","version":"1","commands":[{"id":"a","title":"A","kind":"template","text":"x"},{"id":"a","title":"B","kind":"template","text":"y"}]}"#.to_string(),
                "dup",
                "appears twice",
            ),
        ];
        for (folder, raw, check_folder, needle) in &cases {
            let err = parse_manifest(check_folder, raw).unwrap_err();
            assert!(!err.contains('\n'), "one plain line for {folder}: {err}");
            assert!(err.contains(needle), "expected {needle:?} in {err:?} for {folder}");
        }
    }

    #[test]
    fn a_missing_folder_lists_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let list = list_plugins(dir.path());
        assert!(list.plugins.is_empty());
        assert!(list.skipped.is_empty());
        assert!(list.dir.ends_with(".aswattha/plugins"));
    }

    #[test]
    fn a_bad_plugin_is_skipped_and_the_good_one_still_loads() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write_plugin(root, "word-count", &manifest("word-count"));
        write_plugin(root, "broken", "{ not json");
        std::fs::create_dir_all(plugins_dir(root).join("empty-folder")).unwrap();
        let list = list_plugins(root);
        assert_eq!(list.plugins.len(), 1);
        assert_eq!(list.plugins[0].id, "word-count");
        assert_eq!(list.skipped.len(), 2);
        assert_eq!(list.skipped[0].folder, "broken");
        assert_eq!(list.skipped[0].reason, "plugin.json is not valid JSON");
        assert_eq!(list.skipped[1].folder, "empty-folder");
        assert_eq!(list.skipped[1].reason, "no plugin.json");
    }

    #[test]
    fn the_example_plugin_is_written_and_lists_with_all_three_kinds() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        create_example_plugin(root).unwrap();
        // running it again is harmless
        create_example_plugin(root).unwrap();
        let list = list_plugins(root);
        assert!(list.skipped.is_empty());
        let plugin = list.plugins.iter().find(|p| p.id == EXAMPLE_PLUGIN_ID).unwrap();
        assert_eq!(plugin.name, "Reading notes");
        let kinds: Vec<&str> = plugin.commands.iter().map(|c| c.kind.as_str()).collect();
        assert_eq!(kinds, vec!["note", "template", "url"]);
        assert!(plugin.commands[0].template.as_deref().unwrap().contains("Reading note"));
        assert_eq!(plugin.commands[2].url.as_deref(), Some("https://www.gutenberg.org/"));
    }
}
