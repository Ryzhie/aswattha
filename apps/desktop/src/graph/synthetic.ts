// Deterministic synthetic vault for scale tests of the Explore graph renderer.
// Enabled only with `?demoNodes=<n>` in the browser (e.g. ?demoNodes=5104); the
// normal demo vault and the Tauri backend are untouched.

import { analyzeVoiceBlocks, rollupVaultVoice } from "../lib/voice";
import { createBoardDoc, deserializeBoard, serializeBoard, type BoardFile, type BoardSummary } from "../canvas/model";
import { mulberry32 } from "../lib/format";
import { emptyBooksBackend } from "../library/booksDemo";
import { emptyLibraryBackend } from "../library/demoLibrary";
import { emptyYouTubeBackend } from "../lib/youtubeDemo";
import { emptyLifeBackend } from "../lib/lifeDemo";
import { emptyQuestionsBackend } from "../lib/questionsDemo";
import { emptyEssaysBackend } from "../lib/essaysDemo";
import { emptyWebBackend } from "../lib/webDemo";
import { emptyRedditBackend } from "../lib/redditDemo";
import { emptyReadingBackend } from "../lib/booksDemo";
import { emptyPluginsBackend } from "../lib/pluginsDemo";
import type { ThoughtBackend } from "../editor/types";
import type {
  Attempt,
  Backend,
  BlockLinkKind,
  BlockLinkView,
  BlockView,
  Bootstrap,
  CommitResult,
  CrystallizePreview,
  DiffResult,
  FlowDraft,
  Fork,
  Graph,
  GraphEdge,
  GraphNode,
  Highlight,
  HistoryView,
  HomeSummary,
  InferredKind,
  Judgement,
  Lens,
  Moment,
  NoteAtView,
  NoteMoment,
  NoteRead,
  NoteSummary,
  PracticeStore,
  RelationSuggestion,
  SearchHit,
  Thought,
  VaultInfo,
} from "../lib/types";

const REGION_NAMES = [
  "spec.ph",
  "spec.ma",
  "ph.3.4.1",
  "ma.y1.10",
  "ma.y1.14",
  "ma.y2.2",
  "book.ma-y1-pure",
  "book.ma-y2-pure",
  "ma.y2.11",
  "book.ma-y1-sm",
];

const REGION_TITLES: Record<string, string[]> = {
  "spec.ph": ["Current electricity — field notes", "Charge carriers in a wire", "Resistivity: why length matters", "Kirchhoff in one page", "Potential dividers"],
  "spec.ma": ["Differentiating from first principles", "The chain rule, geometrically", "Stationary points checklist", "Implicit differentiation — worked", "Second derivative test"],
  "ph.3.4.1": ["Progressive waves — definitions", "Phase difference, two sources", "Stationary waves on a string", "Nodes and antinodes", "Wave speed on a stretched wire"],
  "ma.y1.10": ["Vectors: adding without arrows", "Position vectors and midpoints", "Scalar product intuition", "Geometric proof with vectors"],
  "ma.y1.14": ["Exponentials and logs", "Why e appears in growth", "Modelling with exponentials", "Log graphs as straight lines"],
  "ma.y2.2": ["Functions: domain and range", "Composite functions", "Inverse functions, one-to-one", "Transformations of graphs"],
  "book.ma-y1-pure": ["Pure Y1 — chapter map", "Quadratics beyond the formula", "Proof by exhaustion vs deduction", "Algebraic fractions, cleanly"],
  "book.ma-y2-pure": ["Pure Y2 — chapter map", "Parametric equations", "Differential equations, first look", "Numerical methods: sign change"],
  "ma.y2.11": ["Integration as accumulation", "By parts without the table", "Substitution: choosing u", "Areas under curves"],
  "book.ma-y1-sm": ["Stats & mechanics Y1 map", "Data representation choices", "Probability trees", "Kinematics graphs"],
};

