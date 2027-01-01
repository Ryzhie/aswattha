//! Logical-flow engine (W59).
//!
//! Reads English prose — sentences or blocks — and infers the logical role of
//! each unit and the flow between them from the language itself: cue lexicons
//! (connectives, causal verbs, signposts), position, punctuation and simple
//! lexical patterns. It recognises macro argument structures (a causal chain,
//! a two-sided argument, premise → conclusion, problem → solution, …) without
//! the writer ever naming them.
//!
//! The rest of the app renders this structure by form: block kinds come from
//! the flow role (one inference engine), flow edges become block threads, and
//! the note's skeleton is a quiet fact the editor can carry as an attribute.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::sentences::split_sentences;

/// The logical role a sentence/block plays in the argument around it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Claim,
    Premise,
    Result,
    Conclusion,
    Contrast,
    Concession,
    Condition,
    Definition,
    Example,
    Step,
    Question,
    Answer,
    Problem,
    Solution,
    Attribution,
    Plain,
}

impl Role {
    pub fn as_str(&self) -> &'static str {
        match self {
            Role::Claim => "claim",
            Role::Premise => "premise",
            Role::Result => "result",
            Role::Conclusion => "conclusion",
            Role::Contrast => "contrast",
            Role::Concession => "concession",
            Role::Condition => "condition",
            Role::Definition => "definition",
            Role::Example => "example",
            Role::Step => "step",
            Role::Question => "question",
            Role::Answer => "answer",
            Role::Problem => "problem",
            Role::Solution => "solution",
            Role::Attribution => "attribution",
            Role::Plain => "plain",
        }
    }

    pub fn is_substantive(&self) -> bool {
        matches!(
            self,
            Role::Claim
                | Role::Premise
                | Role::Result
                | Role::Contrast
                | Role::Concession
                | Role::Definition
                | Role::Example
        )
    }
}

/// The kind of logical flow between two units (`from` → `to`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowKind {
    Causes,
    Contrasts,
    Concedes,
    Conditions,
    Defines,
    Illustrates,
    Supports,
    Answers,
    Questions,
    Sequences,
    Qualifies,
}

impl FlowKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            FlowKind::Causes => "causes",
            FlowKind::Contrasts => "contrasts",
            FlowKind::Concedes => "concedes",
            FlowKind::Conditions => "conditions",
            FlowKind::Defines => "defines",
            FlowKind::Illustrates => "illustrates",
            FlowKind::Supports => "supports",
            FlowKind::Answers => "answers",
            FlowKind::Questions => "questions",
            FlowKind::Sequences => "sequences",
            FlowKind::Qualifies => "qualifies",
        }
    }

    /// Active verb for `from` → `to`.
    pub fn verb(&self) -> &'static str {
        match self {
            FlowKind::Causes => "led to",
            FlowKind::Contrasts => "opposes",
            FlowKind::Concedes => "concedes",
            FlowKind::Conditions => "conditions",
            FlowKind::Defines => "defines",
            FlowKind::Illustrates => "illustrates",
            FlowKind::Supports => "supports",
            FlowKind::Answers => "answers",
            FlowKind::Questions => "questions",
            FlowKind::Sequences => "leads to",
            FlowKind::Qualifies => "qualifies",
        }
    }

    /// Passive verb for `to` ← `from`.
    pub fn passive(&self) -> &'static str {
        match self {
            FlowKind::Causes => "because of",
            FlowKind::Contrasts => "opposed by",
            FlowKind::Concedes => "conceded to",
            FlowKind::Conditions => "conditioned by",
            FlowKind::Defines => "defined by",
            FlowKind::Illustrates => "illustrated by",
            FlowKind::Supports => "supported by",
            FlowKind::Answers => "answered by",
            FlowKind::Questions => "questioned by",
            FlowKind::Sequences => "followed by",
            FlowKind::Qualifies => "qualified by",
        }
    }
}

/// Macro argument structures recognised over a paragraph or note.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StructureKind {
    CausalChain,
    TwoSided,
    PremiseConclusion,
    ProblemSolution,
    ConcessionRebuttal,
    DefinitionExampleClaim,
    QuestionAnswer,
    Sequence,
    List,
    Plain,
}

impl StructureKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            StructureKind::CausalChain => "causal_chain",
            StructureKind::TwoSided => "two_sided",
            StructureKind::PremiseConclusion => "premise_conclusion",
            StructureKind::ProblemSolution => "problem_solution",
            StructureKind::ConcessionRebuttal => "concession_rebuttal",
            StructureKind::DefinitionExampleClaim => "definition_example_claim",
            StructureKind::QuestionAnswer => "question_answer",
            StructureKind::Sequence => "sequence",
            StructureKind::List => "list",
            StructureKind::Plain => "plain",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "causal_chain" => Some(StructureKind::CausalChain),
            "two_sided" => Some(StructureKind::TwoSided),
            "premise_conclusion" => Some(StructureKind::PremiseConclusion),
            "problem_solution" => Some(StructureKind::ProblemSolution),
            "concession_rebuttal" => Some(StructureKind::ConcessionRebuttal),
            "definition_example_claim" => Some(StructureKind::DefinitionExampleClaim),
            "question_answer" => Some(StructureKind::QuestionAnswer),
            "sequence" => Some(StructureKind::Sequence),
            "list" => Some(StructureKind::List),
            "plain" => Some(StructureKind::Plain),
            _ => None,
        }
    }
}

/// One analysed unit (a sentence or a block).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnitAnalysis {
    pub index: usize,
    pub text: String,
    pub role: Role,
    pub confidence: f32,
    pub cue: Option<String>,
    /// A hedge word, when the sentence is qualified ("might", "perhaps", …).
    pub hedge: Option<String>,
    /// An attribution phrase, when the sentence reports someone else ("according to").
    pub attribution: Option<String>,
}

/// A logical flow between two units.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FlowEdge {
    pub from: usize,
    pub to: usize,
    pub kind: FlowKind,
    pub verb: String,
    pub passive: String,
    pub cue: String,
    pub confidence: f32,
}

impl FlowEdge {
    pub fn reason(&self) -> String {
        format!("{} (the flow reads “{}”)", self.verb, self.cue)
    }
}

/// One recognised macro structure with its confidence and participant spans.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StructureMatch {
    pub kind: StructureKind,
    pub confidence: f32,
    pub units: Vec<usize>,
    pub cues: Vec<String>,
}

/// The note-level skeleton: dominant structure + the role sequence.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Skeleton {
    pub structure: StructureKind,
    pub confidence: f32,
    pub roles: Vec<Role>,
    pub summary: String,
}

/// The full analysis of a text or a run of blocks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Discourse {
    pub units: Vec<UnitAnalysis>,
    pub flows: Vec<FlowEdge>,
    /// Ranked structures (best first); always ends with `Plain`.
    pub structures: Vec<StructureMatch>,
    pub skeleton: Skeleton,
}

