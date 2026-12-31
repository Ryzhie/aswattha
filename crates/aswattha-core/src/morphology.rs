//! English morphology heuristics for the Lexicon (framework §9).
//!
//! Deterministic, dependency-free word-family grouping: part-of-speech
//! inference from suffixes, a curated table of irregular academic families,
//! lemmatisation of inflected forms, inflection generation, and a stopword
//! list. Nothing here touches the network or an external NLP model; the rules
//! are deliberately small and auditable, and the lexicon is user-editable.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WordPos {
    Verb,
    Noun,
    Adjective,
    Adverb,
    Other,
}

impl WordPos {
    pub fn as_str(&self) -> &'static str {
        match self {
            WordPos::Verb => "verb",
            WordPos::Noun => "noun",
            WordPos::Adjective => "adjective",
            WordPos::Adverb => "adverb",
            WordPos::Other => "other",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "verb" | "v" => Some(WordPos::Verb),
            "noun" | "n" => Some(WordPos::Noun),
            "adjective" | "adj" | "a" => Some(WordPos::Adjective),
            "adverb" | "adv" | "r" => Some(WordPos::Adverb),
            "other" | "word" | "x" => Some(WordPos::Other),
            _ => None,
        }
    }

    pub fn order(&self) -> u8 {
        match self {
            WordPos::Verb => 0,
            WordPos::Noun => 1,
            WordPos::Adjective => 2,
            WordPos::Adverb => 3,
            WordPos::Other => 4,
        }
    }
}

/// Common English function words kept out of the Lexicon's automatic
/// vocabulary (they still count in raw text statistics).
pub const STOPWORDS: &[&str] = &[
    "a", "about", "above", "after", "again", "against", "all", "almost", "along", "already", "also",
    "although", "always", "am", "among", "an", "and", "another", "any", "anyone", "anything",
    "are", "aren", "around", "as", "at", "away", "back", "be", "became", "because", "become",
    "becomes", "been", "before", "being", "below", "between", "both", "but", "by", "can", "cannot",
    "could", "couldn", "did", "didn", "do", "does", "doesn", "doing", "don", "done", "down",
    "during", "each", "either", "else", "enough", "even", "ever", "every", "everyone",
    "everything", "few", "for", "from", "further", "get", "gets", "getting", "give", "given",
    "go", "goes", "going", "got", "had", "hadn", "has", "hasn", "have", "haven", "having", "he",
    "her", "here", "hers", "herself", "him", "himself", "his", "how", "however", "i", "if", "in",
    "into", "is", "isn", "it", "its", "itself", "just", "keep", "kept", "know", "last", "least",
    "less", "let", "like", "likely", "long", "look", "made", "make", "makes", "making", "many",
    "may", "me", "might", "mine", "more", "most", "much", "must", "my", "myself", "near", "need",
    "needs", "neither", "never", "new", "next", "no", "nor", "not", "nothing", "now", "of", "off",
    "often", "on", "once", "one", "ones", "only", "onto", "or", "other", "others", "our", "ours",
    "ourselves", "out", "over", "own", "part", "per", "perhaps", "put", "quite", "rather",
    "really", "right", "said", "same", "say", "says", "see", "seem", "seemed", "seems", "seen",
    "several", "shall", "she", "should", "shouldn", "show", "shows", "since", "so", "some",
    "someone", "something", "sometimes", "still", "such", "take", "taken", "than", "that", "the",
    "their", "theirs", "them", "themselves", "then", "there", "therefore", "these", "they",
    "thing", "things", "think", "this", "those", "though", "through", "thus", "to", "together",
    "too", "toward", "towards", "under", "until", "up", "upon", "us", "use", "used", "uses",
    "using", "very", "via", "want", "was", "wasn", "way", "we", "well", "were", "weren", "what",
    "whatever", "when", "where", "whether", "which", "while", "who", "whom", "whose", "why",
    "will", "with", "within", "without", "won", "would", "wouldn", "yet", "you", "your", "yours",
    "yourself", "yourselves",
];

pub fn is_stopword(word: &str) -> bool {
    let w = word.trim().to_lowercase();
    STOPWORDS.contains(&w.as_str())
}

