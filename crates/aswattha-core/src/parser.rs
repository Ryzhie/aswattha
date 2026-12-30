//! Parser — auto-linguistic structure (framework §7).
//!
//! A deterministic local rule/lexicon pass over each block: sentence
//! segmentation, word-level parts of speech (common/proper noun, verb,
//! adjective, adverb, pronoun, determiner, preposition, conjunction, number),
//! connectives and reasoning-chain roles (`claim`, `reason`, `evidence`,
//! `contrast`, `concession`, `implication`, `example`, `definition`,
//! `condition`, `addition`), noun-phrase candidates and a block-kind
//! suggestion.
//!
//! Results live in the derived SQLite index (`block_analysis`,
//! `reasoning_chains`) next to the token index and are rebuilt with it.
//! Nothing here ever rewrites, reorders or files text.

use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::index::IndexedNote;
use crate::model::BlockKind;
use crate::sentences::split_sentences;
use crate::store::sha256_hex;
use crate::tokenize::{tokenize, TokenKind};
use crate::vault::Vault;

// ----- lexicons ---------------------------------------------------------

macro_rules! word_set {
    ($name:ident, $list:expr) => {
        fn $name() -> &'static HashSet<&'static str> {
            static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
            SET.get_or_init(|| $list.iter().copied().collect())
        }
    };
}

word_set!(
    determiners,
    &[
        "a", "an", "the", "this", "that", "these", "those", "my", "your", "his", "her", "its",
        "our", "their", "some", "any", "each", "every", "no", "either", "neither", "another",
        "both", "all", "few", "many", "much", "more", "most", "several", "such", "whatever",
        "whichever"
    ]
);

word_set!(
    pronouns,
    &[
        "i", "me", "mine", "myself", "you", "yours", "yourself", "yourselves", "he", "him",
        "himself", "she", "hers", "herself", "it", "itself", "we", "us", "ours", "ourselves",
        "they", "them", "theirs", "themselves", "who", "whom", "whose", "which", "what", "someone",
        "somebody", "something", "anyone", "anybody", "anything", "everyone", "everybody",
        "everything", "nobody", "nothing", "none", "oneself", "one"
    ]
);

word_set!(
    prepositions,
    &[
        "about", "above", "across", "after", "against", "along", "alongside", "amid", "amidst",
        "among", "amongst", "around", "as", "at", "before", "behind", "below", "beneath", "beside",
        "besides", "between", "beyond", "by", "despite", "down", "during", "except", "for", "from",
        "in", "inside", "into", "like", "near", "of", "off", "on", "onto", "out", "outside", "over",
        "past", "per", "regarding", "round", "through", "throughout", "till", "to", "toward",
        "towards", "under", "underneath", "unlike", "up", "upon", "via", "with", "within", "without",
        "versus", "vs"
    ]
);

word_set!(
    conjunctions,
    &[
        "and", "or", "but", "nor", "so", "yet", "because", "since", "although", "though", "while",
        "whereas", "if", "unless", "until", "when", "whenever", "where", "wherever", "whether",
        "than", "as", "once", "lest", "provided", "plus"
    ]
);

word_set!(
    auxiliary_verbs,
    &[
        "am", "is", "are", "was", "were", "be", "been", "being", "have", "has", "had", "having",
        "do", "does", "did", "done", "doing", "will", "would", "shall", "should", "can", "could",
        "may", "might", "must", "ought", "dare", "let", "don", "doesn", "isn", "aren", "wasn",
        "weren", "won", "didn", "haven", "hasn", "hadn", "couldn", "shouldn", "wouldn", "ain",
        "cannot", "can't", "won't", "don't"
    ]
);

word_set!(
    common_verbs,
    &[
        "be", "am", "is", "are", "was", "were", "been", "being", "have", "has", "had", "having",
        "do", "does", "did", "done", "doing", "will", "would", "shall", "should", "can", "could",
        "may", "might", "must", "go", "goes", "went", "gone", "going", "make", "makes", "made",
        "making", "say", "says", "said", "saying", "think", "thinks", "thought", "thinking", "know",
        "knows", "knew", "known", "knowing", "see", "sees", "saw", "seen", "seeing", "want", "wants",
        "wanted", "wanting", "use", "uses", "used", "using", "write", "writes", "wrote", "written",
        "writing", "read", "reads", "reading", "build", "builds", "built", "building", "create",
        "creates", "created", "creating", "learn", "learns", "learned", "learnt", "learning", "mean",
        "means", "meant", "meaning", "become", "becomes", "became", "becoming", "seem", "seems",
        "seemed", "seeming", "show", "shows", "showed", "shown", "showing", "give", "gives", "gave",
        "given", "giving", "take", "takes", "took", "taken", "taking", "come", "comes", "came",
        "coming", "find", "finds", "found", "finding", "tell", "tells", "told", "telling", "call",
        "calls", "called", "calling", "feel", "feels", "felt", "feeling", "put", "puts", "putting",
        "bring", "brings", "brought", "bringing", "begin", "begins", "began", "begun", "beginning",
        "keep", "keeps", "kept", "keeping", "hold", "holds", "held", "holding", "turn", "turns",
        "turned", "turning", "start", "starts", "started", "starting", "help", "helps", "helped",
        "helping", "talk", "talks", "talked", "talking", "work", "works", "worked", "working",
        "live", "lives", "lived", "living", "believe", "believes", "believed", "believing", "happen",
        "happens", "happened", "happening", "move", "moves", "moved", "moving", "run", "runs", "ran",
        "running", "sit", "sits", "sat", "sitting", "stand", "stands", "stood", "standing", "lose",
        "loses", "lost", "losing", "pay", "pays", "paid", "paying", "meet", "meets", "met",
        "meeting", "include", "includes", "included", "including", "continue", "continues",
        "continued", "continuing", "set", "sets", "setting", "change", "changes", "changed",
        "changing", "lead", "leads", "led", "leading", "understand", "understands", "understood",
        "understanding", "watch", "watches", "watched", "watching", "follow", "follows", "followed",
        "following", "stop", "stops", "stopped", "stopping", "speak", "speaks", "spoke", "spoken",
        "speaking", "allow", "allows", "allowed", "allowing", "add", "adds", "added", "adding",
        "spend", "spends", "spent", "spending", "grow", "grows", "grew", "grown", "growing", "open",
        "opens", "opened", "opening", "walk", "walks", "walked", "walking", "win", "wins", "won",
        "winning", "offer", "offers", "offered", "offering", "remember", "remembers", "remembered",
        "remembering", "love", "loves", "loved", "loving", "consider", "considers", "considered",
        "considering", "appear", "appears", "appeared", "appearing", "buy", "buys", "bought",
        "buying", "wait", "waits", "waited", "waiting", "serve", "serves", "served", "serving",
        "die", "dies", "died", "dying", "send", "sends", "sent", "sending", "expect", "expects",
        "expected", "expecting", "stay", "stays", "stayed", "staying", "fall", "falls", "fell",
        "fallen", "falling", "cut", "cuts", "cutting", "reach", "reaches", "reached", "reaching",
        "kill", "kills", "killed", "killing", "remain", "remains", "remained", "remaining", "suggest",
        "suggests", "suggested", "suggesting", "raise", "raises", "raised", "raising", "pass",
        "passes", "passed", "passing", "sell", "sells", "sold", "selling", "require", "requires",
        "required", "requiring", "report", "reports", "reported", "reporting", "decide", "decides",
        "decided", "deciding", "pull", "pulls", "pulled", "pulling", "return", "returns", "returned",
        "returning", "explain", "explains", "explained", "explaining", "hope", "hopes", "hoped",
        "hoping", "develop", "develops", "developed", "developing", "carry", "carries", "carried",
        "carrying", "break", "breaks", "broke", "broken", "breaking", "receive", "receives",
        "received", "receiving", "agree", "agrees", "agreed", "agreeing", "support", "supports",
        "supported", "supporting", "hit", "hits", "hitting", "produce", "produces", "produced",
        "producing", "eat", "eats", "ate", "eaten", "eating", "cover", "covers", "covered",
        "covering", "catch", "catches", "caught", "catching", "draw", "draws", "drew", "drawn",
        "drawing", "choose", "chooses", "chose", "chosen", "choosing", "cause", "causes", "caused",
        "causing", "point", "points", "pointed", "pointing", "listen", "listens", "listened",
        "listening", "realize", "realizes", "realized", "realizing", "place", "places", "placed",
        "placing", "close", "closes", "closed", "closing", "involve", "involves", "involved",
        "involving", "increase", "increases", "increased", "increasing", "describe", "describes",
        "described", "describing", "define", "defines", "defined", "defining", "argue", "argues",
        "argued", "arguing", "claim", "claims", "claimed", "claiming", "question", "questions",
        "questioned", "questioning", "answer", "answers", "answered", "answering", "imply",
        "implies", "implied", "implying", "derive", "derives", "derived", "deriving", "ground",
        "grounds", "grounded", "grounding", "contrast", "contrasts", "contrasted", "contrasting",
        "note", "notes", "noted", "noting", "link", "links", "linked", "linking", "bond", "bonds",
        "bonded", "bonding", "cluster", "clusters", "clustered", "clustering", "echo", "echoes",
        "echoed", "echoing", "parse", "parses", "parsed", "parsing", "prove", "proves", "proved",
        "proven", "proving", "test", "tests", "tested", "testing", "connect", "connects",
        "connected", "connecting", "repeat", "repeats", "repeated", "repeating", "recur", "recurs",
        "recurred", "recurring", "compare", "compares", "compared", "comparing", "relate", "relates",
        "related", "relating", "extend", "extends", "extended", "extending", "refine", "refines",
        "refined", "refining", "cite", "cites", "cited", "citing", "need", "needs", "needed",
        "needing", "matter", "matters", "mattered", "mattering", "exist", "exists", "existed",
        "existing", "contain", "contains", "contained", "containing", "represent", "represents",
        "represented", "representing", "apply", "applies", "applied", "applying", "rely", "relies",
        "relied", "relying", "reply", "replies", "replied", "replying", "supply", "supplies",
        "supplied", "supplying", "fly", "flies", "flew", "flown", "flying", "convert", "converts",
        "converted", "converting", "store", "stores", "stored", "storing", "carry", "think",
        "retrieve", "retrieves", "retrieved", "retrieving", "explain", "remember", "forget",
        "forgets", "forgot", "forgotten", "forgetting", "teach", "teaches", "taught", "teaching",
        "ask", "asks", "asked", "asking", "solve", "solves", "solved", "solving", "check", "checks",
        "checked", "checking", "review", "reviews", "reviewed", "reviewing", "plan", "plans",
        "planned", "planning", "act", "acts", "acted", "acting", "serve", "seem", "look", "looks",
        "looked", "looking", "sound", "sounds", "sounded", "sounding", "listen", "hear", "hears",
        "heard", "hearing", "rise", "rises", "rose", "risen", "rising", "happen", "avoid", "avoids",
        "avoided", "avoiding", "prefer", "prefers", "preferred", "preferring", "match", "matches",
        "matched", "matching", "share", "shares", "shared", "sharing", "reduce", "reduces",
        "reduced", "reducing", "improve", "improves", "improved", "improving", "mark", "marks",
        "marked", "marking", "name", "names", "named", "naming", "form", "forms", "formed",
        "forming", "matter", "reach", "cover", "fill", "fills", "filled", "filling", "store",
        "count", "counts", "counted", "counting", "gather", "gathers", "gathered", "gathering",
        "join", "joins", "joined", "joining", "separate", "separates", "separated", "separating",
        "depend", "depends", "depended", "depending", "belong", "belongs", "belonged", "belonging",
        "focus", "focuses", "focused", "focusing", "prepare", "prepares", "prepared", "preparing",
        "present", "presents", "presented", "presenting", "introduce", "introduces", "introduced",
        "introducing", "propose", "proposes", "proposed", "proposing", "accept", "accepts",
        "accepted", "accepting", "reject", "rejects", "rejected", "rejecting", "record", "records",
        "recorded", "recording", "decide", "organize", "organizes", "organized", "organizing",
        "happen", "occur", "occurs", "occurred", "occurring", "reflect", "reflects", "reflected",
        "reflecting", "reveal", "reveals", "revealed", "revealing", "highlight", "highlights",
        "highlighted", "highlighting", "trace", "traces", "traced", "tracing", "wander", "wanders",
        "wandering", "think", "wonder", "wonders", "wondered", "wondering"
    ]
);

