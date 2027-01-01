// Outline of the open note's blocks — lives in the note rail (it used to sit
// in the sidebar; the note owns its own map now).

import { useEffect, useState } from "react";
import { blockBody, blockKind, type BlockKind } from "../editor/sigils";
import { stripMarks } from "../editor/marks";
import type { BlockTreeNode, BlockTreeView } from "../editor/types";
import { useApp } from "../state/store";

interface OutlineRow {
  id: string;
  depth: number;
  kind: BlockKind;
  text: string;
  hasKids: boolean;
  folded: boolean;
}

function visibleOutline(tree: BlockTreeView): OutlineRow[] {
  const out: OutlineRow[] = [];
  const walk = (nodes: BlockTreeNode[], depth: number) => {
    for (const n of nodes) {
      const b = n.block;
      const kind = blockKind(b);
      const text = stripMarks(blockBody(b)).replace(/\s+/g, " ").trim();
      out.push({ id: b.id, depth, kind, text: text || "(empty)", hasKids: n.children.length > 0, folded: !!n.folded });
      if (!n.folded) walk(n.children, depth + 1);
    }
  };
  walk(tree.roots, 0);
  return out;
}

const KIND_DOT: Record<string, string> = {
  question: "var(--violet)",
  branch: "var(--violet)",
  branch_span: "var(--violet)",
  claim: "var(--accent-hi)",
  evidence: "var(--green)",
  contrast: "var(--rose)",
  fleeting: "var(--amber)",
  aside: "var(--faint)",
  definition: "var(--sky)",
  step: "var(--teal)",
  heading: "var(--accent-hi)",
};

export function OutlinePanel({ noteId }: { noteId: string }) {
  const app = useApp();
  const [rows, setRows] = useState<OutlineRow[] | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);

  useEffect(() => {
    setActiveBlockId(null);
    let cancelled = false;
    const load = async () => {
      try {
        const t = await app.backend.thought.tree(noteId);
        if (!cancelled) setRows(visibleOutline(t));
      } catch {
        if (!cancelled) setRows(null);
      }
    };
    void load();
    const onChanged = (e: Event) => {
      if ((e as CustomEvent<string>).detail === noteId) void load();
    };
    const onActive = (e: Event) => {
      const d = (e as CustomEvent<{ noteId: string; blockId: string | null }>).detail;
      if (d && d.noteId === noteId) setActiveBlockId(d.blockId);
    };
    window.addEventListener("aswattha:note-changed", onChanged);
    window.addEventListener("aswattha:active-block", onActive);
    return () => {
      cancelled = true;
      window.removeEventListener("aswattha:note-changed", onChanged);
      window.removeEventListener("aswattha:active-block", onActive);
    };
  }, [noteId, app.backend.thought]);

  const jumpToBlock = (blockId: string) => {
    setActiveBlockId(blockId);
    window.dispatchEvent(new CustomEvent("aswattha:jump-block", { detail: { noteId, blockId } }));
  };

  const list = rows ?? [];
  return (
    <div className="rail-panel outline-panel" data-testid="note-outline" aria-label="Note outline">
      <div className="rail-head">
        <span className="t-eyebrow">Outline</span>
        <span className="count">
          {rows === null ? "…" : `${list.length} ${list.length === 1 ? "block" : "blocks"}`}
        </span>
      </div>
      {rows === null ? (
        <div className="outline-empty">Reading the blocks…</div>
      ) : list.length === 0 ? (
        <div className="outline-empty">No blocks yet.</div>
      ) : (
        list.map((row) => (
          <button
            key={row.id}
            type="button"
            className={`outline-row ${activeBlockId === row.id ? "on" : ""}`}
            data-outline-block={row.id}
            style={{ paddingLeft: 8 + row.depth * 16 }}
            title={row.text}
            onClick={() => jumpToBlock(row.id)}
          >
            <i style={{ background: KIND_DOT[row.kind] ?? "var(--dim)" }} />
            <span>{row.text}</span>
            {row.folded && <em className="outline-fold">folded</em>}
          </button>
        ))
      )}
    </div>
  );
}
