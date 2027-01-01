//! W76 integration tests: the deeper "how it reads" analysis — rhythm
//! distribution, openings, repetition map, hedging vs assertion, connectives,
//! structure, claim density and the next-step line.

use aswattha_core::model::NewNote;
use aswattha_core::voice::{analyze_voice_blocks, analyze_voice_text, VoiceBlock};
use aswattha_core::{Vault, VaultOptions};
use tempfile::TempDir;

fn temp_vault() -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("state");
    let vault = Vault::init_with_options(
        &root,
        Some("W76 test"),
        VaultOptions {
            state_dir: Some(state),
            auto_reconcile: true,
        },
    )
    .unwrap();
    (dir, vault)
}

#[test]
fn rhythm_histogram_and_longest_sentence_jump() {
    let blocks = vec![VoiceBlock {
        id: "b1".into(),
        kind: "plain".into(),
        text: "Short one. Another short line. Still short again. One more small line. \
Then a sentence that stretches on and on with clause after clause after clause until the reader \
wonders where it will ever end and keeps going well past thirty words in total here for sure."
            .into(),
    }];
    let r = analyze_voice_blocks("n", &blocks);
    assert_eq!(r.length_bins.len(), 8);
    let binned: u32 = r.length_bins.iter().map(|b| b.count).sum();
    assert_eq!(binned, r.sentences);
    assert!(r.rhythm.longest >= 30);
    let l = r.longest_sentence.expect("longest sentence");
    assert_eq!(l.words, r.rhythm.longest);
    assert_eq!(l.block_id.as_deref(), Some("b1"));
    assert!(l.text.contains("stretches"));
}

#[test]
fn openings_count_repeated_first_words_and_share() {
    let r = analyze_voice_text(
        "o",
        "The river runs. The stone waits. The lantern flickers. Copper corrodes. Verdigris hoards green.",
    );
    assert_eq!(r.openings.top[0].text, "the");
    assert_eq!(r.openings.top[0].count, 3);
    assert!(r.openings.top.len() <= 3);
    assert!(r.openings.top[0].block_id.is_some());
    assert_eq!(r.openings.repeated, 3);
    assert!((r.openings.repeated_share - 0.6).abs() < 0.01);
}

#[test]
fn openings_pick_up_a_repeated_phrase() {
    let r = analyze_voice_text(
        "p",
        "In order to see, look. In order to learn, ask. In order to know, write. The river is deep.",
    );
    assert_eq!(r.openings.top[0].text, "in order");
    assert_eq!(r.openings.top[0].count, 3);
}

#[test]
fn repetition_map_locates_clusters_per_paragraph() {
    let blocks = vec![
        VoiceBlock { id: "p1".into(), kind: "plain".into(), text: "Very good. Very clear. Very simple.".into() },
        VoiceBlock { id: "p2".into(), kind: "plain".into(), text: "The lattice binds across the lattice while the lattice holds.".into() },
        VoiceBlock { id: "p3".into(), kind: "plain".into(), text: "A quiet finish with nothing much repeated here.".into() },
    ];
    let r = analyze_voice_blocks("h", &blocks);
    assert_eq!(r.repetition_map.bars.len(), 3);
    let p1 = &r.repetition_map.bars[0];
    assert_eq!(p1.block_id, "p1");
    assert!(p1.hits >= 3);
    assert!(p1.phrases.iter().any(|p| p.text == "very" && p.count == 3));
    let p2 = &r.repetition_map.bars[1];
    assert!(p2.hits >= 3);
    assert_eq!(r.repetition_map.max_hits, p1.hits.max(p2.hits));
    assert!(r.repetition_map.hottest.is_some());
    assert_eq!(r.repetition_map.bars[2].hits, 0);
}

#[test]
fn hedging_intensifiers_and_assertions() {
    let r = analyze_voice_text(
        "hd",
        "This might be right. Perhaps the river is deep. It seems to work. It seems to hold. \
The copper is very rare and really heavy. We tried because it was there; therefore it holds, however it may fail.",
    );
    assert!(r.hedging.hedges >= 4);
    assert!(r.hedging.top_hedges.iter().any(|h| h.word == "might"));
    assert!(r.hedging.top_hedges.iter().any(|h| h.word == "perhaps"));
    assert!(r.hedging.top_hedges.iter().any(|h| h.word == "seem" || h.word == "seems"));
    assert!(r.hedging.intensifiers >= 2);
    assert!(r.hedging.top_intensifiers.iter().any(|h| h.word == "really"));
    assert_eq!(
        r.hedging.hedge_sentences + r.hedging.question_sentences + r.hedging.assertive_sentences,
        r.sentences
    );
    assert!(r.hedging.hedge_sentences >= 3);
    assert!(r.hedging.assertive_sentences >= 1);
    assert!((r.hedging.hedge_share + r.hedging.assertive_share - 1.0).abs() < 0.51);
}

#[test]
fn connectives_come_from_the_discourse_engine_with_frequencies() {
    let r = analyze_voice_text(
        "cn",
        "We tried because it was there. Therefore it holds. However, because the river rose, the bridge closed. \
On the other hand, the road stayed open.",
    );
    assert!(r.connectives.total >= 4);
    let find = |t: &str| r.connectives.used.iter().find(|c| c.text == t);
    assert_eq!(find("because").map(|c| c.count), Some(2));
    assert!(find("therefore").is_some());
    assert!(find("however").is_some());
    let oth = find("on the other hand").expect("on the other hand");
    assert_eq!(oth.count, 1);
    assert_eq!(oth.relation, "contrast");
    assert_eq!(r.connectives.kinds as usize, r.connectives.used.len());
    // phrase matched once, not also counted as a shorter overlapping phrase
    assert!(find("on the other").is_none());
}