word_set!(
    common_adjectives,
    &[
        "good", "bad", "new", "old", "first", "last", "long", "short", "high", "low", "great",
        "small", "large", "big", "little", "own", "other", "same", "different", "early", "late",
        "young", "important", "public", "private", "real", "best", "better", "worse", "worst",
        "free", "full", "true", "false", "able", "sure", "clear", "simple", "complex", "hard",
        "easy", "strong", "weak", "main", "key", "rare", "common", "proper", "next", "previous",
        "certain", "likely", "unlikely", "possible", "impossible", "necessary", "useful", "useless",
        "careful", "careless", "usable", "unusable", "chemical", "physical", "biological", "mental",
        "social", "natural", "human", "formal", "informal", "local", "global", "digital", "native",
        "smart", "rich", "poor", "dark", "light", "bright", "deep", "shallow", "fast", "slow",
        "quick", "quiet", "loud", "warm", "cold", "hot", "dry", "wet", "open", "closed", "safe",
        "dangerous", "ready", "available", "present", "absent", "single", "double", "multiple",
        "whole", "entire", "complete", "partial", "direct", "indirect", "primary", "secondary",
        "final", "initial", "general", "specific", "particular", "exact", "precise", "abstract",
        "concrete", "empty", "blank", "valid", "invalid", "correct", "wrong", "right", "left",
        "top", "bottom", "inner", "outer", "central", "western", "eastern", "northern", "southern",
        "english", "french", "german", "american", "british", "indian", "european", "ancient",
        "modern", "recent", "future", "past", "current", "ongoing", "remaining", "following",
        "leading", "working", "living", "written", "spoken", "given", "known", "unknown", "called",
        "defined", "connected", "repeated", "recurring", "shared", "linked", "bonded", "clustered",
        "stronger", "weaker", "higher", "lower", "larger", "smaller", "older", "newer", "longer",
        "shorter", "faster", "slower", "simpler", "harder", "easier", "friendly", "lovely", "lonely",
        "likely", "unlikely", "holy", "silly", "ugly", "daily", "weekly", "monthly", "yearly",
        "only", "very", "own", "such", "red", "blue", "green", "yellow", "black", "white", "grey",
        "gray", "brown", "orange", "purple", "pink", "golden", "silver", "single", "many", "few"
    ]
);

word_set!(
    common_adverbs,
    &[
        "not", "never", "always", "often", "sometimes", "usually", "rarely", "seldom", "already",
        "still", "yet", "soon", "now", "then", "here", "there", "why", "how", "very", "quite", "too",
        "also", "just", "only", "even", "ever", "once", "twice", "again", "together", "away",
        "back", "almost", "enough", "well", "late", "early", "really", "perhaps", "maybe",
        "probably", "possibly", "certainly", "definitely", "actually", "indeed", "instead", "rather",
        "somewhat", "somehow", "anyway", "however", "therefore", "hence", "thus", "consequently",
        "accordingly", "moreover", "furthermore", "nevertheless", "nonetheless", "meanwhile",
        "otherwise", "besides", "finally", "eventually", "immediately", "suddenly", "quickly",
        "slowly", "carefully", "easily", "clearly", "simply", "directly", "exactly", "especially",
        "particularly", "generally", "mainly", "mostly", "largely", "partly", "fully", "completely",
        "totally", "entirely", "nearly", "roughly", "approximately", "forward", "backward", "ahead",
        "yes", "no", "so"
    ]
);

word_set!(
    interjections,
    &[
        "oh", "ah", "wow", "hey", "hmm", "um", "uh", "yeah", "okay", "ok", "alas", "please", "thanks",
        "thank", "hello", "hi", "goodbye", "bye"
    ]
);

word_set!(
    proper_nouns,
    &[
        "aswattha", "luhmann", "zettelkasten", "rishi", "patel", "pzyche", "rust", "markdown",
        "sqlite", "loro", "github", "london", "paris", "berlin", "tokyo", "beijing", "delhi",
        "mumbai", "england", "britain", "india", "america", "europe", "asia", "africa", "australia",
        "canada", "france", "germany", "spain", "italy", "china", "japan", "monday", "tuesday",
        "wednesday", "thursday", "friday", "saturday", "sunday", "january", "february", "march",
        "april", "may", "june", "july", "august", "september", "october", "november", "december",
        "english", "french", "german", "spanish", "hindi", "sanskrit", "latin", "greek", "euclid",
        "newton", "einstein", "gauss", "euler", "turing", "darwin", "aristotle", "plato", "kant",
        "hegel", "nietzsche", "shakespeare", "homer", "gita", "bible", "quran", "god"
    ]
);

word_set!(
    ly_exceptions,
    &[
        "family", "supply", "reply", "apply", "imply", "multiply", "comply", "rely", "fly", "july",
        "italy", "belly", "jelly", "rally", "tally", "valley", "alley", "trolley", "bully", "ally",
        "holy", "silly", "ugly", "daily", "weekly", "monthly", "yearly", "only", "early", "likely",
        "unlikely", "friendly", "lovely", "lonely", "assembly", "anomaly", "butterfly", "monopoly",
        "poly", "ply", "wry", "shy", "sly"
    ]
);

word_set!(
    noun_exceptions_ing,
    &[
        "thing", "things", "king", "kings", "morning", "evening", "during", "nothing", "something",
        "anything", "everything", "ceiling", "building", "buildings", "meeting", "meetings",
        "meaning", "meanings", "feeling", "feelings", "being", "beings", "writing", "writings",
        "reading", "readings", "beginning", "beginnings", "ending", "endings", "opening", "openings",
        "finding", "findings", "setting", "settings", "understanding", "understandings", "string",
        "strings", "ring", "rings", "spring", "springs", "wing", "wings", "sing", "bring", "brings",
        "fling", "swing", "cling", "sting", "sling", "wring", "kingdom"
    ]
);

word_set!(
    verb_noun_ambiguous,
    &[
        "note", "notes", "bond", "bonds", "cluster", "clusters", "link", "links", "claim", "claims",
        "question", "questions", "answer", "answers", "echo", "echoes", "parse", "parses", "test",
        "tests", "work", "works", "study", "studies", "change", "changes", "record", "records",
        "plan", "plans", "review", "reviews", "name", "names", "form", "forms", "mark", "marks",
        "share", "shares", "support", "supports", "contrast", "contrasts", "ground", "grounds",
        "point", "points", "place", "places", "cause", "causes", "increase", "increases", "report",
        "reports", "present", "presents", "offer", "offers", "return", "returns", "call", "calls",
        "need", "needs", "look", "looks", "sound", "sounds", "start", "starts", "end", "ends",
        "hope", "hopes", "love", "loves", "talk", "talks", "walk", "walks", "run", "runs", "move",
        "moves", "play", "plays", "help", "helps", "use", "uses", "show", "shows", "lead", "leads",
        "turn", "turns", "set", "sets", "read", "reads", "write", "writes", "mean", "means",
        "matter", "matters", "rest", "rests", "base", "bases", "surface", "surfaces", "map", "maps",
        "line", "lines", "file", "files", "index", "indexes", "type", "types", "state", "states",
        "count", "counts", "focus", "focuses", "trace", "traces", "order", "orders", "group",
        "groups", "list", "lists", "store", "stores", "result", "results", "process", "processes",
        "design", "designs", "reason", "reasons", "sense", "senses", "step", "steps", "branch",
        "branches", "root", "roots", "seed", "seeds", "thought", "thoughts", "idea", "ideas"
    ]
);

