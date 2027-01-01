import { useEffect, useMemo, useRef, useState } from "react";
import { STATE_LABEL, clockTime, dayLabel } from "../lib/format";
import type { CrystallizeOptions, CrystallizePreview, NoteState, Thought } from "../lib/types";
import { inferTitle, suggestRelationTarget, suggestStateForText } from "../zettel/infer";
import { NotePicker } from "../zettel/NotePicker";
import { StateSuggestionPill } from "../zettel/NoteStatePanel";
import { STATES, type StateSuggestion } from "../zettel/states";
import { useApp } from "../state/store";
import { HoldButton } from "./NoteEditor";
import "../styles/zettel.css";
import "../styles/surfaces.css";

type Filter = "all" | "kept" | "set_aside" | "about" | "decided_against";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "kept", label: "Kept" },
  { id: "set_aside", label: "Set aside" },
  { id: "about", label: "About a stream" },
];

function thoughtStatus(t: Thought): string {
  return t.status ?? "kept";
}

function statusLabel(t: Thought): string {
  const s = thoughtStatus(t);
  if (s === "set_aside") return "Set aside";
  if (s === "decided_against") return "Decided against";
  return "Kept";
}

export function Think() {
  const app = useApp();
  const { thoughts, thinkPrefill, notes } = app;
  const [text, setText] = useState("");
  const [about, setAbout] = useState("");
  const [keptMsg, setKeptMsg] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [lastDeleted, setLastDeleted] = useState<Thought | null>(null);
  const [expanded, setExpanded] = useState<{ id: string; mode: "challenge" | "fork" | "connect" } | null>(null);
  const [draft, setDraft] = useState("");
  const [connectTarget, setConnectTarget] = useState("");
  const [crystalFor, setCrystalFor] = useState<Thought | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const keptTimer = useRef<number | null>(null);
  const aboutSuggestion = useMemo(() => suggestRelationTarget(text, notes), [text, notes]);

  useEffect(() => {
    if (thinkPrefill !== null) {
      setText(thinkPrefill);
      app.clearThinkPrefill();
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thinkPrefill]);

  useEffect(
    () => () => {
      if (keptTimer.current) window.clearTimeout(keptTimer.current);
    },
    [],
  );

  const keep = async () => {
    const value = text.trim();
    if (!value) {
      textareaRef.current?.focus();
      return;
    }
    let thought = await app.keepThought(value);
    if (!thought) return;
    if (about) {
      const updated = await app.updateThought(thought.id, { about });
      if (updated) thought = updated;
    }
    setText("");
    setAbout("");
    setKeptMsg(`Kept · ${clockTime(thought.at)}`);
    if (keptTimer.current) window.clearTimeout(keptTimer.current);
    keptTimer.current = window.setTimeout(() => setKeptMsg(""), 3200);
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return thoughts.filter((t) => {
      const s = thoughtStatus(t);
      if (filter === "kept" && s !== "kept") return false;
      if (filter === "set_aside" && s !== "set_aside") return false;
      if (filter === "decided_against" && s !== "decided_against") return false;
      if (filter === "about" && !t.about) return false;
      if (q) {
        const hay = `${t.text} ${t.about ?? ""} ${(t.challenges ?? []).join(" ")} ${(t.links ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [thoughts, filter, query]);

  const openAbout = (about: string) => {
    const target = notes.find(
      (n) => n.id === about || n.title.toLowerCase() === about.toLowerCase() || n.aliases.some((a) => a.toLowerCase() === about.toLowerCase()),
    );
    if (target) app.openNote(target.id);
    else app.toast(`No stream titled “${about}” yet`);
  };

  const toggleExpand = (id: string, mode: "challenge" | "fork" | "connect", initial = "", thoughtText = "") => {
    if (expanded?.id === id && expanded.mode === mode) {
      setExpanded(null);
      return;
    }
    setExpanded({ id, mode });
    setDraft(initial);
    setConnectTarget(mode === "connect" ? (suggestRelationTarget(thoughtText, notes)?.target ?? "") : "");
  };

  const submitExpand = async (t: Thought) => {
    if (!expanded) return;
    const value = draft.trim();
    if (expanded.mode === "challenge") {
      if (!value) return;
      const updated = await app.updateThought(t.id, { add_challenge: value });
      if (updated) app.toast("Challenge kept on the thought", "ok");
    } else if (expanded.mode === "fork") {
      const forked = await app.forkThought(t.id, value || undefined);
      if (forked) app.toast("Forked — a variant kept alongside", "ok");
    } else if (expanded.mode === "connect") {
      if (!connectTarget) return;
      const updated = await app.updateThought(t.id, { add_link: connectTarget });
      if (updated) app.toast(`Connected to “${connectTarget}”`, "ok");
    }
    setExpanded(null);
    setDraft("");
  };

  const throwAway = async (t: Thought) => {
    await app.deleteThought(t.id);
    setLastDeleted(t);
  };

  return (
    <div className="think">
      <div className="think-eyebrow">
        <i />
        THINK
      </div>
      <h1>Think</h1>
      <p className="think-sub">Kept in Think. None of it has to become a note.</p>

      <div className="refuge">
        <textarea
          ref={textareaRef}
          placeholder="I don't know what I'm thinking yet."
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void keep();
            }
          }}
        />
        <div className="refuge-foot">
          <span className="hint-line">No title. No state. Invisible to the graph and to every count.</span>
          <div className="thinkbar-actions">
            <span className={`kept-msg ${keptMsg ? "show" : ""}`}>{keptMsg}</span>
            <NotePicker
              notes={notes}
              value={about}
              onChange={setAbout}
              placeholder="About a stream (optional)"
              ariaLabel="About a stream (optional)"
              suggestions={aboutSuggestion && aboutSuggestion.target !== about ? [{ title: aboutSuggestion.target, why: aboutSuggestion.reason }] : undefined}
              compact
              testId="think-about-picker"
              className="zt-think-picker"
            />
            <button className="ui-btn ui-btn-primary" onClick={() => void keep()}>
              Keep it
            </button>
            <span className="keys">
              <kbd>Ctrl</kbd>
              <kbd>↵</kbd>
            </span>
          </div>
        </div>
      </div>

      {lastDeleted && (
        <div className="think-trash" role="status">
          <span>Thrown away “{lastDeleted.text.slice(0, 64)}{lastDeleted.text.length > 64 ? "…" : ""}”</span>
          <button
            className="ui-btn ui-btn-secondary"
            onClick={async () => {
              await app.restoreThought(lastDeleted);
              setLastDeleted(null);
              app.toast("Put it back", "ok");
            }}
          >
            Put it back
          </button>
          <button className="zt-x" aria-label="Dismiss" onClick={() => setLastDeleted(null)}>
            ×
          </button>
        </div>
      )}

      <div className="zt-think-tools">
        <div className="zt-filters" role="tablist" aria-label="Filter thoughts">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={filter === f.id}
              className={`zt-filter ${filter === f.id ? "on" : ""}`}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
              {f.id === "all" && <b>{thoughts.length}</b>}
              {f.id === "set_aside" && <b>{thoughts.filter((t) => thoughtStatus(t) === "set_aside").length}</b>}
              {f.id === "about" && <b>{thoughts.filter((t) => !!t.about).length}</b>}
            </button>
          ))}
          {thoughts.some((t) => thoughtStatus(t) === "decided_against") && (
            <button
              role="tab"
              aria-selected={filter === "decided_against"}
              className={`zt-filter ${filter === "decided_against" ? "on" : ""}`}
              onClick={() => setFilter("decided_against")}
            >
              Decided against
            </button>
          )}
        </div>
        <input
          className="zt-think-search"
          type="text"
          placeholder="Filter thoughts…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Filter thoughts"
        />
      </div>

      {thoughts.length === 0 ? (
        <div className="stream-empty">Nothing here yet. Write the half-formed thing.</div>
      ) : visible.length === 0 ? (
        <div className="stream-empty">
          Nothing in Think matches “{query.trim() || FILTERS.find((f) => f.id === filter)?.label}”.
        </div>
      ) : (
        <div className="stream">
          {visible.map((t) => {
            const status = thoughtStatus(t);
            const isOpen = expanded?.id === t.id;
            return (
              <div className={`thought zt-thought ${status !== "kept" ? "is-" + status : ""}`} key={t.id}>
                <span className="tdot" />
                <div>
                  <p>{t.text}</p>
                  <div className="tmeta">
                    <span>
                      {dayLabel(t.at)} · {clockTime(t.at)}
                    </span>
                    {status !== "kept" && <span className={`zt-pill zt-pill-${status}`}>{statusLabel(t)}</span>}
                    {t.fork_of && <span className="zt-meta-chip">fork</span>}
                    {t.about && (
                      <button className="zt-spine" onClick={() => openAbout(t.about!)} title="Open the stream this thought is about">
                        about <b>{t.about}</b>
                      </button>
                    )}
                  </div>
                  {(t.challenges ?? []).length > 0 && (
                    <div className="zt-thought-extras">
                      {t.challenges!.map((c, i) => (
                        <div className="zt-challenge" key={i}>
                          <span>challenge</span> {c}
                        </div>
                      ))}
                    </div>
                  )}
                  {(t.links ?? []).length > 0 && (
                    <div className="zt-thought-links">
                      {t.links!.map((l) => (
                        <button key={l} className="zt-link-chip" onClick={() => openAbout(l)}>
                          → {l}
                        </button>
                      ))}
                    </div>
                  )}
                  {isOpen && expanded && (
                    <div className="zt-inline-form">
                      {expanded.mode === "challenge" && (
                        <>
                          <label>Strongest argument against this thought</label>
                          <textarea
                            autoFocus
                            rows={2}
                            placeholder="What would someone who disagrees say?"
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                          />
                        </>
                      )}
                      {expanded.mode === "fork" && (
                        <>
                          <label>Fork — keep a variant alongside</label>
                          <textarea
                            autoFocus
                            rows={2}
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                          />
                        </>
                      )}
                      {expanded.mode === "connect" && (
                        <>
                          <label>Connect to a stream</label>
                          <NotePicker
                            notes={notes}
                            value={connectTarget}
                            onChange={setConnectTarget}
                            placeholder="Search a stream…"
                            ariaLabel="Connect to a stream"
                            suggestions={
                              suggestRelationTarget(t.text, notes) && suggestRelationTarget(t.text, notes)!.target !== connectTarget
                                ? [{ title: suggestRelationTarget(t.text, notes)!.target, why: suggestRelationTarget(t.text, notes)!.reason }]
                                : undefined
                            }
                            testId="think-connect-picker"
                          />
                        </>
                      )}
                      <div className="zt-inline-actions">
                        <button className="ui-btn ui-btn-secondary" onClick={() => setExpanded(null)}>
                          Cancel
                        </button>
                        <button className="ui-btn ui-btn-primary" onClick={() => void submitExpand(t)}>
                          {expanded.mode === "challenge" ? "Keep challenge" : expanded.mode === "fork" ? "Keep fork" : "Connect"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                <div className="tacts">
                  <button onClick={() => setCrystalFor(t)} title="Turn this thought into a stream (preview first)">
                    Crystallize →
                  </button>
                  <button
                    onClick={() =>
                      void app.updateThought(t.id, { status: status === "set_aside" ? "kept" : "set_aside" })
                    }
                    title="Park it — matching set-asides resurface later"
                  >
                    {status === "set_aside" ? "Keep" : "Set aside"}
                  </button>
                  <button onClick={() => toggleExpand(t.id, "challenge")} title="Write the strongest counterpoint">
                    Challenge
                  </button>
                  <button onClick={() => toggleExpand(t.id, "fork", t.text)} title="Keep a variant alongside">
                    Fork
                  </button>
                  <button onClick={() => toggleExpand(t.id, "connect", "", t.text)} title="Link this thought to a stream">
                    Connect
                  </button>
                  {status !== "decided_against" && (
                    <button
                      onClick={() => void app.updateThought(t.id, { status: "decided_against" })}
                      title="Decided against — kept, because contexts change"
                    >
                      Decide against
                    </button>
                  )}
                  <HoldButton label="Throw away" holdingLabel="Throwing…" onComplete={() => throwAway(t)} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {crystalFor && (
        <CrystallizeSheet
          thought={crystalFor}
          onClose={() => setCrystalFor(null)}
          onDone={() => setCrystalFor(null)}
        />
      )}
    </div>
  );
}

function CrystallizeSheet({
  thought,
  onClose,
  onDone,
}: {
  thought: Thought;
  onClose: () => void;
  onDone: () => void;
}) {
  const app = useApp();
  const { notes } = app;
  const start = useMemo(() => suggestStateForText(thought.text), [thought.text]);
  const aboutGuess = useMemo(() => suggestRelationTarget(thought.text, notes), [thought.text, notes]);
  const [title, setTitle] = useState(() => inferTitle(thought.text));
  const [stateOverride, setStateOverride] = useState<NoteState | null>(null);
  const [about, setAbout] = useState(thought.about ?? aboutGuess?.target ?? "");
  const [preview, setPreview] = useState<CrystallizePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const state: NoteState = stateOverride ?? start.state;
  const suggestion: StateSuggestion = useMemo(
    () => ({
      state: start.state,
      label: `${STATE_LABEL[start.state]} — ${start.reason}`,
      reason: start.reason,
      allowed: true,
      rule: "Suggested from what the thought says",
      evidence: { words: 0, links: 0, edits: 0, relations: 0, hasSource: false, hasKernel: false, returnsPassed: false },
    }),
    [start],
  );
  const opts: CrystallizeOptions = useMemo(
    () => ({ title: title || null, state, about: about || null }),
    [title, state, about],
  );

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await app.backend.crystallizePreview(thought.id, opts);
        if (!cancelled) {
          setPreview(res);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(String(e instanceof Error ? e.message : e));
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thought.id, opts.title, opts.state, opts.about]);

  const confirm = async () => {
    if (!preview || busy) return;
    setBusy(true);
    await app.crystallizeThought(thought.id, opts);
    setBusy(false);
    onDone();
  };

  return (
    <div className="zt-modal-scrim" role="dialog" aria-modal="true" aria-label="Crystallize thought" onClick={onClose}>
      <div className="zt-modal" onClick={(e) => e.stopPropagation()}>
        <div className="zt-modal-head">
          <div>
            <div className="zt-eyebrow">Crystallize</div>
            <h2>The only path from Think to the graph</h2>
          </div>
          <button className="zt-x" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <p className="zt-modal-sub">Nothing is written until you confirm. The thought is kept in Think until then.</p>

        <div className="zt-form-row">
          <label htmlFor="crystal-title">Title</label>
          <input
            id="crystal-title"
            type="text"
            value={title}
            placeholder={preview?.title ?? "Title"}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="zt-crystal-fields">
          <div className="zt-form-row">
            <label>State</label>
            <div className="zt-crystal-state">
              <StateSuggestionPill suggestion={suggestion} current={state} onApply={(to) => setStateOverride(to)} />
              <div className="zt-flow-chips" role="group" aria-label="State">
                {STATES.filter((s) => s !== "archived").map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`zt-chip ${state === s ? "on" : ""}`}
                    aria-pressed={state === s}
                    data-testid={`crystal-state-${s}`}
                    onClick={() => setStateOverride(s)}
                  >
                    {STATE_LABEL[s]}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="zt-form-row">
            <label htmlFor="crystal-about">About a stream (optional)</label>
            <NotePicker
              notes={notes}
              value={about}
              onChange={(v) => setAbout(v)}
              placeholder="Search a stream…"
              ariaLabel="About a stream (optional)"
              suggestions={aboutGuess && aboutGuess.target !== about ? [{ title: aboutGuess.target, why: aboutGuess.reason }] : undefined}
              testId="crystal-about-picker"
            />
          </div>
        </div>

        {error ? (
          <div className="zt-error">{error}</div>
        ) : preview ? (
          <div className="zt-preview-grid">
            <div className="zt-preview-card">
              <div className="zt-preview-label">What this will change</div>
              <ul className="zt-change-list">
                <li>
                  Creates stream <b>“{preview.title}”</b> at <code>{preview.path}</code>
                </li>
                <li>
                  State: <span className="zt-state-inline">{STATE_LABEL[preview.state as NoteState] ?? preview.state}</span>
                </li>
                <li>
                  Writes {preview.blocks.length} note{preview.blocks.length === 1 ? "" : "s"}
                </li>
                {preview.about_note && (
                  <li>
                    Links to <b>[[{preview.about_note.title}]]</b> and records <code>about</code> in frontmatter
                  </li>
                )}
                <li>Removes the thought from Think</li>
              </ul>
            </div>
            <div className="zt-preview-card zt-preview-note">
              <div className="zt-preview-label">Preview</div>
              <div className="zt-preview-title">{preview.title}</div>
              <div className="zt-preview-blocks">
                {preview.blocks.map((b, i) => (
                  <p key={i}>{b}</p>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="zt-preview-card">Building preview…</div>
        )}

        <div className="zt-modal-foot">
          <button className="ui-btn ui-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="ui-btn ui-btn-primary" disabled={!preview || busy} onClick={() => void confirm()}>
            {busy ? "Writing…" : "Crystallize into a stream"}
          </button>
        </div>
      </div>
    </div>
  );
}