#[test]
fn structure_reads_the_flow_shape_from_the_recogniser() {
    let causal = analyze_voice_text(
        "st",
        "The rain fell, which led to a flood. The flood led to the bridge washing away. \
Therefore the road was closed, and consequently the town was cut off.",
    );
    assert!(!causal.structure.dominant.is_empty());
    assert!(causal.structure.confidence > 0.0);
    assert!(!causal.structure.shapes.is_empty());
    assert!(causal
        .structure
        .shapes
        .iter()
        .any(|s| s.kind == "causal_chain" || s.kind == "premise_conclusion"));
    let two_sided = analyze_voice_text(
        "ts",
        "The plan looks good. On the one hand it is cheap and fast. \
On the other hand it is slow to build and hard to keep. However, it still wins.",
    );
    assert!(two_sided
        .structure
        .shapes
        .iter()
        .any(|s| s.kind == "two_sided" || s.kind == "concession_rebuttal"));
}

#[test]
fn density_and_kind_mix_words() {
    let blocks = vec![
        VoiceBlock { id: "c1".into(), kind: "claim".into(), text: "The river is deep and cold.".into() },
        VoiceBlock { id: "q1".into(), kind: "question".into(), text: "Why does it hold?".into() },
    ];
    let r = analyze_voice_blocks("d", &blocks);
    assert_eq!(r.density.notes, 2);
    assert!((r.density.avg_words_per_note - r.words as f32 / 2.0).abs() < 0.01);
    let per100 = r.sentences as f32 / r.words as f32 * 100.0;
    assert!((r.density.sentences_per_100_words - per100).abs() < 0.01);
    let claim = r.thoughts.kinds.iter().find(|k| k.kind == "claim").unwrap();
    assert!(claim.words >= 5);
    let question = r.thoughts.kinds.iter().find(|k| k.kind == "question").unwrap();
    assert!(question.words >= 3);
}

#[test]
fn next_step_names_the_same_opening_three_times() {
    let blocks = vec![VoiceBlock {
        id: "o1".into(),
        kind: "plain".into(),
        text: "The river runs. The stone waits. The lantern flickers. Copper corrodes.".into(),
    }];
    let r = analyze_voice_blocks("ns", &blocks);
    let step = r.next_step.expect("a next step");
    assert!(step.text.contains("“the” opens 3 sentences"), "{}", step.text);
    assert_eq!(step.block_id.as_deref(), Some("o1"));
}

#[test]
fn next_step_calls_out_the_long_sentences_with_a_jump() {
    let blocks = vec![VoiceBlock {
        id: "l1".into(),
        kind: "plain".into(),
        text: "Copper corrodes the way a river carries a stone slowly and then all at once over the long fen, \
marking every joint and every seam with a thin green film that hardens in the damp autumn air and stays there. \
Quartz capillaries catch the flame while marsh gas curls beneath the bridge and the lantern gutters against the wind, \
throwing a wavering amber light across the wet stones and the black water that runs under the arch all night long. \
Every hinge on the old clockworks in the corner of the workshop had seized, and the tarnished escapement shivered \
against its jewelled pivot while the cracked glass face kept a pale, patient watch over the cluttered bench.".into(),
    }];
    let r = analyze_voice_blocks("nl", &blocks);
    let step = r.next_step.expect("a next step");
    assert!(step.text.contains("longest sentences run"), "{}", step.text);
    assert!(step.text.contains("words — try splitting"), "{}", step.text);
    assert!(step.block_id.is_some());
}

#[test]
fn next_step_calls_out_a_repeat_cluster_in_one_paragraph() {
    let blocks = vec![VoiceBlock {
        id: "r1".into(),
        kind: "plain".into(),
        text: "The copper is very nice. The copper is very bright. The copper is very fine. The copper is very heavy."
            .into(),
    }];
    let r = analyze_voice_blocks("nr", &blocks);
    // the opening repeats first, so the opening line is the one specific hint
    let step = r.next_step.expect("a next step");
    assert!(step.text.contains("opens 4 sentences"), "{}", step.text);
}

#[test]
fn vault_voice_rolls_up_the_new_metrics() {
    let (_dir, mut vault) = temp_vault();
    vault
        .create_note(NewNote {
            title: "Copper".into(),
            body: "Copper corrodes because the air is wet. Therefore the patina grows. However the core holds."
                .into(),
            ..Default::default()
        })
        .unwrap();
    vault
        .create_note(NewNote {
            title: "Generic".into(),
            body: "It is very good. It is really good. This might be fine.".into(),
            ..Default::default()
        })
        .unwrap();
    let v = vault.voice_vault().unwrap();
    assert_eq!(v.streams, 2);
    assert_eq!(v.length_bins.len(), 8);
    assert_eq!(v.length_bins.iter().map(|b| b.count).sum::<u32>(), v.sentences);
    assert!(v.hedging.top_hedges.iter().any(|h| h.word == "might"));
    assert!(v.connectives.used.iter().any(|c| c.text == "because"));
    assert!(v.density.notes == 2);
    assert!(v.density.avg_words_per_note > 0.0);
    assert!(!v.structures.is_empty());
    assert!(v.openings.total >= v.openings.repeated);
}
