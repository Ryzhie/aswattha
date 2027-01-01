//! W68 — concepts: deterministic detection, scoring, persistence, membership.

use std::collections::BTreeMap;
use std::path::PathBuf;

use tempfile::TempDir;

use aswattha_core::concepts::{
    build_concept_graph, detect_concepts, greedy_modularity, ConceptGraph, ConceptNote,
    CONCEPT_PALETTE,
};
use aswattha_core::model::GraphEdge;
use aswattha_core::{NewNote, Vault, VaultOptions};

fn note(id: &str, title: &str, tags: &[&str]) -> ConceptNote {
    ConceptNote {
        id: id.into(),
        title: title.into(),
        path: format!("notes/{id}.md"),
        tags: tags.iter().map(|s| s.to_string()).collect(),
        terms: Vec::new(),
    }
}

fn edge(from: &str, to: &str, kind: &str) -> GraphEdge {
    GraphEdge {
        from: from.into(),
        to: to.into(),
        kind: kind.into(),
        count: 1,
        origin: None,
    }
}

/// Four notes sealed to each other by typed relations, plus a loose chain of
/// four and one on its own.
fn fixture() -> (Vec<ConceptNote>, Vec<GraphEdge>) {
    let mut notes = Vec::new();
    for i in 0..4 {
        notes.push(note(&format!("t{i}"), &format!("Tight {i}"), &["thermo"]));
    }
    for i in 0..4 {
        notes.push(note(&format!("l{i}"), &format!("Loose {i}"), &[]));
    }
    notes.push(note("solo", "Solo", &[]));
    let mut edges = Vec::new();
    for i in 0..4 {
        for j in (i + 1)..4 {
            edges.push(edge(&format!("t{i}"), &format!("t{j}"), "supports"));
        }
    }
    // Loose chain: 3 ties over 6 pairs.
    edges.push(edge("l0", "l1", "supports"));
    edges.push(edge("l1", "l2", "supports"));
    edges.push(edge("l2", "l3", "supports"));
    (notes, edges)
}

fn unit_vec(dim: usize, hot: &[usize]) -> Vec<f32> {
    let mut v = vec![0.0f32; dim];
    for &i in hot {
        v[i] = 1.0;
    }
    let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    for x in v.iter_mut() {
        *x /= norm;
    }
    v
}

#[test]
fn tight_cluster_is_found_and_loose_set_is_not() {
    let (notes, edges) = fixture();
    let g: ConceptGraph = build_concept_graph(notes, &edges, &BTreeMap::new());
    let found = detect_concepts(&g);
    assert_eq!(found.len(), 1, "exactly the tight cluster qualifies");
    let ids: Vec<&str> = found[0]
        .members
        .iter()
        .map(|&i| g.notes[i].id.as_str())
        .collect();
    assert_eq!(ids, vec!["t0", "t1", "t2", "t3"]);
    assert!(found[0].score.integration > 0.9);
    assert!(found[0].score.distinctness > 0.9);
    assert_eq!(found[0].score.internal_relations, 6);
}

#[test]
fn detection_is_deterministic_under_edge_order_and_repeats() {
    let (notes, mut edges) = fixture();
    let a = build_concept_graph(notes.clone(), &edges, &BTreeMap::new());
    let first = detect_concepts(&a);
    edges.reverse();
    edges.rotate_left(3);
    let b = build_concept_graph(notes, &edges, &BTreeMap::new());
    let second = detect_concepts(&b);
    let ids = |g: &ConceptGraph, c: &aswattha_core::ConceptCandidate| -> Vec<String> {
        c.members.iter().map(|&i| g.notes[i].id.clone()).collect()
    };
    assert_eq!(ids(&a, &first[0]), ids(&b, &second[0]));
    assert_eq!(first[0].score.integration, second[0].score.integration);
    assert_eq!(first[0].score.distinctness, second[0].score.distinctness);
    for _ in 0..5 {
        let again = detect_concepts(&a);
        assert_eq!(ids(&a, &again[0]), ids(&a, &first[0]));
    }
}

#[test]
fn greedy_modularity_finds_the_two_communities() {
    // Two triangles joined by a single weak bridge.
    let edges = vec![
        (0, 1, 1.0),
        (1, 2, 1.0),
        (0, 2, 1.0),
        (3, 4, 1.0),
        (4, 5, 1.0),
        (3, 5, 1.0),
        (2, 3, 0.2),
    ];
    let labels = greedy_modularity(6, &edges);
    assert_eq!(labels[0], labels[1]);
    assert_eq!(labels[1], labels[2]);
    assert_eq!(labels[3], labels[4]);
    assert_eq!(labels[4], labels[5]);
    assert_ne!(labels[0], labels[3]);
}