const REGION_STATES = ["permanent", "fleeting", "literature", "developing", "permanent", "literature", "evergreen", "evergreen", "developing", "literature"];
const FIELD_STATES = ["fleeting", "developing", "permanent", "literature"];
const FIELD_TITLES = [
  "QA — PH topic 5.1 Current Electricity",
  "QA — PH topic 3.1 Progressive waves",
  "QA — PH topic 4.1 Force, energy & momentum",
  "QA — PH topic 7.5 Magnetic fields",
  "READ ME — TOPIC NOTES",
  "REBUILDING PLANNER",
  "spec.cs",
  "Collision: waves × vectors",
  "Why streams die in folders",
  "The ashvattha inversion",
  "MCP tool notes",
  "Questions I keep circling",
  "Vector vs parametric",
  "Proof by contradiction — examples",
  "Reading queue",
  "Loose leaf — 28 Dec",
];
const FRESH_TITLES = [
  "Weekly review — 29 Dec",
  "What the planner keeps missing",
  "Ask: does Think need search?",
  "Garden publish: first stream",
  "Vault migration checklist",
  "Graph colour by state?",
  "Essay: attention as input",
  "Reading: The Beginning of Infinity",
];

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export interface SyntheticVault {
  notes: NoteSummary[];
  graph: Graph;
}

