//! The `.asw` seam — Aswattha's stream language (github.com/Ryzhie/asw).
//!
//! A note's thought stream projects to an `asw::Stream` and reads back:
//! one thought per block, two spaces per branch depth, the block's kind as the
//! line's keyword, the block's inline marks as styled runs, the block's id as
//! the line id, and a block link as the line's trailing `-> relation [[target]]`.
//! The full mapping is in `docs/asw-format.md`.

use std::collections::HashMap;

use crate::marks::{parse_marks, MarkKind, MarkSpan};
use crate::model::{BlockKind, Edge, EdgeKind, LinkOrigin, NoteView};

use asw::{Header, Kind, Line, Mark, Relation, Stream, Style, Thought};

/// One thought read back out of a `.asw` stream.
#[derive(Debug, Clone, PartialEq)]
pub struct AsWBlock {
    /// The line id as written (`| a1`); kept as the block id when it names one.
    pub id: Option<String>,
    pub depth: u32,
    pub kind: BlockKind,
    pub step: Option<u8>,
    /// The thought's words as Aswattha Markdown (marks re-serialised).
    pub text: String,
    /// Outgoing relations as (edge kind, target) pairs.
    pub relations: Vec<(EdgeKind, String)>,
}

/// A `.asw` stream read back as a note: header fields and thoughts.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct AsWNote {
    pub id: Option<String>,
    pub title: String,
    pub created: Option<String>,
    pub note_type: Option<String>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub blocks: Vec<AsWBlock>,
}

/// The keyword a block kind is written as.
pub fn block_kind_keyword(kind: BlockKind) -> Kind {
    match kind {
        BlockKind::Plain => Kind::Text,
        BlockKind::Question => Kind::Question,
        BlockKind::Claim => Kind::Claim,
        BlockKind::Definition => Kind::Definition,
        BlockKind::Evidence => Kind::Evidence,
        BlockKind::Quote => Kind::Quote,
        BlockKind::Contrast => Kind::Contrast,
        BlockKind::Branch => Kind::Custom("branch".into()),
        BlockKind::BranchSpan => Kind::Custom("branch-span".into()),
        BlockKind::Fleeting => Kind::Custom("fleeting".into()),
        BlockKind::Aside => Kind::Custom("aside".into()),
        BlockKind::Step => Kind::Custom("step".into()),
        BlockKind::Heading => Kind::Custom("heading".into()),
    }
}

/// The block kind a `.asw` keyword stands for (`arg` is the parenthesised
/// qualifier, used by `step(n)`).
pub fn block_kind_from_keyword(kind: &Kind, arg: Option<&str>) -> (BlockKind, Option<u8>) {
    let from_word = |word: &str| -> Option<BlockKind> {
        match word {
            "branch" => Some(BlockKind::Branch),
            "branch-span" | "branch_span" => Some(BlockKind::BranchSpan),
            "fleeting" => Some(BlockKind::Fleeting),
            "aside" => Some(BlockKind::Aside),
            "step" => Some(BlockKind::Step),
            "heading" => Some(BlockKind::Heading),
            _ => None,
        }
    };
    match kind {
        Kind::Text => (BlockKind::Plain, None),
        Kind::Claim => (BlockKind::Claim, None),
        Kind::Question => (BlockKind::Question, None),
        Kind::Definition => (BlockKind::Definition, None),
        Kind::Evidence => (BlockKind::Evidence, None),
        Kind::Quote => (BlockKind::Quote, None),
        Kind::Contrast => (BlockKind::Contrast, None),
        Kind::Answer | Kind::Note => (BlockKind::Plain, None),
        Kind::Example => (BlockKind::Evidence, None),
        Kind::Custom(word) => match from_word(word) {
            Some(BlockKind::Step) => {
                let step = arg.and_then(|a| a.trim().parse::<u8>().ok()).or(Some(1));
                (BlockKind::Step, step)
            }
            Some(other) => (other, None),
            None => (BlockKind::Plain, None),
        },
    }
}

