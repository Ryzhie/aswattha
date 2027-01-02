// W107 — the YouTube channel list, at home in Settings → Modules → Input.
// The same store the Input surface reads: add a channel (link, @handle or
// channel id), see whether its last refresh worked, remove one.

import { useCallback, useEffect, useState } from "react";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";
import { Button } from "../ui";
import type { YouTubeChannel, YouTubeState } from "../lib/types";
import "../styles/youtube.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function refreshedLabel(ch: YouTubeChannel): string {
  if (ch.last_error) return `Last refresh failed — ${ch.last_error}`;
  if (!ch.last_refreshed_at) return "Not refreshed yet";
  return `URL: ${ch.url}`;
}

export function YouTubeChannels() {
  const app = useApp();
  const [state, setState] = useState<YouTubeState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    app.backend
      .youtubeState()
      .then((s) => {
        if (alive) setState(s);
      })
      .catch((e) => {
        if (alive) setLoadError(errText(e));
      });
    return () => {
      alive = false;
    };
  }, [app.backend]);

  const add = useCallback(async () => {
    const raw = value.trim();
    if (!raw || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await app.backend.youtubeAddChannel(raw);
      setState(next);
      setValue("");
      const added = next.channels.find((c) => c.url.includes(raw.replace(/^https?:\/\//, ""))) ?? next.channels[next.channels.length - 1];
      app.toast(added ? `Added ${added.name} — ${added.name}’s recent videos are in the feed` : "Channel added", "ok");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [app, busy, value]);

  const remove = useCallback(
    async (ch: YouTubeChannel) => {
      if (removing) return;
      setRemoving(ch.id);
      setError(null);
      try {
        const next = await app.backend.youtubeRemoveChannel(ch.id);
        setState(next);
        app.toast(`Removed ${ch.name}`, "ok");
      } catch (e) {
        setError(errText(e));
      } finally {
        setRemoving(null);
      }
    },
    [app, removing],
  );

  if (loadError) {
    return (
      <p className="yt-ch-error" role="alert">
        {loadError}
      </p>
    );
  }

  const channels = state?.channels ?? [];

  return (
    <div className="mod-card-will yt-chblock" data-testid="youtube-channels">
      <div className="t-eyebrow">YouTube channels</div>
      {channels.length === 0 ? (
        <p className="yt-ch-none">No channels yet. Paste a channel link, @handle or channel id to add the first one.</p>
      ) : (
        <ul className="mod-will-list">
          {channels.map((c) => (
            <li key={c.id}>
              <span className="mod-will-name">{c.name}</span>
              <span className={`mod-will-about${c.last_error ? " yt-ch-errline" : ""}`}>{refreshedLabel(c)}</span>
              <button
                type="button"
                className="yt-ch-remove"
                aria-label={`Remove ${c.name}`}
                title="Remove channel"
                disabled={removing === c.id}
                data-testid={`yt-remove-${c.id}`}
                onClick={() => void remove(c)}
              >
                <Icon name="trash" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="yt-addform yt-chadd"
        data-testid="yt-settings-addform"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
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
          data-testid="yt-settings-add-input"
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" variant="secondary" size="sm" disabled={busy || !value.trim()} data-testid="yt-settings-add-submit">
          {busy ? "Adding…" : "Add channel"}
        </Button>
      </form>
      {error && (
        <p className="yt-ch-error" role="alert" data-testid="yt-settings-add-error">
          {error}
        </p>
      )}
    </div>
  );
}
