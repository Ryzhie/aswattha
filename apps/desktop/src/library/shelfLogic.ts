// Shelf Spin — the logic side: title matching (mirrors
// `crates/aswattha-core/src/shelf.rs`), the built-in spine catalogue, the
// deterministic spin, the wheel geometry, the prompt drawn from a book's own
// highlights, and the five-minute clock.

import type { BookHighlight, ShelfLine, ShelfMatch } from "../lib/types";

export const MATCH_THRESHOLD = 0.62;
export const FIVE_MINUTES = 300;

export interface CatalogueEntry {
  title: string;
  author: string;
}

/** Books common enough to name from a spine alone. The library is the real pool. */
export const CATALOGUE: CatalogueEntry[] = [
  { title: "The Joy of X", author: "Steven Strogatz" },
  { title: "Infinite Powers", author: "Steven Strogatz" },
  { title: "How to Solve It", author: "George Pólya" },
  { title: "Visual Complex Analysis", author: "Tristan Needham" },
  { title: "Calculus Unravelled", author: "Easdown" },
  { title: "Mathematica: A Secret World of Intuition and Curiosity", author: "David Bessis" },
  { title: "Thinking, Fast and Slow", author: "Daniel Kahneman" },
  { title: "The Beginning of Infinity", author: "David Deutsch" },
  { title: "Gödel, Escher, Bach", author: "Douglas Hofstadter" },
  { title: "Structure and Interpretation of Computer Programs", author: "Harold Abelson" },
  { title: "The Art of Computer Programming", author: "Donald Knuth" },
  { title: "Concrete Mathematics", author: "Ronald Graham" },
  { title: "Introduction to Algorithms", author: "Thomas H. Cormen" },
  { title: "The Feynman Lectures on Physics", author: "Richard Feynman" },
  { title: "Six Easy Pieces", author: "Richard Feynman" },
  { title: "Surely You're Joking, Mr. Feynman!", author: "Richard Feynman" },
  { title: "A Brief History of Time", author: "Stephen Hawking" },
  { title: "The Selfish Gene", author: "Richard Dawkins" },
  { title: "Sapiens", author: "Yuval Noah Harari" },
  { title: "Meditations", author: "Marcus Aurelius" },
  { title: "Letters from a Stoic", author: "Seneca" },
  { title: "On the Shortness of Life", author: "Seneca" },
  { title: "The Republic", author: "Plato" },
  { title: "Nicomachean Ethics", author: "Aristotle" },
  { title: "Thus Spoke Zarathustra", author: "Friedrich Nietzsche" },
  { title: "Beyond Good and Evil", author: "Friedrich Nietzsche" },
  { title: "The Bhagavad Gita", author: "Anonymous" },
  { title: "Tao Te Ching", author: "Laozi" },
  { title: "The Art of War", author: "Sun Tzu" },
  { title: "Walden", author: "Henry David Thoreau" },
  { title: "Atomic Habits", author: "James Clear" },
  { title: "Deep Work", author: "Cal Newport" },
  { title: "The Pragmatic Programmer", author: "Andrew Hunt" },
  { title: "Clean Code", author: "Robert C. Martin" },
  { title: "Designing Data-Intensive Applications", author: "Martin Kleppmann" },
  { title: "The Mythical Man-Month", author: "Frederick Brooks" },
  { title: "Code: The Hidden Language of Computer Hardware and Software", author: "Charles Petzold" },
  { title: "The Information", author: "James Gleick" },
  { title: "The Gene", author: "Siddhartha Mukherjee" },
  { title: "The Emperor's New Mind", author: "Roger Penrose" },
  { title: "The Road to Reality", author: "Roger Penrose" },
  { title: "Quantum Mechanics: The Theoretical Minimum", author: "Leonard Susskind" },
  { title: "Classical Mechanics: The Theoretical Minimum", author: "Leonard Susskind" },
  { title: "Linear Algebra Done Right", author: "Sheldon Axler" },
  { title: "Understanding Analysis", author: "Stephen Abbott" },
  { title: "Principles of Mathematical Analysis", author: "Walter Rudin" },
  { title: "Naive Set Theory", author: "Paul Halmos" },
  { title: "A Mathematician's Apology", author: "G. H. Hardy" },
  { title: "The Man Who Knew Infinity", author: "Robert Kanigel" },
  { title: "Gödel's Proof", author: "Ernest Nagel" },
  { title: "The Music of the Primes", author: "Marcus du Sautoy" },
  { title: "The Princeton Companion to Mathematics", author: "Timothy Gowers" },
  { title: "The Calculus Gallery", author: "William Dunham" },
  { title: "Journey Through Genius", author: "William Dunham" },
  { title: "Proofs from THE BOOK", author: "Martin Aigner" },
  { title: "Introduction to Linear Algebra", author: "Gilbert Strang" },
  { title: "Fooled by Randomness", author: "Nassim Nicholas Taleb" },
  { title: "The Black Swan", author: "Nassim Nicholas Taleb" },
  { title: "Antifragile", author: "Nassim Nicholas Taleb" },
  { title: "Thinking in Systems", author: "Donella Meadows" },
  { title: "Poor Charlie's Almanack", author: "Charlie Munger" },
  { title: "The Almanack of Naval Ravikant", author: "Eric Jorgenson" },
  { title: "Zero to One", author: "Peter Thiel" },
  { title: "The Lean Startup", author: "Eric Ries" },
  { title: "Meditations on First Philosophy", author: "René Descartes" },
  { title: "Critique of Pure Reason", author: "Immanuel Kant" },
  { title: "The Structure of Scientific Revolutions", author: "Thomas Kuhn" },
  { title: "The Logic of Scientific Discovery", author: "Karl Popper" },
  { title: "Ways of Seeing", author: "John Berger" },
  { title: "The Elements of Style", author: "William Strunk" },
  { title: "On Writing Well", author: "William Zinsser" },
  { title: "The Sense of Style", author: "Steven Pinker" },
  { title: "How to Read a Book", author: "Mortimer J. Adler" },
  { title: "Crime and Punishment", author: "Fyodor Dostoevsky" },
  { title: "The Brothers Karamazov", author: "Fyodor Dostoevsky" },
  { title: "War and Peace", author: "Leo Tolstoy" },
  { title: "Anna Karenina", author: "Leo Tolstoy" },
  { title: "Ulysses", author: "James Joyce" },
  { title: "Moby-Dick", author: "Herman Melville" },
  { title: "The Odyssey", author: "Homer" },
  { title: "The Iliad", author: "Homer" },
  { title: "The Divine Comedy", author: "Dante Alighieri" },
  { title: "Hamlet", author: "William Shakespeare" },
  { title: "The Waste Land", author: "T. S. Eliot" },
  { title: "Siddhartha", author: "Hermann Hesse" },
  { title: "The Alchemist", author: "Paulo Coelho" },
  { title: "Man's Search for Meaning", author: "Viktor E. Frankl" },
  { title: "The Book of Disquiet", author: "Fernando Pessoa" },
  { title: "In Search of Lost Time", author: "Marcel Proust" },
  { title: "The Prophet", author: "Kahlil Gibran" },
  { title: "Brave New World", author: "Aldous Huxley" },
  { title: "Nineteen Eighty-Four", author: "George Orwell" },
  { title: "The Master and Margarita", author: "Mikhail Bulgakov" },
];