impl Discourse {
    pub fn dominant(&self) -> StructureKind {
        self.skeleton.structure
    }

    pub fn flows_from(&self, index: usize) -> Vec<&FlowEdge> {
        self.flows.iter().filter(|f| f.from == index).collect()
    }
}

/// The tone a sentence opens with: a leading contrastive or concessive
/// connective (`but`, `yet`, `however`, `though`, `still`, `although`, …),
/// as it reads in the text. `None` when the sentence opens plainly.
///
/// W98 — the tone shift: a line that opens this way opposes what came before
/// even when the rest of it is a question.
pub fn leading_tone_cue(text: &str) -> Option<&'static str> {
    let lower = normalise(text);
    first_start(&lower, START_CONTRAST).or_else(|| first_start(&lower, START_CONCESSION))
}

// ---------------------------------------------------------------------------
// Cue lexicons
// ---------------------------------------------------------------------------

const TWO_SIDED_A: &[&str] = &["on the one hand", "on one hand", "for one thing", "first of all, one could"];
const TWO_SIDED_B: &[&str] = &["on the other hand", "on the other", "for another"];

const START_CONTRAST: &[&str] = &[
    "however",
    "nevertheless",
    "nonetheless",
    "in contrast",
    "by contrast",
    "conversely",
    "that said",
    "on the flip side",
    "even so",
    "all the same",
    "whereas",
    "yet",
    "but",
    "instead",
    "rather",
    "still",
];
const START_CONCESSION: &[&str] = &[
    "although",
    "though",
    "even though",
    "despite",
    "in spite of",
    "granted",
    "admittedly",
    "while it is true",
    "it is true that",
    "to be sure",
];
const START_SIGNPOST: &[&str] = &[
    "in conclusion",
    "to conclude",
    "in summary",
    "to sum up",
    "in short",
    "all in all",
    "all things considered",
    "overall",
    "on balance",
    "on the whole",
    "the upshot",
];
const START_RESULT: &[&str] = &[
    "therefore",
    "thus",
    "hence",
    "consequently",
    "as a result",
    "accordingly",
    "for this reason",
    "it follows that",
    "that means",
    "this means",
    "we can conclude",
    "so,",
    "so ",
];
const START_REASON: &[&str] = &[
    "because",
    "since",
    "given that",
    "given",
    "due to",
    "owing to",
    "for the reason that",
    "seeing that",
    "now that",
    "in that",
];
const START_CONDITION: &[&str] = &[
    "if",
    "unless",
    "provided that",
    "provided",
    "whenever",
    "assuming",
    "on condition that",
    "in case",
    "only if",
    "as long as",
];
const START_ATTRIBUTION: &[&str] = &[
    "according to",
    "as noted by",
    "as argued by",
    "as put by",
    "in the words of",
];
const START_PROBLEM: &[&str] = &[
    "the problem",
    "a problem",
    "the issue",
    "a issue",
    "the trouble",
    "the challenge",
    "the difficulty",
    "the catch",
    "the drawback",
    "the downside",
    "the risk",
    "the weakness",
    "the flaw",
    "the failure",
];
const START_SOLUTION: &[&str] = &[
    "the solution",
    "a solution",
    "the answer",
    "the fix",
    "to solve",
    "to fix",
    "to address",
    "one solution",
    "the way to",
    "one way",
    "a better approach",
    "the remedy",
    "the key is",
    "we should",
    "we can solve",
    "we can fix",
];
const START_EXAMPLE: &[&str] = &[
    "for example",
    "for instance",
    "e.g.",
    "e.g.,",
    "as an example",
    "to illustrate",
    "a case in point",
    "such as",
    "consider",
    "take the case",
    "as in",
];
const START_SEQUENCE: &[&str] = &[
    "first",
    "firstly",
    "second",
    "secondly",
    "third",
    "thirdly",
    "fourth",
    "then",
    "next",
    "after that",
    "subsequently",
    "finally",
    "lastly",
    "at last",
    "to begin with",
    "to start",
    "step",
];

const MID_CAUSAL: &[&str] = &[
    "leads to",
    "lead to",
    "led to",
    "leading to",
    "results in",
    "result in",
    "resulted in",
    "causes",
    "caused",
    "cause",
    "causes the",
    "produces",
    "produced",
    "gives rise to",
    "give rise to",
    "gave rise to",
    "brings about",
    "bring about",
    "triggers",
    "drives",
    "driving",
    "ends up",
    "ends in",
    "leads us to",
    "leads directly to",
];
const MID_CONCLUSION: &[&str] = &[
    "therefore",
    "thus",
    "hence",
    "consequently",
    "as a result",
    "so that",
    "which means",
    "means that",
    "it follows that",
    "we can conclude",
    "this means",
    "in turn",
    "for this reason",
    "accordingly",
];
const MID_CAUSE: &[&str] = &[
    "because",
    "since",
    "due to",
    "owing to",
    "thanks to",
    "caused by",
    "driven by",
    "stems from",
    "comes from",
    "arises from",
    "results from",
    "follows from",
    "on account of",
    "in response to",
];
const MID_CONTRAST: &[&str] = &[
    "however",
    "but",
    "yet",
    "whereas",
    "in contrast",
    "conversely",
    "nevertheless",
    "nonetheless",
    "on the other hand",
    "instead",
    "rather than",
    "not",
];
const MID_CONCESSION: &[&str] = &[
    "although",
    "even though",
    "despite",
    "in spite of",
    "granted that",
    "albeit",
];
const MID_EXAMPLE: &[&str] = &[
    "for example",
    "for instance",
    "such as",
    "e.g.",
    "including",
    "namely",
    "a case in point",
    "to illustrate",
    "as in",
    "like",
];
const MID_ATTRIBUTION: &[&str] = &[
    "according to",
    "argues that",
    "argued that",
    "claims that",
    "claimed that",
    "states that",
    "stated that",
    "notes that",
    "noted that",
    "suggests that",
    "suggested that",
    "contends that",
    "asserts that",
    "maintains that",
    "reports that",
    "writes that",
    "says that",
    "observes that",
];
const PROBLEM_WORDS: &[&str] = &[
    "problem",
    "problems",
    "issue",
    "issues",
    "challenge",
    "challenges",
    "difficulty",
    "difficulties",
    "trouble",
    "drawback",
    "drawbacks",
    "downside",
    "limitation",
    "limitations",
    "risk",
    "risks",
    "weakness",
    "weaknesses",
    "shortcoming",
    "shortcomings",
    "obstacle",
    "obstacles",
    "fails",
    "failing",
    "broken",
    "struggle",
    "struggles",
    "struggling",
    "outage",
    "crash",
    "crashes",
    "crashed",
    "bottleneck",
    "bottlenecks",
    "inefficient",
    "slow",
];
const SOLUTION_WORDS: &[&str] = &[
    "solution",
    "solutions",
    "solve",
    "solves",
    "solved",
    "fix",
    "fixes",
    "fixed",
    "resolve",
    "resolves",
    "resolved",
    "remedy",
    "address",
    "addresses",
    "mitigate",
    "mitigates",
    "overcome",
    "overcomes",
    "improve",
    "improves",
    "countermeasure",
    "workaround",
    "approach works",
    "better approach",
];
const HEDGES: &[&str] = &[
    "might",
    "may",
    "perhaps",
    "possibly",
    "probably",
    "tends to",
    "tend to",
    "arguably",
    "seems to",
    "appear to",
    "appears to",
    "likely",
    "roughly",
    "somewhat",
    "partly",
    "in general",
    "usually",
    "often",
    "it could be",
];
const FINITE_VERBS: &[&str] = &[
    "is", "are", "was", "were", "am", "be", "been", "being", "has", "have", "had", "do", "does",
    "did", "can", "could", "will", "would", "should", "may", "might", "must", "shall", "means",
    "gives", "needs", "becomes", "says", "shows", "proves", "requires", "depends", "creates",
    "produces", "leads", "follows", "holds", "keeps", "turns", "grows", "dies", "lives", "works",
    "fails", "wins", "loses", "opens", "closes", "moves", "stands", "sits", "runs", "walks",
    "thinks", "knows", "sees", "finds", "takes", "brings", "builds", "breaks", "changes",
    "connects", "links", "forms", "serves", "uses", "calls", "asks", "answers", "argues",
    "claims", "supports", "opposes", "questions", "defines", "makes", "seems", "looks", "feels",
    "wants", "tries", "starts", "ends", "stays", "remains", "appears", "matters", "counts",
    "causes", "results", "increases", "reduces", "improves", "hurts", "helps", "creates",
    "prevents", "allows", "enables", "requires", "protects", "damages", "raises", "lowers",
];

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

