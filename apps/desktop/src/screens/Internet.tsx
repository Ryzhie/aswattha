// W111 — Internet: the internet inside Aswattha. The address bar reads a page
// on paper (fetched in Rust, stripped to readable text), searches go to
// DuckDuckGo's plain HTML page and come back as result rows, and any page can
// be kept on the shelf with one line for what you want from it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../lib/icons";
import { openExternal } from "../lib/openExternal";
import { useApp } from "../state/store";
import { Button, EmptyState, PageHead } from "../ui";
import { looksLikeAddress, plainError, resolveAddress, type WebLocation } from "../lib/internet";
import type { WebSearchResults, WebEntry, WebPage, WebState } from "../lib/types";
import "../styles/internet.css";

type View =
  | { kind: "idle" }
  | { kind: "loading"; loc: WebLocation }
  | { kind: "page"; page: WebPage }
  | { kind: "results"; results: WebSearchResults }
  | { kind: "error"; error: string; loc: WebLocation };

function sameLoc(a: WebLocation, b: WebLocation): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === "url" && b.kind === "url" ? a.url === b.url : a.kind === "search" && b.kind === "search" && a.query === b.query;
}

function locText(loc: WebLocation): string {
  return loc.kind === "url" ? loc.url : loc.query;
}

function pageKey(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function ShelfRow({
  entry,
  onOpen,
  onIntent,
  onRemove,
}: {
  entry: WebEntry;
  onOpen: (entry: WebEntry) => void;
  onIntent: (id: string, intent: string) => void;
  onRemove: (id: string) => void;
}) {
  const [draft, setDraft] = useState(entry.intent ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setDraft(entry.intent ?? "");
  }, [entry.intent]);

  const commit = useCallback(() => {
    const next = draft.trim();
    if (next === (entry.intent ?? "").trim()) return;
    setBusy(true);
    onIntent(entry.id, next);
    setBusy(false);
  }, [draft, entry.id, entry.intent, onIntent]);

  return (
    <li className="net-shelf-row" data-testid="net-shelf-row" data-entry-id={entry.id}>
      <div className="net-shelf-top">
        <button
          type="button"
          className="net-shelf-open"
          data-testid="net-shelf-open"
          title={entry.title}
          onClick={() => onOpen(entry)}
        >
          <span className="net-shelf-title">{entry.title}</span>
          <span className="net-shelf-domain">{entry.domain}</span>
        </button>
        <button
          type="button"
          className="net-shelf-remove"
          data-testid="net-shelf-remove"
          aria-label={`Remove ${entry.title} from the shelf`}
          title="Remove"
          onClick={() => onRemove(entry.id)}
        >
          <Icon name="trash" size={13} />
        </button>
      </div>
      <input
        type="text"
        className="net-shelf-intent"
        data-testid="net-intent-input"
        aria-label="What I want from this page"
        placeholder="One line — what you want from it"
        value={draft}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {busy && <span className="net-shelf-saving">Saving…</span>}
    </li>
  );
}

