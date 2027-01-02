// W115 — Input · Reddit: the subreddits you follow, their top posts of the
// week as a feed, one post on a paper page (its own text, with the thread a
// click away) and a shelf of posts kept in the vault at
// .aswattha/input/reddit.json — each with one line for what you want from it.
//
// The feed is the fourth source of the Input module
// (modules/InputSurface.tsx renders <Reddit />). Reddit is read through its
// public listing JSON — no login, no key, no telemetry — and anything that
// goes wrong is one plain line.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../lib/icons";
import { openExternal } from "../lib/openExternal";
import { useApp } from "../state/store";
import { useW12Optional } from "../sync/SyncProvider";
import { Button, EmptyState, PageHead } from "../ui";
import { ReaderShell } from "../components/reader/ReaderShell";
import type { RedditPost, RedditRefreshResult, RedditSaved, RedditState, RedditSub } from "../lib/types";
import { InputSourceTabs } from "../modules/inputSource";
import "../styles/essays.css";
import "../styles/reddit.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ----- pure helpers (shared with the tests) --------------------------------

/** A short age for a post: 12m · 5h · 3d · 2w. */
export function ageLabel(createdTs: number, nowMs: number): string {
  if (!createdTs) return "";
  const secs = Math.max(0, Math.floor(nowMs / 1000) - createdTs);
  if (secs < 60) return "now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 9) return `${weeks}w`;
  return `${Math.floor(days / 30)}mo`;
}

/** The post's own text, split into paragraphs on blank lines. */
export function paragraphsOf(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.replace(/\n/g, " ").replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 0);
}

/** Search the titles; filter by subreddit. Order stays the listing's (top of the week). */
export function filterPosts(posts: RedditPost[], query: string, subredditId: string | null): RedditPost[] {
  const q = query.trim().toLowerCase();
  return posts.filter((p) => {
    if (subredditId && p.subreddit_id !== subredditId) return false;
    if (!q) return true;
    return (
      p.title.toLowerCase().includes(q) ||
      p.subreddit.toLowerCase().includes(q) ||
      p.author.toLowerCase().includes(q) ||
      (p.intent ?? "").toLowerCase().includes(q)
    );
  });
}

export function postByline(p: Pick<RedditPost, "subreddit" | "author" | "score" | "comments" | "created_ts">, nowMs: number): string {
  const bits: string[] = [`r/${p.subreddit}`];
  if (p.author) bits.push(`u/${p.author}`);
  bits.push(`${p.score} point${p.score === 1 ? "" : "s"}`);
  bits.push(`${p.comments} comment${p.comments === 1 ? "" : "s"}`);
  const age = ageLabel(p.created_ts, nowMs);
  if (age) bits.push(`${age} ago`);
  return bits.join(" · ");
}