/// Curated irregular / high-frequency academic families: surface -> (lemma,
/// root, pos). Entries override the suffix rules so common derivations stay in
/// one family even when their spelling shifts.
const IRREGULAR: &[(&str, &str, &str, WordPos)] = &[
    // analysis / analyse / analytical
    ("analysis", "analysis", "analys", WordPos::Noun),
    ("analyses", "analysis", "analys", WordPos::Noun),
    ("analyse", "analyse", "analys", WordPos::Verb),
    ("analyze", "analyze", "analys", WordPos::Verb),
    ("analysed", "analyse", "analys", WordPos::Verb),
    ("analyzed", "analyze", "analys", WordPos::Verb),
    ("analysing", "analyse", "analys", WordPos::Verb),
    ("analyzing", "analyze", "analys", WordPos::Verb),
    ("analytical", "analytical", "analys", WordPos::Adjective),
    ("analytically", "analytically", "analys", WordPos::Adverb),
    ("analyst", "analyst", "analys", WordPos::Noun),
    ("analysts", "analyst", "analys", WordPos::Noun),
    ("policy", "policy", "polit", WordPos::Noun),
    ("policies", "policy", "polit", WordPos::Noun),
    // specification / specify / specific
    ("specification", "specification", "spec", WordPos::Noun),
    ("specifications", "specification", "spec", WordPos::Noun),
    ("specify", "specify", "spec", WordPos::Verb),
    ("specifies", "specify", "spec", WordPos::Verb),
    ("specified", "specify", "spec", WordPos::Verb),
    ("specifying", "specify", "spec", WordPos::Verb),
    ("specific", "specific", "spec", WordPos::Adjective),
    ("specifically", "specifically", "spec", WordPos::Adverb),
    ("specificity", "specificity", "spec", WordPos::Noun),
    ("spec", "spec", "spec", WordPos::Noun),
    ("specs", "spec", "spec", WordPos::Noun),
    // hypothesis / hypothetical
    ("hypothesis", "hypothesis", "hypothes", WordPos::Noun),
    ("hypotheses", "hypothesis", "hypothes", WordPos::Noun),
    ("hypothetical", "hypothetical", "hypothes", WordPos::Adjective),
    ("hypothetically", "hypothetically", "hypothes", WordPos::Adverb),
    ("hypothesise", "hypothesise", "hypothes", WordPos::Verb),
    ("hypothesize", "hypothesize", "hypothes", WordPos::Verb),
    // theory / theoretical
    ("theory", "theory", "theor", WordPos::Noun),
    ("theories", "theory", "theor", WordPos::Noun),
    ("theoretical", "theoretical", "theor", WordPos::Adjective),
    ("theoretically", "theoretically", "theor", WordPos::Adverb),
    ("theorise", "theorise", "theor", WordPos::Verb),
    ("theorize", "theorize", "theor", WordPos::Verb),
    // differentiate / difference / different
    ("different", "different", "differ", WordPos::Adjective),
    ("difference", "difference", "differ", WordPos::Noun),
    ("differences", "difference", "differ", WordPos::Noun),
    ("differently", "differently", "differ", WordPos::Adverb),
    ("differ", "differ", "differ", WordPos::Verb),
    ("differs", "differ", "differ", WordPos::Verb),
    ("differed", "differ", "differ", WordPos::Verb),
    ("differing", "differ", "differ", WordPos::Verb),
    ("differentiate", "differentiate", "differ", WordPos::Verb),
    ("differentiated", "differentiate", "differ", WordPos::Verb),
    ("differentiating", "differentiate", "differ", WordPos::Verb),
    ("differentiation", "differentiation", "differ", WordPos::Noun),
    ("differential", "differential", "differ", WordPos::Noun),
    ("differentials", "differential", "differ", WordPos::Noun),
    // describe / description / descriptive
    ("describe", "describe", "describ", WordPos::Verb),
    ("describes", "describe", "describ", WordPos::Verb),
    ("described", "describe", "describ", WordPos::Verb),
    ("describing", "describe", "describ", WordPos::Verb),
    ("description", "description", "describ", WordPos::Noun),
    ("descriptions", "description", "describ", WordPos::Noun),
    ("descriptive", "descriptive", "describ", WordPos::Adjective),
    // produce / product / production
    ("produce", "produce", "produc", WordPos::Verb),
    ("produces", "produce", "produc", WordPos::Verb),
    ("produced", "produce", "produc", WordPos::Verb),
    ("producing", "produce", "produc", WordPos::Verb),
    ("product", "product", "produc", WordPos::Noun),
    ("products", "product", "produc", WordPos::Noun),
    ("production", "production", "produc", WordPos::Noun),
    ("productive", "productive", "produc", WordPos::Adjective),
    ("productivity", "productivity", "produc", WordPos::Noun),
    // construct / construction / constructive
    ("construct", "construct", "construct", WordPos::Verb),
    ("constructs", "construct", "construct", WordPos::Verb),
    ("constructed", "construct", "construct", WordPos::Verb),
    ("constructing", "construct", "construct", WordPos::Verb),
    ("construction", "construction", "construct", WordPos::Noun),
    ("constructions", "construction", "construct", WordPos::Noun),
    ("constructive", "constructive", "construct", WordPos::Adjective),
    // assume / assumption
    ("assume", "assume", "assum", WordPos::Verb),
    ("assumes", "assume", "assum", WordPos::Verb),
    ("assumed", "assume", "assum", WordPos::Verb),
    ("assuming", "assume", "assum", WordPos::Verb),
    ("assumption", "assumption", "assum", WordPos::Noun),
    ("assumptions", "assumption", "assum", WordPos::Noun),
    // consume / consumption
    ("consume", "consume", "consum", WordPos::Verb),
    ("consumes", "consume", "consum", WordPos::Verb),
    ("consumed", "consume", "consum", WordPos::Verb),
    ("consuming", "consume", "consum", WordPos::Verb),
    ("consumption", "consumption", "consum", WordPos::Noun),
    ("consumer", "consumer", "consum", WordPos::Noun),
    ("consumers", "consumer", "consum", WordPos::Noun),
    // receive / reception
    ("receive", "receive", "recept", WordPos::Verb),
    ("receives", "receive", "recept", WordPos::Verb),
    ("received", "receive", "recept", WordPos::Verb),
    ("receiving", "receive", "recept", WordPos::Verb),
    ("reception", "reception", "recept", WordPos::Noun),
    // perceive / perception / perceptive
    ("perceive", "perceive", "percept", WordPos::Verb),
    ("perceives", "perceive", "percept", WordPos::Verb),
    ("perceived", "perceive", "percept", WordPos::Verb),
    ("perceiving", "perceive", "percept", WordPos::Verb),
    ("perception", "perception", "percept", WordPos::Noun),
    ("perceptions", "perception", "percept", WordPos::Noun),
    ("perceptive", "perceptive", "percept", WordPos::Adjective),
    // introduce / introduction
    ("introduce", "introduce", "introduct", WordPos::Verb),
    ("introduces", "introduce", "introduct", WordPos::Verb),
    ("introduced", "introduce", "introduct", WordPos::Verb),
    ("introducing", "introduce", "introduct", WordPos::Verb),
    ("introduction", "introduction", "introduct", WordPos::Noun),
    ("introductory", "introductory", "introduct", WordPos::Adjective),
    // reduce / reduction
    ("reduce", "reduce", "reduc", WordPos::Verb),
    ("reduces", "reduce", "reduc", WordPos::Verb),
    ("reduced", "reduce", "reduc", WordPos::Verb),
    ("reducing", "reduce", "reduc", WordPos::Verb),
    ("reduction", "reduction", "reduc", WordPos::Noun),
    ("reductions", "reduction", "reduc", WordPos::Noun),
    // explain / explanation
    ("explain", "explain", "explan", WordPos::Verb),
    ("explains", "explain", "explan", WordPos::Verb),
    ("explained", "explain", "explan", WordPos::Verb),
    ("explaining", "explain", "explan", WordPos::Verb),
    ("explanation", "explanation", "explan", WordPos::Noun),
    ("explanations", "explanation", "explan", WordPos::Noun),
    ("explanatory", "explanatory", "explan", WordPos::Adjective),
    // maintain / maintenance
    ("maintain", "maintain", "maintain", WordPos::Verb),
    ("maintains", "maintain", "maintain", WordPos::Verb),
    ("maintained", "maintain", "maintain", WordPos::Verb),
    ("maintaining", "maintain", "maintain", WordPos::Verb),
    ("maintenance", "maintenance", "maintain", WordPos::Noun),
    // create / creation / creative
    ("create", "create", "creat", WordPos::Verb),
    ("creates", "create", "creat", WordPos::Verb),
    ("created", "create", "creat", WordPos::Verb),
    ("creating", "create", "creat", WordPos::Verb),
    ("creation", "creation", "creat", WordPos::Noun),
    ("creative", "creative", "creat", WordPos::Adjective),
    ("creativity", "creativity", "creat", WordPos::Noun),
    ("creatively", "creatively", "creat", WordPos::Adverb),
    // value / valuable / evaluate
    ("value", "value", "valu", WordPos::Noun),
    ("values", "value", "valu", WordPos::Noun),
    ("valuable", "valuable", "valu", WordPos::Adjective),
    ("valuation", "valuation", "valu", WordPos::Noun),
    ("evaluate", "evaluate", "evalu", WordPos::Verb),
    ("evaluates", "evaluate", "evalu", WordPos::Verb),
    ("evaluated", "evaluate", "evalu", WordPos::Verb),
    ("evaluating", "evaluate", "evalu", WordPos::Verb),
    ("evaluation", "evaluation", "evalu", WordPos::Noun),
    // vary / variable / variation
    ("vary", "vary", "vari", WordPos::Verb),
    ("varies", "vary", "vari", WordPos::Verb),
    ("varied", "vary", "vari", WordPos::Verb),
    ("varying", "vary", "vari", WordPos::Verb),
    ("variable", "variable", "vari", WordPos::Noun),
    ("variables", "variable", "vari", WordPos::Noun),
    ("variation", "variation", "vari", WordPos::Noun),
    ("variations", "variation", "vari", WordPos::Noun),
    ("various", "various", "vari", WordPos::Adjective),
    ("variety", "variety", "vari", WordPos::Noun),
    // apply / application / applicable
    ("apply", "apply", "applic", WordPos::Verb),
    ("applies", "apply", "applic", WordPos::Verb),
    ("applied", "apply", "applic", WordPos::Verb),
    ("applying", "apply", "applic", WordPos::Verb),
    ("application", "application", "applic", WordPos::Noun),
    ("applications", "application", "applic", WordPos::Noun),
    ("applicable", "applicable", "applic", WordPos::Adjective),
    // imply / implication
    ("imply", "imply", "implic", WordPos::Verb),
    ("implies", "imply", "implic", WordPos::Verb),
    ("implied", "imply", "implic", WordPos::Verb),
    ("implying", "imply", "implic", WordPos::Verb),
    ("implication", "implication", "implic", WordPos::Noun),
    ("implications", "implication", "implic", WordPos::Noun),
    ("implicit", "implicit", "implic", WordPos::Adjective),
    ("implicitly", "implicitly", "implic", WordPos::Adverb),
    // rely / reliable / reliance
    ("rely", "rely", "reli", WordPos::Verb),
    ("relies", "rely", "reli", WordPos::Verb),
    ("relied", "rely", "reli", WordPos::Verb),
    ("relying", "rely", "reli", WordPos::Verb),
    ("reliable", "reliable", "reli", WordPos::Adjective),
    ("reliability", "reliability", "reli", WordPos::Noun),
    ("reliance", "reliance", "reli", WordPos::Noun),
    // simplify / simple / simply
    ("simple", "simple", "simpl", WordPos::Adjective),
    ("simpler", "simple", "simpl", WordPos::Adjective),
    ("simplest", "simple", "simpl", WordPos::Adjective),
    ("simply", "simply", "simpl", WordPos::Adverb),
    ("simplify", "simplify", "simpl", WordPos::Verb),
    ("simplifies", "simplify", "simpl", WordPos::Verb),
    ("simplified", "simplify", "simpl", WordPos::Verb),
    ("simplification", "simplification", "simpl", WordPos::Noun),
    ("simplicity", "simplicity", "simpl", WordPos::Noun),
    // multiply / multiple
    ("multiply", "multiply", "multipl", WordPos::Verb),
    ("multiplies", "multiply", "multipl", WordPos::Verb),
    ("multiplied", "multiply", "multipl", WordPos::Verb),
    ("multiplying", "multiply", "multipl", WordPos::Verb),
    ("multiple", "multiple", "multipl", WordPos::Noun),
    ("multiples", "multiple", "multipl", WordPos::Noun),
    ("multiplication", "multiplication", "multipl", WordPos::Noun),
    ("multiplicative", "multiplicative", "multipl", WordPos::Adjective),
    // signify / significant / significance
    ("signify", "signify", "signific", WordPos::Verb),
    ("signifies", "signify", "signific", WordPos::Verb),
    ("signified", "signify", "signific", WordPos::Verb),
    ("significant", "significant", "signific", WordPos::Adjective),
    ("significantly", "significantly", "signific", WordPos::Adverb),
    ("significance", "significance", "signific", WordPos::Noun),
    // recognise / recognition
    ("recognise", "recognise", "recogn", WordPos::Verb),
    ("recognize", "recognize", "recogn", WordPos::Verb),
    ("recognised", "recognise", "recogn", WordPos::Verb),
    ("recognized", "recognize", "recogn", WordPos::Verb),
    ("recognising", "recognise", "recogn", WordPos::Verb),
    ("recognition", "recognition", "recogn", WordPos::Noun),
    ("recognisable", "recognisable", "recogn", WordPos::Adjective),
    // know / knowledge
    ("know", "know", "know", WordPos::Verb),
    ("knows", "know", "know", WordPos::Verb),
    ("knew", "know", "know", WordPos::Verb),
    ("known", "know", "know", WordPos::Verb),
    ("knowing", "know", "know", WordPos::Verb),
    ("knowledge", "knowledge", "know", WordPos::Noun),
    ("knowledgeable", "knowledgeable", "know", WordPos::Adjective),
    // think / thought
    ("think", "think", "think", WordPos::Verb),
    ("thinks", "think", "think", WordPos::Verb),
    ("thought", "thought", "think", WordPos::Noun),
    ("thoughts", "thought", "think", WordPos::Noun),
    ("thinking", "think", "think", WordPos::Verb),
    // write / writing / written
    ("write", "write", "writ", WordPos::Verb),
    ("writes", "write", "writ", WordPos::Verb),
    ("wrote", "write", "writ", WordPos::Verb),
    ("written", "write", "writ", WordPos::Verb),
    ("writing", "write", "writ", WordPos::Verb),
    ("writer", "writer", "writ", WordPos::Noun),
    ("writers", "writer", "writ", WordPos::Noun),
    // read / reading / reader
    ("read", "read", "read", WordPos::Verb),
    ("reads", "read", "read", WordPos::Verb),
    ("reading", "read", "read", WordPos::Verb),
    ("readings", "reading", "read", WordPos::Noun),
    ("reader", "reader", "read", WordPos::Noun),
    ("readers", "reader", "read", WordPos::Noun),
    // build / building
    ("build", "build", "build", WordPos::Verb),
    ("builds", "build", "build", WordPos::Verb),
    ("built", "build", "build", WordPos::Verb),
    ("building", "build", "build", WordPos::Verb),
    ("buildings", "building", "build", WordPos::Noun),
    // learn / learning
    ("learn", "learn", "learn", WordPos::Verb),
    ("learns", "learn", "learn", WordPos::Verb),
    ("learned", "learn", "learn", WordPos::Verb),
    ("learnt", "learn", "learn", WordPos::Verb),
    ("learning", "learn", "learn", WordPos::Noun),
    // teach / teaching / teacher
    ("teach", "teach", "teach", WordPos::Verb),
    ("teaches", "teach", "teach", WordPos::Verb),
    ("taught", "teach", "teach", WordPos::Verb),
    ("teaching", "teach", "teach", WordPos::Verb),
    ("teacher", "teacher", "teach", WordPos::Noun),
    ("teachers", "teacher", "teach", WordPos::Noun),
    // mean / meaning
    ("mean", "mean", "mean", WordPos::Verb),
    ("means", "mean", "mean", WordPos::Verb),
    ("meant", "mean", "mean", WordPos::Verb),
    ("meaning", "mean", "mean", WordPos::Noun),
    ("meaningful", "meaningful", "mean", WordPos::Adjective),
    ("meaningless", "meaningless", "mean", WordPos::Adjective),
    // science / scientific / scientist
    ("science", "science", "sci", WordPos::Noun),
    ("sciences", "science", "sci", WordPos::Noun),
    ("scientific", "scientific", "sci", WordPos::Adjective),
    ("scientifically", "scientifically", "sci", WordPos::Adverb),
    ("scientist", "scientist", "sci", WordPos::Noun),
    ("scientists", "scientist", "sci", WordPos::Noun),
    // language / linguistic
    ("language", "language", "lingu", WordPos::Noun),
    ("languages", "language", "lingu", WordPos::Noun),
    ("linguistic", "linguistic", "lingu", WordPos::Adjective),
    ("linguistics", "linguistics", "lingu", WordPos::Noun),
    // argue / argument
    ("argue", "argue", "argu", WordPos::Verb),
    ("argues", "argue", "argu", WordPos::Verb),
    ("argued", "argue", "argu", WordPos::Verb),
    ("arguing", "argue", "argu", WordPos::Verb),
    ("argument", "argument", "argu", WordPos::Noun),
    ("arguments", "argument", "argu", WordPos::Noun),
    ("argumentative", "argumentative", "argu", WordPos::Adjective),
    // clear / clarity
    ("clear", "clear", "clear", WordPos::Adjective),
    ("clearer", "clear", "clear", WordPos::Adjective),
    ("clearly", "clearly", "clear", WordPos::Adverb),
    ("clarity", "clarity", "clear", WordPos::Noun),
    ("clarify", "clarify", "clear", WordPos::Verb),
    ("clarifies", "clarify", "clear", WordPos::Verb),
    ("clarified", "clarify", "clear", WordPos::Verb),
    ("clarification", "clarification", "clear", WordPos::Noun),
    // deep / depth
    ("deep", "deep", "deep", WordPos::Adjective),
    ("deeper", "deep", "deep", WordPos::Adjective),
    ("deeply", "deeply", "deep", WordPos::Adverb),
    ("depth", "depth", "deep", WordPos::Noun),
    ("depths", "depth", "deep", WordPos::Noun),
    // wide / width
    ("wide", "wide", "wid", WordPos::Adjective),
    ("wider", "wide", "wid", WordPos::Adjective),
    ("widely", "widely", "wid", WordPos::Adverb),
    ("width", "width", "wid", WordPos::Noun),
    // long / length
    ("long", "long", "long", WordPos::Adjective),
    ("longer", "long", "long", WordPos::Adjective),
    ("longest", "long", "long", WordPos::Adjective),
    ("length", "length", "long", WordPos::Noun),
    ("lengths", "length", "long", WordPos::Noun),
    ("lengthy", "lengthy", "long", WordPos::Adjective),
    // strong / strength
    ("strong", "strong", "strong", WordPos::Adjective),
    ("stronger", "strong", "strong", WordPos::Adjective),
    ("strongest", "strong", "strong", WordPos::Adjective),
    ("strongly", "strongly", "strong", WordPos::Adverb),
    ("strength", "strength", "strong", WordPos::Noun),
    ("strengths", "strength", "strong", WordPos::Noun),
    ("strengthen", "strengthen", "strong", WordPos::Verb),
    // true / truth
    ("true", "true", "tru", WordPos::Adjective),
    ("truer", "true", "tru", WordPos::Adjective),
    ("truly", "truly", "tru", WordPos::Adverb),
    ("truth", "truth", "tru", WordPos::Noun),
    ("truths", "truth", "tru", WordPos::Noun),
    // high / height
    ("high", "high", "high", WordPos::Adjective),
    ("higher", "high", "high", WordPos::Adjective),
    ("highest", "high", "high", WordPos::Adjective),
    ("highly", "highly", "high", WordPos::Adverb),
    ("height", "height", "high", WordPos::Noun),
    // able / ability / enable
    ("able", "able", "abl", WordPos::Adjective),
    ("ability", "ability", "abl", WordPos::Noun),
    ("abilities", "ability", "abl", WordPos::Noun),
    ("unable", "unable", "abl", WordPos::Adjective),
    ("enable", "enable", "abl", WordPos::Verb),
    ("enables", "enable", "abl", WordPos::Verb),
    ("enabled", "enable", "abl", WordPos::Verb),
    ("enabling", "enable", "abl", WordPos::Verb),
    // practice / practical / practise
    ("practice", "practice", "pract", WordPos::Noun),
    ("practices", "practice", "pract", WordPos::Noun),
    ("practise", "practise", "pract", WordPos::Verb),
    ("practised", "practise", "pract", WordPos::Verb),
    ("practical", "practical", "pract", WordPos::Adjective),
    ("practically", "practically", "pract", WordPos::Adverb),
    ("practitioner", "practitioner", "pract", WordPos::Noun),
    // sense / sensible / sensory
    ("sense", "sense", "sens", WordPos::Noun),
    ("senses", "sense", "sens", WordPos::Noun),
    ("sensible", "sensible", "sens", WordPos::Adjective),
    ("sensory", "sensory", "sens", WordPos::Adjective),
    ("sensitive", "sensitive", "sens", WordPos::Adjective),
    ("sensitivity", "sensitivity", "sens", WordPos::Noun),
    // pose / position / positive
    ("pose", "pose", "pos", WordPos::Verb),
    ("poses", "pose", "pos", WordPos::Verb),
    ("posed", "pose", "pos", WordPos::Verb),
    ("posing", "pose", "pos", WordPos::Verb),
    ("position", "position", "pos", WordPos::Noun),
    ("positions", "position", "pos", WordPos::Noun),
    ("positive", "positive", "pos", WordPos::Adjective),
    ("positively", "positively", "pos", WordPos::Adverb),
    // compose / composition
    ("compose", "compose", "compos", WordPos::Verb),
    ("composes", "compose", "compos", WordPos::Verb),
    ("composed", "compose", "compos", WordPos::Verb),
    ("composing", "compose", "compos", WordPos::Verb),
    ("composition", "composition", "compos", WordPos::Noun),
    ("composite", "composite", "compos", WordPos::Adjective),
    // represent / representation
    ("represent", "represent", "represent", WordPos::Verb),
    ("represents", "represent", "represent", WordPos::Verb),
    ("represented", "represent", "represent", WordPos::Verb),
    ("representing", "represent", "represent", WordPos::Verb),
    ("representation", "representation", "represent", WordPos::Noun),
    ("representations", "representation", "represent", WordPos::Noun),
    ("representative", "representative", "represent", WordPos::Noun),
    // compute / computation / computer
    ("compute", "compute", "comput", WordPos::Verb),
    ("computes", "compute", "comput", WordPos::Verb),
    ("computed", "compute", "comput", WordPos::Verb),
    ("computing", "compute", "comput", WordPos::Verb),
    ("computation", "computation", "comput", WordPos::Noun),
    ("computational", "computational", "comput", WordPos::Adjective),
    ("computer", "computer", "comput", WordPos::Noun),
    ("computers", "computer", "comput", WordPos::Noun),
    // efficiency / efficient
    ("efficient", "efficient", "effici", WordPos::Adjective),
    ("efficiently", "efficiently", "effici", WordPos::Adverb),
    ("efficiency", "efficiency", "effici", WordPos::Noun),
    ("inefficient", "inefficient", "effici", WordPos::Adjective),
    // synthesis / synthetic
    ("synthesis", "synthesis", "synthes", WordPos::Noun),
    ("syntheses", "synthesis", "synthes", WordPos::Noun),
    ("synthesise", "synthesise", "synthes", WordPos::Verb),
    ("synthesize", "synthesize", "synthes", WordPos::Verb),
    ("synthetic", "synthetic", "synthes", WordPos::Adjective),
    // emphasis / emphatic
    ("emphasis", "emphasis", "emphas", WordPos::Noun),
    ("emphasise", "emphasise", "emphas", WordPos::Verb),
    ("emphasize", "emphasize", "emphas", WordPos::Verb),
    ("emphatic", "emphatic", "emphas", WordPos::Adjective),
    // physics / physical
    ("physics", "physics", "phys", WordPos::Noun),
    ("physical", "physical", "phys", WordPos::Adjective),
    ("physically", "physically", "phys", WordPos::Adverb),
    ("physicist", "physicist", "phys", WordPos::Noun),
    ("physicists", "physicist", "phys", WordPos::Noun),
    // biology / biological
    ("biology", "biology", "biolog", WordPos::Noun),
    ("biological", "biological", "biolog", WordPos::Adjective),
    ("biologically", "biologically", "biolog", WordPos::Adverb),
    ("biologist", "biologist", "biolog", WordPos::Noun),
    // formula / formulate
    ("formula", "formula", "formul", WordPos::Noun),
    ("formulas", "formula", "formul", WordPos::Noun),
    ("formulae", "formula", "formul", WordPos::Noun),
    ("formulate", "formulate", "formul", WordPos::Verb),
    ("formulated", "formulate", "formul", WordPos::Verb),
    ("formulating", "formulate", "formul", WordPos::Verb),
    ("formulation", "formulation", "formul", WordPos::Noun),
    // origin / original
    ("origin", "origin", "origin", WordPos::Noun),
    ("origins", "origin", "origin", WordPos::Noun),
    ("original", "original", "origin", WordPos::Adjective),
    ("originally", "originally", "origin", WordPos::Adverb),
    ("originate", "originate", "origin", WordPos::Verb),
    // education / educate
    ("educate", "educate", "educ", WordPos::Verb),
    ("educated", "educate", "educ", WordPos::Verb),
    ("education", "education", "educ", WordPos::Noun),
    ("educational", "educational", "educ", WordPos::Adjective),
    ("educator", "educator", "educ", WordPos::Noun),
    // compute / organise etc. where -ise and -ize spellings meet
    ("organise", "organise", "organ", WordPos::Verb),
    ("organize", "organize", "organ", WordPos::Verb),
    ("organised", "organise", "organ", WordPos::Verb),
    ("organized", "organize", "organ", WordPos::Verb),
    ("organisation", "organisation", "organ", WordPos::Noun),
    ("organization", "organization", "organ", WordPos::Noun),
    ("organic", "organic", "organ", WordPos::Adjective),
    // judge / judgement
    ("judge", "judge", "judg", WordPos::Verb),
    ("judges", "judge", "judg", WordPos::Verb),
    ("judged", "judge", "judg", WordPos::Verb),
    ("judging", "judge", "judg", WordPos::Verb),
    ("judgement", "judgement", "judg", WordPos::Noun),
    ("judgment", "judgment", "judg", WordPos::Noun),
    ("judgements", "judgement", "judg", WordPos::Noun),
    ("judgments", "judgment", "judg", WordPos::Noun),
    // singular-looking plurals: series, species
    ("series", "series", "ser", WordPos::Noun),
    ("species", "species", "spec", WordPos::Noun),
];

