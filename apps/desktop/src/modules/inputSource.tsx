// W108/W112/W115 — the Input module has its sources: YouTube, Essays, Books, Reddit. This is
// the small shared state for which one the Input surface is showing, and the
// source tabs that sit where the page title sits (YouTube | Essays) so the
// surface names itself and switches in one place.

import { createContext, useContext, type ReactNode } from "react";

export type InputSource = "youtube" | "essays" | "books" | "reddit";

export interface InputSourceCtx {
  source: InputSource;
  setSource: (next: InputSource) => void;
}

const Ctx = createContext<InputSourceCtx | null>(null);

export const InputCtx = Ctx;

export function useInputSource(): InputSourceCtx | null {
  return useContext(Ctx);
}

export const INPUT_SOURCE_KEY = "aswattha.input.source";

export function readInputSource(): InputSource {
  try {
    const v = localStorage.getItem(INPUT_SOURCE_KEY);
    return v === "essays" || v === "books" || v === "reddit" ? v : "youtube";
  } catch {
    return "youtube";
  }
}

export function writeInputSource(next: InputSource) {
  try {
    localStorage.setItem(INPUT_SOURCE_KEY, next);
  } catch {
    /* storage is optional */
  }
}

/** The two-sources switch, rendered as the page title. */
export function InputSourceTabs({ fallback }: { fallback: string }): ReactNode {
  const ctx = useInputSource();
  if (!ctx) return <span>{fallback}</span>;
  const tab = (id: InputSource, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={ctx.source === id}
      className={`in-tab${ctx.source === id ? " on" : ""}`}
      data-testid={`in-tab-${id}`}
      onClick={() => ctx.setSource(id)}
    >
      {label}
    </button>
  );
  return (
    <span className="in-tabs" role="tablist" aria-label="Input source">
      {tab("youtube", "YouTube")}
      {tab("essays", "Essays")}
      {tab("books", "Books")}
      {tab("reddit", "Reddit")}
    </span>
  );
}
