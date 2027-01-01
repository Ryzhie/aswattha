// The note editor's undo history: one stack of steps that know how to put the
// stream back the way it was. Text inside a block is CodeMirror's own history;
// everything that lands in the core (committed text, forms, relations, branch
// and delete) is a step here.

export interface UndoEntry {
  label: string;
  undo: () => Promise<unknown> | unknown;
  redo: () => Promise<unknown> | unknown;
}

export interface UndoHistory {
  push(entry: UndoEntry): void;
  /** Runs the newest entry's undo; returns it, or null when nothing is left. */
  undo(): Promise<UndoEntry | null>;
  /** Runs the newest undone entry's redo; returns it, or null. */
  redo(): Promise<UndoEntry | null>;
  peekUndo(): UndoEntry | null;
  peekRedo(): UndoEntry | null;
  clear(): void;
}

export function createUndoHistory(limit = 100): UndoHistory {
  let past: UndoEntry[] = [];
  let future: UndoEntry[] = [];
  return {
    push(entry) {
      past.push(entry);
      if (past.length > limit) past.shift();
      future = [];
    },
    async undo() {
      const entry = past[past.length - 1];
      if (!entry) return null;
      past.pop();
      try {
        await entry.undo();
      } catch (e) {
        past.push(entry);
        throw e;
      }
      future.push(entry);
      return entry;
    },
    async redo() {
      const entry = future[future.length - 1];
      if (!entry) return null;
      future.pop();
      try {
        await entry.redo();
      } catch (e) {
        future.push(entry);
        throw e;
      }
      past.push(entry);
      return entry;
    },
    peekUndo: () => past[past.length - 1] ?? null,
    peekRedo: () => future[future.length - 1] ?? null,
    clear() {
      past = [];
      future = [];
    },
  };
}

/** A redone creation mints a new block id; older steps follow the alias. */
export function resolveAlias(aliases: Map<string, string>, id: string): string {
  let cur = id;
  let next = aliases.get(cur);
  const seen = new Set<string>();
  while (next && next !== cur && !seen.has(cur)) {
    seen.add(cur);
    cur = next;
    next = aliases.get(cur);
  }
  return cur;
}
