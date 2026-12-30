// Backend selection: Tauri IPC when running in the desktop webview, otherwise
// the in-memory demo vault so the UI can be developed and screenshot-tested in
// a plain browser.

import { invoke } from "@tauri-apps/api/core";
import { createDemoBackend } from "./demo";
import { createSyntheticBackend, syntheticCountFromLocation } from "../graph/synthetic";
import type { BoardFile, BoardSummary } from "../canvas/model";
import type {
  Attempt,
  AttemptInput,
  Backend,
  Bootstrap,
  CrystallizeOptions,
  CrystallizePreview,
  FlowCommitInput,
  FlowDraft,
  Graph,
  Highlight,
  HistoryView,
  HomeSummary,
  Judgement,
  JudgementInput,
  LinkRef,
  Backlink,
  NewNoteInput,
  NoteMoment,
  NoteRead,
  NoteSummary,
  NoteWriteResult,
  PracticeStore,
  RelationInput,
  SearchHit,
  Thought,
  ThoughtPatch,
  VaultInfo,
} from "./types";

export function isTauri(): boolean {
  return typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
}

function createTauriBackend(): Backend {
  const call = <T,>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args);
  return {
    kind: "tauri",
    bootstrap: () => call<Bootstrap>("bootstrap"),
    openVault: (path: string) => call<VaultInfo>("vault_open", { path }),
    createVault: (path: string, name?: string) => call<VaultInfo>("vault_create", { path, name: name ?? null }),
    pickFolder: () => call<string | null>("pick_folder"),
    listNotes: () => call<NoteSummary[]>("notes_list"),
    readNote: (id: string) => call<NoteRead>("note_read", { query: id }),
    writeNote: (id: string, body: string) => call<NoteWriteResult>("note_write", { query: id, body }),
    createNote: (input: NewNoteInput) =>
      call<NoteSummary>("note_create", {
        input: {
          title: input.title,
          body: input.body ?? "",
          note_type: input.note_type ?? null,
          tags: input.tags ?? [],
          folder: input.folder ?? null,
        },
      }),
    renameNote: (id: string, title: string) => call<NoteSummary>("note_rename", { query: id, title }),
    resolveNote: (query: string) => call<NoteSummary | null>("note_resolve", { query }),
    search: (query: string, limit = 20) => call<SearchHit[]>("search", { query, limit }),
    graph: () => call<Graph>("graph"),
    history: (id: string) => call<HistoryView>("note_history", { query: id }),
    versionSave: (id: string, label?: string) => call<NoteMoment>("version_save", { query: id, label: label ?? null }),
    restoreMoment: (id: string, blockId: string, momentId: string) =>
      call<NoteRead>("restore_moment", { query: id, block: blockId, moment: momentId }),
    restoreVersion: (id: string, versionId: string) =>
      call<NoteRead>("restore_version", { query: id, version: versionId }),
    listThoughts: () => call<Thought[]>("thoughts_list"),
    keepThought: (text: string) => call<Thought>("thought_keep", { text }),
    deleteThought: (id: string) => call<boolean>("thought_delete", { id }),
    updateThought: (id: string, patch: ThoughtPatch) =>
      call<Thought>("thought_update", { id, patch }),
    forkThought: (id: string, text?: string) =>
      call<Thought>("thought_fork", { id, text: text ?? null }),
    restoreThought: (thought: Thought) => call<Thought>("thought_restore", { thought }),
    crystallizePreview: (id: string, opts?: CrystallizeOptions) =>
      call<CrystallizePreview>("thought_crystallize_preview", {
        id,
        title: opts?.title ?? null,
        noteState: opts?.state ?? null,
        folder: opts?.folder ?? null,
        about: opts?.about ?? null,
      }),
    crystallizeThought: (id: string, opts?: CrystallizeOptions) =>
      call<NoteSummary>("thought_crystallize", {
        id,
        title: opts?.title ?? null,
        noteState: opts?.state ?? null,
        folder: opts?.folder ?? null,
        about: opts?.about ?? null,
      }),
    setNoteState: (id: string, to: string, reason?: string) =>
      call<NoteSummary>("note_set_state", { query: id, to, reason: reason ?? null }),
    setNoteRelations: (id: string, relations: RelationInput[]) =>
      call<NoteSummary>("note_set_relations", { query: id, relations }),
    setNoteExtra: (id: string, key: string, value: unknown) =>
      call<NoteSummary>("note_set_extra", { query: id, key, value: value ?? null }),
    flowDrafts: () => call<FlowDraft[]>("flow_drafts_list"),
    flowDraftSave: (draft: FlowDraft) => call<FlowDraft>("flow_draft_save", { draft }),
    flowDraftDelete: (id: string) => call<boolean>("flow_draft_delete", { id }),
    flowCommit: (input: FlowCommitInput) => call<NoteSummary>("flow_commit", { input }),
    practiceState: () => call<PracticeStore>("practice_state"),
    practiceAddHighlight: (note: string, quote: string) =>
      call<Highlight>("practice_add_highlight", { note, quote }),
    practiceRemoveHighlight: (id: string) => call<boolean>("practice_remove_highlight", { id }),
    practiceRecordAttempt: (input: AttemptInput) =>
      call<Attempt>("practice_record_attempt", { input }),
    practiceRecordJudgement: (input: JudgementInput) =>
      call<Judgement>("practice_record_judgement", { input }),
    practiceSetHighlightVerdict: (id: string, verdict: string) =>
      call<Highlight | null>("practice_set_highlight_verdict", { id, verdict }),
    practiceDismissCollision: (a: string, b: string) =>
      call<void>("practice_dismiss_collision", { a, b }),
    homeSummary: () => call<HomeSummary>("home_summary"),
    windowAction: (action: "minimize" | "toggle_maximize" | "close") => call<void>("window_action", { action }),
    listBoards: () => call<BoardSummary[]>("boards_list"),
    readBoard: (id: string) => call<BoardFile>("board_read", { id }),
    saveBoard: (file: BoardFile) => call<BoardSummary>("board_save", { file }),
    createBoard: (title?: string) => call<BoardFile>("board_create", { title: title ?? null }),
    deleteBoard: (id: string) => call<boolean>("board_delete", { id }),
  };
}

let cached: Backend | null = null;

export function getBackend(): Backend {
  if (!cached) {
    const synth = isTauri() ? 0 : syntheticCountFromLocation();
    cached = isTauri() ? createTauriBackend() : synth ? createSyntheticBackend(synth) : createDemoBackend();
  }
  return cached;
}

// Re-export the link/backlink types used by the editor rail.
export type { Backlink, LinkRef };
