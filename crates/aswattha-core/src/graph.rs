//! Knowledge graph derived from the index: notes as nodes, resolved wiki-links
//! as edges, unresolved link targets reported separately.

use std::collections::{BTreeMap, HashMap};

use crate::index::{LinkRow, NoteRow};
use crate::model::{Backlink, Graph, GraphEdge, GraphNode, LinkRef, UnresolvedLink};
use crate::reference::Anchor;

/// Resolves link targets to note ids by id, title, alias, or path (in that
/// order), case-insensitively for titles/aliases/paths.
pub struct Resolver {
    by_id: HashMap<String, String>,
    by_title: HashMap<String, String>,
    by_alias: HashMap<String, String>,
    by_path: HashMap<String, String>,
    by_block: HashMap<String, String>,
}

impl Resolver {
    pub fn new(notes: &[NoteRow]) -> Self {
        let mut sorted: Vec<&NoteRow> = notes.iter().collect();
        sorted.sort_by(|a, b| a.id.cmp(&b.id));
        let mut r = Resolver {
            by_id: HashMap::new(),
            by_title: HashMap::new(),
            by_alias: HashMap::new(),
            by_path: HashMap::new(),
            by_block: HashMap::new(),
        };
        for note in sorted {
            r.by_id.insert(note.id.clone(), note.id.clone());
            r.by_id.insert(note.id.to_lowercase(), note.id.clone());
            let title = note.title.trim().to_lowercase();
            if !title.is_empty() {
                r.by_title.entry(title).or_insert_with(|| note.id.clone());
            }
            for alias in &note.aliases {
                let a = alias.trim().to_lowercase();
                if !a.is_empty() {
                    r.by_alias.entry(a).or_insert_with(|| note.id.clone());
                }
            }
            let path = note.path.replace('\\', "/").to_lowercase();
            let path_no_ext = path.strip_suffix(".md").unwrap_or(&path).to_string();
            let mut keys = vec![path.clone(), path_no_ext.clone()];
            if let Some(stripped) = path_no_ext.strip_prefix("notes/") {
                keys.push(stripped.to_string());
                if let Some(stem) = stripped.rsplit('/').next() {
                    keys.push(stem.to_string());
                }
            }
            if let Some(stem) = path_no_ext.rsplit('/').next() {
                keys.push(stem.to_string());
            }
            for key in keys {
                if !key.is_empty() {
                    r.by_path.entry(key).or_insert_with(|| note.id.clone());
                }
            }
        }
        r
    }

    /// Also resolve block ids to their owning note (for `![[blk_...]]` and
    /// block-only targets).
    pub fn with_block_owners(mut self, owners: &[(String, String)]) -> Self {
        for (block_id, note_id) in owners {
            self.by_block.insert(block_id.clone(), note_id.clone());
            self.by_block
                .insert(block_id.to_lowercase(), note_id.clone());
        }
        self
    }

    pub fn resolve(&self, target: &str) -> Option<String> {
        let raw = target.trim();
        if raw.is_empty() {
            return None;
        }
        if let Some(id) = self.by_id.get(raw) {
            return Some(id.clone());
        }
        if let Some(id) = self.by_block.get(raw) {
            return Some(id.clone());
        }
        let normalized = raw.replace('\\', "/").to_lowercase();
        let stripped = normalized
            .strip_suffix(".md")
            .map(|s| s.to_string())
            .unwrap_or_else(|| normalized.clone());
        for cand in [normalized.as_str(), stripped.as_str()] {
            if let Some(id) = self.by_title.get(cand) {
                return Some(id.clone());
            }
            if let Some(id) = self.by_alias.get(cand) {
                return Some(id.clone());
            }
            if let Some(id) = self.by_path.get(cand) {
                return Some(id.clone());
            }
        }
        None
    }
}

pub fn build_graph(notes: &[NoteRow], links: &[LinkRow]) -> Graph {
    build_graph_with_blocks(notes, links, &[])
}

