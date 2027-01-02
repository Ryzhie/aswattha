// In-memory W23 backend for the demo vault: the book library on the BookOrbit +
// Calibre model (Library/ folder layout, metadata.db index, covers, progress,
// highlights, collections). Mirrors `crates/aswattha-core/src/library/` closely
// enough that the browser demo exercises the same UI states as the desktop app.

import { coverSvg } from "./coverArt";
import { matchShelf, normaliseTitle } from "./shelfLogic";
import type {
  Backend,
  BookCard,
  BookCollection,
  BookDetail,
  BookFilter,
  BookFormatFile,
  BookHighlight,
  BookChapter,
  BookFile,
  BookLibraryView,
  BookPatch,
  BookRead,
  BookProgress,
  BookProgressInput,
  BookReadStatus,
  BookStatus,
  BookStatusInput,
  CoverData,
  FacetCount,
  HighlightPatch,
  ImportBookInput,
  ImportReport,
  ImportResult,
  LibraryStats,
  NewHighlightInput,
  PageImage,
  ScanReport,
  ShelfBookInput,
  ShelfLine,
  ShelfMatch,
  ShelfOcrInput,
  ShelfRead,
  ShelfSaveReport,
  ShelfSavedBook,
} from "../lib/types";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const READING_THRESHOLD = 0.25;
const FINISH_THRESHOLD = 98;
const READ_STATUSES: BookReadStatus[] = ["unread", "want_to_read", "reading", "on_hold", "rereading", "read", "skimmed", "abandoned"];
const FORMAT_PRIORITY = ["epub", "pdf", "mobi", "azw3", "azw", "fb2", "cbz", "cbr", "cb7"];

interface DemoBook {
  id: number;
  uuid: string;
  title: string;
  sort_title: string;
  subtitle: string | null;
  description: string | null;
  authors: string[];
  author_sort: string;
  series: string | null;
  series_index: number | null;
  tags: string[];
  publisher: string | null;
  published_date: string | null;
  published_year: number | null;
  language: string | null;
  page_count: number | null;
  rating: number | null;
  isbn10: string | null;
  isbn13: string | null;
  identifiers: { kind: string; value: string }[];
  formats: string[];
  file_hash: string;
  size_bytes: number;
  added_at: number;
  updated_at: number;
  status: BookReadStatus;
  status_source: "auto" | "manual";
  started_at: number | null;
  finished_at: number | null;
  percent: number;
  location: string | null;
  page: number | null;
  progress_updated_at: number;
  last_read_at: number | null;
  has_cover: boolean;
  cover_updated_at: number | null;
  highlights: BookHighlight[];
  collection_ids: number[];
  present: boolean;
  source?: string;
}

const DEMO_SHELF_LINES: ShelfLine[] = [
  { text: "THE ODYSSEY", confidence: 93, angle: 0 },
  { text: "THINKING FAST AND SLOW", confidence: 91, angle: 0 },
  { text: "VISUAL COMPLEX ANALYSIS", confidence: 88, angle: 90 },
  { text: "GÖDEL ESCHER BACH", confidence: 84, angle: 90 },
  { text: "the art of doing", confidence: 74, angle: 0 },
  { text: "HOW TO SOLVE IT", confidence: 89, angle: 90 },
  { text: "A JAR OF PENS", confidence: 56, angle: 0 },
];

function sortTitleFor(title: string): string {
  const t = title.trim();
  const lower = t.toLowerCase();
  for (const article of ["the ", "a ", "an "]) {
    if (lower.startsWith(article) && t.length > article.length) return t.slice(article.length).trim();
  }
  return t;
}

function authorSortName(name: string): string {
  const n = name.trim();
  if (n.includes(",")) return n;
  const parts = n.split(/\s+/);
  if (parts.length < 2) return n;
  const last = parts[parts.length - 1];
  return `${last}, ${parts.slice(0, -1).join(" ")}`;
}

function sanitizeComponent(input: string): string {
  const out = input
    .replace(/[\/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
    .trim();
  return out.slice(0, 80) || "Unknown";
}

function parseFilename(filename: string): { title: string; year: number | null } {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const stem = base.replace(/\.[^.]+$/, "");
  let s = stem.replace(/_+/g, " ").replace(/^\d{1,4}\s*[.\-)]\s*/, "");
  s = s.replace(/\s+/g, " ").trim();
  let year: number | null = null;
  const m = s.match(/[\(\[](\d{4})[\)\]]/);
  if (m) {
    year = Number(m[1]);
    s = s.replace(m[0], " ");
  }
  s = s.replace(/\s+/g, " ").trim();
  let prev = "";
  while (prev !== s) {
    prev = s;
    s = s.replace(/\s*[\(\[][^\)\]]*[\)\]]\s*$/, "").trim();
  }
  s = s.replace(/[-:]+$/, "").trim();
  return { title: s || stem, year };
}

function b64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0").repeat(4);
}

interface SeedInput {
  id: number;
  title: string;
  subtitle?: string;
  authors: string[];
  series?: string;
  series_index?: number;
  tags: string[];
  publisher?: string;
  published_year?: number;
  published_date?: string;
  language?: string;
  page_count?: number;
  rating?: number;
  isbn13?: string;
  isbn10?: string;
  description?: string;
  format: "epub" | "pdf";
  status: BookReadStatus;
  source: "auto" | "manual";
  percent: number;
  addedDaysAgo: number;
  lastReadHoursAgo?: number;
  has_cover: boolean;
  collections: number[];
  highlights?: {
    text: string;
    note?: string;
    color: string;
    chapter?: string;
    page?: number;
    starred?: boolean;
    daysAgo: number;
  }[];
}

// W56 — demo reading content: a few books that actually open in the reader
// (EPUB reflow chapters and a PDF-like page book) so the browser demo shows
// the real reading surface.
interface DemoChapterSeed {
  title: string;
  html?: string;
  text?: string;
}