// ----- public types -----------------------------------------------------

/// Parts of speech tagged by the Parser.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Pos {
    Noun,
    ProperNoun,
    Verb,
    Adjective,
    Adverb,
    Pronoun,
    Determiner,
    Preposition,
    Conjunction,
    Number,
    Interjection,
    Other,
}

impl Pos {
    pub fn as_str(&self) -> &'static str {
        match self {
            Pos::Noun => "noun",
            Pos::ProperNoun => "proper_noun",
            Pos::Verb => "verb",
            Pos::Adjective => "adjective",
            Pos::Adverb => "adverb",
            Pos::Pronoun => "pronoun",
            Pos::Determiner => "determiner",
            Pos::Preposition => "preposition",
            Pos::Conjunction => "conjunction",
            Pos::Number => "number",
            Pos::Interjection => "interjection",
            Pos::Other => "other",
        }
    }

    pub fn is_noun(&self) -> bool {
        matches!(self, Pos::Noun | Pos::ProperNoun)
    }
}

/// A chain role in an argument (framework §7.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChainRole {
    Claim,
    Reason,
    Evidence,
    Contrast,
    Concession,
    Implication,
    Example,
    Definition,
    Condition,
    Addition,
}

impl ChainRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            ChainRole::Claim => "claim",
            ChainRole::Reason => "reason",
            ChainRole::Evidence => "evidence",
            ChainRole::Contrast => "contrast",
            ChainRole::Concession => "concession",
            ChainRole::Implication => "implication",
            ChainRole::Example => "example",
            ChainRole::Definition => "definition",
            ChainRole::Condition => "condition",
            ChainRole::Addition => "addition",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "claim" => Some(ChainRole::Claim),
            "reason" => Some(ChainRole::Reason),
            "evidence" => Some(ChainRole::Evidence),
            "contrast" => Some(ChainRole::Contrast),
            "concession" => Some(ChainRole::Concession),
            "implication" => Some(ChainRole::Implication),
            "example" => Some(ChainRole::Example),
            "definition" => Some(ChainRole::Definition),
            "condition" => Some(ChainRole::Condition),
            "addition" => Some(ChainRole::Addition),
            _ => None,
        }
    }
}

/// A word token with its part of speech, lemma and byte span.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PosToken {
    pub text: String,
    pub norm: String,
    pub lemma: String,
    pub pos: Pos,
    pub start: usize,
    pub end: usize,
    pub sentence: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<ChainRole>,
}

/// A connective phrase found in a block.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Connective {
    pub text: String,
    pub norm: String,
    pub role: ChainRole,
    pub start: usize,
    pub end: usize,
    pub sentence: usize,
    /// `true` when the connective opens its sentence.
    pub initial: bool,
}

/// Sentence-level analysis: span, connectives and (optional) role.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SentenceAnalysis {
    pub index: usize,
    pub start: usize,
    pub end: usize,
    pub text: String,
    #[serde(default)]
    pub connectives: Vec<Connective>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<ChainRole>,
}

/// A suggested typed edge derived from a chain connective.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChainEdge {
    pub from: String,
    pub to: String,
    pub kind: String,
}

/// A reasoning-chain link (block-level or sentence-level).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChainLink {
    /// Block that carries the connective.
    pub block_id: String,
    /// Block the link relates back to (`None` when there is no previous block).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_block_id: Option<String>,
    pub sentence: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_sentence: Option<usize>,
    pub role: ChainRole,
    pub connective: String,
    pub start: usize,
    pub end: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggested_edge: Option<ChainEdge>,
    pub confidence: f64,
}

/// Full analysis of one block's text (no note context).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TextAnalysis {
    pub sentences: Vec<SentenceAnalysis>,
    pub tokens: Vec<PosToken>,
    pub connectives: Vec<Connective>,
    pub noun_phrases: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind_suggestion: Option<BlockKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<ChainRole>,
}

/// Stored analysis for one block, with chains it takes part in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockAnalysis {
    pub note_id: String,
    pub block_id: String,
    pub take_id: String,
    pub text: String,
    pub sentences: Vec<SentenceAnalysis>,
    pub tokens: Vec<PosToken>,
    pub connectives: Vec<Connective>,
    pub noun_phrases: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind_suggestion: Option<BlockKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<ChainRole>,
    #[serde(default)]
    pub chains: Vec<ChainLink>,
}

/// Analysis of a whole note: per-block analyses and the chain links.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteParse {
    pub note_id: String,
    pub title: String,
    pub blocks: Vec<BlockAnalysis>,
    pub chains: Vec<ChainLink>,
}

// ----- connective table -------------------------------------------------

struct ConnectiveDef {
    words: &'static [&'static str],
    role: ChainRole,
}

fn connective_defs() -> &'static [ConnectiveDef] {
    static DEFS: OnceLock<Vec<ConnectiveDef>> = OnceLock::new();
    DEFS.get_or_init(|| {
        use ChainRole::*;
        vec![
            ConnectiveDef { words: &["because"], role: Reason },
            ConnectiveDef { words: &["since"], role: Reason },
            ConnectiveDef { words: &["due", "to"], role: Reason },
            ConnectiveDef { words: &["owing", "to"], role: Reason },
            ConnectiveDef { words: &["given", "that"], role: Reason },
            ConnectiveDef { words: &["seeing", "that"], role: Reason },
            ConnectiveDef { words: &["now", "that"], role: Reason },
            ConnectiveDef { words: &["in", "that"], role: Reason },
            ConnectiveDef { words: &["for", "the", "reason", "that"], role: Reason },
            ConnectiveDef { words: &["on", "the", "grounds", "that"], role: Reason },
            ConnectiveDef { words: &["therefore"], role: Implication },
            ConnectiveDef { words: &["hence"], role: Implication },
            ConnectiveDef { words: &["thus"], role: Implication },
            ConnectiveDef { words: &["so"], role: Implication },
            ConnectiveDef { words: &["consequently"], role: Implication },
            ConnectiveDef { words: &["accordingly"], role: Implication },
            ConnectiveDef { words: &["as", "a", "result"], role: Implication },
            ConnectiveDef { words: &["as", "a", "consequence"], role: Implication },
            ConnectiveDef { words: &["it", "follows", "that"], role: Implication },
            ConnectiveDef { words: &["in", "conclusion"], role: Implication },
            ConnectiveDef { words: &["to", "conclude"], role: Implication },
            ConnectiveDef { words: &["which", "means"], role: Implication },
            ConnectiveDef { words: &["this", "means"], role: Implication },
            ConnectiveDef { words: &["that", "means"], role: Implication },
            ConnectiveDef { words: &["so", "that"], role: Implication },
            ConnectiveDef { words: &["but"], role: Contrast },
            ConnectiveDef { words: &["however"], role: Contrast },
            ConnectiveDef { words: &["yet"], role: Contrast },
            ConnectiveDef { words: &["whereas"], role: Contrast },
            ConnectiveDef { words: &["while"], role: Contrast },
            ConnectiveDef { words: &["in", "contrast"], role: Contrast },
            ConnectiveDef { words: &["on", "the", "other", "hand"], role: Contrast },
            ConnectiveDef { words: &["by", "contrast"], role: Contrast },
            ConnectiveDef { words: &["nevertheless"], role: Contrast },
            ConnectiveDef { words: &["nonetheless"], role: Contrast },
            ConnectiveDef { words: &["instead"], role: Contrast },
            ConnectiveDef { words: &["rather"], role: Contrast },
            ConnectiveDef { words: &["unlike"], role: Contrast },
            ConnectiveDef { words: &["conversely"], role: Contrast },
            ConnectiveDef { words: &["even", "so"], role: Contrast },
            ConnectiveDef { words: &["all", "the", "same"], role: Contrast },
            ConnectiveDef { words: &["at", "the", "same", "time"], role: Contrast },
            ConnectiveDef { words: &["although"], role: Concession },
            ConnectiveDef { words: &["though"], role: Concession },
            ConnectiveDef { words: &["even", "though"], role: Concession },
            ConnectiveDef { words: &["even", "if"], role: Concession },
            ConnectiveDef { words: &["despite"], role: Concession },
            ConnectiveDef { words: &["in", "spite", "of"], role: Concession },
            ConnectiveDef { words: &["admittedly"], role: Concession },
            ConnectiveDef { words: &["granted"], role: Concession },
            ConnectiveDef { words: &["granted", "that"], role: Concession },
            ConnectiveDef { words: &["notwithstanding"], role: Concession },
            ConnectiveDef { words: &["for", "example"], role: Example },
            ConnectiveDef { words: &["for", "instance"], role: Example },
            ConnectiveDef { words: &["e", "g"], role: Example },
            ConnectiveDef { words: &["eg"], role: Example },
            ConnectiveDef { words: &["such", "as"], role: Example },
            ConnectiveDef { words: &["namely"], role: Example },
            ConnectiveDef { words: &["specifically"], role: Example },
            ConnectiveDef { words: &["in", "particular"], role: Example },
            ConnectiveDef { words: &["to", "illustrate"], role: Example },
            ConnectiveDef { words: &["as", "an", "example"], role: Example },
            ConnectiveDef { words: &["in", "other", "words"], role: Definition },
            ConnectiveDef { words: &["that", "is"], role: Definition },
            ConnectiveDef { words: &["i", "e"], role: Definition },
            ConnectiveDef { words: &["ie"], role: Definition },
            ConnectiveDef { words: &["means"], role: Definition },
            ConnectiveDef { words: &["is", "defined", "as"], role: Definition },
            ConnectiveDef { words: &["defined", "as"], role: Definition },
            ConnectiveDef { words: &["refers", "to"], role: Definition },
            ConnectiveDef { words: &["is", "called"], role: Definition },
            ConnectiveDef { words: &["or", "rather"], role: Definition },
            ConnectiveDef { words: &["put", "differently"], role: Definition },
            ConnectiveDef { words: &["to", "put", "it", "differently"], role: Definition },
            ConnectiveDef { words: &["in", "essence"], role: Definition },
            ConnectiveDef { words: &["if"], role: Condition },
            ConnectiveDef { words: &["unless"], role: Condition },
            ConnectiveDef { words: &["provided", "that"], role: Condition },
            ConnectiveDef { words: &["assuming", "that"], role: Condition },
            ConnectiveDef { words: &["suppose", "that"], role: Condition },
            ConnectiveDef { words: &["as", "long", "as"], role: Condition },
            ConnectiveDef { words: &["only", "if"], role: Condition },
            ConnectiveDef { words: &["also"], role: Addition },
            ConnectiveDef { words: &["moreover"], role: Addition },
            ConnectiveDef { words: &["furthermore"], role: Addition },
            ConnectiveDef { words: &["besides"], role: Addition },
            ConnectiveDef { words: &["in", "addition"], role: Addition },
            ConnectiveDef { words: &["additionally"], role: Addition },
            ConnectiveDef { words: &["what", "is", "more"], role: Addition },
            ConnectiveDef { words: &["as", "well", "as"], role: Addition },
            ConnectiveDef { words: &["not", "only"], role: Addition },
            ConnectiveDef { words: &["according", "to"], role: Evidence },
            ConnectiveDef { words: &["research", "shows"], role: Evidence },
            ConnectiveDef { words: &["data", "shows"], role: Evidence },
            ConnectiveDef { words: &["studies", "show"], role: Evidence },
            ConnectiveDef { words: &["evidence", "suggests"], role: Evidence },
        ]
    })
}

