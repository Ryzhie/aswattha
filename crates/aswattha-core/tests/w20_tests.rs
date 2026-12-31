//! W20 integration tests: Lexicon auto-discovery, offline etymology, word
//! links, the 2D link graph, the highlighting index and ignore/restore.

use aswattha_core::etymology::shared_root;
use aswattha_core::lexicon::LexiconLookupInput;
use aswattha_core::morphology::{lemma_of, WordPos};
use aswattha_core::sources::NewSource;
use aswattha_core::{clean_surface, etymology_of, Vault, VaultOptions};
use std::collections::HashSet;
use tempfile::TempDir;

fn temp_vault() -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("state");
    let vault = Vault::init_with_options(
        &root,
        Some("W20 test"),
        VaultOptions {
            state_dir: Some(state),
            auto_reconcile: true,
        },
    )
    .unwrap();
    (dir, vault)
}

fn add_note(vault: &mut Vault, title: &str, note_type: Option<&str>, body: &str) -> String {
    vault
        .create_note(aswattha_core::model::NewNote {
            title: title.to_string(),
            body: body.to_string(),
            note_type: note_type.map(str::to_string),
            ..Default::default()
        })
        .unwrap()
        .id
}

fn seed(vault: &mut Vault) {
    add_note(
        vault,
        "Geometry notes",
        None,
        "Geometry measures the earth. Geometric reasoning draws a tangent to a circle.\n\nGeometry and differentiation share a tangent line.",
    );
    add_note(
        vault,
        "Calculus notes",
        None,
        "Differentiation from first principles gives a derivative. Geometry and geometric intuition make the tangent concrete.",
    );
    add_note(
        vault,
        "Reading on invariance",
        Some("literature"),
        "An analysis of invariance and geometric structure in the invariant measure.",
    );
    vault
        .create_source(NewSource {
            title: "First Principles".into(),
            text: "The invariant measure is subtle. Geometry and tangent lines matter; geometric structure repeats.".into(),
            ..Default::default()
        })
        .unwrap();
}

// ----- etymology dataset ---------------------------------------------------

#[test]
fn etymology_curated_likely_and_unknown() {
    let geo = etymology_of("geometry").expect("geometry is curated");
    assert_eq!(geo.confidence, "curated");
    assert_eq!(geo.root_key.as_deref(), Some("metr"));
    assert!(geo.literal.as_deref().unwrap_or("").contains("earth"), "{:?}", geo.literal);
    assert!(geo.parts.iter().any(|p| p.kind == "root" && p.form == "metron"), "{:?}", geo.parts);
    assert!(!geo.origin_languages.is_empty());
    assert!(geo.cognates.iter().any(|c| c == "geometric" || c == "symmetry"), "{:?}", geo.cognates);

    // Same etymology root across words.
    assert_eq!(shared_root("geometry", "geometric"), Some("metr".to_string()));
    assert_eq!(shared_root("geometry", "velocity"), None);

    // Spelling variant: -ise resolves through the curated -ize entry.
    let variant = etymology_of("synchronise");
    assert!(variant.is_some(), "synchronise should resolve through its -ize variant");

    // Not curated but decomposable: prefix + known root, marked honest "likely".
    let reform = etymology_of("reform").expect("reform decomposes to re- + form");
    assert_eq!(reform.confidence, "likely");
    assert_eq!(reform.root_key.as_deref(), Some("form"));
    assert!(reform.parts.iter().any(|p| p.kind == "prefix" && p.form.starts_with("re")));
    assert!(reform.parts.iter().any(|p| p.kind == "root" && p.form == "forma"));
    assert!(reform.hint.starts_with("likely from"), "{}", reform.hint);

    // Unknown / ungrounded words return None instead of guessing.
    assert!(etymology_of("zzzxq").is_none());
    assert!(etymology_of("").is_none());
    assert!(etymology_of("the").is_none());

    // Case and punctuation are cleaned before lookup.
    let cleaned = etymology_of("  Geometry\u{2019}s  ").expect("possessive cleans to geometry");
    assert_eq!(cleaned.root_key.as_deref(), Some("metr"));
}