/// The `-> reltype` word for a block link kind.
pub fn relation_for_edge_kind(kind: EdgeKind) -> Option<&'static str> {
    match kind {
        EdgeKind::Opposes => Some("opposes"),
        EdgeKind::Questions => Some("questions"),
        EdgeKind::Supports => Some("supports"),
        EdgeKind::Defines => Some("defines"),
        EdgeKind::Answers => Some("answers"),
        EdgeKind::LeadsTo => Some("leads-to"),
        EdgeKind::Illustrates => Some("illustrates"),
        EdgeKind::DerivedFrom | EdgeKind::VersionOf | EdgeKind::Branch => None,
    }
}

/// The block link kind a `-> reltype` word stands for.
pub fn edge_kind_for_relation(kind: &str) -> Option<EdgeKind> {
    let norm = kind.trim().to_ascii_lowercase().replace('-', "_");
    let alias = match norm.as_str() {
        "contrasts_with" | "contrasts" | "contradicts" | "contrast" => Some(EdgeKind::Opposes),
        "example_of" => Some(EdgeKind::Illustrates),
        "causes" => Some(EdgeKind::LeadsTo),
        _ => None,
    };
    alias.or_else(|| EdgeKind::parse(&norm).filter(|k| k.is_block_link()))
}

/// A note's thought stream as an `asw::Stream`.
pub fn note_to_stream(view: &NoteView) -> Stream {
    let mut extra = Vec::new();
    if let Some(note_type) = view.note.note_type.as_ref().filter(|t| !t.trim().is_empty()) {
        extra.push(("type".into(), note_type.clone()));
    }
    if !view.note.aliases.is_empty() {
        extra.push(("aliases".into(), view.note.aliases.join(", ")));
    }
    let header = Header {
        id: asw::Id::new(view.note.id.clone()),
        title: Some(view.note.title.clone()),
        created: Some(view.note.created.clone()),
        tags: view.note.tags.clone(),
        extra,
    };

    // The first explicit outgoing block link of each block becomes its line's
    // relation. `asw` allows one relation per line.
    let mut relation_by_block: HashMap<&str, &Edge> = HashMap::new();
    for edge in &view.edges {
        if edge.origin != LinkOrigin::Explicit || !edge.kind.is_block_link() {
            continue;
        }
        relation_by_block.entry(edge.from.as_str()).or_insert(edge);
    }

    let lines = view
        .blocks
        .iter()
        .map(|block| {
            let kind = block_kind_keyword(block.kind);
            let arg = if kind == Kind::Custom("step".into()) {
                block.step.map(|s| s.to_string())
            } else {
                None
            };
            let relation = relation_by_block
                .get(block.id.as_str())
                .and_then(|edge| {
                    relation_for_edge_kind(edge.kind).map(|word| Relation::new(word, edge.to.clone()))
                });
            Line::Thought(Thought {
                depth: block.depth as u32,
                kind,
                arg,
                text: marks_from_markdown(&block.text),
                id: asw::Id::new(block.id.clone()),
                relation,
            })
        })
        .collect();

    Stream { header, lines }
}

/// The `.asw` stream of a note, rendered as canonical text.
pub fn note_to_asw(view: &NoteView) -> String {
    note_to_stream(view).render()
}

/// A parsed `.asw` stream as a note to build.
pub fn note_from_stream(stream: &Stream) -> AsWNote {
    let header = &stream.header;
    let mut note_type = None;
    let mut aliases = Vec::new();
    for (key, value) in &header.extra {
        match key.as_str() {
            "type" | "note_type" => note_type = Some(value.clone()),
            "aliases" => {
                aliases = value
                    .split(',')
                    .map(|a| a.trim().to_string())
                    .filter(|a| !a.is_empty())
                    .collect();
            }
            _ => {}
        }
    }
    let blocks = stream
        .lines
        .iter()
        .filter_map(|line| match line {
            Line::Thought(thought) => {
                let (kind, step) =
                    block_kind_from_keyword(&thought.kind, thought.arg.as_deref());
                let relations = thought
                    .relation
                    .iter()
                    .filter_map(|r| {
                        edge_kind_for_relation(&r.kind).map(|k| (k, r.target.trim().to_string()))
                    })
                    .collect();
                Some(AsWBlock {
                    id: thought.id.as_ref().map(|i| i.as_str().to_string()),
                    depth: thought.depth,
                    kind,
                    step,
                    text: thought_to_markdown(thought),
                    relations,
                })
            }
            Line::Blank | Line::Comment(_) => None,
        })
        .collect();
    AsWNote {
        id: header.id.as_ref().map(|i| i.as_str().to_string()),
        title: header.title.clone().unwrap_or_default(),
        created: header.created.clone(),
        note_type,
        tags: header.tags.clone(),
        aliases,
        blocks,
    }
}

