// Lexicon — every word tracked from first sight in a source to confident use
// in your own writing: mastery ring, forms, family, where-used, review queue.

import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, errorText, fmtAgo, fmtDue, fmtNum, GrowthChart, masteryLabel, MasteryRing, useLoader } from "../library/ui";
import { Icon } from "../lib/icons";
import type { Mastery, Pos, WordCard, WordSummary } from "../lib/types";
import { useApp } from "../state/store";

const MASTERY_ORDER: Mastery[] = ["owned", "used", "recognised", "looked_up", "seen"];
const MASTERY_COLOR: Record<Mastery, string> = {
  owned: "var(--green)",
  used: "var(--accent)",
  recognised: "var(--sky)",
  looked_up: "var(--amber)",
  seen: "var(--faint)",
};
const STEPS: Array<{ key: Mastery; label: string; hint: string }> = [
  { key: "seen", label: "Seen", hint: "met in a source" },
  { key: "looked_up", label: "Looked up", hint: "you checked it" },
  { key: "recognised", label: "Recognised", hint: "recalled in review" },
  { key: "used", label: "Used", hint: "written once" },
  { key: "owned", label: "Owned", hint: "used in 2+ blocks or recalled" },
];
const POS_ORDER: Pos[] = ["verb", "noun", "adjective", "adverb", "other"];
const POS_LABEL: Record<Pos, string> = { verb: "verb", noun: "noun", adjective: "adjective", adverb: "adverb", other: "other" };

type Grade = "again" | "hard" | "good" | "easy";