#[test]
fn surface_cleaning_and_morphology_edge_cases() {
    assert_eq!(clean_surface("Geometry's").as_deref(), Some("geometry"));
    assert_eq!(clean_surface("geometry\u{2019}s").as_deref(), Some("geometry"));
    assert_eq!(clean_surface("words'").as_deref(), Some("words"));
    assert_eq!(clean_surface("A").as_deref(), None);
    assert_eq!(clean_surface("the").as_deref(), None);
    assert_eq!(clean_surface("well-known").as_deref(), None);
    assert_eq!(clean_surface("123").as_deref(), None);

    // Irregulars added for W20 and the -iled -> -ile rule.
    assert_eq!(lemma_of("series", None), "series");
    assert_eq!(lemma_of("species", None), "species");
    assert_eq!(lemma_of("filed", None), "file");

    // Vocab-aware lemma: an observed vocab entry wins for unknown shapes.
    let mut vocab: HashSet<String> = HashSet::new();
    vocab.insert("oscillate".to_string());
    assert_eq!(lemma_of("oscillating", Some(&vocab)), "oscillate");
    assert!(aswattha_core::morphology::inflections("geometry", WordPos::Noun)
        .iter()
        .any(|(form, pos)| form == "geometries" && *pos == WordPos::Noun));
}

// ----- auto-discovery ------------------------------------------------------

#[test]
fn lexicon_auto_discovers_words_from_notes_literature_and_sources() {
    let (_dir, mut vault) = temp_vault();
    seed(&mut vault);

    let overview = vault.lexicon_overview().unwrap();
    let word = |lemma: &str| overview.words.iter().find(|w| w.lemma == lemma).cloned();

    let geom = word("geometry").expect("geometry discovered from notes");
    assert!(geom.auto_discovered, "written word is auto-discovered");
    assert!(!geom.added_manually && !geom.looked_up);
    assert!(geom.origin_hint.as_deref().unwrap_or("").contains("measuring"), "{:?}", geom.origin_hint);
    assert_eq!(geom.etymology_confidence.as_deref(), Some("curated"));
    assert!(geom.use_count >= 3, "geometry used in own notes: {geom:?}");

    // A literature-only word is discovered, counted as a source encounter, not own writing.
    let inv = word("invariance").expect("invariance discovered from literature note");
    assert_eq!(inv.use_count, 0, "literature notes are not own writing: {inv:?}");
    assert!(inv.source_count >= 1, "literature counts toward source_count: {inv:?}");
    assert!(inv.auto_discovered);

    // A source-only word is discovered and carries source encounters.
    let tangent = word("tangent").expect("tangent from notes/source");
    assert!(tangent.auto_discovered);
    assert!(tangent.source_count >= 1);

    // Stats reflect auto-discovery and etymology coverage.
    assert!(overview.stats.auto_words >= overview.stats.total_words.saturating_sub(1));
    assert_eq!(overview.stats.ignored_count, 0);
    assert!(overview.ignored.is_empty());
    assert!(overview.stats.with_etymology >= 2, "geometry + geometric at least: {:?}", overview.stats);
    assert!(overview.stats.etymology_coverage > 0.0 && overview.stats.etymology_coverage <= 1.0);
    assert!(overview.stats.new_this_week >= 1);
    assert!(overview.words.iter().all(|w| !w.ignored));

    // Stopwords never enter the lexicon.
    assert!(word("the").is_none());
    assert!(word("and").is_none());
}

