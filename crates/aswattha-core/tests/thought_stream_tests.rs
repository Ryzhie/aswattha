//! Integration tests for the sentence-block tree, tokenisation, inline
//! marks, block embeds / transclusion, shared reference resolution, and the
//! Markdown round-trip.

use std::fs;
use std::path::PathBuf;

use tempfile::TempDir;

use aswattha_core::marks::{parse_marks, strip_marks};
use aswattha_core::projector::render_note;
use aswattha_core::{
    Anchor, BlockKind, BranchTier, EdgeKind, ImportStatus, MarkKind, MomentKind, NewNote,
    ReferenceStatus, TokenKind, Vault, VaultOptions,
};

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
            Some("test"),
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

fn new_note(vault: &mut Vault, title: &str, body: &str) -> aswattha_core::NoteSummary {
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            ..Default::default()
        })
        .unwrap()
}

fn assert_projection_matches(vault: &Vault, note_id: &str) {
    let doc = vault.load_doc(note_id).unwrap();
    let meta = doc.meta().unwrap();
    let rendered = render_note(&doc).unwrap();
    let on_disk = fs::read_to_string(vault.root().join(&meta.path)).unwrap();
    assert_eq!(rendered, on_disk, "file must equal render(doc)");
}

#[test]
fn tree_parses_renders_and_branches() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let body = "? abstraction is the way of removing the unnecessary details from a topic\n\n  > this is something that i am thinking\n\n    ~ oh this is better\n\n! another root\n";
    let note = new_note(&mut v, "Thought stream", body);
    assert_projection_matches(&v, &note.id);
    let tree = v.tree(&note.id).unwrap();
    assert_eq!(tree.roots.len(), 2);
    let root = &tree.roots[0];
    assert_eq!(
        root.block.text,
        "abstraction is the way of removing the unnecessary details from a topic"
    );
    assert_eq!(root.block.kind, BlockKind::Question);
    assert_eq!(root.block.depth, 0);
    assert_eq!(root.children.len(), 1);
    let child = &root.children[0];
    assert_eq!(child.block.text, "this is something that i am thinking");
    assert_eq!(child.block.kind, BlockKind::Branch);
    assert_eq!(child.block.parent.as_deref(), Some(root.block.id.as_str()));
    assert_eq!(child.block.depth, 1);
    let child_anchor = child.block.branch_of.as_ref().expect("branch anchor");
    assert_eq!(child_anchor.block_id, root.block.id);
    assert_eq!(child_anchor.tier, BranchTier::Block);
    assert!(child_anchor.anchor_id.starts_with("anc_"));
    assert_eq!(child.children.len(), 1);
    assert_eq!(child.children[0].block.text, "oh this is better");
    assert_eq!(child.children[0].block.kind, BlockKind::Fleeting);
    assert_eq!(child.children[0].block.depth, 2);
    assert_eq!(tree.roots[1].block.text, "another root");
    assert_eq!(tree.roots[1].block.kind, BlockKind::Claim);
    // Fractional sibling keys are present and ordered.
    assert!(!root.block.order_key.is_empty());
    assert!(root.block.order_key < tree.roots[1].block.order_key);

    // Rendering round-trips byte-identically and re-import is a no-op.
    let doc = v.load_doc(&note.id).unwrap();
    let rendered = render_note(&doc).unwrap();
    assert!(rendered.contains("? abstraction is the way"));
    assert!(rendered.contains("  > this is something that i am thinking"));
    assert!(rendered.contains("    ~ oh this is better"));
    assert!(rendered.contains("! another root"));
    let outcome = v.import_markdown(Some(&note.path), &rendered).unwrap();
    assert_eq!(outcome.status, ImportStatus::Noop);

    // Branch a child under the first child (`> ` sigil + branch edge).
    let branch = v
        .branch_block(&note.id, &child.block.id, "a deeper thought")
        .unwrap();
    assert_eq!(branch.kind, BlockKind::Branch);
    assert_eq!(branch.parent.as_deref(), Some(child.block.id.as_str()));
    assert_eq!(branch.depth, 2);
    assert_eq!(
        branch.branch_of.as_ref().map(|b| b.block_id.as_str()),
        Some(child.block.id.as_str())
    );
    assert_projection_matches(&v, &note.id);
    let rendered = render_note(&v.load_doc(&note.id).unwrap()).unwrap();
    assert!(rendered.contains("    > a deeper thought"));
    let view = v.read_note(&note.id).unwrap();
    assert!(view
        .edges
        .iter()
        .any(|e| e.kind == EdgeKind::Branch && e.from == child.block.id && e.to == branch.id));
    let tree = v.tree(&note.id).unwrap();
    assert_eq!(tree.roots[0].children[0].children.len(), 2);
    assert_eq!(
        tree.roots[0].children[0].children[1].block.text,
        "a deeper thought"
    );

    // Indent "another root" under the first root, then outdent it back.
    let other_id = tree.roots[1].block.id.clone();
    let indented = v.indent_block(&note.id, &other_id).unwrap();
    assert_eq!(indented.parent.as_deref(), Some(root.block.id.as_str()));
    assert_eq!(indented.depth, 1);
    assert_eq!(indented.kind, BlockKind::Claim);
    assert_eq!(
        indented.branch_of.as_ref().map(|b| b.block_id.as_str()),
        Some(root.block.id.as_str())
    );
    assert_projection_matches(&v, &note.id);
    let rendered = render_note(&v.load_doc(&note.id).unwrap()).unwrap();
    assert!(rendered.contains("  ! another root"));
    let outdented = v.outdent_block(&note.id, &other_id).unwrap();
    assert_eq!(outdented.parent, None);
    assert_eq!(outdented.branch_of, None);
    assert_eq!(outdented.depth, 0);
    assert_projection_matches(&v, &note.id);
    assert!(v.outdent_block(&note.id, &other_id).is_err());
    assert!(v.indent_block(&note.id, &root.block.id).is_err());

    // Fold state is view-only: no doc, projection, or moment changes.
    let before = fs::read(v.root().join(".aswattha/store").join(format!(
        "{}.loro",
        hex::encode(note.id.as_bytes())
    )))
    .unwrap();
    let moments_before = v.history(&note.id, None).unwrap().note_moments.len();
    v.fold(&note.id, &child.block.id, true).unwrap();
    let tree = v.tree(&note.id).unwrap();
    assert!(tree.roots[0].children[0].folded);
    assert_eq!(v.folded_blocks(&note.id).unwrap(), vec![child.block.id.clone()]);
    let after = fs::read(v.root().join(".aswattha/store").join(format!(
        "{}.loro",
        hex::encode(note.id.as_bytes())
    )))
    .unwrap();
    assert_eq!(before, after);
    assert_eq!(
        moments_before,
        v.history(&note.id, None).unwrap().note_moments.len()
    );
    assert_projection_matches(&v, &note.id);
    v.fold(&note.id, &child.block.id, false).unwrap();
    assert!(v.folded_blocks(&note.id).unwrap().is_empty());
}

