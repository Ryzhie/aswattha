// W108 — Input · Essays: the Substack publications, Medium authors and tags,
// and RSS feeds the person follows, their recent essays as a feed, and one
// essay's reader — the text on a paper page, what they want from it, a
// selection quoted into a stream with the author + title as its locator, and
// a "build on this" synthesis of their own.
//
// The feed is the second source of the Input module (modules/InputSurface.tsx
// renders <Essays />). An essay opens as its own tab (kind "essay", essayId)
// so a quote's locator chip can land back on it.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../lib/icons";
import { openExternal } from "../lib/openExternal";
import { useApp } from "../state/store";
import { useW12Optional } from "../sync/SyncProvider";
import { Button, EmptyState, PageHead } from "../ui";
import { ReaderShell } from "../components/reader/ReaderShell";
import { HighlightToolbar } from "../components/reader/HighlightToolbar";
import type { EssayContent, EssayEntry, EssaysState, EssaySubscription } from "../lib/types";
import { InputSourceTabs } from "../modules/inputSource";
import { fmtDate, type SortOrder } from "./YouTube";
import "../styles/essays.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ----- pure helpers (shared with the tests) --------------------------------

export interface EssayFilter {
  query: string;
  subscriptionId: string | null;
  sort: SortOrder;
}

function essayStamp(e: EssayEntry): number {
  if (e.published_ts != null) return e.published_ts;
  if (e.published) {
    const t = Date.parse(`${e.published}T00:00:00Z`);
    if (!Number.isNaN(t)) return Math.floor(t / 1000);
  }
  return Number.NEGATIVE_INFINITY;
}

/** Search title, author, source and summary; filter by source; sort by date. */
export function filterEssays(entries: EssayEntry[], f: EssayFilter): EssayEntry[] {
  const q = f.query.trim().toLowerCase();
  const out = entries.filter((e) => {
    if (f.subscriptionId && e.subscription_id !== f.subscriptionId) return false;
    if (!q) return true;
    return (
      e.title.toLowerCase().includes(q) ||
      e.author.toLowerCase().includes(q) ||
      e.source_name.toLowerCase().includes(q) ||
      e.summary.toLowerCase().includes(q)
    );
  });
  const dir = f.sort === "old" ? 1 : -1;
  return out.slice().sort((a, b) => {
    const sa = essayStamp(a);
    const sb = essayStamp(b);
    if (sa === sb) return a.title.localeCompare(b.title);
    if (!Number.isFinite(sa)) return 1;
    if (!Number.isFinite(sb)) return -1;
    return (sa - sb) * dir;
  });
}

export function essayByline(e: Pick<EssayEntry, "author" | "source_name" | "published">): string {
  const bits: string[] = [];
  if (e.author.trim()) bits.push(e.author.trim());
  if (e.source_name.trim() && e.source_name.trim() !== e.author.trim()) bits.push(e.source_name.trim());
  if (e.published) bits.push(fmtDate(e.published));
  return bits.join(" · ");
}

function errLine(sub: EssaySubscription): string | null {
  return sub.last_error ? `Last refresh failed — ${sub.last_error}` : null;
}

// ----- shared load ---------------------------------------------------------

function useEssaysState() {
  const app = useApp();
  const [state, setState] = useState<EssaysState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    app.backend
      .essaysState()
      .then((s) => {
        if (alive) setState(s);
      })
      .catch((e) => {
        if (alive) setError(errText(e));
      });
    return () => {
      alive = false;
    };
  }, [app.backend]);
  return { state, setState, error };
}

function replaceEntry(state: EssaysState | null, next: EssayEntry): EssaysState | null {
  if (!state) return state;
  return { ...state, entries: state.entries.map((e) => (e.id === next.id ? next : e)) };
}

/** The Input module's Essays source: the feed, or one essay's reader. */
export function Essays({ essayId }: { essayId?: string }) {
  if (essayId) return <EssayReader essayId={essayId} />;
  return <EssayFeed />;
}

// ----- the feed ------------------------------------------------------------