export function Internet() {
  const app = useApp();
  const [shelf, setShelf] = useState<WebState | null>(null);
  const [view, setView] = useState<View>({ kind: "idle" });
  const [address, setAddress] = useState("");
  const [nav, setNav] = useState<{ items: WebLocation[]; at: number }>({ items: [], at: -1 });
  const [keeping, setKeeping] = useState(false);
  const reqId = useRef(0);

  useEffect(() => {
    let alive = true;
    app.backend
      .webState()
      .then((s) => {
        if (alive) setShelf(s);
      })
      .catch((e) => {
        if (alive) setShelf({ schema: 1, entries: [] });
        app.toast(plainError(e), "error");
      });
    return () => {
      alive = false;
    };
  }, [app]);

  const load = useCallback(
    async (loc: WebLocation, mode: "push" | "replace" | "none") => {
      const my = ++reqId.current;
      setView({ kind: "loading", loc });
      setAddress(locText(loc));
      if (mode === "push") {
        setNav((prev) => {
          const base = prev.items.slice(0, prev.at + 1);
          if (base.length > 0 && sameLoc(base[base.length - 1], loc)) return { items: base, at: base.length - 1 };
          return { items: [...base, loc], at: base.length };
        });
      } else if (mode === "replace") {
        setNav((prev) => {
          const items = [...prev.items];
          if (prev.at >= 0 && prev.at < items.length) items[prev.at] = loc;
          return { items, at: prev.at };
        });
      }
      try {
        if (loc.kind === "url") {
          const page = await app.backend.webFetch(loc.url);
          if (my !== reqId.current) return;
          setAddress(page.url);
          setView({ kind: "page", page });
        } else {
          const results = await app.backend.webSearch(loc.query);
          if (my !== reqId.current) return;
          setView({ kind: "results", results });
        }
      } catch (e) {
        if (my !== reqId.current) return;
        setView({ kind: "error", error: plainError(e), loc });
      }
    },
    [app],
  );

  const go = useCallback(
    (raw: string) => {
      const loc = resolveAddress(raw);
      if (!loc) return;
      void load(loc, "push");
    },
    [load],
  );

  // W117 — a plugin's URL command opens the page here on paper.
  const handledPrefill = useRef(0);
  useEffect(() => {
    const prefill = app.internetPrefill;
    if (!prefill || handledPrefill.current === prefill.nonce) return;
    handledPrefill.current = prefill.nonce;
    const loc = resolveAddress(prefill.url.trim());
    if (loc) void load(loc, "push");
  }, [app.internetPrefill, load]);

  const back = useCallback(() => {
    if (nav.at <= 0) return;
    const next = nav.at - 1;
    setNav({ items: nav.items, at: next });
    void load(nav.items[next], "none");
  }, [nav, load]);

  const forward = useCallback(() => {
    if (nav.at < 0 || nav.at >= nav.items.length - 1) return;
    const next = nav.at + 1;
    setNav({ items: nav.items, at: next });
    void load(nav.items[next], "none");
  }, [nav, load]);

  const reload = useCallback(() => {
    const loc = nav.at >= 0 ? nav.items[nav.at] : null;
    if (!loc) {
      if (view.kind === "error") void load(view.loc, "replace");
      return;
    }
    void load(loc, "none");
  }, [nav, load, view]);

  const currentPage = view.kind === "page" ? view.page : null;
  const keptEntry = useMemo(() => {
    if (!currentPage || !shelf) return null;
    const key = pageKey(currentPage.url);
    return shelf.entries.find((e) => pageKey(e.url) === key) ?? null;
  }, [currentPage, shelf]);

  const keep = useCallback(async () => {
    if (!currentPage || keeping) return;
    setKeeping(true);
    try {
      const next = await app.backend.webKeep({
        url: currentPage.url,
        title: currentPage.title,
        domain: currentPage.domain,
        paragraphs: currentPage.paragraphs,
      });
      setShelf(next);
      app.toast("Kept on the shelf", "ok");
    } catch (e) {
      app.toast(plainError(e), "error");
    } finally {
      setKeeping(false);
    }
  }, [app, currentPage, keeping]);

  const setIntent = useCallback(
    (id: string, intent: string) => {
      app.backend
        .webSetIntent(id, intent || null)
        .then(setShelf)
        .catch((e) => app.toast(plainError(e), "error"));
    },
    [app],
  );

  const removeEntry = useCallback(
    (id: string) => {
      app.backend
        .webRemove(id)
        .then(setShelf)
        .catch((e) => app.toast(plainError(e), "error"));
    },
    [app],
  );

  const openEntry = useCallback(
    (entry: WebEntry) => {
      const page: WebPage = {
        url: entry.url,
        title: entry.title,
        domain: entry.domain,
        paragraphs: entry.paragraphs,
        fetched_at: entry.updated_at ?? entry.saved_at,
      };
      const loc: WebLocation = { kind: "url", url: entry.url };
      reqId.current += 1;
      setAddress(entry.url);
      setView({ kind: "page", page });
      setNav((prev) => {
        const base = prev.items.slice(0, prev.at + 1);
        if (base.length > 0 && sameLoc(base[base.length - 1], loc)) return { items: base, at: base.length - 1 };
        return { items: [...base, loc], at: base.length };
      });
    },
    [],
  );

  const addressKind = looksLikeAddress(address) ? "read" : "search";
  const entries = shelf?.entries ?? [];
  const loading = view.kind === "loading";
  const canBack = nav.at > 0;
  const canForward = nav.at >= 0 && nav.at < nav.items.length - 1;

  return (
    <div className="net-screen" data-testid="internet-surface">
      <div className="net-wrap">
        <PageHead
          eyebrow={<span className="t-eyebrow">Module</span>}
          title="Internet"
          sub="Read a page on paper, search the web, keep what matters on your shelf."
        />

        <form
          className="net-bar"
          data-testid="net-bar"
          onSubmit={(e) => {
            e.preventDefault();
            go(address);
          }}
        >
          <div className="net-nav" role="group" aria-label="Page history">
            <button
              type="button"
              className="net-navbtn"
              data-testid="net-back"
              aria-label="Back"
              title="Back"
              disabled={!canBack}
              onClick={back}
            >
              <Icon name="back" size={14} />
            </button>
            <button
              type="button"
              className="net-navbtn net-navbtn-fwd"
              data-testid="net-forward"
              aria-label="Forward"
              title="Forward"
              disabled={!canForward}
              onClick={forward}
            >
              <Icon name="back" size={14} />
            </button>
            <button
              type="button"
              className="net-navbtn"
              data-testid="net-reload"
              aria-label="Reload"
              title="Reload"
              disabled={view.kind === "idle" || loading}
              onClick={reload}
            >
              <Icon name="refresh" size={14} />
            </button>
          </div>
          <label className="net-addr">
            <Icon name={addressKind === "read" ? "globe" : "search"} size={14} />
            <input
              type="text"
              className="net-addr-input"
              data-testid="net-address"
              aria-label="Search the web or type an address"
              placeholder="Search the web or paste a link"
              spellCheck={false}
              autoComplete="off"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </label>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            icon={addressKind === "read" ? "globe" : "search"}
            data-testid="net-go"
            disabled={!address.trim() || loading}
          >
            {addressKind === "read" ? "Read" : "Search"}
          </Button>
        </form>

        <div className="net-body">
          <main className="net-main" aria-live="polite">
            {loading && (
              <div className="net-loading" data-testid="net-loading">
                <span className="net-loading-line">
                  {view.loc.kind === "url" ? "Reading the page…" : "Searching…"}
                </span>
              </div>
            )}

            {view.kind === "error" && (
              <div className="net-error" role="alert" data-testid="net-error">
                <p className="net-error-line">{view.error}</p>
                {view.loc.kind === "url" && (
                  <button
                    type="button"
                    className="net-error-open"
                    onClick={() => void openExternal(view.loc.kind === "url" ? view.loc.url : "")}
                  >
                    Open in browser
                    <Icon name="external" size={12} />
                  </button>
                )}
              </div>
            )}

            {view.kind === "page" && (
              <article className="net-paper" data-testid="net-page" data-url={view.page.url}>
                <header className="net-paper-head">
                  <div className="net-paper-meta">
                    <span className="net-paper-domain">{view.page.domain}</span>
                  </div>
                  <h2 className="net-paper-title" data-testid="net-page-title">
                    {view.page.title}
                  </h2>
                  <div className="net-paper-actions">
                    <button
                      type="button"
                      className={`net-keep${keptEntry ? " on" : ""}`}
                      data-testid="net-keep"
                      aria-pressed={!!keptEntry}
                      disabled={keeping}
                      onClick={() => void keep()}
                    >
                      <Icon name={keptEntry ? "check" : "download"} size={13} />
                      {keptEntry ? "Kept" : "Keep"}
                    </button>
                    <button
                      type="button"
                      className="net-openlink"
                      data-testid="net-open-browser"
                      onClick={() => void openExternal(view.page.url)}
                    >
                      Open in browser
                      <Icon name="external" size={12} />
                    </button>
                  </div>
                </header>
                <div className="net-text" data-testid="net-body">
                  {view.page.paragraphs.map((p, i) => (
                    <p key={i}>{p}</p>
                  ))}
                </div>
                <footer className="net-paper-foot">
                  <span className="net-paper-url">{view.page.url}</span>
                </footer>
              </article>
            )}

            {view.kind === "results" && (
              <section className="net-results" data-testid="net-results">
                <div className="net-results-head">
                  <span className="t-eyebrow">Results for</span>
                  <span className="net-results-query">{view.results.query}</span>
                </div>
                {view.results.hits.length === 0 ? (
                  <p className="net-results-empty">
                    No results came back — try different words, or open the search in your browser.
                  </p>
                ) : (
                  <ol className="net-result-list">
                    {view.results.hits.map((hit) => (
                      <li key={hit.url} className="net-result-item">
                        <button
                          type="button"
                          className="net-result"
                          data-testid="net-result"
                          onClick={() => go(hit.url)}
                        >
                          <span className="net-result-title">{hit.title}</span>
                          <span className="net-result-domain">{hit.domain}</span>
                          {hit.snippet && <span className="net-result-snippet">{hit.snippet}</span>}
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
                <p className="net-results-foot">
                  Searches go to DuckDuckGo — no account, no key.{" "}
                  <button
                    type="button"
                    className="net-inline-link"
                    onClick={() =>
                      void openExternal(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(view.results.query)}`)
                    }
                  >
                    Open in browser
                    <Icon name="external" size={11} />
                  </button>
                </p>
              </section>
            )}

            {view.kind === "idle" && (
              <div className="net-start" data-testid="net-start">
                <EmptyState
                  icon="globe"
                  title="The web, on paper"
                  line="Type a search or an address above. A page opens here as clean text; anything you keep stays on your shelf."
                />
              </div>
            )}
          </main>

          <aside className="net-shelf" data-testid="net-shelf" aria-label="Saved pages">
            <div className="net-shelf-head">
              <span className="t-eyebrow">Saved</span>
              {entries.length > 0 && <span className="net-shelf-count">{entries.length}</span>}
            </div>
            {entries.length === 0 ? (
              <p className="net-shelf-empty" data-testid="net-shelf-empty">
                Nothing kept yet — read a page and press Keep and it sits here with your line for it.
              </p>
            ) : (
              <ul className="net-shelf-list">
                {entries.map((entry) => (
                  <ShelfRow
                    key={entry.id}
                    entry={entry}
                    onOpen={openEntry}
                    onIntent={setIntent}
                    onRemove={removeEntry}
                  />
                ))}
              </ul>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
