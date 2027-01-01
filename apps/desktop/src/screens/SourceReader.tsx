// Source reader — read the source, annotate, quote into notes, and watch the
// linguistic mirror (what of this source already lives in your own writing).

import { useEffect, useMemo, useRef, useState } from "react";
import { GrowthChart, MasteryRing, errorText, fmtAgo, fmtNum, kindMeta, pct, READING_HUE, READING_LABEL, useLoader } from "../library/ui";
import { Icon } from "../lib/icons";
import { ReaderShell } from "../components/reader/ReaderShell";
import { HighlightToolbar, type HighlightColorOption } from "../components/reader/HighlightToolbar";
import type { Annotation, MirrorTerm, PageImage, PdfPageLayout, ReadingState, SourceDNA, Transcript } from "../lib/types";
import { useApp } from "../state/store";
import { decoratePlain, useLexiconHighlight } from "../editor/lexiconDeco";
import "../styles/library.css";

function fmtMs(ms: number): string {
  const m = Math.floor(ms / 60000);
  const sec = Math.floor((ms % 60000) / 1000);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function charToByte(text: string, charIdx: number): number {
  return enc.encode(text.slice(0, Math.max(0, charIdx))).length;
}

function byteToChar(text: string, byteIdx: number): number {
  const bytes = enc.encode(text);
  return dec.decode(bytes.slice(0, Math.max(0, Math.min(bytes.length, byteIdx)))).length;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

interface Seg {
  text: string;
  ann?: Annotation;
}

function segmentsFor(text: string, anns: Annotation[]): Seg[] {
  const ranges = anns
    .map((a) => ({ s: clamp(byteToChar(text, a.start), 0, text.length), e: clamp(byteToChar(text, a.end), 0, text.length), a }))
    .filter((r) => r.e > r.s)
    .sort((x, y) => x.s - y.s || y.e - x.e);
  const segs: Seg[] = [];
  let cursor = 0;
  for (const r of ranges) {
    const from = Math.max(cursor, r.s);
    if (r.s > cursor) segs.push({ text: text.slice(cursor, r.s) });
    if (r.e > from) {
      segs.push({ text: text.slice(from, r.e), ann: r.a });
      cursor = r.e;
    }
  }
  if (cursor < text.length) segs.push({ text: text.slice(cursor) });
  return segs;
}

function elOf(node: Node): HTMLElement | null {
  if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement;
  return node.parentElement;
}

const COLORS: Array<{ id: string; label: string; varName: string }> = [
  { id: "amber", label: "Amber", varName: "var(--amber)" },
  { id: "sky", label: "Sky", varName: "var(--sky)" },
  { id: "green", label: "Green", varName: "var(--green)" },
  { id: "violet", label: "Violet", varName: "var(--violet)" },
  { id: "rose", label: "Rose", varName: "var(--rose)" },
];

const TOOLBAR_COLORS: HighlightColorOption[] = COLORS.map((c) => ({ id: c.id, label: c.label, hue: c.varName }));

const STATUS_META: Record<string, { label: string; hue: string }> = {
  metabolised: { label: "Metabolised", hue: "green" },
  encountered: { label: "Encountered", hue: "amber" },
  unmetabolised: { label: "Unmetabolised", hue: "dim" },
};

const ROLE_HUE: Record<string, string> = {
  claim: "rose",
  reason: "sky",
  evidence: "green",
  concession: "amber",
  conclusion: "violet",
};

interface SelectionState {
  blockId: string;
  startByte: number;
  endByte: number;
  quote: string;
  x: number;
  y: number;
  mode: "menu" | "note";
  noteText: string;
  color: string;
}


/** Map annotation quotes onto the PDF word boxes: consecutive normalised
 *  tokens in the page's word stream. Returns page → wordIndex → annotation. */
function pdfWordHits(layout: PdfPageLayout[], annotations: Annotation[]): Map<number, Map<number, Annotation>> {
  const out = new Map<number, Map<number, Annotation>>();
  const norm = (t: string) => (t.toLowerCase().match(/[a-z0-9]+/g) ?? []).join("");
  for (const ann of annotations) {
    const tokens = ann.quote.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    if (!tokens.length) continue;
    for (const pg of layout) {
      const words = pg.words.map((w) => norm(w.text));
      for (let i = 0; i + tokens.length <= words.length; i++) {
        let ok = true;
        for (let k = 0; k < tokens.length; k++) {
          if (words[i + k] !== tokens[k]) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        const m = out.get(pg.page) ?? new Map<number, Annotation>();
        for (let k = 0; k < tokens.length; k++) m.set(i + k, ann);
        out.set(pg.page, m);
        i += tokens.length - 1;
      }
    }
  }
  return out;
}

export function SourceReader({ sourceId, active }: { sourceId: string; active: boolean }) {
  const app = useApp();
  const lx = useLexiconHighlight(active);
  const detail = useLoader(() => app.backend.sourceGet(sourceId), [sourceId]);
  const [mirrorTick, setMirrorTick] = useState(0);
  const mirror = useLoader(() => app.backend.sourceMirror(sourceId), [sourceId, mirrorTick]);
  const [tab, setTab] = useState<"mirror" | "dna" | "notes">("mirror");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [expandedTerm, setExpandedTerm] = useState<string | null>(null);
  const [selectedAnn, setSelectedAnn] = useState<string | null>(null);
  const [editingAnn, setEditingAnn] = useState<string | null>(null);
  const [editNote, setEditNote] = useState("");
  const [sel, setSel] = useState<SelectionState | null>(null);
  const [progressPct, setProgressPct] = useState(0);
  const [busy, setBusy] = useState(false);
  const [layout, setLayout] = useState<PdfPageLayout[] | null>(null);
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [activeSeg, setActiveSeg] = useState<number | null>(null);
  const [plate, setPlate] = useState<PageImage | null>(null);
  const [chapter, setChapter] = useState(0);
  const mainRef = useRef<HTMLElement | null>(null);

  const spine = detail.data?.spine ?? [];
  const goChapter = (idx: number) => {
    setChapter(idx);
    const el = mainRef.current;
    if (!el || spine.length < 2) return;
    const frac = idx / (spine.length - 1);
    el.scrollTo({ top: frac * Math.max(0, el.scrollHeight - el.clientHeight), behavior: "smooth" });
  };

  const source = detail.data?.source ?? null;
  const blocks = detail.data?.blocks ?? [];
  const annotations = detail.data?.annotations ?? [];
  const pages = useMemo(() => {
    const out: { blocks: typeof blocks }[] = [];
    let cur: typeof blocks = [];
    let words = 0;
    for (const b of blocks) {
      const w = b.text.split(/\s+/).filter(Boolean).length;
      if (cur.length && words + w > 260) {
        out.push({ blocks: cur });
        cur = [];
        words = 0;
      }
      cur.push(b);
      words += w;
    }
    if (cur.length) out.push({ blocks: cur });
    return out;
  }, [blocks]);


  const dna = detail.data?.dna ?? null;

  useEffect(() => {
    if (source) setProgressPct(Math.round(source.progress * 100));
  }, [source?.progress, source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // W52 — page geometry: when the source has a PDF word-box layout, the reader
  // shows real pages (words placed by rect) instead of a text reflow.
  useEffect(() => {
    let alive = true;
    setLayout(null);
    void app.backend
      .sourcePdfLayout(sourceId)
      .then((pages) => {
        if (alive) setLayout(pages && pages.length ? pages : null);
      })
      .catch(() => {
        if (alive) setLayout(null);
      });
    return () => {
      alive = false;
    };
  }, [sourceId, app.backend]);

  // W52 — an audio source reads as its aligned transcript (timed lines).
  useEffect(() => {
    let alive = true;
    setTranscript(null);
    void app.backend
      .sourceTranscript(sourceId)
      .then((t) => {
        if (alive) setTranscript(t && t.segments.length ? t : null);
      })
      .catch(() => {
        if (alive) setTranscript(null);
      });
    return () => {
      alive = false;
    };
  }, [sourceId, app.backend]);

  // W64 — opened from a quote's locator chip: land on the page or transcript
  // passage the quote came from.
  const focusNonceRef = useRef<number | null>(null);
  const sourceFocus = app.sourceFocus;
  useEffect(() => {
    if (!sourceFocus || sourceFocus.sourceId !== sourceId) return;
    if (focusNonceRef.current === sourceFocus.nonce) return;
    if (detail.loading) return;
    focusNonceRef.current = sourceFocus.nonce;
    const host = mainRef.current;
    if (!host) return;
    if (sourceFocus.page != null) {
      const el = host.querySelector(`[data-page="${sourceFocus.page}"]`) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ block: "start", behavior: "auto" });
        el.classList.add("src-page-hit");
        window.setTimeout(() => el.classList.remove("src-page-hit"), 1400);
      } else {
        host.scrollTo({ top: 0 });
      }
    } else if (sourceFocus.startMs != null && transcript) {
      const at = transcript.segments.findIndex((seg) => seg.start_ms <= (sourceFocus.startMs ?? 0) && seg.end_ms > (sourceFocus.startMs ?? 0));
      setActiveSeg(at >= 0 ? at : null);
      const el = host.querySelector(`[data-start="${sourceFocus.startMs}"]`) as HTMLElement | null;
      if (el) el.scrollIntoView({ block: "center", behavior: "auto" });
    } else {
      host.scrollTo({ top: 0 });
    }
  }, [sourceFocus, sourceId, detail.loading, transcript]);

  // W52 — a source that *is* an image (a plate, a figure page) shows as the
  // picture it was, not as extracted text.
  useEffect(() => {
    let alive = true;
    setPlate(null);
    void app.backend
      .sourceImage(sourceId)
      .then((img) => {
        if (alive) setPlate(img && img.data_base64 ? img : null);
      })
      .catch(() => {
        if (alive) setPlate(null);
      });
    return () => {
      alive = false;
    };
  }, [sourceId, app.backend]);

  const pdfHits = useMemo(() => (layout ? pdfWordHits(layout, annotations) : null), [layout, annotations]);

  useEffect(() => {
    if (active) {
      detail.reload();
      setMirrorTick((t) => t + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const annsByBlock = useMemo(() => {
    const m = new Map<string, Annotation[]>();
    for (const a of annotations) {
      const list = m.get(a.block_id) ?? [];
      list.push(a);
      m.set(a.block_id, list);
    }
    return m;
  }, [annotations]);

  const m = mirror.data;

  const terms = useMemo(() => {
    if (!m) return [];
    const order: Record<string, number> = { metabolised: 0, encountered: 1, unmetabolised: 2 };
    return [...m.terms].sort(
      (a, b) =>
        order[a.status] - order[b.status] ||
        (a.kind === "phrase" ? 0 : 1) - (b.kind === "phrase" ? 0 : 1) ||
        b.source_count - a.source_count ||
        a.term.localeCompare(b.term),
    );
  }, [m]);

  const statusCounts = useMemo(() => {
    const c: Record<string, number> = { all: terms.length, metabolised: 0, encountered: 0, unmetabolised: 0 };
    for (const t of terms) c[t.status]++;
    return c;
  }, [terms]);

  if (detail.loading && !detail.data) {
    return <div className="reader-loading">Opening source…</div>;
  }
  if (!source) {
    return (
      <div className="reader-loading">
        <div>{detail.error ?? "Source not found."}</div>
        <button className="ui-btn ui-btn-secondary" onClick={() => app.openSurface("library")}>
          Back to Library
        </button>
      </div>
    );
  }

  const meta = kindMeta(source.kind);

  const reloadAll = () => {
    detail.reload();
  };

  const setReading = async (state: ReadingState) => {
    try {
      await app.backend.sourceSetReading({ id: sourceId, reading_state: state });
      reloadAll();
      app.toast(`Marked ${READING_LABEL[state].toLowerCase()}`, "ok");
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const commitProgress = async (pctValue: number) => {
    try {
      await app.backend.sourceSetReading({ id: sourceId, progress: pctValue / 100 });
      reloadAll();
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const rebuildDna = async () => {
    setBusy(true);
    try {
      await app.backend.sourceRebuildDna(sourceId);
      reloadAll();
      setMirrorTick((t) => t + 1);
      app.toast("DNA rebuilt against your current writing", "ok");
    } catch (e) {
      app.toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const deleteSource = async () => {
    if (!window.confirm(`Remove “${source.title}” from the library? Its stream and annotations are deleted.`)) return;
    try {
      await app.backend.sourceDelete(sourceId);
      app.closeTab(`source:${sourceId}`);
      app.openSurface("library");
      app.toast("Source removed", "info");
      void app.refreshAll();
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  // ----- selection & annotations --------------------------------------------

  const onMainMouseDown = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (!target.closest(".sel-pop")) setSel(null);
  };

  const onMainMouseUp = () => {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return;
    const range = s.getRangeAt(0);
    const startEl = elOf(range.startContainer)?.closest("[data-block-id]") as HTMLElement | null;
    const endEl = elOf(range.endContainer)?.closest("[data-block-id]") as HTMLElement | null;
    const quote = range.toString();
    if (!quote.trim()) return;
    let block: (typeof blocks)[number] | undefined;
    let startChar = 0;
    let startEndOverride: number | null = null;
    if (startEl && endEl && startEl === endEl) {
      const blockId = startEl.dataset.blockId;
      block = blockId ? blocks.find((b) => b.id === blockId) : undefined;
      if (!block) return;
      const pre = document.createRange();
      pre.selectNodeContents(startEl);
      pre.setEnd(range.startContainer, range.startOffset);
      startChar = pre.toString().length;
    } else {
      // W52 — page geometry: words are placed by rect, not wrapped in a block
      // element, so the selection is matched on its words (spacing and case
      // aside) to the block whose text it is.
      const normQuote = quote.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!normQuote) return;
      let hit: { block: (typeof blocks)[number]; start: number; end: number } | null = null;
      for (const b of blocks) {
        let norm = "";
        const map: number[] = [];
        for (let i = 0; i < b.text.length; i++) {
          const ch = b.text[i].toLowerCase();
          if (/[a-z0-9]/.test(ch)) {
            norm += ch;
            map.push(i);
          }
        }
        const k = norm.indexOf(normQuote);
        if (k >= 0) {
          hit = { block: b, start: map[k], end: map[k + normQuote.length - 1] + 1 };
          break;
        }
      }
      if (!hit) return;
      block = hit.block;
      startChar = hit.start;
      startEndOverride = hit.end;
    }
    const endChar = startEndOverride ?? startChar + quote.length;
    const startByte = charToByte(block.text, startChar);
    const endByte = charToByte(block.text, endChar);
    if (startByte >= endByte) return;
    const rect = range.getBoundingClientRect();
    const host = mainRef.current;
    const hostRect = host?.getBoundingClientRect();
    setSel({
      blockId: block.id,
      startByte,
      endByte,
      quote,
      x: hostRect ? rect.left - hostRect.left + host!.scrollLeft + rect.width / 2 : 120,
      y: hostRect ? rect.bottom - hostRect.top + host!.scrollTop + 8 : 120,
      mode: "menu",
      noteText: "",
      color: "amber",
    });
  };

  const finishSelection = () => {
    window.getSelection()?.removeAllRanges();
    setSel(null);
  };

  const saveHighlight = async (color: string) => {
    if (!sel) return;
    try {
      await app.backend.sourceAnnotate({
        source_id: sourceId,
        block_id: sel.blockId,
        start: sel.startByte,
        end: sel.endByte,
        quote: sel.quote,
        kind: "highlight",
        color,
      });
      finishSelection();
      reloadAll();
      app.toast("Highlighted", "ok");
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const saveNoteAnnotation = async () => {
    if (!sel) return;
    const note = sel.noteText.trim();
    if (!note) {
      app.toast("Write a comment first", "info");
      return;
    }
    try {
      await app.backend.sourceAnnotate({
        source_id: sourceId,
        block_id: sel.blockId,
        start: sel.startByte,
        end: sel.endByte,
        quote: sel.quote,
        kind: "note",
        note,
        color: sel.color,
      });
      finishSelection();
      reloadAll();
      setTab("notes");
      app.toast("Comment saved", "ok");
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  // W64 — quote a passage into the current stream as a Quote thought.
  const pageOfPassage = (blockId: string, text: string): number | null => {
    if (layout) {
      const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
      if (tokens.length) {
        for (const pg of layout) {
          const words = pg.words.map((w) => (w.text.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(""));
          for (let i = 0; i + tokens.length <= words.length; i++) {
            let ok = true;
            for (let k = 0; k < tokens.length; k++) {
              if (words[i + k] !== tokens[k]) {
                ok = false;
                break;
              }
            }
            if (ok) return pg.page;
          }
        }
      }
    }
    const pi = pages.findIndex((pg) => pg.blocks.some((b) => b.id === blockId));
    return pi >= 0 ? pi + 1 : null;
  };

  const quotePassage = async (blockId: string, start: number, end: number, text: string) => {
    const passage = text.trim();
    if (!passage) return;
    const page = pageOfPassage(blockId, passage);
    const res = await app.quoteIntoStream({
      text: passage,
      source: { source_id: sourceId, page, label: page ? `p. ${page}` : null },
      sourceTitle: source?.title,
      annotation: { block_id: blockId, start, end },
    });
    if (res) {
      finishSelection();
      reloadAll();
      setMirrorTick((t) => t + 1);
      void app.refreshAll();
    }
  };

  const quoteSegment = async (seg: { start_ms: number; end_ms: number; text: string }) => {
    setActiveSeg(transcript ? transcript.segments.findIndex((x) => x.start_ms === seg.start_ms) : null);
    await app.quoteIntoStream({
      text: seg.text.trim(),
      source: { source_id: sourceId, start_ms: seg.start_ms, end_ms: seg.end_ms, label: fmtMs(seg.start_ms) },
      sourceTitle: source?.title,
    });
    reloadAll();
    setMirrorTick((t) => t + 1);
  };

  const deleteAnnotation = async (annId: string) => {
    try {
      await app.backend.sourceDeleteAnnotation({ source_id: sourceId, annotation_id: annId });
      if (selectedAnn === annId) setSelectedAnn(null);
      reloadAll();
      app.toast("Annotation removed", "info");
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const setAnnotationColor = async (annId: string, color: string) => {
    try {
      await app.backend.sourceUpdateAnnotation({ source_id: sourceId, annotation_id: annId, color });
      reloadAll();
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const startEditNote = (ann: Annotation) => {
    setEditingAnn(ann.id);
    setEditNote(ann.note ?? "");
  };

  const saveEditedNote = async (annId: string) => {
    const note = editNote.trim();
    if (!note) {
      app.toast("A comment annotation needs some words", "info");
      return;
    }
    try {
      await app.backend.sourceUpdateAnnotation({ source_id: sourceId, annotation_id: annId, note });
      setEditingAnn(null);
      setEditNote("");
      reloadAll();
      app.toast("Comment updated", "ok");
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const useTerm = (term: MirrorTerm) => {
    app.openSurface("think", `Use “${term.term}” in my own words: `);
  };

  const shownTerms = statusFilter === "all" ? terms : terms.filter((t) => t.status === statusFilter);

  return (
    <ReaderShell
      eyebrow={`Library · ${meta.label}`}
      title={source.title}
      byline={`${source.author ? source.author : "Unknown author"}${source.year ? ` · ${source.year}` : ""} · added ${fmtAgo(source.added_at)} · ${fmtNum(source.words)} words · ${fmtNum(source.chunks)} sentences${source.shelf_id ? ` · ${detail.data?.shelves.find((s) => s.id === source.shelf_id)?.name ?? "Shelf"}` : ""}`}
      percent={progressPct}
      chapters={spine.length > 1 ? spine.map((c) => ({ index: c.index, title: c.title })) : undefined}
      current={chapter}
      onSelectChapter={goChapter}
      onClose={() => app.openSurface("library")}
      closeLabel="Library"
      actions={
        <>
          <div className="seg reader-state" role="tablist" aria-label="Reading state">
            {(["unread", "reading", "finished", "abandoned"] as ReadingState[]).map((st) => (
              <button
                key={st}
                className={source.reading_state === st ? `on hue-${READING_HUE[st]}` : ""}
                onClick={() => void setReading(st)}
                title={READING_LABEL[st]}
              >
                {READING_LABEL[st]}
              </button>
            ))}
          </div>
          <button className="icon-btn" title="Rebuild DNA" aria-label="Rebuild DNA" onClick={() => void rebuildDna()} disabled={busy}>
            <Icon name="refresh" size={16} />
          </button>
          <button className="icon-btn danger" title="Remove source" aria-label="Remove source" onClick={() => void deleteSource()}>
            <Icon name="trash" size={16} />
          </button>
          <div className="src-progress" title="Drag to record where you stopped">
            <input
              type="range"
              min={0}
              max={100}
              value={progressPct}
              aria-label="Reading progress"
              onChange={(e) => setProgressPct(Number(e.target.value))}
              onMouseUp={() => void commitProgress(progressPct)}
              onTouchEnd={() => void commitProgress(progressPct)}
              onKeyUp={() => void commitProgress(progressPct)}
            />
            <span className="reader-progress-val">{progressPct}% read</span>
          </div>
        </>
      }
      rail={
        <aside className="reader-rail" aria-label="Source intelligence">
          <div className="rail-tabs">
            <div className="rail-seg ui-seg" role="tablist" aria-label="Source panel">
              <button className={`rail-tab ui-seg-item ${tab === "mirror" ? "on active" : ""}`} role="tab" aria-selected={tab === "mirror"} onClick={() => setTab("mirror")}>
                <Icon name="spark" size={16} />
                Mirror
              </button>
              <button className={`rail-tab ui-seg-item ${tab === "dna" ? "on active" : ""}`} role="tab" aria-selected={tab === "dna"} onClick={() => setTab("dna")}>
                <Icon name="layers" size={16} />
                DNA
              </button>
              <button className={`rail-tab ui-seg-item ${tab === "notes" ? "on active" : ""}`} role="tab" aria-selected={tab === "notes"} onClick={() => setTab("notes")}>
                <Icon name="marker" size={16} />
                Annotations
                {annotations.length > 0 && <span className="rtab-count ui-seg-count">{annotations.length}</span>}
              </button>
            </div>
          </div>

          <div className="rail-body">
            {tab === "mirror" && (
              <>
                {mirror.loading && !m ? (
                  <div className="rail-loading">Mirroring against your notes…</div>
                ) : !m ? (
                  <div className="rail-loading">{mirror.error ?? "Mirror unavailable."}</div>
                ) : (
                  <>
                    <div className="mirror-hero">
                      <MasteryRing value={m.coverage} size={72} stroke={5} color="var(--green)">
                        <b>{Math.round(m.coverage * 100)}%</b>
                      </MasteryRing>
                      <div className="mirror-hero-text">
                        <div className="mirror-hero-title">Linguistic mirror</div>
                        <div className="mirror-hero-sub">
                          {m.phrase_metabolised} of {m.phrase_total} key phrases from this source already live in your own notes.
                        </div>
                      </div>
                    </div>
                    <div className="mirror-metrics">
                      <div className="mirror-metric">
                        <b>
                          {m.phrase_metabolised}/{m.phrase_total}
                        </b>
                        <span>phrases in your writing</span>
                      </div>
                      <div className="mirror-metric">
                        <b>
                          {m.word_metabolised}/{m.word_total}
                        </b>
                        <span>rare words used</span>
                      </div>
                      <div className="mirror-metric">
                        <b>{pct(m.overall_coverage)}</b>
                        <span>overall overlap</span>
                      </div>
                    </div>

                    <div className="mirror-legend">
                      {(["metabolised", "encountered", "unmetabolised"] as const).map((st) => (
                        <button
                          key={st}
                          className={`legend-chip hue-${STATUS_META[st].hue} ${statusFilter === st ? "on" : ""}`}
                          onClick={() => setStatusFilter(statusFilter === st ? "all" : st)}
                        >
                          <i />
                          {STATUS_META[st].label}
                          <b>{statusCounts[st] ?? 0}</b>
                        </button>
                      ))}
                    </div>
                    <div className="mirror-legend-note">
                      Metabolised: you wrote it yourself · Encountered: it appears in your literature streams or quotes · Unmetabolised: only in the source so far.
                    </div>

                    {m.sections.length > 1 && (
                      <div className="mirror-sections">
                        {m.sections.map((sec) => (
                          <div key={sec.section} className="mirror-section">
                            <div className="mirror-section-top">
                              <span>{sec.section}</span>
                              <em>
                                {sec.phrase_metabolised}/{sec.phrase_total}
                              </em>
                            </div>
                            <div className="mirror-section-bar">
                              <span style={{ width: `${Math.round(sec.coverage * 100)}%` }} />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="mirror-terms">
                      {shownTerms.length === 0 && <div className="rail-empty">No terms in this state.</div>}
                      {shownTerms.map((t) => {
                        const metaSt = STATUS_META[t.status];
                        const open = expandedTerm === t.term;
                        return (
                          <div key={t.term} className={`mterm hue-${metaSt.hue} ${open ? "open" : ""}`}>
                            <button className="mterm-head" onClick={() => setExpandedTerm(open ? null : t.term)}>
                              <i className="mterm-dot" />
                              <span className="mterm-term">{t.term}</span>
                              <span className="mterm-kind">{t.kind}</span>
                              <span className="mterm-counts">
                                {t.own_count > 0 && <b className="own">×{t.own_count} yours</b>}
                                {t.encountered_count > 0 && <b className="enc">×{t.encountered_count} met</b>}
                                <em>src ×{t.source_count}</em>
                              </span>
                              <Icon name={open ? "chevronUp" : "chevronDown"} size={12} />
                            </button>
                            {open && (
                              <div className="mterm-body">
                                {t.first_own_note_title && (
                                  <div className="mterm-first">
                                    First written in <b>{t.first_own_note_title}</b>
                                    {t.first_own_at ? ` · ${fmtAgo(t.first_own_at)}` : ""}
                                  </div>
                                )}
                                {t.contexts.length === 0 && <div className="mterm-noctx">Not in any note yet — only the source has it.</div>}
                                {t.contexts.map((c, i) => (
                                  <div key={i} className={`mctx kind-${c.kind}`}>
                                    <div className="mctx-top">
                                      <span className="mctx-kind">{c.kind === "own" ? "your note" : c.kind === "literature" ? "literature" : "quote"}</span>
                                      <span className="mctx-title">{c.note_title}</span>
                                    </div>
                                    <div className="mctx-snippet">{c.snippet}</div>
                                    <button className="mctx-open" onClick={() => app.openNote(c.note_id)}>
                                      Open note
                                      <Icon name="arrowRight" size={12} />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="mirror-nudge">
                      <div className="t-eyebrow">
                        <Icon name="sprout" size={12} />
                        Worth metabolising
                      </div>
                      {m.nudge.length === 0 ? (
                        <div className="rail-empty">Every key phrase has reached your own writing. Nothing left to nudge.</div>
                      ) : (
                        <>
                          <div className="mirror-nudge-hint">Phrases the source leans on that you haven&apos;t used in your own words yet.</div>
                          <div className="nudge-list">
                            {m.nudge.slice(0, 5).map((t) => (
                              <div key={t.term} className="nudge-row">
                                <div className="nudge-term">
                                  <span>{t.term}</span>
                                  <em>
                                    {t.kind} · ×{t.source_count}
                                  </em>
                                </div>
                                <button className="ui-btn ui-btn-secondary" onClick={() => useTerm(t)}>
                                  Use it
                                  <Icon name="arrowRight" size={12} />
                                </button>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>

                    <div className="mirror-growth">
                      <div className="t-eyebrow">
                        <Icon name="sprout" size={12} />
                        Vocabulary growth
                      </div>
                      <GrowthChart points={m.vocabulary_growth} height={96} />
                    </div>
                  </>
                )}
              </>
            )}

            {tab === "dna" && (dna ? <DnaPanel dna={dna} /> : <div className="rail-loading">Computing DNA…</div>)}

            {tab === "notes" && (
              <>
                {annotations.length === 0 ? (
                  <div className="rail-empty big">
                    No annotations yet. Select any sentence in the reading pane to highlight it, attach a comment, or quote it straight into a literature stream.
                  </div>
                ) : (
                  <div className="ann-list">
                    {annotations
                      .slice()
                      .sort((a, b) => b.created_at - a.created_at)
                      .map((ann) => {
                        const color = ann.color ?? "accent";
                        const editing = editingAnn === ann.id;
                        return (
                          <div key={ann.id} className={`ann-card ${selectedAnn === ann.id ? "sel" : ""}`}>
                            <div className="ann-quote">
                              <span className={`ann-mark c-${color}`} />
                              “{ann.quote.length > 150 ? ann.quote.slice(0, 150) + "…" : ann.quote}”
                            </div>
                            <div className="ann-meta">
                              <span className={`ann-kind ${ann.kind}`}>{ann.kind === "note" ? "Comment" : "Highlight"}</span>
                              <span>{fmtAgo(ann.created_at)}</span>
                              <div className="ann-colors">
                                {COLORS.map((c) => (
                                  <button
                                    key={c.id}
                                    className={`swatch sm ${color === c.id ? "on" : ""}`}
                                    style={{ ["--sw" as string]: c.varName }}
                                    aria-label={`Colour ${c.label}`}
                                    onClick={() => void setAnnotationColor(ann.id, c.id)}
                                  />
                                ))}
                              </div>
                            </div>
                            {editing ? (
                              <div className="ann-edit">
                                <textarea autoFocus rows={3} value={editNote} onChange={(e) => setEditNote(e.target.value)} placeholder="Your comment…" />
                                <div className="ann-edit-actions">
                                  <button className="ui-btn ui-btn-secondary" onClick={() => { setEditingAnn(null); setEditNote(""); }}>
                                    Cancel
                                  </button>
                                  <button className="ui-btn ui-btn-primary" onClick={() => void saveEditedNote(ann.id)}>
                                    Save
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                {ann.note && <div className="ann-note">{ann.note}</div>}
                                <div className="ann-actions">
                                  <button className="ann-act" onClick={() => startEditNote(ann)}>
                                    <Icon name="note" size={12} />
                                    {ann.note ? "Edit comment" : "Add comment"}
                                  </button>
                                  <button
                                    className="ann-act"
                                    data-testid="ann-quote"
                                    onClick={() => void quotePassage(ann.block_id, ann.start, ann.end, ann.quote)}
                                  >
                                    <Icon name="quote" size={12} />
                                    Quote to stream
                                  </button>
                                  <button className="ann-act danger" aria-label="Delete annotation" onClick={() => void deleteAnnotation(ann.id)}>
                                    <Icon name="trash" size={12} />
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
              </>
            )}
          </div>
        </aside>
      }
    >
        <main className="reader-main" ref={mainRef} onMouseUp={onMainMouseUp} onMouseDown={onMainMouseDown}>
          {!transcript && plate && (
            <figure className="src-plate" data-testid="source-plate">
              <img
                className="src-plate-img"
                src={`data:${plate.mime};base64,${plate.data_base64}`}
                alt={source.title}
                draggable={false}
              />
              <figcaption className="src-plate-cap">
                <span className="src-plate-mark">Plate</span>
                <span className="src-plate-title">{source.title}</span>
                {source.author && <span className="src-plate-author">{source.author}</span>}
              </figcaption>
            </figure>
          )}
          {!transcript &&
            layout &&
            layout.map((pg) => {
              const hits = pdfHits?.get(pg.page);
              return (
                <article
                  className="src-page src-pdf-page"
                  data-testid="source-page"
                  data-page={pg.page}
                  data-mode="pdf"
                  key={`pdf-${pg.page}`}
                  style={{ ["--ar" as string]: `${pg.width} / ${pg.height}` }}
                >
                  <span className="src-pdf-words">
                    {pg.words.map((w, i) => {
                      const ann = hits?.get(i);
                      const style = {
                        left: `${(w.rect[0] / pg.width) * 100}%`,
                        top: `${(w.rect[1] / pg.height) * 100}%`,
                        height: `${(w.rect[3] / pg.height) * 100}%`,
                      };
                      return ann ? (
                        <mark
                          key={i}
                          className={`pdf-w hl hl-${ann.color ?? "accent"} ${ann.kind === "note" ? "hl-note" : ""} ${selectedAnn === ann.id ? "hl-sel" : ""}`}
                          title={ann.note ?? "Highlight"}
                          style={style}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedAnn(ann.id);
                            setTab("notes");
                          }}
                        >
                          {w.text}
                        </mark>
                      ) : (
                        <span key={i} className="pdf-w" style={style}>
                          {w.text}
                        </span>
                      );
                    })}
                  </span>
                  <footer className="src-page-num">{pg.page}</footer>
                </article>
              );
            })}
          {transcript && (
            <section className="src-transcript" data-testid="source-transcript" aria-label="Transcript">
              <div className="src-transcript-head">
                <span className="t-eyebrow">Transcript</span>
                <span className="src-transcript-count">{transcript.segments.length} passages</span>
              </div>
              {transcript.segments.map((seg, i) => (
                <div
                  className={`src-seg ${activeSeg === i ? "on" : ""}`}
                  key={`${seg.start_ms}-${i}`}
                  data-testid="transcript-seg"
                  data-start={seg.start_ms}
                >
                  <span className="src-seg-time">{fmtMs(seg.start_ms)}</span>
                  <p className="src-seg-text">{seg.text}</p>
                  <button
                    type="button"
                    className="src-seg-quote"
                    data-testid="transcript-quote"
                    title="Quote this into your stream"
                    onClick={() => void quoteSegment(seg)}
                  >
                    <Icon name="quote" size={12} />
                    Quote
                  </button>
                </div>
              ))}
            </section>
          )}
          {!layout && !transcript &&
            pages.map((pg, pi) => (
            <article className="src-page" data-testid="source-page" data-page={pi + 1} key={pi}>
              <header className="src-page-head">
                <span className="src-page-title">{source.title}</span>
                {source.author && <span className="src-page-author">{source.author}</span>}
              </header>
              {pg.blocks.map((b) => {
                const anns = annsByBlock.get(b.id) ?? [];
                const segs = segmentsFor(b.text, anns);
                return (
                  <div key={b.id} className="reader-block" data-block-id={b.id}>
                    <p className="reader-para">
                  {segs.map((seg, i) =>
                    seg.ann ? (
                      <mark
                        key={i}
                        className={`hl hl-${seg.ann.color ?? "accent"} ${seg.ann.kind === "note" ? "hl-note" : ""} ${selectedAnn === seg.ann.id ? "hl-sel" : ""}`}
                        title={seg.ann.note ?? "Highlight"}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedAnn(seg.ann!.id);
                          setTab("notes");
                        }}
                      >
                        {seg.text}
                      </mark>
                    ) : lx.matcher ? (
                      <span key={i}>
                        {decoratePlain(seg.text, lx.matcher).map((p, j) =>
                          p.term ? (
                            <span
                              key={j}
                              className="lx-word"
                              data-tip={lx.matcher!.tip(p.term)}
                              data-lx={p.term.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                lx.openWord(p.term!.id);
                              }}
                            >
                              {p.text}
                            </span>
                          ) : (
                            <span key={j}>{p.text}</span>
                          ),
                        )}
                      </span>
                    ) : (
                      <span key={i}>{seg.text}</span>
                    ),
                  )}
                    </p>
                  </div>
                );
              })}
              <footer className="src-page-num">{pi + 1}</footer>
            </article>
          ))}

          {sel && sel.mode === "menu" && (
            <div className="src-sel-bar" style={{ position: "absolute", left: sel.x, top: sel.y, transform: "translateX(-50%)", zIndex: 60 }} onMouseDown={(e) => e.stopPropagation()}>
              <HighlightToolbar
                x={0}
                y={0}
                colors={TOOLBAR_COLORS}
                label="Highlight or annotate selection"
                onPick={(c) => void saveHighlight(c)}
                onCancel={() => setSel(null)}
                actions={[
                  { id: "note", label: "Comment", icon: <Icon name="note" size={12} />, onRun: () => setSel({ ...sel, mode: "note" }) },
                  { id: "quote", label: "Quote to stream", icon: <Icon name="quote" size={12} />, onRun: () => void quotePassage(sel.blockId, sel.startByte, sel.endByte, sel.quote) },
                ]}
              />
            </div>
          )}
          {sel && sel.mode === "note" && (
            <div className="sel-pop note-mode" style={{ left: sel.x, top: sel.y }} onMouseDown={(e) => e.stopPropagation()}>
              <div className="sel-quote">“{sel.quote.length > 80 ? sel.quote.slice(0, 80) + "…" : sel.quote}”</div>
              <textarea
                autoFocus
                rows={3}
                placeholder="What does this line make you think?"
                value={sel.noteText}
                onChange={(e) => setSel({ ...sel, noteText: e.target.value })}
              />
              <div className="sel-row sel-note-foot">
                <div className="sel-colors">
                  {COLORS.map((c) => (
                    <button
                      key={c.id}
                      className={`swatch sm ${sel.color === c.id ? "on" : ""}`}
                      style={{ ["--sw" as string]: c.varName }}
                      aria-label={`Comment colour ${c.label}`}
                      onClick={() => setSel({ ...sel, color: c.id })}
                    />
                  ))}
                </div>
                <div className="sel-actions">
                  <button className="sel-btn" onClick={() => setSel({ ...sel, mode: "menu" })}>
                    Back
                  </button>
                  <button className="sel-btn accent" onClick={() => void saveNoteAnnotation()}>
                    <Icon name="check" size={12} />
                    Save comment
                  </button>
                </div>
              </div>
            </div>
          )}
        </main>
    </ReaderShell>
  );
}

// ----- DNA panel ------------------------------------------------------------

function DnaPanel({ dna }: { dna: SourceDNA }) {
  const fp = dna.fingerprint;
  const maxScore = Math.max(1, ...dna.key_phrases.map((k) => k.score));
  const maxPerson = Math.max(1, fp.person.first, fp.person.second, fp.person.third);
  const maxTense = Math.max(1, fp.tense.past, fp.tense.present, fp.tense.future);
  const [openPhrase, setOpenPhrase] = useState<string | null>(null);
  const topPhrases = dna.key_phrases.slice(0, 12);
  return (
    <div className="dna">
      <div className="dna-stats">
        <div>
          <b>{fmtNum(dna.stats.paragraphs)}</b>
          <span>paragraphs</span>
        </div>
        <div>
          <b>{fmtNum(dna.stats.sentences)}</b>
          <span>sentences</span>
        </div>
        <div>
          <b>{fmtNum(dna.stats.words)}</b>
          <span>words</span>
        </div>
        <div>
          <b>{fmtNum(dna.stats.unique_words)}</b>
          <span>unique</span>
        </div>
        <div>
          <b>{fmtNum(dna.stats.key_phrases)}</b>
          <span>key phrases</span>
        </div>
        <div>
          <b>
            {dna.stats.clusters} · {dna.stats.chains}
          </b>
          <span>clusters · chains</span>
        </div>
      </div>

      <div className="dna-sec">
        <div className="t-eyebrow">Key phrases</div>
        <div className="kp-list">
          {topPhrases.map((kp) => {
            const open = openPhrase === kp.term;
            return (
              <div key={kp.term} className={`kp-row ${open ? "open" : ""}`}>
                <button className="kp-head" onClick={() => setOpenPhrase(open ? null : kp.term)}>
                  <span className="kp-term">{kp.term}</span>
                  <span className="kp-bar">
                    <i style={{ width: `${Math.max(6, (kp.score / maxScore) * 100)}%` }} />
                  </span>
                  <span className="kp-count">×{kp.count}</span>
                </button>
                {open && (
                  <div className="kp-body">
                    <span>score {kp.score.toFixed(2)}</span>
                    <span>tfidf {kp.tfidf.toFixed(2)}</span>
                    <span>paragraphs {[...new Set(kp.positions.map((p) => p.paragraph))].join(", ")}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="dna-sec">
        <div className="t-eyebrow">Vocabulary fingerprint</div>
        <div className="fp-facts">
          <div>
            <b>{fp.type_token_ratio.toFixed(2)}</b>
            <span>type/token ratio</span>
          </div>
          <div>
            <b>{fp.avg_sentence_length.toFixed(1)}</b>
            <span>words / sentence</span>
          </div>
          <div>
            <b>{fp.avg_word_length.toFixed(2)}</b>
            <span>letters / word</span>
          </div>
        </div>
        <div className="fp-block">
          <div className="fp-label">
            <span>Rare words</span>
            <em>
              {fp.hapax_count} hapax · {fp.rare_count} rare · {fp.common_count} common
            </em>
          </div>
          <div className="fp-chips">
            {fp.rare_words.slice(0, 14).map((r) => (
              <span key={r.word} className="fp-chip">
                {r.word}
                <b>{r.count}</b>
              </span>
            ))}
          </div>
        </div>
        {fp.connectives.length > 0 && (
          <div className="fp-block">
            <div className="fp-label">
              <span>Connectives</span>
              <em>how the argument joins up</em>
            </div>
            <div className="fp-chips">
              {fp.connectives.slice(0, 10).map((c) => (
                <span key={c.term} className="fp-chip sky">
                  {c.term}
                  <b>{c.count}</b>
                </span>
              ))}
            </div>
          </div>
        )}
        <div className="fp-block">
          <div className="fp-label">
            <span>Person</span>
            <em>first · second · third</em>
          </div>
          <div className="fp-bars">
            {(
              [
                ["first", fp.person.first],
                ["second", fp.person.second],
                ["third", fp.person.third],
              ] as const
            ).map(([label, val]) => (
              <div key={label} className="fp-bar-row">
                <span>{label}</span>
                <span className="fp-bar">
                  <i style={{ width: `${(val / maxPerson) * 100}%` }} />
                </span>
                <b>{val}</b>
              </div>
            ))}
          </div>
        </div>
        <div className="fp-block">
          <div className="fp-label">
            <span>Tense</span>
            <em>past · present · future</em>
          </div>
          <div className="fp-bars">
            {(
              [
                ["past", fp.tense.past],
                ["present", fp.tense.present],
                ["future", fp.tense.future],
              ] as const
            ).map(([label, val]) => (
              <div key={label} className="fp-bar-row">
                <span>{label}</span>
                <span className="fp-bar">
                  <i style={{ width: `${(val / maxTense) * 100}%` }} />
                </span>
                <b>{val}</b>
              </div>
            ))}
          </div>
        </div>
        <div className="fp-block">
          <div className="fp-label">
            <span>Punctuation</span>
          </div>
          <div className="fp-chips">
            <span className="fp-chip">? {fp.punctuation.question}</span>
            <span className="fp-chip">! {fp.punctuation.exclamation}</span>
            <span className="fp-chip">; {fp.punctuation.semicolon}</span>
            <span className="fp-chip">: {fp.punctuation.colon}</span>
            <span className="fp-chip">— {fp.punctuation.em_dash}</span>
            <span className="fp-chip">( ) {fp.punctuation.parenthesis}</span>
            <span className="fp-chip">, {fp.punctuation.comma}</span>
          </div>
        </div>
      </div>

      {dna.clusters.length > 0 && (
        <div className="dna-sec">
          <div className="t-eyebrow">Semantic clusters</div>
          <div className="cluster-list">
            {dna.clusters.map((c) => (
              <div key={c.id} className="cluster-card">
                <div className="cluster-top">
                  <span className="cluster-label">{c.label}</span>
                  <em>
                    {c.size} para{c.size === 1 ? "" : "s"}
                  </em>
                </div>
                <div className="fp-chips">
                  {c.terms.slice(0, 5).map((t) => (
                    <span key={t} className="fp-chip">
                      {t}
                    </span>
                  ))}
                </div>
                <div className="cluster-paras">¶ {c.paragraphs.join(" · ")}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {dna.chains.length > 0 && (
        <div className="dna-sec">
          <div className="t-eyebrow">Reasoning chains</div>
          <div className="chain-list">
            {dna.chains.map((ch) => (
              <div key={ch.section} className="chain-card">
                <div className="chain-section">{ch.section}</div>
                {ch.steps.map((s) => (
                  <div key={s.sentence_id} className={`chain-step hue-${ROLE_HUE[s.role] ?? "dim"}`}>
                    <span className="chain-role">{s.role}</span>
                    <span className="chain-text">{s.text}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