// ----- analysis ---------------------------------------------------------

struct RawWord {
    text: String,
    norm: String,
    start: usize,
    sentence: usize,
}

/// Analyse a block's Markdown text: sentences, POS, connectives, noun
/// phrases, role and kind suggestion.
pub fn analyze_text(text: &str) -> TextAnalysis {
    let sentence_texts = split_sentences(text);
    let mut sentences = Vec::with_capacity(sentence_texts.len());
    let mut cursor = 0usize;
    for (index, s) in sentence_texts.iter().enumerate() {
        let rel = text.get(cursor..).and_then(|rest| rest.find(s.as_str()));
        let start = rel.map(|p| cursor + p).unwrap_or(cursor);
        let end = (start + s.len()).min(text.len());
        cursor = end;
        sentences.push(SentenceAnalysis {
            index,
            start,
            end,
            text: s.clone(),
            connectives: Vec::new(),
            role: None,
        });
    }
    if sentences.is_empty() {
        return TextAnalysis {
            sentences,
            tokens: Vec::new(),
            connectives: Vec::new(),
            noun_phrases: Vec::new(),
            kind_suggestion: None,
            role: None,
        };
    }
    let sentence_for = |offset: usize| -> usize {
        for s in &sentences {
            if offset >= s.start && offset < s.end {
                return s.index;
            }
        }
        sentences.len() - 1
    };

    let raw_tokens = tokenize(text);
    let mut words: Vec<RawWord> = Vec::new();
    let mut pos_tokens: Vec<PosToken> = Vec::new();
    for t in &raw_tokens {
        match t.kind {
            TokenKind::Word => {
                let sentence = sentence_for(t.start);
                let word_idx = words.len();
                let sentence_word_index = words
                    .iter()
                    .filter(|w| w.sentence == sentence)
                    .count();
                words.push(RawWord {
                    text: t.text.clone(),
                    norm: t.norm.clone(),
                    start: t.start,
                    sentence,
                });
                let pos = tag_word(
                    &words,
                    word_idx,
                    sentence_word_index,
                    &pos_tokens,
                );
                let lemma = lemmatize(&t.norm, pos);
                pos_tokens.push(PosToken {
                    text: t.text.clone(),
                    norm: t.norm.clone(),
                    lemma,
                    pos,
                    start: t.start,
                    end: t.end,
                    sentence,
                    role: None,
                });
            }
            TokenKind::Number => {
                let sentence = sentence_for(t.start);
                words.push(RawWord {
                    text: t.text.clone(),
                    norm: t.norm.clone(),
                    start: t.start,
                    sentence,
                });
                pos_tokens.push(PosToken {
                    text: t.text.clone(),
                    norm: t.norm.clone(),
                    lemma: t.norm.clone(),
                    pos: Pos::Number,
                    start: t.start,
                    end: t.end,
                    sentence,
                    role: None,
                });
            }
            _ => {}
        }
    }

    // Connectives over the word stream (word tokens only, per sentence).
    let mut connectives: Vec<Connective> = Vec::new();
    let word_pos_indices: Vec<usize> = pos_tokens
        .iter()
        .enumerate()
        .filter(|(_, p)| !matches!(p.pos, Pos::Number))
        .map(|(i, _)| i)
        .collect();
    let mut wi = 0usize;
    let defs = connective_defs();
    while wi < word_pos_indices.len() {
        let pidx = word_pos_indices[wi];
        let sentence = pos_tokens[pidx].sentence;
        let sentence_start_wi = word_pos_indices
            .iter()
            .position(|&p| pos_tokens[p].sentence == sentence)
            .unwrap_or(wi);
        let mut best: Option<(usize, &ConnectiveDef)> = None;
        for def in defs {
            let len = def.words.len();
            if wi + len > word_pos_indices.len() {
                continue;
            }
            let mut ok = true;
            for (k, expected) in def.words.iter().enumerate() {
                let p = &pos_tokens[word_pos_indices[wi + k]];
                if p.sentence != sentence || p.norm != *expected {
                    ok = false;
                    break;
                }
            }
            if ok && best.map(|(l, _)| len > l).unwrap_or(true) {
                best = Some((len, def));
            }
        }
        if let Some((len, def)) = best {
            let first = &pos_tokens[word_pos_indices[wi]];
            let last = &pos_tokens[word_pos_indices[wi + len - 1]];
            let raw_text = text
                .get(first.start..last.end)
                .unwrap_or(first.text.as_str())
                .trim()
                .to_string();
            let norm = def.words.join(" ");
            let initial = wi == sentence_start_wi;
            let conn = Connective {
                text: raw_text,
                norm,
                role: def.role,
                start: first.start,
                end: last.end,
                sentence,
                initial,
            };
            connectives.push(conn);
            if let Some(p) = pos_tokens.get_mut(word_pos_indices[wi]) {
                p.role = Some(def.role);
            }
            wi += len;
            continue;
        }
        wi += 1;
    }
    // `if ... then`: mark "then" as an implication connective.
    for s in &sentences {
        let has_if = connectives
            .iter()
            .any(|c| c.sentence == s.index && c.norm == "if");
        if !has_if {
            continue;
        }
        let then_pos = pos_tokens.iter().enumerate().find(|(_, p)| {
            p.sentence == s.index && p.norm == "then" && p.role.is_none()
        });
        if let Some((idx, p)) = then_pos {
            let conn = Connective {
                text: p.text.clone(),
                norm: "then".into(),
                role: ChainRole::Implication,
                start: p.start,
                end: p.end,
                sentence: s.index,
                initial: false,
            };
            connectives.push(conn);
            pos_tokens[idx].role = Some(ChainRole::Implication);
        }
    }
    connectives.sort_by_key(|c| (c.start, c.end));
    for s in &mut sentences {
        let mut mine: Vec<Connective> = connectives
            .iter()
            .filter(|c| c.sentence == s.index)
            .cloned()
            .collect();
        mine.sort_by_key(|c| (c.start, c.end));
        s.connectives = mine;
        s.role = s
            .connectives
            .iter()
            .find(|c| c.initial)
            .map(|c| c.role)
            .or_else(|| {
                s.connectives
                    .iter()
                    .find(|c| c.role != ChainRole::Addition)
                    .map(|c| c.role)
            });
    }

    let noun_phrases = extract_noun_phrases(&pos_tokens);
    let kind_suggestion = suggest_kind(text, &sentences, &pos_tokens);
    let role = block_role(text, &sentences, &pos_tokens, &connectives);

    TextAnalysis {
        sentences,
        tokens: pos_tokens,
        connectives,
        noun_phrases,
        kind_suggestion,
        role,
    }
}

