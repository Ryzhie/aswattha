//! End-to-end CLI tests for the thought-stream commands: tree, branch,
//! marks, tokens, fold, embeds, anchors, and link suggestions.

use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output};

use serde_json::Value;
use tempfile::TempDir;

struct Runner {
    _dir: TempDir,
    root: PathBuf,
    state: PathBuf,
}

impl Runner {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let state = dir.path().join("state");
        fs::create_dir_all(&root).unwrap();
        Runner {
            _dir: dir,
            root,
            state,
        }
    }

    fn raw(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_aswattha"))
            .args(args)
            .current_dir(&self.root)
            .env("ASWATTHA_STATE_DIR", &self.state)
            .env_remove("ASWATTHA_VAULT")
            .output()
            .unwrap()
    }

    fn run(&self, args: &[&str]) -> String {
        let out = self.raw(args);
        assert!(
            out.status.success(),
            "command {:?} failed:\nstdout: {}\nstderr: {}",
            args,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    fn run_json(&self, args: &[&str]) -> Value {
        let out = self.run(args);
        serde_json::from_str(&out)
            .unwrap_or_else(|e| panic!("invalid JSON from {args:?}: {e}\n{out}"))
    }

    fn init(&self) {
        self.run(&["init", "--name", "cli-test"]);
    }
}

#[test]
fn tree_branch_fold_and_sentences_commands() {
    let r = Runner::new();
    r.init();
    let body = "Abstraction removes details. Then it branches.\n\n  > this is something that i am thinking\n\n    ~ oh this is better";
    r.run(&["new", "Thought stream", "--body", body]);
    let raw = r.run(&["show", "Thought stream", "--raw"]);
    assert!(raw.contains("  > this is something that i am thinking"));
    assert!(raw.contains("    ~ oh this is better"));

    let tree = r.run_json(&["--json", "tree", "Thought stream"]);
    assert_eq!(tree["roots"].as_array().unwrap().len(), 1);
    let root_id = tree["roots"][0]["block"]["id"].as_str().unwrap().to_string();
    assert_eq!(tree["roots"][0]["block"]["kind"], "plain");
    let child = &tree["roots"][0]["children"][0];
    let child_id = child["block"]["id"].as_str().unwrap().to_string();
    assert_eq!(child["block"]["kind"], "branch");
    assert_eq!(child["block"]["depth"], 1);
    assert_eq!(child["block"]["parent"], root_id.as_str());
    assert_eq!(child["block"]["branch_of"]["block_id"], root_id.as_str());
    assert_eq!(child["block"]["branch_of"]["tier"], "block");
    assert_eq!(child["children"][0]["block"]["kind"], "fleeting");
    assert_eq!(child["children"][0]["block"]["depth"], 2);

    let text_tree = r.run(&["tree", "Thought stream"]);
    assert!(text_tree.contains(&child_id));
    assert!(text_tree.contains("> ["));
    assert!(text_tree.contains("~ ["));

    // Branch under the child.
    let branched = r.run_json(&[
        "--json",
        "branch",
        "Thought stream",
        &child_id,
        "a deeper thought",
    ]);
    let branched_id = branched["id"].as_str().unwrap().to_string();
    assert_eq!(branched["parent"], child_id.as_str());
    assert_eq!(branched["depth"], 2);
    assert_eq!(branched["kind"], "branch");
    let raw = r.run(&["show", "Thought stream", "--raw"]);
    assert!(raw.contains("    > a deeper thought"));

    // Fold is view state: the raw Markdown does not change.
    r.run(&["fold", "Thought stream", &child_id]);
    let folded = r.run_json(&["--json", "tree", "Thought stream"]);
    assert_eq!(folded["roots"][0]["children"][0]["folded"], true);
    let text = r.run(&["tree", "Thought stream"]);
    assert!(text.contains("folded"));
    let raw_after_fold = r.run(&["show", "Thought stream", "--raw"]);
    assert_eq!(raw, raw_after_fold);
    let text_all = r.run(&["tree", "Thought stream", "--all"]);
    assert!(text_all.contains(&branched_id));
    r.run(&["fold", "Thought stream", &child_id, "--unfold"]);

    // Indent / outdent: outdenting a grandchild makes it a child of the
    // root (sibling of its former parent); indenting puts it back.
    let outdented = r.run_json(&["--json", "outdent", "Thought stream", &branched_id]);
    assert_eq!(outdented["parent"], root_id.as_str());
    assert_eq!(outdented["depth"], 1);
    let indented = r.run_json(&["--json", "indent", "Thought stream", &branched_id]);
    assert_eq!(indented["parent"], child_id.as_str());
    assert_eq!(indented["depth"], 2);

    // Split sentences into sentence blocks.
    let split = r.run_json(&["--json", "split-sentences", "Thought stream", &root_id]);
    let blocks = split.as_array().unwrap();
    assert_eq!(blocks.len(), 2);
    assert_eq!(blocks[0]["id"], root_id.as_str());
    assert_eq!(blocks[0]["text"], "Abstraction removes details.");
    assert_eq!(blocks[0]["kind"], "plain");
    assert_eq!(blocks[1]["text"], "Then it branches.");
    assert_eq!(blocks[1]["kind"], "plain");
    assert!(blocks[1]["parent"].is_null());
    let second_id = blocks[1]["id"].as_str().unwrap().to_string();
    assert!(!second_id.is_empty());

    // Splitting a child keeps its parent for the new sentence siblings.
    let two = r.run_json(&[
        "--json",
        "branch",
        "Thought stream",
        &root_id,
        "First sentence. Second sentence.",
    ]);
    let two_id = two["id"].as_str().unwrap().to_string();
    let split_child = r.run_json(&["--json", "split-sentences", "Thought stream", &two_id]);
    let parts = split_child.as_array().unwrap();
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[1]["parent"], root_id.as_str());
    assert_eq!(parts[1]["depth"], 1);
    assert_eq!(parts[1]["kind"], "branch");
}

