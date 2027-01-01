import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../lib/icons";
import { normalizeTag } from "../lib/tags";
import { useApp } from "../state/store";
import type { TagCount } from "../lib/types";
import "../styles/tags.css";

export function TagsPanel({ filter }: { filter: string }) {
  const app = useApp();
  const [counts, setCounts] = useState<TagCount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ tag: string; value: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const renameRef = useRef<HTMLInputElement | null>(null);
  const renameTagName = renaming?.tag ?? null;

  const load = useCallback(async () => {
    try {
      const next = await app.backend.tagCounts();
      setCounts(next);
      setError(null);
    } catch (e) {
      setError(String(e));
      setCounts((cur) => cur ?? []);
    }
  }, [app.backend]);

  useEffect(() => {
    void load();
  }, [load, app.notes, app.indexedAt]);

  useEffect(() => {
    const onTags = () => {
      void load();
    };
    window.addEventListener("aswattha:tags-changed", onTags);
    return () => window.removeEventListener("aswattha:tags-changed", onTags);
  }, [load]);

  useEffect(() => {
    if (!renameTagName) return;
    const id = requestAnimationFrame(() => {
      renameRef.current?.focus();
      renameRef.current?.select();
    });
    return () => cancelAnimationFrame(id);
  }, [renameTagName]);

  const list = useMemo(() => {
    const q = filter.trim().replace(/^#/, "").toLowerCase();
    const all = counts ?? [];
    return q ? all.filter((c) => c.tag.toLowerCase().includes(q)) : all;
  }, [counts, filter]);

  const filterGraph = (tag: string) => {
    app.openSurface("explore");
    window.dispatchEvent(new CustomEvent("aswattha:graph-filter", { detail: { tag } }));
  };

  const commitRename = async () => {
    if (!renaming) return;
    const from = renaming.tag;
    const to = normalizeTag(renaming.value);
    if (!to) {
      app.toast("A tag needs at least one letter or number", "error");
      return;
    }
    if (to === from) {
      setRenaming(null);
      return;
    }
    setBusy(true);
    try {
      const res = await app.backend.renameTag(from, to);
      setRenaming(null);
      await app.refreshAll();
      await load();
      window.dispatchEvent(new CustomEvent("aswattha:tags-changed", { detail: {} }));
      app.toast(
        `Renamed #${from} → #${to} · ${res.notes_changed} ${res.notes_changed === 1 ? "stream" : "streams"}`,
        "ok",
        {
          label: "Undo",
          run: () => {
            void (async () => {
              try {
                await app.backend.renameTag(to, from);
                await app.refreshAll();
                await load();
                window.dispatchEvent(new CustomEvent("aswattha:tags-changed", { detail: {} }));
              } catch (e) {
                app.toast(`Could not undo rename: ${String(e)}`, "error");
              }
            })();
          },
        },
      );
    } catch (e) {
      app.toast(`Could not rename #${from}: ${String(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async (tag: string) => {
    setBusy(true);
    try {
      const res = await app.backend.deleteTag(tag);
      setConfirmDelete(null);
      await app.refreshAll();
      await load();
      window.dispatchEvent(new CustomEvent("aswattha:tags-changed", { detail: {} }));
      app.toast(`Deleted #${tag} · ${res.notes_changed} ${res.notes_changed === 1 ? "stream" : "streams"}`, "ok");
    } catch (e) {
      app.toast(`Could not delete #${tag}: ${String(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tags-panel" data-testid="tags-panel">
      {error && <div className="sb-empty">Could not load tags: {error}</div>}
      {!error && counts === null && <div className="sb-empty">Loading tags…</div>}
      {!error && counts !== null && list.length === 0 && (
        <div className="sb-empty">
          {counts.length === 0
            ? "No tags yet. Add one with + Tag on a stream, or type #tag in its text."
            : `No tags match “${filter.trim()}”.`}
        </div>
      )}
      {list.map((c) => (
        <div
          key={c.tag}
          className={`tag-row ${confirmDelete === c.tag ? "confirming" : ""}`}
          data-testid={`tag-row-${c.tag}`}
        >
          {renaming?.tag === c.tag ? (
            <form
              className="tag-row-rename"
              onSubmit={(e) => {
                e.preventDefault();
                void commitRename();
              }}
            >
              <span className="tag-hash">#</span>
              <input
                ref={renameRef}
                data-testid="tag-row-rename-input"
                value={renaming.value}
                disabled={busy}
                spellCheck={false}
                aria-label={`Rename tag ${c.tag}`}
                onChange={(e) => setRenaming({ tag: c.tag, value: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setRenaming(null);
                  }
                }}
              />
              <button
                type="submit"
                className="tag-row-act ok"
                title="Rename (Enter)"
                aria-label="Save tag name"
                data-testid="tag-row-rename-save"
                disabled={busy}
              >
                <Icon name="check" size={12} />
              </button>
              <button
                type="button"
                className="tag-row-act"
                title="Cancel (Esc)"
                aria-label="Cancel rename"
                onClick={() => setRenaming(null)}
              >
                <Icon name="close" size={12} />
              </button>
            </form>
          ) : confirmDelete === c.tag ? (
            <div className="tag-row-confirm" data-testid="tag-delete-confirm">
              <span>
                Delete <b>#{c.tag}</b> from {c.count} {c.count === 1 ? "stream" : "streams"}?
              </span>
              <button
                type="button"
                className="tag-row-act danger"
                data-testid="tag-delete-yes"
                disabled={busy}
                onClick={() => void doDelete(c.tag)}
              >
                Delete
              </button>
              <button
                type="button"
                className="tag-row-act"
                data-testid="tag-delete-no"
                onClick={() => setConfirmDelete(null)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="tag-row-main"
                data-testid={`tag-filter-${c.tag}`}
                title={`Filter the Canopy by #${c.tag}`}
                onClick={() => filterGraph(c.tag)}
              >
                <span className="tag-hash">#</span>
                <span className="tag-name">{c.tag}</span>
                <span className="tag-count" data-testid={`tag-count-${c.tag}`}>
                  {c.count}
                </span>
              </button>
              <span className="tag-row-acts">
                <button
                  type="button"
                  className="tag-row-act"
                  data-testid={`tag-rename-btn-${c.tag}`}
                  title="Rename tag"
                  aria-label={`Rename tag ${c.tag}`}
                  onClick={() => {
                    setConfirmDelete(null);
                    setRenaming({ tag: c.tag, value: c.tag });
                  }}
                >
                  <Icon name="pencil" size={12} />
                </button>
                <button
                  type="button"
                  className="tag-row-act danger"
                  data-testid={`tag-delete-btn-${c.tag}`}
                  title="Delete tag"
                  aria-label={`Delete tag ${c.tag}`}
                  onClick={() => {
                    setRenaming(null);
                    setConfirmDelete(c.tag);
                  }}
                >
                  <Icon name="trash" size={12} />
                </button>
              </span>
            </>
          )}
        </div>
      ))}
      {list.length > 0 && (
        <div className="tags-foot">Click a tag to filter the Canopy · frontmatter and inline #tags</div>
      )}
    </div>
  );
}