export function buildSyntheticVault(count: number): SyntheticVault {
  const rnd = mulberry32(20261229);
  const now = Date.now();
  const DAY = 86_400_000;
  const spanStart = now - 360 * DAY;
  const spanEnd = now - 7 * DAY;
  const freshCount = Math.min(48, Math.max(0, Math.round(count * 0.01)));
  const clusterTotal = Math.min(count - freshCount, Math.round(count * 0.2));
  const basePerRegion = Math.floor(clusterTotal / REGION_NAMES.length);
  const extra = clusterTotal - basePerRegion * REGION_NAMES.length;
  const clusterCounts = REGION_NAMES.map((_, ri) => basePerRegion + (ri < extra ? 1 : 0));
  const fieldCount = Math.max(0, count - freshCount - clusterTotal);

  const notes: NoteSummary[] = [];
  const graphNodes: GraphNode[] = [];
  const graphEdges: GraphEdge[] = [];
  const outCount = new Map<string, number>();
  const inCount = new Map<string, number>();
  const regionNodeIds: string[][] = REGION_NAMES.map(() => []);
  const hubIds: string[][] = REGION_NAMES.map(() => []);
  const fieldIds: string[] = [];

  const addEdge = (from: string, to: string) => {
    if (from === to) return;
    graphEdges.push({ from, to, kind: "link", count: 1 });
    outCount.set(from, (outCount.get(from) ?? 0) + 1);
    inCount.set(to, (inCount.get(to) ?? 0) + 1);
  };

  let seq = 0;
  const addNote = (title: string, path: string, state: string, createdMs: number, updatedMs: number) => {
    seq++;
    const id = `01SYN${String(seq).padStart(20, "0")}`;
    const tags = ["synthetic"];
    notes.push({
      id,
      path,
      title,
      note_type: state,
      tags,
      aliases: [],
      created: iso(createdMs),
      updated: iso(updatedMs),
      updated_ms: updatedMs,
      block_count: 1,
    });
    graphNodes.push({
      id,
      title,
      path,
      tags,
      aliases: [],
      updated_ms: updatedMs,
      link_count: 0,
      backlink_count: 0,
    });
    return id;
  };

  // Region clusters: every 8th note is a hub.
  REGION_NAMES.forEach((name, ri) => {
    const n = clusterCounts[ri];
    const pool = REGION_TITLES[name];
    for (let k = 0; k < n; k++) {
      const title = k < pool.length ? pool[k] : `${pool[k % pool.length]} · ${Math.floor(k / pool.length) + 1}`;
      const created = spanStart + rnd() * (spanEnd - spanStart);
      const updated = created + rnd() * 2 * DAY;
      const id = addNote(title, `notes/${name}/${slugify(title)}.md`, REGION_STATES[ri % REGION_STATES.length], created, Math.min(now, updated));
      regionNodeIds[ri].push(id);
      if (k % 8 === 0) hubIds[ri].push(id);
    }
  });

  // Fresh notes near cluster cores (updated within the last 5 days).
  for (let i = 0; i < freshCount; i++) {
    const ri = i % REGION_NAMES.length;
    const name = REGION_NAMES[ri];
    const title = `${FRESH_TITLES[i % FRESH_TITLES.length]}${i >= FRESH_TITLES.length ? ` · ${Math.floor(i / FRESH_TITLES.length) + 1}` : ""}`;
    const updated = now - rnd() * 5 * DAY;
    const created = updated - (1 + rnd() * 4) * DAY;
    const id = addNote(title, `notes/${name}/${slugify(title)}.md`, REGION_STATES[ri % REGION_STATES.length], created, updated);
    regionNodeIds[ri].push(id);
  }

  // Field notes: root-level, spread over the whole timeline.
  for (let k = 0; k < fieldCount; k++) {
    const title = k < FIELD_TITLES.length ? FIELD_TITLES[k] : `${FIELD_TITLES[k % FIELD_TITLES.length]} · ${Math.floor(k / FIELD_TITLES.length) + 1}`;
    const created = spanStart + rnd() * (spanEnd - spanStart);
    const updated = Math.min(now, created + rnd() * 3 * DAY);
    const id = addNote(title, `notes/${slugify(title)}.md`, FIELD_STATES[Math.floor(rnd() * FIELD_STATES.length)], created, updated);
    fieldIds.push(id);
  }

  // Cluster threads: every non-hub links to a hub + its next neighbour.
  REGION_NAMES.forEach((_, ri) => {
    const ids = regionNodeIds[ri];
    const hubs = hubIds[ri];
    if (!hubs.length) return;
    for (let k = 0; k < ids.length; k++) {
      if (k % 8 === 0) {
        // Hub → next hub keeps the hub degree well above the hub threshold.
        addEdge(ids[k], hubs[(hubs.indexOf(ids[k]) + 1) % hubs.length]);
        continue;
      }
      addEdge(ids[k], hubs[k % hubs.length]);
      addEdge(ids[k], ids[(k + 1) % ids.length]);
    }
  });

  // Cross-region bridges between hubs (26).
  for (let b = 0; b < 26; b++) {
    const ra = Math.floor(rnd() * REGION_NAMES.length);
    let rb = Math.floor(rnd() * REGION_NAMES.length);
    if (rb === ra) rb = (ra + 1) % REGION_NAMES.length;
    const ha = hubIds[ra];
    const hb = hubIds[rb];
    if (!ha.length || !hb.length) continue;
    addEdge(ha[Math.floor(rnd() * ha.length)], hb[Math.floor(rnd() * hb.length)]);
  }

  // Field threads (46).
  for (let f = 0; f < 46 && fieldIds.length > 2; f++) {
    const a = fieldIds[Math.floor(rnd() * fieldIds.length)];
    const b = fieldIds[Math.floor(rnd() * fieldIds.length)];
    addEdge(a, b);
  }

  for (const n of graphNodes) {
    n.link_count = outCount.get(n.id) ?? 0;
    n.backlink_count = inCount.get(n.id) ?? 0;
  }

  return { notes, graph: { nodes: graphNodes, edges: graphEdges, unresolved: [] } };
}

export function syntheticCountFromLocation(): number {
  if (typeof window === "undefined" || !window.location) return 0;
  try {
    const raw = new URLSearchParams(window.location.search).get("demoNodes");
    if (!raw) return 0;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n >= 10 ? Math.min(n, 50_000) : 0;
  } catch {
    return 0;
  }
}