#[test]
fn variorum_takes_and_moments_work_on_tree_blocks() {
    let tv = TestVault::new();
    let mut v = tv.open();
    // Implied branch markers (`>` / `>>` at indent 0) branch off the previous
    // block; canonical projection rewrites them as 2-space indentation.
    let note = new_note(
        &mut v,
        "Branching",
        "main idea\n> first branch\n>> deep branch",
    );
    let tree = v.tree(&note.id).unwrap();
    assert_eq!(tree.roots.len(), 1);
    let main = tree.roots[0].block.id.clone();
    let first = tree.roots[0].children[0].block.id.clone();
    let deep = tree.roots[0].children[0].children[0].block.id.clone();
    assert_eq!(tree.roots[0].children[0].block.kind, BlockKind::Branch);
    assert_eq!(
        tree.roots[0].children[0].children[0].block.kind,
        BlockKind::BranchSpan
    );
    let deep_anchor = tree.roots[0].children[0].children[0]
        .block
        .branch_of
        .as_ref()
        .unwrap();
    assert_eq!(deep_anchor.block_id, first);
    assert_eq!(deep_anchor.tier, BranchTier::Shoot);
    let rendered = render_note(&v.load_doc(&note.id).unwrap()).unwrap();
    assert!(rendered.contains("  > first branch"));
    assert!(rendered.contains("    >> deep branch"));
    assert_projection_matches(&v, &note.id);
    assert_eq!(
        v.import_markdown(Some(&note.path), &rendered).unwrap().status,
        ImportStatus::Noop
    );

    // Commit a manual moment of a child block, edit it, then restore.
    let commit = v
        .commit(&note.id, Some(&first), Some("v1"), MomentKind::Manual)
        .unwrap();
    let moment_id = commit.moments[0].id.clone();
    v.edit_block(&note.id, &first, "first branch edited").unwrap();
    let restored = v.restore(&note.id, &first, &moment_id).unwrap();
    assert_eq!(restored.text, "first branch");
    assert_eq!(restored.kind, BlockKind::Branch);
    assert_eq!(restored.parent.as_deref(), Some(main.as_str()));
    assert_eq!(restored.depth, 1);
    // Tree structure survived the restore.
    let tree = v.tree(&note.id).unwrap();
    assert_eq!(tree.roots.len(), 1);
    assert_eq!(tree.roots[0].children[0].block.id, first);
    assert_eq!(tree.roots[0].children[0].children[0].block.id, deep);
    // The branch operation captured a note moment; history still intact.
    let history = v.history(&note.id, None).unwrap();
    assert!(!history.note_moments.is_empty());
    assert_eq!(history.blocks.len(), 3);
    assert_projection_matches(&v, &note.id);
}

#[test]
fn split_sentences_creates_sentence_blocks() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(
        &mut v,
        "Sentences",
        "! First sentence. Second **bold** one! Third with [[Alpha|link]].",
    );
    let view = v.read_note(&note.id).unwrap();
    let original_id = view.blocks[0].id.clone();
    assert_eq!(view.blocks[0].kind, BlockKind::Claim);
    let blocks = v.split_sentences(&note.id, &original_id).unwrap();
    assert_eq!(blocks.len(), 3);
    assert_eq!(blocks[0].id, original_id);
    assert_eq!(blocks[0].text, "First sentence.");
    assert_eq!(blocks[0].kind, BlockKind::Claim);
    assert_eq!(blocks[1].text, "Second **bold** one!");
    assert_eq!(blocks[1].kind, BlockKind::Claim);
    assert_eq!(blocks[2].text, "Third with [[Alpha|link]].");
    assert_eq!(blocks[2].kind, BlockKind::Claim);
    assert!(blocks[1].parent.is_none());
    assert_eq!(blocks[1].position, 1);
    assert_eq!(blocks[2].position, 2);
    assert_projection_matches(&v, &note.id);
    // Single-sentence block is a no-op.
    let again = v.split_sentences(&note.id, &blocks[0].id).unwrap();
    assert_eq!(again.len(), 1);
    assert_eq!(again[0].id, original_id);

    // Splitting a child keeps the same parent and kind for the new siblings.
    let child = v.branch_block(&note.id, &original_id, "One. Two.").unwrap();
    assert_eq!(child.kind, BlockKind::Branch);
    let split = v.split_sentences(&note.id, &child.id).unwrap();
    assert_eq!(split.len(), 2);
    assert_eq!(split[1].parent.as_deref(), Some(original_id.as_str()));
    assert_eq!(split[1].kind, BlockKind::Branch);
    let tree = v.tree(&note.id).unwrap();
    assert_eq!(tree.roots[0].children.len(), 2);
    assert_projection_matches(&v, &note.id);
}

