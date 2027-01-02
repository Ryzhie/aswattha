// W104 — the modules registry. The four parts of Aswattha that can be switched
// on or off (docs/north-star.md): what each one is called, what it is for, its
// glyph, the sub-features it will carry from the north-star, and the surface
// its place in the rail opens. Later work fills one entry — the Settings pane,
// the rail and the tab router all read from here.

import { lazy, type ElementType } from "react";
import type { IconName } from "../lib/icons";
import type { ModuleId } from "./prefs";

export interface ModuleStep {
  /** The sub-feature's name, plain words. */
  name: string;
  /** One clause: what it does for the person. */
  about: string;
}

export interface ModuleDef {
  id: ModuleId;
  name: string;
  /** One line: what the module is for. */
  purpose: string;
  icon: IconName;
  /** The screen the rail opens while the module is on. */
  surface: ElementType;
  /** The sub-features the module will carry. */
  willDo: ModuleStep[];
  /** What exists today, in plain words. */
  now: string;
  /** True when something real already sits behind the switch — so it starts on. */
  ready: boolean;
  /** Starts on in a fresh vault; defaults to `ready`. Life works but stays off by default. */
  defaultOn?: boolean;
}

const InputSurface = lazy(() => import("./InputSurface").then((m) => ({ default: m.InputSurface })));
const PracticeSurface = lazy(() => import("../screens/Practice").then((m) => ({ default: m.Practice })));
const LifeSurface = lazy(() => import("./LifeSurface").then((m) => ({ default: m.LifeSurface })));
const InternetSurface = lazy(() => import("./InternetSurface").then((m) => ({ default: m.InternetSurface })));

export const MODULES: ModuleDef[] = [
  {
    id: "input",
    name: "Input",
    purpose: "Everything you take in — videos, essays, books, threads — in one place, searchable, and brought back when it matters.",
    icon: "download",
    surface: InputSurface,
    willDo: [
      { name: "Cosmos and Pinterest", about: "image reference and inspiration" },
      { name: "Archives", about: "the study site and the old vault, connected in" },
      { name: "The input system", about: "a lifetime of what you take in, in the shape of the Bradbury challenge" },
    ],
    now: "YouTube is here (reference channels, transcripts, quote a passage), Essays (Substack, Medium and RSS feeds → a reader → quote with the author + title), Books — your reading list and its highlights, with older ones resurfaced along a spaced schedule — and Reddit: the subreddits you follow, their week's top posts as a feed, a post on paper with a link out to the thread, and a saved shelf beside it. X is not here — it needs a paid API.",
    ready: true,
  },
  {
    id: "practice",
    name: "Practice",
    purpose: "Retrieval practice — questions as their own kind of object, a question generator, and spaced repetition.",
    icon: "loop",
    surface: PracticeSurface,
    willDo: [
      { name: "Questions", about: "exam questions as their own kind of object, graded against mark schemes" },
      { name: "Generator", about: "new questions made from what you are learning" },
      { name: "Spaced repetition", about: "what to revisit, and when" },
    ],
    now: "Questions are here: write one, make them from what you are learning, practise one at a time, and each comes back when it is due. The recall side — returns, blind recall, collisions, which arrow — and the record are here too.",
    ready: true,
  },
  {
    id: "life",
    name: "Life",
    purpose: "The rest of a life beside the thinking — calendar, todos, goals, health, gym, water.",
    icon: "sprout",
    surface: LifeSurface,
    willDo: [
      { name: "Health", about: "mood, sleep, how you feel" },
    ],
    now: "The capture line is here: type a line the way you'd say it — dentist friday 3pm, groceries $42, drank 2 glasses of water, gym 45min, habit: read 20min — and it files itself into Today, the week's calendar, todos, money, water & pages, habits (a quiet seven-day row where every seven shown earns a day off), gym minutes and weights, and goals with a next step. The Sunday reset is here too — ten quiet minutes on what went well, what can wait and what's next, written into the stream as one Weekly review note — with the vision board: photos of what you want, each with a next step. A Tree of life view shows each area as one branch with the week's plain line. Kept in .aswattha/life.json, .aswattha/vision.json and .aswattha/vision/ inside the vault.",
    ready: true,
    defaultOn: false,
  },
  {
    id: "internet",
    name: "Internet",
    purpose: "The internet inside Aswattha — a browser you never have to leave the app to use.",
    icon: "globe",
    surface: InternetSurface,
    willDo: [
      { name: "Embedded browser", about: "a full browser inside Aswattha, pages as they really look, in their own tab" },
      { name: "Extensions", about: "the ones you choose, set up and signed in" },
    ],
    now: "The reader is here: type an address or a search — the page is fetched and set on paper, search results come from DuckDuckGo, and anything you keep sits on a shelf with one line for what you want from it. A full embedded browser is not here yet, so Open in browser hands a link to your system browser.",
    ready: true,
    defaultOn: false,
  },
];

export const MODULE_BY_ID = Object.fromEntries(MODULES.map((m) => [m.id, m])) as Record<ModuleId, ModuleDef>;

export function moduleOf(kind: string): ModuleDef | undefined {
  return (MODULE_BY_ID as Record<string, ModuleDef | undefined>)[kind];
}
