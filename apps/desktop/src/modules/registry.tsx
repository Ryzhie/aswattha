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
      { name: "Essays feed", about: "Medium and Substack writing, opened in a source tab" },
      { name: "Books and highlights", about: "what you read, and old highlights surfaced again" },
      { name: "Reddit and X", about: "the threads and people you follow" },
      { name: "Cosmos and Pinterest", about: "image reference and inspiration" },
      { name: "Archives", about: "the study site and the old vault, connected in" },
      { name: "The input system", about: "a lifetime of what you take in, in the shape of the Bradbury challenge" },
    ],
    now: "YouTube is here: keep reference channels, refresh their recent videos, read a transcript, mark what you want from a video and quote a passage straight into a stream.",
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
      { name: "Calendar", about: "the days ahead" },
      { name: "Todos", about: "what is left to do" },
      { name: "Goals", about: "what you are working towards" },
      { name: "Health", about: "mood, sleep, how you feel" },
      { name: "Gym", about: "workouts, logged" },
      { name: "Water", about: "glasses through the day" },
      { name: "Tree of life", about: "all of it on one calm screen" },
    ],
    now: "Nothing here yet — no calendar, no todos, no health record.",
    ready: false,
  },
  {
    id: "internet",
    name: "Internet",
    purpose: "The internet inside Aswattha — a browser you never have to leave the app to use.",
    icon: "globe",
    surface: InternetSurface,
    willDo: [
      { name: "Built-in browser", about: "Chromium inside Aswattha, in its own tab" },
      { name: "Extensions", about: "the ones you choose, set up and signed in" },
    ],
    now: "Nothing here yet — links open in your system browser.",
    ready: false,
  },
];

export const MODULE_BY_ID = Object.fromEntries(MODULES.map((m) => [m.id, m])) as Record<ModuleId, ModuleDef>;

export function moduleOf(kind: string): ModuleDef | undefined {
  return (MODULE_BY_ID as Record<string, ModuleDef | undefined>)[kind];
}