#[test]
fn restore_block_undoes_a_delete_in_place() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Undo", "First\n\n  > Child one\n\nSecond");
    let tree = v.tree(&note.id).unwrap();
    let first_id = tree.roots[0].block.id.clone();
    let child_id = tree.roots[0].children[0].block.id.clone();
    let second_id = tree.roots[1].block.id.clone();

    v.delete_block(&note.id, &first_id).unwrap();
    let tree = v.tree(&note.id).unwrap();
    assert_eq!(tree.roots.len(), 2);
    assert_eq!(tree.roots[0].block.id, child_id);
    assert_eq!(tree.roots[1].block.id, second_id);
    assert_projection_matches(&v, &note.id);

    // The undo record puts the block back where it sat and hands its
    // children back, so the tree is exactly what it was.
    let restored = v.restore_block(&note.id, &first_id).unwrap();
    assert_eq!(restored.id, first_id);
    assert_eq!(restored.text, "First");
    let tree = v.tree(&note.id).unwrap();
    assert_eq!(tree.roots.len(), 2);
    assert_eq!(tree.roots[0].block.id, first_id);
    assert_eq!(tree.roots[0].children.len(), 1);
    assert_eq!(tree.roots[0].children[0].block.id, child_id);
    assert_eq!(tree.roots[1].block.id, second_id);
    assert_projection_matches(&v, &note.id);
}

#[test]
fn insert_delete_move_keep_tree_consistent() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Ops", "root\n\n  > child");
    let tree = v.tree(&note.id).unwrap();
    let root_id = tree.roots[0].block.id.clone();
    let child_id = tree.roots[0].children[0].block.id.clone();

    // Insert at index 1 (before the child) inherits the child's parent.
    let inserted = v.insert_block(&note.id, 1, "sibling of child").unwrap();
    assert_eq!(inserted.parent.as_deref(), Some(root_id.as_str()));
    assert_eq!(inserted.position, 1);
    let tree = v.tree(&note.id).unwrap();
    assert_eq!(tree.roots[0].children.len(), 2);
    assert_eq!(tree.roots[0].children[0].block.text, "sibling of child");
    assert_projection_matches(&v, &note.id);

    // Insert at the end is a root.
    let tail = v.insert_block(&note.id, 99, "tail root").unwrap();
    assert_eq!(tail.parent, None);
    assert_eq!(tail.depth, 0);

    // Deleting a parent re-parents its children to the deleted block's parent.
    v.delete_block(&note.id, &root_id).unwrap();
    let tree = v.tree(&note.id).unwrap();
    let texts: Vec<&str> = tree.roots.iter().map(|n| n.block.text.as_str()).collect();
    assert!(texts.contains(&"sibling of child"));
    assert!(texts.contains(&"child"));
    assert!(texts.contains(&"tail root"));
    assert_eq!(tree.roots.len(), 3);
    assert_projection_matches(&v, &note.id);

    // Legacy move still reorders and keeps keys in sync.
    v.move_block(&note.id, &child_id, 0).unwrap();
    let view = v.read_note(&note.id).unwrap();
    assert_eq!(view.blocks[0].id, child_id);
    assert_projection_matches(&v, &note.id);
}

#[test]
fn tokenisation_stored_indexed_and_rebuilt() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(
        &mut v,
        "Tokens",
        "Abstraction, 3.14 times `fn x()` see [[Alpha|the alpha]] and [docs](https://x.test)!",
    );
    let view = v.read_note(&note.id).unwrap();
    let block_id = view.blocks[0].id.clone();
    let text = view.blocks[0].text.clone();
    let block_tokens = v.block_tokens(&note.id, &block_id).unwrap();
    let summary: Vec<(TokenKind, &str)> = block_tokens
        .tokens
        .iter()
        .map(|t| (t.kind, t.text.as_str()))
        .collect();
    assert_eq!(
        summary,
        vec![
            (TokenKind::Word, "Abstraction"),
            (TokenKind::Punctuation, ","),
            (TokenKind::Number, "3.14"),
            (TokenKind::Word, "times"),
            (TokenKind::Code, "fn x()"),
            (TokenKind::Word, "see"),
            (TokenKind::Link, "the alpha"),
            (TokenKind::Word, "and"),
            (TokenKind::Link, "docs"),
            (TokenKind::Punctuation, "!"),
        ]
    );
    for t in &block_tokens.tokens {
        assert_eq!(&text[t.start..t.end], t.text, "byte offsets match text");
    }
    assert_eq!(block_tokens.tokens[0].norm, "abstraction");

    // Stored in the derived token table as well.
    let indexed = v.index_tokens(&note.id).unwrap();
    assert_eq!(indexed.len(), block_tokens.tokens.len());
    assert!(indexed.iter().all(|t| !t.embedded));
    assert_eq!(indexed[0].norm, "abstraction");
    let usage = v.word_usage("Abstraction").unwrap();
    assert_eq!(usage.len(), 1);
    assert_eq!(usage[0].note_id, note.id);
    assert_eq!(usage[0].block_id, block_id);
    assert!(!usage[0].embedded);
    assert_eq!(usage[0].count, 1);

    // Editing re-tokenises on write and refreshes the index.
    v.edit_block(&note.id, &block_id, "Abstraction abstraction.").unwrap();
    let usage = v.word_usage("abstraction").unwrap();
    assert_eq!(usage[0].count, 2);
    let indexed_after_edit = v.index_tokens(&note.id).unwrap();
    assert_eq!(indexed_after_edit.len(), 3);

    // Rebuild produces identical token rows from the documents.
    v.rebuild_index().unwrap();
    let rebuilt = v.index_tokens(&note.id).unwrap();
    assert_eq!(indexed_after_edit, rebuilt);
    assert_eq!(v.word_usage("abstraction").unwrap()[0].count, 2);
    // Reopening the vault also keeps everything.
    drop(v);
    let mut v = tv.open();
    assert_eq!(v.index_tokens(&note.id).unwrap(), rebuilt);
}