const DEMO_READ: Record<number, { mode: "reflow" | "pages"; chapters: DemoChapterSeed[] }> = {
  1: {
    mode: "reflow",
    chapters: [
      {
        title: "Book 1",
        html: `<p>Tell me, O muse, of that ingenious hero who travelled far and wide after he had sacked the famous town of Troy. Many cities did he visit, and many were the nations with whose manners and customs he was acquainted; moreover he suffered much by sea while trying to save his own life and bring his men safely home.</p>
<p>But do what he might he could not save his men, for they perished through their own sheer folly in eating the cattle of the Sun-god Hyperion; so the god prevented them from ever reaching home.</p>
<p>Tell me, too, about all these things, O daughter of Jove, from whatsoever source you may know them.</p>
<p>Now all the other heroes who had escaped the perils of war and the sea were safe at home; the battles were over, and the sea had let them go. But Odysseus alone, longing for his wife and his own country, was held back by the goddess Calypso, who kept him in her hollow caves and would have had him marry her.</p>
<p>When the year came round in which the gods had spun for him the thread of his return to Ithaca, even then his troubles were not over, and he was not yet among his friends. All the gods pitied him but Poseidon, who never ceased to rage against him until he reached his own land.</p>`,
      },
      {
        title: "Book 11",
        html: `<p>Then the sun went down and darkness came over all the land, and the ship came to the deep stream of Oceanus, where the people and the city of the Cimmerians dwell, wrapped in mist and cloud.</p>
<p>We drew the ship up on the shore, and took the sheep down to the place that Circe had told us of. There I dug a trench of about a cubit square, and poured round it a drink-offering to all the dead: first of milk and honey, then of sweet wine, and lastly of water, with white barley meal sprinkled over it.</p>
<p>There is a time for many words, and there is also a time for sleep. But come here, and tell me the story of your wandering, and tell me how you came to this place.</p>
<p>So she spoke, and I answered her: “You have asked me of my journey, and I will tell it truly. It is a weariness to go over it again, for the tale is long.”</p>`,
      },
      {
        title: "Book 20",
        html: `<p>Meanwhile Odysseus lay in the outer hall, upon a bed that he had made himself, and over him he spread the hide of an ox. The maids of the house went out as they were bidden, and the night grew still.</p>
<p>But his heart was troubled, and he turned from side to side, like a sausage that a man turns over a blazing fire when it is full of fat, and he debated in his mind whether he should fall upon the sleeping women, or let them go their way.</p>
<p>Endure, my heart; you have endured worse than this. You bore the rage of the Cyclops, and you bore the loss of your companions, and still you did not yield.</p>
<p>So he struggled within himself, and at last his spirit bore it down, and he lay still. Then the goddess came to him, and sleep fell upon his eyes and took away the weariness of his limbs.</p>`,
      },
    ],
  },
  5: {
    mode: "reflow",
    chapters: [
      {
        title: "Thinking in writing",
        html: `<p>The work of thinking is not done in the head. It is done on paper, where it can be pointed at, argued with, and changed. This is why “writing” is not the last step after the thinking is finished: writing is the medium in which the thinking happens.</p>
<p>If you have the habit of scribbling every idea that crosses your mind on a loose sheet of paper, you have not yet made a note. A note is a settled sentence that another reader — including you next year — can pick up and understand on its own.</p>
<p>Here is a simple rule: write the note as if it were going to be the only one you will ever write. State the idea in a full sentence, say why it matters, and name the thing it answers.</p>`,
      },
      {
        title: "The slip-box",
        html: `<p>The slip-box holds only what has been kept. A fleeting note may be dropped into it today and forgotten; a permanent note is one that will not be thrown away, and it is written with the future in mind.</p>
<p>To put a new note into the slip-box, ask two questions. First: what does this note connect to among the notes I already have? Second: what does it grow out of — which older note gave it its question or its reason?</p>
<p>Your slip-box is therefore not a filing cabinet. It is the web of connections that makes each thought findable, and the quality of the web is the quality of the work.</p>
`,
      },
      {
        title: "Writing from the slip-box",
        html: `<p>When the moment comes to write, you do not start from a blank page. You pull a cluster of connected notes and lay them out on the desk like cards. Shapes appear in the pile, and some of them are already arguments.</p>
<p>For example, a note on the pleasure of the done thing, next to a note on the shallow satisfaction of a finished task, next to a note on what a person actually wants to remember.</p>
<p>That is the point of every method here: that the connection between two thoughts is written down, not remembered, so that the argument can be assembled from what is already there.</p>`,
      },
    ],
  },
  4: {
    mode: "pages",
    // W96 — a real PDF (public/demo/thinking-fast-and-slow.pdf): 9 typeset
    // pages, rendered by the page viewer, text layer and all.
    chapters: Array.from({ length: 9 }, (_, i) => ({ title: `Page ${i + 1}`, text: "" })),
  },
};