#[test]
fn kind_and_branch_span_commands() {
    let r = Runner::new();
    r.init();
    r.run(&[
        "new",
        "Kinds",
        "--body",
        "abstraction is the way of removing unnecessary details",
    ]);
    let view = r.run_json(&["--json", "show", "Kinds"]);
    let block_id = view["blocks"][0]["id"].as_str().unwrap().to_string();
    let text = view["blocks"][0]["text"].as_str().unwrap().to_string();

    // Branch from a grain span inside the parent block.
    let start = text.find("abstraction").unwrap();
    let end = start + "abstraction".len();
    let grain = r.run_json(&[
        "--json",
        "branch-span",
        "Kinds",
        &block_id,
        &start.to_string(),
        &end.to_string(),
        "grain",
        "word-level branch",
    ]);
    let grain_id = grain["id"].as_str().unwrap().to_string();
    assert_eq!(grain["kind"], "branch_span");
    assert_eq!(grain["parent"], block_id.as_str());
    assert_eq!(grain["depth"], 1);
    assert_eq!(grain["branch_of"]["block_id"], block_id.as_str());
    assert_eq!(grain["branch_of"]["tier"], "grain");
    assert_eq!(grain["branch_of"]["start"], start);
    assert_eq!(grain["branch_of"]["end"], end);
    assert!(grain["branch_of"]["span_id"]
        .as_str()
        .unwrap()
        .starts_with("spn_"));
    let raw = r.run(&["show", "Kinds", "--raw"]);
    assert!(raw.contains("  >> word-level branch"));

    // Branch edge recorded on the note view (block -> branch).
    let view = r.run_json(&["--json", "show", "Kinds"]);
    assert!(view["edges"].as_array().unwrap().iter().any(|e| {
        e["from"] == block_id.as_str() && e["to"] == grain_id.as_str() && e["type"] == "branch"
    }));

    // The kind command switches sigils without changing text.
    let changed = r.run_json(&["--json", "kind", "Kinds", &block_id, "question"]);
    assert_eq!(changed["kind"], "question");
    assert_eq!(changed["text"], text);
    let raw = r.run(&["show", "Kinds", "--raw"]);
    assert!(raw.contains("? abstraction is the way"));
    let tree = r.run(&["tree", "Kinds"]);
    assert!(tree.contains("? ["));
    let bad_kind = r.raw(&["kind", "Kinds", &block_id, "nonsense"]);
    assert!(!bad_kind.status.success());
    let bad_tier = r.raw(&[
        "branch-span",
        "Kinds",
        &block_id,
        "0",
        "4",
        "block",
        "nope",
    ]);
    assert!(!bad_tier.status.success());
}

