// W67 — the Connections panel: every thread attached to a note, gathered by
// relation type. Outgoing rows read with the verb, incoming rows with the
// inverse phrasing, a plain wikilink reads as the neutral "relates to" that
// invites a type, and an inferred suggestion stays dashed until confirmed.
// Clicking a row opens the note; the glyph chip changes the type in one tap.

import { useCallback, useMemo, useState } from "react";
import { Icon } from "../lib/icons";
import type { NoteSummary, RelationInput } from "../lib/types";
import { useApp } from "../state/store";
import { Chip } from "../ui";
import { RelationKindPicker } from "./RelationKindPicker";
import {
  NEUTRAL_RELATION,
  displayMeta,
  isInferred,
  isUntyped,
  paletteOrder,
  relationSentence,
  type RelationMeta,
} from "./relationModel";
import { relationsFromExtra } from "./states";
import { resolveNote } from "./ways";

interface Row {
  key: string;
  kindId: string;
  meta: RelationMeta;
  direction: "out" | "in";
  otherId: string | null;
  title: string;
  rawKind: string;
  inferred: boolean;
  untyped: boolean;
}

interface Group {
  id: string;
  meta: RelationMeta;
  rows: Row[];
}

export function ConnectionsPanel({
  note,
  extra,
}: {
  note: NoteSummary;
  extra?: Record<string, unknown>;
}) {
  const app = useApp();
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const relations = useMemo(() => relationsFromExtra(extra), [extra]);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const seen = new Set<string>();
    const push = (r: Row) => {
      const dedupe = `${r.inferred ? "s" : "r"}|${r.kindId}|${r.direction}|${r.otherId ?? r.title.toLowerCase()}`;
      if (seen.has(dedupe)) return;
      seen.add(dedupe);
      out.push(r);
    };

    // 1. Written relations (frontmatter): outgoing, verbatim.
    for (const rel of relations) {
      const resolved = resolveNote(rel.target, app.notes);
      const meta = displayMeta(rel.kind);
      push({
        key: `out:${meta.id}:${resolved?.id ?? rel.target}`,
        kindId: meta.id,
        meta,
        direction: "out",
        otherId: resolved?.id ?? null,
        title: resolved?.title ?? rel.target,
        rawKind: rel.kind,
        inferred: false,
        untyped: meta.id === NEUTRAL_RELATION.id,
      });
    }

    // A typed relation already answers for the plain link to the same note:
    // once the link is given a kind, its "relates to" row must not linger.
    const typedOut = new Set<string>();
    for (const rel of relations) {
      const meta = displayMeta(rel.kind);
      if (meta.id === NEUTRAL_RELATION.id) continue;
      const resolved = resolveNote(rel.target, app.notes);
      typedOut.add(resolved ? resolved.id : rel.target.trim().toLowerCase());
    }
    for (const e of app.graph?.edges ?? []) {
      if (e.from !== note.id || e.to === note.id) continue;
      if (isUntyped(e.kind) || isInferred(e.kind, e.origin)) continue;
      typedOut.add(e.to);
    }

    // 2. Graph edges: untyped links, incoming relations, inferred suggestions.
    for (const e of app.graph?.edges ?? []) {
      const outgoing = e.from === note.id && e.to !== note.id;
      const incoming = e.to === note.id && e.from !== note.id;
      if (!outgoing && !incoming) continue;
      const otherId = outgoing ? e.to : e.from;
      const other = app.notes.find((n) => n.id === otherId);
      if (!other) continue;
      const suggestion = isInferred(e.kind, e.origin);
      if (suggestion) {
        push({
          key: `s:${e.kind}:${otherId}`,
          kindId: "suggested",
          meta: NEUTRAL_RELATION,
          direction: outgoing ? "out" : "in",
          otherId,
          title: other.title,
          rawKind: e.kind,
          inferred: true,
          untyped: false,
        });
        continue;
      }
      if (isUntyped(e.kind)) {
        if (outgoing && (typedOut.has(otherId) || typedOut.has(other.title.trim().toLowerCase()))) continue;
        // A plain [[link]] reads as relates to — never a bare line.
        const meta = NEUTRAL_RELATION;
        push({
          key: `u:${meta.id}:${outgoing ? "out" : "in"}:${otherId}`,
          kindId: meta.id,
          meta,
          direction: outgoing ? "out" : "in",
          otherId,
          title: other.title,
          rawKind: e.kind,
          inferred: false,
          untyped: true,
        });
        continue;
      }
      const meta = displayMeta(e.kind);
      push({
        key: `${outgoing ? "out" : "in"}:${meta.id}:${otherId}`,
        kindId: meta.id,
        meta,
        direction: outgoing ? "out" : "in",
        otherId,
        title: other.title,
        rawKind: e.kind,
        inferred: false,
        untyped: false,
      });
    }
    return out;
  }, [app.graph, app.notes, note.id, relations]);

  const groups = useMemo<Group[]>(() => {
    const map = new Map<string, Group>();
    for (const r of rows) {
      const id = r.inferred ? "suggested" : r.kindId;
      let g = map.get(id);
      if (!g) {
        g = { id, meta: r.inferred ? { ...NEUTRAL_RELATION, verb: "suggested", inverse: "suggested by" } : r.meta, rows: [] };
        map.set(id, g);
      }
      g.rows.push(r);
    }
    for (const g of map.values()) {
      g.rows.sort(
        (a, b) =>
          Number(a.inferred) - Number(b.inferred) ||
          (a.direction === b.direction ? 0 : a.direction === "out" ? -1 : 1) ||
          a.title.localeCompare(b.title),
      );
    }
    return [...map.values()].sort((a, b) => {
      if (a.id === "suggested") return 1;
      if (b.id === "suggested") return -1;
      return paletteOrder(a.id) - paletteOrder(b.id) || b.rows.length - a.rows.length || a.id.localeCompare(b.id);
    });
  }, [rows]);

  const saveOutgoing = useCallback(
    async (next: RelationInput[]) => {
      setBusy(true);
      setError(null);
      try {
        const updated = await app.backend.setNoteRelations(note.id, next);
        app.upsertNote(updated);
        void app.refreshGraph();
        return true;
      } catch (e) {
        setError(String(e instanceof Error ? e.message : e).replace(/^invalid argument: /, ""));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [app, note.id],
  );

  const applyKind = useCallback(
    async (row: Row, meta: RelationMeta) => {
      setEditing(null);
      if (busy) return;
      if (row.inferred) {
        // Confirm a suggestion into a typed relation from this note.
        const next = [...relations, { kind: meta.id, target: row.title }];
        if (await saveOutgoing(next)) app.toast(`${meta.verb} ${row.title}`, "ok");
        return;
      }
      if (row.direction === "out") {
        const rest = relations.filter((r) => {
          const res = resolveNote(r.target, app.notes);
          const key = res ? res.id : r.target;
          return key !== (row.otherId ?? row.title);
        });
        const next = [...rest, { kind: meta.id, target: row.title }];
        if (await saveOutgoing(next)) app.toast(`${meta.verb} ${row.title}`, "ok");
        return;
      }
      // Incoming: the relation lives in the other note — rewrite it there.
      if (!row.otherId) return;
      setBusy(true);
      setError(null);
      try {
        const read = await app.backend.readNote(row.otherId);
        const existing = relationsFromExtra(read.note.extra);
        const rest = existing.filter((r) => {
          const res = resolveNote(r.target, app.notes);
          const key = res ? res.id : r.target.trim().toLowerCase();
          return key !== note.id && key !== note.title.trim().toLowerCase();
        });
        const next = [...rest, { kind: meta.id, target: note.title }];
        await app.backend.setNoteRelations(row.otherId, next);
        void app.refreshGraph();
        app.toast(`${meta.verb} ${row.title}`, "ok");
      } catch (e) {
        setError(String(e instanceof Error ? e.message : e).replace(/^invalid argument: /, ""));
      } finally {
        setBusy(false);
      }
    },
    [app, busy, note.id, note.title, relations, saveOutgoing],
  );

  const total = rows.length;

  return (
    <div className="rail-section conn-panel" data-testid="connections-panel">
      <h4>
        Connections {total > 0 && <span className="rel-rail-total">{total}</span>}
      </h4>
      {total === 0 && <div className="rail-empty">Nothing connects here yet — link a note with [[ or relate one.</div>}
      {error && <div className="rel-error">{error}</div>}
      {groups.map((g) => (
        <div className="conn-group" key={g.id} data-kind={g.id} data-testid="conn-group">
          <div className="conn-group-head" style={{ ["--c" as string]: g.meta.hue }}>
            <span className="conn-glyph" aria-hidden="true">
              {g.meta.glyph}
            </span>
            <b>{g.meta.verb}</b>
            <em>{g.rows.length}</em>
          </div>
          {g.rows.map((r) => {
            const sentence = relationSentence(r.meta, note.title, r.title, r.direction === "in");
            const editingRow = editing === r.key;
            return (
              <div
                key={r.key}
                className={`conn-row${r.inferred ? " inferred" : ""}${r.untyped ? " untyped" : ""}`}
                data-kind={r.kindId}
                data-direction={r.direction}
                data-inferred={r.inferred ? "true" : undefined}
                data-testid="conn-row"
                data-sentence={sentence}
              >
                <Chip
                  className="conn-kind"
                  glyph={r.meta.glyph}
                  style={{ ["--hue" as string]: r.meta.hue }}
                  data-testid="conn-kind"
                  aria-label={`Change type of ${r.title}`}
                  title="Change this connection's type"
                  onClick={() => setEditing((k) => (k === r.key ? null : r.key))}
                />
                <button
                  type="button"
                  className="conn-main"
                  data-testid="conn-open"
                  onClick={() => (r.otherId ? app.openNote(r.otherId) : void app.newNote({ title: r.title }))}
                  title={sentence}
                >
                  <span className="conn-verb" style={{ ["--c" as string]: r.meta.hue }}>
                    {r.direction === "in" ? r.meta.inverse : r.meta.verb}
                  </span>
                  <span className="conn-title">{r.title}</span>
                </button>
                {r.inferred && (
                  <Chip
                    className="conn-confirm"
                    hue="accent"
                    glyph="✓"
                    inferred
                    data-testid="conn-confirm"
                    onClick={() => setEditing(r.key)}
                    title="Confirm this suggestion as a typed relation"
                  >
                    Confirm
                  </Chip>
                )}
                <span className="conn-sentence" aria-live="off">
                  {sentence}
                </span>
                {editingRow && (
                  <div className="conn-picker">
                    <RelationKindPicker
                      suggested={r.kindId === "suggested" ? "" : r.kindId}
                      current={r.kindId === "suggested" ? undefined : r.kindId}
                      autoFocus
                      testId="conn-kind-picker"
                      onPick={(m) => void applyKind(r, m)}
                      onClose={() => setEditing(null)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {busy ? (
        <span className="sr-only" role="status">
          Saving connection…
        </span>
      ) : null}
      {total > 0 && (
        <div className="conn-foot">
          <Icon name="link" size={12} />
          <span>Tap a glyph to change a connection's type.</span>
        </div>
      )}
    </div>
  );
}