fn irregular(word: &str) -> Option<&'static (&'static str, &'static str, &'static str, WordPos)> {
    let w = word.trim().to_lowercase();
    IRREGULAR.iter().find(|(surface, _, _, _)| *surface == w)
}

/// Lemmatise an inflected surface form. `vocab` (if given) breaks ties in
/// favour of a candidate that actually exists in the vault's vocabulary.
pub fn lemma_of(word: &str, vocab: Option<&HashSet<String>>) -> String {
    let w = word.trim().to_lowercase();
    if w.is_empty() {
        return w;
    }
    if let Some((_, lemma, _, _)) = irregular(&w) {
        return (*lemma).to_string();
    }
    let pick = |candidates: &[String]| -> Option<String> {
        if let Some(v) = vocab {
            for c in candidates {
                if v.contains(c) {
                    return Some(c.clone());
                }
            }
        }
        None
    };

    if w.len() > 4 && w.ends_with("ies") && !w.ends_with("eies") {
        let stem = format!("{}y", &w[..w.len() - 3]);
        if let Some(hit) = pick(&[stem.clone(), format!("{}ie", &w[..w.len() - 1])]) {
            return hit;
        }
        return stem;
    }
    if w.len() > 4 && w.ends_with("ves") {
        // leaves -> leaf, lives -> life, wolves -> wolf; fall back to -ve.
        let leaf = format!("{}f", &w[..w.len() - 3]);
        let life = format!("{}fe", &w[..w.len() - 3]);
        if let Some(hit) = pick(&[leaf.clone(), life.clone()]) {
            return hit;
        }
    }
    if w.len() > 4 && w.ends_with("sses") {
        let stem = w[..w.len() - 2].to_string();
        if let Some(hit) = pick(std::slice::from_ref(&stem)) {
            return hit;
        }
        return stem;
    }
    if w.len() > 3 && w.ends_with("ses") && !w.ends_with("sses") {
        // cases -> case, uses -> use, phrases -> phrase, but processes handled above.
        let stem = w[..w.len() - 1].to_string();
        if let Some(hit) = pick(std::slice::from_ref(&stem)) {
            return hit;
        }
        return stem;
    }
    if w.len() > 3
        && (w.ends_with("xes") || w.ends_with("zes") || w.ends_with("ches") || w.ends_with("shes"))
    {
        let stem = w[..w.len() - 2].to_string();
        if let Some(hit) = pick(std::slice::from_ref(&stem)) {
            return hit;
        }
        return stem;
    }
    if w.len() > 3 && w.ends_with('s') && !w.ends_with("ss") && !w.ends_with("us") && !w.ends_with("is") {
        let stem = w[..w.len() - 1].to_string();
        if let Some(hit) = pick(std::slice::from_ref(&stem)) {
            return hit;
        }
        return stem;
    }
    if w.len() > 4 && w.ends_with("ied") {
        let stem = format!("{}y", &w[..w.len() - 3]);
        if let Some(hit) = pick(std::slice::from_ref(&stem)) {
            return hit;
        }
        return stem;
    }
    if w.len() > 3 && w.ends_with("ed") {
        let mut cands: Vec<String> = Vec::new();
        // doubled consonant: stopped -> stop, called -> call, added -> add
        let base = &w[..w.len() - 2];
        let bytes = base.as_bytes();
        if bytes.len() >= 2 && bytes[bytes.len() - 1] == bytes[bytes.len() - 2] && !matches!(bytes[bytes.len() - 1], b'l' | b's' | b'z') {
            cands.push(base[..base.len() - 1].to_string());
        }
        if w.ends_with("lled") {
            cands.push(base[..base.len() - 1].to_string());
        }
        cands.push(base.to_string());
        cands.push(format!("{base}e"));
        if let Some(hit) = pick(&cands) {
            return hit;
        }
        // Spelling rules for the common Latin verb endings.
        if w.ends_with("ised") || w.ends_with("ized") {
            return w[..w.len() - 1].to_string();
        }
        if w.ends_with("ated") || w.ends_with("uted") || w.ends_with("ited") || w.ends_with("oted") {
            return w[..w.len() - 1].to_string();
        }
        if w.ends_with("ived") || w.ends_with("osed") || w.ends_with("ured") || w.ends_with("ired") || w.ends_with("ored") || w.ends_with("ved") || w.ends_with("iled") {
            return w[..w.len() - 1].to_string();
        }
        if w.ends_with("ced") || w.ends_with("ged") || w.ends_with("ded") {
            if w.ends_with("dded") {
                return base.to_string();
            }
            return w[..w.len() - 1].to_string();
        }
        if w.ends_with("used") {
            if w.ends_with("cused") || w.ends_with("gused") {
                return base.to_string();
            }
            return w[..w.len() - 1].to_string();
        }
        if w.ends_with("sed") && !w.ends_with("ssed") {
            return w[..w.len() - 1].to_string();
        }
        if w.ends_with("bled") || w.ends_with("pled") || w.ends_with("tled") || w.ends_with("dled") || w.ends_with("gled") {
            return w[..w.len() - 1].to_string();
        }
        if w.ends_with("lled") || w.ends_with("pped") || w.ends_with("tted") || w.ends_with("nned") || w.ends_with("rred") || w.ends_with("gged") || w.ends_with("mmed") {
            let b = &w[..w.len() - 2];
            return b[..b.len() - 1].to_string();
        }
        return base.to_string();
    }
    if w.len() > 4 && w.ends_with("ing") {
        let base = &w[..w.len() - 3];
        let bytes = base.as_bytes();
        let mut cands: Vec<String> = Vec::new();
        if bytes.len() >= 2 && bytes[bytes.len() - 1] == bytes[bytes.len() - 2] && !matches!(bytes[bytes.len() - 1], b'l' | b's' | b'z') {
            cands.push(base[..base.len() - 1].to_string());
        }
        cands.push(base.to_string());
        cands.push(format!("{base}e"));
        if let Some(hit) = pick(&cands) {
            return hit;
        }
        if w.ends_with("ising") || w.ends_with("izing") {
            return format!("{base}e");
        }
        if w.ends_with("ating") || w.ends_with("uting") || w.ends_with("iting") || w.ends_with("oting") {
            return format!("{base}e");
        }
        if w.ends_with("iving") || w.ends_with("osing") || w.ends_with("uring") || w.ends_with("iring") || w.ends_with("oring") || w.ends_with("ving") {
            return format!("{base}e");
        }
        if w.ends_with("cing") || w.ends_with("ging") || w.ends_with("bing") || w.ends_with("ding") || w.ends_with("ting") || w.ends_with("ning") {
            return format!("{base}e");
        }
        if w.ends_with("sing") && !w.ends_with("ssing") {
            return format!("{base}e");
        }
        if w.ends_with("ssing") {
            return base.to_string();
        }
        if w.ends_with("lling") || w.ends_with("pping") || w.ends_with("tting") || w.ends_with("nning") || w.ends_with("rring") || w.ends_with("gging") || w.ends_with("mming") {
            return base[..base.len() - 1].to_string();
        }
        return base.to_string();
    }
    w
}