fn normalise(text: &str) -> String {
    let mut s = text.trim().to_string();
    // Strip leading list markers, quote marks and emphasis delimiters.
    loop {
        let before = s.len();
        s = s
            .trim_start_matches(|c: char| {
                c.is_whitespace()
                    || matches!(c, '-' | '*' | '•' | '#' | '>' | '"' | '\'' | '(' | '[' | '—')
            })
            .to_string();
        if s.len() == before {
            break;
        }
    }
    // Numbered step markers (`1. `, `2) `).
    let digits = s.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits > 0 && digits <= 2 {
        let rest = &s[digits..];
        if rest.starts_with(". ") || rest.starts_with(") ") || rest == "." || rest == ")" {
            s = rest[1..].trim_start().to_string();
        }
    }
    let s = s
        .replace(['’', '‘'], "'")
        .replace(['“', '”'], "\"")
        .replace('—', " ")
        .replace("–", " ");
    let mut out = String::with_capacity(s.len());
    let mut last_space = false;
    for c in s.chars() {
        if c.is_whitespace() {
            if !last_space {
                out.push(' ');
            }
            last_space = true;
        } else {
            out.push(c);
            last_space = false;
        }
    }
    out.trim().to_lowercase()
}

fn starts_phrase(s: &str, phrase: &str) -> bool {
    if !s.starts_with(phrase) {
        return false;
    }
    match s[phrase.len()..].chars().next() {
        None => true,
        Some(c) => !c.is_alphanumeric(),
    }
}

/// Longest matching start cue in `phrases`.
fn first_start<'a>(s: &str, phrases: &[&'a str]) -> Option<&'a str> {
    let mut best: Option<&'a str> = None;
    for p in phrases {
        if starts_phrase(s, p) && best.is_none_or(|b| p.len() > b.len()) {
            best = Some(p);
        }
    }
    best
}

fn contains_phrase(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let before_ok = haystack[..abs]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric());
        let after_ok = haystack[abs + needle.len()..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric());
        if before_ok && after_ok {
            return true;
        }
        start = abs + needle.len().max(1);
        if start >= haystack.len() {
            break;
        }
    }
    false
}

fn first_containing<'a>(s: &str, phrases: &[&'a str]) -> Option<&'a str> {
    let mut best: Option<&'a str> = None;
    for p in phrases {
        if contains_phrase(s, p) && best.is_none_or(|b| p.len() > b.len()) {
            best = Some(p);
        }
    }
    best
}

fn has_finite_verb(lower: &str) -> bool {
    for token in lower.split(|c: char| !c.is_alphanumeric() && c != '\'') {
        if token.is_empty() {
            continue;
        }
        if FINITE_VERBS.contains(&token) {
            return true;
        }
        if token.len() > 3
            && token.ends_with('s')
            && !token.ends_with("ss")
            && !token.ends_with("us")
            && !token.ends_with("is")
        {
            return true;
        }
        if token.len() > 4 && token.ends_with("ed") {
            return true;
        }
    }
    false
}

fn has_comma_clause(lower: &str) -> bool {
    match lower.find(',') {
        Some(idx) => lower[idx + 1..].split_whitespace().count() >= 2,
        None => false,
    }
}

/// Strong definition pattern: "X means …", "X refers to …", "X is defined as …".
fn definition_strong(lower: &str) -> Option<&'static str> {
    for phrase in [
        " is defined as ",
        " is defined by ",
        " refers to ",
        " is called ",
        " is known as ",
        " means ",
        " denotes ",
        " stands for ",
        " is when ",
        " are when ",
        " is what ",
    ] {
        if lower.contains(phrase) {
            return Some(phrase);
        }
    }
    if let Some((term, _)) = lower.split_once(" is a ") {
        if !term.trim().is_empty() && term.split_whitespace().count() <= 4 && !has_finite_verb(term) {
            return Some(" is a ");
        }
    }
    if let Some((term, _)) = lower.split_once(" is an ") {
        if !term.trim().is_empty() && term.split_whitespace().count() <= 4 && !has_finite_verb(term) {
            return Some(" is an ");
        }
    }
    if let Some((term, _)) = lower.split_once(" is the ") {
        if !term.trim().is_empty() && term.split_whitespace().count() <= 4 && !has_finite_verb(term) {
            return Some(" is the ");
        }
    }
    if let Some((term, _)) = lower.split_once(" are ") {
        if !term.trim().is_empty() && term.split_whitespace().count() <= 3 && !has_finite_verb(term) {
            return Some(" are ");
        }
    }
    None
}