const FOLD: Record<string, string> = {
  à: "a", á: "a", â: "a", ã: "a", ä: "a", å: "a", ā: "a",
  ç: "c",
  è: "e", é: "e", ê: "e", ë: "e", ē: "e",
  ì: "i", í: "i", î: "i", ï: "i", ī: "i",
  ñ: "n",
  ò: "o", ó: "o", ô: "o", õ: "o", ö: "o", ø: "o", ō: "o",
  ù: "u", ú: "u", û: "u", ü: "u", ū: "u",
  ý: "y", ÿ: "y",
  ł: "l", ß: "s", œ: "o", æ: "a",
};

const STOPWORDS = new Set([
  "the", "a", "an", "of", "and", "or", "to", "in", "on", "for", "with", "is", "are", "at", "by", "from", "as", "its",
  "it", "his", "her", "their", "you", "your", "mr", "mrs", "dr",
]);

export function words(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()) {
    const c = FOLD[ch] ?? ch;
    if (/[\p{L}\p{N}]/u.test(c)) cur += c;
    else if (cur) {
      out.push(cur);
      cur = "";
    }
  }
  if (cur) out.push(cur);
  return out;
}

function significant(ws: string[]): string[] {
  const out = ws.filter((w) => !STOPWORDS.has(w));
  return out.length ? out : ws;
}