/// Derive the family root for a lemma. `vocab` lets agent-noun suffixes
/// (`-er`, `-or`, `-ist`) apply only when the stem is a real word in the vault.
pub fn family_root(word: &str, vocab: Option<&HashSet<String>>) -> String {
    let w = word.trim().to_lowercase();
    if w.is_empty() {
        return w;
    }
    if let Some((_, _, root, _)) = irregular(&w) {
        return (*root).to_string();
    }
    let has_stem = |stem: &str| -> bool {
        match vocab {
            None => true,
            Some(v) => v
                .iter()
                .any(|x| x != &w && x.starts_with(stem) && x.len() <= stem.len() + 4),
        }
    };
    // Longest-first suffixes; applied at most twice so -ically / -isation etc.
    // peel down to a shared stem.
    const SUFFIXES: &[&str] = &[
        "atically", "etically", "ically", "ification", "isation", "ization", "ability", "ibility",
        "ational", "etical", "ology", "ality", "ivity", "ously", "fully", "lessly", "ally", "ible",
        "able", "ion", "ment", "ness", "ship", "hood", "ance", "ence", "ian", "ist", "ism", "ity", "ive",
        "ous", "ful", "less", "ical", "ics", "ary", "ish", "ant", "ent", "ate", "ise", "ize",
        "ify", "age", "ure", "ety", "edy", "ial", "al", "ic", "ly", "is", "ite", "er", "or", "y",
    ];
    let mut s = w.clone();
    for round in 0..2 {
        let mut stripped = false;
        for suf in SUFFIXES {
            if s.len() > suf.len() + 3 && s.ends_with(suf) {
                // Guard ambiguous short suffixes.
                let stem_len = s.len() - suf.len();
                if matches!(*suf, "y" | "ly" | "al" | "ic" | "is" | "ite" | "ety" | "edy") && stem_len < 4 {
                    continue;
                }
                if matches!(*suf, "ure" | "age") && stem_len < 5 {
                    continue;
                }
                if matches!(*suf, "ist" | "or" | "er") {
                    let min_stem = if *suf == "or" { 5 } else { 4 };
                    if round > 0 || stem_len < min_stem || !has_stem(&s[..stem_len]) {
                        continue;
                    }
                }
                if *suf == "ly" {
                    const NOT_ADVERB: &[&str] = &[
                        "family", "supply", "apply", "reply", "rely", "ally", "bully", "only", "holy", "ugly",
                        "silly", "early", "daily", "weekly", "monthly", "likely", "friendly", "lovely", "lonely",
                        "costly", "deadly", "elderly", "assembly", "anomaly", "monopoly", "italy", "july", "simply",
                        "multiply", "imply", "comply", "fly", "belly", "jelly", "rally", "tally", "valley", "trolley",
                    ];
                    if NOT_ADVERB.contains(&w.as_str()) {
                        continue;
                    }
                }
                s.truncate(stem_len);
                stripped = true;
                break;
            }
        }
        if !stripped {
            break;
        }
        let _ = round;
    }
    let mut root = s;
    // Normalise common stem alternations.
    if root.ends_with("yt") && root.len() > 4 {
        root.truncate(root.len() - 1);
        root.push('s'); // analyt -> analys
    }
    if root.ends_with("abil") || root.ends_with("ibil") {
        root.truncate(root.len() - 2);
    }
    if (root.ends_with("ab") || root.ends_with("ib")) && root.len() > 4 {
        root.truncate(root.len() - 2);
    }
    if root.ends_with("at") && root.len() > 5 {
        root.truncate(root.len() - 2);
    }
    if root.ends_with("it") && root.len() > 5 {
        root.truncate(root.len() - 2);
    }
    if (root.ends_with("is") || root.ends_with("iz")) && root.len() > 5 {
        root.truncate(root.len() - 2);
    }
    if root.ends_with('e') && root.len() > 3 {
        root.pop();
    }
    if root.is_empty() {
        w
    } else {
        root
    }
}