#[test]
fn inline_marks_apply_parse_and_roundtrip() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Marks", "Make this bright and red.");
    let view = v.read_note(&note.id).unwrap();
    let block_id = view.blocks[0].id.clone();
    let text = view.blocks[0].text.clone();
    let this_start = text.find("this").unwrap();
    let this_end = this_start + "this".len();
    let marked = v
        .mark_block(&note.id, &block_id, this_start, this_end, MarkKind::Highlight, Some("amber"))
        .unwrap();
    assert_eq!(marked.text, "Make ==amber:this== bright and red.");
    let marks = v.marks(&note.id).unwrap();
    assert_eq!(marks.len(), 1);
    assert_eq!(marks[0].marks.len(), 1);
    let span = &marks[0].marks[0];
    assert_eq!(span.kind, MarkKind::Highlight);
    assert_eq!(span.color.as_deref(), Some("amber"));
    assert_eq!(span.text, "this");
    assert_eq!(&marked.text[span.start..span.end], "this");
    assert_eq!(&marked.text[span.raw_start..span.raw_end], "==amber:this==");
    assert_projection_matches(&v, &note.id);

    // Link range.
    let bright_start = marked.text.find("bright").unwrap();
    let linked = v
        .mark_link(&note.id, &block_id, bright_start, bright_start + "bright".len(), "https://x.test")
        .unwrap();
    assert_eq!(linked.text, "Make ==amber:this== [bright](https://x.test) and red.");
    let marks = v.marks(&note.id).unwrap();
    let kinds: Vec<MarkKind> = marks[0].marks.iter().map(|m| m.kind).collect();
    assert_eq!(kinds, vec![MarkKind::Highlight, MarkKind::Link]);
    assert_eq!(marks[0].marks[1].target.as_deref(), Some("https://x.test"));
    assert_projection_matches(&v, &note.id);

    // Colour mark + nested bold/highlight typed directly into a block.
    let red_start = linked.text.find("red").unwrap();
    let coloured = v
        .mark_block(&note.id, &block_id, red_start, red_start + 3, MarkKind::Color, Some("red"))
        .unwrap();
    assert_eq!(
        coloured.text,
        "Make ==amber:this== [bright](https://x.test) and {red:red}."
    );
    let nested = v
        .branch_block(&note.id, &block_id, "**bold ==hl==** and *it* and `code`")
        .unwrap();
    let nested_marks = v.marks(&note.id).unwrap();
    let child_marks = nested_marks
        .iter()
        .find(|m| m.block_id == nested.id)
        .unwrap();
    assert!(child_marks
        .marks
        .iter()
        .any(|m| m.kind == MarkKind::Bold && m.text == "bold hl"));
    assert!(child_marks
        .marks
        .iter()
        .any(|m| m.kind == MarkKind::Highlight && m.text == "hl"));
    assert!(child_marks.marks.iter().any(|m| m.kind == MarkKind::Italic));
    assert!(child_marks.marks.iter().any(|m| m.kind == MarkKind::Code));

    // Strikethrough + underline parse from text and apply through mark_block.
    let styled = v
        .branch_block(&note.id, &block_id, "~~gone~~ and <u>kept</u> and plain")
        .unwrap();
    let styled_marks = v.marks(&note.id).unwrap();
    let sm = styled_marks.iter().find(|m| m.block_id == styled.id).unwrap();
    assert!(sm.marks.iter().any(|m| m.kind == MarkKind::Strikethrough && m.text == "gone"));
    assert!(sm.marks.iter().any(|m| m.kind == MarkKind::Underline && m.text == "kept"));
    let plain_start = styled.text.find("plain").unwrap();
    let struck = v
        .mark_block(&note.id, &styled.id, plain_start, plain_start + "plain".len(), MarkKind::Strikethrough, None)
        .unwrap();
    assert_eq!(struck.text, "~~gone~~ and <u>kept</u> and ~~plain~~");
    let underlined = v
        .branch_block(&note.id, &block_id, "underline me")
        .unwrap();
    let under = v
        .mark_block(&note.id, &underlined.id, 0, "underline".len(), MarkKind::Underline, None)
        .unwrap();
    assert_eq!(under.text, "<u>underline</u> me");
    assert_projection_matches(&v, &note.id);

    // Unmark strips syntax back to plain text.
    let plain = v.unmark_block(&note.id, &block_id).unwrap();
    assert_eq!(plain.text, "Make this bright and red.");
    assert_eq!(strip_marks(&coloured.text), "Make this bright and red.");
    assert!(parse_marks(&coloured.text).iter().any(|m| m.kind == MarkKind::Color));

    // Validation errors.
    assert!(v
        .mark_block(&note.id, &block_id, 0, 4, MarkKind::Color, Some("chartreuse"))
        .is_err());
    assert!(v
        .mark_block(&note.id, &block_id, 5, 2, MarkKind::Bold, None)
        .is_err());
    // Round-trip re-import of a marked note is a no-op.
    let doc = v.load_doc(&note.id).unwrap();
    let rendered = render_note(&doc).unwrap();
    let outcome = v.import_markdown(Some(&note.path), &rendered).unwrap();
    assert_eq!(outcome.status, ImportStatus::Noop);
}

