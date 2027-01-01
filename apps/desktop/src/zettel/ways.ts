// Reading over notes: five "ways through" computed from links, typed
// relations, working dates, hubs and regions. ≤ 12 chapters per way, each
// with a role (Thesis / Support / Counterpoint / Synthesis / Context).
// Reading never writes into the source notes.

import { folderOf } from "../lib/format";
import type { Graph, NoteRead, NoteSummary } from "../lib/types";
import { relationsFromExtra } from "./states";

export type ChapterRole = "Thesis" | "Support" | "Counterpoint" | "Synthesis" | "Context";

export interface Chapter {
  noteId: string;
  title: string;
  role: ChapterRole;
  reason: string;
}

export interface WayThrough {
  id: "around" | "argument" | "story" | "essentials" | "region";
  name: string;
  blurb: string;
  shape: string;
  chapters: Chapter[];
}

export const MAX_CHAPTERS = 12;

export function resolveNote(target: string, notes: NoteSummary[]): NoteSummary | null {
  const t = target.trim().toLowerCase();
  if (!t) return null;
  return (
    notes.find((n) => n.id === target) ??
    notes.find((n) => n.title.toLowerCase() === t) ??
    notes.find((n) => n.aliases.some((a) => a.toLowerCase() === t)) ??
    notes.find((n) => n.path.replace(/\.md$/, "").toLowerCase() === t) ??
    notes.find((n) => n.path.replace(/\.md$/, "").split("/").pop()?.toLowerCase() === t) ??
    null
  );
}

function adjacency(graph: Graph | null): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const add = (a: string, b: string) => {
    if (a === b) return;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  };
  for (const e of graph?.edges ?? []) add(e.from, e.to);
  return adj;
}

function chapter(note: NoteSummary, role: ChapterRole, reason: string): Chapter {
  return { noteId: note.id, title: note.title, role, reason };
}

function shapeOf(chapters: Chapter[], suffix: string): string {
  const n = chapters.length;
  return `${n} chapter${n === 1 ? "" : "s"} · ${suffix}`;
}