/// Part-of-speech inference from the surface form (irregular table first,
/// then suffix heuristics).
pub fn pos_of(word: &str) -> WordPos {
    let w = word.trim().to_lowercase();
    if w.is_empty() {
        return WordPos::Other;
    }
    if let Some((_, _, _, pos)) = irregular(&w) {
        return *pos;
    }
    const NOT_ADVERB: &[&str] = &[
        "family", "supply", "apply", "reply", "rely", "ally", "only", "early", "daily", "weekly",
        "monthly", "likely", "friendly", "lovely", "lonely", "costly", "deadly", "elderly", "assembly",
        "anomaly", "monopoly", "italy", "july", "supply", "belly", "jelly", "rally", "tally", "valley",
    ];
    if w.ends_with("ically") || w.ends_with("ally") || (w.ends_with("ly") && w.len() > 4 && !NOT_ADVERB.contains(&w.as_str())) {
        return WordPos::Adverb;
    }
    const ADJ: &[&str] = &[
        "ical", "etic", "atic", "ive", "ous", "ful", "less", "able", "ible", "ary", "ory", "ish", "ant", "ent", "esque", "like", "al", "ic", "ial",
    ];
    if ADJ.iter().any(|s| w.len() > s.len() + 2 && w.ends_with(s)) {
        return WordPos::Adjective;
    }
    const NOUN: &[&str] = &[
        "tion", "sion", "ment", "ness", "ity", "ity", "ance", "ence", "ship", "hood", "ism", "ist", "ology", "graphy", "metry", "sis", "tude", "dom", "age", "ure", "ee", "er", "or",
    ];
    if NOUN.iter().any(|s| w.len() > s.len() + 2 && w.ends_with(s)) {
        // -er/-or are only nouns when the stem is plausible; avoid "water".
        if w.ends_with("er") || w.ends_with("or") {
            const NOT_NOUN: &[&str] = &[
                "paper", "number", "chapter", "letter", "water", "matter", "other", "under", "over", "member", "remember", "consider",
                "offer", "suffer", "differ", "refer", "prefer", "transfer", "infer", "confer", "deliver", "discover", "cover", "order",
                "border", "corner", "dinner", "summer", "winter", "answer", "power", "tower", "flower", "lower", "upper", "inner",
                "outer", "former", "latter", "whether", "either", "neither", "never", "ever", "after", "better", "bitter", "butter",
                "counter", "enter", "render", "tender", "gender", "silver", "finger", "hunger", "anger", "danger", "eager", "tiger",
                "river", "liver", "fever", "lever", "clever", "several", "author", "vector", "factor", "editor", "sensor", "error",
                "mirror", "major", "minor", "color", "humour", "humor", "prior", "senior", "junior", "interior", "exterior", "sector",
                "spectrum", "moment", "student", "parent", "present", "different", "important", "significant", "relevant",
            ];
            if NOT_NOUN.contains(&w.as_str()) {
                return WordPos::Other;
            }
        }
        return WordPos::Noun;
    }
    if w.ends_with("ise") || w.ends_with("ize") || w.ends_with("ify") || w.ends_with("ate") || (w.ends_with("en") && w.len() > 5) {
        return WordPos::Verb;
    }
    WordPos::Other
}