#[test]
fn embeds_transclude_live_and_are_tracked() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let alpha = new_note(
        &mut v,
        "Alpha",
        "# Alpha\n\nQuantum entanglement is spooky.\n\nSecond block.",
    );
    let alpha_view = v.read_note(&alpha.id).unwrap();
    let target_block = alpha_view.blocks[1].id.clone();
    assert_eq!(alpha_view.blocks[1].text, "Quantum entanglement is spooky.");

    let beta = new_note(
        &mut v,
        "Beta",
        &format!("Intro.\n\n![[Alpha#^{target_block}]]\n\nOutro."),
    );
    let beta_view = v.read_note(&beta.id).unwrap();
    assert_eq!(beta_view.embeds.len(), 1);
    let embed = &beta_view.embeds[0];
    let host_block_id = beta_view.blocks[1].id.clone();
    assert_eq!(embed.host_block_id, host_block_id);
    assert_eq!(embed.status, ReferenceStatus::Resolved);
    assert_eq!(embed.source_note_id.as_deref(), Some(alpha.id.as_str()));
    assert_eq!(embed.content, "Quantum entanglement is spooky.");
    assert_eq!(embed.blocks.len(), 1);
    assert_eq!(embed.blocks[0].block_id, target_block);
    assert!(embed
        .tokens
        .iter()
        .any(|t| t.kind == TokenKind::Word && t.text == "entanglement"));
    assert_eq!(embed.raw, format!("![[Alpha#^{target_block}]]"));

    // Typed graph edge: transclude (block embed).
    let graph = v.graph().unwrap();
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == beta.id && e.to == alpha.id && e.kind == "transclude"));
    let backlinks = v.backlinks(&alpha.id).unwrap();
    let bl = backlinks
        .iter()
        .find(|b| b.from_id == beta.id && b.kind == "transclude")
        .expect("block transclusion backlink");
    assert_eq!(bl.anchor, Some(Anchor::Block(target_block.clone())));

    // Search includes transcluded content in the embedding note.
    let hits = v.search("entanglement", 10).unwrap();
    assert!(hits.iter().any(|h| h.note_id == alpha.id));
    assert!(hits.iter().any(|h| h.note_id == beta.id));
    let hits = v.search("spooky", 10).unwrap();
    assert!(hits.iter().any(|h| h.note_id == beta.id));

    // Tokens for Beta include the embedded tokens, flagged embedded.
    let beta_indexed = v.index_tokens(&beta.id).unwrap();
    assert!(beta_indexed
        .iter()
        .any(|t| t.embedded && t.norm == "quantum" && t.block_id == host_block_id));
    let usage = v.word_usage("quantum").unwrap();
    assert!(usage.iter().any(|u| u.note_id == beta.id && u.embedded));
    assert!(usage.iter().any(|u| u.note_id == alpha.id && !u.embedded));

    // Editing the source updates every embed live (content, search, tokens).
    v.edit_block(&alpha.id, &target_block, "Classical mechanics replaced it.")
        .unwrap();
    let beta_view = v.read_note(&beta.id).unwrap();
    assert_eq!(beta_view.embeds[0].content, "Classical mechanics replaced it.");
    assert!(v.search("entanglement", 10).unwrap().is_empty());
    let hits = v.search("mechanics", 10).unwrap();
    assert!(hits.iter().any(|h| h.note_id == alpha.id));
    assert!(hits.iter().any(|h| h.note_id == beta.id));
    assert!(!v
        .index_tokens(&beta.id)
        .unwrap()
        .iter()
        .any(|t| t.embedded && t.norm == "quantum"));
    assert!(v
        .index_tokens(&beta.id)
        .unwrap()
        .iter()
        .any(|t| t.embedded && t.norm == "mechanics"));
    assert!(v.word_usage("quantum").unwrap().is_empty());

    // add_embed canonicalises and round-trips.
    let gamma = new_note(&mut v, "Gamma", "Gamma intro.");
    let embed_block = v
        .add_embed(&gamma.id, 1, &format!("Alpha#^{target_block}"))
        .unwrap();
    assert_eq!(embed_block.text, format!("![[Alpha#^{target_block}]]"));
    let gamma_view = v.read_note(&gamma.id).unwrap();
    assert_eq!(gamma_view.embeds.len(), 1);
    assert_eq!(gamma_view.embeds[0].content, "Classical mechanics replaced it.");
    assert_projection_matches(&v, &gamma.id);
    let doc = v.load_doc(&gamma.id).unwrap();
    let rendered = render_note(&doc).unwrap();
    assert_eq!(
        v.import_markdown(Some(&gamma.path), &rendered)
            .unwrap()
            .status,
        ImportStatus::Noop
    );
    assert!(v.add_embed(&gamma.id, 0, "Missing#^blk_nope").is_err());

    // Reverse lookup: who embeds Alpha / the block.
    let embedders = v.embedders(&alpha.id).unwrap();
    let from_ids: Vec<&str> = embedders.iter().map(|e| e.from_id.as_str()).collect();
    assert!(from_ids.contains(&beta.id.as_str()));
    assert!(from_ids.contains(&gamma.id.as_str()));
    let block_embedders = v.embedders_of_block(&target_block).unwrap();
    assert!(block_embedders.iter().any(|e| e.from_id == beta.id));
    assert!(block_embedders.iter().any(|e| e.from_id == gamma.id));

    // Whole-note embed → edge kind `embed`, content is the whole note.
    let delta = new_note(&mut v, "Delta", "![[Alpha]]");
    let delta_view = v.read_note(&delta.id).unwrap();
    assert_eq!(delta_view.embeds.len(), 1);
    assert_eq!(
        delta_view.embeds[0].content,
        "# Alpha\n\nClassical mechanics replaced it.\n\nSecond block."
    );
    let graph = v.graph().unwrap();
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == delta.id && e.to == alpha.id && e.kind == "embed"));

    // Unresolved embeds report status and stay empty.
    let missing = new_note(&mut v, "Missing embed", "![[Alpha#^blk_nope]]");
    let missing_view = v.read_note(&missing.id).unwrap();
    assert_eq!(missing_view.embeds.len(), 1);
    assert_eq!(missing_view.embeds[0].status, ReferenceStatus::BlockNotFound);
    assert!(missing_view.embeds[0].content.is_empty());

    // Deleting the source clears the live content and search hit.
    v.delete_note(&alpha.id).unwrap();
    let beta_view = v.read_note(&beta.id).unwrap();
    assert_eq!(beta_view.embeds[0].status, ReferenceStatus::NoteNotFound);
    assert!(beta_view.embeds[0].content.is_empty());
    let hits = v.search("mechanics", 10).unwrap();
    assert!(!hits.iter().any(|h| h.note_id == beta.id));
}