#[test]
fn lexicon_ignores_and_restores_words_without_touching_notes() {
    let (_dir, mut vault) = temp_vault();
    seed(&mut vault);
    let before = vault.lexicon_overview().unwrap();
    let geom = before.words.iter().find(|w| w.lemma == "geometry").unwrap().clone();
    let total_before = before.stats.total_words;

    let ignored_card = vault.lexicon_set_ignored(&geom.id, true).unwrap();
    assert!(ignored_card.word.ignored);

    let after = vault.lexicon_overview().unwrap();
    assert!(after.words.iter().all(|w| w.lemma != "geometry"), "ignored word leaves the main list");
    assert!(after.ignored.iter().any(|w| w.lemma == "geometry" && w.ignored));
    assert_eq!(after.stats.total_words, total_before - 1);
    assert_eq!(after.stats.ignored_count, 1);
    assert!(after.due.iter().all(|w| w.lemma != "geometry"));
    assert!(after.families.iter().all(|f| !f.members.iter().any(|m| m == "geometry")));

    // Index, links and graph skip ignored words.
    let index = vault.lexicon_index().unwrap();
    assert!(index.iter().all(|e| e.lemma != "geometry"));
    assert!(index.iter().any(|e| e.lemma == "geometric" && e.origin_hint.is_some()));
    let geometric = after.words.iter().find(|w| w.lemma == "geometric").unwrap().clone();
    let gcard = vault.lexicon_word_card(&geometric.id).unwrap();
    let glinks = gcard.links.as_ref().expect("geometric has links");
    assert!(glinks.root_siblings.iter().all(|m| m.lemma != "geometry"));
    let graph = vault.lexicon_graph().unwrap();
    assert!(graph.nodes.iter().all(|n| !(n.kind == "word" && n.label == "geometry")));

    // Notes keep the word — only the lexicon hides it.
    let notes = vault.list_notes().unwrap();
    let mut still_there = false;
    for n in &notes {
        let read = vault.read_note(&n.id).unwrap();
        if read.blocks.iter().any(|b| b.text.to_lowercase().contains("geometry")) {
            still_there = true;
        }
    }
    assert!(still_there, "ignoring never edits notes");

    // Restore brings it back with history intact.
    let restored = vault.lexicon_set_ignored(&geom.id, false).unwrap();
    assert!(!restored.word.ignored);
    let final_overview = vault.lexicon_overview().unwrap();
    assert!(final_overview.words.iter().any(|w| w.lemma == "geometry"));
    assert_eq!(final_overview.stats.total_words, total_before);
    assert_eq!(final_overview.stats.ignored_count, 0);
}

// ----- word links, etymology on the card, graph ----------------------------

#[test]
fn word_card_carries_etymology_and_links() {
    let (_dir, mut vault) = temp_vault();
    seed(&mut vault);

    let card = vault.lexicon_word_card("geometry").unwrap();
    let etym = card.etymology.as_ref().expect("etymology on the card");
    assert_eq!(etym.confidence, "curated");
    assert_eq!(etym.root_key.as_deref(), Some("metr"));
    assert_eq!(etym.root_meaning.as_deref(), Some("measure"));
    assert!(!etym.parts.is_empty());

    let links = card.links.as_ref().expect("links on the card");
    assert_eq!(links.root_key.as_deref(), Some("metr"));
    assert_eq!(links.root_form.as_deref(), Some("metron"));
    let sibling_lemmas: Vec<&str> = links.root_siblings.iter().map(|w| w.lemma.as_str()).collect();
    assert!(sibling_lemmas.contains(&"geometric"), "same root sibling: {sibling_lemmas:?}");
    assert!(!sibling_lemmas.contains(&"geometry"), "no self links");

    // Co-occurring is sorted by raw shared blocks.
    assert!(!links.cooccurring.is_empty(), "geometry co-occurs with words in its blocks");
    assert!(links.cooccurring.iter().all(|r| r.shared_blocks >= 1 && r.word.lemma != "geometry"));
    let co_lemmas: Vec<&str> = links.cooccurring.iter().map(|r| r.word.lemma.as_str()).collect();
    assert!(co_lemmas.contains(&"differentiation"), "{co_lemmas:?}");
    let blocks: Vec<usize> = links.cooccurring.iter().map(|r| r.shared_blocks).collect();
    assert!(blocks.windows(2).all(|w| w[0] >= w[1]), "sorted by shared_blocks: {blocks:?}");

    // Nearest is sorted by normalised score in (0, 1].
    assert!(!links.nearest.is_empty());
    let scores: Vec<f32> = links.nearest.iter().map(|r| r.score).collect();
    assert!(scores.windows(2).all(|w| w[0] >= w[1]), "sorted by score: {scores:?}");
    assert!(scores.iter().all(|s| *s > 0.0 && *s <= 1.0001), "{scores:?}");

    // Own-note usage examples live on links.notes (own notes only).
    assert!(!links.notes.is_empty());
    assert!(links.notes.iter().all(|o| o.note_kind == "own" && !o.snippet.is_empty()));

    // A word with no etymology still has links (context only), no fabricated root.
    let looked = vault
        .lexicon_lookup(LexiconLookupInput {
            word: "zzzxq".into(),
            source_id: None,
            block_id: None,
            snippet: Some("a word with no root".into()),
        })
        .unwrap();
    assert!(looked.etymology.is_none());
    assert!(looked.word.origin_hint.is_none());
    let looked_links = looked.links.as_ref().expect("links exist even without a root");
    assert!(looked_links.root_key.is_none());
    assert!(looked_links.root_siblings.is_empty());
}