fn is_vowel(b: u8) -> bool {
    matches!(b, b'a' | b'e' | b'i' | b'o' | b'u')
}

fn vowel_groups(s: &str) -> usize {
    let b = s.as_bytes();
    let mut groups = 0;
    let mut prev = false;
    for &c in b {
        let v = is_vowel(c);
        if v && !prev {
            groups += 1;
        }
        prev = v;
    }
    groups
}

fn irregular_plural(word: &str) -> Option<&'static str> {
    const PLURALS: &[(&str, &str)] = &[
        ("analysis", "analyses"), ("hypothesis", "hypotheses"), ("thesis", "theses"), ("crisis", "crises"),
        ("basis", "bases"), ("synthesis", "syntheses"), ("emphasis", "emphases"), ("phenomenon", "phenomena"),
        ("criterion", "criteria"), ("datum", "data"), ("medium", "media"), ("index", "indices"),
        ("matrix", "matrices"), ("vertex", "vertices"), ("axis", "axes"), ("radius", "radii"),
        ("stimulus", "stimuli"), ("syllabus", "syllabi"), ("formula", "formulas"), ("appendix", "appendices"),
        ("nucleus", "nuclei"), ("focus", "foci"), ("locus", "loci"), ("genus", "genera"), ("corpus", "corpora"),
        ("child", "children"), ("person", "people"), ("man", "men"), ("woman", "women"), ("foot", "feet"),
        ("tooth", "teeth"), ("goose", "geese"), ("mouse", "mice"), ("life", "lives"), ("leaf", "leaves"),
        ("wife", "wives"), ("knife", "knives"), ("half", "halves"), ("shelf", "shelves"), ("wolf", "wolves"),
        ("self", "selves"), ("loaf", "loaves"), ("potato", "potatoes"), ("tomato", "tomatoes"),
        ("hero", "heroes"), ("echo", "echoes"), ("species", "species"), ("series", "series"),
    ];
    PLURALS.iter().find(|(s, _)| *s == word).map(|(_, p)| *p)
}