#[test]
fn marks_tokens_and_word_commands() {
    let r = Runner::new();
    r.init();
    r.run(&[
        "new",
        "Marks",
        "--body",
        "Make this bright. Then more text!",
    ]);
    let view = r.run_json(&["--json", "show", "Marks"]);
    let block_id = view["blocks"][0]["id"].as_str().unwrap().to_string();

    let marked = r.run_json(&[
        "--json",
        "mark",
        "Marks",
        &block_id,
        "--find",
        "this",
        "--kind",
        "highlight",
        "--color",
        "amber",
    ]);
    assert_eq!(marked["text"], "Make ==amber:this== bright. Then more text!");

    let linked = r.run_json(&[
        "--json",
        "mark",
        "Marks",
        &block_id,
        "--find",
        "bright",
        "--kind",
        "link",
        "--target",
        "https://x.test",
    ]);
    assert_eq!(
        linked["text"],
        "Make ==amber:this== [bright](https://x.test). Then more text!"
    );

    let marks = r.run_json(&["--json", "marks", "Marks"]);
    let spans = marks[0]["marks"].as_array().unwrap();
    assert_eq!(spans.len(), 2);
    assert_eq!(spans[0]["kind"], "highlight");
    assert_eq!(spans[0]["color"], "amber");
    assert_eq!(spans[0]["text"], "this");
    assert_eq!(spans[1]["kind"], "link");
    assert_eq!(spans[1]["target"], "https://x.test");

    // Tokens and word usage.
    let tokens = r.run_json(&["--json", "tokens", "Marks", "--block", &block_id]);
    let arr = tokens["tokens"].as_array().unwrap();
    assert!(arr
        .iter()
        .any(|t| t["kind"] == "word" && t["text"] == "Make"));
    assert!(arr.iter().any(|t| t["kind"] == "link" && t["text"] == "bright"));
    let usage = r.run_json(&["--json", "word", "make"]);
    assert_eq!(usage[0]["count"], 1);
    assert_eq!(usage[0]["note_id"], view["id"].as_str().unwrap());

    // Unmark strips syntax.
    let plain = r.run_json(&["--json", "unmark", "Marks", &block_id]);
    assert_eq!(plain["text"], "Make this bright. Then more text!");

    // Colour mark via start/end byte offsets.
    let coloured = r.run_json(&[
        "--json",
        "mark",
        "Marks",
        &block_id,
        "--start",
        "5",
        "--end",
        "9",
        "--kind",
        "color",
        "--color",
        "red",
    ]);
    assert_eq!(coloured["text"], "Make {red:this} bright. Then more text!");

    // Split sentences and verify tokens update in the index.
    r.run(&["split-sentences", "Marks", &block_id]);
    let all = r.run_json(&["--json", "tokens", "Marks"]);
    assert_eq!(all.as_array().unwrap().len(), 2);
}