#[test]
fn semantic_similarity_alone_can_form_a_cluster() {
    let notes: Vec<ConceptNote> = (0..4)
        .map(|i| note(&format!("s{i}"), &format!("Semantic {i}"), &[]))
        .collect();
    let mut vectors = BTreeMap::new();
    for i in 0..4 {
        // All four point along the same direction; a fifth note does not.
        vectors.insert(format!("s{i}"), unit_vec(8, &[0, 1, 2]));
    }
    vectors.insert("far".into(), unit_vec(8, &[5, 6, 7]));
    let mut all = notes;
    all.push(note("far", "Far", &[]));
    let g = build_concept_graph(all, &[], &vectors);
    let found = detect_concepts(&g);
    assert_eq!(found.len(), 1);
    let ids: Vec<&str> = found[0].members.iter().map(|&i| g.notes[i].id.as_str()).collect();
    assert_eq!(ids, vec!["s0", "s1", "s2", "s3"]);
    assert!(found[0].score.coherence > 0.9);
    assert_eq!(found[0].score.internal_echoes, 6);
}

#[test]
fn low_similarity_notes_do_not_cluster() {
    let notes: Vec<ConceptNote> = (0..4)
        .map(|i| note(&format!("n{i}"), &format!("N {i}"), &[]))
        .collect();
    let mut vectors = BTreeMap::new();
    vectors.insert("n0".into(), unit_vec(8, &[0, 1]));
    vectors.insert("n1".into(), unit_vec(8, &[2, 3]));
    vectors.insert("n2".into(), unit_vec(8, &[4, 5]));
    vectors.insert("n3".into(), unit_vec(8, &[6, 7]));
    let g = build_concept_graph(notes, &[], &vectors);
    assert!(detect_concepts(&g).is_empty());
}

#[test]
fn external_ties_lower_distinctness() {
    let (notes, edges) = fixture();
    let mut with_bridge = edges.clone();
    // Every tight note also ties outward to a different outside note.
    let mut all = notes.clone();
    for i in 0..4 {
        let extra = format!("x{i}");
        all.push(note(&extra, &format!("Outside {i}"), &[]));
        with_bridge.push(edge(&format!("t{i}"), &extra, "supports"));
    }
    let tight = build_concept_graph(notes.clone(), &edges, &BTreeMap::new());
    let bridged = build_concept_graph(all, &with_bridge, &BTreeMap::new());
    let a = detect_concepts(&tight);
    let b = detect_concepts(&bridged);
    assert_eq!(a.len(), 1);
    // The cluster still qualifies (6 in, 4 out) but stands less alone.
    assert_eq!(b.len(), 1);
    assert!(b[0].score.distinctness < a[0].score.distinctness);
    assert!(a[0].score.distinctness > 0.95);
    assert!(b[0].score.distinctness < 0.75);
}

struct TestVault {
    _dir: TempDir,
    root: PathBuf,
    state: PathBuf,
}

impl TestVault {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let state = dir.path().join("state");
        let vault = Vault::init_with_options(
            &root,
            Some("concepts"),
            VaultOptions {
                state_dir: Some(state.clone()),
                auto_reconcile: true,
            },
        )
        .unwrap();
        drop(vault);
        TestVault {
            _dir: dir,
            root,
            state,
        }
    }

    fn open(&self) -> Vault {
        Vault::open_with_options(
            &self.root,
            VaultOptions {
                state_dir: Some(self.state.clone()),
                auto_reconcile: true,
            },
        )
        .unwrap()
    }
}

fn add(vault: &mut Vault, title: &str, body: &str, tags: &[&str]) -> String {
    vault
        .create_note(NewNote {
            title: title.into(),
            body: body.into(),
            tags: tags.iter().map(|t| t.to_string()).collect(),
            ..Default::default()
        })
        .unwrap()
        .id
}

/// Write all relation pairs in one go (set_relations replaces a note's list).
fn relate_many(vault: &mut Vault, pairs: &[(String, String, &str)]) {
    let mut per: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    for (a, b, k) in pairs {
        per.entry(a.clone()).or_default().push((k.to_string(), b.clone()));
    }
    for (a, rels) in per {
        vault.set_relations(&a, &rels).unwrap();
    }
}

