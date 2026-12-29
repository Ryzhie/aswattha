#![allow(dead_code)]

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use aswattha_core::projector::render_note;
use aswattha_core::{NewNote, Vault, VaultOptions};
use aswattha_sync::{NetworkMode, SyncConfig, SyncNode, SyncStore};

pub fn vault_opts(dir: &Path) -> VaultOptions {
    VaultOptions {
        state_dir: Some(dir.join(".aswattha/state")),
        auto_reconcile: true,
    }
}

pub fn init_vault(dir: &Path, name: &str) -> Vault {
    Vault::init_with_options(dir, Some(name), vault_opts(dir)).unwrap()
}

pub fn open_vault(dir: &Path) -> Vault {
    Vault::open_with_options(dir, vault_opts(dir)).unwrap()
}

pub fn create_note(dir: &Path, title: &str, body: &str) -> String {
    let mut vault = open_vault(dir);
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            ..Default::default()
        })
        .unwrap()
        .id
}

pub fn set_body(dir: &Path, id: &str, body: &str) {
    let mut vault = open_vault(dir);
    vault.set_body(id, body).unwrap();
}

pub fn render_note_on_disk(dir: &Path, id: &str) -> String {
    let store = SyncStore::open(dir).unwrap();
    let doc = store.load_note_doc(id).unwrap();
    render_note(&doc).unwrap()
}

pub fn note_path(dir: &Path, id: &str) -> String {
    let store = SyncStore::open(dir).unwrap();
    store.load_note_doc(id).unwrap().meta().unwrap().path
}

pub fn note_markdown(dir: &Path, id: &str) -> String {
    let path = note_path(dir, id);
    std::fs::read_to_string(dir.join(path)).unwrap()
}

pub fn local_config() -> SyncConfig {
    SyncConfig {
        catchup_interval: Duration::from_millis(100),
        poll_interval: Duration::from_millis(25),
        connect_timeout: Duration::from_secs(5),
        network_mode: NetworkMode::Local,
    }
}

pub fn make_node(dir: &Path) -> Arc<SyncNode> {
    Arc::new(SyncNode::open(dir, local_config()).unwrap())
}

/// Copy a vault directory for a second device: share vault id, store docs,
/// tombstones and Markdown, but not machine-local sync state, identities,
/// keys, or derived indexes.
pub fn copy_vault_dir(from: &Path, to: &Path) {
    fn copy_rec(from: &Path, to: &Path) {
        std::fs::create_dir_all(to).unwrap();
        for entry in std::fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            let src = entry.path();
            let dst = to.join(&name);
            if src.is_dir() {
                if name_str == ".aswattha" {
                    std::fs::create_dir_all(&dst).unwrap();
                    for sub in std::fs::read_dir(&src).unwrap() {
                        let sub = sub.unwrap();
                        let sub_name = sub.file_name();
                        let sub_str = sub_name.to_string_lossy();
                        if sub_str == "state" || sub_str == "sync" || sub_str == "boards" {
                            continue;
                        }
                        let sub_dst = dst.join(&sub_name);
                        if sub.path().is_dir() {
                            copy_rec(&sub.path(), &sub_dst);
                        } else {
                            std::fs::copy(sub.path(), &sub_dst).unwrap();
                        }
                    }
                } else {
                    copy_rec(&src, &dst);
                }
            } else {
                std::fs::copy(&src, &dst).unwrap();
            }
        }
    }
    copy_rec(from, to);
}

pub fn random_token_block(seed: u64, words: usize) -> String {
    let mut state = seed ^ 0x9e3779b97f4a7c15;
    let mut out = String::with_capacity(words * 11);
    for i in 0..words {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let word = format!("{:08x}", (state & 0xffff_ffff) as u32);
        if i > 0 {
            out.push(' ');
        }
        out.push_str(&word);
    }
    out
}

pub fn unique_phrase(tag: &str) -> String {
    format!("zq{tag}9f3c1d")
}
