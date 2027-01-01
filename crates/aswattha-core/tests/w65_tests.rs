//! W65 integration tests: writing analysis (variety, repetition, the
//! AI-average frequency profile, and the "how it reads" readouts).

use aswattha_core::model::NewNote;
use aswattha_core::voice::{
    analyze_voice_blocks, analyze_voice_text, mtld_bidirectional, VoiceBlock, Verdict,
};
use aswattha_core::{Vault, VaultOptions};
use tempfile::TempDir;

const FLAT: &str = "It is very important to note that this is a good tool that can help people to do things in a better way. \
There are many different types of things that are used in the world today and it is clear that this is a very useful thing. \
It is really important that we just think about the things that are important to us and to the people that we know. \
This is just a very good and very useful thing that can help us to do the things that we want to do in the world.";

const VARIED: &str = "Copper corrodes the way a river carries a stone: slowly, then all at once. \
I watched the lantern guttering over the fen — quartz capillaries catching the flame, marsh gas curling beneath the bridge. \
Why does verdigris hoard that particular green? \
Oxide films flake; chloride patinas cling. \
Every hinge on the old clockworks had seized, and the tarnished escapement shivered against its jewelled pivot.";

fn temp_vault() -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("state");
    let vault = Vault::init_with_options(
        &root,
        Some("W65 test"),
        VaultOptions {
            state_dir: Some(state),
            auto_reconcile: true,
        },
    )
    .unwrap();
    (dir, vault)
}

#[test]
fn varied_text_has_higher_entropy_and_more_rare_words_than_flat_text() {
    let flat = analyze_voice_text("flat", FLAT);
    let varied = analyze_voice_text("varied", VARIED);
    println!(
        "flat tail {:.3} rare {:.3} entropy {:.3} verdict {:?}",
        flat.profile.tail_share, flat.profile.rare_share, flat.profile.entropy_bits, flat.profile.verdict
    );
    println!(
        "varied tail {:.3} rare {:.3} entropy {:.3} verdict {:?}",
        varied.profile.tail_share, varied.profile.rare_share, varied.profile.entropy_bits, varied.profile.verdict
    );
    assert!(
        varied.profile.entropy_bits > flat.profile.entropy_bits,
        "varied entropy should be higher"
    );
    assert!(
        varied.profile.rare_share > flat.profile.rare_share,
        "varied text should use more rare words"
    );
    assert_eq!(flat.profile.verdict, Verdict::Flat);
    assert_ne!(varied.profile.verdict, Verdict::Flat);
    // the profile carries the flat average curve to draw against
    assert_eq!(flat.profile.buckets.len(), 5);
    let baseline: f32 = flat.profile.buckets.iter().map(|b| b.baseline).sum();
    assert!((baseline - 1.0).abs() < 0.01);
    assert!(flat.profile.buckets[2].baseline >= flat.profile.buckets[0].baseline);
}

#[test]
fn lexical_diversity_counts_types_and_mtld() {
    let varied = analyze_voice_text("v", VARIED);
    let flat = analyze_voice_text("f", FLAT);
    assert!(varied.lexical.ttr > flat.lexical.ttr);
    assert!(varied.lexical.mtld > flat.lexical.mtld);
    assert!(varied.lexical.unique <= varied.words);
    // MTLD of a completely repetitive stream is small
    let repetitive: Vec<String> = std::iter::repeat_n("thing".to_string(), 60).collect();
    assert!(mtld_bidirectional(&repetitive) < 5.0);
}