fn seeded_vault(tv: &TestVault) -> (Vault, Vec<String>) {
    let mut v = tv.open();
    let mut ids = Vec::new();
    for i in 0..4 {
        ids.push(add(
            &mut v,
            &format!("Thermodynamics {i}"),
            &format!("Entropy and energy flow in {i}."),
            &["thermo"],
        ));
    }
    let mut pairs: Vec<(String, String, &str)> = Vec::new();
    for i in 0..4 {
        for j in (i + 1)..4 {
            pairs.push((ids[i].clone(), ids[j].clone(), "supports"));
        }
    }
    // A loose chain that should not become a concept.
    let mut chain = Vec::new();
    for i in 0..4 {
        chain.push(add(&mut v, &format!("Chain {i}"), "A loose strand.", &[]));
    }
    pairs.push((chain[0].clone(), chain[1].clone(), "supports"));
    pairs.push((chain[1].clone(), chain[2].clone(), "supports"));
    pairs.push((chain[2].clone(), chain[3].clone(), "supports"));
    relate_many(&mut v, &pairs);
    let solo = add(&mut v, "Solo", "Nothing around it.", &[]);
    ids.extend(chain);
    ids.push(solo);
    (v, ids)
}

#[test]
fn recompute_persists_a_concept_and_reopen_sees_it() {
    let tv = TestVault::new();
    let (mut v, ids) = seeded_vault(&tv);
    let report = v.concepts_recompute().unwrap();
    assert_eq!(report.created, 1, "exactly one auto branch");
    assert_eq!(report.concepts.len(), 1);
    let c = &report.concepts[0];
    assert_eq!(c.members.len(), 4);
    assert!(c.members.iter().all(|m| ids[..4].contains(m)));
    assert_eq!(c.name, "Thermo", "name suggested from the shared tag");
    assert!(CONCEPT_PALETTE.contains(&c.color.as_str()));
    assert!(c.score.integration > 0.9);
    // Persisted on disk, not recomputed on open.
    let path = v.root().join(".aswattha/concepts.json");
    assert!(path.exists());
    drop(v);
    let mut reopened = tv.open();
    let concepts = reopened.concepts().unwrap();
    assert_eq!(concepts.len(), 1);
    assert_eq!(concepts[0].id, c.id);
    assert_eq!(concepts[0].name, "Thermo");
    // The graph export carries the branch.
    let g = reopened.graph().unwrap();
    assert_eq!(g.concepts.len(), 1);
    assert_eq!(g.concepts[0].name, "Thermo");
    assert_eq!(g.concepts[0].members.len(), 4);
}

#[test]
fn recompute_is_stable_and_keeps_the_users_name_and_colour() {
    let tv = TestVault::new();
    let (mut v, ids) = seeded_vault(&tv);
    let first = v.concepts_recompute().unwrap();
    let id = first.concepts[0].id.clone();
    v.concept_rename(&id, "Heat & Entropy").unwrap();
    v.concept_set_color(&id, "rose").unwrap();
    let again = v.concepts_recompute().unwrap();
    assert_eq!(again.created, 0, "no duplicates on the second pass");
    assert_eq!(again.dissolved, 0);
    let c = v.concepts().unwrap();
    assert_eq!(c.len(), 1);
    assert_eq!(c[0].id, id, "stable id");
    assert_eq!(c[0].name, "Heat & Entropy", "user name kept");
    assert_eq!(c[0].color, "rose", "user colour kept");
    // A member leaves and comes back: same cluster, still the same concept.
    v.concept_remove_note(&id, &ids[0]).unwrap();
    let third = v.concepts_recompute().unwrap();
    let c3 = third.concepts.iter().find(|x| x.id == id).unwrap();
    assert_eq!(c3.name, "Heat & Entropy");
    assert_eq!(c3.color, "rose");
}

