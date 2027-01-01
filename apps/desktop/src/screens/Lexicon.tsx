// Lexicon — every word tracked from first sight in a source to confident use
// in your own writing: auto-discovery, mastery ring, etymology, word links,
// a 2D link map, review queue and a how-to-use guide grounded in your notes.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText, fmtAgo, fmtDue, fmtNum, GrowthChart, masteryLabel, MasteryRing, useLoader } from "../library/ui";
import { useVirtualWindow } from "../components/virtual";
import { Icon } from "../lib/icons";
import { Button, Chip, EmptyState, ErrorState, IconButton, PageHead, Seg } from "../ui";
import type { FrequencyBand, LexiconGraph, LexiconOverview, LexiconGraphEdge, LexiconGraphNode, Mastery, Pos, WordCard, WordSummary } from "../lib/types";
import { BAND_HINT, BAND_LABEL, FREQUENCY_BANDS, bestRank, fmtRank } from "../library/frequency";
import { useApp } from "../state/store";
import { peekLexicon } from "../lib/prefetch";
import { useAfter } from "../lib/loading";
import { ScreenSkeleton } from "../components/ScreenSkeleton";
import "../styles/library.css";

const MASTERY_ORDER: Mastery[] = ["owned", "used", "recognised", "looked_up", "seen"];
const MASTERY_COLOR: Record<Mastery, string> = {
  owned: "var(--green)",
  used: "var(--accent)",
  recognised: "var(--sky)",
  looked_up: "var(--amber)",
  seen: "var(--faint)",
};
const STEPS: Array<{ key: Mastery; label: string; hint: string }> = [
  { key: "seen", label: "Seen", hint: "met in a stream or source" },
  { key: "looked_up", label: "Looked up", hint: "you checked it" },
  { key: "recognised", label: "Recognised", hint: "recalled in review" },
  { key: "used", label: "Used", hint: "written once" },
  { key: "owned", label: "Owned", hint: "used in 2+ notes or recalled" },
];
const POS_ORDER: Pos[] = ["verb", "noun", "adjective", "adverb", "other"];
const POS_LABEL: Record<Pos, string> = { verb: "verb", noun: "noun", adjective: "adjective", adverb: "adverb", other: "other" };

type Grade = "again" | "hard" | "good" | "easy";
type Tab = "words" | "review" | "families" | "links" | "guide";

const LEX_ROW_H = 54;
const LEX_VIRTUAL_MIN = 80;