export function computeWays(
  seedId: string,
  notes: NoteSummary[],
  graph: Graph | null,
  reads: Map<string, NoteRead>,
): WayThrough[] {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const seed = byId.get(seedId);
  if (!seed) return [];
  const adj = adjacency(graph);
  const seedRead = reads.get(seedId);
  const seedRelations = relationsFromExtra(seedRead?.note.extra);
  const seen = new Set<string>();

  // 1. Around this note — the seed, its links, its backlinks, one hop out.
  {
    const chapters: Chapter[] = [chapter(seed, "Thesis", "the stream you started from")];
    seen.clear();
    seen.add(seed.id);
    const push = (note: NoteSummary | null | undefined, role: ChapterRole, reason: string) => {
      if (!note || seen.has(note.id) || chapters.length >= MAX_CHAPTERS) return;
      seen.add(note.id);
      chapters.push(chapter(note, role, reason));
    };
    const relByTarget = new Map<string, string>();
    for (const r of seedRelations) {
      const target = resolveNote(r.target, notes);
      if (target) relByTarget.set(target.id, r.kind);
    }
    for (const l of seedRead?.links ?? []) {
      const target = l.to_id ? byId.get(l.to_id) : null;
      const kind = relByTarget.get(target?.id ?? "");
      const support = kind && ["supports", "grounds", "derives", "prerequisite-of", "exemplifies"].includes(kind);
      const counter = kind && ["contrasts", "contradicts", "questions"].includes(kind);
      push(target, support ? "Support" : counter ? "Counterpoint" : "Context", kind ? `typed relation: ${kind}` : "links out from this stream");
    }
    for (const b of seedRead?.backlinks ?? []) {
      const target = byId.get(b.from_id);
      push(target, "Support", "links to this stream");
    }
    const firstHop = chapters.slice(1).map((c) => c.noteId);
    for (const id of firstHop) {
      for (const next of adj.get(id) ?? []) {
        if (chapters.length >= MAX_CHAPTERS) break;
        push(byId.get(next), "Context", "one hop out");
      }
    }
    const around: WayThrough = {
      id: "around",
      name: "Around this stream",
      blurb: "The seed, what it points at, what points back, one hop out.",
      shape: shapeOf(chapters, "neighbours first"),
      chapters,
    };
    return buildAll(around, seed);
  }

  function buildAll(around: WayThrough, seed: NoteSummary): WayThrough[] {
    const out: WayThrough[] = [around];

    // 2. Argument from typed supports + contradicts.
    {
      const chapters: Chapter[] = [chapter(seed, "Thesis", "the claim being read")];
      const inSeen = new Set<string>([seed.id]);
      const pushRel = (note: NoteSummary, role: ChapterRole, reason: string) => {
        if (inSeen.has(note.id) || chapters.length >= MAX_CHAPTERS) return;
        inSeen.add(note.id);
        chapters.push(chapter(note, role, reason));
      };
      const support: Chapter[] = [];
      const counter: Chapter[] = [];
      const context: Chapter[] = [];
      const neighbours = new Set<string>();
      for (const [id, read] of reads) {
        const rels = relationsFromExtra(read.note.extra);
        for (const r of rels) {
          const target = resolveNote(r.target, notes);
          if (!target) continue;
          if (id === seed.id) {
            neighbours.add(target.id);
            const role: ChapterRole =
              ["supports", "grounds", "derives", "prerequisite-of", "used-by", "exemplifies", "generalises", "special-case-of"].includes(r.kind)
                ? "Support"
                : ["contrasts", "contradicts", "questions"].includes(r.kind)
                  ? "Counterpoint"
                  : "Context";
            const note = byId.get(target.id);
            if (!note) continue;
            if (role === "Support") support.push(chapter(note, "Support", `this stream ${r.kind} it`));
            else if (role === "Counterpoint") counter.push(chapter(note, "Counterpoint", `this stream ${r.kind} it`));
            else context.push(chapter(note, "Context", `this stream ${r.kind} it`));
          } else if (target.id === seed.id) {
            neighbours.add(id);
            const note = byId.get(id);
            if (!note) continue;
            const role: ChapterRole =
              ["supports", "grounds", "derives", "prerequisite-of", "used-by", "exemplifies", "generalises", "special-case-of"].includes(r.kind)
                ? "Support"
                : ["contrasts", "contradicts", "questions"].includes(r.kind)
                  ? "Counterpoint"
                  : "Context";
            if (role === "Support") support.push(chapter(note, "Support", `it ${r.kind} this stream`));
            else if (role === "Counterpoint") counter.push(chapter(note, "Counterpoint", `it ${r.kind} this stream`));
            else context.push(chapter(note, "Context", `it ${r.kind} this stream`));
          }
        }
      }
      // Synthesis: a note that connects to both a support and a counterpoint.
      const supportIds = new Set(support.map((c) => c.noteId));
      const counterIds = new Set(counter.map((c) => c.noteId));
      let synthesis: Chapter | null = null;
      for (const [id, read] of reads) {
        if (id === seed.id || inSeen.has(id)) continue;
        const targets = new Set<string>();
        for (const r of relationsFromExtra(read.note.extra)) {
          const t = resolveNote(r.target, notes);
          if (t) targets.add(t.id);
        }
        const touchesSupport = [...supportIds].some((s) => targets.has(s));
        const touchesCounter = [...counterIds].some((c) => targets.has(c));
        if (touchesSupport && touchesCounter) {
          const note = byId.get(id);
          if (note) {
            synthesis = chapter(note, "Synthesis", "connects both sides of the argument");
            break;
          }
        }
      }
      for (const c of [...support, ...counter]) pushRel(byId.get(c.noteId)!, c.role, c.reason);
      if (synthesis) pushRel(byId.get(synthesis.noteId)!, "Synthesis", synthesis.reason);
      for (const c of context) pushRel(byId.get(c.noteId)!, c.role, c.reason);
      out.push({
        id: "argument",
        name: "Argument",
        blurb: "Follow the typed supports and contradicts out from this note.",
        shape: shapeOf(chapters, support.length + counter.length === 0 ? "no typed relations yet" : `${support.length} support · ${counter.length} counterpoint`),
        chapters,
      });
    }

    // 3. Story of an idea — by working dates.
    {
      const connected = new Set<string>([seed.id]);
      for (const id of adj.get(seed.id) ?? []) connected.add(id);
      for (const id of [...connected]) {
        for (const next of adj.get(id) ?? []) connected.add(next);
      }
      const pool = [...connected].map((id) => byId.get(id)).filter((n): n is NoteSummary => !!n);
      const ordered = pool.sort((a, b) => a.updated_ms - b.updated_ms || a.id.localeCompare(b.id));
      const chapters: Chapter[] = [];
      const seenIds = new Set<string>();
      ordered.forEach((note, idx) => {
        if (chapters.length >= MAX_CHAPTERS) return;
        if (seenIds.has(note.id)) return;
        seenIds.add(note.id);
        if (note.id === seed.id) {
          chapters.push(chapter(note, "Thesis", "where you are reading from"));
        } else if (note.updated_ms <= seed.updated_ms) {
          chapters.push(chapter(note, "Context", "worked before this stream"));
        } else if (idx === ordered.length - 1 && ordered.length >= 3) {
          chapters.push(chapter(note, "Synthesis", "the most recent working of the idea"));
        } else {
          chapters.push(chapter(note, "Support", "worked after this stream"));
        }
      });
      out.push({
        id: "story",
        name: "Story of an idea",
        blurb: "The connected streams in the order you worked on them.",
        shape: shapeOf(chapters, "by working dates"),
        chapters,
      });
    }

    // 4. Essentials — hubs only.
    {
      const ranked = [...notes]
        .filter((n) => (n.note_type ?? "") !== "archived")
        .sort((a, b) => {
          const da = degreeOf(a.id);
          const db = degreeOf(b.id);
          return db - da || b.updated_ms - a.updated_ms;
        });
      const chapters: Chapter[] = [chapter(seed, "Thesis", "the stream you started from")];
      const seenIds = new Set<string>([seed.id]);
      for (const note of ranked) {
        if (chapters.length >= MAX_CHAPTERS) break;
        if (seenIds.has(note.id)) continue;
        seenIds.add(note.id);
        const d = degreeOf(note.id);
        chapters.push(
          chapter(note, d >= 2 ? "Support" : "Context", `${d} connection${d === 1 ? "" : "s"} in the web`),
        );
      }
      out.push({
        id: "essentials",
        name: "Essentials",
        blurb: "Hubs only — the streams the vault is built around.",
        shape: shapeOf(chapters, "most connected first"),
        chapters,
      });
    }

    // 5. Region — the seed's graph region (same folder).
    {
      const folder = folderOf(seed.path);
      const inRegion = notes
        .filter((n) => folderOf(n.path) === folder && (n.note_type ?? "") !== "archived")
        .sort((a, b) => degreeOf(b.id) - degreeOf(a.id) || a.title.localeCompare(b.title));
      const chapters: Chapter[] = [chapter(seed, "Thesis", "the stream you started from")];
      const seenIds = new Set<string>([seed.id]);
      for (const note of inRegion) {
        if (chapters.length >= MAX_CHAPTERS) break;
        if (seenIds.has(note.id)) continue;
        seenIds.add(note.id);
        const st = note.note_type ?? "permanent";
        const role: ChapterRole = ["permanent", "evergreen"].includes(st) ? "Support" : "Context";
        chapters.push(chapter(note, role, `same region: ${folder || "notes"}`));
      }
      // If the region is sparse, add direct neighbours from other regions.
      for (const id of adj.get(seed.id) ?? []) {
        if (chapters.length >= MAX_CHAPTERS) break;
        if (seenIds.has(id)) continue;
        const note = byId.get(id);
        if (!note) continue;
        seenIds.add(id);
        chapters.push(chapter(note, "Support", "linked across regions"));
      }
      out.push({
        id: "region",
        name: "Region",
        blurb: "The graph region around this stream — its neighbours in the same folder.",
        shape: shapeOf(chapters, folder ? `region: ${folder}` : "region: streams"),
        chapters,
      });
    }

    return out;
  }

  function degreeOf(noteId: string): number {
    return adj.get(noteId)?.size ?? 0;
  }
}

// ----- resume (local, 40 recent places) ----------------------------------

export interface ReaderPlace {
  seedId: string;
  seedTitle: string;
  wayId: WayThrough["id"];
  wayName: string;
  chapterIndex: number;
  chapterTitle: string;
  chapterCount: number;
  at: number;
}

const RESUME_KEY = "aswattha.reader.resume.v1";
const MAX_PLACES = 40;

export function loadPlaces(): ReaderPlace[] {
  try {
    const raw = localStorage.getItem(RESUME_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ReaderPlace[];
      if (Array.isArray(parsed)) return parsed.filter((p) => p && typeof p.seedId === "string");
    }
  } catch {
    /* ignore */
  }
  return [];
}

export function savePlace(place: ReaderPlace): ReaderPlace[] {
  const next = [
    place,
    ...loadPlaces().filter((p) => !(p.seedId === place.seedId && p.wayId === place.wayId)),
  ].slice(0, MAX_PLACES);
  try {
    localStorage.setItem(RESUME_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function clearPlaces(): void {
  try {
    localStorage.removeItem(RESUME_KEY);
  } catch {
    /* ignore */
  }
}
