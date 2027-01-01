// W63 — the Thoughts view: every thought (block) across every stream, grouped
// and filterable by kind, tag, stream/section and date, virtualised so a
// vault with thousands of thoughts stays instant. Click a thought to open its
// stream at it.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../state/store";
import { requestBlockFocus } from "../editor/focusBus";
import { blockKind, type BlockKind } from "../editor/sigils";
import { formOf } from "../editor/blockForms";
import type { BlockKindName, ThoughtEntry } from "../lib/types";

const DAY = 86_400_000;
const ROW_H = 86;
const HEAD_H = 26;
const OVERSCAN = 6;

type GroupBy = "stream" | "section" | "kind" | "date";
type DateKey = "all" | "today" | "week" | "month" | "older";

const KINDS: BlockKindName[] = [
  "claim",
  "question",
  "evidence",
  "contrast",
  "definition",
  "step",
  "branch",
  "fleeting",
  "aside",
  "heading",
  "plain",
];

const DATE_LABELS: Record<Exclude<DateKey, "all">, string> = {
  today: "Today",
  week: "This week",
  month: "This month",
  older: "Older",
};

function dateBucket(ms: number, now: number): Exclude<DateKey, "all"> {
  const age = now - ms;
  if (age < DAY) return "today";
  if (age < 7 * DAY) return "week";
  if (age < 31 * DAY) return "month";
  return "older";
}

function kindLabel(kind: BlockKindName): string {
  return formOf(kind as BlockKind).label;
}

interface Row {
  type: "head" | "item";
  key: string;
  y: number;
  h: number;
  label?: string;
  count?: number;
  entry?: ThoughtEntry;
}

