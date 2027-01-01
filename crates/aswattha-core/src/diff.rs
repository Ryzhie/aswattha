//! View-time word diff (Variorum's `TextCompare` ported to Rust).
//!
//! * Tokens are word runs (alphanumeric characters with internal apostrophes),
//!   whitespace runs, and single other characters. Concatenating the tokens
//!   reproduces the input byte for byte.
//! * The shortest edit script is computed with Myers' algorithm, bounded by a
//!   token-edit budget. Past the budget the differing middle answers as ONE
//!   change — coarse, never a hang.
//! * Reader cleanup `absorbing_spaces`: a plain space (no newline) between two
//!   changes joins them into one change; paragraph breaks never absorb.
//! * One answer yields three renderings: `old` (struck side), `new` (washed
//!   side), and `unified` (plain · against now). Nothing is stored.

use serde::{Deserialize, Serialize};

/// Default token-edit budget before falling back to one coarse change.
pub const DEFAULT_EDIT_BUDGET: usize = 1_000;

const WORK_LIMIT: usize = 8_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffRunKind {
    Equal,
    Delete,
    Insert,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffRun {
    pub kind: DiffRunKind,
    pub text: String,
}

/// One changed region: `old` was struck, `new` was washed in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Change {
    pub old: String,
    pub new: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffResult {
    pub change_count: usize,
    pub changes: Vec<Change>,
    pub old_runs: Vec<DiffRun>,
    pub new_runs: Vec<DiffRun>,
    pub unified_runs: Vec<DiffRun>,
}

impl DiffResult {
    /// Plain-text rendering of the struck side (concatenates to the old input).
    pub fn render_old(&self) -> String {
        self.old_runs.iter().map(|r| r.text.as_str()).collect()
    }

    /// Plain-text rendering of the washed side (concatenates to the new input).
    pub fn render_new(&self) -> String {
        self.new_runs.iter().map(|r| r.text.as_str()).collect()
    }

    /// Plain-text rendering of the unified pane: `[-old-]` and `{+new+}`
    /// markers around changed regions.
    pub fn render_unified(&self) -> String {
        let mut out = String::new();
        for run in &self.unified_runs {
            match run.kind {
                DiffRunKind::Equal => out.push_str(&run.text),
                DiffRunKind::Delete => {
                    out.push_str("[-");
                    out.push_str(&run.text);
                    out.push_str("-]");
                }
                DiffRunKind::Insert => {
                    out.push_str("{+");
                    out.push_str(&run.text);
                    out.push_str("+}");
                }
            }
        }
        out
    }
}

/// Split text into word runs (with internal apostrophes), whitespace runs,
/// and single other characters. Concatenation reproduces `text` exactly.
pub fn tokenize(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_alphanumeric() {
            let start = i;
            i += 1;
            while i < chars.len() {
                let d = chars[i];
                let is_internal_apostrophe = (d == '\'' || d == '\u{2019}')
                    && i + 1 < chars.len()
                    && chars[i + 1].is_alphanumeric();
                if d.is_alphanumeric() || is_internal_apostrophe {
                    i += 1;
                } else {
                    break;
                }
            }
            out.push(chars[start..i].iter().collect());
        } else if c.is_whitespace() {
            let start = i;
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
            out.push(chars[start..i].iter().collect());
        } else {
            out.push(c.to_string());
            i += 1;
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Step {
    Equal(usize, usize),
    Delete(usize),
    Insert(usize),
}

/// Bounded Myers shortest edit script over token slices. Returns `None` when
/// the edit distance exceeds `max_d` or the work limit is hit.
fn myers(a: &[String], b: &[String], max_d: usize, work_limit: usize) -> Option<Vec<Step>> {
    let n = a.len();
    let m = b.len();
    if n == 0 && m == 0 {
        return Some(Vec::new());
    }
    let max = n + m;
    let d_limit = max_d.min(max);
    let size = 2 * max + 3;
    let offset = (max + 1) as isize;
    let mut v = vec![0isize; size];
    let mut trace: Vec<Vec<isize>> = Vec::with_capacity(d_limit + 1);
    let mut work = 0usize;

    for d in 0..=d_limit {
        trace.push(v.clone());
        let di = d as isize;
        let mut k = -di;
        while k <= di {
            work += 1;
            if work > work_limit {
                return None;
            }
            let idx = (k + offset) as usize;
            let mut x = if k == -di || (k != di && v[idx - 1] < v[idx + 1]) {
                v[idx + 1]
            } else {
                v[idx - 1] + 1
            };
            let mut y = x - k;
            while x >= 0
                && y >= 0
                && (x as usize) < n
                && (y as usize) < m
                && a[x as usize] == b[y as usize]
            {
                x += 1;
                y += 1;
                work += 1;
                if work > work_limit {
                    return None;
                }
            }
            v[idx] = x;
            if x as usize >= n && y as usize >= m {
                let mut steps = Vec::new();
                let mut bx = n as isize;
                let mut by = m as isize;
                for back_d in (0..=d).rev() {
                    let vd = &trace[back_d];
                    let bk = bx - by;
                    let bdi = back_d as isize;
                    let prev_k = if bk == -bdi
                        || (bk != bdi
                            && vd[(bk - 1 + offset) as usize] < vd[(bk + 1 + offset) as usize])
                    {
                        bk + 1
                    } else {
                        bk - 1
                    };
                    let prev_x = vd[(prev_k + offset) as usize];
                    let prev_y = prev_x - prev_k;
                    while bx > prev_x && by > prev_y && bx > 0 && by > 0 {
                        bx -= 1;
                        by -= 1;
                        steps.push(Step::Equal(bx as usize, by as usize));
                    }
                    if back_d > 0 {
                        if bx == prev_x {
                            by -= 1;
                            steps.push(Step::Insert(by as usize));
                        } else {
                            bx -= 1;
                            steps.push(Step::Delete(bx as usize));
                        }
                    }
                }
                steps.reverse();
                return Some(steps);
            }
            k += 2;
        }
    }
    None
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum MyersBackend {
    Active,
    #[allow(dead_code)]
    Rust,
    #[allow(dead_code)]
    Blood,
}

#[cfg(feature = "blood")]
fn token_refs(tokens: &[String]) -> Vec<&str> {
    tokens.iter().map(String::as_str).collect()
}

#[cfg(feature = "blood")]
fn blood_steps(
    a: &[String],
    b: &[String],
    max_d: usize,
    work_limit: usize,
) -> Option<Option<Vec<Step>>> {
    use aswattha_blood::WordDiff;
    let a_refs = token_refs(a);
    let b_refs = token_refs(b);
    match aswattha_blood::BloodWordDiff.steps(&a_refs, &b_refs, max_d, work_limit) {
        Ok(steps) => Some(steps.map(|steps| {
            steps
                .into_iter()
                .map(|step| match step {
                    aswattha_blood::Step::Equal(i, j) => Step::Equal(i, j),
                    aswattha_blood::Step::Delete(i) => Step::Delete(i),
                    aswattha_blood::Step::Insert(j) => Step::Insert(j),
                })
                .collect()
        })),
        Err(_) => None,
    }
}

/// Bounded Myers through the selected backend. The active path uses Blood when
/// the optional `blood` feature is on and the embedded WASM artifact loads,
/// falling back to the Rust implementation on any backend error. `max_d` and
/// `work_limit` are forwarded so both backends cut off at the same point.
fn myers_with_backend(
    a: &[String],
    b: &[String],
    max_d: usize,
    work_limit: usize,
    backend: MyersBackend,
) -> Option<Vec<Step>> {
    match backend {
        MyersBackend::Rust => myers(a, b, max_d, work_limit),
        MyersBackend::Blood => {
            #[cfg(feature = "blood")]
            {
                if let Some(steps) = blood_steps(a, b, max_d, work_limit) {
                    return steps;
                }
            }
            myers(a, b, max_d, work_limit)
        }
        MyersBackend::Active => {
            #[cfg(feature = "blood")]
            {
                let a_refs = token_refs(a);
                let b_refs = token_refs(b);
                match aswattha_blood::word_diff().steps(&a_refs, &b_refs, max_d, work_limit) {
                    Ok(Some(steps)) => {
                        return Some(
                            steps
                                .into_iter()
                                .map(|step| match step {
                                    aswattha_blood::Step::Equal(i, j) => Step::Equal(i, j),
                                    aswattha_blood::Step::Delete(i) => Step::Delete(i),
                                    aswattha_blood::Step::Insert(j) => Step::Insert(j),
                                })
                                .collect(),
                        );
                    }
                    Ok(None) => return None,
                    Err(_) => {}
                }
            }
            myers(a, b, max_d, work_limit)
        }
    }
}

/// Compare two texts with the default edit budget.
pub fn compare(old: &str, new: &str) -> DiffResult {
    compare_with_budget(old, new, DEFAULT_EDIT_BUDGET)
}

/// Compare two texts with an explicit token-edit budget.
pub fn compare_with_budget(old: &str, new: &str, edit_budget: usize) -> DiffResult {
    compare_with_budget_backend(old, new, edit_budget, MyersBackend::Active)
}

fn compare_with_budget_backend(
    old: &str,
    new: &str,
    edit_budget: usize,
    backend: MyersBackend,
) -> DiffResult {
    let a = tokenize(old);
    let b = tokenize(new);

    let mut prefix = 0;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix < a.len() - prefix
        && suffix < b.len() - prefix
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }
    let a_mid = &a[prefix..a.len() - suffix];
    let b_mid = &b[prefix..b.len() - suffix];

    let steps = if a_mid.is_empty() && b_mid.is_empty() {
        Vec::new()
    } else {
        match myers_with_backend(a_mid, b_mid, edit_budget, WORK_LIMIT, backend) {
            Some(s) => s,
            None => {
                let mut s = Vec::with_capacity(a_mid.len() + b_mid.len());
                for i in 0..a_mid.len() {
                    s.push(Step::Delete(i));
                }
                for j in 0..b_mid.len() {
                    s.push(Step::Insert(j));
                }
                s
            }
        }
    };

    #[derive(Debug)]
    enum RawSeg {
        Equal(String),
        Delete(String),
        Insert(String),
    }

    let mut raw: Vec<RawSeg> = Vec::new();
    if prefix > 0 {
        raw.push(RawSeg::Equal(a[..prefix].concat()));
    }
    for step in steps {
        match step {
            Step::Equal(i, j) => {
                debug_assert_eq!(a_mid[i], b_mid[j]);
                raw.push(RawSeg::Equal(a_mid[i].clone()));
            }
            Step::Delete(i) => raw.push(RawSeg::Delete(a_mid[i].clone())),
            Step::Insert(j) => raw.push(RawSeg::Insert(b_mid[j].clone())),
        }
    }
    if suffix > 0 {
        raw.push(RawSeg::Equal(a[a.len() - suffix..].concat()));
    }

    enum Item {
        Equal(String),
        Change { old: String, new: String },
    }

    let mut items: Vec<Item> = Vec::new();
    for seg in raw {
        match seg {
            RawSeg::Equal(t) => {
                if t.is_empty() {
                    continue;
                }
                if let Some(Item::Equal(prev)) = items.last_mut() {
                    prev.push_str(&t);
                } else {
                    items.push(Item::Equal(t));
                }
            }
            RawSeg::Delete(t) => {
                if t.is_empty() {
                    continue;
                }
                if let Some(Item::Change { old, .. }) = items.last_mut() {
                    old.push_str(&t);
                } else {
                    items.push(Item::Change {
                        old: t,
                        new: String::new(),
                    });
                }
            }
            RawSeg::Insert(t) => {
                if t.is_empty() {
                    continue;
                }
                if let Some(Item::Change { new, .. }) = items.last_mut() {
                    new.push_str(&t);
                } else {
                    items.push(Item::Change {
                        old: String::new(),
                        new: t,
                    });
                }
            }
        }
    }

    // Reader cleanup: plain spaces between two changes join them.
    loop {
        let mut merged = false;
        let mut i = 0;
        while i + 2 < items.len() {
            let absorb = matches!(items[i], Item::Change { .. })
                && matches!(items[i + 2], Item::Change { .. })
                && matches!(&items[i + 1], Item::Equal(t) if is_plain_space(t));
            if absorb {
                let sep = match items.remove(i + 1) {
                    Item::Equal(t) => t,
                    _ => unreachable!(),
                };
                let right = items.remove(i + 1);
                if let (Item::Change { old, new }, Item::Change { old: ro, new: rn }) =
                    (&mut items[i], right)
                {
                    old.push_str(&sep);
                    old.push_str(&ro);
                    new.push_str(&sep);
                    new.push_str(&rn);
                }
                merged = true;
            } else {
                i += 1;
            }
        }
        if !merged {
            break;
        }
    }

    let mut changes = Vec::new();
    let mut old_runs: Vec<DiffRun> = Vec::new();
    let mut new_runs: Vec<DiffRun> = Vec::new();
    let mut unified_runs: Vec<DiffRun> = Vec::new();

    for item in items {
        match item {
            Item::Equal(t) => {
                push_run(&mut old_runs, DiffRunKind::Equal, &t);
                push_run(&mut new_runs, DiffRunKind::Equal, &t);
                push_run(&mut unified_runs, DiffRunKind::Equal, &t);
            }
            Item::Change { old, new } => {
                if !old.is_empty() {
                    push_run(&mut old_runs, DiffRunKind::Delete, &old);
                }
                if !new.is_empty() {
                    push_run(&mut new_runs, DiffRunKind::Insert, &new);
                }
                if !old.is_empty() {
                    push_run(&mut unified_runs, DiffRunKind::Delete, &old);
                }
                if !new.is_empty() {
                    push_run(&mut unified_runs, DiffRunKind::Insert, &new);
                }
                changes.push(Change { old, new });
            }
        }
    }

    DiffResult {
        change_count: changes.len(),
        changes,
        old_runs,
        new_runs,
        unified_runs,
    }
}

fn push_run(runs: &mut Vec<DiffRun>, kind: DiffRunKind, text: &str) {
    if text.is_empty() {
        return;
    }
    if let Some(last) = runs.last_mut() {
        if last.kind == kind {
            last.text.push_str(text);
            return;
        }
    }
    runs.push(DiffRun {
        kind,
        text: text.to_string(),
    });
}

fn is_plain_space(s: &str) -> bool {
    !s.is_empty() && !s.contains('\n') && s.chars().all(|c| c.is_whitespace())
}

/// How a new block list aligns with an old one when importing Markdown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BlockAlign {
    /// Unchanged text; keep the old block id.
    Keep { old: usize, new: usize },
    /// Edited in place; keep the old block id and update its take text.
    Replace { old: usize, new: usize },
    /// Old block no longer placed.
    Delete { old: usize },
    /// Brand new block.
    Insert { new: usize },
}

/// Align two lists of block texts, preserving block identity for unchanged and
/// in-place-edited blocks. Adjacent deletes and inserts are paired as Replace.
pub fn align_blocks(old: &[String], new: &[String]) -> Vec<BlockAlign> {
    align_blocks_backend(old, new, MyersBackend::Active)
}

fn align_blocks_backend(old: &[String], new: &[String], backend: MyersBackend) -> Vec<BlockAlign> {
    let steps = myers_with_backend(old, new, old.len() + new.len() + 1, 16_000_000, backend);
    let steps = match steps {
        Some(s) => s,
        None => {
            let mut out = Vec::new();
            let common = old.len().min(new.len());
            for i in 0..common {
                out.push(BlockAlign::Replace { old: i, new: i });
            }
            for i in common..old.len() {
                out.push(BlockAlign::Delete { old: i });
            }
            for j in common..new.len() {
                out.push(BlockAlign::Insert { new: j });
            }
            return out;
        }
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < steps.len() {
        match steps[i] {
            Step::Equal(a, b) => {
                out.push(BlockAlign::Keep { old: a, new: b });
                i += 1;
            }
            _ => {
                let mut dels = Vec::new();
                let mut ins = Vec::new();
                while i < steps.len() {
                    match steps[i] {
                        Step::Delete(a) => dels.push(a),
                        Step::Insert(b) => ins.push(b),
                        Step::Equal(..) => break,
                    }
                    i += 1;
                }
                let pairs = dels.len().min(ins.len());
                for p in 0..pairs {
                    out.push(BlockAlign::Replace {
                        old: dels[p],
                        new: ins[p],
                    });
                }
                for &a in &dels[pairs..] {
                    out.push(BlockAlign::Delete { old: a });
                }
                for &b in &ins[pairs..] {
                    out.push(BlockAlign::Insert { new: b });
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn concat_runs(runs: &[DiffRun], keep: &[DiffRunKind]) -> String {
        runs.iter()
            .filter(|r| keep.contains(&r.kind))
            .map(|r| r.text.as_str())
            .collect()
    }

    #[test]
    fn tokenizer_concatenation_law() {
        let samples = [
            "Hello, world!",
            "don't stop; it's fine",
            "it\u{2019}s a test",
            "line one\nline two\n\nparagraph",
            "  multiple   spaces\t\ttabs  ",
            "unicode: café — naïve 😀 42",
            "",
            "a-b-c ... !!!",
        ];
        for s in samples {
            let tokens = tokenize(s);
            assert_eq!(tokens.concat(), s, "tokens must rebuild {s:?}");
        }
        assert_eq!(tokenize("don't"), vec!["don't"]);
        assert_eq!(tokenize("a-b"), vec!["a", "-", "b"]);
        assert_eq!(tokenize("a  b"), vec!["a", "  ", "b"]);
    }

    #[test]
    fn identical_texts_have_no_changes() {
        let r = compare("The quick brown fox.", "The quick brown fox.");
        assert_eq!(r.change_count, 0);
        assert!(r.changes.is_empty());
        assert_eq!(r.render_old(), "The quick brown fox.");
        assert_eq!(r.render_new(), "The quick brown fox.");
        assert_eq!(r.old_runs.len(), 1);
        assert_eq!(r.old_runs[0].kind, DiffRunKind::Equal);
    }

    #[test]
    fn acceptance_absorbing_spaces_join_changes() {
        let r = compare("slowly becomes", "starts to become");
        assert_eq!(r.change_count, 1, "changes: {:?}", r.changes);
        assert_eq!(r.changes[0].old, "slowly becomes");
        assert_eq!(r.changes[0].new, "starts to become");
        assert_eq!(
            concat_runs(&r.old_runs, &[DiffRunKind::Equal, DiffRunKind::Delete]),
            "slowly becomes"
        );
        assert_eq!(
            concat_runs(&r.new_runs, &[DiffRunKind::Equal, DiffRunKind::Insert]),
            "starts to become"
        );
        assert!(r.old_runs.iter().any(|x| x.kind == DiffRunKind::Delete));
        assert!(r.new_runs.iter().any(|x| x.kind == DiffRunKind::Insert));
        // unified filters back to both inputs
        assert_eq!(
            concat_runs(&r.unified_runs, &[DiffRunKind::Equal, DiffRunKind::Delete]),
            "slowly becomes"
        );
        assert_eq!(
            concat_runs(&r.unified_runs, &[DiffRunKind::Equal, DiffRunKind::Insert]),
            "starts to become"
        );
    }

    #[test]
    fn paragraph_breaks_never_absorb() {
        let old = "Alpha paragraph.\n\nBeta paragraph.";
        let new = "Gamma paragraph.\n\nDelta paragraph.";
        let r = compare(old, new);
        assert_eq!(r.change_count, 2, "changes: {:?}", r.changes);
        assert_eq!(r.changes[0].old, "Alpha");
        assert_eq!(r.changes[0].new, "Gamma");
        assert_eq!(r.changes[1].old, "Beta");
        assert_eq!(r.changes[1].new, "Delta");
        assert_eq!(r.render_old(), old);
        assert_eq!(r.render_new(), new);
        // single newline also does not absorb
        let r2 = compare("a\nb", "x\ny");
        assert_eq!(r2.change_count, 2);
    }

    #[test]
    fn runs_reconstruct_inputs_byte_for_byte() {
        let old = "It slowly becomes clear.\n\nAnd then, suddenly, it isn't.";
        let new = "It starts to become clear.\n\nAnd then suddenly it is not.";
        let r = compare(old, new);
        assert_eq!(
            concat_runs(&r.old_runs, &[DiffRunKind::Equal, DiffRunKind::Delete]),
            old
        );
        assert_eq!(
            concat_runs(&r.new_runs, &[DiffRunKind::Equal, DiffRunKind::Insert]),
            new
        );
        assert_eq!(
            concat_runs(&r.unified_runs, &[DiffRunKind::Equal, DiffRunKind::Delete]),
            old
        );
        assert_eq!(
            concat_runs(&r.unified_runs, &[DiffRunKind::Equal, DiffRunKind::Insert]),
            new
        );
        assert!(r.change_count >= 2);
        assert_eq!(r.render_old(), old);
        assert_eq!(r.render_new(), new);
    }

    #[test]
    fn empty_sides() {
        let r = compare("", "hello");
        assert_eq!(r.change_count, 1);
        assert_eq!(r.changes[0].old, "");
        assert_eq!(r.changes[0].new, "hello");
        assert_eq!(r.render_old(), "");
        assert_eq!(r.render_new(), "hello");

        let r = compare("hello", "");
        assert_eq!(r.change_count, 1);
        assert_eq!(r.changes[0].old, "hello");
        assert_eq!(r.changes[0].new, "");
        assert_eq!(r.render_old(), "hello");
        assert_eq!(r.render_new(), "");

        let r = compare("", "");
        assert_eq!(r.change_count, 0);
        assert!(r.old_runs.is_empty());
    }

    #[test]
    fn unicode_is_preserved() {
        let old = "Café naïve — one 😀.";
        let new = "Café naïve — two 😀.";
        let r = compare(old, new);
        assert_eq!(r.render_old(), old);
        assert_eq!(r.render_new(), new);
        assert_eq!(r.change_count, 1);
        assert_eq!(r.changes[0].old, "one");
        assert_eq!(r.changes[0].new, "two");
    }

    #[test]
    fn budget_falls_back_to_one_coarse_change() {
        let old: String = (0..1500)
            .map(|i| format!("old{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let new: String = (0..1500)
            .map(|i| format!("new{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let start = std::time::Instant::now();
        let r = compare_with_budget(&old, &new, DEFAULT_EDIT_BUDGET);
        let elapsed = start.elapsed();
        assert_eq!(r.change_count, 1);
        assert_eq!(r.changes[0].old, old);
        assert_eq!(r.changes[0].new, new);
        assert_eq!(r.render_old(), old);
        assert_eq!(r.render_new(), new);
        assert!(elapsed.as_secs() < 30, "budgeted diff took {elapsed:?}");
    }

    #[test]
    fn small_edit_in_long_text_stays_precise() {
        let old: String = (0..200)
            .map(|i| format!("word{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let new = old.replace("word100", "changed");
        let r = compare(&old, &new);
        assert_eq!(r.change_count, 1);
        assert_eq!(r.changes[0].old, "word100");
        assert_eq!(r.changes[0].new, "changed");
    }

    #[test]
    fn align_blocks_preserves_identity() {
        let old: Vec<String> = ["A", "B", "C", "D"].iter().map(|s| s.to_string()).collect();
        let new: Vec<String> = ["A", "B edited", "C", "E", "D"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let align = align_blocks(&old, &new);
        assert_eq!(
            align,
            vec![
                BlockAlign::Keep { old: 0, new: 0 },
                BlockAlign::Replace { old: 1, new: 1 },
                BlockAlign::Keep { old: 2, new: 2 },
                BlockAlign::Insert { new: 3 },
                BlockAlign::Keep { old: 3, new: 4 },
            ]
        );
    }

    #[test]
    fn align_blocks_handles_delete_and_rewrite() {
        let old: Vec<String> = ["A", "B"].iter().map(|s| s.to_string()).collect();
        let new: Vec<String> = ["A"].iter().map(|s| s.to_string()).collect();
        assert_eq!(
            align_blocks(&old, &new),
            vec![
                BlockAlign::Keep { old: 0, new: 0 },
                BlockAlign::Delete { old: 1 }
            ]
        );
        let old: Vec<String> = ["A", "B"].iter().map(|s| s.to_string()).collect();
        let new: Vec<String> = ["X", "Y"].iter().map(|s| s.to_string()).collect();
        assert_eq!(
            align_blocks(&old, &new),
            vec![
                BlockAlign::Replace { old: 0, new: 0 },
                BlockAlign::Replace { old: 1, new: 1 }
            ]
        );
        assert!(align_blocks(&[], &[]).is_empty());
    }

    #[cfg(feature = "blood")]
    #[test]
    fn blood_backend_matches_rust_on_fixtures_and_fuzz() {
        if !aswattha_blood::blood_available() {
            eprintln!("blood artifact unavailable; skipping backend parity test");
            return;
        }
        let fixtures = [
            ("", ""),
            ("", "hello world"),
            ("hello world", ""),
            ("The quick brown fox.", "The quick brown fox."),
            ("It slowly becomes clear.", "It starts to become clear."),
            ("Café naïve — one 😀.", "Café naïve — two 😀."),
            ("don't stop; it's fine", "it’s fine to stop"),
            (
                "line one\nline two\n\nparagraph",
                "line one\nline 2\n\nparagraph",
            ),
        ];
        for (old, new) in fixtures {
            for budget in [0usize, 1, 2, 10, DEFAULT_EDIT_BUDGET] {
                let rust = compare_with_budget_backend(old, new, budget, MyersBackend::Rust);
                let blood = compare_with_budget_backend(old, new, budget, MyersBackend::Blood);
                assert_eq!(
                    blood, rust,
                    "backends differ for {old:?} -> {new:?} (budget {budget})"
                );
            }
        }
        let words = [
            "alpha", "beta", "gamma", "delta", "epsilon", " ", "\n\n", "café", "😀", ".", ",",
        ];
        let mut state = 0x9E37_79B9_7F4A_7C15u64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        for case in 0..250 {
            let len = (next() % 40) as usize;
            let mut old = String::new();
            for _ in 0..len {
                old.push_str(words[(next() % words.len() as u64) as usize]);
            }
            let mut new = old.clone();
            if case % 2 == 0 {
                let edits = 1 + (next() % 5) as usize;
                for _ in 0..edits {
                    let pos = if new.is_empty() {
                        0
                    } else {
                        (next() as usize) % (new.len() + 1)
                    };
                    if !new.is_char_boundary(pos) {
                        continue;
                    }
                    match next() % 3 {
                        0 => new.insert_str(pos, words[(next() % words.len() as u64) as usize]),
                        1 => {
                            let end = (pos + 1 + (next() % 4) as usize).min(new.len());
                            let end = (0..=end)
                                .rev()
                                .find(|&i| new.is_char_boundary(i))
                                .unwrap_or(pos);
                            if end > pos {
                                new.replace_range(pos..end, "");
                            }
                        }
                        _ => {
                            let end = (pos + 1 + (next() % 4) as usize).min(new.len());
                            let end = (0..=end)
                                .rev()
                                .find(|&i| new.is_char_boundary(i))
                                .unwrap_or(pos);
                            if end > pos {
                                new.replace_range(
                                    pos..end,
                                    words[(next() % words.len() as u64) as usize],
                                );
                            }
                        }
                    }
                }
            } else {
                let len2 = (next() % 40) as usize;
                new.clear();
                for _ in 0..len2 {
                    new.push_str(words[(next() % words.len() as u64) as usize]);
                }
            }
            let budget = [0usize, 1, 3, 10, 1000][(next() % 5) as usize];
            let rust = compare_with_budget_backend(&old, &new, budget, MyersBackend::Rust);
            let blood = compare_with_budget_backend(&old, &new, budget, MyersBackend::Blood);
            assert_eq!(blood, rust, "backends differ on fuzz case {case}");
        }
    }

    #[cfg(feature = "blood")]
    #[test]
    fn align_blocks_blood_backend_matches_rust() {
        if !aswattha_blood::blood_available() {
            return;
        }
        let cases: Vec<(Vec<String>, Vec<String>)> = vec![
            (
                vec!["A".into(), "B".into(), "C".into(), "D".into()],
                vec![
                    "A".into(),
                    "B edited".into(),
                    "C".into(),
                    "E".into(),
                    "D".into(),
                ],
            ),
            (vec!["A".into(), "B".into()], vec!["A".into()]),
            (vec!["A".into(), "B".into()], vec!["X".into(), "Y".into()]),
            (vec![], vec![]),
            (vec![], vec!["new".into()]),
            (vec!["same".into(); 12], vec!["same".into(); 12]),
        ];
        for (old, new) in cases {
            let rust = align_blocks_backend(&old, &new, MyersBackend::Rust);
            let blood = align_blocks_backend(&old, &new, MyersBackend::Blood);
            assert_eq!(blood, rust);
        }
    }
}