/// The defined term of a definition sentence ("resilience is …" → "resilience").
fn defined_term(lower: &str) -> Option<String> {
    for sep in [
        " is defined as ",
        " refers to ",
        " is called ",
        " means ",
        " denotes ",
        " stands for ",
        " is a ",
        " is an ",
        " is the ",
        " are ",
        " : ",
        " = ",
    ] {
        if let Some(idx) = lower.find(sep) {
            let left = lower[..idx].trim();
            if !left.is_empty() && left.split_whitespace().count() <= 5 {
                return Some(left.to_string());
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Unit classification
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct Cues {
    two_sided_a: bool,
    two_sided_b: bool,
    contrast: Option<&'static str>,
    concession: Option<&'static str>,
    signpost: Option<&'static str>,
    result: Option<&'static str>,
    reason: Option<&'static str>,
    condition: Option<&'static str>,
    attribution: Option<&'static str>,
    problem: bool,
    solution: bool,
    example: Option<&'static str>,
    step: Option<&'static str>,
    mid_causal: Option<&'static str>,
    mid_conclusion: Option<&'static str>,
    mid_cause: Option<&'static str>,
    mid_contrast: Option<&'static str>,
    mid_concession: Option<&'static str>,
    mid_example: Option<&'static str>,
    mid_attribution: Option<&'static str>,
    definition: Option<&'static str>,
    weak_definition: bool,
    question: bool,
    hedge: Option<&'static str>,
    numbered: bool,
}

fn gather_cues(lower: &str, raw_trimmed: &str) -> Cues {
    let two_sided_a = first_start(lower, TWO_SIDED_A).is_some();
    let two_sided_b = first_start(lower, TWO_SIDED_B).is_some();
    let contrast_start = first_start(lower, START_CONTRAST);
    let concession_start = first_start(lower, START_CONCESSION);
    let signpost = first_start(lower, START_SIGNPOST);
    let result_start = first_start(lower, START_RESULT);
    let reason_start = first_start(lower, START_REASON);
    let condition = first_start(lower, START_CONDITION);
    let attribution_start = first_start(lower, START_ATTRIBUTION);
    let problem_start = first_start(lower, START_PROBLEM).is_some();
    let solution_start = first_start(lower, START_SOLUTION).is_some();
    let example_start = first_start(lower, START_EXAMPLE);
    let step_start = first_start(lower, START_SEQUENCE);
    let numbered = numbered_step(raw_trimmed);
    let mid_causal = first_containing(lower, MID_CAUSAL);
    let mid_conclusion = first_containing(lower, MID_CONCLUSION);
    let mid_cause = first_containing(lower, MID_CAUSE);
    let mid_contrast = first_containing(lower, MID_CONTRAST);
    let mid_concession = first_containing(lower, MID_CONCESSION);
    let mid_example = first_containing(lower, MID_EXAMPLE);
    let mid_attribution = first_containing(lower, MID_ATTRIBUTION);
    let definition = definition_strong(lower);
    let weak_definition = definition.is_none()
        && (contains_phrase(lower, " is a ") || contains_phrase(lower, " is an "));
    let question = raw_trimmed.trim_end().ends_with('?');
    let hedge = first_containing(lower, HEDGES);
    let problem = problem_start
        || matches!(first_containing(lower, PROBLEM_WORDS), Some(w) if !matches!(w, "slow" | "risk" | "risks"));
    let solution = solution_start
        || first_containing(lower, SOLUTION_WORDS).is_some();

    Cues {
        two_sided_a,
        two_sided_b,
        contrast: contrast_start,
        concession: concession_start,
        signpost,
        result: result_start,
        reason: reason_start,
        condition,
        attribution: attribution_start.or(mid_attribution),
        problem,
        solution,
        example: example_start.or(mid_example),
        step: step_start,
        mid_causal,
        mid_conclusion,
        mid_cause,
        mid_contrast,
        mid_concession,
        mid_example,
        mid_attribution,
        definition,
        weak_definition,
        question,
        hedge,
        numbered,
    }
}

fn numbered_step(raw: &str) -> bool {
    let t = raw.trim_start();
    let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 || digits > 2 {
        return false;
    }
    let rest = &t[digits..];
    (rest.starts_with(". ") || rest.starts_with(") ")) && rest.len() > 2
}

struct Classified {
    role: Role,
    confidence: f32,
    cue: Option<&'static str>,
}

fn classify(
    lower: &str,
    raw_trimmed: &str,
    cues: &Cues,
    prev_role: Option<Role>,
    prev_question: bool,
) -> Classified {
    // W98 — a sentence that opens with a contrastive connective shifts the
    // tone, and it does so even when it is a question: "but, is it even
    // useful in the end?" opposes what came before and asks at the same time.
    if cues.two_sided_a {
        return Classified { role: Role::Contrast, confidence: 0.88, cue: Some("on the one hand") };
    }
    if cues.two_sided_b {
        return Classified { role: Role::Contrast, confidence: 0.88, cue: Some("on the other hand") };
    }
    if let Some(c) = cues.contrast {
        return Classified { role: Role::Contrast, confidence: 0.85, cue: Some(c) };
    }
    if let Some(c) = cues.concession {
        return Classified { role: Role::Concession, confidence: 0.84, cue: Some(c) };
    }
    if cues.question {
        return Classified { role: Role::Question, confidence: 0.92, cue: Some("?") };
    }
    if let Some(c) = cues.signpost {
        return Classified { role: Role::Conclusion, confidence: 0.86, cue: Some(c) };
    }
    if let Some(c) = cues.result {
        return Classified { role: Role::Result, confidence: 0.86, cue: Some(c) };
    }
    if let Some(c) = cues.mid_conclusion {
        return Classified { role: Role::Result, confidence: 0.82, cue: Some(c) };
    }
    if let Some(c) = cues.mid_causal {
        return Classified { role: Role::Result, confidence: 0.84, cue: Some(c) };
    }
    if prev_question {
        return Classified { role: Role::Answer, confidence: 0.82, cue: None };
    }
    if let Some(c) = cues.reason {
        return Classified { role: Role::Premise, confidence: 0.85, cue: Some(c) };
    }
    if let Some(c) = cues.mid_cause {
        return Classified { role: Role::Premise, confidence: 0.74, cue: Some(c) };
    }
    if let Some(c) = cues.condition {
        return Classified { role: Role::Condition, confidence: 0.82, cue: Some(c) };
    }
    if let Some(c) = cues.attribution {
        return Classified { role: Role::Attribution, confidence: 0.8, cue: Some(c) };
    }
    if cues.problem {
        return Classified { role: Role::Problem, confidence: 0.8, cue: Some("problem") };
    }
    if cues.solution {
        return Classified { role: Role::Solution, confidence: 0.8, cue: Some("solution") };
    }
    if let Some(c) = cues.definition {
        return Classified { role: Role::Definition, confidence: 0.8, cue: Some(c) };
    }
    if let Some(c) = cues.mid_contrast {
        // Never treat the first clause as contrast when it has no prior claim to oppose.
        if prev_role.is_some() {
            return Classified { role: Role::Contrast, confidence: 0.72, cue: Some(c) };
        }
    }
    if let Some(c) = cues.mid_concession {
        return Classified { role: Role::Concession, confidence: 0.72, cue: Some(c) };
    }
    if let Some(c) = cues.mid_example {
        return Classified { role: Role::Example, confidence: 0.76, cue: Some(c) };
    }
    if let Some(c) = cues.step {
        return Classified { role: Role::Step, confidence: 0.82, cue: Some(c) };
    }
    if cues.numbered {
        return Classified { role: Role::Step, confidence: 0.84, cue: Some("numbered step") };
    }
    if has_finite_verb(lower) {
        return Classified { role: Role::Claim, confidence: 0.5, cue: None };
    }
    let _ = raw_trimmed;
    Classified { role: Role::Plain, confidence: 0.42, cue: None }
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

fn analyse_units_inner(texts: &[String], raw_text: &str) -> Discourse {
    let mut units: Vec<UnitAnalysis> = Vec::with_capacity(texts.len());
    let mut cues_list: Vec<Cues> = Vec::with_capacity(texts.len());
    let mut prev_role: Option<Role> = None;
    let mut prev_question = false;

    for (index, text) in texts.iter().enumerate() {
        let trimmed = text.trim();
        let lower = normalise(trimmed);
        let cues = gather_cues(&lower, trimmed);
        let c = classify(&lower, trimmed, &cues, prev_role, prev_question);
        units.push(UnitAnalysis {
            index,
            text: trimmed.to_string(),
            role: c.role,
            confidence: c.confidence,
            cue: c.cue.map(|s| s.to_string()),
            hedge: cues.hedge.map(|s| s.to_string()),
            attribution: cues.attribution.map(|s| s.to_string()),
        });
        // A contrastive question ("but, is it useful?") still asks.
        prev_question = cues.question;
        prev_role = Some(c.role);
        cues_list.push(cues);
    }

    let flows = infer_flows(units.as_slice(), cues_list.as_slice());
    let structures = detect_structures(units.as_slice(), cues_list.as_slice(), raw_text);
    let top = structures
        .first()
        .cloned()
        .unwrap_or(StructureMatch {
            kind: StructureKind::Plain,
            confidence: 0.8,
            units: Vec::new(),
            cues: Vec::new(),
        });
    let structure = if top.kind == StructureKind::Plain || top.confidence >= 0.5 {
        top.kind
    } else {
        StructureKind::Plain
    };
    let confidence = if structure == StructureKind::Plain {
        0.8f32
    } else {
        top.confidence
    };
    let roles: Vec<Role> = units.iter().map(|u| u.role).collect();
    let summary = roles
        .iter()
        .map(|r| r.as_str())
        .collect::<Vec<_>>()
        .join(" → ");
    let skeleton = Skeleton { structure, confidence: round2(confidence), roles, summary };

    Discourse { units, flows, structures, skeleton }
}

fn round2(v: f32) -> f32 {
    (v * 100.0).round() / 100.0
}

fn infer_flows(units: &[UnitAnalysis], cues: &[Cues]) -> Vec<FlowEdge> {
    let mut flows: Vec<FlowEdge> = Vec::new();
    let mut seen: HashSet<(usize, usize, FlowKind)> = HashSet::new();
    let mut push = |flows: &mut Vec<FlowEdge>, from: usize, to: usize, kind: FlowKind, cue: &str, confidence: f32| {
        if from == to || from >= units.len() || to >= units.len() {
            return;
        }
        if !seen.insert((from, to, kind)) {
            return;
        }
        flows.push(FlowEdge {
            from,
            to,
            kind,
            verb: kind.verb().to_string(),
            passive: kind.passive().to_string(),
            cue: cue.to_string(),
            confidence: round2(confidence),
        });
    };

    let mut last_substantive: Option<usize> = None;
    let mut one_hand: Option<usize> = None;
    let mut last_question: Option<usize> = None;
    let mut last_problem: Option<usize> = None;
    let mut last_step: Option<usize> = None;
    let mut last_concession: Option<usize> = None;
    let mut substantive_so_far: Vec<usize> = Vec::new();

    for (i, unit) in units.iter().enumerate() {
        let cue = cues[i];
        let text_lower = normalise(&unit.text);
        match unit.role {
            Role::Contrast => {
                if cue.two_sided_a {
                    one_hand = Some(i);
                }
                if cue.two_sided_b {
                    if let Some(a) = one_hand {
                        push(&mut flows, i, a, FlowKind::Contrasts, "on the other hand", 0.9);
                    } else if let Some(prev) = last_substantive {
                        push(&mut flows, i, prev, FlowKind::Contrasts, "on the other hand", 0.82);
                    }
                } else if let Some(c) = cue.contrast.or(cue.mid_contrast) {
                    if let Some(prev) = last_substantive {
                        let mut conf = 0.82;
                        if last_concession == Some(prev) {
                            conf = 0.86;
                        }
                        push(&mut flows, i, prev, FlowKind::Contrasts, c, conf);
                    }
                } else if let Some(prev) = last_substantive {
                    push(&mut flows, i, prev, FlowKind::Contrasts, "contrast", 0.7);
                }
                if cue.question {
                    last_question = Some(i);
                }
            }
            Role::Concession => {
                // The rebuttal that follows points back at the concession.
                last_concession = Some(i);
                if let Some(prev) = last_substantive {
                    push(&mut flows, i, prev, FlowKind::Concedes, cue.concession.unwrap_or("though"), 0.8);
                }
            }
            Role::Result => {
                let c = cue
                    .result
                    .or(cue.mid_conclusion)
                    .or(cue.mid_causal)
                    .unwrap_or("therefore");
                if let Some(prev) = last_substantive {
                    push(&mut flows, prev, i, FlowKind::Causes, c, 0.85);
                }
            }
            Role::Premise => {
                let c = cue.reason.or(cue.mid_cause).unwrap_or("because");
                // A bare reason block ("Because the cache misses.") leads into the next unit;
                // a `Because X, Y.` sentence carries its own conclusion internally.
                let embedded = has_comma_clause(&text_lower);
                if !embedded && i + 1 < units.len() {
                    push(&mut flows, i, i + 1, FlowKind::Causes, c, 0.82);
                }
            }
            Role::Conclusion => {
                let c = cue.signpost.unwrap_or("overall");
                let mut sources: Vec<usize> = Vec::new();
                if let Some(a) = one_hand {
                    sources.push(a);
                }
                if let Some(prev) = last_substantive {
                    if !sources.contains(&prev) {
                        sources.push(prev);
                    }
                }
                if sources.is_empty() {
                    sources = substantive_so_far.iter().rev().take(2).copied().collect();
                    sources.reverse();
                }
                for src in sources {
                    push(&mut flows, src, i, FlowKind::Causes, c, 0.84);
                }
            }
            Role::Example => {
                let c = cue.mid_example.or(cue.example).unwrap_or("for example");
                if let Some(prev) = last_substantive {
                    push(&mut flows, i, prev, FlowKind::Illustrates, c, 0.8);
                }
            }
            Role::Definition => {
                if let Some(term) = defined_term(&text_lower) {
                    let term_tokens: Vec<&str> = term.split_whitespace().filter(|w| w.len() > 3).collect();
                    for prev in substantive_so_far.iter().rev() {
                        let prev_lower = normalise(&units[*prev].text);
                        if term_tokens.iter().any(|t| contains_phrase(&prev_lower, t)) {
                            push(&mut flows, i, *prev, FlowKind::Defines, "means", 0.82);
                            break;
                        }
                    }
                }
            }
            Role::Question => {
                last_question = Some(i);
            }
            Role::Answer => {
                if let Some(q) = last_question.take() {
                    push(&mut flows, i, q, FlowKind::Answers, "answers", 0.92);
                } else if let Some(prev) = last_substantive {
                    push(&mut flows, prev, i, FlowKind::Supports, "answers", 0.66);
                }
            }
            Role::Step => {
                if let Some(prev) = last_step {
                    push(&mut flows, prev, i, FlowKind::Sequences, cue.step.unwrap_or("then"), 0.78);
                }
                last_step = Some(i);
            }
            Role::Problem => {
                last_problem = Some(i);
            }
            Role::Solution => {
                if let Some(problem) = last_problem.take() {
                    push(&mut flows, problem, i, FlowKind::Causes, "solution", 0.78);
                }
            }
            Role::Condition => {
                let embedded = has_comma_clause(&text_lower);
                if !embedded && i + 1 < units.len() {
                    push(&mut flows, i, i + 1, FlowKind::Supports, cue.condition.unwrap_or("if"), 0.76);
                }
            }
            Role::Attribution => {
                if i + 1 < units.len() {
                    push(&mut flows, i, i + 1, FlowKind::Supports, cue.attribution.unwrap_or("according to"), 0.66);
                }
            }
            Role::Claim | Role::Plain => {}
        }
        if unit.role.is_substantive() {
            last_substantive = Some(i);
            substantive_so_far.push(i);
        }
        if unit.role != Role::Concession {
            // a concession stays relevant until a contrast answers it
            if unit.role == Role::Contrast {
                last_concession = None;
            }
        }
    }
    // A step before a substantive unit is a weak support link ("first …", "then …").
    flows.sort_by(|a, b| a.from.cmp(&b.from).then_with(|| a.to.cmp(&b.to)));
    flows
}

fn detect_structures(units: &[UnitAnalysis], cues: &[Cues], raw_text: &str) -> Vec<StructureMatch> {
    let mut out: Vec<StructureMatch> = Vec::new();

    let count = |f: fn(&Cues) -> bool| cues.iter().filter(|c| f(c)).count();
    let two_a = cues.iter().filter(|c| c.two_sided_a).count();
    let two_b = cues.iter().filter(|c| c.two_sided_b).count();
    let contrast = count(|c| {
        c.contrast.is_some() || c.mid_contrast.is_some() || c.two_sided_b
    });
    let concession = count(|c| c.concession.is_some() || c.mid_concession.is_some());
    let cause_reason = count(|c| c.reason.is_some() || c.mid_cause.is_some());
    let result = count(|c| c.result.is_some() || c.mid_conclusion.is_some());
    let mid_causal = count(|c| c.mid_causal.is_some());
    let condition = count(|c| c.condition.is_some());
    let definition = cues.iter().filter(|c| c.definition.is_some() || c.weak_definition).count();
    let example = count(|c| c.example.is_some());
    let sequence = cues.iter().filter(|c| c.step.is_some() || c.numbered).count();
    let signpost = count(|c| c.signpost.is_some());
    let question = count(|c| c.question);
    let problem = cues.iter().filter(|c| c.problem).count();
    let solution = cues.iter().filter(|c| c.solution).count();
    let attribution = cues
        .iter()
        .filter(|c| c.attribution.is_some() || c.mid_attribution.is_some())
        .count();
    let answer_units = units.iter().filter(|u| u.role == Role::Answer).count();
    let premise_units = units
        .iter()
        .filter(|u| matches!(u.role, Role::Claim | Role::Premise | Role::Definition | Role::Example))
        .count();
    let result_units = units.iter().filter(|u| u.role == Role::Result).count();
    let first_result = units.iter().position(|u| u.role == Role::Result);
    let substantive_before_result = first_result
        .map(|i| {
            units[..i]
                .iter()
                .filter(|u| u.role.is_substantive() || matches!(u.role, Role::Problem | Role::Step))
                .count()
        })
        .unwrap_or(0);

    let mut push = |kind: StructureKind, confidence: f32, unit_ids: Vec<usize>, cue_list: Vec<String>| {
        let conf = round2(confidence.clamp(0.0, 0.99));
        out.push(StructureMatch { kind, confidence: conf, units: unit_ids, cues: cue_list });
    };

    // Causal chain: causes, causal verbs and consequences chained together.
    if mid_causal > 0 && (cause_reason + result) > 0 {
        let conf = 0.62
            + 0.08 * ((cause_reason + result + mid_causal - 1).min(4) as f32)
            + if cause_reason > 0 && result > 0 { 0.06 } else { 0.0 };
        let mut cl: Vec<String> = Vec::new();
        cl.push("cause".into());
        cl.push("leads to".into());
        if result > 0 {
            cl.push("therefore".into());
        }
        let ids: Vec<usize> = units
            .iter()
            .filter(|u| matches!(u.role, Role::Premise | Role::Result))
            .map(|u| u.index)
            .collect();
        push(StructureKind::CausalChain, conf, ids, cl);
    } else if result_units > 0 && cause_reason > 0 {
        // Premise → conclusion without a mid-sentence causal verb.
        let conf = 0.6 + 0.08 * ((cause_reason + result_units - 1).min(3) as f32);
        push(
            StructureKind::PremiseConclusion,
            conf,
            units
                .iter()
                .filter(|u| matches!(u.role, Role::Premise | Role::Result | Role::Conclusion))
                .map(|u| u.index)
                .collect(),
            vec!["because".into(), "therefore".into()],
        );
    } else if result_units > 0 && substantive_before_result >= 1 {
        // Claims followed by a "therefore / thus / hence" conclusion.
        let conf = 0.56 + 0.06 * ((result_units + substantive_before_result - 1).min(3) as f32);
        push(
            StructureKind::PremiseConclusion,
            conf,
            units
                .iter()
                .filter(|u| matches!(u.role, Role::Claim | Role::Premise | Role::Result | Role::Conclusion))
                .map(|u| u.index)
                .collect(),
            vec!["premises".into(), "therefore".into()],
        );
    }

    // Two-sided argument.
    if two_a > 0 && two_b > 0 {
        let conf = 0.86 + if signpost > 0 { 0.08 } else { 0.0 };
        push(
            StructureKind::TwoSided,
            conf,
            units
                .iter()
                .filter(|u| matches!(u.role, Role::Contrast | Role::Conclusion | Role::Result))
                .map(|u| u.index)
                .collect(),
            vec!["on the one hand".into(), "on the other hand".into()]
                .into_iter()
                .chain(if signpost > 0 { Some("overall".to_string()) } else { None })
                .collect(),
        );
    } else if two_b > 0 && (contrast >= 2 || signpost > 0) {
        push(
            StructureKind::TwoSided,
            if signpost > 0 { 0.7 } else { 0.56 },
            units.iter().filter(|u| u.role == Role::Contrast).map(|u| u.index).collect(),
            vec!["on the other hand".into()],
        );
    }

    // Concession → rebuttal. `Although X, Y.` carries both halves in one sentence.
    let inline_concessions = units
        .iter()
        .filter(|u| {
            starts_phrase(&normalise(&u.text), "although")
                || starts_phrase(&normalise(&u.text), "though")
                || starts_phrase(&normalise(&u.text), "even though")
                || starts_phrase(&normalise(&u.text), "despite")
                || starts_phrase(&normalise(&u.text), "in spite of")
        })
        .filter(|u| has_comma_clause(&normalise(&u.text)))
        .count();
    if concession > 0 && (contrast > 0 || inline_concessions > 0) {
        let conf = 0.62
            + 0.06 * (contrast.min(2) as f32)
            + if signpost > 0 { 0.04 } else { 0.0 }
            + if inline_concessions > 0 && contrast == 0 { 0.02 } else { 0.0 };
        push(
            StructureKind::ConcessionRebuttal,
            conf,
            units
                .iter()
                .filter(|u| matches!(u.role, Role::Concession | Role::Contrast))
                .map(|u| u.index)
                .collect(),
            vec!["although".into(), "but".into()],
        );
    }

    // Problem → solution.
    if problem > 0 && solution > 0 {
        let conf = 0.68 + 0.06 * ((problem + solution - 1).min(2) as f32);
        push(
            StructureKind::ProblemSolution,
            conf,
            units
                .iter()
                .filter(|u| matches!(u.role, Role::Problem | Role::Solution))
                .map(|u| u.index)
                .collect(),
            vec!["problem".into(), "solution".into()],
        );
    }

    // Definition → example → claim.
    if definition > 0 && example > 0 {
        let after_example_claim = units.iter().enumerate().any(|(i, _u)| {
            cues.get(i).is_some_and(|c| c.example.is_some())
                && units[i + 1..].iter().any(|v| v.role.is_substantive())
        });
        let conf = 0.62 + if after_example_claim { 0.08 } else { 0.0 };
        push(
            StructureKind::DefinitionExampleClaim,
            conf,
            units
                .iter()
                .filter(|u| matches!(u.role, Role::Definition | Role::Example | Role::Claim | Role::Result))
                .map(|u| u.index)
                .collect(),
            vec!["means".into(), "for example".into()],
        );
    }

    // Question → answer.
    if question > 0 && (answer_units > 0 || units.iter().any(|u| u.role == Role::Answer)) {
        push(
            StructureKind::QuestionAnswer,
            0.68 + 0.08 * answer_units.min(2) as f32,
            units
                .iter()
                .filter(|u| matches!(u.role, Role::Question | Role::Answer))
                .map(|u| u.index)
                .collect(),
            vec!["?".into(), "answer".into()],
        );
    }

    // Sequence of steps.
    if sequence >= 2 {
        let conf = 0.6 + 0.07 * ((sequence.min(4) - 2) as f32);
        push(
            StructureKind::Sequence,
            conf,
            units.iter().filter(|u| u.role == Role::Step).map(|u| u.index).collect(),
            vec!["first".into(), "then".into()],
        );
    }

    // List: bullets or a colon-then-enumeration.
    let bullet_lines = raw_text
        .lines()
        .filter(|l| {
            let t = l.trim_start();
            t.starts_with("- ") || t.starts_with("* ") || t.starts_with("• ")
        })
        .count();
    let colon_list = raw_text.lines().any(|l| {
        let t = l.trim();
        match t.find(':') {
            Some(idx) => t[idx + 1..].matches(',').count() >= 2,
            None => false,
        }
    });
    if bullet_lines >= 2 {
        push(
            StructureKind::List,
            0.66 + 0.05 * ((bullet_lines - 2).min(3) as f32),
            (0..units.len()).collect(),
            vec!["list".into()],
        );
    } else if colon_list {
        push(StructureKind::List, 0.56, (0..units.len()).collect(), vec!["enumeration".into()]);
    }

    // Extra cue signals that nudge confidence without creating a structure.
    let _ = attribution;
    let _ = condition;
    let _ = premise_units;

    out.sort_by(|a, b| {
        b.confidence
            .partial_cmp(&a.confidence)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| rank(a.kind).cmp(&rank(b.kind)))
    });

    let best = out.first().map(|s| s.confidence).unwrap_or(0.0);
    let plain_conf = if best == 0.0 { 0.8 } else { (0.8 - best * 0.6).max(0.2) };
    out.push(StructureMatch {
        kind: StructureKind::Plain,
        confidence: round2(plain_conf),
        units: Vec::new(),
        cues: Vec::new(),
    });
    out
}

fn rank(kind: StructureKind) -> u8 {
    match kind {
        StructureKind::CausalChain => 0,
        StructureKind::TwoSided => 1,
        StructureKind::PremiseConclusion => 2,
        StructureKind::ConcessionRebuttal => 3,
        StructureKind::ProblemSolution => 4,
        StructureKind::DefinitionExampleClaim => 5,
        StructureKind::QuestionAnswer => 6,
        StructureKind::Sequence => 7,
        StructureKind::List => 8,
        StructureKind::Plain => 9,
    }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Analyse a single sentence on its own (no surrounding context).
pub fn sentence_role(text: &str) -> (Role, f32, Option<String>) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return (Role::Plain, 0.0, None);
    }
    let lower = normalise(trimmed);
    let cues = gather_cues(&lower, trimmed);
    let c = classify(&lower, trimmed, &cues, None, false);
    (c.role, c.confidence, c.cue.map(|s| s.to_string()))
}

/// Split prose into sentences for the flow engine, keeping numbered list
/// markers attached to the step they introduce (`1.` + `Open the file.`).
fn split_for_flow(text: &str) -> Vec<String> {
    let raw = split_sentences(text);
    let mut out: Vec<String> = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        let unit = &raw[i];
        let marker_only = {
            let t = unit.trim();
            let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
            digits > 0 && digits <= 2 && matches!(&t[digits..], "." | ")" | "")
        };
        if marker_only && i + 1 < raw.len() {
            out.push(format!("{} {}", unit.trim(), raw[i + 1].trim()));
            i += 2;
        } else {
            out.push(unit.clone());
            i += 1;
        }
    }
    out
}

/// Analyse a prose passage (sentences split from the text).
pub fn analyse(text: &str) -> Discourse {
    let sentences = split_for_flow(text);
    if sentences.is_empty() {
        return analyse_units_inner(&[], text);
    }
    analyse_units_inner(&sentences, text)
}

/// Analyse a run of blocks as units (one block = one unit).
pub fn analyse_units(units: &[&str]) -> Discourse {
    let owned: Vec<String> = units.iter().map(|u| u.to_string()).collect();
    let raw = owned.join("\n");
    analyse_units_inner(&owned, &raw)
}

/// The note-level skeleton for a passage of prose.
pub fn skeleton(text: &str) -> Skeleton {
    analyse(text).skeleton
}

/// Flow edges between blocks (for the block-link inference engine).
pub fn unit_flows(units: &[&str]) -> Vec<FlowEdge> {
    analyse_units(units).flows
}

// ---------------------------------------------------------------------------
// Connectives
// ---------------------------------------------------------------------------

/// One connective the discourse engine listens for, as it appears in a text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConnectiveUse {
    pub text: String,
    /// The relation the connective signals: cause, result, contrast,
    /// concession, condition, example, sequence, summary, addition.
    pub relation: String,
    pub count: u32,
}

/// Every connective in the engine's own cue lexicons, with how often the text
/// actually uses it. Longest phrase first, non-overlapping, deterministic.
const CONNECTIVES: &[(&str, &str)] = &[
    ("on the other hand", "contrast"),
    ("on the one hand", "contrast"),
    ("all things considered", "summary"),
    ("for the reason that", "cause"),
    ("on condition that", "condition"),
    ("it follows that", "result"),
    ("in spite of", "concession"),
    ("as a result", "result"),
    ("as long as", "condition"),
    ("after that", "sequence"),
    ("in addition", "addition"),
    ("in conclusion", "summary"),
    ("in contrast", "contrast"),
    ("for example", "example"),
    ("for instance", "example"),
    ("in summary", "summary"),
    ("to conclude", "summary"),
    ("to illustrate", "example"),
    ("a case in point", "example"),
    ("on the whole", "summary"),
    ("on balance", "summary"),
    ("all the same", "contrast"),
    ("by contrast", "contrast"),
    ("for this reason", "result"),
    ("it is true that", "concession"),
    ("while it is true", "concession"),
    ("even though", "concession"),
    ("apart from", "contrast"),
    ("in short", "summary"),
    ("to sum up", "summary"),
    ("all in all", "summary"),
    ("the upshot", "summary"),
    ("that said", "contrast"),
    ("even so", "contrast"),
    ("on the flip side", "contrast"),
    ("as an example", "example"),
    ("to be sure", "concession"),
    ("to begin with", "sequence"),
    ("given that", "cause"),
    ("now that", "cause"),
    ("seeing that", "cause"),
    ("due to", "cause"),
    ("owing to", "cause"),
    ("thanks to", "cause"),
    ("caused by", "cause"),
    ("stems from", "cause"),
    ("comes from", "cause"),
    ("arises from", "cause"),
    ("results from", "cause"),
    ("follows from", "cause"),
    ("on account of", "cause"),
    ("in that", "cause"),
    ("leads to", "cause"),
    ("lead to", "cause"),
    ("led to", "cause"),
    ("leading to", "cause"),
    ("results in", "result"),
    ("result in", "result"),
    ("causes", "cause"),
    ("caused", "cause"),
    ("gives rise to", "cause"),
    ("give rise to", "cause"),
    ("brings about", "cause"),
    ("bring about", "cause"),
    ("triggers", "cause"),
    ("ends up", "cause"),
    ("ends in", "cause"),
    ("therefore", "result"),
    ("thus", "result"),
    ("hence", "result"),
    ("consequently", "result"),
    ("accordingly", "result"),
    ("that means", "result"),
    ("this means", "result"),
    ("we can conclude", "result"),
    ("in turn", "result"),
    ("so that", "result"),
    ("which means", "result"),
    ("however", "contrast"),
    ("nevertheless", "contrast"),
    ("nonetheless", "contrast"),
    ("conversely", "contrast"),
    ("whereas", "contrast"),
    ("but", "contrast"),
    ("yet", "contrast"),
    ("instead", "contrast"),
    ("rather than", "contrast"),
    ("although", "concession"),
    ("though", "concession"),
    ("despite", "concession"),
    ("granted", "concession"),
    ("admittedly", "concession"),
    ("albeit", "concession"),
    ("unless", "condition"),
    ("provided that", "condition"),
    ("provided", "condition"),
    ("whenever", "condition"),
    ("assuming", "condition"),
    ("in case", "condition"),
    ("only if", "condition"),
    ("if", "condition"),
    ("such as", "example"),
    ("including", "example"),
    ("namely", "example"),
    ("e.g.", "example"),
    ("firstly", "sequence"),
    ("secondly", "sequence"),
    ("thirdly", "sequence"),
    ("first", "sequence"),
    ("second", "sequence"),
    ("third", "sequence"),
    ("finally", "sequence"),
    ("lastly", "sequence"),
    ("subsequently", "sequence"),
    ("then", "sequence"),
    ("next", "sequence"),
    ("since", "cause"),
    ("because", "cause"),
    ("also", "addition"),
    ("moreover", "addition"),
    ("furthermore", "addition"),
    ("besides", "addition"),
    ("as well as", "addition"),
];

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric()
}