#[test]
fn sentence_rhythm_reports_mean_stdev_and_the_longest_run() {
    let blocks = vec![
        VoiceBlock { id: "b1".into(), kind: "plain".into(), text: "Short one here. Another short one too. Still short again. One more small line. Now a much longer sentence stretches far across the page and keeps going for a while to break the run.".into() },
    ];
    let r = analyze_voice_blocks("n", &blocks);
    assert_eq!(r.sentences, 5);
    assert_eq!(r.sentence_lengths.len(), 5);
    assert_eq!(r.rhythm.shortest, 3);
    assert!(r.rhythm.longest >= 18);
    assert!(r.rhythm.stdev > 5.0);
    assert_eq!(r.rhythm.same_run, 4, "the four short sentences form one run");
    assert!((r.rhythm.mean - r.sentence_lengths.iter().sum::<u32>() as f32 / 5.0).abs() < 0.01);
}

#[test]
fn repeats_find_overused_fillers_words_and_phrases() {
    let text = "This is very good. It is very clear. The very same idea is very simple. \
                The carbon lattice repeats itself across the lattice. The lattice binds tightly through the lattice. \
                We keep the lattice stable because the lattice holds.";
    let r = analyze_voice_text("rep", text);
    let very = r.repeats.iter().find(|r| r.text == "very").expect("very should be flagged");
    assert_eq!(very.kind, "filler");
    assert_eq!(very.count, 4);
    let lattice = r.repeats.iter().find(|r| r.text == "lattice").expect("lattice should be flagged");
    assert_eq!(lattice.kind, "word");
    assert!(lattice.count >= 5);
    assert!(lattice.block_id.is_some());
    let phrase = r.repeats.iter().find(|r| r.kind == "phrase").expect("a phrase should repeat");
    assert!(phrase.count >= 3);
}

#[test]
fn passive_and_imperative_turns_are_told_apart() {
    let text = "The door was opened by the wind. The window was broken in the night. \
                Look at the edge. Try the second key. Check the hinge before the winter.";
    let r = analyze_voice_text("g", text);
    assert_eq!(r.grammar.passive_sentences, 2);
    assert_eq!(r.grammar.imperative_sentences, 3);
    assert!(r.grammar.passive_share > 0.3 && r.grammar.imperative_share > 0.4);
}

#[test]
fn punctuation_variety_counts_every_mark() {
    let text = "Wait — why here; what about that? Yes! Note this: one… two (three).";
    let r = analyze_voice_text("p", text);
    assert_eq!(r.punctuation.dashes, 1);
    assert_eq!(r.punctuation.semicolons, 1);
    assert_eq!(r.punctuation.questions, 1);
    assert_eq!(r.punctuation.exclamations, 1);
    assert_eq!(r.punctuation.colons, 1);
    assert_eq!(r.punctuation.ellipses, 1);
    assert_eq!(r.punctuation.parentheses, 2);
    assert_eq!(r.punctuation.kinds, 7);
    assert_eq!(analyze_voice_text("q", "Plain words only").punctuation.kinds, 0);
}

#[test]
fn thought_mix_counts_kinds_and_quoted_against_voice() {
    let blocks = vec![
        VoiceBlock { id: "a".into(), kind: "claim".into(), text: "A claim is a sentence you would defend.".into() },
        VoiceBlock { id: "b".into(), kind: "question".into(), text: "Why does it hold?".into() },
        VoiceBlock { id: "c".into(), kind: "evidence".into(), text: "He wrote “four simple quoted words” and then \"two more\".".into() },
    ];
    let r = analyze_voice_blocks("m", &blocks);
    let find = |k: &str| r.thoughts.kinds.iter().find(|c| c.kind == k).map(|c| c.count).unwrap_or(0);
    assert_eq!(find("claim"), 1);
    assert_eq!(find("question"), 1);
    assert_eq!(find("evidence"), 1);
    assert_eq!(r.thoughts.quoted_words, 6);
    assert!(r.thoughts.quoted_share > 0.0 && r.thoughts.quoted_share < 0.5);
    assert!((r.thoughts.voice_share + r.thoughts.quoted_share - 1.0).abs() < 0.001);
}