#[test]
fn heading_embeds_nested_embeds_and_cycles() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let a = new_note(&mut v, "Note A", "# Section\n\nA one.\n\nA two.\n\n# Other\n\nA three.");
    let a_view = v.read_note(&a.id).unwrap();
    let a_one = a_view.blocks[1].id.clone();
    assert_eq!(a_view.blocks[1].text, "A one.");

    // Heading anchor embeds the heading and its section body.
    let b = new_note(&mut v, "Note B", "![[Note A#Section]]");
    let b_view = v.read_note(&b.id).unwrap();
    assert_eq!(b_view.embeds.len(), 1);
    assert_eq!(b_view.embeds[0].status, ReferenceStatus::Resolved);
    assert_eq!(b_view.embeds[0].content, "# Section\n\nA one.\n\nA two.");
    assert_eq!(b_view.embeds[0].blocks.len(), 3);
    let graph = v.graph().unwrap();
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == b.id && e.to == a.id && e.kind == "embed"));

    // Nested transclusion: C embeds B, which embeds A's block.
    let b2 = new_note(&mut v, "Note B2", &format!("![[Note A#^{a_one}]]"));
    let c = new_note(&mut v, "Note C", "![[Note B2]]");
    let c_view = v.read_note(&c.id).unwrap();
    assert_eq!(c_view.embeds.len(), 1);
    let top = &c_view.embeds[0];
    assert_eq!(top.status, ReferenceStatus::Resolved);
    assert_eq!(top.blocks.len(), 1);
    assert_eq!(top.blocks[0].text, format!("![[Note A#^{a_one}]]"));
    assert_eq!(top.children.len(), 1);
    assert_eq!(top.children[0].content, "A one.");
    assert!(top.tokens.iter().any(|t| t.text == "one"));
    // Search finds all three notes for words from the leaf block.
    for note_id in [&a.id, &b2.id, &c.id] {
        let hits = v.search("one", 10).unwrap();
        assert!(
            hits.iter().any(|h| h.note_id == *note_id),
            "search should find {note_id}"
        );
    }

    // Cycle: X embeds Y, Y embeds X.
    let x = new_note(&mut v, "Cycle X", "placeholder");
    let y = new_note(&mut v, "Cycle Y", "![[Cycle X]]");
    v.set_body(&x.id, "![[Cycle Y]]").unwrap();
    let y_view = v.read_note(&y.id).unwrap();
    assert_eq!(y_view.embeds.len(), 1);
    let first = &y_view.embeds[0];
    assert_eq!(first.status, ReferenceStatus::Resolved);
    assert!(!first.cycle);
    assert_eq!(first.children.len(), 1);
    let second = &first.children[0];
    assert_eq!(second.children.len(), 1);
    assert!(second.children[0].cycle, "nested back-edge is flagged as a cycle");
    assert!(second.children[0].blocks.is_empty());
    // Search expansion terminates and still indexes the reachable text.
    let hits = v.search("Cycle", 10).unwrap();
    assert!(hits.iter().any(|h| h.note_id == y.id));
}

#[test]
fn shared_resolver_handles_heading_and_block_anchors() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let alpha = new_note(&mut v, "Alpha", "# Top\n\nFirst block.\n\nSecond block.");
    let view = v.read_note(&alpha.id).unwrap();
    let heading_id = view.blocks[0].id.clone();
    let block_id = view.blocks[1].id.clone();
    let beta = new_note(
        &mut v,
        "Beta",
        &format!(
            "Links: [[Alpha#Top]], [[Alpha#^{block_id}|the block]], [[#Local]].\n\n# Local"
        ),
    );

    // Heading anchor link.
    let r = v.resolve_reference(&beta.id, "Alpha#Top").unwrap();
    assert_eq!(r.status, ReferenceStatus::Resolved);
    assert_eq!(r.note_id.as_deref(), Some(alpha.id.as_str()));
    assert_eq!(r.block_id.as_deref(), Some(heading_id.as_str()));
    assert_eq!(r.block_ids[0], heading_id);
    assert_eq!(r.block_ids.len(), 3, "heading section includes following blocks");

    // Block anchor link, full syntax with label.
    let r = v
        .resolve_reference(&beta.id, &format!("[[Alpha#^{block_id}|the block]]"))
        .unwrap();
    assert_eq!(r.status, ReferenceStatus::Resolved);
    assert_eq!(r.block_id.as_deref(), Some(block_id.as_str()));
    assert_eq!(r.block_ids, vec![block_id.clone()]);
    assert_eq!(r.reference.label.as_deref(), Some("the block"));

    // Self anchor resolves in the host note.
    let beta_view = v.read_note(&beta.id).unwrap();
    let local_heading_id = beta_view.blocks[1].id.clone();
    assert_eq!(beta_view.blocks[1].text, "# Local");
    let r = v.resolve_reference(&beta.id, "#Local").unwrap();
    assert_eq!(r.status, ReferenceStatus::Resolved);
    assert_eq!(r.note_id.as_deref(), Some(beta.id.as_str()));
    assert_eq!(r.block_id.as_deref(), Some(local_heading_id.as_str()));

    // Block-only reference (`![[blk_...]]` / `[[blk_...]]`).
    let r = v.resolve_reference(&beta.id, &block_id).unwrap();
    assert_eq!(r.status, ReferenceStatus::Resolved);
    assert_eq!(r.note_id.as_deref(), Some(alpha.id.as_str()));
    assert_eq!(r.block_id.as_deref(), Some(block_id.as_str()));

    // Missing targets report precise statuses.
    assert_eq!(
        v.resolve_reference(&beta.id, "Ghost").unwrap().status,
        ReferenceStatus::NoteNotFound
    );
    assert_eq!(
        v.resolve_reference(&beta.id, "Alpha#Nope").unwrap().status,
        ReferenceStatus::HeadingNotFound
    );
    assert_eq!(
        v.resolve_reference(&beta.id, "Alpha#^blk_missing").unwrap().status,
        ReferenceStatus::BlockNotFound
    );
    assert!(v.resolve_reference(&beta.id, "").is_err());

    // Links in the graph carry anchors, and resolve to the note.
    let outgoing = v.links(&beta.id).unwrap();
    let heading_link = outgoing
        .iter()
        .find(|l| l.anchor == Some(Anchor::Heading("Top".into())))
        .expect("heading link indexed");
    assert_eq!(heading_link.to_id.as_deref(), Some(alpha.id.as_str()));
    assert_eq!(heading_link.kind, "link");
    let block_link = outgoing
        .iter()
        .find(|l| l.anchor == Some(Anchor::Block(block_id.clone())))
        .expect("block link indexed");
    assert_eq!(block_link.to_id.as_deref(), Some(alpha.id.as_str()));
}

