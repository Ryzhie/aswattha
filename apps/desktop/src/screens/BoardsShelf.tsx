// W53 — the Boards shelf. Every board is a vault document, so there is one
// place that lists them all: the Board surface itself (a "board" tab with no
// boardId) and the sidebar's Boards tab. Nothing here creates a default board
// until the person asks for one.
import { useEffect, useMemo, useState } from "react";
import { Chip } from "../ui";
import { PlateFigure, SeedPodPlate } from "../ui/botanical";
import { timeAgo } from "../lib/format";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";
import "../styles/boards.css";

function BoardRow({
  id,
  title,
  count,
  updatedMs,
  onOpen,
  onRename,
  onDelete,
}: {
  id: string;
  title: string;
  count: number;
  updatedMs: number;
  onOpen: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);

  useEffect(() => {
    setValue(title);
  }, [title]);

  const commit = () => {
    setEditing(false);
    const next = value.trim();
    if (next && next !== title) onRename(next);
    else setValue(title);
  };

  return (
    <li className="bsh-row" data-testid="boards-shelf-row" data-board-id={id}>
      {editing ? (
        <input
          className="bsh-rename"
          data-testid="boards-shelf-rename"
          autoFocus
          value={value}
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
            if (e.key === "Escape") {
              setEditing(false);
              setValue(title);
            }
          }}
        />
      ) : (
        <button className="bsh-open" onClick={onOpen} title={`Open ${title}`}>
          <span className="bsh-title">{title}</span>
          <span className="bsh-meta">
            {count} {count === 1 ? "note" : "notes"} · updated {timeAgo(updatedMs)}
          </span>
        </button>
      )}
      <button
        className="bsh-act"
        title="Rename board"
        aria-label={`Rename ${title}`}
        onClick={() => {
          setValue(title);
          setEditing(true);
        }}
      >
        <Icon name="edit" size={12} />
      </button>
      <button className="bsh-act danger" title="Delete board" aria-label={`Delete ${title}`} onClick={onDelete}>
        <Icon name="trash" size={12} />
      </button>
    </li>
  );
}

export function BoardsShelf({ active = true, variant = "page" }: { active?: boolean; variant?: "page" | "sidebar" }) {
  const app = useApp();
  const { boards, refreshBoards, renameBoard, deleteBoard, openBoard, backend, toast } = app;
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (active) void refreshBoards();
  }, [active, refreshBoards, variant]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...boards]
      .filter((b) => !q || b.title.toLowerCase().includes(q))
      .sort((a, b) => b.updated_at_ms - a.updated_at_ms);
  }, [boards, query]);

  const newBoard = async () => {
    try {
      const file = await backend.createBoard("Untitled board");
      await refreshBoards();
      await openBoard(file.id, file.title);
    } catch (e) {
      toast(`Could not create a board: ${String(e)}`, "error");
    }
  };

  const rows = list.map((b) => (
    <BoardRow
      key={b.id}
      id={b.id}
      title={b.title}
      count={b.item_count}
      updatedMs={b.updated_at_ms}
      onOpen={() => void openBoard(b.id, b.title)}
      onRename={(title) => void renameBoard(b.id, title)}
      onDelete={() => void deleteBoard(b.id)}
    />
  ));

  if (variant === "sidebar") {
    return (
      <div className="bsh-shelf" data-testid="boards-shelf">
        <div className="sb-filter-row">
          <div className="sb-filter">
            <Icon name="search" size={16} className="fi" />
            <input
              type="text"
              placeholder="Filter boards…"
              autoComplete="off"
              spellCheck={false}
              value={query}
              data-testid="boards-shelf-filter"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setQuery("");
                  (e.target as HTMLInputElement).blur();
                }
                if (e.key === "Enter" && list[0]) void openBoard(list[0].id, list[0].title);
              }}
            />
          </div>
          <Chip
            className="sb-new"
            glyph={<Icon name="plus" size={12} />}
            onClick={() => void newBoard()}
            title="New board"
            aria-label="New board"
            data-testid="boards-shelf-new"
          />
        </div>
        {list.length === 0 ? (
          <p className="bsh-empty">{query ? "No board matches that." : "No boards yet — make one."}</p>
        ) : (
          <ul className="bsh-list">{rows}</ul>
        )}
      </div>
    );
  }

  return (
    <div className="bsh" data-testid="boards-shelf">
      <header className="bsh-head">
        <div>
          <div className="t-eyebrow">
            <Icon name="frame" size={16} />
            Boards · edgeless canvases
          </div>
          <h1>The boards you have made</h1>
          <p className="bsh-sub">
            Every board is a vault document: it stays, it syncs, and it opens in the strip like a stream. Pick one, or make a new one.
          </p>
        </div>
        <div className="bsh-actions">
          <div className="bsh-search">
            <Icon name="search" size={16} />
            <input
              type="text"
              placeholder="Filter boards…"
              value={query}
              data-testid="boards-shelf-filter"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("");
                if (e.key === "Enter" && list[0]) void openBoard(list[0].id, list[0].title);
              }}
            />
          </div>
          <button className="ui-btn ui-btn-primary" onClick={() => void newBoard()} data-testid="boards-shelf-new">
            <Icon name="plus" size={12} />
            New board
          </button>
        </div>
      </header>

      {list.length === 0 ? (
        <div className="bsh-empty-page">
          {!query && (
            <PlateFigure className="bsh-plate" caption="Plate IV · the poppy seed pod">
              <SeedPodPlate />
            </PlateFigure>
          )}
          <p>{query ? "No board matches that." : "No boards yet. Make the first one and start dropping cards."}</p>
          {!query && (
            <button className="ui-btn ui-btn-primary" onClick={() => void newBoard()}>
              <Icon name="plus" size={12} />
              New board
            </button>
          )}
        </div>
      ) : (
        <ul className="bsh-list page">{rows}</ul>
      )}
    </div>
  );
}