#[test]
fn membership_ops_leave_notes_untouched() {
    let tv = TestVault::new();
    let (mut v, ids) = seeded_vault(&tv);
    let report = v.concepts_recompute().unwrap();
    let cid = report.concepts[0].id.clone();
    let notes_before = v.list_notes().unwrap().len();

    // Add a note by hand.
    let added = v.concept_add_note(&cid, &ids[5]).unwrap();
    assert_eq!(added.members.len(), 5);
    assert!(added.members.contains(&ids[5]));

    // Remove it again: the note is still there.
    let removed = v.concept_remove_note(&cid, &ids[5]).unwrap();
    assert_eq!(removed.members.len(), 4);
    assert!(!removed.members.contains(&ids[5]));
    assert_eq!(v.list_notes().unwrap().len(), notes_before);
    assert!(v.read_note(&ids[5]).is_ok());

    // Promote a loose set by hand.
    let manual = v
        .concept_promote(Some("Loose strand"), &[ids[4].clone(), ids[5].clone(), ids[6].clone()])
        .unwrap();
    assert_eq!(manual.name, "Loose strand");
    assert_eq!(manual.members.len(), 3);
    assert!(manual.members.iter().all(|m| [&ids[4], &ids[5], &ids[6]].contains(&m)));

    // Merge it into the detected concept.
    let merged = v.concept_merge(&cid, &manual.id).unwrap();
    assert_eq!(merged.members.len(), 7);
    assert_eq!(v.concepts().unwrap().len(), 1);
    let merged_members = merged.members.clone();

    // Dissolve: notes stay.
    v.concept_dissolve(&cid).unwrap();
    assert!(v.concepts().unwrap().is_empty());
    assert_eq!(v.list_notes().unwrap().len(), notes_before);
    for id in &ids {
        assert!(v.read_note(id).is_ok(), "note {id} must survive dissolve");
    }
    // The dissolved cluster itself is not suggested straight back.
    let mut dissolved: Vec<String> = merged_members.clone();
    dissolved.sort();
    for s in v.concept_suggestions().unwrap() {
        assert_ne!(s.members, dissolved, "dissolved set must not be re-suggested");
    }
}


#[test]
fn suggestions_are_accepted_or_dismissed() {
    let tv = TestVault::new();
    let (mut v, _ids) = seeded_vault(&tv);
    // Before any recompute the detected cluster is a suggestion.
    let suggestions = v.concept_suggestions().unwrap();
    assert_eq!(suggestions.len(), 1, "the detector proposes the cluster");
    assert_eq!(suggestions[0].members.len(), 4);
    assert!(suggestions[0].score.integration >= 0.5);

    // Dismiss it: it stays a suggestion no more.
    v.concept_dismiss(&suggestions[0].members).unwrap();
    assert!(v.concept_suggestions().unwrap().is_empty());

    // A fresh cluster: accept it.
    let mut ids2 = Vec::new();
    for i in 0..4 {
        ids2.push(add(&mut v, &format!("Margin {i}"), "A margin note.", &[]));
    }
    let mut pairs = Vec::new();
    for i in 0..4 {
        for j in (i + 1)..4 {
            pairs.push((ids2[i].clone(), ids2[j].clone(), "supports"));
        }
    }
    relate_many(&mut v, &pairs);
    let s2 = v.concept_suggestions().unwrap();
    assert_eq!(s2.len(), 1);
    assert_eq!(s2[0].members.len(), 4);
    let accepted = v.concept_accept(&s2[0].members, None).unwrap();
    assert_eq!(accepted.members.len(), 4);
    assert_eq!(accepted.origin, "promoted");
    assert!(v.concept_suggestions().unwrap().is_empty());
}

#[test]
fn tick_recomputes_once_per_interval() {
    let tv = TestVault::new();
    let (mut v, _ids) = seeded_vault(&tv);
    let first = v.concepts_tick().unwrap();
    assert!(first.is_some(), "first tick runs");
    let second = v.concepts_tick().unwrap();
    assert!(second.is_none(), "second tick inside the interval is silent");
    let c = v.concepts().unwrap();
    assert_eq!(c.len(), 1);
}

#[test]
fn detail_states_integration_in_plain_words_and_lists_holding_ties() {
    let tv = TestVault::new();
    let (mut v, _ids) = seeded_vault(&tv);
    let report = v.concepts_recompute().unwrap();
    let cid = report.concepts[0].id.clone();
    let detail = v.concept_detail(&cid).unwrap();
    assert_eq!(detail.members.len(), 4);
    assert_eq!(detail.holding.len(), 6, "six typed relations hold it together");
    assert!(detail.holding.iter().all(|h| h.basis == "relation" && h.kind == "supports"));
    assert!(!detail.integration_words.is_empty());
    assert!(detail.integration_words.contains('%'), "plain words carry the measure");
    assert!(!detail.distinctness_words.is_empty());
    assert_eq!(detail.integration_label, "Very tightly integrated");
    assert_eq!(detail.outside_ties, 0);
}