#[test]
fn markdown_roundtrip_with_branches_marks_embeds_and_external_edits() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let source = new_note(&mut v, "Source", "# Heading\n\nSource block to embed.");
    let source_view = v.read_note(&source.id).unwrap();
    let source_block = source_view.blocks[1].id.clone();

    let target_body = format!(
        "# Root thought\n\n  > child with **bold**, ==amber:hl== and {{red:colour}}\n\n    ? grandchild see [[Source#Heading]] and [[Source#^{source_block}]]\n\n![[Source#^{source_block}]]\n\n\\? escaped plain root\n"
    );
    let target = new_note(&mut v, "Target", &target_body);
    assert_projection_matches(&v, &target.id);
    let doc = v.load_doc(&target.id).unwrap();
    let rendered = render_note(&doc).unwrap();
    assert!(rendered.contains(&target_body));
    assert_eq!(
        v.import_markdown(Some(&target.path), &rendered)
            .unwrap()
            .status,
        ImportStatus::Noop
    );
    let view = v.read_note(&target.id).unwrap();
    let ids_before: Vec<String> = view.blocks.iter().map(|b| b.id.clone()).collect();
    assert_eq!(view.embeds.len(), 1);
    assert_eq!(view.embeds[0].content, "Source block to embed.");

    // External edit of the source file updates the embed live.
    let source_disk = tv.root.join(&source.path);
    let source_md = fs::read_to_string(&source_disk).unwrap();
    let edited_source = source_md.replace("Source block to embed.", "Edited source block.");
    fs::write(&source_disk, edited_source).unwrap();
    let events = v.rescan().unwrap();
    assert!(events
        .iter()
        .any(|e| matches!(e, aswattha_core::SyncEvent::Updated { note_id, .. } if note_id == &source.id)));
    let view = v.read_note(&target.id).unwrap();
    assert_eq!(view.embeds[0].content, "Edited source block.");

    // External edit of the target file: block ids survive and tree depth is
    // re-derived from the outline.
    let target_disk = tv.root.join(&target.path);
    let target_md = fs::read_to_string(&target_disk).unwrap();
    let edited_target = target_md
        .replace("child with **bold**", "child with **bold** edited")
        .replace("escaped plain root", "escaped plain root edited");
    fs::write(&target_disk, edited_target).unwrap();
    let events = v.rescan().unwrap();
    assert!(events
        .iter()
        .any(|e| matches!(e, aswattha_core::SyncEvent::Updated { note_id, .. } if note_id == &target.id)));
    let view = v.read_note(&target.id).unwrap();
    let ids_after: Vec<String> = view.blocks.iter().map(|b| b.id.clone()).collect();
    assert_eq!(ids_before, ids_after, "block ids preserved across external edit");
    assert!(view.blocks[1].text.contains("edited"));
    assert_eq!(view.blocks[1].kind, BlockKind::Branch);
    assert_eq!(view.blocks[1].parent.as_deref(), Some(view.blocks[0].id.as_str()));
    assert_eq!(view.blocks[2].depth, 2);
    assert_eq!(view.blocks[2].kind, BlockKind::Question);
    assert_eq!(view.blocks[2].parent.as_deref(), Some(view.blocks[1].id.as_str()));
    assert_eq!(view.blocks[4].text, "? escaped plain root edited");
    assert_eq!(view.blocks[4].kind, BlockKind::Plain);
    assert_projection_matches(&v, &target.id);
    // The embed still resolves live after the external edit.
    assert_eq!(view.embeds[0].content, "Edited source block.");
}

#[test]
fn link_suggestions_cover_notes_headings_and_blocks() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let alpha = new_note(
        &mut v,
        "Alpha Note",
        "# Section One\n\nFirst block.\n\n# Section Two\n\nSecond block.",
    );
    let _beta = new_note(&mut v, "Beta", "Beta body.");

    let notes = v.suggest_links("Al", 10).unwrap();
    assert_eq!(notes[0].kind, "note");
    assert_eq!(notes[0].target, "Alpha Note");
    assert_eq!(notes[0].note_id, alpha.id);
    let none = v.suggest_links("zzz", 10).unwrap();
    assert!(none.is_empty());

    let headings = v.suggest_links("Alpha#Sec", 10).unwrap();
    assert_eq!(headings.len(), 2);
    assert!(headings.iter().all(|s| s.kind == "heading"));
    assert_eq!(headings[0].target, "Alpha Note#Section One");
    assert!(headings[0].block_id.is_some());

    // Partial note name also completes anchors.
    let partial = v.suggest_links("Al#Sec", 10).unwrap();
    assert_eq!(partial.len(), 2);
    assert_eq!(partial[0].target, "Alpha Note#Section One");

    let blocks = v.suggest_links("Alpha#^", 10).unwrap();
    assert_eq!(blocks.len(), 4);
    assert!(blocks.iter().all(|s| s.kind == "block"));
    assert!(blocks[0].target.starts_with("Alpha Note#^blk_"));
    assert!(!blocks[0].preview.is_empty());
    let prefix = &blocks[0].target["Alpha Note#^".len()..];
    let narrowed = v.suggest_links(&format!("Alpha#^{}", &prefix[..8]), 10).unwrap();
    assert!(narrowed.iter().any(|s| s.target == blocks[0].target));

    let after_hash = v.suggest_links("Alpha#", 10).unwrap();
    assert!(after_hash.iter().any(|s| s.kind == "heading"));
    assert!(after_hash.iter().any(|s| s.kind == "block"));

    let embed = v.suggest_links("!Beta", 10).unwrap();
    assert_eq!(embed[0].target, "Beta");
}

