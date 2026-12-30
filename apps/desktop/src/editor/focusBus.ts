// Cross-note block focus handoff: clicking a wikilink or an embed's source
// chip opens the origin note and scrolls to the addressed block once its
// editor has mounted.

let pending: { noteId: string; blockId: string } | null = null;

export function requestBlockFocus(noteId: string, blockId?: string | null): void {
  pending = blockId ? { noteId, blockId } : null;
}

export function consumeBlockFocus(noteId: string): string | null {
  if (pending && pending.noteId === noteId) {
    const blockId = pending.blockId;
    pending = null;
    return blockId;
  }
  return null;
}
