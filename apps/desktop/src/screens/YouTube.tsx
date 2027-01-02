// W107 — Input · YouTube: the reference channels the person keeps up with,
// their recent videos as a feed, and one video's page — its metadata, what
// the person wants from it, its transcript, and a quote into a stream.
//
// The feed is what the Input module opens (modules/InputSurface.tsx renders
// <YouTube />). A video opens as its own tab (kind "youtube", videoId) so a
// quote's locator chip can land on it at the timestamp it came from.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../lib/icons";
import { openExternal } from "../lib/openExternal";
import { useApp } from "../state/store";
import { useW12Optional } from "../sync/SyncProvider";
import { Button, EmptyState, PageHead } from "../ui";
import type { YouTubeChannel, YouTubeState, YTSegment, YTTranscript, YTVideo } from "../lib/types";
import { InputSourceTabs } from "../modules/inputSource";
import "../styles/youtube.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ----- small formatters (pure, shared with the tests) ----------------------

export function fmtTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export function fmtDuration(sec: number): string {
  return fmtTime(sec * 1000);
}

export function fmtViews(n: number): string {
  if (n >= 10_000_000) return `${Math.round(n / 1_000_000)}M views`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M views`;
  if (n >= 100_000) return `${Math.round(n / 1_000)}K views`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K views`;
  return n > 0 ? `${n} views` : "";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "date unknown";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const mon = MONTHS[parseInt(m[2], 10) - 1] ?? "";
  return `${parseInt(m[3], 10)} ${mon} ${m[1]}`;
}

export type SortOrder = "new" | "old";

export interface FeedFilter {
  query: string;
  channelId: string | null;
  sort: SortOrder;
}

function videoStamp(v: YTVideo): number {
  if (v.published_ts != null) return v.published_ts;
  if (v.published) {
    const t = Date.parse(`${v.published}T00:00:00Z`);
    if (!Number.isNaN(t)) return Math.floor(t / 1000);
  }
  return Number.NEGATIVE_INFINITY;
}

/** Search title, filter by channel, sort by date (undated videos sink). */
export function filterVideos(videos: YTVideo[], f: FeedFilter): YTVideo[] {
  const q = f.query.trim().toLowerCase();
  const out = videos.filter((v) => {
    if (f.channelId && v.channel_id !== f.channelId) return false;
    if (q && !v.title.toLowerCase().includes(q)) return false;
    return true;
  });
  const dir = f.sort === "old" ? 1 : -1;
  return out.slice().sort((a, b) => {
    const sa = videoStamp(a);
    const sb = videoStamp(b);
    if (sa === sb) return a.title.localeCompare(b.title);
    if (!Number.isFinite(sa)) return 1;
    if (!Number.isFinite(sb)) return -1;
    return (sa - sb) * dir;
  });
}

export function watchUrl(videoId: string, startMs?: number | null): string {
  const base = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  if (startMs != null && startMs > 0) return `${base}&t=${Math.floor(startMs / 1000)}s`;
  return base;
}

// ----- shared load ---------------------------------------------------------