function domainOf(url: string): string {
  const rest = url.replace(/^[a-z]+:\/\//i, "");
  const host = rest.split(/[/?#]/)[0].split("@").pop() ?? "";
  return host.replace(/^www\./i, "").toLowerCase();
}

interface ReaderPost {
  id: string;
  title: string;
  subreddit: string;
  author: string;
  url: string;
  link_url: string | null;
  text: string;
  intent: string | null;
  read: boolean;
  score: number;
  comments: number;
  created_ts: number;
  saved: boolean;
}

function fromPost(p: RedditPost): ReaderPost {
  return {
    id: p.id,
    title: p.title,
    subreddit: p.subreddit,
    author: p.author,
    url: p.url,
    link_url: p.link_url ?? null,
    text: p.self_text,
    intent: p.intent ?? null,
    read: p.read,
    score: p.score,
    comments: p.comments,
    created_ts: p.created_ts,
    saved: p.saved,
  };
}

function fromSaved(s: RedditSaved): ReaderPost {
  return {
    id: s.id,
    title: s.title,
    subreddit: s.subreddit,
    author: s.author,
    url: s.url,
    link_url: s.link_url ?? null,
    text: s.text,
    intent: s.intent ?? null,
    read: s.read,
    score: s.score,
    comments: s.comments,
    created_ts: s.created_ts,
    saved: true,
  };
}

// ----- the surface ---------------------------------------------------------

export function Reddit() {
  const app = useApp();
  const w12 = useW12Optional();
  const [state, setState] = useState<RedditState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [subId, setSubId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [addInput, setAddInput] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const nowMs = Date.now();

  useEffect(() => {
    let alive = true;
    app.backend
      .redditState()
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

  const subreddits = state?.subreddits ?? [];
  const posts = state?.posts ?? [];
  const saved = state?.saved ?? [];
  const shown = useMemo(() => filterPosts(posts, query, subId), [posts, query, subId]);
  const unread = posts.filter((p) => !p.read).length;
  const failed = subreddits.filter((s) => s.last_error);

  useEffect(() => {
    if (subId && !subreddits.some((s) => s.id === subId)) setSubId(null);
  }, [subreddits, subId]);

  const addSubreddit = useCallback(async () => {
    const raw = addInput.trim();
    if (!raw || adding) return;
    setAdding(true);
    setAddError(null);
    try {
      const next = await app.backend.redditAddSubreddit(raw);
      setState(next);
      setAddInput("");
      const added = next.subreddits.find((s) => s.name === raw.replace(/^\/?r\//i, "").toLowerCase());
      app.toast(added ? `Added ${added.display}` : "Subreddit added", "ok");
    } catch (e) {
      setAddError(errText(e));
    } finally {
      setAdding(false);
    }
  }, [addInput, adding, app]);

  const refresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    setNotice(null);
    try {
      const res = await app.backend.redditRefresh(null);
      setState(res.state);
      const added = res.results.reduce((n, r) => n + r.added, 0);
      const failures = res.results.filter((r) => r.error);
      if (failures.length === 0) {
        app.toast(
          added === 0
            ? `Checked ${res.results.length} subreddit${res.results.length === 1 ? "" : "s"} — nothing new`
            : `${added} new post${added === 1 ? "" : "s"} added`,
          "ok",
        );
      } else if (failures.length === res.results.length) {
        setNotice(failures.map((f) => `r/${f.name}: ${f.error}`).join(" · "));
      } else {
        setNotice(
          `${failures.length} of ${res.results.length} subreddits could not be refreshed — ` +
            failures.map((f) => `r/${f.name}: ${f.error}`).join(" · "),
        );
      }
    } catch (e) {
      setNotice(errText(e));
    } finally {
      setRefreshing(false);
    }
  }, [app, refreshing]);

  const refreshOne = useCallback(
    async (sub: RedditSub) => {
      try {
        const res = await app.backend.redditRefresh(sub.id);
        setState(res.state);
        const r: RedditRefreshResult | undefined = res.results[0];
        if (r?.error) setNotice(`r/${r.name}: ${r.error}`);
        else {
          setNotice(null);
          if (r) app.toast(r.added ? `${r.added} new post${r.added === 1 ? "" : "s"} from r/${r.name}` : `r/${r.name} — nothing new`, "ok");
        }
      } catch (e) {
        setNotice(errText(e));
      }
    },
    [app],
  );

  const toggleRead = useCallback(
    async (id: string, read: boolean) => {
      try {
        const next = await app.backend.redditSetRead(id, read);
        setState(next);
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app],
  );

  const setShelfIntent = useCallback(
    async (id: string, value: string) => {
      try {
        const next = await app.backend.redditSetIntent(id, value.trim() || null);
        setState(next);
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app],
  );

  const removeSaved = useCallback(
    async (id: string) => {
      try {
        const next = await app.backend.redditRemoveSaved(id);
        setState(next);
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app],
  );

  const openPost = useCallback((p: ReaderPost) => setOpenId(p.id), []);

  if (openId && state) {
    const post = state.posts.find((p) => p.id === openId)
      ? fromPost(state.posts.find((p) => p.id === openId)!)
      : state.saved.find((s) => s.id === openId)
        ? fromSaved(state.saved.find((s) => s.id === openId)!)
        : null;
    if (post) {
      return (
        <RedditReader
          post={post}
          onState={setState}
          onClose={() => setOpenId(null)}
        />
      );
    }
  }

  if (error) {
    return (
      <div className="rdt-screen" data-testid="reddit-feed">
        <div className="rdt-wrap">
          <PageHead eyebrow="Input" title={<InputSourceTabs fallback="Reddit" />} />
          <p className="es-note bad" role="alert">
            {error}
          </p>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="rdt-screen" data-testid="reddit-feed" aria-busy="true">
        <div className="rdt-wrap">
          <PageHead eyebrow="Input" title={<InputSourceTabs fallback="Reddit" />} />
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
    <div className="rdt-screen" data-testid="reddit-feed">
      <div className="rdt-wrap">
        <PageHead
          eyebrow={<span className="t-eyebrow">Input</span>}
          title={<InputSourceTabs fallback="Reddit" />}
          sub={
            subreddits.length === 0
              ? undefined
              : `${subreddits.length} subreddit${subreddits.length === 1 ? "" : "s"} · ${posts.length} post${posts.length === 1 ? "" : "s"} · ${unread} unread`
          }
          actions={
            <>
              {w12 && (
                <Button variant="ghost" size="sm" icon="file" onClick={() => w12.openSettings("modules")}>
                  Communities
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                icon="refresh"
                data-testid="rdt-refresh"
                disabled={refreshing || subreddits.length === 0}
                onClick={() => void refresh()}
              >
                {refreshing ? "Refreshing…" : "Refresh"}
              </Button>
            </>
          }
        />

        {subreddits.length === 0 ? (
          <div className="rdt-firstrun" data-testid="rdt-firstrun">
            <EmptyState
              icon="download"
              title="Add a subreddit you read"
              line="Type r/askphilosophy — its top posts of the week land here. Reddit's public listing only: no login, no key."
              action={
                <SubAddForm
                  value={addInput}
                  onChange={setAddInput}
                  busy={adding}
                  error={addError}
                  submitLabel="Add subreddit"
                  onSubmit={() => void addSubreddit()}
                />
              }
            />
          </div>
        ) : (
          <>
            <div className="rdt-bar">
              <label className="rdt-search">
                <Icon name="search" size={14} />
                <input
                  type="search"
                  value={query}
                  spellCheck={false}
                  placeholder="Search posts, authors, subreddits"
                  aria-label="Search posts"
                  data-testid="rdt-search"
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <SubAddForm
                value={addInput}
                onChange={setAddInput}
                busy={adding}
                error={addError}
                submitLabel="Add"
                onSubmit={() => void addSubreddit()}
              />
            </div>

            {addError && (
              <p className="rdt-add-error" role="alert" data-testid="rdt-add-error">
                {addError}
              </p>
            )}

            <div className="rdt-chips" role="group" aria-label="Filter by subreddit" data-testid="rdt-chips">
              <button
                type="button"
                className={`es-chip${subId === null ? " on" : ""}`}
                aria-pressed={subId === null}
                onClick={() => setSubId(null)}
              >
                All
                <span className="es-chip-n">{posts.length}</span>
              </button>
              {subreddits.map((s) => {
                const n = posts.filter((p) => p.subreddit_id === s.id).length;
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={`es-chip${subId === s.id ? " on" : ""}${s.last_error ? " warn" : ""}`}
                    aria-pressed={subId === s.id}
                    title={s.last_error ? `Last refresh failed — ${s.last_error}` : undefined}
                    data-testid={`rdt-chip-${s.name}`}
                    onClick={() => setSubId(subId === s.id ? null : s.id)}
                  >
                    {s.display}
                    <span className="es-chip-n">{n}</span>
                  </button>
                );
              })}
            </div>

            {failed.length > 0 && (
              <div className="es-notice" data-testid="rdt-failures" role="status">
                {failed.map((s) => (
                  <div key={s.id} className="es-notice-row">
                    <span className="es-notice-text">
                      <b>{s.display}</b> could not be refreshed — {s.last_error}
                    </span>
                    <button type="button" className="es-notice-retry" onClick={() => void refreshOne(s)}>
                      Try again
                    </button>
                  </div>
                ))}
              </div>
            )}

            {notice && (
              <div className="es-notice" data-testid="rdt-notice" role="alert">
                <div className="es-notice-row">
                  <span className="es-notice-text">{notice}</span>
                  <button type="button" className="es-notice-retry" onClick={() => setNotice(null)}>
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            <div className="rdt-body">
              <main className="rdt-main">
                {shown.length === 0 ? (
                  <p className="es-empty-line">
                    {query.trim()
                      ? `No post matches “${query.trim()}”.`
                      : "No posts in this subreddit yet — press Refresh."}
                  </p>
                ) : (
                  <ul className="rdt-list" data-testid="rdt-list">
                    {shown.map((p) => (
                      <li
                        key={p.id}
                        className={`rdt-row${p.read ? " read" : ""}`}
                        data-testid="rdt-row"
                        data-post-id={p.id}
                      >
                        <button type="button" className="rdt-row-open" onClick={() => openPost(fromPost(p))}>
                          <span className="rdt-row-title">{p.title}</span>
                          <span className="rdt-row-meta">
                            <span className="rdt-row-sub">r/{p.subreddit}</span>
                            {p.author && <span className="rdt-row-author">u/{p.author}</span>}
                            <span className="rdt-row-stat">{p.score} pts</span>
                            <span className="rdt-row-stat">{p.comments} comments</span>
                            <span>{ageLabel(p.created_ts, nowMs)}</span>
                          </span>
                          {p.intent && (
                            <span className="es-row-intent">
                              <Icon name="target" size={12} />
                              {p.intent}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          className="es-row-mark"
                          aria-pressed={p.read}
                          title={p.read ? "Mark as unread" : "Mark as read"}
                          aria-label={p.read ? "Mark as unread" : "Mark as read"}
                          data-testid="rdt-row-mark"
                          onClick={() => void toggleRead(p.id, !p.read)}
                        >
                          <Icon name={p.read ? "check" : "ring"} size={13} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </main>

              <aside className="rdt-shelf" data-testid="rdt-shelf" aria-label="Saved posts">
                <div className="rdt-shelf-head">
                  <span className="t-eyebrow">Saved</span>
                  {saved.length > 0 && <span className="rdt-shelf-count">{saved.length}</span>}
                </div>
                {saved.length === 0 ? (
                  <p className="rdt-shelf-empty" data-testid="rdt-shelf-empty">
                    Nothing saved yet — open a post and press Save; it stays here with your line for it.
                  </p>
                ) : (
                  <ul className="rdt-shelf-list">
                    {saved.map((s) => (
                      <li key={s.id} className={`rdt-shelf-row${s.read ? " read" : ""}`} data-testid="rdt-shelf-row" data-post-id={s.id}>
                        <div className="rdt-shelf-top">
                          <button
                            type="button"
                            className="rdt-shelf-open"
                            data-testid="rdt-shelf-open"
                            onClick={() => openPost(fromSaved(s))}
                          >
                            <span className="rdt-shelf-title">{s.title}</span>
                            <span className="rdt-shelf-meta">
                              r/{s.subreddit} · {s.score} pts · {s.comments} comments
                            </span>
                          </button>
                          <span className="rdt-shelf-tools">
                            <button
                              type="button"
                              className="rdt-shelf-read"
                              aria-pressed={s.read}
                              aria-label={s.read ? `Mark ${s.title} as unread` : `Mark ${s.title} as read`}
                              title={s.read ? "Mark as unread" : "Mark as read"}
                              data-testid="rdt-shelf-read"
                              onClick={() => void toggleRead(s.id, !s.read)}
                            >
                              <Icon name={s.read ? "check" : "ring"} size={12} />
                            </button>
                            <button
                              type="button"
                              className="rdt-shelf-remove"
                              aria-label={`Delete ${s.title} from saved`}
                              title="Delete"
                              data-testid="rdt-shelf-remove"
                              onClick={() => void removeSaved(s.id)}
                            >
                              <Icon name="trash" size={13} />
                            </button>
                          </span>
                        </div>
                        <input
                          key={`${s.id}-${s.intent ?? ""}`}
                          type="text"
                          className="rdt-shelf-intent"
                          defaultValue={s.intent ?? ""}
                          placeholder="what you want from it"
                          aria-label={`What you want from ${s.title}`}
                          data-testid="rdt-shelf-intent"
                          onKeyDown={(e) => {
                            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                          }}
                          onBlur={(e) => {
                            if (e.target.value.trim() !== (s.intent ?? "")) void setShelfIntent(s.id, e.target.value);
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </aside>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function SubAddForm({
  value,
  onChange,
  busy,
  error,
  submitLabel,
  onSubmit,
}: {
  value: string;
  onChange: (v: string) => void;
  busy: boolean;
  error: string | null;
  submitLabel: string;
  onSubmit: () => void;
}) {
  return (
    <form
      className="rdt-addform"
      data-testid="rdt-addform"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <input
        type="text"
        className="es-input rdt-add-input"
        value={value}
        spellCheck={false}
        autoComplete="off"
        placeholder="r/askphilosophy"
        aria-label="Subreddit name"
        data-testid="rdt-add-input"
        onChange={(e) => onChange(e.target.value)}
      />
      <Button type="submit" variant="primary" size="sm" disabled={busy || !value.trim()} data-testid="rdt-add-submit">
        {busy ? "Adding…" : submitLabel}
      </Button>
      {error && (
        <p className="es-add-error" role="alert" data-testid="rdt-add-error">
          {error}
        </p>
      )}
    </form>
  );
}

// ----- one post's reader ----------------------------------------------------

function RedditReader({
  post,
  onState,
  onClose,
}: {
  post: ReaderPost;
  onState: (next: RedditState) => void;
  onClose: () => void;
}) {
  const app = useApp();
  const [intentDraft, setIntentDraft] = useState(post.intent ?? "");
  const [savingIntent, setSavingIntent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [percent, setPercent] = useState(0);
  const pageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setIntentDraft(post.intent ?? "");
  }, [post.id, post.intent]);

  useEffect(() => {
    const host = pageRef.current?.closest(".rdr-stage-wrap") as HTMLElement | null;
    if (!host) return;
    const onScroll = () => {
      const max = host.scrollHeight - host.clientHeight;
      setPercent(max <= 0 ? 100 : Math.min(100, Math.max(0, (host.scrollTop / max) * 100)));
    };
    onScroll();
    host.addEventListener("scroll", onScroll, { passive: true });
    return () => host.removeEventListener("scroll", onScroll);
  }, [post.id]);

  const saveIntent = useCallback(async () => {
    const next = intentDraft.trim();
    if ((post.intent ?? "") === next) return;
    setSavingIntent(true);
    try {
      const updated = await app.backend.redditSetIntent(post.id, next || null);
      onState(updated);
    } catch (e) {
      app.toast(errText(e), "error");
    } finally {
      setSavingIntent(false);
    }
  }, [app, intentDraft, onState, post.id, post.intent]);

  const save = useCallback(async () => {
    if (post.saved || saving) return;
    setSaving(true);
    try {
      const updated = await app.backend.redditSave(post.id);
      onState(updated);
      app.toast("Saved — it sits on your shelf", "ok");
    } catch (e) {
      app.toast(errText(e), "error");
    } finally {
      setSaving(false);
    }
  }, [app, onState, post.id, post.saved, saving]);

  const toggleRead = useCallback(async () => {
    try {
      const updated = await app.backend.redditSetRead(post.id, !post.read);
      onState(updated);
    } catch (e) {
      app.toast(errText(e), "error");
    }
  }, [app, onState, post.id, post.read]);

  const paragraphs = paragraphsOf(post.text);
  const nowMs = Date.now();

  const actions: ReactNode = (
    <>
      <button
        type="button"
        className="es-openlink"
        data-testid="rdt-open-thread"
        onClick={() => void openExternal(post.url)}
      >
        Thread
        <Icon name="external" size={12} />
      </button>
      <button
        type="button"
        className={`es-readbtn rdt-savebtn${post.saved ? " on" : ""}`}
        aria-pressed={post.saved}
        data-testid="rdt-save"
        disabled={saving || post.saved}
        onClick={() => void save()}
      >
        <Icon name={post.saved ? "check" : "save"} size={13} />
        {post.saved ? "Saved" : "Save"}
      </button>
      <button
        type="button"
        className={`es-readbtn${post.read ? " on" : ""}`}
        aria-pressed={post.read}
        data-testid="rdt-read-toggle"
        onClick={() => void toggleRead()}
      >
        <Icon name={post.read ? "check" : "ring"} size={13} />
        {post.read ? "Read" : "Mark read"}
      </button>
    </>
  );

  return (
    <ReaderShell
      eyebrow="Input · Reddit"
      title={post.title}
      byline={postByline(post, nowMs)}
      percent={percent}
      onClose={onClose}
      closeLabel="Reddit"
      actions={actions}
      testId="reddit-reader"
    >
      <article className="es-paper rdt-paper" data-testid="rdt-paper" data-post-id={post.id} ref={pageRef}>
        <div className="es-want">
          <label className="es-want-label">
            <span className="t-eyebrow">What I want from it</span>
            <input
              type="text"
              className="es-want-input"
              value={intentDraft}
              placeholder="One line — what you came here for"
              aria-label="What I want from this post"
              data-testid="rdt-intent-input"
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

        {paragraphs.length > 0 ? (
          <div className="es-text rdt-text" data-testid="rdt-body">
            {paragraphs.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </div>
        ) : (
          <p className="rdt-note" data-testid="rdt-note">
            {post.link_url
              ? `A link post — the piece itself is at ${domainOf(post.link_url)}.`
              : "This post has no body text — the thread is the conversation."}
          </p>
        )}

        {post.link_url && (
          <div className="rdt-linkrow">
            <button
              type="button"
              className="rdt-linkbtn"
              data-testid="rdt-open-link"
              onClick={() => void openExternal(post.link_url ?? post.url)}
            >
              Open the link
              <span className="rdt-linkdomain">{domainOf(post.link_url)}</span>
              <Icon name="external" size={12} />
            </button>
          </div>
        )}

        <footer className="rdt-foot">
          <button
            type="button"
            className="rdt-foot-link"
            data-testid="rdt-foot-thread"
            onClick={() => void openExternal(post.url)}
          >
            Open the thread on reddit.com
            <Icon name="external" size={11} />
          </button>
          <span className="rdt-foot-url">{post.url}</span>
        </footer>
      </article>
    </ReaderShell>
  );
}
