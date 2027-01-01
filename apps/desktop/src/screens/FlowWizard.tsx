import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { STATE_HUE, STATE_LABEL, timeAgo } from "../lib/format";
import type { FlowDraft, NoteSummary } from "../lib/types";
import {
  FLOW_TEMPLATES,
  buildFlowPreview,
  isStepAnswered,
  relationKindsFor,
  templateById,
  toCommitInput,
  type FlowPreview,
  type FlowStep,
  type FlowTemplate,
} from "../zettel/flowTemplates";
import { flowLabel, inferFlowType, inferRelationKind, inferTitle, prefillAnswers, suggestRelationTarget } from "../zettel/infer";
import { NotePicker } from "../zettel/NotePicker";
import { useApp } from "../state/store";
import { PageHead } from "../ui";
import "../styles/zettel.css";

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

function NotePreviewCard({ preview, label }: { preview: FlowPreview; label: string }) {
  return (
    <div className="zt-side-card">
      <div className="zt-side-label">{label}</div>
      <div className="zt-note-preview">
        <div className="zt-preview-title">{preview.title || "Untitled stream"}</div>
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
        <div className="zt-preview-body" data-testid="flow-preview-body">
          {preview.blocks.length === 0 ? (
            <p className="zt-preview-empty">The note's body appears here as you write.</p>
          ) : (
            preview.blocks.map((b, i) => <PreviewBlock key={i} text={b} />)
          )}
        </div>
      </div>
    </div>
  );
}

function withRelationSuggestion(template: FlowTemplate, answers: Record<string, string>, seed: string, notes: NoteSummary[]): Record<string, string> {
  const relStep = template.steps.find((s) => s.kind === "relation");
  if (!relStep) return answers;
  const next = { ...answers };
  const allowed = relStep.relationKinds?.length ? relStep.relationKinds : undefined;
  if (!next[`${relStep.id}:kind`]) next[`${relStep.id}:kind`] = inferRelationKind(seed, { allowed }).kind;
  if (!next[`${relStep.id}:target`]) {
    const target = suggestRelationTarget(seed, notes);
    if (target) next[`${relStep.id}:target`] = target.target;
  }
  return next;
}