function useYouTubeState() {
  const app = useApp();
  const [state, setState] = useState<YouTubeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    app.backend
      .youtubeState()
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

function replaceVideo(state: YouTubeState | null, next: YTVideo): YouTubeState | null {
  if (!state) return state;
  return { ...state, videos: state.videos.map((v) => (v.id === next.id ? next : v)) };
}

/**
 * The Input module's surface: the feed of videos from the reference channels.
 * With a videoId it shows that video's page instead.
 */
export function YouTube({ videoId }: { videoId?: string }) {
  if (videoId) return <VideoPage videoId={videoId} />;
  return <Feed />;
}

// ----- the feed ------------------------------------------------------------

function Feed() {
  const app = useApp();
  const w12 = useW12Optional();
  const { state, setState, error } = useYouTubeState();
  const [query, setQuery] = useState("");
  const [channelId, setChannelId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortOrder>("new");
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [addInput, setAddInput] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const channels = state?.channels ?? [];
  const videos = state?.videos ?? [];
  const shown = useMemo(
    () => filterVideos(videos, { query, channelId, sort }),
    [videos, query, channelId, sort],
  );
  const unwatched = videos.filter((v) => !v.watched).length;
  const failed = channels.filter((c) => c.last_error);

  // A channel removed while its chip is the filter: back to All.
  useEffect(() => {
    if (channelId && !channels.some((c) => c.id === channelId)) setChannelId(null);
  }, [channels, channelId]);

  const openVideo = useCallback(
    (v: YTVideo) => app.openYouTubeVideo(v.id, { title: v.title }),
    [app],
  );

  const refresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    setNotice(null);
    try {
      const res = await app.backend.youtubeRefresh(null);
      setState(res.state);
      const added = res.results.reduce((n, r) => n + r.added, 0);
      const failures = res.results.filter((r) => r.error);
      if (failures.length === 0) {
        app.toast(
          added === 0
            ? `Checked ${res.results.length} channel${res.results.length === 1 ? "" : "s"} — nothing new`
            : `${added} new video${added === 1 ? "" : "s"} added`,
          "ok",
        );
      } else if (failures.length === res.results.length) {
        setNotice(failures.map((f) => `${f.name}: ${f.error}`).join(" · "));
      } else {
        setNotice(
          `${failures.length} of ${res.results.length} channels could not be refreshed — ` +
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
    async (channel: YouTubeChannel) => {
      try {
        const res = await app.backend.youtubeRefresh(channel.id);
        setState(res.state);
        const r = res.results[0];
        if (r?.error) setNotice(`${r.name}: ${r.error}`);
        else {
          setNotice(null);
          if (r) app.toast(r.added ? `${r.added} new video${r.added === 1 ? "" : "s"} from ${r.name}` : `${r.name} — nothing new`, "ok");
        }
      } catch (e) {
        setNotice(errText(e));
      }
    },
    [app, setState],
  );

  const addChannel = useCallback(async () => {
    const raw = addInput.trim();
    if (!raw || adding) return;
    setAdding(true);
    setAddError(null);
    try {
      const next = await app.backend.youtubeAddChannel(raw);
      setState(next);
      setAddInput("");
      const added = next.channels[next.channels.length - 1];
      app.toast(added ? `Added ${added.name}` : "Channel added", "ok");
    } catch (e) {
      setAddError(errText(e));
    } finally {
      setAdding(false);
    }
  }, [addInput, adding, app, setState]);

  const toggleWatched = useCallback(
    async (v: YTVideo) => {
      try {
        const next = await app.backend.youtubeSetWatched(v.id, !v.watched);
        setState((prev) => replaceVideo(prev, next));
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app, setState],
  );

  if (error) {
    return (
      <div className="yt-screen" data-testid="youtube-feed">
        <div className="yt-wrap">
          <PageHead eyebrow="Input" title={<InputSourceTabs fallback="YouTube" />} />
          <p className="yt-note bad" role="alert">
            {error}
          </p>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="yt-screen" data-testid="youtube-feed" aria-busy="true">
        <div className="yt-wrap">
          <PageHead eyebrow="Input" title={<InputSourceTabs fallback="YouTube" />} />
          <div className="yt-skel" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="yt-skel-row" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="yt-screen" data-testid="youtube-feed">
      <div className="yt-wrap">
        <PageHead
          eyebrow={<span className="t-eyebrow">Input</span>}
          title={<InputSourceTabs fallback="YouTube" />}
          sub={
            channels.length === 0
              ? undefined
              : `${channels.length} channel${channels.length === 1 ? "" : "s"} · ${videos.length} video${videos.length === 1 ? "" : "s"} · ${unwatched} unwatched`
          }
          actions={
            <>
              {w12 && (
                <Button variant="ghost" size="sm" icon="play" onClick={() => w12.openSettings("modules")}>
                  Channels
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                icon="refresh"
                data-testid="yt-refresh"
                disabled={refreshing || channels.length === 0}
                onClick={() => void refresh()}
              >
                {refreshing ? "Refreshing…" : "Refresh"}
              </Button>
            </>
          }
        />

        {channels.length === 0 ? (
          <div className="yt-firstrun" data-testid="yt-firstrun">
            <EmptyState
              icon="play"
              title="Add a channel you keep up with"
              line="Paste its YouTube link, @handle or channel id — its recent videos land here with transcripts you can quote."
              action={
                <ChannelAddForm
                  value={addInput}
                  onChange={setAddInput}
                  busy={adding}
                  error={addError}
                  onSubmit={() => void addChannel()}
                />
              }
            />
          </div>
        ) : (
          <>
            <div className="yt-bar">
              <label className="yt-search">
                <Icon name="search" size={14} />
                <input
                  type="search"
                  value={query}
                  spellCheck={false}
                  placeholder="Search titles"
                  aria-label="Search video titles"
                  data-testid="yt-search"
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <div className="yt-sort" role="group" aria-label="Sort videos">
                <button
                  type="button"
                  className={`yt-sortbtn${sort === "new" ? " on" : ""}`}
                  aria-pressed={sort === "new"}
                  onClick={() => setSort("new")}
                >
                  Newest
                </button>
                <button
                  type="button"
                  className={`yt-sortbtn${sort === "old" ? " on" : ""}`}
                  aria-pressed={sort === "old"}
                  onClick={() => setSort("old")}
                >
                  Oldest
                </button>
              </div>
            </div>

            <div className="yt-channels" role="group" aria-label="Filter by channel" data-testid="yt-channels">
              <button
                type="button"
                className={`yt-chip${channelId === null ? " on" : ""}`}
                aria-pressed={channelId === null}
                onClick={() => setChannelId(null)}
              >
                All
                <span className="yt-chip-n">{videos.length}</span>
              </button>
              {channels.map((c) => {
                const n = videos.filter((v) => v.channel_id === c.id).length;
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`yt-chip${channelId === c.id ? " on" : ""}${c.last_error ? " warn" : ""}`}
                    aria-pressed={channelId === c.id}
                    title={c.last_error ? `Last refresh failed — ${c.last_error}` : undefined}
                    onClick={() => setChannelId(channelId === c.id ? null : c.id)}
                  >
                    {c.name}
                    <span className="yt-chip-n">{n}</span>
                  </button>
                );
              })}
            </div>

            {failed.length > 0 && (
              <div className="yt-notice" data-testid="yt-failures" role="status">
                {failed.map((c) => (
                  <div key={c.id} className="yt-notice-row">
                    <span className="yt-notice-text">
                      <b>{c.name}</b> could not be refreshed — {c.last_error}
                    </span>
                    <button type="button" className="yt-notice-retry" onClick={() => void refreshOne(c)}>
                      Try again
                    </button>
                  </div>
                ))}
              </div>
            )}

            {notice && (
              <div className="yt-notice" data-testid="yt-notice" role="alert">
                <div className="yt-notice-row">
                  <span className="yt-notice-text">{notice}</span>
                  <button type="button" className="yt-notice-retry" onClick={() => setNotice(null)}>
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {shown.length === 0 ? (
              <p className="yt-empty-line">
                {query.trim() ? `No video title matches “${query.trim()}”.` : "No videos in this channel yet."}
              </p>
            ) : (
              <ul className="yt-list" data-testid="yt-list">
                {shown.map((v) => (
                  <li
                    key={v.id}
                    className={`yt-row${v.watched ? " watched" : ""}`}
                    data-testid="yt-row"
                    data-video-id={v.id}
                  >
                    <button type="button" className="yt-row-open" onClick={() => openVideo(v)}>
                      <span className="yt-row-title">{v.title}</span>
                      <span className="yt-row-meta">
                        <span className="yt-row-channel">{v.channel_name}</span>
                        <span>{fmtDate(v.published)}</span>
                        <span>{fmtDuration(v.duration_s)}</span>
                        {v.views > 0 && <span>{fmtViews(v.views)}</span>}
                      </span>
                      {v.intent && (
                        <span className="yt-row-intent">
                          <Icon name="target" size={12} />
                          {v.intent}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="yt-row-watch"
                      aria-pressed={v.watched}
                      title={v.watched ? "Mark as unwatched" : "Mark as watched"}
                      aria-label={v.watched ? "Mark as unwatched" : "Mark as watched"}
                      onClick={() => void toggleWatched(v)}
                    >
                      <Icon name={v.watched ? "check" : "ring"} size={13} />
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

function ChannelAddForm({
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
      className="yt-addform"
      data-testid="yt-addform"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <input
        type="text"
        className="yt-input"
        value={value}
        spellCheck={false}
        autoComplete="off"
        placeholder="Paste a channel link, @handle or channel id"
        aria-label="YouTube channel link, handle or id"
        data-testid="yt-add-input"
        onChange={(e) => onChange(e.target.value)}
      />
      <Button type="submit" variant="primary" size="sm" disabled={busy || !value.trim()} data-testid="yt-add-submit">
        {busy ? "Adding…" : "Add channel"}
      </Button>
      {error && (
        <p className="yt-add-error" role="alert" data-testid="yt-add-error">
          {error}
        </p>
      )}
    </form>
  );
}

// ----- one video's page ----------------------------------------------------

function VideoPage({ videoId }: { videoId: string }) {
  const app = useApp();
  const { state, setState } = useYouTubeState();
  const video = state?.videos.find((v) => v.id === videoId) ?? null;
  const [transcript, setTranscript] = useState<YTTranscript | null>(null);
  const [txLoading, setTxLoading] = useState(true);
  const [txError, setTxError] = useState<string | null>(null);
  const [intentDraft, setIntentDraft] = useState("");
  const [savingIntent, setSavingIntent] = useState(false);
  const [activeSeg, setActiveSeg] = useState<number | null>(null);
  const segRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const focusNonce = useRef<number | null>(null);

  useEffect(() => {
    if (video) app.setTabTitle(`youtube:${video.id}`, video.title);
  }, [app, video?.id, video?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setIntentDraft(video?.intent ?? "");
  }, [video?.id, video?.intent]);

  useEffect(() => {
    let alive = true;
    setTranscript(null);
    setTxError(null);
    setTxLoading(true);
    app.backend
      .youtubeTranscript(videoId)
      .then((t) => {
        if (alive) setTranscript(t);
      })
      .catch((e) => {
        if (alive) setTxError(errText(e));
      })
      .finally(() => {
        if (alive) setTxLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [app.backend, videoId]);

  // A quote's locator chip opens this page at its timestamp: light the passage.
  useEffect(() => {
    const focus = app.youtubeFocus;
    if (!focus || focus.videoId !== videoId || focusNonce.current === focus.nonce) return;
    focusNonce.current = focus.nonce;
    if (focus.startMs == null || !transcript) return;
    const idx = transcript.segments.findIndex((s) => focus.startMs! >= s.start_ms && focus.startMs! <= s.end_ms);
    const at = idx >= 0 ? idx : transcript.segments.findIndex((s) => s.start_ms >= focus.startMs!);
    if (at >= 0) {
      setActiveSeg(at);
      window.setTimeout(() => segRefs.current[at]?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
    }
  }, [app.youtubeFocus, transcript, videoId]);

  const saveIntent = useCallback(async () => {
    if (!video) return;
    const next = intentDraft.trim();
    if ((video.intent ?? "") === next) return;
    setSavingIntent(true);
    try {
      const updated = await app.backend.youtubeSetIntent(video.id, next || null);
      setState((prev) => replaceVideo(prev, updated));
    } catch (e) {
      app.toast(errText(e), "error");
    } finally {
      setSavingIntent(false);
    }
  }, [app, intentDraft, setState, video]);

  const toggleWatched = useCallback(async () => {
    if (!video) return;
    try {
      const updated = await app.backend.youtubeSetWatched(video.id, !video.watched);
      setState((prev) => replaceVideo(prev, updated));
    } catch (e) {
      app.toast(errText(e), "error");
    }
  }, [app, setState, video]);

  const quoteSegment = useCallback(
    async (seg: YTSegment) => {
      if (!video) return;
      await app.quoteIntoStream({
        text: seg.text,
        source: {
          source_id: "",
          video_id: video.id,
          start_ms: seg.start_ms,
          end_ms: seg.end_ms,
          title: video.title,
        },
        sourceTitle: video.title,
      });
    },
    [app, video],
  );

  if (state && !video) {
    return (
      <div className="yt-screen yt-video" data-testid="youtube-video-missing">
        <div className="yt-wrap">
          <button type="button" className="yt-back" onClick={() => app.openSurface("input")}>
            <Icon name="arrowLeft" size={13} />
            YouTube
          </button>
          <p className="yt-note">This video is no longer in the feed — it may have been removed with its channel.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="yt-screen yt-video" data-testid="youtube-video" data-video-id={videoId}>
      <div className="yt-wrap">
        <button type="button" className="yt-back" onClick={() => app.openSurface("input")}>
          <Icon name="arrowLeft" size={13} />
          YouTube
        </button>

        {video && (
          <header className="yt-vhead">
            <span className="t-eyebrow">{video.channel_name}</span>
            <h1 className="yt-vtitle" data-testid="yt-video-title">
              {video.title}
            </h1>
            <div className="yt-vmeta">
              <span>{fmtDate(video.published)}</span>
              <span aria-hidden="true">·</span>
              <span>{fmtDuration(video.duration_s)}</span>
              {video.views > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{fmtViews(video.views)}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <button
                type="button"
                className="yt-watchlink"
                data-testid="yt-watch-link"
                onClick={() => void openExternal(watchUrl(video.id))}
              >
                Watch on YouTube
                <Icon name="external" size={12} />
              </button>
            </div>
          </header>
        )}

        {video && (
          <section className="yt-focus" aria-label="What I want from this video">
            <label className="yt-intent">
              <span className="t-eyebrow">What I want from it</span>
              <input
                type="text"
                className="yt-intent-input"
                value={intentDraft}
                placeholder="One line — what you came here for"
                aria-label="What I want from this video"
                data-testid="yt-intent-input"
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
            <button
              type="button"
              className={`yt-watched${video.watched ? " on" : ""}`}
              aria-pressed={video.watched}
              data-testid="yt-watched"
              onClick={() => void toggleWatched()}
            >
              <Icon name={video.watched ? "check" : "ring"} size={13} />
              {video.watched ? "Watched" : "Mark watched"}
            </button>
            {savingIntent && <span className="yt-saving">Saving…</span>}
          </section>
        )}

        <section className="yt-transcript" aria-label="Transcript" data-testid="yt-transcript">
          <div className="yt-transcript-head">
            <span className="t-eyebrow">Transcript</span>
            {transcript && (
              <span className="yt-transcript-count">
                {transcript.segments.length} passage{transcript.segments.length === 1 ? "" : "s"}
              </span>
            )}
          </div>
          {txLoading && <p className="yt-note">Fetching the transcript — this happens once, then it is kept in the vault.</p>}
          {txError && (
            <p className="yt-note bad" role="alert" data-testid="yt-transcript-error">
              {txError}
            </p>
          )}
          {transcript &&
            transcript.segments.map((seg, i) => (
              <div
                key={`${seg.start_ms}-${i}`}
                className={`yt-seg${activeSeg === i ? " on" : ""}`}
                data-testid="yt-seg"
                data-start={seg.start_ms}
                ref={(el) => {
                  segRefs.current[i] = el;
                }}
              >
                <button
                  type="button"
                  className="yt-seg-time"
                  data-testid="yt-seg-time"
                  title="Open on YouTube at this moment"
                  onClick={() => void openExternal(watchUrl(videoId, seg.start_ms))}
                >
                  {fmtTime(seg.start_ms)}
                </button>
                <p className="yt-seg-text">{seg.text}</p>
                <button
                  type="button"
                  className="yt-seg-quote"
                  data-testid="yt-seg-quote"
                  title="Quote this into your stream"
                  onClick={() => void quoteSegment(seg)}
                >
                  <Icon name="quote" size={12} />
                  Quote
                </button>
              </div>
            ))}
        </section>
      </div>
    </div>
  );
}
