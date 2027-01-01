// Prefetch cache — the Linear playbook: by the time the pointer lands on a
// note (hover or focus), its read is already in flight; opening it paints the
// content on the first frame while a fresh read validates in the background.

import type { Backend, HistoryView, NoteRead } from "./types";
import type { BookDetail, BookLibraryView } from "./types";

type NoteEntry = { read: NoteRead; history: HistoryView; at: number };

const NOTES_MAX = 32;
const NOTES_TTL = 4000;
const notes = new Map<string, NoteEntry>();
const notesInflight = new Map<string, Promise<NoteEntry | null>>();

export function peekNote(id: string): NoteEntry | null {
  const hit = notes.get(id);
  if (!hit) return null;
  if (Date.now() - hit.at > NOTES_TTL) {
    notes.delete(id);
    return null;
  }
  return hit;
}

export function prefetchNote(backend: Backend, id: string): Promise<NoteEntry | null> {
  const hit = notes.get(id);
  if (hit && Date.now() - hit.at <= NOTES_TTL) return Promise.resolve(hit);
  const inflight = notesInflight.get(id);
  if (inflight) return inflight;
  const p = Promise.all([backend.readNote(id), backend.history(id)])
    .then(([read, history]) => {
      const entry: NoteEntry = { read, history, at: Date.now() };
      if (notes.has(id)) notes.delete(id);
      notes.set(id, entry);
      while (notes.size > NOTES_MAX) {
        const oldest = notes.keys().next().value;
        if (oldest === undefined) break;
        notes.delete(oldest);
      }
      return entry;
    })
    .catch(() => null)
    .finally(() => {
      notesInflight.delete(id);
    });
  notesInflight.set(id, p);
  return p;
}

let libraryCache: { view: BookLibraryView; at: number } | null = null;
let libraryInflight: Promise<BookLibraryView | null> | null = null;
export function peekLibrary(): BookLibraryView | null {
  if (!libraryCache) return null;
  if (Date.now() - libraryCache.at > 4000) return null;
  return libraryCache.view;
}

export function prefetchLibrary(backend: Backend): Promise<BookLibraryView | null> {
  if (libraryCache && Date.now() - libraryCache.at <= 4000) return Promise.resolve(libraryCache.view);
  if (libraryInflight) return libraryInflight;
  libraryInflight = backend
    .booksView({ sort: "title" })
    .then((view) => {
      libraryCache = { view, at: Date.now() };
      return view;
    })
    .catch(() => null)
    .finally(() => {
      libraryInflight = null;
    });
  return libraryInflight;
}

const bookDetails = new Map<number, { detail: BookDetail; at: number }>();
const bookInflight = new Map<number, Promise<BookDetail | null>>();

export function peekBook(id: number): BookDetail | null {
  const hit = bookDetails.get(id);
  if (!hit || Date.now() - hit.at > 4000) return null;
  return hit.detail;
}

export function prefetchBook(backend: Backend, id: number): Promise<BookDetail | null> {
  const hit = bookDetails.get(id);
  if (hit && Date.now() - hit.at <= 4000) return Promise.resolve(hit.detail);
  const inflight = bookInflight.get(id);
  if (inflight) return inflight;
  const p = backend
    .bookDetail(id)
    .then((detail) => {
      bookDetails.set(id, { detail, at: Date.now() });
      return detail;
    })
    .catch(() => null)
    .finally(() => {
      bookInflight.delete(id);
    });
  bookInflight.set(id, p);
  return p;
}

let lexiconCache: { at: number; data: unknown } | null = null;
let lexiconInflight: Promise<unknown> | null = null;

export function peekLexicon<T>(): T | null {
  if (!lexiconCache || Date.now() - lexiconCache.at > 4000) return null;
  return lexiconCache.data as T;
}

export function prefetchLexicon<T>(backend: Backend): Promise<T | null> {
  if (lexiconCache && Date.now() - lexiconCache.at <= 4000) return Promise.resolve(lexiconCache.data as T);
  if (lexiconInflight) return lexiconInflight as Promise<T | null>;
  const p = backend
    .lexiconOverview()
    .then((data) => {
      if (data) lexiconCache = { at: Date.now(), data };
      return data as T | null;
    })
    .finally(() => {
      lexiconInflight = null;
    });
  lexiconInflight = p;
  return p;
}

let voiceCache: { at: number; data: unknown } | null = null;
let voiceInflight: Promise<unknown> | null = null;

export function peekVoice<T>(): T | null {
  if (!voiceCache || Date.now() - voiceCache.at > 4000) return null;
  return voiceCache.data as T;
}

export function prefetchVoice<T>(backend: Backend): Promise<T | null> {
  if (voiceCache && Date.now() - voiceCache.at <= 4000) return Promise.resolve(voiceCache.data as T);
  if (voiceInflight) return voiceInflight as Promise<T | null>;
  const p = backend
    .voiceVault()
    .then((data) => {
      if (data) voiceCache = { at: Date.now(), data };
      return data as T | null;
    })
    .finally(() => {
      voiceInflight = null;
    });
  voiceInflight = p;
  return p;
}