#[test]
fn readouts_point_at_real_blocks() {
    let blocks = vec![
        VoiceBlock { id: "b0".into(), kind: "claim".into(), text: "Copper corrodes like a slow river.".into() },
        VoiceBlock { id: "b1".into(), kind: "evidence".into(), text: "The tarnish was measured at seven microns.".into() },
        VoiceBlock { id: "b2".into(), kind: "question".into(), text: "Why does verdigris hoard that green?".into() },
        VoiceBlock { id: "b3".into(), kind: "plain".into(), text: "The longest sentence here stretches out across the page with a very long clause that keeps going and going and going until the reader has quite lost the thread of it entirely and the point fades.".into() },
        VoiceBlock { id: "b4".into(), kind: "plain".into(), text: "It is very good. It is very clear it is very simple.".into() },
    ];
    let r = analyze_voice_blocks("ro", &blocks);
    assert!(!r.works.is_empty());
    assert!(r.works.len() <= 3);
    for w in &r.works {
        assert!(!w.title.is_empty());
        if let Some(id) = &w.block_id {
            assert!(blocks.iter().any(|b| &b.id == id), "work points at a real block");
        }
    }
    assert!(!r.drags.is_empty());
    assert!(r.drags.len() <= 3);
    assert!(r.drags.iter().any(|d| d.title.contains("sentence")), "the longest sentence is called out");
    assert!(r.drags.iter().any(|d| d.title.contains("very")), "the filler is called out");
}

#[test]
fn reading_time_tracks_word_count() {
    let r = analyze_voice_text("t", "one two three four five six seven eight nine ten");
    assert_eq!(r.words, 10);
    assert_eq!(r.reading_seconds, 3); // 10 / 220 wpm * 60 = 2.7 → 3s
}

#[test]
fn empty_text_is_safe() {
    let r = analyze_voice_text("e", "");
    assert_eq!(r.words, 0);
    assert_eq!(r.sentences, 0);
    assert_eq!(r.profile.verdict, Verdict::Flat);
    assert!(r.works.is_empty());
    assert!(r.drags.is_empty());
}

#[test]
fn vault_voice_rolls_up_streams_and_caches_unchanged_notes() {
    let (_dir, mut vault) = temp_vault();
    let a = vault
        .create_note(NewNote { title: "Copper".into(), body: VARIED.into(), ..Default::default() })
        .unwrap();
    vault
        .create_note(NewNote { title: "Generic".into(), body: FLAT.into(), ..Default::default() })
        .unwrap();

    let report = vault.voice_note(&a.id).unwrap();
    assert!(report.words > 20);
    assert_eq!(report.note_id, a.id);

    // cached: a second call on an unchanged stream returns the same report
    let cached = vault.voice_note(&a.id).unwrap();
    assert_eq!(cached.words, report.words);
    assert_eq!(cached.lexical.mtld, report.lexical.mtld);

    let vault_voice = vault.voice_vault().unwrap();
    assert_eq!(vault_voice.streams, 2);
    assert!(vault_voice.words >= report.words);
    assert_eq!(vault_voice.list.len(), 2);
    assert!(vault_voice.list.iter().any(|s| s.note_id == a.id));
    let copper = vault_voice.list.iter().find(|s| s.note_id == a.id).unwrap();
    let generic = vault_voice.list.iter().find(|s| s.title == "Generic").unwrap();
    assert_ne!(copper.verdict, generic.verdict, "the varied stream reads differently from the flat one");
    assert!(copper.mtld > generic.mtld);
}

#[test]
fn editing_a_stream_recomputes_its_analysis() {
    let (_dir, mut vault) = temp_vault();
    let note = vault
        .create_note(NewNote { title: "Shifting".into(), body: "Simple words here only.".into(), ..Default::default() })
        .unwrap();
    let before = vault.voice_note(&note.id).unwrap();
    vault
        .set_body(&note.id, "Copper corrodes like a slow river; verdigris hoards its own green.")
        .unwrap();
    let after = vault.voice_note(&note.id).unwrap();
    assert_ne!(before.words, after.words);
    assert!(after.words > before.words);
}
