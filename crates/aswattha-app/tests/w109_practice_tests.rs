//! W109 — Practice: questions as their own object, a deterministic local
//! generator, and a spaced-repetition schedule derived from the streak.

use aswattha_app::{
    AppState, Grade, NewNoteInput, NewQuestion, QuestionScope, QuestionSource, SourceBlock,
};
use aswattha_core::model::BlockKind;

fn temp_vault() -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    (dir, root)
}

#[test]
fn a_question_is_added_graded_scheduled_and_stored_in_its_own_file() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();

    let empty = state.question_state().unwrap();
    assert!(empty.questions.is_empty());

    let q = state
        .question_add(NewQuestion {
            prompt: "What is enthalpy?".into(),
            answer: Some("Heat content.".into()),
            mark_scheme: Some("1 mark for heat content".into()),
            topic: Some("Thermodynamics".into()),
            tags: vec!["thermo".into()],
            source: QuestionSource::Manual,
            difficulty: Some(4),
            ..Default::default()
        })
        .unwrap();
    assert!(q.id.starts_with("q_"));
    assert_eq!(q.difficulty, 4);
    assert_eq!(q.streak, 0);
    assert_eq!(q.attempts.len(), 0);

    // A blank prompt is refused plainly.
    assert!(state
        .question_add(NewQuestion { prompt: "   ".into(), ..Default::default() })
        .is_err());

    let pass = state.question_record_attempt(&q.id, Grade::Pass, 14).unwrap();
    assert_eq!(pass.streak, 1);
    assert!(pass.next_due > q.next_due);
    assert_eq!(pass.attempts.len(), 1);
    assert_eq!(pass.attempts[0].seconds, 14);
    assert_eq!(pass.attempts[0].grade, Grade::Pass);

    let part = state.question_record_attempt(&q.id, Grade::Part, 20).unwrap();
    assert_eq!(part.streak, 1);
    assert_eq!(part.attempts.len(), 2);

    let fail = state.question_record_attempt(&q.id, Grade::Fail, 3).unwrap();
    assert_eq!(fail.streak, 0);
    assert!(fail.next_due <= fail.attempts.last().unwrap().at);

    let store = state.question_state().unwrap();
    assert_eq!(store.questions.len(), 1);
    assert_eq!(store.questions[0].answer.as_deref(), Some("Heat content."));
    assert!(root.join(".aswattha/practice/questions.json").exists());

    assert!(state.question_delete(&q.id).unwrap());
    assert!(state.question_state().unwrap().questions.is_empty());
}

#[test]
fn the_generator_derives_questions_from_notes_and_accepting_links_back() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let note = state
        .create_note(NewNoteInput {
            title: "Thermodynamics".into(),
            body: "= Entropy is a measure of disorder in a system.\n\n! Entropy always increases in a closed system.\n\n? What is the second law?".into(),
            ..Default::default()
        })
        .unwrap();

    let gen = state
        .question_generate(QuestionScope { kind: "note".into(), value: note.id.clone() })
        .unwrap();
    assert_eq!(gen.note_count, 1);
    assert!(gen.candidates.len() >= 4, "candidates: {:?}", gen.candidates);
    assert!(gen.candidates.iter().all(|c| c.note_id == note.id));
    assert!(gen.candidates.iter().all(|c| c.note_title == "Thermodynamics"));
    assert!(gen.candidates.iter().any(|c| c.prompt == "What is entropy?"));
    assert!(gen
        .candidates
        .iter()
        .any(|c| c.from == "claim" && c.prompt.starts_with("Why is this true")));
    assert!(gen.candidates.iter().any(|c| c.prompt == "What is the second law?"));

    // Deterministic: asking again gives the same candidates.
    let again = state
        .question_generate(QuestionScope { kind: "note".into(), value: note.id.clone() })
        .unwrap();
    assert_eq!(
        gen.candidates.iter().map(|c| c.prompt.clone()).collect::<Vec<_>>(),
        again.candidates.iter().map(|c| c.prompt.clone()).collect::<Vec<_>>()
    );

    // Accept one: it lands in the store as generated, linked to its note.
    let chosen = gen.candidates[0].clone();
    let accepted = state
        .question_add(NewQuestion {
            prompt: chosen.prompt.clone(),
            answer: chosen.answer.clone(),
            topic: Some(chosen.topic.clone()),
            source: QuestionSource::Generated,
            note_id: Some(chosen.note_id.clone()),
            note_title: Some(chosen.note_title.clone()),
            block_id: chosen.block_id.clone(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(accepted.source, QuestionSource::Generated);
    assert_eq!(accepted.note_id.as_deref(), Some(note.id.as_str()));
    assert_eq!(accepted.note_title.as_deref(), Some("Thermodynamics"));

    // It is not offered again.
    let after_accept = state
        .question_generate(QuestionScope { kind: "note".into(), value: note.id.clone() })
        .unwrap();
    assert!(after_accept.candidates.iter().all(|c| c.prompt != chosen.prompt));

    // Dismiss one: it never comes back either.
    let dismissed = after_accept.candidates[0].clone();
    state.question_dismiss(&dismissed.key).unwrap();
    let after_dismiss = state
        .question_generate(QuestionScope { kind: "note".into(), value: note.id.clone() })
        .unwrap();
    assert!(after_dismiss.candidates.iter().all(|c| c.key != dismissed.key));
}

#[test]
fn the_generator_reads_a_folder_and_a_concept() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let a = state
        .create_note(NewNoteInput {
            title: "Limits".into(),
            body: "A limit is the value a function approaches.".into(),
            folder: Some("calculus".into()),
            ..Default::default()
        })
        .unwrap();
    let b = state
        .create_note(NewNoteInput {
            title: "Derivatives".into(),
            body: "A derivative is the rate of change of a function.".into(),
            folder: Some("calculus".into()),
            ..Default::default()
        })
        .unwrap();
    let other = state
        .create_note(NewNoteInput {
            title: "Unrelated".into(),
            body: "Something else entirely in another place.".into(),
            ..Default::default()
        })
        .unwrap();

    let folder = state
        .question_generate(QuestionScope { kind: "folder".into(), value: "calculus".into() })
        .unwrap();
    assert_eq!(folder.note_count, 2);
    let ids: Vec<&str> = folder.candidates.iter().map(|c| c.note_id.as_str()).collect();
    assert!(ids.contains(&a.id.as_str()));
    assert!(ids.contains(&b.id.as_str()));
    assert!(!ids.contains(&other.id.as_str()));

    // A concept: promote the two notes into a branch and generate from it.
    let concept = state
        .concept_promote(Some("Calculus core"), &[a.id.clone(), b.id.clone()])
        .unwrap();
    let from_concept = state
        .question_generate(QuestionScope { kind: "concept".into(), value: concept.id.clone() })
        .unwrap();
    assert_eq!(from_concept.note_count, 2);
    assert!(from_concept.candidates.len() >= 2);

    let missing = state.question_generate(QuestionScope {
        kind: "concept".into(),
        value: "does not exist".into(),
    });
    assert!(missing.is_err());
}

#[test]
fn generator_blocks_are_deterministic_pure_data() {
    let blocks = vec![SourceBlock {
        id: "b1".into(),
        kind: BlockKind::Definition,
        text: "A group is a set with an operation.".into(),
    }];
    let first = aswattha_core::practice::generate_from_blocks("n1", "Groups", &blocks);
    let second = aswattha_core::practice::generate_from_blocks("n1", "Groups", &blocks);
    assert_eq!(first, second);
    assert!(first.iter().any(|q| q.prompt == "What is a group?"));
}