pub fn build_graph_with_blocks(
    notes: &[NoteRow],
    links: &[LinkRow],
    block_owners: &[(String, String)],
) -> Graph {
    let resolver = Resolver::new(notes).with_block_owners(block_owners);
    let mut edge_counts: BTreeMap<(String, String, String), usize> = BTreeMap::new();
    let mut unresolved_counts: BTreeMap<(String, String, String), usize> = BTreeMap::new();
    let mut link_counts: HashMap<String, usize> = HashMap::new();
    let mut backlink_counts: HashMap<String, usize> = HashMap::new();

    for link in links {
        match resolver.resolve(&link.target_raw) {
            Some(to) => {
                if to == link.from_id {
                    continue;
                }
                *edge_counts
                    .entry((link.from_id.clone(), to.clone(), link.kind.clone()))
                    .or_insert(0) += link.count;
                *link_counts.entry(link.from_id.clone()).or_insert(0) += link.count;
                *backlink_counts.entry(to).or_insert(0) += link.count;
            }
            None => {
                *unresolved_counts
                    .entry((
                        link.from_id.clone(),
                        link.target_raw.clone(),
                        link.kind.clone(),
                    ))
                    .or_insert(0) += link.count;
            }
        }
    }

    let mut sorted_notes: Vec<&NoteRow> = notes.iter().collect();
    sorted_notes.sort_by(|a, b| a.id.cmp(&b.id));
    let nodes: Vec<GraphNode> = sorted_notes
        .into_iter()
        .map(|n| GraphNode {
            id: n.id.clone(),
            title: n.title.clone(),
            path: n.path.clone(),
            tags: n.tags.clone(),
            aliases: n.aliases.clone(),
            updated_ms: n.updated_ms,
            link_count: *link_counts.get(&n.id).unwrap_or(&0),
            backlink_count: *backlink_counts.get(&n.id).unwrap_or(&0),
        })
        .collect();

    let edges: Vec<GraphEdge> = edge_counts
        .into_iter()
        .map(|((from, to, kind), count)| GraphEdge {
            from,
            to,
            kind,
            count,
            origin: None,
        })
        .collect();

    let unresolved: Vec<UnresolvedLink> = unresolved_counts
        .into_iter()
        .map(|((from, target, kind), count)| UnresolvedLink {
            from,
            target,
            kind,
            count,
        })
        .collect();

    Graph {
        nodes,
        edges,
        unresolved,
        bonds: Vec::new(),
        clusters: Vec::new(),
        concepts: Vec::new(),
    }
}

pub fn backlinks(notes: &[NoteRow], links: &[LinkRow], note_id: &str) -> Vec<Backlink> {
    backlinks_with_blocks(notes, links, &[], note_id)
}

pub fn backlinks_with_blocks(
    notes: &[NoteRow],
    links: &[LinkRow],
    block_owners: &[(String, String)],
    note_id: &str,
) -> Vec<Backlink> {
    let resolver = Resolver::new(notes).with_block_owners(block_owners);
    let by_id: HashMap<&str, &NoteRow> = notes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut counts: BTreeMap<(String, String, Option<String>), usize> = BTreeMap::new();
    for link in links {
        if link.from_id == note_id {
            continue;
        }
        if resolver.resolve(&link.target_raw).as_deref() == Some(note_id) {
            *counts
                .entry((link.from_id.clone(), link.kind.clone(), link.anchor.clone()))
                .or_insert(0) += link.count;
        }
    }
    let mut out: Vec<Backlink> = counts
        .into_iter()
        .filter_map(|((from_id, kind, anchor), count)| {
            let note = by_id.get(from_id.as_str())?;
            Some(Backlink {
                from_id,
                from_title: note.title.clone(),
                from_path: note.path.clone(),
                kind,
                count,
                anchor: anchor.as_deref().and_then(Anchor::parse_key),
            })
        })
        .collect();
    out.sort_by(|a, b| {
        a.from_title
            .to_lowercase()
            .cmp(&b.from_title.to_lowercase())
            .then_with(|| a.from_id.cmp(&b.from_id))
            .then_with(|| a.kind.cmp(&b.kind))
    });
    out
}