#[test]
fn link_graph_has_words_families_roots_and_edges() {
    let (_dir, mut vault) = temp_vault();
    seed(&mut vault);

    let overview = vault.lexicon_overview().unwrap();
    let graph = vault.lexicon_graph().unwrap();
    assert!(!graph.nodes.is_empty());
    assert!(graph.nodes.len() <= 400, "bounded graph: {}", graph.nodes.len());

    let words: Vec<_> = graph.nodes.iter().filter(|n| n.kind == "word").collect();
    assert!(words.iter().any(|n| n.label == "geometry" && n.mastery.is_some()));
    assert!(words.iter().all(|n| n.id.starts_with("w:")));
    assert!(words.iter().all(|n| n.label != "the" && n.label != "and"));

    // Family hubs appear only for families with 2+ visible words, one edge per member.
    let family_nodes: Vec<_> = graph.nodes.iter().filter(|n| n.kind == "family").collect();
    assert!(!family_nodes.is_empty(), "geometry/geometric family should exist");
    let geo_family = overview
        .families
        .iter()
        .find(|f| f.members.iter().any(|m| m == "geometry"))
        .expect("geometry family");
    let has_geo_hub = graph
        .nodes
        .iter()
        .any(|n| n.kind == "family" && n.family_id.as_deref() == Some(geo_family.id.as_str()));
    assert!(has_geo_hub || geo_family.size < 2, "family hub node expected for {}", geo_family.root);
    for n in &family_nodes {
        assert!(n.size >= 2, "family hub only for 2+ words: {n:?}");
    }
    let family_edges: Vec<_> = graph.edges.iter().filter(|e| e.kind == "family").collect();
    assert!(!family_edges.is_empty());
    assert!(family_edges.iter().all(|e| e.source.starts_with("w:") && e.target.starts_with("f:")));

    // Etymology root hubs: geometry + geometric share root metr -> hub with root edges.
    let root_nodes: Vec<_> = graph.nodes.iter().filter(|n| n.kind == "root").collect();
    let metr = root_nodes.iter().find(|n| n.id == "r:metr");
    assert!(metr.is_some(), "root hub for metr: {:?}", root_nodes.iter().map(|n| &n.id).collect::<Vec<_>>());
    let metr_node = metr.unwrap();
    assert!(metr_node.size >= 2);
    assert_eq!(metr_node.label, "metron");
    let root_edges: Vec<_> = graph.edges.iter().filter(|e| e.kind == "root").collect();
    assert!(root_edges.iter().any(|e| e.target == "r:metr"));
    assert!(root_edges.iter().all(|e| e.source.starts_with("w:") && e.target.starts_with("r:")));

    // Co-occurrence edges connect words that share blocks.
    let cooccur: Vec<_> = graph.edges.iter().filter(|e| e.kind == "cooccur").collect();
    assert!(!cooccur.is_empty());
    assert!(cooccur.iter().all(|e| e.source.starts_with("w:") && e.target.starts_with("w:") && e.source != e.target));
    assert!(cooccur.iter().all(|e| e.weight > 0.0 && e.weight <= 1.0));
    let node_ids: HashSet<&str> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
    let mut pairs: HashSet<(String, String)> = HashSet::new();
    for e in &cooccur {
        assert!(node_ids.contains(e.source.as_str()) && node_ids.contains(e.target.as_str()));
        let key = if e.source < e.target {
            (e.source.clone(), e.target.clone())
        } else {
            (e.target.clone(), e.source.clone())
        };
        assert!(pairs.insert(key), "duplicate cooccurrence edge: {e:?}");
    }

    // Index exposes lemma + forms + gloss + hint for the highlighter.
    let idx = vault.lexicon_index().unwrap();
    let geom_entry = idx.iter().find(|e| e.lemma == "geometry").expect("geometry indexed");
    assert!(geom_entry.forms.iter().any(|f| f == "geometry"), "{:?}", geom_entry.forms);
    assert!(!geom_entry.family_root.is_empty());
    assert!(geom_entry.origin_hint.is_some());
    let man = vault.lexicon_add("apophatic", Some("knowing by negation")).unwrap();
    let idx2 = vault.lexicon_index().unwrap();
    let man_entry = idx2.iter().find(|e| e.id == man.word.id).expect("manual word indexed");
    assert_eq!(man_entry.gloss.as_deref(), Some("knowing by negation"));
}