/// Parse `.asw` text into a note to build.
pub fn parse_asw(content: &str) -> std::result::Result<AsWNote, asw::Error> {
    Ok(note_from_stream(&asw::parse(content)?))
}

/// One block's Markdown text as the `.asw` runs: `**bold**`, `*italic*`,
/// `~~strike~~` and `<u>underline</u>` become styled marks, every other
/// character stays verbatim in a plain run. Nested marks flatten to the outer
/// style; newlines flatten to spaces (one line is one thought).
pub fn marks_from_markdown(text: &str) -> Vec<Mark> {
    let flat = text.replace(['\r', '\n'], " ");
    let spans = parse_marks(&flat);
    let mut styled: Vec<&MarkSpan> = spans
        .iter()
        .filter(|s| {
            matches!(
                s.kind,
                MarkKind::Bold | MarkKind::Italic | MarkKind::Strikethrough | MarkKind::Underline
            )
        })
        .collect();
    styled.sort_by_key(|s| (s.raw_start, std::cmp::Reverse(s.raw_end)));
    let mut top: Vec<&MarkSpan> = Vec::new();
    for span in styled {
        if top
            .last()
            .is_some_and(|outer| span.raw_start < outer.raw_end)
        {
            continue;
        }
        top.push(span);
    }

    let mut runs: Vec<Mark> = Vec::new();
    let push_plain = |runs: &mut Vec<Mark>, s: &str| {
        if s.is_empty() {
            return;
        }
        match runs.last_mut() {
            Some(last) if last.style == Style::Plain => last.text.push_str(s),
            _ => runs.push(Mark::plain(s)),
        }
    };
    let mut pos = 0usize;
    for span in top {
        if span.raw_start > pos {
            push_plain(&mut runs, &flat[pos..span.raw_start]);
        }
        let style = match span.kind {
            MarkKind::Bold => Style::Bold,
            MarkKind::Italic => Style::Italic,
            MarkKind::Strikethrough => Style::Strike,
            MarkKind::Underline => Style::Underline,
            _ => Style::Plain,
        };
        runs.push(Mark {
            style,
            text: span.text.clone(),
        });
        pos = span.raw_end;
    }
    if pos < flat.len() {
        push_plain(&mut runs, &flat[pos..]);
    }
    if runs.is_empty() {
        runs.push(Mark::plain(""));
    }
    runs
}

/// A thought's styled runs back as Aswattha Markdown text.
pub fn thought_to_markdown(thought: &Thought) -> String {
    let mut out = String::new();
    for mark in &thought.text {
        match mark.style {
            Style::Plain => out.push_str(&mark.text),
            Style::Bold => {
                out.push_str("**");
                out.push_str(&mark.text);
                out.push_str("**");
            }
            Style::Italic => {
                out.push('*');
                out.push_str(&mark.text);
                out.push('*');
            }
            Style::Strike => {
                out.push_str("~~");
                out.push_str(&mark.text);
                out.push_str("~~");
            }
            Style::Underline => {
                out.push_str("<u>");
                out.push_str(&mark.text);
                out.push_str("</u>");
            }
        }
    }
    out
}

/// Whether a `.asw` line id names an Aswattha block (`blk_...`).
pub fn is_block_id(id: &str) -> bool {
    id.starts_with("blk_") && id.len() > 4 && id.len() <= 64
}