#[test]
fn sigil_kinds_escapes_and_branch_spans() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let body = "? question\n! claim\n= definition\n+ evidence\n/ contrast\n~ fleeting\n\\ aside\n2. step two\n# Heading\n\n\\? escaped question\n\n\\# escaped heading\n";
    let note = new_note(&mut v, "Sigils", body);
    let view = v.read_note(&note.id).unwrap();
    let kinds: Vec<(BlockKind, &str)> = view
        .blocks
        .iter()
        .map(|b| (b.kind, b.text.as_str()))
        .collect();
    assert_eq!(
        kinds,
        vec![
            (BlockKind::Question, "question"),
            (BlockKind::Claim, "claim"),
            (BlockKind::Definition, "definition"),
            (BlockKind::Evidence, "evidence"),
            (BlockKind::Contrast, "contrast"),
            (BlockKind::Fleeting, "fleeting"),
            (BlockKind::Aside, "aside"),
            (BlockKind::Step, "step two"),
            (BlockKind::Heading, "# Heading"),
            (BlockKind::Plain, "? escaped question"),
            (BlockKind::Plain, "# escaped heading"),
        ]
    );
    assert_eq!(view.blocks[7].step, Some(2));
    assert_eq!(view.blocks[8].depth, 0);
    assert_projection_matches(&v, &note.id);
    let doc = v.load_doc(&note.id).unwrap();
    let rendered = render_note(&doc).unwrap();
    assert!(rendered.contains("2. step two"));
    assert!(rendered.contains("\\? escaped question"));
    assert!(rendered.contains("\\# escaped heading"));
    assert_eq!(
        v.import_markdown(Some(&note.path), &rendered).unwrap().status,
        ImportStatus::Noop
    );

    // set_kind switches the sigil without touching the text; branch kinds
    // need a parent and Heading is derived from text.
    let block_id = view.blocks[0].id.clone();
    let changed = v.set_kind(&note.id, &block_id, BlockKind::Fleeting).unwrap();
    assert_eq!(changed.kind, BlockKind::Fleeting);
    assert_eq!(changed.text, "question");
    assert_projection_matches(&v, &note.id);
    assert!(v.set_kind(&note.id, &block_id, BlockKind::Branch).is_err());
    assert!(v.set_kind(&note.id, &block_id, BlockKind::Heading).is_err());
    assert!(v.set_kind(&note.id, &block_id, BlockKind::Step).unwrap().step == Some(1));
    let back = v.set_kind(&note.id, &block_id, BlockKind::Question).unwrap();
    assert_eq!(back.kind, BlockKind::Question);
    assert_eq!(back.step, None);

    // Branch from a grain/shoot span inside the parent block.
    let parent = new_note(
        &mut v,
        "Span parent",
        "abstraction is the way of removing unnecessary details",
    );
    let parent_view = v.read_note(&parent.id).unwrap();
    let parent_block = parent_view.blocks[0].id.clone();
    let text = parent_view.blocks[0].text.clone();
    let word_start = text.find("abstraction").unwrap();
    let word_end = word_start + "abstraction".len();
    let grain = v
        .branch_span(&parent.id, &parent_block, word_start, word_end, BranchTier::Grain, "a grain branch")
        .unwrap();
    assert_eq!(grain.kind, BlockKind::BranchSpan);
    assert_eq!(grain.parent.as_deref(), Some(parent_block.as_str()));
    assert_eq!(grain.depth, 1);
    let anchor = grain.branch_of.as_ref().unwrap();
    assert_eq!(anchor.block_id, parent_block);
    assert_eq!(anchor.tier, BranchTier::Grain);
    assert!(anchor.span_id.as_deref().unwrap().starts_with("spn_"));
    assert_eq!((anchor.start, anchor.end), (Some(word_start), Some(word_end)));
    let rendered = render_note(&v.load_doc(&parent.id).unwrap()).unwrap();
    assert!(rendered.contains("  >> a grain branch"));
    assert_projection_matches(&v, &parent.id);
    assert_eq!(
        v.import_markdown(Some(&parent.path), &rendered).unwrap().status,
        ImportStatus::Noop
    );
    // Branch edge recorded parent → child.
    let parent_view = v.read_note(&parent.id).unwrap();
    assert!(parent_view
        .edges
        .iter()
        .any(|e| e.kind == EdgeKind::Branch && e.from == parent_block && e.to == grain.id));

    let phrase_start = text.find("removing").unwrap();
    let phrase_end = phrase_start + "removing unnecessary".len();
    let shoot = v
        .branch_span(&parent.id, &parent_block, phrase_start, phrase_end, BranchTier::Shoot, "a shoot branch")
        .unwrap();
    assert_eq!(shoot.branch_of.as_ref().unwrap().tier, BranchTier::Shoot);
    assert_projection_matches(&v, &parent.id);

    // Outdenting a branch-span to root converts it to a plain block so the
    // sigil cannot re-attach it to the previous block on re-import.
    let rooted = v.outdent_block(&parent.id, &grain.id).unwrap();
    assert_eq!(rooted.parent, None);
    assert_eq!(rooted.kind, BlockKind::Plain);
    assert_eq!(rooted.branch_of, None);
    assert_projection_matches(&v, &parent.id);
    let rendered = render_note(&v.load_doc(&parent.id).unwrap()).unwrap();
    assert!(!rendered.contains(">> a grain branch"));
    assert_eq!(
        v.import_markdown(Some(&parent.path), &rendered).unwrap().status,
        ImportStatus::Noop
    );

    // Validation errors.
    assert!(v
        .branch_span(&parent.id, &parent_block, 0, 4, BranchTier::Block, "nope")
        .is_err());
    assert!(v
        .branch_span(&parent.id, &parent_block, 5, 2, BranchTier::Grain, "nope")
        .is_err());
    assert!(v
        .branch_span(&parent.id, &parent_block, 0, text.len() + 5, BranchTier::Grain, "nope")
        .is_err());
}