function EssayFeed() {
  const app = useApp();
  const w12 = useW12Optional();
  const { state, setState, error } = useEssaysState();
  const [query, setQuery] = useState("");
  const [subscriptionId, setSubscriptionId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortOrder>("new");
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [addInput, setAddInput] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const subscriptions = state?.subscriptions ?? [];
  const entries = state?.entries ?? [];
  const shown = useMemo(
    () => filterEssays(entries, { query, subscriptionId, sort }),
    [entries, query, subscriptionId, sort],
  );
  const unread = entries.filter((e) => !e.read).length;
  const failed = subscriptions.filter((s) => s.last_error);

  useEffect(() => {
    if (subscriptionId && !subscriptions.some((s) => s.id === subscriptionId)) setSubscriptionId(null);
  }, [subscriptions, subscriptionId]);

  const openEssay = useCallback((e: EssayEntry) => app.openEssay(e.id, { title: e.title }), [app]);

  const refresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    setNotice(null);
    try {
      const res = await app.backend.essaysRefresh(null);
      setState(res.state);
      const added = res.results.reduce((n, r) => n + r.added, 0);
      const failures = res.results.filter((r) => r.error);
      if (failures.length === 0) {
        app.toast(
          added === 0
            ? `Checked ${res.results.length} source${res.results.length === 1 ? "" : "s"} — nothing new`
            : `${added} new essay${added === 1 ? "" : "s"} added`,
          "ok",
        );
      } else if (failures.length === res.results.length) {
        setNotice(failures.map((f) => `${f.name}: ${f.error}`).join(" · "));
      } else {
        setNotice(
          `${failures.length} of ${res.results.length} sources could not be refreshed — ` +
            failures.map((f) => `${f.name}: ${f.error}`).join(" · "),
        );
      }
    } catch (e) {
      setNotice(errText(e));
    } finally {
      setRefreshing(false);
    }
  }, [app, refreshing, setState]);

  const refreshOne = useCallback(
    async (sub: EssaySubscription) => {
      try {
        const res = await app.backend.essaysRefresh(sub.id);
        setState(res.state);
        const r = res.results[0];
        if (r?.error) setNotice(`${r.name}: ${r.error}`);
        else {
          setNotice(null);
          if (r) app.toast(r.added ? `${r.added} new essay${r.added === 1 ? "" : "s"} from ${r.name}` : `${r.name} — nothing new`, "ok");
        }
      } catch (e) {
        setNotice(errText(e));
      }
    },
    [app, setState],
  );

  const addSubscription = useCallback(async () => {
    const raw = addInput.trim();
    if (!raw || adding) return;
    setAdding(true);
    setAddError(null);
    try {
      const next = await app.backend.essaysAddSubscription(raw);
      setState(next);
      setAddInput("");
      const added = next.subscriptions[next.subscriptions.length - 1];
      app.toast(added ? `Added ${added.name}` : "Source added", "ok");
    } catch (e) {
      setAddError(errText(e));
    } finally {
      setAdding(false);
    }
  }, [addInput, adding, app, setState]);

  const toggleRead = useCallback(
    async (e: EssayEntry) => {
      try {
        const next = await app.backend.essaysSetRead(e.id, !e.read);
        setState((prev) => replaceEntry(prev, next));
      } catch (err) {
        app.toast(errText(err), "error");
      }
    },
    [app, setState],
  );

  if (error) {
    return (
      <div className="es-screen" data-testid="essays-feed">
        <div className="es-wrap">
          <PageHead eyebrow="Input" title={<InputSourceTabs fallback="Essays" />} />
          <p className="es-note bad" role="alert">
            {error}
          </p>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="es-screen" data-testid="essays-feed" aria-busy="true">
        <div className="es-wrap">
          <PageHead eyebrow="Input" title={<InputSourceTabs fallback="Essays" />} />
          <div className="es-skel" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="es-skel-row" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="es-screen" data-testid="essays-feed">
      <div className="es-wrap">
        <PageHead
          eyebrow={<span className="t-eyebrow">Input</span>}
          title={<InputSourceTabs fallback="Essays" />}
          sub={
            subscriptions.length === 0
              ? undefined
              : `${subscriptions.length} source${subscriptions.length === 1 ? "" : "s"} · ${entries.length} essay${entries.length === 1 ? "" : "s"} · ${unread} unread`
          }
          actions={
            <>
              {w12 && (
                <Button variant="ghost" size="sm" icon="file" onClick={() => w12.openSettings("modules")}>
                  Sources
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                icon="refresh"
                data-testid="es-refresh"
                disabled={refreshing || subscriptions.length === 0}
                onClick={() => void refresh()}
              >
                {refreshing ? "Refreshing…" : "Refresh"}
              </Button>
            </>
          }
        />

        {subscriptions.length === 0 ? (
          <div className="es-firstrun" data-testid="es-firstrun">
            <EmptyState
              icon="file"
              title="Add a publication or author you read"
              line="Paste a Substack or Medium link (or @handle), a tag, or any RSS address — its essays land here to read and quote."
              action={
                <SourceAddForm
                  value={addInput}
                  onChange={setAddInput}
                  busy={adding}
                  error={addError}
                  onSubmit={() => void addSubscription()}
                />
              }
            />
          </div>
        ) : (
          <>
            <div className="es-bar">
              <label className="es-search">
                <Icon name="search" size={14} />
                <input
                  type="search"
                  value={query}
                  spellCheck={false}
                  placeholder="Search essays, authors, sources"
                  aria-label="Search essays"
                  data-testid="es-search"
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <div className="es-sort" role="group" aria-label="Sort essays">
                <button
                  type="button"
                  className={`es-sortbtn${sort === "new" ? " on" : ""}`}
                  aria-pressed={sort === "new"}
                  onClick={() => setSort("new")}
                >
                  Newest
                </button>
                <button
                  type="button"
                  className={`es-sortbtn${sort === "old" ? " on" : ""}`}
                  aria-pressed={sort === "old"}
                  onClick={() => setSort("old")}
                >
                  Oldest
                </button>
              </div>
            </div>

            <div className="es-sources" role="group" aria-label="Filter by source" data-testid="es-sources">
              <button
                type="button"
                className={`es-chip${subscriptionId === null ? " on" : ""}`}
                aria-pressed={subscriptionId === null}
                onClick={() => setSubscriptionId(null)}
              >
                All
                <span className="es-chip-n">{entries.length}</span>
              </button>
              {subscriptions.map((s) => {
                const n = entries.filter((e) => e.subscription_id === s.id).length;
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={`es-chip${subscriptionId === s.id ? " on" : ""}${s.last_error ? " warn" : ""}`}
                    aria-pressed={subscriptionId === s.id}
                    title={errLine(s) ?? undefined}
                    onClick={() => setSubscriptionId(subscriptionId === s.id ? null : s.id)}
                  >
                    {s.name}
                    <span className="es-chip-n">{n}</span>
                  </button>
                );
              })}
            </div>

            {failed.length > 0 && (
              <div className="es-notice" data-testid="es-failures" role="status">
                {failed.map((s) => (
                  <div key={s.id} className="es-notice-row">
                    <span className="es-notice-text">
                      <b>{s.name}</b> could not be refreshed — {s.last_error}
                    </span>
                    <button type="button" className="es-notice-retry" onClick={() => void refreshOne(s)}>
                      Try again
                    </button>
                  </div>
                ))}
              </div>
            )}

            {notice && (
              <div className="es-notice" data-testid="es-notice" role="alert">
                <div className="es-notice-row">
                  <span className="es-notice-text">{notice}</span>
                  <button type="button" className="es-notice-retry" onClick={() => setNotice(null)}>
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {shown.length === 0 ? (
              <p className="es-empty-line">
                {query.trim() ? `No essay matches “${query.trim()}”.` : "No essays in this source yet."}
              </p>
            ) : (
              <ul className="es-list" data-testid="es-list">
                {shown.map((e) => (
                  <li key={e.id} className={`es-row${e.read ? " read" : ""}`} data-testid="es-row" data-essay-id={e.id}>
                    <button type="button" className="es-row-open" onClick={() => openEssay(e)}>
                      <span className="es-row-title">{e.title}</span>
                      <span className="es-row-meta">
                        {e.author && <span className="es-row-author">{e.author}</span>}
                        {e.source_name && e.source_name !== e.author && <span>{e.source_name}</span>}
                        <span>{fmtDate(e.published)}</span>
                      </span>
                      {e.intent && (
                        <span className="es-row-intent">
                          <Icon name="target" size={12} />
                          {e.intent}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="es-row-mark"
                      aria-pressed={e.read}
                      title={e.read ? "Mark as unread" : "Mark as read"}
                      aria-label={e.read ? "Mark as unread" : "Mark as read"}
                      onClick={() => void toggleRead(e)}
                    >
                      <Icon name={e.read ? "check" : "ring"} size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function SourceAddForm({
  value,
  onChange,
  busy,
  error,
  onSubmit,
}: {
  value: string;
  onChange: (v: string) => void;
  busy: boolean;
  error: string | null;
  onSubmit: () => void;
}) {
  return (
    <form
      className="es-addform"
      data-testid="es-addform"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <input
        type="text"
        className="es-input"
        value={value}
        spellCheck={false}
        autoComplete="off"
        placeholder="Substack or Medium link, @handle, tag: … or an RSS address"
        aria-label="Substack or Medium link, handle, tag or RSS address"
        data-testid="es-add-input"
        onChange={(e) => onChange(e.target.value)}
      />
      <Button type="submit" variant="primary" size="sm" disabled={busy || !value.trim()} data-testid="es-add-submit">
        {busy ? "Adding…" : "Add source"}
      </Button>
      {error && (
        <p className="es-add-error" role="alert" data-testid="es-add-error">
          {error}
        </p>
      )}
    </form>
  );
}

// ----- one essay's reader ---------------------------------------------------

interface PickedText {
  x: number;
  y: number;
  text: string;
}

function EssayReader({ essayId }: { essayId: string }) {
  const app = useApp();
  const { state, setState } = useEssaysState();
  const essay = state?.entries.find((e) => e.id === essayId) ?? null;
  const [content, setContent] = useState<EssayContent | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [intentDraft, setIntentDraft] = useState("");
  const [savingIntent, setSavingIntent] = useState(false);
  const [buildDraft, setBuildDraft] = useState("");
  const [savingBuild, setSavingBuild] = useState(false);
  const [picked, setPicked] = useState<PickedText | null>(null);
  const [percent, setPercent] = useState(0);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (essay) app.setTabTitle(`essay:${essay.id}`, essay.title);
  }, [app, essay?.id, essay?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setIntentDraft(essay?.intent ?? "");
    setBuildDraft(essay?.synthesis ?? "");
  }, [essay?.id, essay?.intent, essay?.synthesis]);

  // The full text: the feed's own copy when it carried one, else fetched once.
  useEffect(() => {
    let alive = true;
    setContent(null);
    setLoadError(null);
    setLoading(true);
    app.backend
      .essaysContent(essayId)
      .then((c) => {
        if (alive) setContent(c);
      })
      .catch((e) => {
        if (alive) setLoadError(errText(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [app.backend, essayId]);

  // Reading progress: the reader shell's stage is the scroll container.
  useEffect(() => {
    const host = pageRef.current?.closest(".rdr-stage-wrap") as HTMLElement | null;
    scrollRef.current = host;
    if (!host) return;
    const onScroll = () => {
      const max = host.scrollHeight - host.clientHeight;
      setPercent(max <= 0 ? 100 : Math.min(100, Math.max(0, (host.scrollTop / max) * 100)));
    };
    onScroll();
    host.addEventListener("scroll", onScroll, { passive: true });
    return () => host.removeEventListener("scroll", onScroll);
  }, [essayId, loading]);

  const saveIntent = useCallback(async () => {
    if (!essay) return;
    const next = intentDraft.trim();
    if ((essay.intent ?? "") === next) return;
    setSavingIntent(true);
    try {
      const updated = await app.backend.essaysSetIntent(essay.id, next || null);
      setState((prev) => replaceEntry(prev, updated));
    } catch (e) {
      app.toast(errText(e), "error");
    } finally {
      setSavingIntent(false);
    }
  }, [app, intentDraft, essay, setState]);

  const saveBuild = useCallback(async () => {
    if (!essay) return;
    const next = buildDraft.trim();
    if ((essay.synthesis ?? "") === next) return;
    setSavingBuild(true);
    try {
      const updated = await app.backend.essaysSetSynthesis(essay.id, next || null);
      setState((prev) => replaceEntry(prev, updated));
      if (next) app.toast("Kept — your build on this is saved with the essay", "ok");
    } catch (e) {
      app.toast(errText(e), "error");
    } finally {
      setSavingBuild(false);
    }
  }, [app, buildDraft, essay, setState]);

  const toggleRead = useCallback(async () => {
    if (!essay) return;
    try {
      const updated = await app.backend.essaysSetRead(essay.id, !essay.read);
      setState((prev) => replaceEntry(prev, updated));
    } catch (e) {
      app.toast(errText(e), "error");
    }
  }, [app, essay, setState]);

  // Select text → the one-tap toolbar → Quote into a stream.
  const onPageMouseUp = useCallback(() => {
    const s = window.getSelection();
    const page = pageRef.current;
    if (!s || s.isCollapsed || !s.rangeCount || !page) return;
    const range = s.getRangeAt(0);
    const inside = range.commonAncestorContainer;
    if (!page.contains(inside.nodeType === 1 ? (inside as Node) : inside.parentNode)) return;
    const text = range.toString().replace(/\s+/g, " ").trim();
    if (text.length < 2) return;
    const rect = range.getBoundingClientRect();
    const vw = window.innerWidth || 1440;
    const x = Math.min(Math.max(rect.left + rect.width / 2, 180), vw - 180);
    setPicked({ x, y: Math.min(rect.bottom + 8, (window.innerHeight || 900) - 48), text });
  }, []);

  const quotePicked = useCallback(async () => {
    if (!essay || !picked) return;
    const text = picked.text;
    setPicked(null);
    window.getSelection()?.removeAllRanges();
    await app.quoteIntoStream({
      text,
      source: {
        source_id: "",
        essay_id: essay.id,
        title: essay.title,
        author: essay.author,
      },
      sourceTitle: essay.title,
      synthesis: essay.synthesis ?? null,
    });
  }, [app, essay, picked]);

  useEffect(() => {
    if (!picked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPicked(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picked]);

  const back = useCallback(() => app.openSurface("input"), [app]);

  if (state && !essay) {
    return (
      <div className="es-screen es-reader-missing" data-testid="essay-missing">
        <div className="es-wrap">
          <button type="button" className="es-back" onClick={back}>
            <Icon name="arrowLeft" size={13} />
            Essays
          </button>
          <p className="es-note">This essay is no longer in the feed — it may have been removed with its source.</p>
        </div>
      </div>
    );
  }

  if (!essay) {
    return (
      <ReaderShell
        eyebrow="Input · Essay"
        title="Opening essay…"
        percent={0}
        onClose={back}
        closeLabel="Essays"
        testId="essay-reader"
      >
        <div className="es-paper" />
      </ReaderShell>
    );
  }

  const actions: ReactNode = (
    <>
      <button
        type="button"
        className="es-openlink"
        data-testid="es-open-original"
        onClick={() => void openExternal(essay.link)}
      >
        Original
        <Icon name="external" size={12} />
      </button>
      <button
        type="button"
        className={`es-readbtn${essay.read ? " on" : ""}`}
        aria-pressed={essay.read}
        data-testid="es-read-toggle"
        onClick={() => void toggleRead()}
      >
        <Icon name={essay.read ? "check" : "ring"} size={13} />
        {essay.read ? "Read" : "Mark read"}
      </button>
    </>
  );

  return (
    <ReaderShell
      eyebrow="Input · Essay"
      title={essay.title}
      byline={essayByline(essay)}
      percent={percent}
      onClose={back}
      closeLabel="Essays"
      actions={actions}
      testId="essay-reader"
    >
      <article className="es-paper" data-testid="essay-paper" data-essay-id={essay.id} ref={pageRef}>
        <div className="es-want">
          <label className="es-want-label">
            <span className="t-eyebrow">What I want from it</span>
            <input
              type="text"
              className="es-want-input"
              value={intentDraft}
              placeholder="One line — what you came here for"
              aria-label="What I want from this essay"
              data-testid="es-intent-input"
              onChange={(e) => setIntentDraft(e.target.value)}
              onBlur={() => void saveIntent()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
          </label>
          {savingIntent && <span className="es-saving">Saving…</span>}
        </div>

        {loading && (
          <p className="es-note" data-testid="es-loading">
            Fetching the essay — it is kept in the vault once it arrives.
          </p>
        )}
        {loadError && (
          <p className="es-note bad" role="alert" data-testid="es-content-error">
            {loadError}
          </p>
        )}
        {content?.note && (
          <p className="es-note bad" role="status" data-testid="es-content-note">
            {content.note}
          </p>
        )}

        {content && (
          <div className="es-text" data-testid="es-body" onMouseUp={onPageMouseUp}>
            {content.paragraphs.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </div>
        )}

        <section className="es-build" aria-label="Build on this">
          <label className="es-build-label">
            <span className="t-eyebrow">Build on this</span>
            <textarea
              className="es-build-input"
              rows={3}
              value={buildDraft}
              placeholder="What does this let you think, make or connect?"
              aria-label="Build on this — your synthesis"
              data-testid="es-build-input"
              onChange={(e) => setBuildDraft(e.target.value)}
              onBlur={() => void saveBuild()}
            />
          </label>
          <div className="es-build-foot">
            {savingBuild ? (
              <span className="es-saving">Saving…</span>
            ) : buildDraft.trim() && (essay.synthesis ?? "") === buildDraft.trim() ? (
              <span className="es-saved">
                <Icon name="check" size={12} />
                Kept with this essay — a quote you take from it carries this too
              </span>
            ) : (
              <span className="es-hint">Select a passage above to quote it into a stream.</span>
            )}
          </div>
        </section>
      </article>

      {picked && (
        <div
          className="es-selbar"
          style={{ position: "fixed", left: picked.x, top: picked.y, transform: "translateX(-50%)", zIndex: 60 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <HighlightToolbar
            x={0}
            y={0}
            colors={[]}
            label="Quote the selection"
            onPick={() => undefined}
            onCancel={() => setPicked(null)}
            actions={[
              {
                id: "quote",
                label: "Quote to stream",
                icon: <Icon name="quote" size={12} />,
                onRun: () => void quotePicked(),
              },
            ]}
          />
        </div>
      )}
    </ReaderShell>
  );
}
