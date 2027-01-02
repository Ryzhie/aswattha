// W108 — the Essays source list, at home in Settings → Modules → Input.
// The same store the Input surface reads: add a Substack publication, a
// Medium author or tag, or any RSS feed; see whether its last refresh worked;
// remove one.

import { useCallback, useEffect, useState } from "react";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";
import { Button } from "../ui";
import type { EssaysState, EssaySubscription } from "../lib/types";
import "../styles/essays.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function kindLabel(kind: string): string {
  if (kind === "substack") return "Substack";
  if (kind === "medium-author") return "Medium author";
  if (kind === "medium-tag") return "Medium tag";
  return "RSS";
}

function sourceLabel(s: EssaySubscription): string {
  if (s.last_error) return `Last refresh failed — ${s.last_error}`;
  return `${kindLabel(s.kind)} · ${s.url.replace(/^https?:\/\//, "")}`;
}

export function EssayFeeds() {
  const app = useApp();
  const [state, setState] = useState<EssaysState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    app.backend
      .essaysState()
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
      const next = await app.backend.essaysAddSubscription(raw);
      setState(next);
      setValue("");
      const added = next.subscriptions[next.subscriptions.length - 1];
      app.toast(added ? `Added ${added.name} — its essays are in the feed` : "Source added", "ok");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [app, busy, value]);

  const remove = useCallback(
    async (s: EssaySubscription) => {
      if (removing) return;
      setRemoving(s.id);
      setError(null);
      try {
        const next = await app.backend.essaysRemoveSubscription(s.id);
        setState(next);
        app.toast(`Removed ${s.name}`, "ok");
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
      <p className="es-ch-error" role="alert">
        {loadError}
      </p>
    );
  }

  const subs = state?.subscriptions ?? [];

  return (
    <div className="mod-card-will es-chblock" data-testid="essay-feeds">
      <div className="t-eyebrow">Essays — publications, authors, feeds</div>
      {subs.length === 0 ? (
        <p className="es-ch-none">
          No sources yet. Paste a Substack or Medium link (or @handle), a tag like “tag: philosophy”, or any RSS
          address to add the first one.
        </p>
      ) : (
        <ul className="mod-will-list">
          {subs.map((s) => (
            <li key={s.id}>
              <span className="mod-will-name">{s.name}</span>
              <span className={`mod-will-about${s.last_error ? " es-ch-errline" : ""}`}>{sourceLabel(s)}</span>
              <button
                type="button"
                className="es-ch-remove"
                aria-label={`Remove ${s.name}`}
                title="Remove source"
                disabled={removing === s.id}
                data-testid={`es-remove-${s.id}`}
                onClick={() => void remove(s)}
              >
                <Icon name="trash" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="es-addform es-chadd"
        data-testid="es-settings-addform"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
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
          data-testid="es-settings-add-input"
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" variant="secondary" size="sm" disabled={busy || !value.trim()} data-testid="es-settings-add-submit">
          {busy ? "Adding…" : "Add source"}
        </Button>
      </form>
      {error && (
        <p className="es-ch-error" role="alert" data-testid="es-settings-add-error">
          {error}
        </p>
      )}
    </div>
  );
}