fn tag_word(words: &[RawWord], idx: usize, sentence_index: usize, pos_tokens: &[PosToken]) -> Pos {
    let word = &words[idx];
    let norm = word.norm.as_str();
    let raw = word.text.as_str();
    let prev_norm = if idx > 0 && words[idx - 1].sentence == word.sentence {
        Some(words[idx - 1].norm.as_str())
    } else {
        None
    };
    let prev_pos = if idx > 0 && words[idx - 1].sentence == word.sentence {
        pos_tokens
            .iter()
            .rev()
            .find(|p| p.start == words[idx - 1].start)
            .map(|p| p.pos)
    } else {
        None
    };
    let next_capitalized = words
        .get(idx + 1)
        .filter(|w| w.sentence == word.sentence)
        .map(|w| is_capitalized(&w.text) && !determiners().contains(w.norm.as_str()))
        .unwrap_or(false);

    if determiners().contains(norm) {
        return Pos::Determiner;
    }
    if pronouns().contains(norm) {
        return Pos::Pronoun;
    }
    if conjunctions().contains(norm) {
        return Pos::Conjunction;
    }
    if prepositions().contains(norm) {
        return Pos::Preposition;
    }
    if auxiliary_verbs().contains(norm) {
        return Pos::Verb;
    }
    if interjections().contains(norm) {
        return Pos::Interjection;
    }
    if common_adverbs().contains(norm) {
        return Pos::Adverb;
    }
    if common_adjectives().contains(norm) {
        return Pos::Adjective;
    }
    // Apostrophe clitics ("don't" -> don + t, "it's" -> it + s).
    if matches!(norm, "t" | "re" | "ve" | "ll" | "d" | "m") {
        return Pos::Verb;
    }
    if norm == "s"
        && matches!(
            prev_pos,
            Some(Pos::Pronoun) | Some(Pos::Noun) | Some(Pos::ProperNoun) | Some(Pos::Determiner)
        )
    {
        return Pos::Verb;
    }
    // Proper-noun lexicon.
    if proper_nouns().contains(norm) {
        return Pos::ProperNoun;
    }
    // Mid-sentence capitalisation or acronym → proper noun.
    if sentence_index > 0 && is_capitalized(raw) {
        return Pos::ProperNoun;
    }
    if raw.chars().count() >= 2 && raw.chars().all(|c| c.is_uppercase() || c.is_ascii_digit()) {
        return Pos::ProperNoun;
    }
    if sentence_index == 0 && is_capitalized(raw) && next_capitalized && !common_verbs().contains(norm) {
        return Pos::ProperNoun;
    }
    // Determiner/adjective context favours nouns for ambiguous words.
    let after_modifier = matches!(prev_pos, Some(Pos::Determiner) | Some(Pos::Adjective));
    if common_verbs().contains(norm) && !after_modifier {
        return Pos::Verb;
    }
    // Adverbs in -ly (not in exception list and not a known adjective).
    if norm.ends_with("ly")
        && norm.chars().count() > 3
        && !ly_exceptions().contains(norm)
        && !common_adjectives().contains(norm)
    {
        return Pos::Adverb;
    }
    // Adjective morphology.
    if has_adjective_suffix(norm) && !common_verbs().contains(norm) {
        return Pos::Adjective;
    }
    // Verb context and morphology.
    let prev_is_to = prev_norm == Some("to");
    let prev_is_aux = prev_pos == Some(Pos::Verb)
        && prev_norm.map(|p| auxiliary_verbs().contains(p)).unwrap_or(false);
    if !after_modifier {
        if prev_is_to || prev_is_aux {
            return Pos::Verb;
        }
        if has_verb_suffix(norm) && !noun_exceptions_ing().contains(norm) {
            return Pos::Verb;
        }
        if let Some(stem) = verb_stem_s(norm) {
            if common_verbs().contains(stem.as_str()) && !verb_noun_ambiguous().contains(norm) {
                return Pos::Verb;
            }
        }
    }
    if let Some(p) = prev_norm {
        if matches!(p, "very" | "more" | "most" | "quite" | "too" | "less" | "so" | "really") {
            return Pos::Adjective;
        }
    }
    if after_modifier {
        return Pos::Noun;
    }
    if common_verbs().contains(norm) {
        return Pos::Verb;
    }
    Pos::Noun
}

fn is_capitalized(s: &str) -> bool {
    s.chars().next().map(|c| c.is_uppercase()).unwrap_or(false)
}

fn has_adjective_suffix(w: &str) -> bool {
    const SUFFIXES: &[&str] = &[
        "ful", "less", "ous", "ive", "ical", "ic", "able", "ible", "ary", "ory", "ish", "ant",
        "ent", "al", "like", "proof", "free", "wide", "worthy",
    ];
    w.chars().count() > 4 && SUFFIXES.iter().any(|s| w.ends_with(s))
}

fn has_verb_suffix(w: &str) -> bool {
    if w.chars().count() <= 3 {
        return false;
    }
    if w.ends_with("ize") || w.ends_with("ise") || w.ends_with("ify") {
        return true;
    }
    if w.ends_with("ing") && w.chars().count() > 4 {
        return true;
    }
    if w.ends_with("ed") && w.chars().count() > 3 {
        // "red", "bed", "need" are handled by lexicons before this.
        return true;
    }
    false
}

fn verb_stem_s(w: &str) -> Option<String> {
    if !w.ends_with('s') || w.ends_with("ss") || w.chars().count() <= 2 {
        return None;
    }
    if let Some(base) = w.strip_suffix("ies") {
        return Some(format!("{base}y"));
    }
    if w.ends_with("ses") || w.ends_with("xes") || w.ends_with("zes") || w.ends_with("ches") || w.ends_with("shes") {
        return Some(w[..w.len() - 2].to_string());
    }
    Some(w[..w.len() - 1].to_string())
}

/// Simple rule-based lemmatiser for the POS/lexicon pass.
pub fn lemmatize(norm: &str, pos: Pos) -> String {
    let irregular: &[(&str, &str)] = &[
        ("am", "be"), ("is", "be"), ("are", "be"), ("was", "be"), ("were", "be"), ("been", "be"),
        ("being", "be"), ("has", "have"), ("had", "have"), ("having", "have"), ("does", "do"),
        ("did", "do"), ("done", "do"), ("doing", "do"), ("went", "go"), ("gone", "go"),
        ("wrote", "write"), ("written", "write"), ("made", "make"), ("said", "say"), ("saw", "see"),
        ("seen", "see"), ("thought", "think"), ("knew", "know"), ("known", "know"), ("gave", "give"),
        ("given", "give"), ("took", "take"), ("taken", "take"), ("came", "come"), ("found", "find"),
        ("told", "tell"), ("felt", "feel"), ("brought", "bring"), ("kept", "keep"), ("held", "hold"),
        ("ran", "run"), ("sat", "sit"), ("stood", "stand"), ("lost", "lose"), ("paid", "pay"),
        ("met", "meet"), ("led", "lead"), ("understood", "understand"), ("spoke", "speak"),
        ("spoken", "speak"), ("grew", "grow"), ("grown", "grow"), ("won", "win"), ("bought", "buy"),
        ("sent", "send"), ("fell", "fall"), ("fallen", "fall"), ("sold", "sell"), ("broke", "break"),
        ("broken", "break"), ("ate", "eat"), ("eaten", "eat"), ("caught", "catch"), ("drew", "draw"),
        ("drawn", "draw"), ("chose", "choose"), ("chosen", "choose"), ("proved", "prove"),
        ("proven", "prove"), ("flew", "fly"), ("flown", "fly"), ("taught", "teach"),
        ("forgot", "forget"), ("forgotten", "forget"), ("heard", "hear"), ("rose", "rise"),
        ("risen", "rise"), ("children", "child"), ("people", "person"), ("men", "man"),
        ("women", "woman"), ("teeth", "tooth"), ("feet", "foot"), ("mice", "mouse"),
        ("indices", "index"), ("analyses", "analysis"), ("theses", "thesis"),
    ];
    if let Some((_, base)) = irregular.iter().find(|(w, _)| *w == norm) {
        return (*base).to_string();
    }
    match pos {
        Pos::Verb => {
            if let Some(base) = norm.strip_suffix("ies") {
                return format!("{base}y");
            }
            if norm.ends_with("ing") && norm.chars().count() > 4 {
                let base = &norm[..norm.len() - 3];
                return restore_stem(base);
            }
            if norm.ends_with("ed") && norm.chars().count() > 3 {
                let base = &norm[..norm.len() - 2];
                return restore_stem(base);
            }
            if let Some(stem) = verb_stem_s(norm) {
                return stem;
            }
            norm.to_string()
        }
        Pos::Noun | Pos::ProperNoun => {
            if let Some(base) = norm.strip_suffix("ies") {
                return format!("{base}y");
            }
            if norm.ends_with("ses") || norm.ends_with("xes") || norm.ends_with("zes") || norm.ends_with("ches") || norm.ends_with("shes") {
                return norm[..norm.len() - 2].to_string();
            }
            if norm.ends_with('s') && !norm.ends_with("ss") && norm.chars().count() > 2 {
                return norm[..norm.len() - 1].to_string();
            }
            norm.to_string()
        }
        Pos::Adjective => {
            if let Some(base) = norm.strip_suffix("ier") {
                return format!("{base}y");
            }
            if norm.ends_with("est") && norm.chars().count() > 4 {
                return norm[..norm.len() - 3].to_string();
            }
            if norm.ends_with("er") && norm.chars().count() > 4 {
                return restore_stem(&norm[..norm.len() - 2]);
            }
            norm.to_string()
        }
        Pos::Adverb => {
            if norm.ends_with("ily") && norm.chars().count() > 4 {
                return format!("{}y", &norm[..norm.len() - 3]);
            }
            if norm.ends_with("ly") && norm.chars().count() > 4 && !ly_exceptions().contains(norm) {
                let base = &norm[..norm.len() - 2];
                if base.ends_with('l') && !base.ends_with("ll") {
                    // "fully" -> "full", "simply" -> "simple"-ish
                    return base.to_string();
                }
                return base.to_string();
            }
            norm.to_string()
        }
        _ => norm.to_string(),
    }
}