fn doubles_final_consonant(lemma: &str) -> bool {
    let b = lemma.as_bytes();
    if b.len() < 3 {
        return false;
    }
    let last = b[b.len() - 1];
    if !last.is_ascii_alphabetic() || is_vowel(last) || matches!(last, b'w'..=b'y') {
        return false;
    }
    let prev = b[b.len() - 2];
    let prev2 = b[b.len() - 3];
    is_vowel(prev) && !is_vowel(prev2) && vowel_groups(lemma) == 1
}

/// Generate the regular inflections of a lemma with part-of-speech tags.
/// The lemma itself is always included first.
pub fn inflections(lemma: &str, pos: WordPos) -> Vec<(String, WordPos)> {
    let w = lemma.trim().to_lowercase();
    let mut out: Vec<(String, WordPos)> = Vec::new();
    let mut push = |form: String, p: WordPos| {
        if !form.is_empty() && !out.iter().any(|(f, _)| *f == form) {
            out.push((form, p));
        }
    };
    push(w.clone(), pos);
    let ends_e = w.ends_with('e');
    let ends_y = w.ends_with('y') && w.len() > 2 && !matches!(w.as_bytes()[w.len() - 2], b'a' | b'e' | b'i' | b'o' | b'u');
    let sibilant = w.ends_with('s') || w.ends_with('x') || w.ends_with('z') || w.ends_with("ch") || w.ends_with("sh");

    match pos {
        WordPos::Verb | WordPos::Other => {
            // Third-person singular.
            if ends_y {
                push(format!("{}ies", &w[..w.len() - 1]), WordPos::Verb);
            } else if sibilant || w.ends_with('o') {
                push(format!("{w}es"), WordPos::Verb);
            } else {
                push(format!("{w}s"), WordPos::Verb);
            }
            // Past.
            if ends_y {
                push(format!("{}ied", &w[..w.len() - 1]), WordPos::Verb);
            } else if ends_e {
                push(format!("{w}d"), WordPos::Verb);
            } else if doubles_final_consonant(&w) {
                push(format!("{w}{}ed", w.chars().last().unwrap()), WordPos::Verb);
            } else {
                push(format!("{w}ed"), WordPos::Verb);
            }
            // Present participle.
            if w.ends_with("ie") {
                push(format!("{}ying", &w[..w.len() - 2]), WordPos::Verb);
            } else if ends_e && !w.ends_with("ee") && !w.ends_with("ye") && !w.ends_with("oe") {
                push(format!("{}ing", &w[..w.len() - 1]), WordPos::Verb);
            } else if doubles_final_consonant(&w) {
                push(format!("{w}{}ing", w.chars().last().unwrap()), WordPos::Verb);
            } else {
                push(format!("{w}ing"), WordPos::Verb);
            }
        }
        WordPos::Noun => {
            if let Some(plural) = irregular_plural(&w) {
                push(plural.to_string(), WordPos::Noun);
            } else if ends_y {
                push(format!("{}ies", &w[..w.len() - 1]), WordPos::Noun);
            } else if sibilant {
                push(format!("{w}es"), WordPos::Noun);
            } else {
                push(format!("{w}s"), WordPos::Noun);
            }
        }
        WordPos::Adjective => {
            let comparative = w.len() <= 7 && vowel_groups(&w) <= 2;
            if ends_y {
                if comparative {
                    push(format!("{}ier", &w[..w.len() - 1]), WordPos::Adjective);
                    push(format!("{}iest", &w[..w.len() - 1]), WordPos::Adjective);
                }
                push(format!("{}ily", &w[..w.len() - 1]), WordPos::Adverb);
            } else {
                if comparative {
                    if ends_e {
                        push(format!("{w}r"), WordPos::Adjective);
                        push(format!("{w}st"), WordPos::Adjective);
                    } else if doubles_final_consonant(&w) {
                        let c = w.chars().last().unwrap();
                        push(format!("{w}{c}er"), WordPos::Adjective);
                        push(format!("{w}{c}est"), WordPos::Adjective);
                    } else {
                        push(format!("{w}er"), WordPos::Adjective);
                        push(format!("{w}est"), WordPos::Adjective);
                    }
                }
                if w.ends_with("ic") {
                    push(format!("{w}ally"), WordPos::Adverb);
                } else if w.ends_with("ll") {
                    push(format!("{w}y"), WordPos::Adverb);
                } else if ends_e {
                    push(format!("{}ly", &w[..w.len() - 1]), WordPos::Adverb);
                } else {
                    push(format!("{w}ly"), WordPos::Adverb);
                }
            }
        }
        WordPos::Adverb => {}
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vocab(words: &[&str]) -> HashSet<String> {
        words.iter().map(|w| w.to_string()).collect()
    }

    #[test]
    fn stopwords_cover_function_words() {
        assert!(is_stopword("the"));
        assert!(is_stopword("Because"));
        assert!(!is_stopword("specification"));
        assert!(!is_stopword("analysis"));
    }

    #[test]
    fn lemmatises_regular_inflections() {
        let v = vocab(&["claim", "use", "study", "process", "metabolise", "focus", "run", "stop", "define"]);
        assert_eq!(lemma_of("claims", Some(&v)), "claim");
        assert_eq!(lemma_of("used", Some(&v)), "use");
        assert_eq!(lemma_of("using", Some(&v)), "use");
        assert_eq!(lemma_of("studies", Some(&v)), "study");
        assert_eq!(lemma_of("studied", Some(&v)), "study");
        assert_eq!(lemma_of("processes", Some(&v)), "process");
        assert_eq!(lemma_of("processing", Some(&v)), "process");
        assert_eq!(lemma_of("metabolised", Some(&v)), "metabolise");
        assert_eq!(lemma_of("focused", Some(&v)), "focus");
        assert_eq!(lemma_of("running", Some(&v)), "run");
        assert_eq!(lemma_of("stopped", Some(&v)), "stop");
        assert_eq!(lemma_of("defined", Some(&v)), "define");
        assert_eq!(lemma_of("defines", Some(&v)), "define");
        assert_eq!(lemma_of("analyses", None), "analysis");
    }

    #[test]
    fn groups_academic_word_families() {
        let v = vocab(&[
            "analysis", "analyse", "analytical", "differentiate", "difference", "different",
            "geometric", "geometry", "geometrically", "specification", "specify", "specific",
            "probability", "probable", "probably", "integrate", "integration", "integral",
            "accumulate", "accumulation", "define", "definition", "describe", "description",
            "theory", "theoretical", "economy", "economic", "economist", "history", "historical",
            "politics", "political", "create", "creation", "creative", "variety", "variable", "vary",
            "application", "apply", "applicable", "significant", "significance", "recognise", "recognition",
            "educate", "education", "educational", "measure", "measurement", "argument", "argue",
            "teacher", "teach", "reader", "read", "writer", "write", "calculator", "calculate",
        ]);
        let root = |w: &str| family_root(w, Some(&v));
        assert_eq!(root("analysis"), "analys");
        assert_eq!(root("analyse"), "analys");
        assert_eq!(root("analytical"), "analys");
        assert_eq!(root("differentiate"), "differ");
        assert_eq!(root("difference"), "differ");
        assert_eq!(root("different"), "differ");
        assert_eq!(root("geometric"), "geometr");
        assert_eq!(root("geometry"), "geometr");
        assert_eq!(root("geometrically"), "geometr");
        assert_eq!(root("specification"), "spec");
        assert_eq!(root("specify"), "spec");
        assert_eq!(root("specific"), "spec");
        assert_eq!(root("probability"), "prob");
        assert_eq!(root("probable"), "prob");
        assert_eq!(root("probably"), "prob");
        assert_eq!(root("integrate"), "integr");
        assert_eq!(root("integration"), "integr");
        assert_eq!(root("integral"), "integr");
        assert_eq!(root("accumulate"), "accumul");
        assert_eq!(root("accumulation"), "accumul");
        assert_eq!(root("define"), "defin");
        assert_eq!(root("definition"), "defin");
        assert_eq!(root("describe"), "describ");
        assert_eq!(root("description"), "describ");
        assert_eq!(root("theory"), "theor");
        assert_eq!(root("theoretical"), "theor");
        assert_eq!(root("economy"), "econom");
        assert_eq!(root("economic"), "econom");
        assert_eq!(root("economist"), "econom");
        assert_eq!(root("history"), "histor");
        assert_eq!(root("historical"), "histor");
        assert_eq!(root("politics"), "polit");
        assert_eq!(root("political"), "polit");
        assert_eq!(root("create"), "creat");
        assert_eq!(root("creation"), "creat");
        assert_eq!(root("creative"), "creat");
        assert_eq!(root("vary"), "vari");
        assert_eq!(root("variable"), "vari");
        assert_eq!(root("variety"), "vari");
        assert_eq!(root("apply"), "applic");
        assert_eq!(root("application"), "applic");
        assert_eq!(root("applicable"), "applic");
        assert_eq!(root("significant"), "signific");
        assert_eq!(root("significance"), "signific");
        assert_eq!(root("recognise"), "recogn");
        assert_eq!(root("recognition"), "recogn");
        assert_eq!(root("educate"), "educ");
        assert_eq!(root("education"), "educ");
        assert_eq!(root("educational"), "educ");
        assert_eq!(root("measure"), "measur");
        assert_eq!(root("measurement"), "measur");
        assert_eq!(root("argue"), "argu");
        assert_eq!(root("argument"), "argu");
        assert_eq!(root("teach"), "teach");
        assert_eq!(root("teacher"), "teach");
        assert_eq!(root("read"), "read");
        assert_eq!(root("reader"), "read");
        assert_eq!(root("write"), "writ");
        assert_eq!(root("writer"), "writ");
        assert_eq!(root("calculate"), "calcul");
        assert_eq!(root("calculator"), "calcul");
    }

    #[test]
    fn inflects_verbs_nouns_and_adjectives() {
        let forms = |lemma: &str, pos: WordPos| -> Vec<String> {
            inflections(lemma, pos).into_iter().map(|(f, _)| f).collect()
        };
        assert_eq!(forms("claim", WordPos::Verb), vec!["claim", "claims", "claimed", "claiming"]);
        assert_eq!(forms("use", WordPos::Verb), vec!["use", "uses", "used", "using"]);
        assert_eq!(forms("study", WordPos::Verb), vec!["study", "studies", "studied", "studying"]);
        assert_eq!(forms("stop", WordPos::Verb), vec!["stop", "stops", "stopped", "stopping"]);
        assert_eq!(forms("analyse", WordPos::Verb), vec!["analyse", "analyses", "analysed", "analysing"]);
        assert_eq!(forms("hypothesis", WordPos::Noun), vec!["hypothesis", "hypotheses"]);
        assert_eq!(forms("geometric", WordPos::Adjective), vec!["geometric", "geometrically"]);
        assert_eq!(forms("deep", WordPos::Adjective), vec!["deep", "deeper", "deepest", "deeply"]);
    }

    #[test]
    fn infers_parts_of_speech() {
        assert_eq!(pos_of("quickly"), WordPos::Adverb);
        assert_eq!(pos_of("geometrically"), WordPos::Adverb);
        assert_eq!(pos_of("analytical"), WordPos::Adjective);
        assert_eq!(pos_of("specification"), WordPos::Noun);
        assert_eq!(pos_of("hypothesis"), WordPos::Noun);
        assert_eq!(pos_of("differentiate"), WordPos::Verb);
        assert_eq!(pos_of("probability"), WordPos::Noun);
        assert_eq!(pos_of("analyse"), WordPos::Verb);
    }
}