const LexRow = memo(function LexRow({
  w,
  active,
  showIgnored,
  top,
  onSelect,
  onToggleIgnored,
}: {
  w: WordSummary;
  active: boolean;
  showIgnored: boolean;
  top?: number;
  onSelect: (id: string) => void;
  onToggleIgnored: (w: WordSummary, ignored: boolean) => void;
}) {
  return (
    <div
      className={`lex-row ${active ? "on" : ""}`}
      role="button"
      tabIndex={0}
      style={top != null ? { position: "absolute", left: 0, right: 0, top } : undefined}
      onClick={() => onSelect(w.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(w.id);
        }
      }}
    >
      <span className={`lex-dot m-${w.mastery}`} style={{ background: MASTERY_COLOR[w.mastery] }} />
      <span className="lex-row-main">
        <span className="lex-lemma">
          {w.lemma}
          {!showIgnored && (
            <span className={`lex-band band-${w.band ?? "rare"}`} data-band={w.band ?? "rare"} title={BAND_HINT[w.band ?? "rare"]}>
              {BAND_LABEL[w.band ?? "rare"]}
            </span>
          )}
          {w.auto_discovered && !showIgnored && <em className="lex-auto-tag">auto</em>}
        </span>
        <span className="lex-gloss">
          {w.gloss ??
            w.origin_hint ??
            (w.use_count > 0 ? `${w.use_count} ${w.use_count === 1 ? "use" : "uses"} · ${w.source_count} in sources` : `${w.source_count} in sources`)}
        </span>
      </span>
      {w.due && <span className="lex-due" title={`Next review: ${fmtDue(w.due_at)}`} />}
      <span className="lex-count">{w.use_count > 0 ? `×${w.use_count}` : w.source_count > 0 ? `s${w.source_count}` : "·"}</span>
      <button
        className="lex-ignore"
        title={showIgnored ? "Restore to the lexicon" : "Ignore this word"}
        aria-label={showIgnored ? `Restore ${w.lemma}` : `Ignore ${w.lemma}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggleIgnored(w, !showIgnored);
        }}
      >
        <Icon name={showIgnored ? "refresh" : "close"} size={12} />
      </button>
    </div>
  );
});

function nextStep(w: WordSummary): string {
  switch (w.mastery) {
    case "seen":
      return "Write a gloss in your own words, or use it in a stream — it moves forward as soon as you do.";
    case "looked_up":
      return "Recall it once in Review to reach Recognised.";
    case "recognised":
      return "Use it once in your own writing to reach Used.";
    case "used":
      return "Use it in one more note to own it.";
    default:
      return "Owned — it is already part of how you write.";
  }
}

// Under 150 ms nothing; past that the lexicon's shape and one quiet line.
function LexiconOpening() {
  const show = useAfter(true, 150);
  if (!show) return <div className="lexicon" />;
  return (
    <div className="lexicon lex-opening" data-testid="lexicon-opening">
      <ScreenSkeleton kind="lexicon" />
      <div className="wait-note lex-opening-note" role="status">
        Gathering the words you think with…
      </div>
    </div>
  );
}

export function Lexicon({ active }: { active: boolean }) {
  const app = useApp();
  const overview = useLoader(() => app.backend.lexiconOverview(), [app.vault?.path], () => peekLexicon<LexiconOverview>());
  const [tab, setTab] = useState<Tab>("words");
  const graphLoader = useLoader<LexiconGraph | null>(
    () => (tab === "links" ? app.backend.lexiconGraph() : Promise.resolve(null)),
    [tab, app.vault?.path],
  );
  const [masteryFilter, setMasteryFilter] = useState<string>("all");
  const [bandFilter, setBandFilter] = useState<FrequencyBand | "all">("all");
  const [showCommon, setShowCommon] = useState(false);
  const [query, setQuery] = useState("");
  const [showIgnored, setShowIgnored] = useState(false);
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
  const [guideCards, setGuideCards] = useState<WordCard[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const seq = useRef(0);

  const wasActive = useRef(false);
  useEffect(() => {
    if (!active) return;
    if (!wasActive.current) {
      wasActive.current = true;
      return;
    }
    overview.reload();
    graphLoader.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const data = overview.data;
  const words = data?.words ?? [];
  const ignoredWords = data?.ignored ?? [];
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

  // Editor / source reader clicks arrive as a word id in the store.
  useEffect(() => {
    if (!app.lexiconFocus) return;
    const id = app.lexiconFocus;
    app.clearLexiconFocus();
    setTab("words");
    setMasteryFilter("all");
    setBandFilter("all");
    setShowIgnored(false);
    void selectWord(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.lexiconFocus]);

  useEffect(() => {
    if (!data || card || cardLoading) return;
    const first = data.words[0];
    if (first) void selectWord(first.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, card, cardLoading]);

  // Guide examples: fetch the cards of words you already use in your own notes.
  useEffect(() => {
    if (tab !== "guide" || !data) return;
    const picks = data.words.filter((w) => w.use_count > 0).slice(0, 3);
    if (!picks.length) {
      setGuideCards([]);
      return;
    }
    let cancelled = false;
    Promise.all(picks.map((w) => app.backend.lexiconWord(w.id).catch(() => null)))
      .then((cards) => {
        if (!cancelled) setGuideCards(cards.filter((c): c is WordCard => c !== null));
      })
      .catch(() => {
        if (!cancelled) setGuideCards([]);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, data, app.backend]);

  const wordsById = useMemo(() => new Map(words.map((w) => [w.id, w])), [words]);
  const pool = useMemo(() => (showIgnored ? ignoredWords : words), [showIgnored, ignoredWords, words]);

  const filteredWords = useMemo(() => {
    const q = query.trim().toLowerCase();
    return pool.filter((w) => {
      if (masteryFilter !== "all" && w.mastery !== masteryFilter) return false;
      if (!showIgnored) {
        const band: FrequencyBand = w.band ?? "rare";
        if (bandFilter !== "all") {
          if (band !== bandFilter) return false;
        } else if (!showCommon && (band === "core" || band === "common")) {
          return false;
        }
      }
      if (q && !w.lemma.includes(q) && !(w.gloss ?? "").toLowerCase().includes(q) && !w.forms.some((f) => f.form.includes(q))) return false;
      return true;
    });
  }, [pool, masteryFilter, bandFilter, showCommon, showIgnored, query]);

  const filteredFamilies = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return families;
    return families.filter((f) => f.root.includes(q) || f.members.some((m) => m.includes(q)));
  }, [families, query]);

  const byMastery = stats?.by_mastery ?? {};
  const byBand = stats?.by_band ?? {};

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
      setShowIgnored(false);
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
      setShowIgnored(false);
      setMasteryFilter("all");
      overview.reload();
    } catch {
      /* no word matched — the list filter still applies */
    }
  };

  const toggleIgnored = async (w: WordSummary, ignored: boolean) => {
    try {
      const c = await app.backend.lexiconSetIgnored({ word_id: w.id, ignored });
      if (card?.word.id === w.id) setCard(c);
      overview.reload();
      app.toast(ignored ? `“${w.lemma}” ignored — it stays in your vault` : `“${w.lemma}” restored to the lexicon`, "ok");
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const useInNote = (w: WordSummary) => {
    const hint = w.gloss ?? w.origin_hint ?? "";
    const text = hint ? `Use “${w.lemma}” in a sentence of your own — ${hint}` : `Use “${w.lemma}” in a sentence of your own.`;
    app.openSurface("think", text);
  };

  const selectRef = useRef(selectWord);
  selectRef.current = selectWord;
  const onSelectWord = useCallback((id: string) => void selectRef.current(id), []);
  const toggleRef = useRef(toggleIgnored);
  toggleRef.current = toggleIgnored;
  const onToggleIgnored = useCallback((w: WordSummary, ignored: boolean) => void toggleRef.current(w, ignored), []);

  const virtualList = filteredWords.length > LEX_VIRTUAL_MIN;
  const lexWin = useVirtualWindow(filteredWords.length, LEX_ROW_H, listEl, () => 0, 8);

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

  const openTab = (t: Tab) => {
    setTab(t);
    if (t === "review") {
      setReviewIdx(0);
      setRevealed(false);
      setReviewedCount(0);
    }
    if (t === "links") graphLoader.reload();
  };

  const pickFromFamily = (wordId: string) => {
    void selectWord(wordId);
    setTab("words");
    setMasteryFilter("all");
    setShowIgnored(false);
  };

  if (overview.loading && !data) return <LexiconOpening />;

  return (
    <div className="lexicon">
      <PageHead
        className="lex-head"
        eyebrow={
          <>
            <Icon name="lexicon" size={12} />
            Lexicon · vocabulary
          </>
        }
        title="The words you think with"
        sub="Words arrive on their own from your streams and sources. Open one to see where it came from, what it travels with, and where you have already used it — then make it yours."
        actions={
          <>
            <div className="lib-search lex-search">
              <Icon name="search" size={16} />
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
                <IconButton icon="close" label="Clear search" size="sm" tooltip={false} onClick={() => setQuery("")} />
              )}
            </div>
            <Button variant="primary" icon="plus" onClick={() => setAddOpen((v) => !v)}>
              Add word
            </Button>
          </>
        }
      />

      {error && <ErrorState className="lex-error" title="The lexicon could not load" body={error} />}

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
            <Button variant="secondary" size="sm" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" disabled={addBusy || !addWord.trim()} onClick={() => void submitAdd()}>
              {addBusy ? "Adding…" : "Add to lexicon"}
            </Button>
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

      <div className="lex-found" data-testid="lex-auto-found">
        <div className="lex-found-main">
          <span className="lex-found-eyebrow">
            <Icon name="sprout" size={12} />
            Found in your vault
          </span>
          <span className="lex-found-num">
            <b>{fmtNum(stats?.auto_words ?? 0)}</b> words discovered on their own from your streams and sources
          </span>
          <span className="lex-found-meta">
            {fmtNum(stats?.new_this_week ?? 0)} new this week · {fmtNum(stats?.with_etymology ?? 0)} with roots (
            {Math.round((stats?.etymology_coverage ?? 0) * 100)}% etymology coverage)
          </span>
        </div>
        <Chip
          active={showIgnored}
          count={fmtNum(stats?.ignored_count ?? 0)}
          onClick={() => {
            setShowIgnored((v) => !v);
            setMasteryFilter("all");
          }}
        >
          Ignored
        </Chip>
      </div>

      {overview.error && (
        <div className="lib-error">
          <Icon name="spark" size={16} />
          {overview.error}
        </div>
      )}

      <Seg
        className="lex-tabs"
        ariaLabel="Lexicon views"
        value={tab}
        onChange={(t) => openTab(t)}
        options={[
          { value: "words", label: "Words", count: stats?.total_words ?? 0 },
          { value: "review", label: "Review", count: due.length },
          { value: "families", label: "Families", count: stats?.total_families ?? 0 },
          { value: "links", label: "Links", count: graphLoader.data ? graphLoader.data.nodes.filter((n) => n.kind === "word").length : undefined },
          { value: "guide", label: "Guide" },
        ]}
      />

      {tab === "words" && (
        <div className="lex-grid">
          <section className="lex-list-panel">
            <div className="chip-row lex-filters">
              <Chip active={masteryFilter === "all"} count={pool.length} onClick={() => setMasteryFilter("all")}>
                {showIgnored ? "Ignored" : "All"}
              </Chip>
              {MASTERY_ORDER.map((m) => (
                <Chip key={m} active={masteryFilter === m} count={byMastery[m] ?? 0} dot={MASTERY_COLOR[m]} onClick={() => setMasteryFilter(m)}>
                  {masteryLabel(m)}
                </Chip>
              ))}
            </div>
            {!showIgnored && (
              <div className="chip-row lex-bands" data-testid="lex-bands">
                <Chip active={bandFilter === "all"} count={fmtNum((byBand.uncommon ?? 0) + (byBand.rare ?? 0))} onClick={() => setBandFilter("all")}>
                  Worth learning
                </Chip>
                {FREQUENCY_BANDS.slice()
                  .reverse()
                  .map((b) => (
                    <Chip
                      key={b}
                      active={bandFilter === b}
                      count={fmtNum(byBand[b] ?? 0)}
                      onClick={() => setBandFilter(b)}
                      title={BAND_HINT[b]}
                      data-band={b}
                    >
                      {BAND_LABEL[b]}
                    </Chip>
                  ))}
                <Chip
                  className="lex-show-common"
                  active={showCommon}
                  data-testid="lex-show-common"
                  title="Core and Common words are the words you already know — they are hidden by default."
                  onClick={() => setShowCommon((v) => !v)}
                >
                  {showCommon ? "Hide common words" : "Show common words"}
                </Chip>
              </div>
            )}
            {!showIgnored && (
              <div className="lex-growth-mini">
                <div className="t-eyebrow">
                  <Icon name="sprout" size={12} />
                  Vocabulary growth
                </div>
                <GrowthChart points={data?.growth ?? []} height={82} />
              </div>
            )}
            {showIgnored && (
              <div className="lex-ignored-note">
                Ignored words stay in your vault and your streams — they only step out of the lexicon, review and links.
              </div>
            )}
            <div className={`lex-list${virtualList ? " lex-vlist" : ""}`} ref={setListEl}>
              {filteredWords.length === 0 ? (
                <div className="rail-empty">
                  {showIgnored
                    ? "Nothing ignored — every word found stays in the lexicon."
                    : !showCommon && bandFilter === "all" && !query.trim()
                      ? "No uncommon words yet — every word found so far is one you already know. Show common words to see them."
                      : "No words match that filter."}
                </div>
              ) : virtualList ? (
                <div className="lex-vspace" style={{ height: lexWin.total }}>
                  {filteredWords.slice(lexWin.start, lexWin.end).map((w, i) => (
                    <LexRow
                      key={w.id}
                      w={w}
                      active={card?.word.id === w.id}
                      showIgnored={showIgnored}
                      top={(lexWin.start + i) * LEX_ROW_H}
                      onSelect={onSelectWord}
                      onToggleIgnored={onToggleIgnored}
                    />
                  ))}
                </div>
              ) : (
                filteredWords.map((w) => (
                  <LexRow
                    key={w.id}
                    w={w}
                    active={card?.word.id === w.id}
                    showIgnored={showIgnored}
                    onSelect={onSelectWord}
                    onToggleIgnored={onToggleIgnored}
                  />
                ))
              )}
            </div>
          </section>

          <section className="lex-card-panel">
            {cardLoading && !card ? (
              <div className="rail-loading">Opening the word…</div>
            ) : !card ? (
              <EmptyState icon="lexicon" title="Pick a word" line="Choose a word on the left, or search for one to look it up." />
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
                onUseInNote={() => useInNote(card.word)}
                onToggleIgnored={() => void toggleIgnored(card.word, !card.word.ignored)}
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
              line={
                reviewedCount > 0
                  ? `You reviewed ${reviewedCount} word${reviewedCount === 1 ? "" : "s"}. Graded cards come back when their interval ends — again in 10 minutes, good in a day, easy in three.`
                  : "Words enter review when they appear in a source or you add them by hand, and leave once you own them (used in two notes or recalled)."
              }
              action={
                <Button variant="secondary" size="sm" iconRight="arrowRight" onClick={() => openTab("words")}>
                  Browse words
                </Button>
              }
            />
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
                        {reviewCard?.etymology && (
                          <div className="review-context">
                            <span className="mctx-kind">etymology</span>
                            <div className="review-snippet">{reviewCard.etymology.path ?? reviewCard.etymology.literal ?? reviewCard.etymology.hint}</div>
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
                    <button className="ui-btn ui-btn-primary review-reveal" onClick={() => setRevealed(true)}>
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
            <EmptyState icon="layers" title="No families yet" line="Families form from shared roots — write a word and its inflections show up here." />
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
                        const summary = wordsById.get(id);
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

      {tab === "links" && (
        <LinksView
          graph={graphLoader.data ?? null}
          loading={graphLoader.loading}
          error={graphLoader.error}
          card={card}
          onPick={(id) => void selectWord(id)}
          onOpenCard={(id) => pickFromFamily(id)}
        />
      )}

      {tab === "guide" && (
        <GuideView
          cards={guideCards}
          onOpenWord={(id) => pickFromFamily(id)}
          onGoReview={() => openTab("review")}
          onGoLinks={() => openTab("links")}
        />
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
  onUseInNote,
  onToggleIgnored,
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
  onUseInNote: () => void;
  onToggleIgnored: () => void;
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
  const etymology = card.etymology ?? null;
  const links = card.links ?? null;
  const ownNotes = card.occurrences.filter((o) => o.note_kind === "own");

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
            {w.auto_discovered && <span className="fact-chip">auto-found</span>}
            {w.ignored && <span className="fact-chip">ignored</span>}
            {w.due && <span className="due-chip">{fmtDue(w.due_at)}</span>}
          </div>
        </div>
        <div className="wcard-actions">
          <button className="ui-btn ui-btn-secondary" onClick={onUseInNote} title="Drop a prompt into Think">
            <Icon name="think" size={12} />
           Use in a stream
          </button>
          <button className="ui-btn ui-btn-secondary" onClick={onStartGloss}>
            <Icon name="marker" size={12} />
            {w.gloss ? "Edit gloss" : "Add gloss"}
          </button>
          <button className="ui-btn ui-btn-secondary" onClick={onToggleIgnored} title={w.ignored ? "Bring it back into the lexicon" : "Hide it from the lexicon, review and links"}>
            <Icon name={w.ignored ? "refresh" : "close"} size={12} />
            {w.ignored ? "Restore" : "Ignore"}
          </button>
        </div>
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
          <button className="ui-btn ui-btn-secondary" onClick={onCancelGloss}>
            Cancel
          </button>
          <button className="ui-btn ui-btn-primary" onClick={onSaveGloss}>
            Save
          </button>
        </div>
      ) : (
        <div className={`wcard-gloss ${w.gloss ? "" : "empty"}`}>{w.gloss ?? "No gloss yet — write the definition in your own words."}</div>
      )}

      <div className="wcard-next">
        <span className="wcard-next-label">Next step</span>
        <span className="wcard-next-text">{nextStep(w)}</span>
        {w.mastery !== "owned" && (
          <button className="ui-btn ui-btn-primary" onClick={onUseInNote}>
            Use it
            <Icon name="arrowRight" size={12} />
          </button>
        )}
      </div>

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
          <b>{w.use_count}</b> use{w.use_count === 1 ? "" : "s"} in your writing
        </span>
        <span>
          <b>{w.use_blocks}</b> note{w.use_blocks === 1 ? "" : "s"} · <b>{w.use_notes}</b> stream{w.use_notes === 1 ? "" : "s"}
        </span>
        <span>
          <b>{w.source_count}</b> in source{w.source_count === 1 ? "" : "s"}
        </span>
        <span className={`lex-band-card band-${w.band ?? "rare"}`} data-testid="lex-band" data-band={w.band ?? "rare"} title={BAND_HINT[w.band ?? "rare"]}>
          <b>{BAND_LABEL[w.band ?? "rare"]}</b>
          <em>{fmtRank(bestRank(w.lemma, w.forms.map((f) => f.form)))}</em>
        </span>
        {w.looked_up && <span className="fact-chip">looked up</span>}
        {w.recalled && <span className="fact-chip">recalled</span>}
        {w.added_manually && <span className="fact-chip">added by hand</span>}
      </div>

      <div className="wcard-sec lx-etym" data-testid="lex-etymology">
        <div className="t-eyebrow">
          Etymology
          {etymology && <em className="sec-count">{etymology.confidence === "curated" ? "curated history" : `${etymology.confidence} decomposition`}</em>}
        </div>
        {etymology ? (
          <>
            <div className="etym-path">{etymology.path ?? etymology.literal ?? etymology.hint}</div>
            {etymology.literal && etymology.path && etymology.literal !== etymology.path && <div className="etym-literal">{etymology.literal}</div>}
            <div className="etym-parts">
              {etymology.parts.map((p, i) => (
                <span key={`${p.form}-${i}`} className={`etym-part k-${p.kind}`} title={`${p.language} · ${p.kind}`}>
                  <b>{p.form}</b>
                  <span>{p.gloss}</span>
                  <em>{p.language}</em>
                </span>
              ))}
            </div>
            {etymology.cognates.length > 0 && (
              <div className="etym-cognates">
                <span className="lx-link-label">Cognates</span>
                <span>{etymology.cognates.join(" · ")}</span>
              </div>
            )}
            <div className="etym-source">{etymology.source} · offline dataset</div>
          </>
        ) : (
          <div className="rail-empty">No grounded root for this word yet — it stays unmarked rather than guessed.</div>
        )}
      </div>

      {links && (
        <div className="wcard-sec lx-links-sec" data-testid="lex-links">
          <div className="t-eyebrow">
            Word links
            <em className="sec-count">{links.root_form ? `root · ${links.root_form}` : "context"}</em>
          </div>
          {links.root_meaning && (
            <div className="lx-root-line">
              <b>{links.root_form ?? links.root_key}</b> — {links.root_meaning}
            </div>
          )}
          {links.root_siblings.length > 0 && (
            <div className="lx-link-group">
              <span className="lx-link-label">Same root</span>
              <div className="fam-members">
                {links.root_siblings.map((m) => (
                  <button key={m.id} className={`fam-chip m-${m.mastery}`} onClick={() => onPickFamily(m.id)} title={`${masteryLabel(m.mastery)} · ${m.use_count} uses · ${m.source_count} in sources`}>
                    <i style={{ background: MASTERY_COLOR[m.mastery] }} />
                    <span>{m.lemma}</span>
                    <em>{m.use_count > 0 ? `×${m.use_count}` : m.source_count > 0 ? `s${m.source_count}` : "—"}</em>
                  </button>
                ))}
              </div>
            </div>
          )}
          {links.cooccurring.length > 0 && (
            <div className="lx-link-group">
              <span className="lx-link-label">Co-occurs in your vault</span>
              <div className="lx-rel-list">
                {links.cooccurring.map((r) => (
                  <button key={r.word.id} className="lx-rel" onClick={() => onPickFamily(r.word.id)} title={`${r.shared_blocks} shared notes across ${r.shared_notes} streams`}>
                    <b>{r.word.lemma}</b>
                    <span>
                      {r.shared_blocks} note{r.shared_blocks === 1 ? "" : "s"} · {r.shared_notes} stream{r.shared_notes === 1 ? "" : "s"}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {links.nearest.length > 0 && (
            <div className="lx-link-group">
              <span className="lx-link-label">Nearest by context</span>
              <div className="lx-rel-list">
                {links.nearest.map((r) => (
                  <button key={r.word.id} className="lx-rel" onClick={() => onPickFamily(r.word.id)} title="Shared context normalised by how common each word is">
                    <b>{r.word.lemma}</b>
                    <span>{Math.round(r.score * 100)}% · {r.shared_blocks} block{r.shared_blocks === 1 ? "" : "s"}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {links.root_siblings.length === 0 && links.cooccurring.length === 0 && links.nearest.length === 0 && (
            <div className="rail-empty">No linked words yet — write it beside other words in a note and the links appear.</div>
          )}
        </div>
      )}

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
        {ownNotes.length > 0 && (
          <div className="lx-own-usage">
            <span className="lx-link-label">In your own notes · {ownNotes.length}</span>
            <div className="occ-list">
              {ownNotes.slice(0, 3).map((o, i) => (
                <button key={`${o.note_id}:${o.block_id}:${i}`} className="occ-row kind-own" onClick={() => onOpenNote(o.note_id)} title={`Open ${o.note_title}`}>
                  <span className="occ-top">
                    <span className="occ-kind">your note</span>
                    <span className="occ-title">{o.note_title}</span>
                    {o.count > 1 && <b className="occ-count">×{o.count}</b>}
                    <Icon name="arrowRight" size={12} />
                  </span>
                  <span className="occ-snippet">{o.snippet}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {card.occurrences.length === 0 ? (
          <div className="rail-empty">Not in any note yet — it lives only in the lexicon and its sources.</div>
        ) : (
          <div className="occ-list">
            {card.occurrences.slice(0, 12).map((o, i) => {
              const clickable = o.note_kind !== "source";
              const inner = (
                <>
                  <span className="occ-top">
                    <span className="occ-kind">{o.note_kind === "own" ? "your stream" : o.note_kind === "literature" ? "literature" : "source"}</span>
                    <span className="occ-title">{o.note_title}</span>
                    {o.count > 1 && <b className="occ-count">×{o.count}</b>}
                    {clickable && <Icon name="arrowRight" size={12} />}
                  </span>
                  <span className="occ-snippet">{o.snippet}</span>
                </>
              );
              const key = `${o.note_id}:${o.block_id}:${i}`;
              return clickable ? (
                <button
                  key={key}
                  className={`occ-row kind-${o.note_kind}`}
                  onClick={() => onOpenNote(o.note_id)}
                  title={`Open ${o.note_title}`}
                >
                  {inner}
                </button>
              ) : (
                <div key={key} className={`occ-row kind-${o.note_kind} static`} title={o.note_title}>
                  {inner}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {w.review_enabled && (
        <div className="wcard-review">
          <Icon name="refresh" size={12} />
          Review card active · {fmtDue(card.review.due_at)} · ease {card.review.ease.toFixed(2)} · reps {card.review.reps}
          {card.review.lapses > 0 ? ` · lapses ${card.review.lapses}` : ""}
          {card.review.last_grade ? ` · last ${card.review.last_grade}` : ""}
        </div>
      )}
    </div>
  );
}

// ----- links / map view -----------------------------------------------------

function LinksView({
  graph,
  loading,
  error,
  card,
  onPick,
  onOpenCard,
}: {
  graph: LexiconGraph | null;
  loading: boolean;
  error: string | null;
  card: WordCard | null;
  onPick: (id: string) => void;
  onOpenCard: (id: string) => void;
}) {
  const layout = useMemo(() => (graph ? layoutGraph(graph) : new Map<string, { x: number; y: number }>()), [graph]);
  const relatedIds = useMemo(() => {
    const out = new Set<string>();
    const links = card?.links;
    if (!links) return out;
    for (const m of links.root_siblings) out.add(m.id);
    for (const r of links.cooccurring.slice(0, 5)) out.add(r.word.id);
    for (const r of links.nearest.slice(0, 5)) out.add(r.word.id);
    return out;
  }, [card]);
  const labelIds = useMemo(() => {
    const out = new Set<string>();
    const links = card?.links;
    if (!links) return out;
    for (const m of links.root_siblings) out.add(m.id);
    for (const r of links.nearest.slice(0, 4)) out.add(r.word.id);
    return out;
  }, [card]);
  const selectedNodeId = card ? `w:${card.word.id}` : "";
  const counts = useMemo(() => {
    const c = { word: 0, family: 0, root: 0, cooccur: 0 };
    if (graph) {
      for (const n of graph.nodes) {
        if (n.kind === "word") c.word++;
        else if (n.kind === "family") c.family++;
        else if (n.kind === "root") c.root++;
      }
      for (const e of graph.edges) if (e.kind === "cooccur") c.cooccur++;
    }
    return c;
  }, [graph]);

  return (
    <div className="lx-map-wrap" data-testid="lex-links-view">
      <div className="lx-map-head">
        <div>
          <div className="t-eyebrow">
            <Icon name="link" size={12} />
            Word links · map
          </div>
          <p className="lx-map-sub">
            Family roots pull inflections together; etymology roots link words across families; grey threads are words that share your notes. Click a
            word to centre the map on it.
          </p>
        </div>
        <div className="lx-map-legend">
          <span><i className="lg-dot word" /> word · {counts.word}</span>
          <span><i className="lg-dot family" /> family · {counts.family}</span>
          <span><i className="lg-dot root" /> root · {counts.root}</span>
          <span><i className="lg-dot cooccur" /> co-occurs · {counts.cooccur}</span>
        </div>
      </div>
      {error && <ErrorState className="lex-error" title="The lexicon could not load" body={error} />}
      <div className="lx-map-grid">
        <section className="lx-map-canvas">
          {loading && !graph ? (
            <div className="rail-loading">Drawing the links…</div>
          ) : !graph || graph.nodes.length === 0 ? (
            <EmptyState icon="link" title="No links yet" line="Write a few words in your streams — the map grows as words meet each other." />
          ) : (
            <svg className="lx-graph" viewBox="0 0 900 520" role="img" aria-label="Lexicon word-link map">
              <g className="lx-edges">
                {graph.edges.map((e, i) => {
                  const a = layout.get(e.source);
                  const b = layout.get(e.target);
                  if (!a || !b) return null;
                  const active = e.source === selectedNodeId || e.target === selectedNodeId;
                  return (
                    <line
                      key={i}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      className={`lx-edge k-${e.kind} ${active ? "on" : ""}`}
                      strokeWidth={e.kind === "cooccur" ? Math.max(0.7, Math.min(2.4, e.weight * 3)) : 0.9}
                    />
                  );
                })}
              </g>
              <g className="lx-nodes">
                {graph.nodes.map((n) => {
                  const p = layout.get(n.id);
                  if (!p) return null;
                  const isSel = n.id === selectedNodeId;
                  const isRel = n.kind === "word" && relatedIds.has(n.id.slice(2));
                  const r = n.kind === "word" ? (isSel ? 7.5 : isRel ? 5.5 : 4) : 5 + Math.min(6, n.size);
                  const showLabel = n.kind !== "word" || isSel || labelIds.has(n.id.slice(2));
                  const fill = n.kind === "word" ? MASTERY_COLOR[(n.mastery ?? "seen") as Mastery] : "transparent";
                  return (
                    <g
                      key={n.id}
                      className={`lx-node k-${n.kind} ${isSel ? "on" : ""} ${isRel ? "rel" : ""}`}
                      transform={`translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`}
                      onClick={() => {
                        if (n.kind === "word") onPick(n.id.slice(2));
                      }}
                    >
                      <title>{`${n.label}${n.hint ? ` — ${n.hint}` : ""}`}</title>
                      {n.kind === "word" && isSel && <circle r={r + 5} className="lx-node-halo" />}
                      <circle r={r} fill={fill} className={`lx-node-dot k-${n.kind}`} />
                      {showLabel && (
                        <text className={`lx-node-label k-${n.kind}`} y={r + 12} textAnchor="middle">
                          {n.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          )}
        </section>
        <aside className="lx-map-side">
          {!card ? (
            <div className="rail-empty">Pick a word in the map or the word list to see its links.</div>
          ) : (
            <>
              <div className="lx-map-word">
                <div className="lx-map-word-main">
                  <span className="lx-map-lemma">{card.word.lemma}</span>
                  <span className="lx-map-sub2">{card.word.gloss ?? card.word.origin_hint ?? `family · ${card.word.family_root}`}</span>
                </div>
                <button className="ui-btn ui-btn-secondary" onClick={() => onOpenCard(card.word.id)}>
                  Open card
                  <Icon name="arrowRight" size={12} />
                </button>
              </div>
              {card.etymology?.root_form && (
                <div className="lx-root-line">
                  <b>{card.etymology.root_form}</b> — {card.etymology.root_meaning}
                </div>
              )}
              {card.links && card.links.root_siblings.length > 0 && (
                <div className="lx-link-group">
                  <span className="lx-link-label">Same root</span>
                  <div className="fam-members">
                    {card.links.root_siblings.map((m) => (
                      <button key={m.id} className="fam-chip" onClick={() => onPick(m.id)}>
                        <i style={{ background: MASTERY_COLOR[m.mastery] }} />
                        <span>{m.lemma}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {card.links && card.links.cooccurring.length > 0 && (
                <div className="lx-link-group">
                  <span className="lx-link-label">Co-occurs in your vault</span>
                  <div className="lx-rel-list">
                    {card.links.cooccurring.map((r) => (
                      <button key={r.word.id} className="lx-rel" onClick={() => onPick(r.word.id)}>
                        <b>{r.word.lemma}</b>
                        <span>
                          {r.shared_blocks} note{r.shared_blocks === 1 ? "" : "s"} · {r.shared_notes} stream{r.shared_notes === 1 ? "" : "s"}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {card.links && card.links.nearest.length > 0 && (
                <div className="lx-link-group">
                  <span className="lx-link-label">Nearest by context</span>
                  <div className="lx-rel-list">
                    {card.links.nearest.map((r) => (
                      <button key={r.word.id} className="lx-rel" onClick={() => onPick(r.word.id)}>
                        <b>{r.word.lemma}</b>
                        <span>{Math.round(r.score * 100)}% · {r.shared_blocks} block{r.shared_blocks === 1 ? "" : "s"}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {card.links && card.links.root_siblings.length === 0 && card.links.cooccurring.length === 0 && card.links.nearest.length === 0 && (
                <div className="rail-empty">No linked words yet for this word.</div>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

function layoutGraph(graph: LexiconGraph): Map<string, { x: number; y: number }> {
  const W = 900;
  const H = 520;
  const nodes: LexiconGraphNode[] = graph.nodes;
  const edges: LexiconGraphEdge[] = graph.edges;
  const n = nodes.length;
  const pos = new Map<string, { x: number; y: number; vx: number; vy: number }>();
  nodes.forEach((node, i) => {
    const angle = (i / Math.max(1, n)) * Math.PI * 2;
    const ring = node.kind === "word" ? 150 + (i % 9) * 16 : node.kind === "family" ? 70 + (i % 5) * 22 : 100 + (i % 6) * 24;
    pos.set(node.id, { x: W / 2 + Math.cos(angle) * ring, y: H / 2 + Math.sin(angle) * ring, vx: 0, vy: 0 });
  });
  const ids = nodes.map((x) => x.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const edgeList = edges
    .map((e) => ({ a: index.get(e.source), b: index.get(e.target), kind: e.kind, w: e.weight }))
    .filter((e): e is { a: number; b: number; kind: string; w: number } => e.a !== undefined && e.b !== undefined);
  const wordIdx = nodes.map((x, i) => (x.kind === "word" ? i : -1)).filter((i) => i >= 0);
  const ITER = 170;
  for (let it = 0; it < ITER; it++) {
    const alpha = 1 - it / ITER;
    const arr = ids.map((id) => pos.get(id)!);
    // repulsion among word nodes only (keeps hubs readable)
    for (let ai = 0; ai < wordIdx.length; ai++) {
      const pa = arr[wordIdx[ai]];
      for (let bi = ai + 1; bi < wordIdx.length; bi++) {
        const pb = arr[wordIdx[bi]];
        let dx = pa.x - pb.x;
        let dy = pa.y - pb.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = (ai % 2 ? 1 : -1) * 0.5;
          dy = (bi % 2 ? 1 : -1) * 0.5;
          d2 = 0.5;
        }
        const d = Math.sqrt(d2);
        const f = (2300 / d2) * alpha;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        pa.vx += fx;
        pa.vy += fy;
        pb.vx -= fx;
        pb.vy -= fy;
      }
    }
    // springs
    for (const e of edgeList) {
      const pa = arr[e.a];
      const pb = arr[e.b];
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const rest = e.kind === "cooccur" ? 86 : 46;
      const k = e.kind === "cooccur" ? 0.05 : 0.09;
      const f = (d - rest) * k * alpha;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      pa.vx += fx;
      pa.vy += fy;
      pb.vx -= fx;
      pb.vy -= fy;
    }
    // gravity + damping
    for (const p of arr) {
      p.vx += (W / 2 - p.x) * 0.0028 * alpha;
      p.vy += (H / 2 - p.y) * 0.0028 * alpha;
      p.vx *= 0.82;
      p.vy *= 0.82;
      p.x += Math.max(-18, Math.min(18, p.vx));
      p.y += Math.max(-18, Math.min(18, p.vy));
    }
  }
  // normalise into the viewBox with padding
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pos.values()) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const pad = 46;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanY);
  const offX = (W - spanX * scale) / 2;
  const offY = (H - spanY * scale) / 2;
  const out = new Map<string, { x: number; y: number }>();
  for (const [id, p] of pos) {
    out.set(id, { x: (p.x - minX) * scale + offX, y: (p.y - minY) * scale + offY });
  }
  return out;
}

// ----- guide -----------------------------------------------------------------

function GuideView({
  cards,
  onOpenWord,
  onGoReview,
  onGoLinks,
}: {
  cards: WordCard[];
  onOpenWord: (id: string) => void;
  onGoReview: () => void;
  onGoLinks: () => void;
}) {
  const steps: Array<{ n: string; title: string; body: string }> = [
    {
      n: "01",
      title: "Words find you",
      body: "Every content word you write in a stream, or meet in a source, lands in the Lexicon on its own — no list to maintain. The strip above counts what was discovered this week. Ignore a word and it steps out of the lexicon, review and links while staying in your streams.",
    },
    {
      n: "02",
      title: "Open a word",
      body: "Pick any word to see its etymology (root, parts, cognates), its family, and the words it travels with in your vault. Same-root words sit together; co-occurring and nearest words come from the notes you actually write.",
    },
    {
      n: "03",
      title: "Make it yours",
      body: "Write a gloss in your own words, then use the word in a stream — Use in a stream drops a prompt into Think. When it appears in two notes, or you recall it in review, you own it.",
    },
    {
      n: "04",
      title: "Review only what's due",
      body: "Grading is SM-2-lite: again lapses to ten minutes, hard eases off, good steps 1 → 3 days then multiplies by the ease factor, easy starts at three days and raises the ease.",
    },
    {
      n: "05",
      title: "Quiet in the margin",
      body: "While writing or reading a source, words in your Lexicon get a subtle underline: hover for the gloss, click to open the word card. Turn it off any time in Settings → Editor → Lexicon highlights.",
    },
  ];
  return (
    <div className="lx-guide" data-testid="lex-guide">
      <div className="lx-guide-steps">
        {steps.map((s) => (
          <div key={s.n} className="lx-guide-step">
            <span className="lx-guide-num">{s.n}</span>
            <div>
              <div className="lx-guide-title">{s.title}</div>
              <p className="lx-guide-body">{s.body}</p>
            </div>
          </div>
        ))}
      </div>
      <div className="lx-guide-examples">
        <div className="lx-guide-ex-head">
          <div>
            <div className="t-eyebrow">
              <Icon name="quote" size={12} />
             From your own streams
            </div>
            <p className="lx-guide-ex-sub">Real lines you wrote, with the words the Lexicon picked up from them.</p>
          </div>
          <div className="lx-guide-actions">
            <button className="ui-btn ui-btn-secondary" onClick={onGoLinks}>
              <Icon name="link" size={12} />
              See the link map
            </button>
            <button className="ui-btn ui-btn-secondary" onClick={onGoReview}>
              <Icon name="refresh" size={12} />
              Open review
            </button>
          </div>
        </div>
        {cards.length === 0 ? (
          <div className="rail-empty">Write a word from the lexicon in one of your notes and its own line will show up here.</div>
        ) : (
          <div className="lx-guide-cards">
            {cards.map((c) => {
              const occ = c.occurrences.find((o) => o.note_kind === "own");
              if (!occ) return null;
              return (
                <button key={c.word.id} className="lx-guide-card" onClick={() => onOpenWord(c.word.id)}>
                  <span className="lx-guide-card-top">
                    <b>{c.word.lemma}</b>
                    <span className="lx-guide-card-hint">{c.word.gloss ?? c.word.origin_hint ?? ""}</span>
                    <Icon name="arrowRight" size={12} />
                  </span>
                  <span className="lx-guide-card-snip">“{occ.snippet}”</span>
                  <span className="lx-guide-card-note">{occ.note_title}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