function stripDemoHtml(html: string): string {
  return html
    .replace(/<\/(p|h[1-6]|li|blockquote|div)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .trim();
}

const SEEDS: SeedInput[] = [
  {
    id: 1,
    title: "The Odyssey",
    subtitle: "A New Translation",
    authors: ["Homer"],
    series: "Greek Epics",
    series_index: 1,
    tags: ["Classics", "Poetry", "Epic"],
    publisher: "Penguin Classics",
    published_year: 1996,
    published_date: "1996-11-01",
    language: "en",
    page_count: 560,
    rating: 9,
    isbn13: "9780140268867",
    isbn10: "0140268863",
    description:
      "Robert Fagles' translation of the oldest surviving work of Western literature: a ten-year voyage home through monsters, gods and the long patience of a man trying to reach Ithaca.",
    format: "epub",
    status: "reading",
    source: "auto",
    percent: 62,
    addedDaysAgo: 26,
    lastReadHoursAgo: 5,
    has_cover: true,
    collections: [1],
    highlights: [
      {
        text: "Sing to me of the man, Muse, the man of twists and turns driven time and again off course, once he had plundered the hallowed heights of Troy.",
        note: "The opening invocation — the whole poem in one sentence.",
        color: "yellow",
        chapter: "Book 1",
        page: 1,
        starred: true,
        daysAgo: 24,
      },
      {
        text: "There is a time for many words, and there is also a time for sleep.",
        color: "blue",
        chapter: "Book 11",
        page: 254,
        daysAgo: 12,
      },
      {
        text: "Endure, my heart; you have endured worse than this.",
        note: "Odysseus to his own heart — worth keeping close.",
        color: "green",
        chapter: "Book 20",
        page: 446,
        starred: true,
        daysAgo: 3,
      },
    ],
  },
  {
    id: 2,
    title: "The Iliad",
    authors: ["Homer"],
    series: "Greek Epics",
    series_index: 2,
    tags: ["Classics", "Poetry", "Epic"],
    publisher: "Penguin Classics",
    published_year: 1998,
    language: "en",
    page_count: 704,
    isbn13: "9780140275360",
    description: "The rage of Achilles and the last weeks of the Trojan War.",
    format: "epub",
    status: "want_to_read",
    source: "manual",
    percent: 0,
    addedDaysAgo: 26,
    has_cover: true,
    collections: [4],
  },
  {
    id: 3,
    title: "Deep Work",
    subtitle: "Rules for Focused Success in a Distracted World",
    authors: ["Cal Newport"],
    tags: ["Focus", "Craft", "Productivity"],
    publisher: "Grand Central Publishing",
    published_year: 2016,
    published_date: "2016-01-05",
    language: "en",
    page_count: 296,
    rating: 9,
    isbn13: "9781455586691",
    isbn10: "1455586692",
    description:
      "The case that the ability to concentrate without distraction on cognitively demanding work is becoming rarer and more valuable at the same time — and four rules for cultivating it.",
    format: "epub",
    status: "read",
    source: "auto",
    percent: 100,
    addedDaysAgo: 48,
    lastReadHoursAgo: 72,
    has_cover: true,
    collections: [3],
    highlights: [
      {
        text: "Clarity about what matters provides clarity about what does not.",
        color: "yellow",
        chapter: "Rule 1 · Work Deeply",
        page: 72,
        starred: true,
        daysAgo: 40,
      },
      {
        text: "Human beings, it seems, are at their best when immersed deeply in something challenging.",
        color: "green",
        chapter: "Rule 2 · Embrace Boredom",
        page: 164,
        daysAgo: 38,
      },
      {
        text: "The best moments usually occur when a person's body or mind is stretched to its limits in a voluntary effort to accomplish something difficult and worthwhile.",
        note: "Csikszentmihalyi, quoted by Newport on flow.",
        color: "blue",
        chapter: "Rule 3 · Quit Social Media",
        page: 190,
        daysAgo: 35,
      },
    ],
  },
  {
    id: 4,
    title: "Thinking, Fast and Slow",
    authors: ["Daniel Kahneman"],
    tags: ["Psychology", "Decision"],
    publisher: "Farrar, Straus and Giroux",
    published_year: 2011,
    language: "en",
    page_count: 499,
    rating: 8,
    isbn13: "9780374275631",
    description: "A tour of the two systems that drive the way we think — and the biases that follow from them.",
    format: "pdf",
    status: "reading",
    source: "auto",
    percent: 35,
    addedDaysAgo: 21,
    lastReadHoursAgo: 30,
    has_cover: true,
    collections: [1],
    highlights: [
      {
        text: "Nothing in life is as important as you think it is when you are thinking about it",
        color: "yellow",
        chapter: "Part I · Two Systems",
        page: 3,
        starred: true,
        daysAgo: 15,
      },
    ],
  },
  {
    id: 5,
    title: "How to Take Smart Notes",
    subtitle: "One Simple Technique to Boost Writing, Learning and Thinking",
    authors: ["Sönke Ahrens"],
    tags: ["Zettelkasten", "Method", "Writing"],
    publisher: "CreateSpace",
    published_year: 2017,
    language: "en",
    page_count: 170,
    rating: 10,
    isbn13: "9781542866507",
    description:
      "The slip-box method of Niklas Luhmann, explained for students and writers: notes that talk to each other do the thinking for you.",
    format: "epub",
    status: "read",
    source: "auto",
    percent: 100,
    addedDaysAgo: 55,
    lastReadHoursAgo: 240,
    has_cover: true,
    collections: [3],
    highlights: [
      {
        text: "The quality of a paper or a book is not determined by the number of notes, but by the quality of their connections.",
        color: "yellow",
        chapter: "1 · Everything you need to know",
        starred: true,
        daysAgo: 50,
      },
      {
        text: "Write notes as if you were writing to a stranger who has no context.",
        color: "green",
        chapter: "2 · Everything you need to do",
        daysAgo: 49,
      },
      {
        text: "The slip-box is designed to present you with ideas you have already forgotten.",
        color: "blue",
        chapter: "3 · Everything you need to have",
        daysAgo: 47,
      },
      {
        text: "Elaboration means: think about how a new idea relates to what you already know.",
        color: "purple",
        chapter: "4 · A few things to keep in mind",
        daysAgo: 46,
      },
    ],
  },
  {
    id: 6,
    title: "The Beginning of Infinity",
    subtitle: "Explanations That Transform the World",
    authors: ["David Deutsch"],
    tags: ["Epistemology", "Science", "Philosophy"],
    publisher: "Viking",
    published_year: 2011,
    language: "en",
    page_count: 487,
    rating: 9,
    isbn13: "9780670022755",
    description:
      "Good explanations are hard to vary, and the reach of human knowledge is unbounded — a book about why progress is open-ended.",
    format: "epub",
    status: "reading",
    source: "auto",
    percent: 24,
    addedDaysAgo: 18,
    lastReadHoursAgo: 14,
    has_cover: true,
    collections: [1],
    highlights: [
      {
        text: "Problems are inevitable. Problems are soluble.",
        note: "Deutsch's two-part optimism.",
        color: "orange",
        chapter: "1 · The Reach of Explanations",
        starred: true,
        daysAgo: 9,
      },
    ],
  },
  {
    id: 7,
    title: "Gödel, Escher, Bach",
    subtitle: "An Eternal Golden Braid",
    authors: ["Douglas Hofstadter"],
    tags: ["Systems", "Mind", "Logic"],
    publisher: "Basic Books",
    published_year: 1979,
    language: "en",
    page_count: 777,
    rating: 9,
    isbn13: "9780465026562",
    description: "A metaphorical fugue on minds and machines in the spirit of Lewis Carroll.",
    format: "pdf",
    status: "want_to_read",
    source: "manual",
    percent: 0,
    addedDaysAgo: 12,
    has_cover: true,
    collections: [1, 4],
  },
  {
    id: 8,
    title: "Meditations",
    authors: ["Marcus Aurelius"],
    tags: ["Stoicism", "Philosophy"],
    publisher: "Penguin Classics",
    published_year: 2006,
    language: "en",
    page_count: 254,
    rating: 8,
    isbn13: "9780140449334",
    description: "Private notes to himself by the Roman emperor, written in camp on the Danube.",
    format: "epub",
    status: "read",
    source: "auto",
    percent: 100,
    addedDaysAgo: 70,
    lastReadHoursAgo: 400,
    has_cover: true,
    collections: [1],
  },
  {
    id: 9,
    title: "The Structure of Scientific Revolutions",
    authors: ["Thomas Kuhn"],
    tags: ["Science", "Philosophy", "History"],
    publisher: "University of Chicago Press",
    published_year: 1962,
    language: "en",
    page_count: 264,
    rating: 7,
    isbn13: "9780226458120",
    description: "How paradigms, normal science and revolutions actually shape scientific change.",
    format: "pdf",
    status: "on_hold",
    source: "manual",
    percent: 41,
    addedDaysAgo: 33,
    lastReadHoursAgo: 180,
    has_cover: true,
    collections: [1],
    highlights: [
      {
        text: "The transfer of allegiance from paradigm to paradigm is a conversion experience that cannot be forced.",
        color: "cyan",
        chapter: "X · Revolutions as Changes of World View",
        daysAgo: 20,
      },
    ],
  },
  {
    id: 10,
    title: "Visual Complex Analysis",
    authors: ["Tristan Needham"],
    tags: ["Maths", "Complex Analysis", "Geometry"],
    publisher: "Oxford University Press",
    published_year: 1997,
    language: "en",
    page_count: 616,
    rating: 10,
    isbn13: "9780198534464",
    description: "Complex analysis taught through geometry and intuition rather than formal machinery.",
    format: "pdf",
    status: "reading",
    source: "auto",
    percent: 18,
    addedDaysAgo: 9,
    lastReadHoursAgo: 20,
    has_cover: true,
    collections: [2],
    highlights: [
      {
        text: "The derivative of a complex function is best understood as a local rotation and scaling.",
        color: "blue",
        chapter: "2 · Complex Functions as Transformations",
        page: 42,
        starred: true,
        daysAgo: 6,
      },
    ],
  },
  {
    id: 11,
    title: "Proofs from THE BOOK",
    authors: ["Martin Aigner", "Günter M. Ziegler"],
    tags: ["Maths", "Proofs"],
    publisher: "Springer",
    published_year: 2018,
    language: "en",
    page_count: 326,
    rating: 9,
    isbn13: "9783662572641",
    description: "Proofs so elegant they might have come from the Book that Erdős imagined God keeps.",
    format: "pdf",
    status: "reading",
    source: "auto",
    percent: 12,
    addedDaysAgo: 5,
    lastReadHoursAgo: 48,
    has_cover: true,
    collections: [2],
  },
  {
    id: 12,
    title: "Calculus Made Easy",
    authors: ["Silvanus P. Thompson"],
    tags: ["Maths", "Calculus"],
    publisher: "St. Martin's Press",
    published_year: 1910,
    language: "en",
    page_count: 336,
    isbn13: "9780312185480",
    description: "What one fool can do, another can.",
    format: "epub",
    status: "unread",
    source: "auto",
    percent: 0,
    addedDaysAgo: 4,
    has_cover: false,
    collections: [2],
  },
  {
    id: 13,
    title: "The Feynman Lectures on Physics, Vol. I",
    subtitle: "Mainly Mechanics, Radiation, and Heat",
    authors: ["Richard P. Feynman", "Robert B. Leighton", "Matthew Sands"],
    series: "Feynman Lectures",
    series_index: 1,
    tags: ["Physics", "Teaching"],
    publisher: "Addison-Wesley",
    published_year: 1964,
    language: "en",
    page_count: 560,
    rating: 10,
    isbn13: "9780201021165",
    description: "The Caltech lectures, kept alive by the voice on the page.",
    format: "pdf",
    status: "reading",
    source: "auto",
    percent: 30,
    addedDaysAgo: 16,
    lastReadHoursAgo: 8,
    has_cover: true,
    collections: [1],
    highlights: [
      {
        text: "The principle of least action is the most compact form of the laws of mechanics.",
        color: "yellow",
        chapter: "19 · The Principle of Least Action",
        page: 19,
        daysAgo: 4,
      },
    ],
  },
  {
    id: 14,
    title: "The Feynman Lectures on Physics, Vol. II",
    subtitle: "Mainly Electromagnetism and Matter",
    authors: ["Richard P. Feynman", "Robert B. Leighton", "Matthew Sands"],
    series: "Feynman Lectures",
    series_index: 2,
    tags: ["Physics", "Teaching"],
    publisher: "Addison-Wesley",
    published_year: 1965,
    language: "en",
    page_count: 600,
    isbn13: "9780201021172",
    description: "The second volume of the Caltech lectures.",
    format: "pdf",
    status: "unread",
    source: "auto",
    percent: 0,
    addedDaysAgo: 16,
    has_cover: true,
    collections: [],
  },
  {
    id: 15,
    title: "A Pattern Language",
    subtitle: "Towns · Buildings · Construction",
    authors: ["Christopher Alexander", "Sara Ishikawa", "Murray Silverstein"],
    tags: ["Design", "Systems", "Architecture"],
    publisher: "Oxford University Press",
    published_year: 1977,
    language: "en",
    page_count: 1171,
    rating: 9,
    isbn13: "9780195019193",
    description: "253 patterns for making places where people can live well — a grammar of built space.",
    format: "pdf",
    status: "want_to_read",
    source: "manual",
    percent: 0,
    addedDaysAgo: 11,
    has_cover: true,
    collections: [1, 4],
  },
  {
    id: 16,
    title: "The Art of Doing Science and Engineering",
    subtitle: "Learning to Learn",
    authors: ["Richard W. Hamming"],
    tags: ["Craft", "Research", "Method"],
    publisher: "Gordon and Breach",
    published_year: 1997,
    language: "en",
    page_count: 212,
    rating: 9,
    isbn13: "9789056995005",
    description: "Hamming's last course at the Naval Postgraduate School: how to work on important problems.",
    format: "epub",
    status: "reading",
    source: "auto",
    percent: 55,
    addedDaysAgo: 14,
    lastReadHoursAgo: 2,
    has_cover: true,
    collections: [3],
    highlights: [
      {
        text: "The way to do great work is to work on important problems and to keep a list of them.",
        color: "amber",
        chapter: "5 · You and Your Research",
        starred: true,
        daysAgo: 2,
      },
    ],
  },
  {
    id: 17,
    title: "The Master and His Emissary",
    subtitle: "The Divided Brain and the Making of the Western World",
    authors: ["Iain McGilchrist"],
    tags: ["Mind", "Culture"],
    publisher: "Yale University Press",
    published_year: 2009,
    language: "en",
    page_count: 597,
    isbn13: "9780300148787",
    description: "Why the two hemispheres attend to the world differently, and what that has meant for culture.",
    format: "epub",
    status: "abandoned",
    source: "manual",
    percent: 22,
    addedDaysAgo: 38,
    lastReadHoursAgo: 600,
    has_cover: true,
    collections: [],
  },
];

export type BookBackendMethods = Pick<
  Backend,
  | "booksView"
  | "bookDetail"
  | "bookPickFiles"
  | "bookImportPaths"
  | "bookImportFile"
  | "bookImportCancel"
  | "bookUpdate"
  | "bookSetStatus"
  | "bookSetProgress"
  | "bookAddHighlight"
  | "bookUpdateHighlight"
  | "bookDeleteHighlight"
  | "bookCollectionCreate"
  | "bookCollectionDelete"
  | "bookSetCollections"
  | "bookRemove"
  | "bookCover"
  | "bookRescan"
  | "bookRead"
  | "bookPageImage"
  | "bookFile"
  | "shelfOcr"
  | "shelfMatch"
  | "shelfSaveBooks"
>;

export function emptyBooksBackend(): BookBackendMethods {
  const fail = (): never => {
    throw new Error("The book library is not available in the synthetic vault.");
  };
  return {
    booksView: async () => ({
      books: [],
      total: 0,
      authors: [],
      series: [],
      tags: [],
      collections: [],
      statuses: [],
      formats: [],
      stats: { books: 0, authors: 0, series: 0, tags: 0, collections: 0, highlights: 0, reading: 0, finished: 0, unread: 0, want_to_read: 0, formats: [] },
      library_path: "",
    }),
    bookDetail: async () => fail(),
    bookPickFiles: async () => [],
    bookImportPaths: async () => fail(),
    bookImportFile: async () => fail(),
    bookImportCancel: async () => false,
    bookUpdate: async () => fail(),
    bookSetStatus: async () => fail(),
    bookSetProgress: async () => fail(),
    bookAddHighlight: async () => fail(),
    bookUpdateHighlight: async () => fail(),
    bookDeleteHighlight: async () => false,
    bookCollectionCreate: async () => fail(),
    bookCollectionDelete: async () => false,
    bookSetCollections: async () => fail(),
    bookRemove: async () => false,
    bookCover: async () => null,
    bookRescan: async () => ({ adopted: 0, formats_added: 0, marked_missing: 0, restored: 0, folders_scanned: 0 }),
    bookRead: async () => fail(),
    bookPageImage: async () => fail(),
    bookFile: async () => fail(),
    shelfOcr: async () => ({ lines: [], warnings: [] }),
    shelfMatch: async () => [],
    shelfSaveBooks: async () => ({ saved: [], created: 0, existing: 0 }),
  };
}

export function createDemoBooks(): BookBackendMethods {
  const now = Date.now();
  const collections: BookCollection[] = [
    { id: 1, name: "Great Books", description: "The long shelf — reread slowly.", book_count: 0, created_at: now - 60 * DAY },
    { id: 2, name: "Maths", description: "Analysis, proof and intuition.", book_count: 0, created_at: now - 40 * DAY },
    { id: 3, name: "Method", description: "How to read, think and write.", book_count: 0, created_at: now - 35 * DAY },
    { id: 4, name: "To read next", description: "Queued for a quiet week.", book_count: 0, created_at: now - 10 * DAY },
  ];
  let nextHighlightId = 100;
  let nextBookId = 100;

  const books: DemoBook[] = SEEDS.map((s) => {
    const added = now - s.addedDaysAgo * DAY;
    const lastRead = s.lastReadHoursAgo != null ? now - s.lastReadHoursAgo * HOUR : null;
    const highlights: BookHighlight[] = (s.highlights ?? []).map((h) => {
      const created = now - h.daysAgo * DAY;
      return {
        id: nextHighlightId++,
        book_id: s.id,
        text: h.text,
        note: h.note ?? null,
        color: h.color,
        style: "highlight",
        chapter: h.chapter ?? null,
        location: null,
        page: h.page ?? null,
        starred: h.starred ?? false,
        created_at: created,
        updated_at: created,
      };
    });
    return {
      id: s.id,
      uuid: `bk_demo_${String(s.id).padStart(4, "0")}`,
      title: s.title,
      sort_title: sortTitleFor(s.title),
      subtitle: s.subtitle ?? null,
      description: s.description ?? null,
      authors: s.authors,
      author_sort: authorSortName(s.authors[0] ?? ""),
      series: s.series ?? null,
      series_index: s.series ? (s.series_index ?? 1) : null,
      tags: s.tags,
      publisher: s.publisher ?? null,
      published_date: s.published_date ?? (s.published_year ? String(s.published_year) : null),
      published_year: s.published_year ?? null,
      language: s.language ?? "en",
      page_count: s.page_count ?? null,
      rating: s.rating ?? null,
      isbn10: s.isbn10 ?? null,
      isbn13: s.isbn13 ?? null,
      identifiers: s.isbn13 ? [{ kind: "isbn", value: s.isbn13 }] : [],
      formats: [s.format],
      file_hash: fnv1a(`${s.title}|${s.authors.join(",")}`),
      size_bytes: (s.page_count ?? 200) * 2400,
      added_at: added,
      updated_at: Math.max(added, lastRead ?? added),
      status: s.status,
      status_source: s.source,
      started_at: s.status === "unread" || s.status === "want_to_read" ? null : added + DAY,
      finished_at: s.status === "read" ? added + 12 * DAY : null,
      percent: s.percent,
      location: null,
      page: null,
      progress_updated_at: lastRead ?? added,
      last_read_at: lastRead,
      has_cover: s.has_cover,
      cover_updated_at: s.has_cover ? added : null,
      highlights,
      collection_ids: s.collections,
      present: true,
    };
  });

  const fileStem = (b: DemoBook) => `${sanitizeComponent(b.title)} - ${sanitizeComponent(b.authors[0] ?? "Unknown Author")}`;
  const relPath = (b: DemoBook) => `${sanitizeComponent(b.authors[0] ?? "Unknown Author")}/${sanitizeComponent(b.title)} (${b.id})`;

  function toCard(b: DemoBook): BookCard {
    const formats = [...b.formats].sort((a, c) => FORMAT_PRIORITY.indexOf(a) - FORMAT_PRIORITY.indexOf(c));
    return {
      id: b.id,
      uuid: b.uuid,
      title: b.title,
      sort_title: b.sort_title,
      subtitle: b.subtitle,
      authors: [...b.authors],
      author_sort: b.author_sort,
      series: b.series,
      series_index: b.series_index,
      tags: [...b.tags],
      formats,
      primary_format: formats[0] ?? null,
      published_year: b.published_year,
      language: b.language,
      page_count: b.page_count,
      rating: b.rating,
      has_cover: b.has_cover,
      cover_updated_at: b.cover_updated_at,
      status: b.status,
      status_source: b.status_source,
      progress: b.percent,
      last_read_at: b.last_read_at,
      highlight_count: b.highlights.length,
      collection_ids: [...b.collection_ids],
      added_at: b.added_at,
      updated_at: b.updated_at,
      present: b.present,
      file_hash: b.file_hash,
      size_bytes: b.size_bytes,
      path: relPath(b),
      file_name: `${fileStem(b)}.${formats[0] ?? "epub"}`,
      isbn: b.isbn13 ?? b.isbn10,
      source: b.source ?? "import",
    };
  }

  function toDetail(b: DemoBook): BookDetail {
    const card = toCard(b);
    const files: BookFormatFile[] = card.formats.map((f) => ({
      format: f,
      file_path: `${fileStem(b)}.${f}`,
      size_bytes: b.size_bytes,
      file_hash: b.file_hash,
      role: "content",
    }));
    const status: BookStatus = {
      status: b.status,
      source: b.status_source,
      started_at: b.started_at,
      finished_at: b.finished_at,
      updated_at: b.updated_at,
    };
    const progress: BookProgress = {
      percent: b.percent,
      location: b.location,
      page: b.page,
      updated_at: b.progress_updated_at,
      last_read_at: b.last_read_at,
    };
    return {
      book: card,
      description: b.description,
      publisher: b.publisher,
      published_date: b.published_date,
      isbn10: b.isbn10,
      isbn13: b.isbn13,
      identifiers: [...b.identifiers],
      files,
      collections: collections.filter((c) => b.collection_ids.includes(c.id)).map((c) => ({ ...c, book_count: countCollection(c.id) })),
      status,
      progress,
      highlights: [...b.highlights].sort((a, c) => c.created_at - a.created_at || c.id - a.id),
      metadata_opf: `Library/${relPath(b)}/metadata.opf`,
      cover_path: b.has_cover ? `Library/${relPath(b)}/cover.jpg` : null,
      relative_path: `Library/${relPath(b)}`,
      absolute_path: `~/Aswattha/Library/${relPath(b)}`,
    };
  }

  function countCollection(id: number): number {
    return books.filter((b) => b.collection_ids.includes(id)).length;
  }

  function findBook(id: number): DemoBook {
    const b = books.find((x) => x.id === id);
    if (!b) throw new Error(`book not found: ${id}`);
    return b;
  }

  function facets(items: string[]): FacetCount[] {
    const map = new Map<string, { name: string; count: number }>();
    for (const item of items) {
      const key = item.toLowerCase();
      const entry = map.get(key);
      if (entry) entry.count += 1;
      else map.set(key, { name: item, count: 1 });
    }
    return [...map.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }

  function sortCards(list: BookCard[], sort: string): BookCard[] {
    const out = [...list];
    const byTitle = (a: BookCard, b: BookCard) => a.sort_title.toLowerCase().localeCompare(b.sort_title.toLowerCase()) || a.id - b.id;
    if (sort === "author") {
      out.sort((a, b) => a.author_sort.toLowerCase().localeCompare(b.author_sort.toLowerCase()) || (a.series_index ?? 1e9) - (b.series_index ?? 1e9) || byTitle(a, b));
    } else if (sort === "added") {
      out.sort((a, b) => b.added_at - a.added_at || b.id - a.id);
    } else if (sort === "recent") {
      out.sort((a, b) => (b.last_read_at ?? 0) - (a.last_read_at ?? 0) || b.added_at - a.added_at);
    } else if (sort === "year") {
      out.sort((a, b) => (b.published_year ?? 0) - (a.published_year ?? 0) || byTitle(a, b));
    } else {
      out.sort(byTitle);
    }
    return out;
  }

  function applyStatus(b: DemoBook, status: BookReadStatus, source: "auto" | "manual", at: number) {
    const prevStarted = b.started_at;
    const prevFinished = b.finished_at;
    b.status = status;
    b.status_source = source;
    if (status === "unread" || status === "want_to_read") {
      b.started_at = null;
      b.finished_at = null;
    } else if (status === "read") {
      b.started_at = prevStarted ?? at;
      b.finished_at = prevFinished ?? at;
    } else {
      b.started_at = prevStarted ?? at;
      b.finished_at = null;
    }
    b.updated_at = at;
  }

  function autoDerive(percent: number): BookReadStatus {
    if (percent >= FINISH_THRESHOLD) return "read";
    if (percent >= READING_THRESHOLD) return "reading";
    return "unread";
  }

  function detailOf(id: number): BookDetail {
    return toDetail(findBook(id));
  }

  const api = {
    async booksView(filter: BookFilter): Promise<BookLibraryView> {
      const all = books.map(toCard);
      const authors = facets(all.flatMap((b) => b.authors));
      const series = facets(all.map((b) => b.series).filter((s): s is string => !!s));
      const tags = facets(all.flatMap((b) => b.tags));
      const formats = facets(all.flatMap((b) => b.formats.map((f) => f.toUpperCase())));
      const statuses = facets(all.map((b) => b.status));
      const stats: LibraryStats = {
        books: all.length,
        authors: authors.length,
        series: series.length,
        tags: tags.length,
        collections: collections.length,
        highlights: all.reduce((a, b) => a + b.highlight_count, 0),
        reading: all.filter((b) => b.status === "reading" || b.status === "rereading").length,
        finished: all.filter((b) => b.status === "read").length,
        unread: all.filter((b) => b.status === "unread").length,
        want_to_read: all.filter((b) => b.status === "want_to_read").length,
        formats,
      };
      const q = filter.query?.trim().toLowerCase() ?? "";
      const filtered = all.filter((b) => {
        if (filter.author && !b.authors.some((a) => a.toLowerCase() === filter.author!.toLowerCase())) return false;
        if (filter.series && (b.series ?? "").toLowerCase() !== filter.series.toLowerCase()) return false;
        if (filter.tag && !b.tags.some((t) => t.toLowerCase() === filter.tag!.toLowerCase())) return false;
        if (filter.collection != null && !b.collection_ids.includes(filter.collection)) return false;
        if (filter.status && b.status !== filter.status) return false;
        if (filter.format && !b.formats.some((f) => f.toLowerCase() === filter.format!.toLowerCase())) return false;
        if (q) {
          const hay = `${b.title} ${b.subtitle ?? ""} ${b.authors.join(" ")} ${b.series ?? ""} ${b.tags.join(" ")} ${b.primary_format ?? ""} ${b.isbn ?? ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      const sorted = sortCards(filtered, filter.sort ?? "title");
      return {
        books: sorted,
        total: sorted.length,
        authors,
        series,
        tags,
        collections: collections.map((c) => ({ ...c, book_count: countCollection(c.id) })),
        statuses,
        formats,
        stats,
        library_path: "~/Aswattha/Library",
      };
    },

    async bookDetail(id: number): Promise<BookDetail> {
      return detailOf(id);
    },

    async bookPickFiles(): Promise<string[]> {
      return [];
    },

    async bookImportPaths(paths: string[]): Promise<ImportReport> {
      const report: ImportReport = { added: 0, duplicates: 0, errors: 0, cancelled: 0, results: [] };
      for (const p of paths) {
        const filename = p.split(/[\\/]/).pop() ?? p;
        const res = importByName(filename, null);
        if (res.status === "added") report.added += 1;
        else if (res.status === "duplicate") report.duplicates += 1;
        else report.errors += 1;
        report.results.push(res);
      }
      return report;
    },

    async bookImportFile(input: ImportBookInput): Promise<ImportResult> {
      return importByName(input.filename, input.data_base64 ?? null);
    },

    async bookImportCancel(): Promise<boolean> {
      return false;
    },

    async bookUpdate(id: number, patch: BookPatch): Promise<BookDetail> {
      const b = findBook(id);
      if (patch.title !== undefined) {
        if (!patch.title.trim()) throw new Error("a book needs a title");
        b.title = patch.title.trim();
        b.sort_title = patch.sort_title?.trim() || sortTitleFor(b.title);
      } else if (patch.sort_title !== undefined && patch.sort_title.trim()) {
        b.sort_title = patch.sort_title.trim();
      }
      if (patch.subtitle !== undefined) b.subtitle = patch.subtitle.trim() || null;
      if (patch.description !== undefined) b.description = patch.description.trim() || null;
      if (patch.publisher !== undefined) b.publisher = patch.publisher.trim() || null;
      if (patch.published_date !== undefined) b.published_date = patch.published_date.trim() || null;
      if (patch.published_year !== undefined) b.published_year = patch.published_year > 0 ? patch.published_year : null;
      if (patch.language !== undefined) b.language = patch.language.trim() || null;
      if (patch.isbn10 !== undefined) b.isbn10 = patch.isbn10.trim() || null;
      if (patch.isbn13 !== undefined) b.isbn13 = patch.isbn13.trim() || null;
      if (patch.rating !== undefined) b.rating = patch.rating > 0 ? Math.min(10, Math.max(1, patch.rating)) : null;
      if (patch.page_count !== undefined) b.page_count = patch.page_count > 0 ? patch.page_count : null;
      if (patch.authors !== undefined) {
        const seen: string[] = [];
        for (const a of patch.authors) {
          const t = a.trim();
          if (t && !seen.some((x) => x.toLowerCase() === t.toLowerCase())) seen.push(t);
        }
        b.authors = seen;
        b.author_sort = seen[0] ? authorSortName(seen[0]) : "";
      }
      if (patch.tags !== undefined) {
        const seen: string[] = [];
        for (const t of patch.tags) {
          const v = t.trim();
          if (v && !seen.some((x) => x.toLowerCase() === v.toLowerCase())) seen.push(v);
        }
        b.tags = seen;
      }
      if (patch.series !== undefined) {
        const s = patch.series.trim();
        if (!s) {
          b.series = null;
          b.series_index = null;
        } else {
          if (b.series !== s) b.series_index = 1;
          b.series = s;
        }
      }
      if (patch.series_index !== undefined && b.series) {
        b.series_index = patch.series_index > 0 ? patch.series_index : null;
      }
      b.updated_at = Date.now();
      return detailOf(id);
    },

    async bookSetStatus(input: BookStatusInput): Promise<BookDetail> {
      if (!READ_STATUSES.includes(input.status)) throw new Error(`unknown reading status: ${input.status}`);
      const b = findBook(input.id);
      const source = input.source === "auto" ? "auto" : "manual";
      applyStatus(b, input.status, source, Date.now());
      return detailOf(input.id);
    },

    async bookSetProgress(input: BookProgressInput): Promise<BookDetail> {
      const b = findBook(input.id);
      const at = Date.now();
      const percent = Number.isFinite(input.percent) ? Math.min(100, Math.max(0, input.percent)) : 0;
      b.percent = percent;
      if (input.location !== undefined && input.location !== null) b.location = input.location;
      if (input.page !== undefined && input.page !== null) b.page = input.page;
      b.progress_updated_at = at;
      b.last_read_at = at;
      const derived = autoDerive(percent);
      const keepManual = b.status_source === "manual" && (b.status !== "want_to_read" || derived === "unread");
      if (!keepManual && b.status !== derived) applyStatus(b, derived, "auto", at);
      return detailOf(input.id);
    },

    async bookAddHighlight(input: NewHighlightInput): Promise<BookHighlight> {
      const b = findBook(input.book_id);
      const text = input.text.trim();
      const style = (input.style ?? "highlight").trim().toLowerCase();
      if (!["highlight", "underline", "strikethrough", "squiggly", "ink", "note", "snapshot"].includes(style)) throw new Error(`unknown highlight style: ${style}`);
      if (!text && !["ink", "snapshot"].includes(style)) throw new Error("a highlight needs some text");
      const at = Date.now();
      const h: BookHighlight = {
        id: nextHighlightId++,
        book_id: input.book_id,
        text,
        note: input.note?.trim() || null,
        color: input.color?.trim() || "yellow",
        style,
        chapter: input.chapter?.trim() || null,
        location: input.location?.trim() || null,
        page: input.page ?? null,
        starred: input.starred ?? false,
        created_at: at,
        updated_at: at,
      };
      b.highlights.push(h);
      b.updated_at = at;
      return h;
    },

    async bookUpdateHighlight(id: number, patch: HighlightPatch): Promise<BookHighlight> {
      for (const b of books) {
        const h = b.highlights.find((x) => x.id === id);
        if (!h) continue;
        if (patch.text !== undefined) {
          if (!patch.text.trim()) throw new Error("a highlight needs some text");
          h.text = patch.text.trim();
        }
        if (patch.note !== undefined) h.note = patch.note.trim() || null;
        if (patch.color !== undefined && patch.color.trim()) h.color = patch.color.trim();
        if (patch.style !== undefined) h.style = patch.style;
        if (patch.chapter !== undefined) h.chapter = patch.chapter.trim() || null;
        if (patch.location !== undefined) h.location = patch.location.trim() || null;
        if (patch.page !== undefined) h.page = patch.page;
        if (patch.starred !== undefined) h.starred = patch.starred;
        h.updated_at = Date.now();
        return { ...h };
      }
      throw new Error(`highlight not found: ${id}`);
    },

    async bookDeleteHighlight(id: number): Promise<boolean> {
      for (const b of books) {
        const idx = b.highlights.findIndex((x) => x.id === id);
        if (idx >= 0) {
          b.highlights.splice(idx, 1);
          return true;
        }
      }
      return false;
    },

    async bookCollectionCreate(name: string, description?: string | null): Promise<BookCollection> {
      const n = name.trim();
      if (!n) throw new Error("a collection needs a name");
      if (collections.some((c) => c.name.toLowerCase() === n.toLowerCase())) throw new Error(`a collection named “${n}” already exists`);
      const c: BookCollection = {
        id: Math.max(0, ...collections.map((x) => x.id)) + 1,
        name: n,
        description: description?.trim() || null,
        book_count: 0,
        created_at: Date.now(),
      };
      collections.push(c);
      return c;
    },

    async bookCollectionDelete(id: number): Promise<boolean> {
      const idx = collections.findIndex((c) => c.id === id);
      if (idx < 0) return false;
      collections.splice(idx, 1);
      for (const b of books) b.collection_ids = b.collection_ids.filter((c) => c !== id);
      return true;
    },

    async bookSetCollections(bookId: number, collectionIds: number[]): Promise<BookDetail> {
      const b = findBook(bookId);
      b.collection_ids = collectionIds.filter((id) => collections.some((c) => c.id === id));
      b.updated_at = Date.now();
      return detailOf(bookId);
    },

    async bookRemove(id: number): Promise<boolean> {
      const idx = books.findIndex((b) => b.id === id);
      if (idx < 0) return false;
      books.splice(idx, 1);
      return true;
    },

    async bookCover(id: number): Promise<CoverData | null> {
      const b = books.find((x) => x.id === id);
      if (!b || !b.has_cover) return null;
      const svg = coverSvg(b.title, b.authors.join(" · "), b.id);
      return { mime: "image/svg+xml", data_base64: b64(svg) };
    },

    async bookRescan(): Promise<ScanReport> {
      return { adopted: 0, formats_added: 0, marked_missing: 0, restored: 0, folders_scanned: books.length };
    },

    async bookRead(id: number): Promise<BookRead> {
      const b = findBook(id);
      const demo = DEMO_READ[id];
      if (!demo) {
        throw new Error("The browser demo only has reading content for The Odyssey, How to Take Smart Notes and Thinking, Fast and Slow.");
      }
      const format = b.formats[0] ?? (demo.mode === "pages" ? "pdf" : "epub");
      const chapters: BookChapter[] = demo.chapters.map((c, i) => ({
        index: i,
        title: c.title,
        html: demo.mode === "reflow" ? c.html ?? null : null,
        text: c.html ? stripDemoHtml(c.html) : c.text ?? "",
        page: demo.mode === "pages" ? i + 1 : null,
      }));
      let resume: { chapter: number; percent: number } | null = null;
      const loc = b.location ?? "";
      const m = /^(?:c|p)(\d+)/.exec(loc);
      if (m) resume = { chapter: Math.max(0, Math.min(chapters.length - 1, Number(m[1]) - (loc.startsWith("p") ? 1 : 0))), percent: b.percent };
      else if (b.percent > 0) resume = { chapter: Math.max(0, Math.min(chapters.length - 1, Math.floor((b.percent / 100) * chapters.length))), percent: b.percent };
      return {
        book_id: id,
        format,
        mode: demo.mode,
        title: b.title,
        authors: b.authors,
        chapters,
        total_pages: demo.mode === "pages" ? chapters.length : null,
        resume,
      };
    },

    async bookPageImage(id: number, page: number): Promise<PageImage> {
      throw new Error(`the browser demo has no page images (asked for ${id}/${page})`);
    },

    // W96 — the demo book's real PDF, read by the page viewer.
    async shelfOcr(input: ShelfOcrInput): Promise<ShelfRead> {
      const text = (input.text ?? "").trim();
      const lines: ShelfLine[] = text
        ? text
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((t) => ({ text: t, confidence: 100, angle: 0 }))
        : DEMO_SHELF_LINES.map((l) => ({ ...l }));
      return { lines, warnings: [] };
    },

    async shelfMatch(lines: ShelfLine[]): Promise<ShelfMatch[]> {
      const library = books.map((b) => ({ title: b.title, author: b.authors[0] ?? "", book_id: b.id, source: "library" }));
      return matchShelf(lines, library);
    },

    async shelfSaveBooks(inputs: ShelfBookInput[]): Promise<ShelfSaveReport> {
      const saved: ShelfSavedBook[] = [];
      let created = 0;
      for (const inp of inputs) {
        const title = (inp.title ?? "").trim();
        if (!title) continue;
        const wanted = normaliseTitle(title);
        const existing = books.find((b) => normaliseTitle(b.title) === wanted);
        if (existing) {
          saved.push({ id: existing.id, title: existing.title, author: existing.authors[0] ?? "", created: false });
          continue;
        }
        const id = nextBookId++;
        const author = (inp.author ?? "").trim();
        const at = Date.now();
        const book: DemoBook = {
          id,
          uuid: `bk_demo_${String(id).padStart(4, "0")}`,
          title,
          sort_title: sortTitleFor(title),
          subtitle: null,
          description: null,
          authors: author ? [author] : [],
          author_sort: author ? authorSortName(author) : "",
          series: null,
          series_index: null,
          tags: ["shelf"],
          publisher: null,
          published_date: null,
          published_year: null,
          language: null,
          page_count: null,
          rating: null,
          isbn10: null,
          isbn13: null,
          identifiers: [],
          formats: [],
          file_hash: `shelf:${id}`,
          size_bytes: 0,
          added_at: at,
          updated_at: at,
          status: "unread",
          status_source: "auto",
          started_at: null,
          finished_at: null,
          percent: 0,
          location: null,
          page: null,
          progress_updated_at: at,
          last_read_at: null,
          has_cover: false,
          cover_updated_at: null,
          highlights: [],
          collection_ids: [],
          present: true,
          source: "shelf",
        };
        books.push(book);
        created += 1;
        saved.push({ id, title, author, created: true });
      }
      return { saved, created, existing: saved.length - created };
    },

    async bookFile(id: number): Promise<BookFile> {
      const b = findBook(id);
      if (b.formats[0] !== "pdf" || id !== 4) {
        throw new Error("The browser demo only opens its PDF book as pages.");
      }
      const res = await fetch("/demo/thinking-fast-and-slow.pdf");
      if (!res.ok) throw new Error("The demo PDF is missing.");
      const bytes = new Uint8Array(await res.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return { mime: "application/pdf", data_base64: btoa(bin), size_bytes: bytes.length };
    },
  };

  function importByName(filename: string, dataBase64: string | null): ImportResult {
    const base = filename.split(/[\\/]/).pop() ?? filename;
    const ext = (base.includes(".") ? base.split(".").pop() ?? "" : "").toLowerCase();
    if (!FORMAT_PRIORITY.includes(ext)) {
      return {
        filename: base,
        status: "error",
        book_id: null,
        title: null,
        duplicate_of: null,
        reason: null,
        message: `unsupported format .${ext || "?"} — books can be EPUB, PDF, MOBI, AZW3, FB2 or CBZ/CBR`,
      };
    }
    const { title, year } = parseFilename(base);
    const hash = fnv1a(dataBase64 ?? base);
    const size = dataBase64 ? Math.round((dataBase64.length * 3) / 4) : 0;
    const dupHash = books.find((b) => b.file_hash === hash && b.size_bytes === size);
    if (dupHash) {
      return { filename: base, status: "duplicate", book_id: dupHash.id, title: dupHash.title, duplicate_of: dupHash.id, reason: "file_hash", message: null };
    }
    const dupTitle = books.find((b) => b.sort_title.toLowerCase() === sortTitleFor(title).toLowerCase());
    if (dupTitle) {
      return { filename: base, status: "duplicate", book_id: dupTitle.id, title: dupTitle.title, duplicate_of: dupTitle.id, reason: "title_author", message: null };
    }
    const id = nextBookId++;
    const at = Date.now();
    const b: DemoBook = {
      id,
      uuid: `bk_demo_${String(id).padStart(4, "0")}`,
      title,
      sort_title: sortTitleFor(title),
      subtitle: null,
      description: null,
      authors: [],
      author_sort: "",
      series: null,
      series_index: null,
      tags: [],
      publisher: null,
      published_date: year ? String(year) : null,
      published_year: year,
      language: null,
      page_count: null,
      rating: null,
      isbn10: null,
      isbn13: null,
      identifiers: [],
      formats: [ext],
      file_hash: hash,
      size_bytes: size,
      added_at: at,
      updated_at: at,
      status: "unread",
      status_source: "auto",
      started_at: null,
      finished_at: null,
      percent: 0,
      location: null,
      page: null,
      progress_updated_at: at,
      last_read_at: null,
      has_cover: false,
      cover_updated_at: null,
      highlights: [],
      collection_ids: [],
      present: true,
    };
    books.push(b);
    return { filename: base, status: "added", book_id: id, title, duplicate_of: null, reason: null, message: null };
  }

  return api;
}