pub fn outgoing(notes: &[NoteRow], links: &[LinkRow], note_id: &str) -> Vec<LinkRef> {
    outgoing_with_blocks(notes, links, &[], note_id)
}

pub fn outgoing_with_blocks(
    notes: &[NoteRow],
    links: &[LinkRow],
    block_owners: &[(String, String)],
    note_id: &str,
) -> Vec<LinkRef> {
    let resolver = Resolver::new(notes).with_block_owners(block_owners);
    let mut out: Vec<LinkRef> = links
        .iter()
        .filter(|l| l.from_id == note_id)
        .map(|l| LinkRef {
            to_id: resolver.resolve(&l.target_raw),
            target: l.target_raw.clone(),
            kind: l.kind.clone(),
            count: l.count,
            anchor: l.anchor.as_deref().and_then(Anchor::parse_key),
        })
        .collect();
    out.sort_by(|a, b| {
        a.target
            .to_lowercase()
            .cmp(&b.target.to_lowercase())
            .then_with(|| a.kind.cmp(&b.kind))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(id: &str, path: &str, title: &str, aliases: &[&str]) -> NoteRow {
        NoteRow {
            id: id.into(),
            path: path.into(),
            title: title.into(),
            tags: vec![],
            aliases: aliases.iter().map(|s| s.to_string()).collect(),
            updated_ms: 0,
        }
    }

    fn link(from: &str, target: &str) -> LinkRow {
        LinkRow {
            from_id: from.into(),
            target_key: target.to_lowercase(),
            target_raw: target.into(),
            kind: "link".into(),
            anchor: None,
            count: 1,
        }
    }

    #[test]
    fn resolves_by_id_title_alias_and_path() {
        let notes = vec![
            note("A", "notes/alpha.md", "Alpha Note", &["Al"]),
            note("B", "notes/sub/beta.md", "Beta", &[]),
        ];
        let r = Resolver::new(&notes);
        assert_eq!(r.resolve("A").as_deref(), Some("A"));
        assert_eq!(r.resolve("alpha note").as_deref(), Some("A"));
        assert_eq!(r.resolve("AL").as_deref(), Some("A"));
        assert_eq!(r.resolve("notes/alpha.md").as_deref(), Some("A"));
        assert_eq!(r.resolve("notes/alpha").as_deref(), Some("A"));
        assert_eq!(r.resolve("alpha").as_deref(), Some("A"));
        assert_eq!(r.resolve("beta").as_deref(), Some("B"));
        assert_eq!(r.resolve("sub/beta").as_deref(), Some("B"));
        assert_eq!(r.resolve("missing"), None);
    }

    #[test]
    fn graph_reports_resolved_edges_and_unresolved_targets() {
        let notes = vec![
            note("A", "notes/a.md", "A", &[]),
            note("B", "notes/b.md", "Bee", &[]),
        ];
        let links = vec![
            link("A", "Bee"),
            link("A", "Ghost"),
            link("B", "A"),
            link("A", "A"),
        ];
        let g = build_graph(&notes, &links);
        assert_eq!(g.nodes.len(), 2);
        assert_eq!(g.edges.len(), 2);
        assert_eq!(g.unresolved.len(), 1);
        assert_eq!(g.unresolved[0].target, "Ghost");
        let a = g.nodes.iter().find(|n| n.id == "A").unwrap();
        assert_eq!(a.link_count, 1);
        assert_eq!(a.backlink_count, 1);
        let b = g.nodes.iter().find(|n| n.id == "B").unwrap();
        assert_eq!(b.link_count, 1);
        assert_eq!(b.backlink_count, 1);
    }

    #[test]
    fn backlinks_and_outgoing() {
        let notes = vec![
            note("A", "notes/a.md", "Alpha", &[]),
            note("B", "notes/b.md", "Beta", &[]),
        ];
        let links = vec![link("A", "Beta"), link("B", "Alpha")];
        let bl = backlinks(&notes, &links, "B");
        assert_eq!(bl.len(), 1);
        assert_eq!(bl[0].from_id, "A");
        let out = outgoing(&notes, &links, "A");
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].to_id.as_deref(), Some("B"));
    }
}
