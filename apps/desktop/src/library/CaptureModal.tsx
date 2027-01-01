// Field Sheet capture modal: template → OCR preview → verdict → commit.
// Nothing is written to a note until the commit button is pressed.

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../lib/icons";
import type { CaptureCommitResult, CaptureSheet, SheetBlock, SheetPaper } from "../lib/types";
import { useApp } from "../state/store";
import { blockKindHue, blockKindLabel, blockKindSigil, PAPER, SIGILS } from "./sheetTemplate";
import { errorText, pct } from "./ui";

interface Props {
  open: boolean;
  initial?: CaptureSheet | null;
  onClose: () => void;
  onChanged?: () => void;
}

const PAPERS: SheetPaper[] = ["a6", "a5", "a4"];

function confidenceHue(c: number): string {
  if (c >= 88) return "green";
  if (c >= 62) return "amber";
  return "rose";
}

export function CaptureModal({ open, initial, onClose, onChanged }: Props) {
  const app = useApp();
  const [paper, setPaper] = useState<SheetPaper>("a5");
  const [templates, setTemplates] = useState<Partial<Record<SheetPaper, string>>>({});
  const [capture, setCapture] = useState<CaptureSheet | null>(null);
  const [blocks, setBlocks] = useState<SheetBlock[]>([]);
  const [mode, setMode] = useState<"paste" | "upload" | "sample">("paste");
  const [pasteText, setPasteText] = useState("");
  const [sourceRef, setSourceRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<"new_note" | "note" | "think">("new_note");
  const [newTitle, setNewTitle] = useState("Field sheet");
  const [noteQuery, setNoteQuery] = useState("");
  const [noteId, setNoteId] = useState<string | null>(null);
  const [noteTitle, setNoteTitle] = useState<string | null>(null);
  const [committed, setCommitted] = useState<CaptureCommitResult | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBusy(false);
    setCommitted(null);
    setNoteQuery("");
    setNoteId(null);
    setNoteTitle(null);
    setTarget("new_note");
    setPasteText("");
    setSourceRef("");
    if (initial) {
      setCapture(initial);
      setBlocks((initial.parsed?.blocks ?? []).map((b) => ({ ...b })));
      setSourceRef(initial.source_ref ?? "");
      setNewTitle(initial.source_ref || "Field sheet");
    } else {
      setCapture(null);
      setBlocks([]);
    }
  }, [open, initial]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    if (!templates[paper]) {
      app.backend
        .sheetTemplate(paper)
        .then((svg) => {
          if (!cancelled) setTemplates((prev) => ({ ...prev, [paper]: svg }));
        })
        .catch(() => {
          /* template preview is optional */
        });
    }
    return () => {
      cancelled = true;
    };
  }, [open, paper, templates, app.backend]);

  const noteHits = useMemo(() => {
    const q = noteQuery.trim().toLowerCase();
    if (!q) return [];
    return app.notes
      .filter((n) => n.note_type !== "source" && !n.path.startsWith("notes/sources/"))
      .filter((n) => n.title.toLowerCase().includes(q))
      .slice(0, 6);
  }, [noteQuery, app.notes]);

  const stats = useMemo(() => {
    if (!blocks.length) return { avg: 0, low: 0 };
    const avg = blocks.reduce((a, b) => a + b.confidence, 0) / blocks.length;
    return { avg, low: blocks.filter((b) => b.low_confidence || b.facsimile).length };
  }, [blocks]);

  if (!open) return null;

  const svg = templates[paper];

  const runOcr = async (input: { image_base64?: string; filename?: string; text?: string }) => {
    setBusy(true);
    setError(null);
    try {
      const cap = await app.backend.captureOcr({
        ...input,
        source_ref: sourceRef.trim() || null,
      });
      setCapture(cap);
      setBlocks((cap.parsed?.blocks ?? []).map((b) => ({ ...b })));
      setSourceRef(cap.source_ref ?? "");
      setNewTitle(cap.source_ref || "Field sheet");
      onChanged?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const onPickFile = (file: File | undefined | null) => {
    if (!file) return;
    const name = file.name.toLowerCase();
    const isText = name.endsWith(".txt") || name.endsWith(".md") || name.endsWith(".markdown") || name.endsWith(".html") || name.endsWith(".htm");
    if (isText) {
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result ?? "");
        void runOcr({ text });
      };
      reader.onerror = () => setError("Could not read that file.");
      reader.readAsText(file);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result ?? "");
      void runOcr({ image_base64: data, filename: file.name });
    };
    reader.onerror = () => setError("Could not read that file.");
    reader.readAsDataURL(file);
  };

  const downloadTemplate = () => {
    if (!svg) return;
    const blob = new Blob([svg], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `aswattha-field-sheet-${paper}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    app.toast(`Field Sheet template (${PAPER[paper].label}) downloaded`, "ok");
  };

  const updateBlock = (idx: number, patch: Partial<SheetBlock>) => {
    setBlocks((prev) => prev.map((b, i) => (i === idx ? { ...b, ...patch } : b)));
  };

  const editText = (idx: number, text: string) => {
    setBlocks((prev) =>
      prev.map((b, i) => {
        if (i !== idx) return b;
        const touched = b.low_confidence || b.facsimile;
        return touched ? { ...b, text, confidence: 100, low_confidence: false, facsimile: false } : { ...b, text };
      }),
    );
  };

  const removeBlock = (idx: number) => setBlocks((prev) => prev.filter((_, i) => i !== idx));

  const addBlock = () =>
    setBlocks((prev) => [...prev, { kind: "plain", step: null, depth: 0, text: "", sigil: null, confidence: 100, low_confidence: false, facsimile: false, line_start: 0, line_end: 0 }]);

  const discard = async () => {
    if (capture) {
      try {
        await app.backend.captureDiscard(capture.id);
        onChanged?.();
        app.toast("Capture discarded — nothing was written", "info");
      } catch (e) {
        setError(errorText(e));
        return;
      }
    }
    onClose();
  };

  const commit = async () => {
    if (!capture) return;
    const clean = blocks
      .map((b) => ({ ...b, text: b.text.trim() }))
      .filter((b) => b.text.length > 0);
    if (!clean.length) {
      setError("Every block is empty — add or fix at least one before committing.");
      return;
    }
    if (target === "note" && !noteId) {
      setError("Pick the note to append to.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await app.backend.captureUpdateBlocks({ id: capture.id, blocks: clean });
      const res = await app.backend.captureCommit({
        capture_id: capture.id,
        target,
        note_id: target === "note" ? noteId : null,
        title: target === "new_note" ? newTitle.trim() || "Field sheet" : null,
        blocks: clean,
      });
      setCommitted(res);
      onChanged?.();
      void app.refreshAll();
      app.toast(
        target === "think" ? `Kept ${res.blocks_added} blocks as a thought` : `Committed ${res.blocks_added} blocks into “${res.note_title}”`,
        "ok",
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const finishOpen = () => {
    onClose();
    if (committed?.note_id) app.openNote(committed.note_id);
    else if (committed?.thought_id) app.openSurface("think");
  };

  const parsed = capture?.parsed ?? null;
  const warnings = parsed?.warnings ?? [];

  return createPortal(
    <div
      className="scrim show capture-scrim"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="capture-modal" role="dialog" aria-label="Capture a field sheet">
        <header className="cap-head">
          <div className="cap-title">
            <span className="cap-glyph">
              <Icon name="capture" size={16} />
            </span>
            <div>
              <div className="t-eyebrow">Field sheet capture</div>
              <h2>Paper in, blocks out — nothing lands until you say so.</h2>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close capture">
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="cap-body">
          {/* ── left: template ─────────────────────────────────────────── */}
          <section className="cap-col cap-template">
            <div className="cap-step">
              <span className="cap-num">1</span>
              <span>Print the sheet</span>
              <div className="seg cap-paper" role="tablist" aria-label="Paper size">
                {PAPERS.map((p) => (
                  <button key={p} className={paper === p ? "on" : ""} onClick={() => setPaper(p)} title={PAPER[p].label}>
                    {p.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <div className="tpl-frame">
              {svg ? (
                <div className="tpl-svg" dangerouslySetInnerHTML={{ __html: svg }} />
              ) : (
                <div className="tpl-loading">Rendering template…</div>
              )}
            </div>
            <div className="tpl-foot">
              <span className="tpl-size">
                {paper.toUpperCase()} · {PAPER[paper].w} × {PAPER[paper].h} mm
              </span>
              <button className="ui-btn ui-btn-secondary" onClick={downloadTemplate} disabled={!svg}>
                <Icon name="download" size={12} />
                Template SVG
              </button>
            </div>
            <div className="sigil-key">
              {SIGILS.map((s) => (
                <span key={s.kind} className={`sig-key k-${s.hue}`} title={s.meaning}>
                  <b>{s.sigil}</b>
                  {s.label}
                </span>
              ))}
            </div>
            <p className="cap-note">
              One sigil per block in the left gutter, branch ticks 1–3, one block per three ruled lines. The footer takes the source reference; the
              header takes the sheet code and date.
            </p>
          </section>

          {/* ── right: capture + verdict ───────────────────────────────── */}
          <section className="cap-col cap-flow">
            <div className="cap-step">
              <span className="cap-num">2</span>
              <span>Capture the page</span>
              {capture && (
                <button className="cap-reset" onClick={() => { setCapture(null); setBlocks([]); setCommitted(null); setError(null); }}>
                  <Icon name="refresh" size={12} />
                  Start over
                </button>
              )}
            </div>

            {committed ? (
              <div className="cap-committed">
                <span className="cap-ok">
                  <Icon name="check" size={20} />
                </span>
                <div className="cap-committed-title">
                  {committed.target_kind === "think" ? "Kept as a thought" : `Committed to “${committed.note_title ?? "note"}”`}
                </div>
                <div className="cap-committed-sub">
                  {committed.blocks_added} block{committed.blocks_added === 1 ? "" : "s"} written
                  {committed.target_kind === "note" ? " — existing block ids preserved" : committed.target_kind === "think" ? " — sigils kept as Markdown" : " — new quick note"}
                </div>
                <div className="cap-committed-actions">
                  <button className="ui-btn ui-btn-primary" onClick={finishOpen}>
                    {committed.target_kind === "think" ? "Open Think" : "Open note"}
                    <Icon name="arrowRight" size={12} />
                  </button>
                  <button className="ui-btn ui-btn-secondary" onClick={onClose}>
                    Done
                  </button>
                </div>
              </div>
            ) : !capture ? (
              <div className="cap-input">
                <div className="seg cap-modes" role="tablist" aria-label="Capture input">
                  <button className={mode === "paste" ? "on" : ""} onClick={() => setMode("paste")}>
                    Paste text
                  </button>
                  <button className={mode === "upload" ? "on" : ""} onClick={() => setMode("upload")}>
                    Upload sheet
                  </button>
                  <button className={mode === "sample" ? "on" : ""} onClick={() => setMode("sample")}>
                    Sample sheet
                  </button>
                </div>

                {mode === "paste" && (
                  <>
                    <textarea
                      className="cap-paste"
                      placeholder={"Paste a transcription of the sheet — sigils at the start of a line, two spaces per branch depth:\n\n? What does the spec have to name?\n> The invariant that must survive every edit.\n  + The measurement that proves it.\n\nSOURCE: spec.ma p.2"}
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                      rows={7}
                    />
                    <button className="ui-btn ui-btn-primary" disabled={busy || !pasteText.trim()} onClick={() => void runOcr({ text: pasteText })}>
                      {busy ? "Parsing…" : "Parse into blocks"}
                      <Icon name="arrowRight" size={12} />
                    </button>
                  </>
                )}

                {mode === "upload" && (
                  <div
                    className="cap-drop"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      onPickFile(e.dataTransfer.files?.[0]);
                    }}
                  >
                    <span className="cap-drop-icon">
                      <Icon name="upload" size={20} />
                    </span>
                    <div className="cap-drop-title">Drop a photo or scan of the sheet</div>
                    <div className="cap-drop-hint">PNG, JPG or WebP. OCR runs locally (ImageMagick + Tesseract) in the desktop app; text and Markdown files are read directly.</div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/*,.png,.jpg,.jpeg,.webp,.txt,.md,.markdown,.html,.htm"
                      className="sr-only"
                      onChange={(e) => {
                        onPickFile(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                    <button className="ui-btn ui-btn-secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
                      <Icon name="upload" size={12} />
                      {busy ? "Reading…" : "Choose a file"}
                    </button>
                  </div>
                )}

                {mode === "sample" && (
                  <div className="cap-sample">
                    <div className="cap-sample-text">
                      A filled A5 sheet from the planner thread: a question, a branch with a nested quick note line, a claim with evidence and contrast,
                      a definition, and a low-confidence line the demo marks as a facsimile so you can see the correction flow.
                    </div>
                    <button
                      className="ui-btn ui-btn-primary"
                      disabled={busy}
                      onClick={() =>
                        void runOcr(
                          app.backend.kind === "demo"
                            ? { image_base64: "demo-sample", filename: "sample-field-sheet.png" }
                            : { text: SAMPLE_TEXT },
                        )
                      }
                    >
                      {busy ? "Reading…" : "Read the sample sheet"}
                      <Icon name="arrowRight" size={12} />
                    </button>
                  </div>
                )}

                <label className="cap-field">
                  <span>Source reference (optional)</span>
                  <input type="text" placeholder="e.g. The Beginning of Infinity p.42" value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} />
                </label>
                {error && <div className="cap-error">{error}</div>}
              </div>
            ) : (
              <div className="cap-preview">
                <div className="cap-verdict">
                  <div className={`cap-conf k-${confidenceHue(stats.avg)}`}>
                    <span className="cap-conf-num">{Math.round(stats.avg)}</span>
                    <span className="cap-conf-label">confidence</span>
                  </div>
                  <div className="cap-verdict-body">
                    <div className="cap-verdict-line">
                      <b>{blocks.length}</b> blocks parsed
                      {stats.low > 0 ? (
                        <>
                          {" · "}
                          <span className="cap-low-count">{stats.low} need a human look</span>
                        </>
                      ) : (
                        " · every line above the confidence bar"
                      )}
                    </div>
                    <label className="cap-ref">
                      <span>SOURCE</span>
                      <input
                        type="text"
                        value={sourceRef}
                        placeholder="book / page / URL"
                        onChange={(e) => {
                          setSourceRef(e.target.value);
                          setCapture((prev) => (prev ? { ...prev, source_ref: e.target.value || null } : prev));
                        }}
                      />
                    </label>
                  </div>
                  {capture.facsimile && (
                    <span className="cap-facsimile-chip" title="Low-confidence blocks stay facsimiles until you edit them">
                      <Icon name="marker" size={12} />
                      facsimile
                    </span>
                  )}
                </div>

                {warnings.length > 0 && (
                  <div className="cap-warnings">
                    {warnings.map((w, i) => (
                      <div key={i} className="cap-warning">
                        <Icon name="spark" size={12} />
                        {w}
                      </div>
                    ))}
                  </div>
                )}

                <div className="cap-blocks">
                  {blocks.map((b, i) => {
                    const hue = blockKindHue(b.kind);
                    const sigil = blockKindSigil(b.kind, b.step);
                    const low = b.low_confidence || b.facsimile;
                    return (
                      <div key={i} className={`cap-block k-${hue} ${low ? "low" : ""}`}>
                        <div className="cap-block-rail">
                          <span className="cap-sigil" title={blockKindLabel(b.kind)}>
                            {sigil || "·"}
                          </span>
                          <select
                            className="cap-kind"
                            value={b.kind}
                            aria-label="Block kind"
                            onChange={(e) => {
                              const kind = e.target.value;
                              updateBlock(i, { kind, sigil: kind === "plain" ? null : blockKindSigil(kind, b.step) });
                            }}
                          >
                            <option value="plain">Plain</option>
                            {SIGILS.filter((s) => s.kind !== "step").map((s) => (
                              <option key={s.kind} value={s.kind}>
                                {s.label}
                              </option>
                            ))}
                            <option value="step">Step</option>
                          </select>
                        </div>
                        <div className="cap-block-main">
                          <textarea
                            className="cap-block-text"
                            value={b.text}
                            rows={Math.max(1, Math.min(4, Math.ceil(b.text.length / 58)))}
                            aria-label={`Block ${i + 1} text`}
                            onChange={(e) => editText(i, e.target.value)}
                          />
                          <div className="cap-block-meta">
                            <span className={`cap-block-depth d-${Math.min(b.depth, 4)}`}>depth {b.depth}</span>
                            <button className="cap-mini" onClick={() => updateBlock(i, { depth: Math.max(0, b.depth - 1) })} aria-label="Decrease depth">
                              −
                            </button>
                            <button className="cap-mini" onClick={() => updateBlock(i, { depth: Math.min(6, b.depth + 1) })} aria-label="Increase depth">
                              +
                            </button>
                            {low ? (
                              <span className="cap-fac-badge">
                                <Icon name="marker" size={12} />
                                facsimile · {Math.round(b.confidence)}% — edit to confirm
                              </span>
                            ) : (
                              <span className="cap-block-conf">{Math.round(b.confidence)}%</span>
                            )}
                            <button className="cap-block-del" onClick={() => removeBlock(i)} aria-label="Remove block">
                              <Icon name="trash" size={12} />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <button className="cap-add" onClick={addBlock}>
                  <Icon name="plus" size={12} />
                  Add a block
                </button>

                <div className="cap-step cap-verdict-step">
                  <span className="cap-num">3</span>
                  <span>Decide where it goes</span>
                </div>
                <div className="seg cap-targets" role="tablist" aria-label="Commit target">
                  <button className={target === "new_note" ? "on" : ""} onClick={() => setTarget("new_note")}>
                    <Icon name="note" size={12} />
                    New note
                  </button>
                  <button className={target === "note" ? "on" : ""} onClick={() => setTarget("note")}>
                    <Icon name="plus" size={12} />
                    Append to note
                  </button>
                  <button className={target === "think" ? "on" : ""} onClick={() => setTarget("think")}>
                    <Icon name="think" size={12} />
                    Think
                  </button>
                </div>

                {target === "new_note" && (
                  <label className="cap-field">
                    <span>Note title</span>
                    <input type="text" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Field sheet" />
                  </label>
                )}
                {target === "note" && (
                  <div className="cap-notepick">
                    {noteId ? (
                      <div className="cap-notepick-sel">
                        <Icon name="note" size={12} />
                        <span>{noteTitle}</span>
                        <button className="icon-btn sm" onClick={() => { setNoteId(null); setNoteTitle(null); }} aria-label="Clear note">
                          <Icon name="close" size={12} />
                        </button>
                      </div>
                    ) : (
                      <>
                        <input
                          type="text"
                          className="cap-note-search"
                          placeholder="Search notes to append to…"
                          value={noteQuery}
                          onChange={(e) => setNoteQuery(e.target.value)}
                        />
                        {noteHits.length > 0 && (
                          <div className="cap-note-hits">
                            {noteHits.map((n) => (
                              <button
                                key={n.id}
                                className="cap-note-hit"
                                onClick={() => {
                                  setNoteId(n.id);
                                  setNoteTitle(n.title);
                                }}
                              >
                                <Icon name="note" size={12} />
                                <span>{n.title}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
                {target === "think" && (
                  <div className="cap-think-hint">
                    The blocks go into the thought stream as sigil Markdown — branches, questions, claims and all.
                  </div>
                )}
                {error && <div className="cap-error">{error}</div>}

                <div className="cap-actions">
                  <button className="ui-btn ui-btn-secondary" onClick={() => void discard()} disabled={busy}>
                    Discard
                  </button>
                  <button className="ui-btn ui-btn-primary" onClick={() => void commit()} disabled={busy || blocks.length === 0}>
                    {busy ? "Committing…" : `Commit ${blocks.length} blocks`}
                    <Icon name="check" size={12} />
                  </button>
                </div>
                <div className="cap-footnote">
                  Preview only — the sheet stays in <code>.aswattha/captures.json</code> until you commit. {pct(capture.confidence / 100)} overall confidence.
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const SAMPLE_TEXT = `ID: FS-0412
DATE: 30 Dec 2026

? Why does the planner only feel trustworthy after a rewrite?

> The list is a claim about what matters next.
  ~ Rewriting is the test, not the output.

! A weekly review is a measurement, not a tidy-up.
  + It shows which claims survived the week.
  / Tidying without a measurement just moves the pile.

= Invariant: the thing that must survive every edit.
> The invariant is easier to name after you have broken it.

SOURCE: The Beginning of Infinity p.42

? What would make me notice that a note has gone stale?
~ A note with no incoming links is a note nobody is thinking with.
`;