fn restore_stem(base: &str) -> String {
    if base.is_empty() {
        return String::new();
    }
    // doubled final consonant: "runn" -> "run", "stopp" -> "stop"
    let bytes = base.as_bytes();
    if bytes.len() >= 2 && bytes[bytes.len() - 1] == bytes[bytes.len() - 2] {
        let last = bytes[bytes.len() - 1];
        if !matches!(last, b'l' | b's' | b'z' | b'f') {
            return base[..base.len() - 1].to_string();
        }
    }
    // "creat" -> "create", "us" -> "use"
    if matches!(base, "creat" | "us" | "mak" | "tak" | "writ" | "giv" | "hav" | "com" | "becom" | "defin" | "requir" | "provid" | "decid" | "includ" | "produс") {
        return format!("{base}e");
    }
    base.to_string()
}

fn extract_noun_phrases(tokens: &[PosToken]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut i = 0usize;
    while i < tokens.len() {
        let t = &tokens[i];
        if matches!(t.pos, Pos::Determiner | Pos::Adjective | Pos::Noun | Pos::ProperNoun) {
            let start = i;
            let mut j = i;
            let mut has_noun = false;
            let mut has_modifier = false;
            while j < tokens.len() && tokens[j].sentence == t.sentence {
                let p = tokens[j].pos;
                if matches!(p, Pos::Determiner | Pos::Adjective) {
                    has_modifier = true;
                    j += 1;
                } else if matches!(p, Pos::Noun | Pos::ProperNoun) {
                    has_noun = true;
                    j += 1;
                } else {
                    break;
                }
            }
            if has_noun && (has_modifier || j - start >= 2 || tokens[start].pos == Pos::ProperNoun) {
                let phrase = tokens[start..j]
                    .iter()
                    .map(|p| p.text.as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                let key = phrase.to_lowercase();
                if phrase.chars().count() >= 3 && seen.insert(key) && out.len() < 24 {
                    out.push(phrase);
                }
            }
            if j > i {
                i = j;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn is_definition_text(text: &str) -> bool {
    let lower = text.to_lowercase();
    let trimmed = lower.trim();
    if trimmed.starts_with("definition:") || trimmed.starts_with("def:") {
        return true;
    }
    if lower.contains(" is defined as ")
        || lower.contains(" are defined as ")
        || lower.contains(" defined as ")
        || lower.contains(" refers to ")
        || lower.contains(" is called ")
        || lower.contains(" are called ")
        || lower.contains(" means ")
    {
        return true;
    }
    if let Some(pos) = text.find(" = ") {
        let lhs = text[..pos].trim();
        let rhs = text[pos + 3..].trim();
        if !lhs.is_empty() && !rhs.is_empty() && lhs.split_whitespace().count() <= 5 {
            return true;
        }
    }
    // "A block is a sentence ..." / "Cells are the basic unit."
    let words: Vec<&str> = text.split_whitespace().collect();
    for (i, w) in words.iter().enumerate() {
        let w_clean = w.trim_matches(|c: char| !c.is_alphanumeric());
        if i > 0
            && i <= 5
            && (w_clean == "is" || w_clean == "are")
            && words
                .get(i + 1)
                .map(|n| matches!(n.trim_matches(|c: char| !c.is_alphanumeric()), "a" | "an" | "the"))
                .unwrap_or(false)
            && words[..i]
                .iter()
                .all(|x| x.chars().next().map(|c| c.is_alphanumeric()).unwrap_or(false))
        {
            return true;
        }
    }
    false
}

fn suggest_kind(
    text: &str,
    sentences: &[SentenceAnalysis],
    tokens: &[PosToken],
) -> Option<BlockKind> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.ends_with('?') {
        return Some(BlockKind::Question);
    }
    let lower = trimmed.to_lowercase();
    if lower.starts_with("for example")
        || lower.starts_with("for instance")
        || lower.starts_with("e.g.")
        || lower.starts_with("eg ")
    {
        return Some(BlockKind::Evidence);
    }
    if is_definition_text(trimmed) {
        return Some(BlockKind::Definition);
    }
    if let Some(first) = sentences.first() {
        if let Some(c) = first.connectives.iter().find(|c| c.initial) {
            match c.role {
                ChainRole::Contrast | ChainRole::Concession => return Some(BlockKind::Contrast),
                ChainRole::Example | ChainRole::Evidence => return Some(BlockKind::Evidence),
                ChainRole::Definition => return Some(BlockKind::Definition),
                _ => {}
            }
        }
    }
    if tokens.iter().any(|t| t.pos == Pos::Verb) {
        return Some(BlockKind::Claim);
    }
    None
}

fn block_role(
    text: &str,
    sentences: &[SentenceAnalysis],
    tokens: &[PosToken],
    connectives: &[Connective],
) -> Option<ChainRole> {
    let trimmed = text.trim();
    if trimmed.ends_with('?') {
        return None;
    }
    if let Some(first) = sentences.first() {
        if let Some(c) = first.connectives.iter().find(|c| c.initial) {
            return Some(c.role);
        }
    }
    if let Some(c) = connectives.iter().find(|c| c.role != ChainRole::Addition) {
        return Some(c.role);
    }
    if connectives.iter().any(|c| c.role == ChainRole::Example) {
        return Some(ChainRole::Example);
    }
    if is_definition_text(trimmed) {
        return Some(ChainRole::Definition);
    }
    if tokens.iter().any(|t| t.pos == Pos::Verb) {
        return Some(ChainRole::Claim);
    }
    None
}

// ----- note-level chain detection --------------------------------------

struct BlockInput<'a> {
    block_id: &'a str,
    take_id: &'a str,
    text: &'a str,
    kind: BlockKind,
}

fn chain_edge_for(
    role: ChainRole,
    this_block: &str,
    prev_block: &str,
) -> Option<ChainEdge> {
    match role {
        ChainRole::Reason => Some(ChainEdge {
            from: this_block.to_string(),
            to: prev_block.to_string(),
            kind: "grounds".into(),
        }),
        ChainRole::Implication | ChainRole::Condition => Some(ChainEdge {
            from: prev_block.to_string(),
            to: this_block.to_string(),
            kind: "derives".into(),
        }),
        ChainRole::Contrast | ChainRole::Concession => Some(ChainEdge {
            from: prev_block.to_string(),
            to: this_block.to_string(),
            kind: "contrasts".into(),
        }),
        ChainRole::Example => Some(ChainEdge {
            from: this_block.to_string(),
            to: prev_block.to_string(),
            kind: "exemplifies".into(),
        }),
        ChainRole::Definition => Some(ChainEdge {
            from: prev_block.to_string(),
            to: this_block.to_string(),
            kind: "refines".into(),
        }),
        ChainRole::Addition => Some(ChainEdge {
            from: prev_block.to_string(),
            to: this_block.to_string(),
            kind: "extends".into(),
        }),
        ChainRole::Evidence => Some(ChainEdge {
            from: this_block.to_string(),
            to: prev_block.to_string(),
            kind: "supports".into(),
        }),
        ChainRole::Claim => None,
    }
}

/// Analyse a note's ordered blocks and detect reasoning chains across them.
pub fn analyze_note(note_id: &str, blocks: &[(&str, &str, &str, BlockKind)]) -> (Vec<BlockAnalysis>, Vec<ChainLink>) {
    let inputs: Vec<BlockInput> = blocks
        .iter()
        .map(|(block_id, take_id, text, kind)| BlockInput {
            block_id,
            take_id,
            text,
            kind: *kind,
        })
        .collect();
    let mut analyses: Vec<BlockAnalysis> = Vec::with_capacity(inputs.len());
    for b in &inputs {
        let ta = analyze_text(b.text);
        analyses.push(BlockAnalysis {
            note_id: note_id.to_string(),
            block_id: b.block_id.to_string(),
            take_id: b.take_id.to_string(),
            text: b.text.to_string(),
            sentences: ta.sentences,
            tokens: ta.tokens,
            connectives: ta.connectives,
            noun_phrases: ta.noun_phrases,
            kind_suggestion: ta.kind_suggestion,
            role: ta.role,
            chains: Vec::new(),
        });
    }
    let mut chains: Vec<ChainLink> = Vec::new();
    let mut prev_idx: Option<usize> = None;
    for (i, a) in analyses.iter().enumerate() {
        let kind = inputs[i].kind;
        if kind == BlockKind::Heading {
            continue;
        }
        // Cross-block chain: the initial connective (or explicit contrast/evidence kind).
        if let Some(p) = prev_idx {
            let prev_block = inputs[p].block_id;
            let first = a.sentences.first();
            let initial_conn = first.and_then(|s| s.connectives.iter().find(|c| c.initial).cloned());
            let mut role: Option<ChainRole> = initial_conn.as_ref().map(|c| c.role);
            if role.is_none() {
                match kind {
                    BlockKind::Contrast => role = Some(ChainRole::Contrast),
                    BlockKind::Evidence => role = Some(ChainRole::Evidence),
                    BlockKind::Definition => role = Some(ChainRole::Definition),
                    BlockKind::Claim => role = Some(ChainRole::Claim),
                    _ => {}
                }
            }
            if let Some(role) = role {
                if role != ChainRole::Claim {
                    let (connective, start, end, confidence) = match &initial_conn {
                        Some(c) => (c.text.clone(), c.start, c.end, 0.85),
                        None => (String::new(), 0, 0, 0.6),
                    };
                    chains.push(ChainLink {
                        block_id: a.block_id.clone(),
                        target_block_id: Some(prev_block.to_string()),
                        sentence: 0,
                        target_sentence: None,
                        role,
                        connective,
                        start,
                        end,
                        suggested_edge: chain_edge_for(role, &a.block_id, prev_block),
                        confidence,
                    });
                }
            }
        }
        // Intra-block sentence chains: later sentences opening with a connective.
        for s in a.sentences.iter().skip(1) {
            if let Some(c) = s.connectives.iter().find(|c| c.initial) {
                chains.push(ChainLink {
                    block_id: a.block_id.clone(),
                    target_block_id: Some(a.block_id.clone()),
                    sentence: s.index,
                    target_sentence: Some(s.index - 1),
                    role: c.role,
                    connective: c.text.clone(),
                    start: c.start,
                    end: c.end,
                    suggested_edge: None,
                    confidence: 0.7,
                });
            }
        }
        prev_idx = Some(i);
    }
    // Attach chains to each block they touch.
    for a in &mut analyses {
        a.chains = chains
            .iter()
            .filter(|c| c.block_id == a.block_id || c.target_block_id.as_deref() == Some(a.block_id.as_str()))
            .cloned()
            .collect();
    }
    (analyses, chains)
}

// ----- index storage ----------------------------------------------------

pub(crate) fn clear_note_analysis(conn: &Connection, note_id: &str) -> Result<()> {
    conn.execute("DELETE FROM block_analysis WHERE note_id = ?1", params![note_id])?;
    conn.execute("DELETE FROM reasoning_chains WHERE note_id = ?1", params![note_id])?;
    Ok(())
}

pub(crate) fn store_note_analysis(conn: &Connection, note: &IndexedNote) -> Result<()> {
    clear_note_analysis(conn, &note.id)?;
    let blocks: Vec<(&str, &str, &str, BlockKind)> = note
        .block_texts
        .iter()
        .map(|b| {
            (
                b.block_id.as_str(),
                b.take_id.as_str(),
                b.text.as_str(),
                BlockKind::parse(&b.kind).unwrap_or(BlockKind::Plain),
            )
        })
        .collect();
    let (analyses, chains) = analyze_note(&note.id, &blocks);
    for a in &analyses {
        let text_hash = sha256_hex(a.text.as_bytes());
        conn.execute(
            "INSERT INTO block_analysis
             (note_id, block_id, take_id, text_hash, sentences_json, pos_json, connectives_json,
              phrases_json, chains_json, kind_suggestion, role, updated_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                note.id,
                a.block_id,
                a.take_id,
                text_hash,
                serde_json::to_string(&a.sentences)?,
                serde_json::to_string(&a.tokens)?,
                serde_json::to_string(&a.connectives)?,
                serde_json::to_string(&a.noun_phrases)?,
                serde_json::to_string(&a.chains)?,
                a.kind_suggestion.map(|k| k.as_str()),
                a.role.map(|r| r.as_str()),
                note.updated_ms,
            ],
        )?;
    }
    for c in &chains {
        conn.execute(
            "INSERT INTO reasoning_chains
             (note_id, block_id, target_block_id, sentence, target_sentence, role, connective, start_byte, end_byte, edge_from, edge_to, edge_kind, confidence)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                note.id,
                c.block_id,
                c.target_block_id,
                c.sentence as i64,
                c.target_sentence.map(|s| s as i64),
                c.role.as_str(),
                c.connective,
                c.start as i64,
                c.end as i64,
                c.suggested_edge.as_ref().map(|e| e.from.clone()),
                c.suggested_edge.as_ref().map(|e| e.to.clone()),
                c.suggested_edge.as_ref().map(|e| e.kind.clone()),
                c.confidence,
            ],
        )?;
    }
    Ok(())
}

fn row_to_analysis(row: &rusqlite::Row<'_>) -> rusqlite::Result<BlockAnalysis> {
    let note_id: String = row.get(0)?;
    let block_id: String = row.get(1)?;
    let take_id: String = row.get(2)?;
    let sentences_json: String = row.get(3)?;
    let pos_json: String = row.get(4)?;
    let connectives_json: String = row.get(5)?;
    let phrases_json: String = row.get(6)?;
    let chains_json: String = row.get(7)?;
    let kind: Option<String> = row.get(8)?;
    let role: Option<String> = row.get(9)?;
    let text: String = row.get::<_, Option<String>>(10)?.unwrap_or_default();
    Ok(BlockAnalysis {
        note_id,
        block_id,
        take_id,
        text,
        sentences: serde_json::from_str(&sentences_json).unwrap_or_default(),
        tokens: serde_json::from_str(&pos_json).unwrap_or_default(),
        connectives: serde_json::from_str(&connectives_json).unwrap_or_default(),
        noun_phrases: serde_json::from_str(&phrases_json).unwrap_or_default(),
        kind_suggestion: kind.as_deref().and_then(BlockKind::parse),
        role: role.as_deref().and_then(ChainRole::parse),
        chains: serde_json::from_str(&chains_json).unwrap_or_default(),
    })
}

impl Vault {
    /// Parsed analysis of every block in a note, in reading order.
    pub fn parse_note(&mut self, note_query: &str) -> Result<NoteParse> {
        let summary = self.resolve_note(note_query)?;
        let conn = &self.index.conn;
        let mut stmt = conn.prepare(
            "SELECT a.note_id, a.block_id, a.take_id, a.sentences_json, a.pos_json,
                    a.connectives_json, a.phrases_json, a.chains_json, a.kind_suggestion, a.role,
                    COALESCE(t.text, '')
             FROM block_analysis a
             LEFT JOIN block_texts t ON t.note_id = a.note_id AND t.block_id = a.block_id
             JOIN blocks b ON b.note_id = a.note_id AND b.block_id = a.block_id
             WHERE a.note_id = ?1
             ORDER BY b.position",
        )?;
        let rows = stmt.query_map(params![summary.id], row_to_analysis)?;
        let mut blocks = Vec::new();
        for row in rows {
            blocks.push(row?);
        }
        // If the derived table is empty (e.g. a vault indexed before the
        // Parser existed), compute live from the document.
        if blocks.is_empty() {
            let doc = self.load_doc(&summary.id)?;
            let blocks_meta = doc.blocks();
            let choices = doc.choices();
            let order = doc.order();
            let mut inputs: Vec<(String, String, String, BlockKind)> = Vec::new();
            for block_id in &order {
                let Some(meta) = blocks_meta.get(block_id) else {
                    continue;
                };
                let take_id = choices
                    .get(block_id)
                    .cloned()
                    .unwrap_or_else(|| meta.default_take.clone());
                let text = doc.take_text(&take_id).unwrap_or_default();
                inputs.push((block_id.clone(), take_id, text, meta.kind));
            }
            let refs: Vec<(&str, &str, &str, BlockKind)> = inputs
                .iter()
                .map(|(a, b, c, d)| (a.as_str(), b.as_str(), c.as_str(), *d))
                .collect();
            let (analyses, _) = analyze_note(&summary.id, &refs);
            blocks = analyses;
        }
        let chains: Vec<ChainLink> = blocks
            .iter()
            .flat_map(|b| b.chains.iter().cloned())
            .collect();
        // De-duplicate chains by (block_id, target_block_id, sentence, start, role).
        let mut seen: HashSet<(String, Option<String>, usize, usize, ChainRole)> = HashSet::new();
        let chains = chains
            .into_iter()
            .filter(|c| seen.insert((c.block_id.clone(), c.target_block_id.clone(), c.sentence, c.start, c.role)))
            .collect();
        Ok(NoteParse {
            note_id: summary.id,
            title: summary.title,
            blocks,
            chains,
        })
    }

    /// Parsed analysis of one block.
    pub fn parse_block(&mut self, note_query: &str, block_query: &str) -> Result<BlockAnalysis> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = crate::vault::resolve_block_id(&doc, block_query)?;
        let conn = &self.index.conn;
        let mut stmt = conn.prepare(
            "SELECT a.note_id, a.block_id, a.take_id, a.sentences_json, a.pos_json,
                    a.connectives_json, a.phrases_json, a.chains_json, a.kind_suggestion, a.role,
                    COALESCE(t.text, '')
             FROM block_analysis a
             LEFT JOIN block_texts t ON t.note_id = a.note_id AND t.block_id = a.block_id
             WHERE a.note_id = ?1 AND a.block_id = ?2",
        )?;
        let mut rows = stmt.query_map(params![id, block_id], row_to_analysis)?;
        if let Some(row) = rows.next() {
            return Ok(row?);
        }
        // Live fallback.
        let blocks_meta = doc.blocks();
        let choices = doc.choices();
        let meta = blocks_meta
            .get(&block_id)
            .ok_or_else(|| crate::AswatthaError::BlockNotFound(block_query.to_string()))?;
        let take_id = choices
            .get(&block_id)
            .cloned()
            .unwrap_or_else(|| meta.default_take.clone());
        let text = doc.take_text(&take_id).unwrap_or_default();
        let ta = analyze_text(&text);
        Ok(BlockAnalysis {
            note_id: id,
            block_id,
            take_id,
            text,
            sentences: ta.sentences,
            tokens: ta.tokens,
            connectives: ta.connectives,
            noun_phrases: ta.noun_phrases,
            kind_suggestion: ta.kind_suggestion,
            role: ta.role,
            chains: Vec::new(),
        })
    }

    /// All reasoning-chain links stored for a note (from the index).
    pub fn reasoning_chains(&mut self, note_query: &str) -> Result<Vec<ChainLink>> {
        let id = self.resolve_note_id(note_query)?;
        let conn = &self.index.conn;
        let mut stmt = conn.prepare(
            "SELECT block_id, target_block_id, sentence, target_sentence, role, connective,
                    start_byte, end_byte, edge_from, edge_to, edge_kind, confidence
             FROM reasoning_chains WHERE note_id = ?1 ORDER BY block_id, sentence, start_byte",
        )?;
        let rows = stmt.query_map(params![id], |row| {
            let role_s: String = row.get(4)?;
            let edge_from: Option<String> = row.get(8)?;
            let edge_to: Option<String> = row.get(9)?;
            let edge_kind: Option<String> = row.get(10)?;
            Ok(ChainLink {
                block_id: row.get(0)?,
                target_block_id: row.get(1)?,
                sentence: row.get::<_, i64>(2)? as usize,
                target_sentence: row.get::<_, Option<i64>>(3)?.map(|s| s as usize),
                role: ChainRole::parse(&role_s).unwrap_or(ChainRole::Claim),
                connective: row.get(5)?,
                start: row.get::<_, i64>(6)? as usize,
                end: row.get::<_, i64>(7)? as usize,
                suggested_edge: match (edge_from, edge_to, edge_kind) {
                    (Some(from), Some(to), Some(kind)) => Some(ChainEdge { from, to, kind }),
                    _ => None,
                },
                confidence: row.get(11)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Parts-of-speech counts for a note (useful for UI summaries).
    pub fn pos_summary(&mut self, note_query: &str) -> Result<BTreeMap<String, usize>> {
        let parse = self.parse_note(note_query)?;
        let mut counts: BTreeMap<String, usize> = BTreeMap::new();
        for b in &parse.blocks {
            for t in &b.tokens {
                *counts.entry(t.pos.as_str().to_string()).or_insert(0) += 1;
            }
        }
        Ok(counts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pos_of(a: &TextAnalysis, word: &str) -> Option<Pos> {
        a.tokens
            .iter()
            .find(|t| t.norm == word)
            .map(|t| t.pos)
    }

    #[test]
    fn tags_basic_parts_of_speech() {
        let a = analyze_text("Rishi writes careful notes in London.");
        assert_eq!(pos_of(&a, "rishi"), Some(Pos::ProperNoun));
        assert_eq!(pos_of(&a, "writes"), Some(Pos::Verb));
        assert_eq!(pos_of(&a, "careful"), Some(Pos::Adjective));
        assert_eq!(pos_of(&a, "notes"), Some(Pos::Noun));
        assert_eq!(pos_of(&a, "in"), Some(Pos::Preposition));
        assert_eq!(pos_of(&a, "london"), Some(Pos::ProperNoun));
    }

    #[test]
    fn tags_closed_classes_and_common_words() {
        let a = analyze_text("The cat sat on the mat, and it was very quiet.");
        assert_eq!(pos_of(&a, "the"), Some(Pos::Determiner));
        assert_eq!(pos_of(&a, "cat"), Some(Pos::Noun));
        assert_eq!(pos_of(&a, "sat"), Some(Pos::Verb));
        assert_eq!(pos_of(&a, "on"), Some(Pos::Preposition));
        assert_eq!(pos_of(&a, "mat"), Some(Pos::Noun));
        assert_eq!(pos_of(&a, "and"), Some(Pos::Conjunction));
        assert_eq!(pos_of(&a, "it"), Some(Pos::Pronoun));
        assert_eq!(pos_of(&a, "was"), Some(Pos::Verb));
        assert_eq!(pos_of(&a, "very"), Some(Pos::Adverb));
        assert_eq!(pos_of(&a, "quiet"), Some(Pos::Adjective));
    }

    #[test]
    fn tags_morphology_and_articles() {
        let a = analyze_text("Photosynthesis converts light energy into chemical energy quickly.");
        assert_eq!(pos_of(&a, "photosynthesis"), Some(Pos::Noun));
        assert_eq!(pos_of(&a, "converts"), Some(Pos::Verb));
        assert_eq!(pos_of(&a, "light"), Some(Pos::Adjective).or(Some(Pos::Noun)));
        assert_eq!(pos_of(&a, "energy"), Some(Pos::Noun));
        assert_eq!(pos_of(&a, "chemical"), Some(Pos::Adjective));
        assert_eq!(pos_of(&a, "quickly"), Some(Pos::Adverb));
        let b = analyze_text("A block is a sentence.");
        assert_eq!(pos_of(&b, "a"), Some(Pos::Determiner));
        assert_eq!(pos_of(&b, "block"), Some(Pos::Noun));
        assert_eq!(pos_of(&b, "is"), Some(Pos::Verb));
        assert_eq!(pos_of(&b, "sentence"), Some(Pos::Noun));
    }

    #[test]
    fn detects_sentences_and_offsets() {
        let text = "Cells convert fuel into energy. They are the basic unit!";
        let a = analyze_text(text);
        assert_eq!(a.sentences.len(), 2);
        assert_eq!(&text[a.sentences[0].start..a.sentences[0].end], "Cells convert fuel into energy.");
        assert_eq!(&text[a.sentences[1].start..a.sentences[1].end], "They are the basic unit!");
        assert!(a.tokens.iter().all(|t| t.sentence <= 1));
    }

    #[test]
    fn detects_reasoning_connectives_and_roles() {
        let a = analyze_text("The plan works because the evidence is strong.");
        let c = a
            .connectives
            .iter()
            .find(|c| c.norm == "because")
            .expect("because connective");
        assert_eq!(c.role, ChainRole::Reason);
        assert!(!c.initial);
        assert_eq!(a.role, Some(ChainRole::Reason));

        let b = analyze_text("For example, cells convert fuel into energy.");
        let c = b
            .connectives
            .iter()
            .find(|c| c.norm == "for example")
            .expect("for example connective");
        assert_eq!(c.role, ChainRole::Example);
        assert!(c.initial);
        assert_eq!(b.kind_suggestion, Some(BlockKind::Evidence));

        let d = analyze_text("If it rains, then the ground is wet.");
        assert!(d.connectives.iter().any(|c| c.norm == "if" && c.role == ChainRole::Condition));
        assert!(d.connectives.iter().any(|c| c.norm == "then" && c.role == ChainRole::Implication));
    }

    #[test]
    fn multi_word_connectives_keep_byte_spans() {
        let text = "In other words, the idea is the seed. Therefore it grows.";
        let a = analyze_text(text);
        let c = a
            .connectives
            .iter()
            .find(|c| c.norm == "in other words")
            .unwrap();
        assert_eq!(&text[c.start..c.end], "In other words");
        assert!(c.initial);
        assert_eq!(c.role, ChainRole::Definition);
        let t = a
            .connectives
            .iter()
            .find(|c| c.norm == "therefore")
            .unwrap();
        assert_eq!(t.role, ChainRole::Implication);
        assert!(t.initial);
    }

    #[test]
    fn suggests_block_kinds() {
        assert_eq!(
            analyze_text("What is a thought?").kind_suggestion,
            Some(BlockKind::Question)
        );
        assert_eq!(
            analyze_text("A block is a sentence or paragraph.").kind_suggestion,
            Some(BlockKind::Definition)
        );
        assert_eq!(
            analyze_text("However, the idea fails in practice.").kind_suggestion,
            Some(BlockKind::Contrast)
        );
        assert_eq!(
            analyze_text("The derivative measures change.").kind_suggestion,
            Some(BlockKind::Claim)
        );
    }

    #[test]
    fn extracts_noun_phrases() {
        let a = analyze_text("The careful gardener writes a small note about the rare plant.");
        assert!(a.noun_phrases.iter().any(|p| p.to_lowercase() == "the careful gardener"));
        assert!(a.noun_phrases.iter().any(|p| p.to_lowercase() == "a small note"));
    }

    #[test]
    fn lemmatizes_common_forms() {
        assert_eq!(lemmatize("writes", Pos::Verb), "write");
        assert_eq!(lemmatize("running", Pos::Verb), "run");
        assert_eq!(lemmatize("notes", Pos::Noun), "note");
        assert_eq!(lemmatize("quickly", Pos::Adverb), "quick");
        assert_eq!(lemmatize("children", Pos::Noun), "child");
        assert_eq!(lemmatize("was", Pos::Verb), "be");
    }

    #[test]
    fn chains_link_blocks_with_suggested_edges() {
        let blocks = [
            ("b1", "t1", "Cells convert fuel into energy.", BlockKind::Plain),
            ("b2", "t2", "Because mitochondria release stored energy.", BlockKind::Plain),
            ("b3", "t3", "Therefore the cell can work.", BlockKind::Plain),
        ];
        let (analyses, chains) = analyze_note("n1", &blocks);
        assert_eq!(analyses.len(), 3);
        let reason = chains.iter().find(|c| c.role == ChainRole::Reason).unwrap();
        assert_eq!(reason.block_id, "b2");
        assert_eq!(reason.target_block_id.as_deref(), Some("b1"));
        let edge = reason.suggested_edge.as_ref().unwrap();
        assert_eq!(edge.kind, "grounds");
        assert_eq!(edge.from, "b2");
        assert_eq!(edge.to, "b1");
        let imp = chains.iter().find(|c| c.role == ChainRole::Implication).unwrap();
        assert_eq!(imp.block_id, "b3");
        let edge = imp.suggested_edge.as_ref().unwrap();
        assert_eq!(edge.kind, "derives");
        assert_eq!(edge.from, "b2");
        assert_eq!(edge.to, "b3");
        // chains are attached to both ends
        assert!(analyses[0].chains.iter().any(|c| c.block_id == "b2"));
        assert!(analyses[1].chains.iter().any(|c| c.block_id == "b2"));
    }
}
