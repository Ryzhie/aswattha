import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { STATE_HUE, STATE_LABEL, timeAgo } from "../lib/format";
import type { FlowDraft } from "../lib/types";
import {
  FLOW_TEMPLATES,
  buildFlowPreview,
  isStepAnswered,
  relationKindsFor,
  templateById,
  toCommitInput,
  type FlowPreview,
  type FlowStep,
  type FlowStepKind,
} from "../zettel/flowTemplates";
import { useApp } from "../state/store";

const REVIEW_STEP: FlowStep = {
  id: "__review",
  kind: "textarea",
  label: "Review & create",
  prompt: "Check what this will create. Nothing has been written yet.",
};

interface ActiveFlow {
  draftId: string | null;
  templateId: string;
  title: string;
  answers: Record<string, string>;
  step: number;
}

function PreviewBlock({ text }: { text: string }) {
  if (text.startsWith("# ")) return <h4 className="zt-preview-h">{text.slice(2)}</h4>;
  if (text.startsWith("> ")) return <blockquote className="zt-preview-q">{text.replace(/^> ?/gm, "")}</blockquote>;
  return <p className="zt-preview-p">{text}</p>;
}

export function FlowWizard() {
  const app = useApp();
  const { notes, backend } = app;
  const [drafts, setDrafts] = useState<FlowDraft[]>([]);
  const [active, setActive] = useState<ActiveFlow | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saveTimer = useRef<number | null>(null);
  const activeRef = useRef<ActiveFlow | null>(null);
  activeRef.current = active;

  const loadDrafts = useCallback(async () => {
    try {
      setDrafts(await backend.flowDrafts());
    } catch {
      setDrafts([]);
    }
  }, [backend]);

  useEffect(() => {
    void loadDrafts();
  }, [loadDrafts]);

  useEffect(
    () => () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    },
    [],
  );

  const template = active ? templateById(active.templateId) : undefined;
  const steps = useMemo(() => (template ? [...template.steps, REVIEW_STEP] : []), [template]);
  const stepIndex = active ? Math.min(active.step, Math.max(0, steps.length - 1)) : 0;
  const step = steps[stepIndex];
  const onReview = step?.id === "__review";

  const preview: FlowPreview | null = useMemo(() => {
    if (!template || !active) return null;
    return buildFlowPreview(template, active.title, active.answers, notes);
  }, [template, active, notes]);

  const persistDraft = useCallback(
    async (flow: ActiveFlow) => {
      if (!flow.templateId) return;
      const hasContent = flow.title.trim() !== "" || Object.values(flow.answers).some((v) => v.trim() !== "");
      if (!hasContent && !flow.draftId) return;
      setSavingDraft(true);
      try {
        const saved = await backend.flowDraftSave({
          id: flow.draftId ?? "",
          template_id: flow.templateId,
          title: flow.title,
          step: flow.step,
          answers: flow.answers,
          created_at: 0,
          updated_at: 0,
        });
        if (activeRef.current && activeRef.current.templateId === flow.templateId) {
          setActive((cur) => (cur ? { ...cur, draftId: saved.id } : cur));
        }
        void loadDrafts();
      } catch {
        /* a draft save failing never blocks the wizard */
      } finally {
        setSavingDraft(false);
      }
    },
    [backend, loadDrafts],
  );

  const update = useCallback(
    (patch: Partial<ActiveFlow>) => {
      setActive((cur) => {
        if (!cur) return cur;
        const next = { ...cur, ...patch };
        if (saveTimer.current) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => {
          saveTimer.current = null;
          void persistDraft(next);
        }, 350);
        return next;
      });
      setError(null);
    },
    [persistDraft],
  );

  const startTemplate = (templateId: string) => {
    setActive({ draftId: null, templateId, title: "", answers: {}, step: 0 });
    setError(null);
  };

  const resumeDraft = (d: FlowDraft) => {
    setActive({
      draftId: d.id,
      templateId: d.template_id,
      title: d.title,
      answers: { ...(d.answers ?? {}) },
      step: d.step,
    });
    setError(null);
  };

  const discardDraft = async (id: string) => {
    await backend.flowDraftDelete(id);
    void loadDrafts();
    app.toast("Draft discarded — no note was ever written");
  };

  const exitToTemplates = () => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      if (active) void persistDraft(active);
    }
    setActive(null);
    setError(null);
  };

  const setAnswer = (id: string, value: string) => {
    if (!active) return;
    update({ answers: { ...active.answers, [id]: value } });
  };

  const goStep = (idx: number) => {
    if (!active) return;
    update({ step: Math.max(0, Math.min(idx, steps.length - 1)) });
  };

  const next = () => {
    if (!active) return;
    if (onReview) {
      void commit(false);
    } else {
      goStep(stepIndex + 1);
    }
  };

  const skip = () => {
    if (!active || onReview) return;
    const nextAnswers = { ...active.answers };
    if (step.kind === "relation") {
      delete nextAnswers[`${step.id}:kind`];
      delete nextAnswers[`${step.id}:target`];
    } else {
      delete nextAnswers[step.id];
    }
    setActive((cur) => (cur ? { ...cur, answers: nextAnswers, step: Math.min(cur.step + 1, steps.length - 1) } : cur));
  };

  const commit = async (buildWithWhatIHave: boolean) => {
    if (!active || !preview || busy) return;
    if (!preview.title) {
      setError("Add a title before creating the note.");
      return;
    }
    if (!buildWithWhatIHave && preview.missing.length > 0) {
      setError(`Still missing: ${preview.missing.join(", ")}. Fill it in, skip it, or build with what you have.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (saveTimer.current) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const note = await backend.flowCommit(toCommitInput(preview, active.draftId));
      app.upsertNote(note);
      app.openNote(note.id);
      void app.refreshGraph();
      void app.refreshHome();
      void loadDrafts();
      app.toast(`Created “${note.title}” — nothing was written until now`, "ok");
      setActive(null);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e).replace(/^invalid argument: /, ""));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT")) return;
        e.preventDefault();
        if (onReview) void commit(false);
        else goStep(stepIndex + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, onReview, stepIndex, preview]);

  if (!active || !template || !preview || !step) {
    return (
      <div className="zt-screen wizard">
        <div className="zt-eyebrow zt-eyebrow-accent">GUIDED FLOW</div>
        <h1 className="zt-h1">Create a note with a flow</h1>
        <p className="zt-sub">
          Choose a type, answer its prompts, watch the note take shape. Nothing is written until the last step.
        </p>

        {drafts.length > 0 && (
          <section className="zt-section">
            <div className="zt-section-title">
              Unfinished drafts <span className="zt-count">{drafts.length}</span>
            </div>
            <div className="zt-draft-list">
              {drafts.map((d) => {
                const t = templateById(d.template_id);
                const answered = t ? t.steps.filter((s) => isStepAnswered(s, d.answers ?? {})).length : 0;
                const total = t ? t.steps.length : 0;
                return (
                  <div className="zt-draft" key={d.id}>
                    <div className="zt-draft-main">
                      <div className="zt-draft-title">{d.title.trim() || "Untitled draft"}</div>
                      <div className="zt-draft-meta">
                        {t?.name ?? d.template_id} · {answered} of {total} prompts answered · saved {timeAgo(d.updated_at)}
                      </div>
                    </div>
                    <div className="zt-draft-actions">
                      <button className="pill-ghost" onClick={() => void discardDraft(d.id)}>
                        Discard
                      </button>
                      <button className="pill-ink" onClick={() => resumeDraft(d)}>
                        Resume
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section className="zt-section">
          <div className="zt-section-title">Choose a type</div>
          <div className="zt-template-grid">
            {FLOW_TEMPLATES.map((t) => (
              <button key={t.id} className="zt-template" onClick={() => startTemplate(t.id)}>
                <div className="zt-template-top">
                  <span className="zt-phase">{t.phase}</span>
                  <span className="state-chip" data-s={STATE_HUE[t.state]}>
                    <i />
                    <span>{STATE_LABEL[t.state]}</span>
                  </span>
                </div>
                <div className="zt-template-name">{t.name}</div>
                <div className="zt-template-blurb">{t.blurb}</div>
                <div className="zt-template-foot">
                  {t.steps.length} prompt{t.steps.length === 1 ? "" : "s"} <span>→</span> creates a note at the end
                </div>
              </button>
            ))}
          </div>
        </section>
      </div>
    );
  }

  const currentAnswer = active.answers[step.id] ?? "";

  return (
    <div className="zt-screen wizard zt-wizard-active">
      <div className="zt-wizard-top">
        <button className="zt-back" onClick={exitToTemplates}>
          ← All flows
        </button>
        <div className="zt-wizard-title">
          <span className="zt-phase">{template.phase}</span>
          <b>{template.name}</b>
          <span className="state-chip" data-s={STATE_HUE[template.state]}>
            <i />
            <span>{STATE_LABEL[template.state]}</span>
          </span>
        </div>
        <span className="zt-draft-state">{savingDraft ? "Saving draft…" : active.draftId ? "Draft kept · not a note yet" : "Nothing written yet"}</span>
      </div>

      <div className="zt-stepper" role="tablist" aria-label="Flow steps">
        {steps.map((s, i) => (
          <button
            key={s.id}
            role="tab"
            aria-selected={i === stepIndex}
            className={`zt-step-dot ${i === stepIndex ? "on" : ""} ${i < stepIndex ? "done" : ""}`}
            onClick={() => goStep(i)}
            title={s.label}
          >
            <i />
            <span>{s.label}</span>
          </button>
        ))}
      </div>

      <div className="zt-wizard-grid">
        <div className="zt-wizard-main">
          <div className="zt-title-field">
            <label htmlFor="flow-title">Title</label>
            <input
              id="flow-title"
              type="text"
              value={active.title}
              placeholder="Name the note — it can change later"
              spellCheck={false}
              onChange={(e) => update({ title: e.target.value })}
            />
          </div>

          <div className="zt-step-card">
            <div className="zt-step-eyebrow">
              <span>
                {onReview ? "LAST STEP" : `STEP ${stepIndex + 1} OF ${steps.length - 1}`} · {step.label}
              </span>
              {!onReview && step.required && <em>required</em>}
              {!onReview && !step.required && <em className="optional">optional</em>}
            </div>
            <p className="zt-step-prompt">{step.prompt}</p>
            {!onReview && (
              <StepInput step={step} value={currentAnswer} answers={active.answers} onChange={setAnswer} />
            )}
            {!onReview && step.hint && <div className="zt-step-hint">{step.hint}</div>}
            {onReview && (
              <div className="zt-review-summary">
                {preview.missing.length > 0 ? (
                  <div className="zt-warn">
                    Still missing: {preview.missing.join(", ")}. Go back to fill them in, or build with what you have.
                  </div>
                ) : (
                  <div className="zt-ok">Every prompt is answered. Confirm to write the note.</div>
                )}
                <div className="zt-answers-list">
                  {template.steps.map((s) => (
                    <div className="zt-answer-row" key={s.id}>
                      <span>{s.label}</span>
                      <b>
                        {s.kind === "relation"
                          ? isStepAnswered(s, active.answers)
                            ? `${active.answers[`${s.id}:kind`]} → ${active.answers[`${s.id}:target`]}`
                            : "—"
                          : active.answers[s.id]?.trim() || "—"}
                      </b>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {error && <div className="zt-error">{error}</div>}
          </div>

          <div className="zt-wizard-foot">
            <button className="pill-ghost" disabled={stepIndex === 0} onClick={() => goStep(stepIndex - 1)}>
              Back
            </button>
            {!onReview && (
              <button className="zt-text-btn" onClick={skip}>
                Skip
              </button>
            )}
            <span className="zt-spacer" />
            {onReview ? (
              <>
                {preview.missing.length > 0 && (
                  <button className="pill-ghost" disabled={busy || !preview.title} onClick={() => void commit(true)}>
                    Build with what I have
                  </button>
                )}
                <button className="pill-ink" disabled={busy || !preview.title || preview.missing.length > 0} onClick={() => void commit(false)}>
                  {busy ? "Writing…" : "Confirm & create note"}
                </button>
              </>
            ) : (
              <button className="pill-ink" onClick={next}>
                {stepIndex === steps.length - 2 ? "Review →" : "Next →"}
              </button>
            )}
          </div>
        </div>

        <aside className="zt-wizard-side">
          <div className="zt-side-card">
            <div className="zt-side-label">Live preview · nothing written yet</div>
            <div className="zt-note-preview">
              <div className="zt-preview-title">{preview.title || "Untitled note"}</div>
              <div className="zt-preview-meta">
                <span className="state-chip" data-s={STATE_HUE[preview.state]}>
                  <i />
                  <span>{STATE_LABEL[preview.state]}</span>
                </span>
                {preview.tags.map((t) => (
                  <span className="tag" key={t}>
                    #{t}
                  </span>
                ))}
                <span className="zt-preview-path">{preview.pathHint}</span>
              </div>
              <div className="zt-preview-body">
                {preview.blocks.length === 0 ? (
                  <p className="zt-preview-empty">The note's body appears here as you answer.</p>
                ) : (
                  preview.blocks.map((b, i) => <PreviewBlock key={i} text={b} />)
                )}
              </div>
            </div>
          </div>

          <div className="zt-side-card">
            <div className="zt-side-label">What this will change</div>
            <ul className="zt-change-list">
              {preview.whatChanges.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
            {preview.warnings.map((w, i) => (
              <div className="zt-warn" key={i}>
                {w}
              </div>
            ))}
            {preview.missing.length > 0 && (
              <div className="zt-missing">Missing: {preview.missing.join(" · ")}</div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

function StepInput({
  step,
  value,
  answers,
  onChange,
}: {
  step: FlowStep;
  value: string;
  answers: Record<string, string>;
  onChange: (id: string, value: string) => void;
}) {
  const app = useApp();
  const kind: FlowStepKind = step.kind;
  if (kind === "textarea") {
    return (
      <textarea
        className="zt-step-textarea"
        rows={4}
        placeholder={step.placeholder}
        value={value}
        onChange={(e) => onChange(step.id, e.target.value)}
        autoFocus
      />
    );
  }
  if (kind === "select") {
    return (
      <select className="zt-step-input" value={value} onChange={(e) => onChange(step.id, e.target.value)}>
        <option value="">Choose…</option>
        {(step.options ?? []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }
  if (kind === "date") {
    return (
      <input
        className="zt-step-input"
        type="date"
        value={value}
        onChange={(e) => onChange(step.id, e.target.value)}
      />
    );
  }
  if (kind === "note") {
    return (
      <select className="zt-step-input" value={value} onChange={(e) => onChange(step.id, e.target.value)}>
        <option value="">Choose a note…</option>
        {app.notes.map((n) => (
          <option key={n.id} value={n.title}>
            {n.title}
          </option>
        ))}
      </select>
    );
  }
  if (kind === "relation") {
    const kinds = relationKindsFor(step);
    const kindVal = answers[`${step.id}:kind`] || kinds[0]?.id || "supports";
    const targetVal = answers[`${step.id}:target`] ?? "";
    return (
      <div className="zt-relation-form">
        <select
          className="zt-step-input"
          aria-label="Relation type"
          value={kindVal}
          onChange={(e) => onChange(`${step.id}:kind`, e.target.value)}
        >
          {kinds.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label} — {k.hint}
            </option>
          ))}
        </select>
        <select
          className="zt-step-input"
          aria-label="Target note"
          value={targetVal}
          onChange={(e) => onChange(`${step.id}:target`, e.target.value)}
        >
          <option value="">Choose a target note…</option>
          {app.notes.map((n) => (
            <option key={n.id} value={n.title}>
              {n.title}
            </option>
          ))}
        </select>
      </div>
    );
  }
  return (
    <input
      className="zt-step-input"
      type="text"
      placeholder={step.placeholder}
      value={value}
      onChange={(e) => onChange(step.id, e.target.value)}
      autoFocus
    />
  );
}
