import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../lib/icons";
import { mergeNoteTags, normalizeTag, normalizeTags, rewriteTagInText, suggestTags } from "../lib/tags";
import { useApp } from "../state/store";
import type { NoteSummary, TagCount } from "../lib/types";
import "../styles/tags.css";

export interface NoteTagsProps {
  noteId: string;
  /** Frontmatter tags (explicit). */
  tags: string[];
  /** Inline #hashtags derived from the note text. */
  inlineTags: string[];
  markdown: string;
  onTagsSaved: (summary: NoteSummary) => void;
  onReload: () => Promise<void> | void;
  onFlush?: () => Promise<unknown> | void;
  onRewriteBody: (nextMarkdown: string) => Promise<boolean>;
}

interface ChipMenu {
  tag: string;
  derived: boolean;
  left: number;
  top: number;
}

export function NoteTags({
  noteId,
  tags,
  inlineTags,
  markdown,
  onTagsSaved,
  onReload,
  onFlush,
  onRewriteBody,
}: NoteTagsProps) {
  const app = useApp();
  const [optimistic, setOptimistic] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [vaultTags, setVaultTags] = useState<TagCount[]>([]);
  const [menu, setMenu] = useState<ChipMenu | null>(null);
  const [renaming, setRenaming] = useState<{ tag: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [gemBusy, setGemBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const commitRef = useRef<(next: string[], opts?: { success?: string; previous?: string[]; undo?: boolean }) => Promise<boolean>>(async () => false);

  const tagsKey = tags.join("\u0000");
  useEffect(() => {
    setOptimistic(null);
  }, [tagsKey]);

  useEffect(() => {
    setOptimistic(null);
    setAdding(false);
    setQuery("");
    setActiveIndex(-1);
    setMenu(null);
    setRenaming(null);
  }, [noteId]);

  const loadVaultTags = useCallback(async () => {
    try {
      setVaultTags(await app.backend.tagCounts());
    } catch {
      /* autocomplete degrades to creating tags */
    }
  }, [app.backend]);

  useEffect(() => {
    if (adding) void loadVaultTags();
  }, [adding, loadVaultTags]);

  useEffect(() => {
    const onTags = () => {
      void loadVaultTags();
    };
    window.addEventListener("aswattha:tags-changed", onTags);
    return () => window.removeEventListener("aswattha:tags-changed", onTags);
  }, [loadVaultTags]);

  useEffect(() => {
    if (adding) requestAnimationFrame(() => inputRef.current?.focus());
  }, [adding]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest(".tag-menu") || target?.closest(".tag")) return;
      setMenu(null);
      setRenaming(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setMenu(null);
        setRenaming(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  useEffect(() => {
    if (!adding) return;
    const onDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest(".tag-picker") || target?.closest(".tag-add")) return;
      setAdding(false);
      setQuery("");
      setActiveIndex(-1);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [adding]);

  const explicit = useMemo(() => mergeNoteTags(optimistic ?? tags, []).explicit, [optimistic, tags]);
  const explicitSet = useMemo(() => new Set(explicit), [explicit]);
  const derived = useMemo(
    () => normalizeTags(inlineTags).filter((t) => !explicitSet.has(t)),
    [inlineTags, explicitSet],
  );

  const suggestions = useMemo(
    () => suggestTags(query, vaultTags, explicitSet, 8),
    [query, vaultTags, explicitSet],
  );
  const qNorm = normalizeTag(query);
  const showCreate = !!qNorm && !explicitSet.has(qNorm) && !vaultTags.some((t) => t.tag === qNorm);
  const rowCount = suggestions.length + (showCreate ? 1 : 0);

  const commitTags = useCallback(
    async (
      nextRaw: string[],
      opts: { success?: string; previous?: string[]; undo?: boolean } = {},
    ): Promise<boolean> => {
      const next = normalizeTags(nextRaw);
      const prev = explicit;
      setOptimistic(next);
      setBusy(true);
      try {
        const summary = await app.backend.setNoteTags(noteId, next);
        app.upsertNote(summary);
        onTagsSaved(summary);
        setOptimistic(null);
        void app.refreshGraph();
        void app.refreshHome();
        window.dispatchEvent(new CustomEvent("aswattha:tags-changed", { detail: { noteId } }));
        if (opts.success) {
          const previous = opts.previous ?? prev;
          app.toast(
            opts.success,
            "ok",
            opts.undo === false
              ? undefined
              : {
                  label: "Undo",
                  run: () => {
                    void commitRef.current(previous, { success: "Tags restored", undo: false });
                  },
                },
          );
        }
        return true;
      } catch (e) {
        setOptimistic(null);
        app.toast(`Could not update tags: ${String(e)}`, "error");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [app, explicit, noteId, onTagsSaved],
  );
  commitRef.current = commitTags;

  const addTag = useCallback(
    async (raw: string) => {
      const tag = normalizeTag(raw);
      if (!tag) return;
      setAdding(false);
      setQuery("");
      setActiveIndex(-1);
      if (explicitSet.has(tag)) return;
      await commitTags([...explicit, tag], { success: `Added #${tag}`, previous: explicit });
    },
    [commitTags, explicit, explicitSet],
  );

  const addSuggestedTags = useCallback(
    async (raw: string[]) => {
      const next = normalizeTags([...explicit, ...raw]);
      const fresh = next.filter((t) => !explicitSet.has(t));
      if (fresh.length === 0) return;
      setAdding(false);
      await commitTags(next, { success: `Added ${fresh.map((t) => `#${t}`).join(" ")}`, previous: explicit });
    },
    [commitTags, explicit, explicitSet],
  );

  const askGemini = useCallback(async () => {
    const fn = app.backend.geminiSuggestTags;
    if (!fn) {
      app.toast("Gemini is only available in the desktop app", "error");
      return;
    }
    setGemBusy(true);
    try {
      await onFlush?.();
      const res = await fn(noteId);
      await addSuggestedTags(res.tags);
      app.toast(
        res.source === "cache"
          ? `Gemini (cached) · ${res.tags.map((t) => `#${t}`).join(" ")}`
          : `Gemini read this stream · ${res.tags.map((t) => `#${t}`).join(" ")}`,
        "ok",
      );
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setGemBusy(false);
    }
  }, [app, noteId, onFlush, addSuggestedTags]);

  const removeExplicit = useCallback(
    async (tag: string) => {
      await commitTags(
        explicit.filter((t) => t !== tag),
        { success: `Removed #${tag}`, previous: explicit },
      );
    },
    [commitTags, explicit],
  );

  const removeInline = useCallback(
    async (tag: string) => {
      const next = rewriteTagInText(markdown, tag, null);
      if (next === markdown) return;
      const ok = await onRewriteBody(next);
      if (ok) app.toast(`Removed #${tag} from the text`, "ok");
      else app.toast(`Could not remove #${tag}`, "error");
    },
    [app, markdown, onRewriteBody],
  );

  const renameTag = useCallback(
    async (from: string, toRaw: string): Promise<boolean> => {
      const to = normalizeTag(toRaw);
      if (!to) {
        app.toast("A tag needs at least one letter or number", "error");
        return false;
      }
      if (to === normalizeTag(from)) return false;
      setBusy(true);
      try {
        await onFlush?.();
        const res = await app.backend.renameTag(from, to);
        await onReload();
        await app.refreshAll();
        window.dispatchEvent(new CustomEvent("aswattha:tags-changed", { detail: {} }));
        void loadVaultTags();
        app.toast(
          `Renamed #${from} → #${to} · ${res.notes_changed} ${res.notes_changed === 1 ? "stream" : "streams"}`,
          "ok",
          {
            label: "Undo",
            run: () => {
              void (async () => {
                try {
                  await app.backend.renameTag(to, from);
                  await onReload();
                  await app.refreshAll();
                  window.dispatchEvent(new CustomEvent("aswattha:tags-changed", { detail: {} }));
                } catch (e) {
                  app.toast(`Could not undo rename: ${String(e)}`, "error");
                }
              })();
            },
          },
        );
        return true;
      } catch (e) {
        app.toast(`Could not rename tag: ${String(e)}`, "error");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [app, loadVaultTags, onFlush, onReload],
  );

  const openChipMenu = (e: React.MouseEvent<HTMLElement>, tag: string, isDerived: boolean) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    const width = 238;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const top = Math.min(r.bottom + 6, window.innerHeight - 196);
    setRenaming(null);
    setAdding(false);
    setMenu((cur) => (cur && cur.tag === tag && cur.derived === isDerived ? null : { tag, derived: isDerived, left, top }));
  };

  const filterGraph = (tag: string) => {
    setMenu(null);
    setRenaming(null);
    app.openSurface("explore");
    window.dispatchEvent(new CustomEvent("aswattha:graph-filter", { detail: { tag } }));
  };

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setAdding(false);
      setQuery("");
      setActiveIndex(-1);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (rowCount > 0) setActiveIndex((i) => (i + 1) % rowCount);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (rowCount > 0) setActiveIndex((i) => (i <= 0 ? rowCount - 1 : i - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (activeIndex >= 0 && activeIndex < suggestions.length) {
        void addTag(suggestions[activeIndex].tag);
      } else if (activeIndex === suggestions.length && showCreate && qNorm) {
        void addTag(qNorm);
      } else if (qNorm) {
        void addTag(qNorm);
      }
    }
  };

  return (
    <span className="note-tags" data-testid="note-tags">
      {explicit.map((tag) => (
        <span className={`tag tag-editable ${menu?.tag === tag && !menu.derived ? "open" : ""}`} key={tag} data-testid={`tag-chip-${tag}`}>
          <button
            type="button"
            className="tag-btn"
            onClick={(e) => openChipMenu(e, tag, false)}
            title={`#${tag} — click for actions`}
            aria-haspopup="menu"
            aria-expanded={menu?.tag === tag && !menu.derived}
          >
            #{tag}
          </button>
          <button
            type="button"
            className="tag-x"
            data-testid={`tag-remove-${tag}`}
            aria-label={`Remove tag ${tag}`}
            title={`Remove #${tag}`}
            onClick={(e) => {
              e.stopPropagation();
              setMenu(null);
              void removeExplicit(tag);
            }}
          >
            ×
          </button>
        </span>
      ))}
      {derived.map((tag) => (
        <span
          className={`tag tag-derived ${menu?.tag === tag && menu.derived ? "open" : ""}`}
          key={`inline:${tag}`}
          data-testid={`tag-chip-inline-${tag}`}
          title={`#${tag} comes from the stream text — type #${tag} in the body, edit the text to remove it`}
        >
          <button
            type="button"
            className="tag-btn"
            onClick={(e) => openChipMenu(e, tag, true)}
            aria-haspopup="menu"
            aria-expanded={menu?.tag === tag && menu.derived}
          >
            #{tag}
          </button>
          <button
            type="button"
            className="tag-x"
            data-testid={`tag-remove-inline-${tag}`}
            aria-label={`Remove inline tag ${tag} from the text`}
            title={`Remove #${tag} from the text`}
            onClick={(e) => {
              e.stopPropagation();
              setMenu(null);
              void removeInline(tag);
            }}
          >
            ×
          </button>
        </span>
      ))}
      {derived.length > 0 && (
        <span
          className="tag-derived-hint"
          data-testid="tag-inline-hint"
          title="Inline #hashtags in the stream body count as tags — edit the text to remove them"
        >
          from the text
        </span>
      )}
      {adding ? (
        <span className="tag-picker">
          <input
            ref={inputRef}
            className="tag-input"
            data-testid="tag-input"
            type="text"
            autoFocus
            value={query}
            placeholder="Add a tag…"
            autoComplete="off"
            spellCheck={false}
            aria-label="Add a tag"
            role="combobox"
            aria-expanded="true"
            aria-controls="tag-suggest-list"
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(-1);
            }}
            onKeyDown={onInputKey}
          />
          <div className="tag-suggest" id="tag-suggest-list" role="listbox" data-testid="tag-suggest">
            {suggestions.map((s, i) => (
              <button
                type="button"
                key={s.tag}
                role="option"
                aria-selected={activeIndex === i}
                className={`tag-suggest-row ${activeIndex === i ? "on" : ""}`}
                data-testid={`tag-suggest-${s.tag}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActiveIndex(i)}
                onClick={() => void addTag(s.tag)}
              >
                <span className="tsr-tag">#{s.tag}</span>
                <span className="tsr-count">{s.count}</span>
              </button>
            ))}
            {showCreate && qNorm && (
              <button
                type="button"
                role="option"
                aria-selected={activeIndex === suggestions.length}
                className={`tag-suggest-row create ${activeIndex === suggestions.length ? "on" : ""}`}
                data-testid="tag-create"
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActiveIndex(suggestions.length)}
                onClick={() => void addTag(qNorm)}
              >
                <Icon name="plus" size={11} />
                <span>
                  Create tag <b>#{qNorm}</b>
                </span>
              </button>
            )}
            {rowCount === 0 && (
              <div className="tag-suggest-empty">
                {query.trim() ? "Type a tag name" : "Type to find or create a tag"}
              </div>
            )}
          </div>
        </span>
      ) : (
        <button
          type="button"
          className="tag-add"
          data-testid="tag-add-btn"
          onClick={() => {
            setMenu(null);
            setRenaming(null);
            setQuery("");
            setActiveIndex(-1);
            setAdding(true);
          }}
          title="Add a tag"
        >
          <Icon name="plus" size={11} />
          Tag
        </button>
      )}
      <button
        type="button"
        className="tag-add tag-gem"
        data-testid="tag-ask-gemini"
        disabled={gemBusy}
        onClick={() => void askGemini()}
        title="Ask Gemini for tags — sends this stream’s title and first 4,000 characters to Google with your key"
      >
        <Icon name="spark" size={11} />
        {gemBusy ? "Asking…" : "Ask Gemini"}
      </button>

      {menu &&
        createPortal(
          <div
            className="tag-menu"
            data-testid="tag-menu"
            role="menu"
            style={{ left: menu.left, top: menu.top }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="tag-menu-head">
              <span>#{menu.tag}</span>
              {menu.derived && <em>from the text</em>}
            </div>
            {renaming ? (
              <form
                className="tag-menu-rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  const next = renaming.value;
                  void renameTag(renaming.tag, next).then((ok) => {
                    if (ok) {
                      setRenaming(null);
                      setMenu(null);
                    }
                  });
                }}
              >
                <input
                  data-testid="tag-rename-input"
                  value={renaming.value}
                  autoFocus
                  spellCheck={false}
                  aria-label="New tag name"
                  onChange={(e) => setRenaming({ tag: renaming.tag, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setRenaming(null);
                    }
                  }}
                />
                <button type="submit" className="pill-ink" data-testid="tag-rename-submit" disabled={busy}>
                  Rename
                </button>
              </form>
            ) : (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="tag-menu-item"
                  data-testid="tag-menu-remove"
                  onClick={() => {
                    const m = menu;
                    setMenu(null);
                    if (m.derived) void removeInline(m.tag);
                    else void removeExplicit(m.tag);
                  }}
                >
                  <Icon name="close" size={11} />
                  {menu.derived ? "Remove from text" : "Remove"}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tag-menu-item"
                  data-testid="tag-menu-filter"
                  onClick={() => filterGraph(menu.tag)}
                >
                  <Icon name="filter" size={11} />
                  Filter graph by this tag
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tag-menu-item"
                  data-testid="tag-menu-rename"
                  onClick={() => setRenaming({ tag: menu.tag, value: menu.tag })}
                >
                  <Icon name="pencil" size={11} />
                  Rename tag…
                </button>
              </>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
}