export function createSyntheticBackend(count: number): Backend {
  const { notes, graph } = buildSyntheticVault(count);
  const byId = new Map(notes.map((n) => [n.id, n]));
  const vault: VaultInfo = {
    path: "/synthetic",
    name: `Synthetic · ${count.toLocaleString("en-US")} streams`,
    note_count: notes.length,
    state_dir: "",
    index_path: "",
  };
  const sorted = [...notes].sort((a, b) => b.updated_ms - a.updated_ms);
  const boardFiles: Record<string, BoardFile> = {};
  let boardSeq = 1;
  const seedBoard = serializeBoard(createBoardDoc("brd_synthetic", "Synthetic board"));
  boardFiles[seedBoard.id] = seedBoard;
  const summarizeBoard = (file: BoardFile): BoardSummary => {
    const doc = deserializeBoard(file);
    let itemCount = 0;
    for (const it of Object.values(doc.items)) if (it.kind !== "meta") itemCount++;
    return { id: doc.id, title: doc.title, mode: doc.mode, created_at_ms: doc.created_at_ms, updated_at_ms: doc.updated_at_ms, item_count: itemCount };
  };
  const readNote = (id: string): NoteRead => {
    const n = byId.get(id) ?? sorted[0];
    return {
      note: { ...n, blocks: [], edges: [] },
      markdown: `# ${n.title}\n\nSynthetic stream in the scale-test vault.\n`,
      backlinks: [],
      links: [],
    };
  };
  const emptyHistory = (noteId: string): HistoryView => ({ note_id: noteId, blocks: [], note_moments: [] });
  const emptyDiff = (): DiffResult => ({ change_count: 0, changes: [], old_runs: [], new_runs: [], unified_runs: [] });
  const syntheticBlock = (blockId: string, takeId: string): BlockView => ({
    id: blockId,
    position: 0,
    take_id: takeId,
    text: "",
    takes: [],
    moment_count: 0,
    updated_at: 0,
    links: [],
  });
  const readOnly = (what: string): never => {
    throw new Error(`Synthetic vault is read-only (${what})`);
  };
  const thought: ThoughtBackend = {
    async tree(noteId) {
      return { note_id: noteId, title: byId.get(noteId)?.title ?? "Stream", roots: [], folded: [] };
    },
    async branchBlock() {
      return readOnly("branch");
    },
    async indentBlock() {
      return readOnly("indent");
    },
    async outdentBlock() {
      return readOnly("outdent");
    },
    async splitBlock() {
      return readOnly("split block");
    },
    async splitSentences() {
      return readOnly("split sentences");
    },
    async editBlock() {
      return readOnly("edit block");
    },
    async setKind() {
      return readOnly("set kind");
    },
    async setSynthesis() {
      return readOnly("synthesis");
    },
    async deleteBlock() {
      return readOnly("delete block");
    },
    async restoreBlock() {
      return readOnly("restore block");
    },
    async fold() {
      return readOnly("fold");
    },
    async markBlock() {
      return readOnly("mark");
    },
    async markLink() {
      return readOnly("mark link");
    },
    async unmarkBlock() {
      return readOnly("unmark");
    },
    async embeds() {
      return [];
    },
    async resolveReference() {
      return readOnly("resolve");
    },
    async suggestLinks() {
      return [];
    },
    async insertBlock() {
      return readOnly("insert");
    },
    async sectionCreate() {
      return readOnly("section");
    },
    async sectionRename() {
      return readOnly("section");
    },
    async sectionDelete() {
      return readOnly("section");
    },
    async sectionAssign() {
      return readOnly("section");
    },
    async promoteThought() {
      return readOnly("promote");
    },
    async synthesizeThoughts() {
      return readOnly("synthesize");
    },
    async promoteInto() {
      return readOnly("promote");
    },
    async thoughtRefs() {
      return [];
    },
  };
  return {
    ...emptyLibraryBackend(),
    ...emptyBooksBackend(),
    ...emptyYouTubeBackend(),
    ...emptyLifeBackend(),
    ...emptyQuestionsBackend(),
    ...emptyEssaysBackend(),
    ...emptyWebBackend(),
    ...emptyRedditBackend(),
    ...emptyReadingBackend(),
    ...emptyPluginsBackend(),
    quoteMatch: async () => null,
    quoteInsert: async () => readOnly("quote"),
    quoteConvert: async () => readOnly("quote"),
    kind: "demo",
    thought,
    async thoughtLibrary() {
      return [];
    },
    async bootstrap(): Promise<Bootstrap> {
      return { vault, last_vault: null, recent_vaults: [], boot_error: null, config_path: "" };
    },
    async openVault() {
      return vault;
    },
    async createVault() {
      return vault;
    },
    async pickFolder() {
      return null;
    },
    async exportAsw(query: string) {
      return `@title ${query}\n`;
    },
    async exportAswVault() {
      return [];
    },
    async listNotes() {
      return sorted;
    },
    async readNote(id: string) {
      return readNote(id);
    },
    async writeNote(id: string, body: string) {
      const n = byId.get(id) ?? sorted[0];
      return { note: n, markdown: body, outcome: { note_id: n.id, path: n.path, title: n.title, status: "noop", blocks_added: 0, blocks_updated: 0, blocks_removed: 0, moments_added: 0 } };
    },
    async createNote() {
      return sorted[0];
    },
    async renameNote(id: string, title: string) {
      return { ...(byId.get(id) ?? sorted[0]), title };
    },
    async moveNote(id: string, path: string) {
      return { ...(byId.get(id) ?? sorted[0]), path };
    },
    async listFolders() {
      return [] as string[];
    },
    async createFolder() {
      return readOnly("create folder");
    },
    async renameFolder() {
      return readOnly("rename folder");
    },
    async resolveNote(query: string) {
      const q = query.toLowerCase();
      return sorted.find((n) => n.title.toLowerCase().includes(q)) ?? null;
    },
    async search(query: string, limit = 20): Promise<SearchHit[]> {
      const q = query.toLowerCase();
      const hits: SearchHit[] = [];
      for (const n of sorted) {
        if (n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q)) {
          hits.push({ note_id: n.id, path: n.path, title: n.title, snippet: `Synthetic match for “${query}”.`, score: 1 });
          if (hits.length >= limit) break;
        }
      }
      return hits;
    },
    async graph() {
      return graph;
    },
    async concepts() {
      return [];
    },
    async conceptSuggestions() {
      return [];
    },
    async conceptDetail(id: string): Promise<import("../lib/types").ConceptDetail> {
      return readOnly("concept " + id);
    },
    async conceptsRecompute(): Promise<import("../lib/types").ConceptRecomputeReport> {
      return { created: 0, updated: 0, dissolved: 0, kept: 0, suggestions: 0, concepts: [], ms: 0 };
    },
    async conceptsTick(): Promise<import("../lib/types").ConceptRecomputeReport | null> {
      return null;
    },
    async conceptPromote(): Promise<import("../lib/types").Concept> {
      return readOnly("concept promote");
    },
    async conceptAddNote(): Promise<import("../lib/types").Concept> {
      return readOnly("concept note");
    },
    async conceptRemoveNote(): Promise<import("../lib/types").Concept> {
      return readOnly("concept note");
    },
    async conceptRename(): Promise<import("../lib/types").Concept> {
      return readOnly("concept rename");
    },
    async conceptSetColor(): Promise<import("../lib/types").Concept> {
      return readOnly("concept colour");
    },
    async conceptMerge(): Promise<import("../lib/types").Concept> {
      return readOnly("concept merge");
    },
    async conceptDissolve(): Promise<void> {
      return readOnly("concept dissolve");
    },
    async conceptDismiss(): Promise<void> {
      return readOnly("concept dismiss");
    },
    async conceptAccept(): Promise<import("../lib/types").Concept> {
      return readOnly("concept accept");
    },
    async history(id: string) {
      return emptyHistory(id);
    },
    async versionSave(_id: string, label?: string): Promise<NoteMoment> {
      return { id: `syn_mom_${Date.now()}`, kind: "manual", label: label ?? null, created_at: Date.now(), entries: [] };
    },
    async restoreMoment(id: string) {
      return readNote(id);
    },
    async restoreVersion(id: string) {
      return readNote(id);
    },
    async noteAt(id: string, versionId: string): Promise<NoteAtView> {
      return {
        note_id: id,
        note_moment: { id: versionId, kind: "manual", label: null, created_at: 0, entries: [] },
        blocks: [],
      };
    },
    async compareVersions(): Promise<DiffResult> {
      return emptyDiff();
    },
    async compareMoments(): Promise<DiffResult> {
      return emptyDiff();
    },
    async blockCommit(id: string): Promise<CommitResult> {
      return { note_id: id, moments: [], note_moment: null };
    },
    async quietCapture(): Promise<Moment[]> {
      return [];
    },
    async branchTake(_id: string, blockId: string, fromTake?: string): Promise<BlockView> {
      return syntheticBlock(blockId, fromTake ?? "");
    },
    async newBlankTake(_id: string, blockId: string): Promise<BlockView> {
      return syntheticBlock(blockId, "");
    },
    async chooseTake(_id: string, blockId: string, takeId: string): Promise<BlockView> {
      return syntheticBlock(blockId, takeId);
    },
    async labelTake(_id: string, blockId: string, takeId: string): Promise<BlockView> {
      return syntheticBlock(blockId, takeId);
    },
    async listLenses(): Promise<Lens[]> {
      return [];
    },
    async saveLens(_id: string, name: string): Promise<Lens> {
      return { id: `lens_syn_${Date.now()}`, name, choices: {}, created_at: Date.now() };
    },
    async applyLens(id: string): Promise<NoteRead> {
      return readNote(id);
    },
    async forkNote(): Promise<NoteSummary> {
      return sorted[0];
    },
    async listForks(): Promise<Fork[]> {
      return [];
    },
    async saveDiffNote(): Promise<NoteSummary> {
      return sorted[0];
    },
    async listThoughts(): Promise<Thought[]> {
      return [];
    },
    async keepThought(text: string): Promise<Thought> {
      return { id: `thg_syn_${Date.now()}`, text, at: Date.now() };
    },
    async deleteThought() {
      return false;
    },
    async crystallizeThought() {
      return sorted[0];
    },
    async updateThought(id: string): Promise<Thought> {
      return { id, text: "", at: Date.now() };
    },
    async forkThought(): Promise<Thought> {
      return { id: `thg_syn_${Date.now()}`, text: "", at: Date.now() };
    },
    async restoreThought(): Promise<Thought> {
      return { id: `thg_syn_${Date.now()}`, text: "", at: Date.now() };
    },
    async crystallizePreview(id: string): Promise<CrystallizePreview> {
      return { thought_id: id, title: "Synthetic", state: "fleeting", path: "notes/synthetic.md", blocks: [], tags: [], about_note: null, links_to_add: [] };
    },
    async setNoteState() {
      return sorted[0];
    },
    async setNoteRelations() {
      return sorted[0];
    },
    async setNoteExtra() {
      return sorted[0];
    },
    async setNoteTags() {
      return sorted[0];
    },
    async tagCounts() {
      return [];
    },
    async renameTag(from: string, to: string) {
      return { from, to, notes_changed: 0, note_ids: [] };
    },
    async deleteTag(tag: string) {
      return { tag, notes_changed: 0, note_ids: [] };
    },
    async flowDrafts(): Promise<FlowDraft[]> {
      return [];
    },
    async flowDraftSave(draft: FlowDraft): Promise<FlowDraft> {
      return { ...draft, id: draft.id || `dft_syn_${Date.now()}` };
    },
    async flowDraftDelete() {
      return false;
    },
    async flowCommit() {
      return sorted[0];
    },
    async practiceState(): Promise<PracticeStore> {
      return { version: 1, highlights: [], attempts: [], judgements: [], dismissed_collisions: [] };
    },
    async practiceAddHighlight(): Promise<Highlight> {
      return { id: `hlt_syn_${Date.now()}`, note_id: sorted[0].id, note_title: sorted[0].title, quote: "", created_at: Date.now() };
    },
    async practiceRemoveHighlight() {
      return false;
    },
    async practiceRecordAttempt(): Promise<Attempt> {
      return { id: `att_syn_${Date.now()}`, kind: "blind_recall", created_at: Date.now() };
    },
    async practiceRecordJudgement(): Promise<Judgement> {
      return { id: `jdg_syn_${Date.now()}`, kind: "connect", proposal: "", verdict: "not_now", created_at: Date.now() };
    },
    async practiceSetHighlightVerdict(): Promise<Highlight | null> {
      return null;
    },
    async practiceDismissCollision() {
      return;
    },
    async homeSummary(): Promise<HomeSummary> {
      return {
        notes: notes.length,
        written_this_week: 48,
        new_this_week: 48,
        thoughts_kept: 0,
        versions_this_week: 0,
        streak_days: 1,
        last_note: null,
        tends: [],
        week: [],
      };
    },
    async windowAction() {
      /* browser-only */
    },
    async listBoards() {
      return Object.values(boardFiles)
        .map(summarizeBoard)
        .sort((a, b) => b.updated_at_ms - a.updated_at_ms || a.id.localeCompare(b.id));
    },
    async readBoard(id: string) {
      const file = boardFiles[id];
      if (!file) throw new Error(`board not found: ${id}`);
      return file;
    },
    async saveBoard(file: BoardFile) {
      const next = { ...file, updated_at_ms: Date.now() };
      boardFiles[next.id] = next;
      return summarizeBoard(next);
    },
    async createBoard(title?: string) {
      const id = `brd_syn${String(boardSeq++).padStart(4, "0")}`;
      const file = serializeBoard(createBoardDoc(id, title?.trim() || "Untitled board"));
      boardFiles[file.id] = file;
      return file;
    },
    async deleteBoard(id: string) {
      if (!boardFiles[id]) return false;
      delete boardFiles[id];
      return true;
    },
    async blockLinks() {
      return [];
    },
    async setBlockLink(
      _id: string,
      from: string,
      to: string,
      kind: BlockLinkKind,
      origin: "explicit" | "inferred" = "explicit",
    ): Promise<BlockLinkView> {
      return { id: `edg_syn_${Date.now()}`, from, to, type: kind, origin, created_at: Date.now(), stale: false };
    },
    async clearBlockLink() {
      return false;
    },
    async confirmBlockLink() {
      return readOnly("confirm block link");
    },
    async inferBlockLinks() {
      return [];
    },
    async suggestBlockTarget() {
      return null;
    },
    async inferBlockKind(text: string): Promise<InferredKind> {
      const t = text.trim();
      if (!t) return { kind: "plain", confidence: 0, reason: "empty" };
      if (t.startsWith("# ")) return { kind: "heading", confidence: 0.95, reason: "starts with “#”" };
      if (t.endsWith("?")) return { kind: "question", confidence: 0.92, reason: "ends with “?”" };
      if (t.split(/\s+/).length > 5) return { kind: "claim", confidence: 0.65, reason: "a bare declarative sentence" };
      return { kind: "plain", confidence: 0.5, reason: "a short fragment" };
    },
    async blockAnnotations() {
      return {};
    },
    async suggestRelationType(): Promise<RelationSuggestion> {
      return { type_id: "extends", reason: "no strong cue — the default associative link" };
    },
    async voiceNote(id: string) {
      return analyzeVoiceBlocks(id, []);
    },
    async voiceVault() {
      return rollupVaultVoice([]);
    },
  };
}