export function normaliseTitle(s: string): string {
  return significant(words(s)).join(" ");
}

function levenshtein(a: string, b: string): number {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let cur = new Array<number>(b.length + 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    cur[0] = i + 1;
    for (let j = 0; j < b.length; j++) {
      const cost = a[i] === b[j] ? 0 : 1;
      cur[j + 1] = Math.min(prev[j + 1] + 1, cur[j] + 1, prev[j] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

export function charSimilarity(a: string, b: string): number {
  const ac = Array.from(a).filter((c) => /[\p{L}\p{N}]/u.test(c));
  const bc = Array.from(b).filter((c) => /[\p{L}\p{N}]/u.test(c));
  const max = Math.max(ac.length, bc.length);
  if (!max) return 0;
  return 1 - levenshtein(ac.join(""), bc.join("")) / max;
}

function tokenMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  return charSimilarity(a, b) >= 0.78;
}

export function titleScore(line: string, title: string): number {
  const lw = significant(words(line));
  const tw = significant(words(title));
  if (!lw.length || !tw.length) return 0;
  let matched = 0;
  for (const w of lw) if (tw.some((t) => tokenMatch(w, t))) matched++;
  if (!matched) return 0;
  const lineCov = matched / lw.length;
  const titleCov = matched / tw.length;
  const charSim = charSimilarity(lw.join(" "), tw.join(" "));
  return Math.min(1, 0.6 * lineCov + 0.25 * titleCov + 0.15 * charSim);
}

export function cleanLine(text: string): string {
  const cleaned = text.replace(/[|¦~^_`]/g, "");
  const alpha = (cleaned.match(/[\p{L}]/gu) ?? []).length;
  const total = cleaned.replace(/\s+/g, "").length;
  if (alpha < 3 || (total > 0 && alpha * 2 < total)) return "";
  return cleaned
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}')!?]+$/gu, "");
}

export interface ShelfCandidate {
  title: string;
  author: string;
  book_id?: number | null;
  source: string;
}

export function matchLine(line: string, pool: ShelfCandidate[]): ShelfMatch | null {
  const text = cleanLine(line);
  if (!text) return null;
  let best: ShelfMatch | null = null;
  for (const cand of pool) {
    let score = titleScore(text, cand.title);
    if (score <= 0) continue;
    if (cand.book_id != null) score = Math.min(1, score + 0.02);
    if (!best || score > best.score) {
      best = {
        line: text,
        score,
        title: cand.title,
        author: cand.author,
        book_id: cand.book_id ?? null,
        source: cand.source,
      };
    }
  }
  return best && best.score >= MATCH_THRESHOLD ? best : null;
}

export function matchShelf(lines: Pick<ShelfLine, "text">[], library: ShelfCandidate[]): ShelfMatch[] {
  const pool: ShelfCandidate[] = [...library];
  for (const entry of CATALOGUE) {
    if (pool.some((c) => normaliseTitle(c.title) === normaliseTitle(entry.title))) continue;
    pool.push({ title: entry.title, author: entry.author, book_id: null, source: "catalogue" });
  }
  const out: ShelfMatch[] = [];
  for (const line of lines) {
    const hit = matchLine(line.text, pool);
    if (hit) out.push(hit);
  }
  return out;
}

// ----- deterministic spin ----------------------------------------------------

export function hashSeed(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededIndex(seed: number, count: number): number {
  if (count <= 0) return 0;
  const rng = mulberry32(seed);
  return Math.min(count - 1, Math.floor(rng() * count));
}

// ----- the wheel -------------------------------------------------------------
// Segment i spans [i*seg, (i+1)*seg) clockwise from the top. Rotation R moves
// segment i to i*seg + R, so segment i sits under the top pointer when
// R ≡ −(i + 0.5)·seg (mod 360).

export function wedgeAngle(count: number): number {
  return 360 / Math.max(1, count);
}

export function landingRotation(current: number, index: number, count: number, turns = 4): number {
  const seg = wedgeAngle(count);
  const target = -((index + 0.5) * seg);
  const base = current + turns * 360;
  const k = Math.ceil((base - target) / 360);
  return target + 360 * k;
}

export function indexAtRotation(rotation: number, count: number): number {
  if (count <= 0) return 0;
  const seg = wedgeAngle(count);
  const r = (((-rotation % 360) + 360) % 360 + 360) % 360;
  const idx = Math.floor(r / seg);
  return ((idx % count) + count) % count;
}

// ----- the prompt ------------------------------------------------------------

export interface SpinPrompt {
  question: string;
  from: "highlight" | "title";
  quote: { text: string; highlightId: number | null; label: string | null } | null;
}

export const HIGHLIGHT_PROMPTS: string[] = [
  "What did this passage make you notice?",
  "Put this passage in your own words — then say why it stayed with you.",
  "Where does this passage already apply in your own life?",
  "What does this passage assume that you have never questioned?",
  "This one stayed with you. What would it become if you argued with it?",
  "What would you say back to the author of this line?",
];

export const TITLE_PROMPTS: string[] = [
  "What is {title} actually arguing — and where does it break?",
  "Close {title} for a moment. What would you keep if the rest washed away?",
  "If you had five minutes to teach {title} to a friend, where would you begin?",
  "What would convince you that {title} is wrong?",
  "Which page of {title} would you rewrite, and how?",
  "What does {title} ask you to believe that you half-believe already?",
  "Name the one idea in {title} you want to use this week — and the moment you would use it.",
  "What did {title} make you notice that you cannot now un-notice?",
  "What question would you ask the author of {title}, if they were sitting across from you?",
  "Write the ending {title} refused to write.",
  "What has {title} changed about how you read everything else?",
  "Describe the one picture {title} left in your head.",
];

export function buildPrompt(
  book: { title: string; author?: string },
  highlights: BookHighlight[],
  seed: number,
): SpinPrompt {
  const kept = highlights.filter((h) => (h.text ?? "").trim().length > 0);
  if (kept.length) {
    const h = kept[seededIndex(seed, kept.length)];
    return {
      question: HIGHLIGHT_PROMPTS[seededIndex(seed ^ 0x9e3779b9, HIGHLIGHT_PROMPTS.length)],
      from: "highlight",
      quote: { text: h.text.trim(), highlightId: h.id, label: h.chapter || (h.page != null ? `p. ${h.page}` : null) },
    };
  }
  const tpl = TITLE_PROMPTS[seededIndex(seed, TITLE_PROMPTS.length)];
  return {
    question: tpl.replace(/\{title\}/g, book.title),
    from: "title",
    quote: null,
  };
}

// ----- the clock -------------------------------------------------------------

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Short label for a wheel segment: the spine, clipped to a few words. */
export function spineLabel(title: string, max = 22): string {
  const t = title.trim();
  if (t.length <= max) return t;
  return t.slice(0, Math.max(1, max - 1)).trimEnd() + "…";
}