export function ThoughtsPanel() {
  const app = useApp();
  const [entries, setEntries] = useState<ThoughtEntry[] | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<BlockKindName | "all">("all");
  const [tag, setTag] = useState<string | "all">("all");
  const [date, setDate] = useState<DateKey>("all");
  const [groupBy, setGroupBy] = useState<GroupBy>("stream");
  const [showFilters, setShowFilters] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(520);
  const [hover, setHover] = useState<{ entry: ThoughtEntry; x: number; y: number } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const revision = useMemo(
    () => app.notes.map((n) => `${n.id}:${n.updated_ms}:${n.block_count}`).join("|"),
    [app.notes],
  );

  useEffect(() => {
    if (!app.backend.thoughtLibrary) {
      setEntries([]);
      return;
    }
    let alive = true;
    const id = window.setTimeout(() => {
      void app.backend
        .thoughtLibrary?.()
        .then((list) => {
          if (alive) setEntries(list);
        })
        .catch(() => {
          if (alive) setEntries([]);
        });
    }, 90);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [app.backend, revision]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const measure = () => setViewH(el.clientHeight || 520);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const now = Date.now();

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entries ?? []) {
      for (const t of e.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10);
  }, [entries]);

  const kindsPresent = useMemo(() => {
    const seen = new Set<BlockKindName>();
    for (const e of entries ?? []) seen.add(e.kind);
    return KINDS.filter((k) => seen.has(k));
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (entries ?? []).filter((e) => {
      if (kind !== "all" && e.kind !== kind) return false;
      if (tag !== "all" && !e.tags.includes(tag)) return false;
      if (date !== "all" && dateBucket(e.updated_ms, now) !== date) return false;
      if (!q) return true;
      return (
        e.text.toLowerCase().includes(q) ||
        e.stream_title.toLowerCase().includes(q) ||
        (e.section ?? "").toLowerCase().includes(q) ||
        e.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [entries, query, kind, tag, date, now]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    let y = 0;
    const seenOrder: string[] = [];
    const groups = new Map<string, ThoughtEntry[]>();
    let labelOf: (e: ThoughtEntry) => string = (e) => e.stream_title;
    if (groupBy === "stream") labelOf = (e) => e.stream_title;
    else if (groupBy === "section") labelOf = (e) => e.section ?? "No section";
    else if (groupBy === "kind") labelOf = (e) => kindLabel(e.kind);
    else labelOf = (e) => DATE_LABELS[dateBucket(e.updated_ms, now)];
    for (const e of filtered) {
      const label = labelOf(e);
      if (!groups.has(label)) {
        groups.set(label, []);
        seenOrder.push(label);
      }
      groups.get(label)?.push(e);
    }
    for (const label of seenOrder) {
      const items = groups.get(label) ?? [];
      out.push({ type: "head", key: `h:${label}`, y, h: HEAD_H, label, count: items.length });
      y += HEAD_H;
      for (const e of items) {
        out.push({ type: "item", key: e.id, y, h: ROW_H, entry: e });
        y += ROW_H;
      }
    }
    return out;
  }, [filtered, groupBy, now]);

  const total = rows.length ? rows[rows.length - 1].y + rows[rows.length - 1].h : 0;

  const windowed = useMemo(() => {
    if (!rows.length) return { start: 0, end: 0 };
    const from = scrollTop - OVERSCAN * ROW_H;
    const to = scrollTop + viewH + OVERSCAN * ROW_H;
    let lo = 0;
    let hi = rows.length - 1;
    let start = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = rows[mid];
      if (r.y + r.h < from) lo = mid + 1;
      else {
        start = mid;
        hi = mid - 1;
      }
    }
    let end = start;
    while (end < rows.length && rows[end].y < to) end++;
    return { start, end };
  }, [rows, scrollTop, viewH]);

  const openThought = useCallback(
    (entry: ThoughtEntry) => {
      requestBlockFocus(entry.note_id, entry.id);
      app.openNote(entry.note_id);
    },
    [app],
  );

  const onScroll = useCallback(() => {
    const el = listRef.current;
    if (el) setScrollTop(el.scrollTop);
  }, []);

  const resetFilters = () => {
    setKind("all");
    setTag("all");
    setDate("all");
    setQuery("");
  };

  const filteredCount = filtered.length;
  const totalCount = entries?.length ?? 0;
  const activeFilters = (kind !== "all" ? 1 : 0) + (tag !== "all" ? 1 : 0) + (date !== "all" ? 1 : 0);
  const anyFilter = activeFilters > 0 || query.trim().length > 0;

  return (
    <div className="tp" data-testid="thoughts-panel">
      <div className="tp-top">
        <div className="tp-search">
          <input
            type="search"
            value={query}
            placeholder="Search notes…"
            aria-label="Search notes"
            data-testid="thoughts-search"
            onChange={(e) => setQuery(e.target.value)}
          />
          {anyFilter && (
            <button type="button" className="tp-clear" onClick={resetFilters} data-testid="thoughts-clear">
              Clear
            </button>
          )}
          <button
            type="button"
            className={`tp-filters-toggle ${showFilters || activeFilters > 0 ? "on" : ""}`}
            data-testid="thoughts-filters-toggle"
            aria-expanded={showFilters}
            onClick={() => setShowFilters((v) => !v)}
            title="Narrow the library by kind, date or tag"
          >
            Filter
            {activeFilters > 0 && <i>{activeFilters}</i>}
          </button>
        </div>
        <div className="tp-bar">
          <span className="tp-count" data-testid="thoughts-count" title={`${filteredCount} of ${totalCount} notes`}>
            {entries === null ? "Gathering notes…" : `${filteredCount} of ${totalCount}`}
          </span>
          <div className="tp-groupseg" role="group" aria-label="Group notes by">
            {(["stream", "section", "kind", "date"] as GroupBy[]).map((g) => (
              <button
                key={g}
                type="button"
                className={`tp-seg ${groupBy === g ? "on" : ""}`}
                data-testid={`thoughts-group-${g}`}
                onClick={() => setGroupBy(g)}
                title={`Group by ${g}`}
              >
                {g}
              </button>
            ))}
          </div>
        </div>
        {showFilters && (
          <div className="tp-filters" data-testid="thoughts-filters">
            <div className="tp-facets tp-kinds" role="group" aria-label="Filter by kind">
              <span className="tp-facet-label">kind</span>
              <button type="button" className={`tp-chip ${kind === "all" ? "on" : ""}`} onClick={() => setKind("all")}>
                any
              </button>
              {kindsPresent.map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`tp-chip ${kind === k ? "on" : ""}`}
                  data-testid={`thoughts-kind-${k}`}
                  onClick={() => setKind(kind === k ? "all" : k)}
                >
                  {kindLabel(k)}
                </button>
              ))}
            </div>
            <div className="tp-facets" role="group" aria-label="Filter by date">
              <span className="tp-facet-label">when</span>
              <button type="button" className={`tp-chip ${date === "all" ? "on" : ""}`} onClick={() => setDate("all")}>
                any
              </button>
              {(["today", "week", "month", "older"] as Exclude<DateKey, "all">[]).map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`tp-chip ${date === d ? "on" : ""}`}
                  data-testid={`thoughts-date-${d}`}
                  onClick={() => setDate(date === d ? "all" : d)}
                >
                  {DATE_LABELS[d]}
                </button>
              ))}
            </div>
            {tags.length > 0 && (
              <div className="tp-facets" role="group" aria-label="Filter by tag">
                <span className="tp-facet-label">tags</span>
                <button type="button" className={`tp-chip ${tag === "all" ? "on" : ""}`} onClick={() => setTag("all")}>
                  all
                </button>
                {tags.map(([t, n]) => (
                  <button
                    key={t}
                    type="button"
                    className={`tp-chip ${tag === t ? "on" : ""}`}
                    data-testid={`thoughts-tag-${t}`}
                    onClick={() => setTag(tag === t ? "all" : t)}
                  >
                    {t}
                    <i>{n}</i>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="tp-list" ref={listRef} onScroll={onScroll} data-testid="thoughts-list" onMouseLeave={() => setHover(null)}>
        {entries === null ? (
          <div className="tp-empty">Gathering notes…</div>
        ) : rows.length === 0 ? (
          <div className="tp-empty">
            {totalCount === 0
              ? "No notes yet. Write one in a stream and it lands here."
              : "No note matches these filters."}
          </div>
        ) : (
          <div className="tp-vlist" style={{ height: total }}>
            {rows.slice(windowed.start, windowed.end).map((row) => {
              if (row.type === "head") {
                return (
                  <div key={row.key} className="tp-head" style={{ top: row.y, height: row.h }} data-testid="thoughts-heading">
                    <span className="tp-head-name">{row.label}</span>
                    <span className="tp-head-count">{row.count}</span>
                  </div>
                );
              }
              const e = row.entry as ThoughtEntry;
              const k = blockKind({ text: e.text }) ?? e.kind;
              const linkCount = e.links.length + e.backlinks.length;
              return (
                <div
                  key={row.key}
                  className="tp-row"
                  data-testid="thought-row"
                  data-thought-id={e.id}
                  data-thought-kind={e.kind}
                  data-stream={e.stream_title}
                  style={{ top: row.y, height: row.h }}
                  tabIndex={0}
                  role="button"
                  onClick={() => openThought(e)}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" || ev.key === " ") {
                      ev.preventDefault();
                      openThought(e);
                    }
                  }}
                  onMouseEnter={(ev) => {
                    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
                    setHover({ entry: e, x: r.right + 10, y: Math.min(r.top, window.innerHeight - 280) });
                  }}
                >
                  <div className="tp-row-text">{contentOf(e.text)}</div>
                  <div className="tp-row-meta">
                    <span className={`tp-kind tp-kind-${e.kind}`}>{kindLabel((k as BlockKindName) ?? e.kind)}</span>
                    <span className="tp-stream">{e.stream_title}</span>
                    {e.section && <span className="tp-section">· {e.section}</span>}
                    {linkCount > 0 && (
                      <span className="tp-links" title={`${e.links.length} links · ${e.backlinks.length} backlinks`}>
                        {linkCount} link{linkCount === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {hover && (
        <div
          className="tp-hover"
          data-testid="thought-neighbours"
          style={{ left: hover.x, top: Math.max(12, hover.y) }}
          role="tooltip"
        >
          <div className="tp-hover-head">
            <span>{hover.entry.stream_title}</span>
            {hover.entry.section && <span className="tp-hover-sec">· {hover.entry.section}</span>}
          </div>
          <div className="tp-hover-body">{contentOf(hover.entry.text)}</div>
          {(hover.entry.links.length > 0 || hover.entry.backlinks.length > 0) && (
            <div className="tp-hover-links">
              {hover.entry.links.map((l, i) => (
                <div key={`o${i}`} className="tp-hover-link out">
                  <span className="tp-hover-verb">{l.label}</span>
                  <span className="tp-hover-target">{l.target || "…"}</span>
                </div>
              ))}
              {hover.entry.backlinks.map((l, i) => (
                <div key={`i${i}`} className="tp-hover-link in">
                  <span className="tp-hover-verb">← {l.label}</span>
                  <span className="tp-hover-target">{l.target || "…"}</span>
                </div>
              ))}
            </div>
          )}
          {hover.entry.links.length === 0 && hover.entry.backlinks.length === 0 && (
            <div className="tp-hover-none">No neighbours yet</div>
          )}
        </div>
      )}
    </div>
  );
}

function contentOf(text: string): string {
  return text
    .replace(/!?\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_m, target: string, label: string) => label || target)
    .replace(/^[~?!+=/\\>]+\s*/, "")
    .replace(/^#+\s+/, "")
    .replace(/\*\*|__|`/g, "")
    .trim();
}