/// Count `phrase` in `working` (already lowercased) with word boundaries and
/// blank the matched spans so longer phrases hide shorter ones inside them.
fn take_phrase(working: &mut [char], phrase: &str) -> u32 {
    let needle: Vec<char> = phrase.chars().collect();
    if needle.is_empty() {
        return 0;
    }
    let mut count = 0u32;
    let mut i = 0usize;
    while i + needle.len() <= working.len() {
        if working[i..i + needle.len()] == needle[..] {
            let before_ok = i == 0 || !is_word_char(working[i - 1]);
            let after = i + needle.len();
            let after_ok = after >= working.len() || !is_word_char(working[after]);
            if before_ok && after_ok {
                for slot in &mut working[i..after] {
                    *slot = '\u{0}';
                }
                count += 1;
                i += needle.len();
                continue;
            }
        }
        i += 1;
    }
    count
}

/// Every connective from the engine's cue lexicons that appears in `text`,
/// counted. Sorted by frequency, then alphabetically.
pub fn connectives_used(text: &str) -> Vec<ConnectiveUse> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    let lower = normalise(text).replace('\u{0}', " ");
    let mut working: Vec<char> = lower.chars().collect();
    let mut phrases: Vec<(&str, &str)> = CONNECTIVES.to_vec();
    phrases.sort_by(|a, b| b.0.chars().count().cmp(&a.0.chars().count()).then(a.0.cmp(b.0)));
    let mut out: Vec<ConnectiveUse> = Vec::new();
    for (phrase, relation) in phrases {
        let count = take_phrase(&mut working, phrase);
        if count > 0 {
            out.push(ConnectiveUse {
                text: phrase.to_string(),
                relation: relation.to_string(),
                count,
            });
        }
    }
    out.sort_by(|a, b| b.count.cmp(&a.count).then(a.text.cmp(&b.text)));
    out
}