#[test]
fn embed_resolve_embedders_and_suggest_commands() {
    let r = Runner::new();
    r.init();
    r.run(&[
        "new",
        "Alpha",
        "--body",
        "# Alpha\n\nQuantum entanglement is spooky.\n\nSecond block.",
    ]);
    let alpha = r.run_json(&["--json", "show", "Alpha"]);
    let alpha_id = alpha["id"].as_str().unwrap().to_string();
    let target_block = alpha["blocks"][1]["id"].as_str().unwrap().to_string();

    r.run(&[
        "new",
        "Beta",
        "--body",
        "Intro.\n\n![[Alpha#^TARGET]]\n\nOutro.",
    ]);
    let beta = r.run_json(&["--json", "show", "Beta"]);
    let beta_id = beta["id"].as_str().unwrap().to_string();
    // Fix the placeholder target now that the real block id is known.
    r.run(&[
        "body",
        "Beta",
        "--text",
        &format!("Intro.\n\n![[Alpha#^{target_block}]]\n\nOutro."),
    ]);
    let embeds = r.run_json(&["--json", "embeds", "Beta"]);
    let embed = &embeds[0];
    assert_eq!(embed["status"], "resolved");
    assert_eq!(embed["content"], "Quantum entanglement is spooky.");
    assert_eq!(embed["source_note_id"], alpha_id.as_str());
    assert_eq!(embed["blocks"][0]["block_id"], target_block.as_str());

    let text = r.run(&["embeds", "Beta"]);
    assert!(text.contains("Quantum entanglement is spooky."));

    // Resolve heading and block anchors through the shared resolver.
    let resolved = r.run_json(&["--json", "resolve", "Beta", "Alpha#Alpha"]);
    assert_eq!(resolved["status"], "resolved");
    assert_eq!(resolved["note_id"], alpha_id.as_str());
    let resolved = r.run_json(&["--json", "resolve", "Beta", &format!("Alpha#^{target_block}")]);
    assert_eq!(resolved["status"], "resolved");
    assert_eq!(resolved["block_id"], target_block.as_str());
    let missing = r.run_json(&["--json", "resolve", "Beta", "Alpha#Nope"]);
    assert_eq!(missing["status"], "heading_not_found");

    // Embedders.
    let embedders = r.run_json(&["--json", "embedders", "Alpha"]);
    assert_eq!(embedders[0]["from_id"], beta_id.as_str());
    let block_embedders = r.run_json(&["--json", "embedders-of-block", &target_block]);
    assert_eq!(block_embedders[0]["from_id"], beta_id.as_str());

    // add embed via CLI.
    r.run(&["new", "Gamma", "--body", "Gamma intro."]);
    let embedded = r.run_json(&[
        "--json",
        "embed",
        "Gamma",
        &format!("Alpha#^{target_block}"),
        "--index",
        "1",
    ]);
    assert_eq!(embedded["text"], format!("![[Alpha#^{target_block}]]"));
    let gamma_embeds = r.run_json(&["--json", "embeds", "Gamma"]);
    assert_eq!(gamma_embeds[0]["content"], "Quantum entanglement is spooky.");

    // Graph edge kind is tracked.
    let graph = r.run_json(&["--json", "graph"]);
    assert!(graph["edges"].as_array().unwrap().iter().any(|e| {
        e["from"] == beta_id.as_str()
            && e["to"] == alpha_id.as_str()
            && e["kind"] == "transclude"
    }));

    // Search finds the embedding note through transcluded content.
    let hits = r.run_json(&["--json", "search", "entanglement"]);
    let ids: Vec<&str> = hits
        .as_array()
        .unwrap()
        .iter()
        .map(|h| h["note_id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&alpha_id.as_str()));
    assert!(ids.contains(&beta_id.as_str()));

    // Tokens include embedded rows.
    let indexed = r.run_json(&["--json", "tokens", "Beta", "--with-embeds"]);
    assert!(indexed
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["embedded"] == true && t["norm"] == "quantum"));

    // Link suggestions: notes, headings, blocks.
    let notes = r.run_json(&["--json", "link-suggest", "Al"]);
    assert_eq!(notes[0]["target"], "Alpha");
    let headings = r.run_json(&["--json", "link-suggest", "Alpha#Al"]);
    assert_eq!(headings[0]["kind"], "heading");
    assert_eq!(headings[0]["target"], "Alpha#Alpha");
    let blocks = r.run_json(&["--json", "link-suggest", "Alpha#^"]);
    assert!(blocks
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["target"] == format!("Alpha#^{target_block}")));
    let text = r.run(&["link-suggest", "Al"]);
    assert!(text.contains("Alpha"));

    // Round-trip: raw Markdown keeps the embed syntax and branch prefixes.
    let raw = r.run(&["show", "Beta", "--raw"]);
    assert!(raw.contains(&format!("![[Alpha#^{target_block}]]")));
}