export function Lexicon({ active }: { active: boolean }) {
  const app = useApp();
  const overview = useLoader(() => app.backend.lexiconOverview(), [active, app.vault?.path]);
  const [tab, setTab] = useState<"words" | "review" | "families">("words");
  const [masteryFilter, setMasteryFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [card, setCard] = useState<WordCard | null>(null);
  const [cardLoading, setCardLoading] = useState(false);
  const [glossEdit, setGlossEdit] = useState(false);
  const [glossDraft, setGlossDraft] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [addWord, setAddWord] = useState("");
  const [addGloss, setAddGloss] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [reviewIdx, setReviewIdx] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [reviewCard, setReviewCard] = useState<WordCard | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!active) return;
    overview.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const data = overview.data;
  const words = data?.words ?? [];
  const stats = data?.stats;
  const due = data?.due ?? [];
  const families = data?.families ?? [];

  const selectWord = async (q: string) => {
    const my = ++seq.current;
    setCardLoading(true);
    setError(null);
    try {
      const c = await app.backend.lexiconWord(q);
      if (seq.current === my) {
        setCard(c);
        setGlossEdit(false);
        setCardLoading(false);
      }
    } catch (e) {
      if (seq.current === my) {
        setCardLoading(false);
        setError(errorText(e));
      }
    }
  };

  useEffect(() => {
    if (!data || card || cardLoading) return;
    const first = data.words[0];
    if (first) void selectWord(first.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, card, cardLoading]);

  const filteredWords = useMemo(() => {
    const q = query.trim().toLowerCase();
    return words.filter((w) => {
      if (masteryFilter !== "all" && w.mastery !== masteryFilter) return false;
      if (q && !w.lemma.includes(q) && !(w.gloss ?? "").toLowerCase().includes(q) && !w.forms.some((f) => f.form.includes(q))) return false;
      return true;
    });
  }, [words, masteryFilter, query]);

  const filteredFamilies = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return families;
    return families.filter((f) => f.root.includes(q) || f.members.some((m) => m.includes(q)));
  }, [families, query]);

  const byMastery = stats?.by_mastery ?? {};

  const saveGloss = async () => {
    if (!card) return;
    try {
      const c = await app.backend.lexiconSetGloss({ word_id: card.word.id, gloss: glossDraft.trim() || null });
      setCard(c);
      setGlossEdit(false);
      overview.reload();
      app.toast(c.word.gloss ? "Gloss saved" : "Gloss cleared", "ok");
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const submitAdd = async () => {
    const word = addWord.trim();
    if (!word) return;
    setAddBusy(true);
    setError(null);
    try {
      const c = await app.backend.lexiconAdd({ word, gloss: addGloss.trim() || null });
      setCard(c);
      setAddWord("");
      setAddGloss("");
      setAddOpen(false);
      setTab("words");
      setMasteryFilter("all");
      overview.reload();
      app.toast(`“${c.word.lemma}” added to the lexicon`, "ok");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setAddBusy(false);
    }
  };

  const lookupQuery = async () => {
    const q = query.trim();
    if (!q) return;
    try {
      const c = await app.backend.lexiconLookup({ word: q });
      setCard(c);
      setGlossEdit(false);
      overview.reload();
    } catch {
      /* no word matched — the list filter still applies */
    }
  };

  // ----- review queue -------------------------------------------------------

  const currentDue: WordSummary | null = due.length ? due[Math.min(reviewIdx, due.length - 1)] : null;

  useEffect(() => {
    if (tab !== "review" || !currentDue) {
      setReviewCard(null);
      return;
    }
    let cancelled = false;
    app.backend
      .lexiconWord(currentDue.id)
      .then((c) => {
        if (!cancelled) setReviewCard(c);
      })
      .catch(() => {
        if (!cancelled) setReviewCard(null);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, currentDue?.id, app.backend]); // eslint-disable-line react-hooks/exhaustive-deps

  const grade = async (g: Grade) => {
    if (!currentDue) return;
    setReviewBusy(true);
    try {
      const updated = await app.backend.lexiconReview({ word_id: currentDue.id, grade: g });
      if (card?.word.id === updated.word.id) setCard(updated);
      setRevealed(false);
      setReviewedCount((n) => n + 1);
      overview.reload();
      const nextIn = updated.review.due_at - Date.now();
      const label = nextIn < 3_600_000 ? `${Math.max(1, Math.round(nextIn / 60_000))}m` : `${Math.max(1, Math.round(nextIn / 86_400_000))}d`;
      app.toast(`${updated.word.lemma} · ${g} · next in ${label}`, "ok");
    } catch (e) {
      app.toast(errorText(e), "error");
    } finally {
      setReviewBusy(false);
    }
  };

  const openTab = (t: "words" | "review" | "families") => {
    setTab(t);
    if (t === "review") {
      setReviewIdx(0);
      setRevealed(false);
      setReviewedCount(0);
    }
  };

  const pickFromFamily = (wordId: string) => {
    void selectWord(wordId);
    setTab("words");
    setMasteryFilter("all");
  };

  return (
    <div className="lexicon">
      <header className="lex-head">
        <div>
          <div className="t-eyebrow">
            <Icon name="lexicon" size={13} />
            Lexicon · vocabulary
          </div>
          <h1>The words you think with</h1>
          <p className="lex-sub">
            Every word is tracked from first sight in a source to confident use in your own notes. Families group the forms; mastery moves as you
            write; review only asks about words you haven&apos;t owned yet.
          </p>
        </div>
        <div className="lex-actions">
          <div className="lib-search lex-search">
            <Icon name="search" size={13} />
            <input
              type="text"
              placeholder="Find or look up a word…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void lookupQuery();
              }}
            />
            {query && (
              <button className="icon-btn sm" onClick={() => setQuery("")} aria-label="Clear search">
                <Icon name="close" size={10} />
              </button>
            )}
          </div>
          <button className="pill-ink" onClick={() => setAddOpen((v) => !v)}>
            <Icon name="plus" size={13} />
            Add word
          </button>
        </div>
      </header>

      {error && (
        <div className="lib-error">
          <Icon name="spark" size={13} />
          {error}
        </div>
      )}

      {addOpen && (
        <div className="lex-add">
          <div className="lex-add-fields">
            <label className="cap-field">
              <span>Word</span>
              <input autoFocus type="text" placeholder="e.g. invariant" value={addWord} onChange={(e) => setAddWord(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void submitAdd()} />
            </label>
            <label className="cap-field">
              <span>Gloss (optional)</span>
              <input type="text" placeholder="The thing that must survive every edit" value={addGloss} onChange={(e) => setAddGloss(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void submitAdd()} />
            </label>
          </div>
          <div className="lex-add-actions">
            <button className="pill-ghost sm" onClick={() => setAddOpen(false)}>
              Cancel
            </button>
            <button className="pill-ink sm" disabled={addBusy || !addWord.trim()} onClick={() => void submitAdd()}>
              {addBusy ? "Adding…" : "Add to lexicon"}
            </button>
          </div>
        </div>
      )}

      <div className="lib-stats lex-stats">
        <div className="lib-stat">
          <b>{fmtNum(stats?.total_words ?? 0)}</b>
          <span>words in the lexicon</span>
        </div>
        <div className="lib-stat">
          <b>{fmtNum(stats?.total_families ?? 0)}</b>
          <span>word families</span>
        </div>
        <div className="lib-stat">
          <b>{fmtNum(stats?.own_words ?? 0)}</b>
          <span>words you&apos;ve used yourself</span>
        </div>
        <div className="lib-stat">
          <b className={(stats?.due_count ?? 0) > 0 ? "due" : ""}>{fmtNum(stats?.due_count ?? 0)}</b>
          <span>due for review</span>
        </div>
      </div>

      {overview.error && (
        <div className="lib-error">
          <Icon name="spark" size={13} />
          {overview.error}
        </div>
      )}

      <nav className="subnav lex-tabs" aria-label="Lexicon views">
        <button className={`subnav-tab ${tab === "words" ? "active" : ""}`} onClick={() => openTab("words")}>
          Words
          <span className="tab-n">{fmtNum(stats?.total_words ?? 0)}</span>
        </button>
        <button className={`subnav-tab ${tab === "review" ? "active" : ""}`} onClick={() => openTab("review")}>
          Review
          {due.length > 0 && <span className="tab-badge">{due.length}</span>}
        </button>
        <button className={`subnav-tab ${tab === "families" ? "active" : ""}`} onClick={() => openTab("families")}>
          Families
          <span className="tab-n">{fmtNum(stats?.total_families ?? 0)}</span>
        </button>
      </nav>

      {tab === "words" && (
        <div className="lex-grid">
          <section className="lex-list-panel">
            <div className="chip-row lex-filters">
              <button className={`chip subtle ${masteryFilter === "all" ? "on" : ""}`} onClick={() => setMasteryFilter("all")}>
                All <b>{stats?.total_words ?? 0}</b>
              </button>
              {MASTERY_ORDER.map((m) => (
                <button key={m} className={`chip subtle ${masteryFilter === m ? "on" : ""}`} onClick={() => setMasteryFilter(m)}>
                  <i className="chip-dot" style={{ background: MASTERY_COLOR[m] }} />
                  {masteryLabel(m)} <b>{byMastery[m] ?? 0}</b>
                </button>
              ))}
            </div>
            <div className="lex-growth-mini">
              <div className="t-eyebrow">
                <Icon name="sprout" size={12} />
                Vocabulary growth
              </div>
              <GrowthChart points={data?.growth ?? []} height={82} />
            </div>
            <div className="lex-list">
              {filteredWords.length === 0 ? (
                <div className="rail-empty">No words match that filter.</div>
              ) : (
                filteredWords.slice(0, 140).map((w) => (
                  <button key={w.id} className={`lex-row ${card?.word.id === w.id ? "on" : ""}`} onClick={() => void selectWord(w.id)}>
                    <span className={`lex-dot m-${w.mastery}`} style={{ background: MASTERY_COLOR[w.mastery] }} />
                    <span className="lex-row-main">
                      <span className="lex-lemma">{w.lemma}</span>
                      <span className="lex-gloss">{w.gloss ?? (w.use_count > 0 ? `${w.use_count} uses · ${w.source_count} in sources` : `${w.source_count} in sources`)}</span>
                    </span>
                    {w.due && <span className="lex-due" title={`Due ${fmtDue(w.due_at)}`} />}
                    <span className="lex-count">{w.use_count > 0 ? `×${w.use_count}` : w.source_count > 0 ? `s${w.source_count}` : "·"}</span>
                  </button>
                ))
              )}
              {filteredWords.length > 140 && <div className="lex-more">Showing 140 of {filteredWords.length} — filter or search to narrow.</div>}
            </div>
          </section>

          <section className="lex-card-panel">
            {cardLoading && !card ? (
              <div className="rail-loading">Opening the word…</div>
            ) : !card ? (
              <EmptyState icon="lexicon" title="Pick a word" hint="Choose a word on the left, or search for one to look it up." />
            ) : (
              <WordCardView
                card={card}
                glossEdit={glossEdit}
                glossDraft={glossDraft}
                onGlossDraft={setGlossDraft}
                onStartGloss={() => {
                  setGlossDraft(card.word.gloss ?? "");
                  setGlossEdit(true);
                }}
                onCancelGloss={() => setGlossEdit(false)}
                onSaveGloss={() => void saveGloss()}
                onPickFamily={(id) => pickFromFamily(id)}
                onOpenNote={(id) => app.openNote(id)}
              />
            )}
          </section>
        </div>
      )}

      {tab === "review" && (
        <div className="review-wrap">
          {due.length === 0 ? (
            <EmptyState
              icon="check"
              title={reviewedCount > 0 ? "Review finished for now" : "Nothing due right now"}
              hint={
                reviewedCount > 0
                  ? `You reviewed ${reviewedCount} word${reviewedCount === 1 ? "" : "s"}. Graded cards come back when their interval ends — again in 10 minutes, good in a day, easy in three.`
                  : "Words enter review when they appear in a source or you add them by hand, and leave once you own them (used in two blocks or recalled)."
              }
            >
              <button className="pill-ghost" onClick={() => openTab("words")}>
                Browse words
                <Icon name="arrowRight" size={12} />
              </button>
            </EmptyState>
          ) : (
            currentDue && (
              <>
                <div className="review-head">
                  <div className="t-eyebrow">
                    <Icon name="refresh" size={12} />
                    Review session
                  </div>
                  <div className="review-progress">
                    <span>
                      {reviewedCount} reviewed · {due.length} left
                    </span>
                    <div className="review-bar">
                      <i style={{ width: `${due.length + reviewedCount ? (reviewedCount / (due.length + reviewedCount)) * 100 : 0}%` }} />
                    </div>
                  </div>
                </div>
                <div className="review-card">
                  <div className="review-card-top">
                    <span className={`mastery-chip m-${currentDue.mastery}`}>
                      <i style={{ background: MASTERY_COLOR[currentDue.mastery] }} />
                      {masteryLabel(currentDue.mastery)}
                    </span>
                    <span className="review-meta">
                      family · {currentDue.family_root} · seen {fmtAgo(currentDue.first_seen_at)} · {currentDue.source_count} in source{currentDue.source_count === 1 ? "" : "s"}
                      {currentDue.use_count > 0 ? ` · ${currentDue.use_count} use${currentDue.use_count === 1 ? "" : "s"} of yours` : ""}
                    </span>
                  </div>
                  <div className="review-lemma">{currentDue.lemma}</div>
                  <div className="review-forms">
                    {currentDue.forms
                      .filter((f) => f.observed)
                      .slice(0, 5)
                      .map((f) => (
                        <span key={f.form} className="fp-chip">
                          {f.form}
                          {f.count > 0 && <b>{f.count}</b>}
                        </span>
                      ))}
                  </div>
                  {revealed ? (
                    <>
                      <div className="review-answer">
                        <div className="review-gloss">{currentDue.gloss ?? "No gloss written yet — answer from the context below."}</div>
                        {reviewCard?.encounters[0] && (
                          <div className="review-context">
                            <span className="mctx-kind">source context</span>
                            <div className="review-snippet">“{reviewCard.encounters[0].snippet}”</div>
                          </div>
                        )}
                        {reviewCard?.occurrences[0] && (
                          <div className="review-context">
                            <span className="mctx-kind">in your notes</span>
                            <div className="review-snippet">
                              “{reviewCard.occurrences[0].snippet}” <em>— {reviewCard.occurrences[0].note_title}</em>
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="review-grades">
                        {(
                          [
                            ["again", "Again", "10 min · lapse"],
                            ["hard", "Hard", "1 day · ease −0.15"],
                            ["good", "Good", "1 day, then 3"],
                            ["easy", "Easy", "3 days · ease +0.15"],
                          ] as Array<[Grade, string, string]>
                        ).map(([g, label, hint]) => (
                          <button key={g} className={`grade-btn g-${g}`} disabled={reviewBusy} onClick={() => void grade(g)}>
                            <b>{label}</b>
                            <span>{hint}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <button className="pill-ink review-reveal" onClick={() => setRevealed(true)}>
                      Reveal answer
                      <Icon name="arrowRight" size={12} />
                    </button>
                  )}
                </div>
                <p className="review-hint">
                  Grading is SM-2-lite: <b>again</b> lapses the card to ten minutes, <b>hard</b> eases off, <b>good</b> steps 1 → 3 days then multiplies by the
                  ease factor, <b>easy</b> starts at three days and raises the ease.
                </p>
              </>
            )
          )}
        </div>
      )}

      {tab === "families" && (
        <div className="fam-wrap">
          {filteredFamilies.length === 0 ? (
            <EmptyState icon="layers" title="No families yet" hint="Families form from shared roots — write a word and its inflections show up here." />
          ) : (
            <>
              <div className="fam-grid">
                {filteredFamilies.slice(0, 36).map((f) => (
                  <div key={f.id} className="fam-card">
                    <div className="fam-card-head">
                      <span className="fam-root">{f.root}</span>
                      <em>
                        {f.size} word{f.size === 1 ? "" : "s"}
                      </em>
                    </div>
                    <div className="fam-card-members">
                      {f.members.slice(0, 10).map((m, i) => {
                        const id = f.member_ids[i];
                        const summary = words.find((w) => w.id === id);
                        return (
                          <button key={id} className="fam-member" onClick={() => pickFromFamily(id)} title={summary ? `${masteryLabel(summary.mastery)} · ${summary.use_count} uses` : m}>
                            <i style={{ background: summary ? MASTERY_COLOR[summary.mastery] : "var(--faint)" }} />
                            {m}
                          </button>
                        );
                      })}
                      {f.members.length > 10 && <span className="fam-more">+{f.members.length - 10}</span>}
                    </div>
                  </div>
                ))}
              </div>
              {filteredFamilies.length > 36 && <div className="lex-more">Showing the 36 largest families of {filteredFamilies.length} — search to find a root.</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ----- word card ------------------------------------------------------------

function WordCardView({
  card,
  glossEdit,
  glossDraft,
  onGlossDraft,
  onStartGloss,
  onCancelGloss,
  onSaveGloss,
  onPickFamily,
  onOpenNote,
}: {
  card: WordCard;
  glossEdit: boolean;
  glossDraft: string;
  onGlossDraft: (v: string) => void;
  onStartGloss: () => void;
  onCancelGloss: () => void;
  onSaveGloss: () => void;
  onPickFamily: (id: string) => void;
  onOpenNote: (id: string) => void;
}) {
  const w = card.word;
  const idx = w.mastery_index;
  const formsByPos = useMemo(() => {
    const m = new Map<Pos, typeof w.forms>();
    for (const f of w.forms) {
      const list = m.get(f.pos) ?? [];
      list.push(f);
      m.set(f.pos, list);
    }
    return POS_ORDER.filter((p) => m.has(p)).map((p) => ({ pos: p, forms: (m.get(p) ?? []).sort((a, b) => Number(b.observed) - Number(a.observed) || b.count - a.count || a.form.localeCompare(b.form)) }));
  }, [w.forms]);

  return (
    <div className="wcard">
      <div className="wcard-head">
        <MasteryRing value={idx / 4} size={66} stroke={5} color={MASTERY_COLOR[w.mastery]}>
          <b>{idx}/4</b>
        </MasteryRing>
        <div className="wcard-title">
          <div className="wcard-lemma">{w.lemma}</div>
          <div className="wcard-sub">
            <span className={`mastery-chip m-${w.mastery}`}>
              <i style={{ background: MASTERY_COLOR[w.mastery] }} />
              {masteryLabel(w.mastery)}
            </span>
            <span className="wcard-fam">family · {w.family_root}</span>
            {w.due && <span className="due-chip">due {fmtDue(w.due_at)}</span>}
          </div>
        </div>
        <button className="pill-ghost sm" onClick={onStartGloss}>
          <Icon name="marker" size={11} />
          {w.gloss ? "Edit gloss" : "Add gloss"}
        </button>
      </div>

      {glossEdit ? (
        <div className="gloss-edit">
          <input
            autoFocus
            type="text"
            placeholder="Say what it means in your own words…"
            value={glossDraft}
            onChange={(e) => onGlossDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onSaveGloss();
              if (e.key === "Escape") onCancelGloss();
            }}
          />
          <button className="pill-ghost sm" onClick={onCancelGloss}>
            Cancel
          </button>
          <button className="pill-ink sm" onClick={onSaveGloss}>
            Save
          </button>
        </div>
      ) : (
        <div className={`wcard-gloss ${w.gloss ? "" : "empty"}`}>{w.gloss ?? "No gloss yet — write the definition in your own words."}</div>
      )}

      <div className="mastery-stepper" aria-label="Mastery ladder">
        {STEPS.map((s, i) => (
          <div key={s.key} className={`mstep ${i <= idx ? "done" : ""} ${i === idx ? "cur" : ""}`} title={s.hint}>
            <i />
            <span>{s.label}</span>
          </div>
        ))}
      </div>

      <div className="wcard-facts">
        <span>
          <b>{w.use_count}</b> uses in your writing
        </span>
        <span>
          <b>{w.use_blocks}</b> blocks · <b>{w.use_notes}</b> notes
        </span>
        <span>
          <b>{w.source_count}</b> in sources
        </span>
        {w.looked_up && <span className="fact-chip">looked up</span>}
        {w.recalled && <span className="fact-chip">recalled</span>}
        {w.added_manually && <span className="fact-chip">added by hand</span>}
      </div>

      <div className="wcard-sec">
        <div className="t-eyebrow">Forms</div>
        <div className="form-groups">
          {formsByPos.map(({ pos, forms }) => (
            <div key={pos} className="form-group">
              <span className="form-pos">{POS_LABEL[pos]}</span>
              <div className="fp-chips">
                {forms.map((f) => (
                  <span key={f.form} className={`fp-chip ${f.observed ? "" : "ghost"} ${f.form === w.lemma ? "lemma" : ""}`} title={f.observed ? `${f.count} in the vault` : "generated inflection, not seen yet"}>
                    {f.form}
                    {f.observed && f.count > 0 && <b>{f.count}</b>}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="wcard-sec">
        <div className="t-eyebrow">
          Family <em className="sec-count">root · {card.family.root}</em>
        </div>
        <div className="fam-members">
          {card.family_members.map((m) => (
            <button key={m.id} className={`fam-chip m-${m.mastery} ${m.id === w.id ? "cur" : ""}`} onClick={() => onPickFamily(m.id)} title={`${masteryLabel(m.mastery)} · ${m.use_count} uses · ${m.source_count} in sources`}>
              <i style={{ background: MASTERY_COLOR[m.mastery] }} />
              <span>{m.lemma}</span>
              <em>{m.use_count > 0 ? `×${m.use_count}` : m.source_count > 0 ? `s${m.source_count}` : "—"}</em>
            </button>
          ))}
        </div>
      </div>

      <div className="wcard-sec">
        <div className="t-eyebrow">
          Where it appears <em className="sec-count">{card.occurrences.length}</em>
        </div>
        {card.occurrences.length === 0 ? (
          <div className="rail-empty">Not in any note yet — it lives only in the lexicon and its sources.</div>
        ) : (
          <div className="occ-list">
            {card.occurrences.slice(0, 12).map((o, i) => {
              const clickable = o.note_kind !== "source";
              return (
                <button
                  key={`${o.note_id}:${o.block_id}:${i}`}
                  className={`occ-row kind-${o.note_kind} ${clickable ? "" : "static"}`}
                  onClick={() => clickable && onOpenNote(o.note_id)}
                  title={clickable ? `Open ${o.note_title}` : o.note_title}
                >
                  <span className="occ-top">
                    <span className="occ-kind">{o.note_kind === "own" ? "your note" : o.note_kind === "literature" ? "literature" : "source"}</span>
                    <span className="occ-title">{o.note_title}</span>
                    {o.count > 1 && <b className="occ-count">×{o.count}</b>}
                    {clickable && <Icon name="arrowRight" size={10} />}
                  </span>
                  <span className="occ-snippet">{o.snippet}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {w.review_enabled && (
        <div className="wcard-review">
          <Icon name="refresh" size={11} />
          Review card active · due {fmtDue(card.review.due_at)} · ease {card.review.ease.toFixed(2)} · reps {card.review.reps}
          {card.review.lapses > 0 ? ` · lapses ${card.review.lapses}` : ""}
          {card.review.last_grade ? ` · last ${card.review.last_grade}` : ""}
        </div>
      )}
    </div>
  );
}