function quickDates(): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const add = (label: string, days: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    out.push({ label, value: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` });
  };
  add("Tomorrow", 1);
  add("In a week", 7);
  add("In a month", 30);
  add("In 3 months", 90);
  return out;
}

export function FlowWizard() {
  const app = useApp();
  const { notes, backend } = app;
  const [drafts, setDrafts] = useState<FlowDraft[]>([]);
  const [active, setActive] = useState<ActiveFlow | null>(null);
  const [seed, setSeed] = useState("");
  const [override, setOverride] = useState<string | null>(null);
  const [changeOpen, setChangeOpen] = useState(false);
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

  const inferred = useMemo(() => inferFlowType(seed), [seed]);
  const chosenId = override && templateById(override) ? override : (inferred?.templateId ?? null);
  const chosenTemplate = chosenId ? templateById(chosenId) : undefined;
  const seedTitle = useMemo(() => (seed.trim() ? inferTitle(seed, chosenTemplate?.id) : ""), [seed, chosenTemplate?.id]);
  const landingAnswers = useMemo(() => {
    if (!chosenTemplate || !seed.trim()) return {};
    return withRelationSuggestion(chosenTemplate, prefillAnswers(chosenTemplate, seed), seed, notes);
  }, [chosenTemplate, seed, notes]);
  const landingPreview = useMemo(() => {
    if (!chosenTemplate || !seed.trim() || !seedTitle) return null;
    return buildFlowPreview(chosenTemplate, seedTitle, landingAnswers, notes);
  }, [chosenTemplate, seed, seedTitle, landingAnswers, notes]);

  const template = active ? templateById(active.templateId) : undefined;
  const steps = useMemo(() => (template ? template.steps : []), [template]);
  const stepIndex = active ? Math.min(active.step, Math.max(0, steps.length - 1)) : 0;
  const step = steps[stepIndex];
  const isLast = stepIndex === steps.length - 1;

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

  const startFlow = () => {
    if (!chosenTemplate || !seed.trim()) return;
    const answers = withRelationSuggestion(chosenTemplate, prefillAnswers(chosenTemplate, seed), seed, notes);
    const title = inferTitle(seed, chosenTemplate.id);
    const firstOpen = chosenTemplate.steps.findIndex((s) => !isStepAnswered(s, answers));
    const stepStart = firstOpen === -1 ? chosenTemplate.steps.length - 1 : firstOpen;
    setActive({ draftId: null, templateId: chosenTemplate.id, title, answers, step: stepStart });
    setChangeOpen(false);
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
    setSeed("");
    setOverride(null);
    setChangeOpen(false);
    setError(null);
  };

  const discardDraft = async (id: string) => {
    await backend.flowDraftDelete(id);
    void loadDrafts();
    app.toast("Draft discarded — no stream was ever written");
  };

  const exitToLanding = () => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      if (active) void persistDraft(active);
    }
    setActive(null);
    setChangeOpen(false);
    setError(null);
  };

  const switchTemplate = (templateId: string) => {
    if (!active) return;
    const nextTemplate = templateById(templateId);
    if (!nextTemplate) return;
    const prefilled = seed.trim()
      ? withRelationSuggestion(nextTemplate, prefillAnswers(nextTemplate, seed), seed, notes)
      : {};
    update({ templateId, answers: { ...prefilled, ...active.answers }, step: 0 });
    setChangeOpen(false);
  };

  const setAnswer = (id: string, value: string) => {
    if (!active || !template) return;
    const nextAnswers = { ...active.answers, [id]: value };
    const relStep = template.steps.find((s) => s.kind === "relation" && `${s.id}:target` === id);
    if (relStep && !nextAnswers[`${relStep.id}:kind`]?.trim()) {
      const allowed = relStep.relationKinds?.length ? relStep.relationKinds : undefined;
      nextAnswers[`${relStep.id}:kind`] = inferRelationKind(`${active.title} ${value} ${Object.values(active.answers).join(" ")}`, { allowed }).kind;
    }
    update({ answers: nextAnswers });
  };

  const goStep = (idx: number) => {
    if (!active) return;
    update({ step: Math.max(0, Math.min(idx, steps.length - 1)) });
  };

  const next = () => {
    if (!active) return;
    if (isLast) void commit();
    else goStep(stepIndex + 1);
  };

  const skip = () => {
    if (!active || isLast) return;
    const nextAnswers = { ...active.answers };
    if (step.kind === "relation") {
      delete nextAnswers[`${step.id}:kind`];
      delete nextAnswers[`${step.id}:target`];
    } else {
      delete nextAnswers[step.id];
    }
    setActive((cur) => (cur ? { ...cur, answers: nextAnswers, step: Math.min(cur.step + 1, steps.length - 1) } : cur));
  };

  const commit = async () => {
    if (!active || !preview || busy) return;
    if (!preview.title) {
      setError("Add a title before creating the note.");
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
      app.toast(`Created “${note.title}”`, "ok");
      setActive(null);
      setSeed("");
      setOverride(null);
      setChangeOpen(false);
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
        e.preventDefault();
        if (isLast) void commit();
        else goStep(stepIndex + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, isLast, stepIndex, preview]);

  if (!active || !template || !preview || !step) {
    const showChip = !!seed.trim() && !!chosenTemplate;
    const chosenLabel = chosenTemplate ? flowLabel(chosenTemplate.id) : "";
    const article = /^[aeiou]/i.test(chosenLabel) ? "an" : "a";
    return (
      <div className="zt-screen wizard zt-formless">
        <PageHead
          eyebrow="Guided flow"
          title="What's on your mind?"
          sub="Write it as it comes. The flow is inferred from your words, the note takes shape beside you, and nothing is written until you say so."
        />

        <div className="zt-flow-start">
          <div className="zt-flow-start-main">
            <textarea
              id="flow-seed"
              className="zt-seed"
              data-testid="flow-seed"
              rows={5}
              autoFocus
              spellCheck={false}
              placeholder="A question, a claim, a quote, a definition, a half-idea…"
              value={seed}
              onChange={(e) => {
                setSeed(e.target.value);
                if (!e.target.value.trim()) setOverride(null);
                setChangeOpen(false);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && chosenTemplate && seed.trim()) {
                  e.preventDefault();
                  startFlow();
                }
              }}
            />

            <div className="zt-flow-detect" aria-live="polite">
              {showChip ? (
                <>
                  <span className="zt-detect-chip" data-testid="flow-inferred-chip">
                    Looks like {article} <b>{chosenLabel}</b>
                    <button type="button" className="zt-detect-change" data-testid="flow-change-type" onClick={() => setChangeOpen((v) => !v)}>
                      change
                    </button>
                  </span>
                  <span className="zt-detect-why">
                    {override && templateById(override)
                      ? "chosen by you"
                      : inferred
                        ? `— ${inferred.reason}`
                        : ""}
                  </span>
                </>
              ) : (
                <span className="zt-detect-hint">Start writing — the flow appears as you go.</span>
              )}
              {changeOpen && showChip && (
                <div className="zt-flow-chips" role="group" aria-label="Choose another flow">
                  {FLOW_TEMPLATES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`zt-chip ${chosenTemplate!.id === t.id ? "on" : ""}`}
                      data-testid={`flow-chip-${t.id}`}
                      onClick={() => {
                        setOverride(t.id);
                        setChangeOpen(false);
                      }}
                    >
                      {flowLabel(t.id)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="zt-flow-start-foot">
              <span className="zt-flow-start-note">
                {showChip
                  ? `${chosenTemplate!.steps.length} prompt${chosenTemplate!.steps.length === 1 ? "" : "s"}, prefilled from your words.`
                  : "One box to start — no type to choose."}
              </span>
              <button className="ui-btn ui-btn-primary" data-testid="flow-continue" disabled={!chosenTemplate || !seed.trim()} onClick={startFlow}>
                Shape this stream →
              </button>
            </div>
          </div>

          <aside className="zt-flow-start-side">
            {landingPreview ? (
              <div data-testid="flow-live-preview">
                <NotePreviewCard preview={landingPreview} label="Taking shape · nothing written yet" />
              </div>
            ) : (
              <div className="zt-side-card zt-flow-start-empty">
                <div className="zt-side-label">Taking shape</div>
                <p className="zt-preview-empty">The note takes shape here as you write.</p>
              </div>
            )}
          </aside>
        </div>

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
                        {flowLabel(d.template_id)} · {answered} of {total} prompts answered · saved {timeAgo(d.updated_at)}
                      </div>
                    </div>
                    <div className="zt-draft-actions">
                      <button className="ui-btn ui-btn-secondary" onClick={() => void discardDraft(d.id)}>
                        Discard
                      </button>
                      <button className="ui-btn ui-btn-primary" onClick={() => resumeDraft(d)}>
                        Resume
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    );
  }

  const currentAnswer = active.answers[step.id] ?? "";
  const context = `${active.title} ${Object.values(active.answers).join(" ")}`;

  return (
    <div className="zt-screen wizard zt-wizard-active zt-formless">
      <div className="zt-wizard-top">
        <button className="zt-back" onClick={exitToLanding}>
          ← Start over
        </button>
        <div className="zt-wizard-title">
          <span className="zt-detect-chip">
            <b>{flowLabel(template.id)}</b>
            <button type="button" className="zt-detect-change" data-testid="flow-change-type-active" onClick={() => setChangeOpen((v) => !v)}>
              change
            </button>
          </span>
          <span className="state-chip" data-s={STATE_HUE[template.state]}>
            <i />
            <span>{STATE_LABEL[template.state]}</span>
          </span>
        </div>
        <span className="zt-draft-state">{savingDraft ? "Saving draft…" : active.draftId ? "Draft kept · not a stream yet" : "Nothing written yet"}</span>
      </div>

      {changeOpen && (
        <div className="zt-flow-chips" role="group" aria-label="Choose another flow">
          {FLOW_TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`zt-chip ${template.id === t.id ? "on" : ""}`}
              data-testid={`flow-chip-${t.id}`}
              onClick={() => switchTemplate(t.id)}
            >
              {flowLabel(t.id)}
            </button>
          ))}
        </div>
      )}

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
              data-testid="flow-title"
              type="text"
              value={active.title}
              placeholder="Name the stream — it can change later"
              spellCheck={false}
              onChange={(e) => update({ title: e.target.value })}
            />
          </div>

          <div className="zt-step-card">
            <div className="zt-step-eyebrow">
              <span>
                {stepIndex + 1} of {steps.length} · {step.label}
              </span>
              {step.required ? <em>required</em> : <em className="optional">optional</em>}
            </div>
            <p className="zt-step-prompt">{step.prompt}</p>
            <StepInput step={step} value={currentAnswer} answers={active.answers} context={context} onChange={setAnswer} />
            {step.hint && <div className="zt-step-hint">{step.hint}</div>}
            {error && <div className="zt-error">{error}</div>}
          </div>

          <div className="zt-wizard-foot">
            <button className="ui-btn ui-btn-secondary" disabled={stepIndex === 0} onClick={() => goStep(stepIndex - 1)}>
              Back
            </button>
            {!isLast && (
              <button className="zt-text-btn" onClick={skip}>
                Skip
              </button>
            )}
            <span className="zt-spacer" />
            {isLast ? (
              <button className="ui-btn ui-btn-primary" data-testid="flow-write" disabled={busy || !preview.title} onClick={() => void commit()}>
                {busy ? "Writing…" : "Write stream"}
              </button>
            ) : (
              <button className="ui-btn ui-btn-primary" data-testid="flow-next" onClick={next}>
                Next →
              </button>
            )}
          </div>
        </div>

        <aside className="zt-wizard-side">
          <NotePreviewCard preview={preview} label="Live preview · nothing written yet" />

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
            {preview.missing.length > 0 && <div className="zt-missing">Left empty: {preview.missing.join(" · ")}</div>}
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
  context,
  onChange,
}: {
  step: FlowStep;
  value: string;
  answers: Record<string, string>;
  context: string;
  onChange: (id: string, value: string) => void;
}) {
  const app = useApp();
  const kind = step.kind;
  if (kind === "textarea") {
    return (
      <textarea
        className="zt-step-textarea"
        data-testid={`flow-step-${step.id}`}
        rows={4}
        placeholder={step.placeholder}
        value={value}
        onChange={(e) => onChange(step.id, e.target.value)}
        autoFocus
      />
    );
  }
  if (kind === "date") {
    const dates = quickDates();
    return (
      <div className="zt-date-step">
        <div className="zt-flow-chips" role="group" aria-label="Quick dates">
          {dates.map((d) => (
            <button key={d.label} type="button" className={`zt-chip ${value === d.value ? "on" : ""}`} onClick={() => onChange(step.id, d.value)}>
              {d.label}
            </button>
          ))}
        </div>
        <input
          className="zt-step-input"
          data-testid={`flow-step-${step.id}`}
          type="date"
          value={value}
          onChange={(e) => onChange(step.id, e.target.value)}
        />
      </div>
    );
  }
  if (kind === "select") {
    return (
      <div className="zt-flow-chips" role="group" aria-label={step.label}>
        {(step.options ?? []).map((o) => (
          <button
            key={o.value}
            type="button"
            className={`zt-chip ${value === o.value ? "on" : ""}`}
            onClick={() => onChange(step.id, o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    );
  }
  if (kind === "note") {
    return (
      <NotePicker
        notes={app.notes}
        value={value}
        onChange={(v) => onChange(step.id, v)}
        placeholder={step.placeholder ?? "Search streams…"}
        ariaLabel={step.label}
        testId={`flow-step-${step.id}`}
      />
    );
  }
  if (kind === "relation") {
    const kinds = relationKindsFor(step);
    const allowed = kinds.map((k) => k.id);
    const suggested = inferRelationKind(context, { allowed });
    const kindVal = answers[`${step.id}:kind`] || suggested.kind;
    const targetVal = answers[`${step.id}:target`] ?? "";
    const targetSuggestion = suggestRelationTarget(context, app.notes);
    return (
      <div className="zt-relation-free">
        <div className="zt-rel-chips" role="group" aria-label="Relation type">
          {kinds.map((k) => (
            <button
              key={k.id}
              type="button"
              className={`zt-chip zt-rel-kind ${kindVal === k.id ? "on" : ""}`}
              title={k.hint}
              aria-pressed={kindVal === k.id}
              data-testid={`flow-rel-kind-${k.id}`}
              onClick={() => onChange(`${step.id}:kind`, k.id)}
            >
              {k.label}
            </button>
          ))}
        </div>
        <NotePicker
          notes={app.notes}
          value={targetVal}
          onChange={(v) => onChange(`${step.id}:target`, v)}
          placeholder="Search a stream to link…"
          ariaLabel="Target stream"
          testId={`flow-step-${step.id}-target`}
          suggestions={targetSuggestion && targetSuggestion.target !== targetVal ? [{ title: targetSuggestion.target, why: targetSuggestion.reason }] : undefined}
        />
        <div className="zt-rel-preview" data-testid="flow-relation-preview">
          {targetVal.trim() ? (
            <>
              Will record: <b>{kindVal}</b> → <b>“{targetVal.trim()}”</b>
            </>
          ) : (
            <>
              Suggested: <b>{kindVal}</b> — pick a note to link, or leave it for later
            </>
          )}
        </div>
      </div>
    );
  }
  return (
    <input
      className="zt-step-input"
      data-testid={`flow-step-${step.id}`}
      type="text"
      placeholder={step.placeholder}
      value={value}
      onChange={(e) => onChange(step.id, e.target.value)}
      autoFocus
    />
  );
}
