import { describe, expect, it } from "vitest";
import { deserializeBoard, serializeBoard, createBoardDoc, type ItemMap, type StrokeItem } from "../model";
import {
  DEFAULT_INK,
  INK_BRUSHES,
  INK_COLORS,
  INK_SIZES,
  appendStrokePoint,
  beginStroke,
  brushPreset,
  eraserHits,
  eraserRadius,
  hitStrokeAt,
  inkCssVar,
  loadInkPrefs,
  saveInkPrefs,
  selectionAfterStroke,
  strokeBrush,
  strokeHasLength,
  strokeWidth,
  withoutItems,
  type InkPrefs,
} from "../ink";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

function line(overrides: Partial<InkPrefs> = {}, id = "str_1"): StrokeItem {
  const prefs: InkPrefs = { brush: "pen", color: "ink", size: "m", ...overrides };
  return beginStroke(id, { x: 100, y: 100 }, prefs, "B");
}

/** a horizontal stroke from (100,100) to (220,100) at zoom 1 */
function horizontal(overrides: Partial<InkPrefs> = {}, id = "str_1"): StrokeItem {
  const s = line(overrides, id);
  let grown = appendStrokePoint(s, s.x, s.y, s.payload.points, { x: 160, y: 100 });
  grown = appendStrokePoint(grown.stroke, s.x, s.y, grown.points, { x: 220, y: 100 });
  return grown.stroke;
}

describe("board ink — brushes (W86)", () => {
  it("offers pen, pencil, marker, highlighter and eraser, in that order", () => {
    expect(INK_BRUSHES.map((b) => b.id)).toEqual(["pen", "pencil", "marker", "highlighter", "eraser"]);
    for (const b of INK_BRUSHES) {
      expect(b.label.length).toBeGreaterThan(2);
      expect(b.hint.length).toBeGreaterThan(3);
    }
  });

  it("gives each brush its own hand: width, opacity and layer", () => {
    const pen = brushPreset("pen", "m");
    const pencil = brushPreset("pencil", "m");
    const marker = brushPreset("marker", "m");
    const highlighter = brushPreset("highlighter", "m");

    expect(marker.width).toBeGreaterThan(pen.width);
    expect(pencil.width).toBeLessThan(pen.width);
    expect(pencil.texture).toBe(true);
    expect(pen.texture).toBe(false);
    expect(marker.soft).toBe(true);
    expect(marker.alpha).toBeLessThan(pen.alpha);

    expect(highlighter.layer).toBe("under");
    expect(pen.layer).toBe("over");
    expect(highlighter.alpha).toBeLessThan(0.5);
    expect(highlighter.width).toBeGreaterThan(marker.width);
    expect(highlighter.width / pen.width).toBeGreaterThan(4);
  });

  it("scales the nib with S / M / L", () => {
    const widths = INK_SIZES.map((s) => brushPreset("pen", s.id).width);
    expect(widths[0]).toBeLessThan(widths[1]);
    expect(widths[1]).toBeLessThan(widths[2]);
    expect(eraserRadius("s")).toBeLessThan(eraserRadius("m"));
    expect(eraserRadius("m")).toBeLessThan(eraserRadius("l"));
  });

  it("carries the accent, the six role hues and a neutral ink", () => {
    expect(INK_COLORS.map((c) => c.id)).toEqual(["ink", "accent", "green", "rose", "sky", "violet", "amber", "teal"]);
    for (const c of INK_COLORS) expect(c.cssVar.startsWith("--")).toBe(true);
    expect(inkCssVar("rose")).toBe("--rose-mark");
    expect(inkCssVar("nonsense" as never)).toBe("--ink-2");
  });

  it("writes the chosen brush, colour and size onto a new stroke", () => {
    const s = line({ brush: "marker", color: "amber", size: "l" });
    expect(s.payload.brush).toBe("marker");
    expect(s.payload.color).toBe("amber");
    expect(s.payload.size).toBe("l");
    expect(s.payload.width).toBe(brushPreset("marker", "l").width);
  });

  it("never creates an eraser stroke — the eraser is a tool, not ink", () => {
    const s = line({ brush: "eraser", color: "rose" });
    expect(s.payload.brush).toBe("pen");
    expect(strokeBrush(s)).toBe("pen");
  });
});

describe("board ink — no self-selection while drawing", () => {
  it("lifting the pen selects nothing — a stroke in progress has no selection", () => {
    let s = line();
    const grown = appendStrokePoint(s, s.x, s.y, s.payload.points, { x: 140, y: 112 });
    s = grown.stroke;
    // The stroke is in progress: still nothing may be selected.
    expect(selectionAfterStroke().size).toBe(0);
    // And once the pen lifts, the finished stroke still selects nothing.
    expect(strokeHasLength(grown.points, s)).toBe(true);
    expect(selectionAfterStroke().size).toBe(0);
    expect([...selectionAfterStroke()]).not.toContain(s.id);
  });

  it("a deliberate click on the stroke selects it; a click elsewhere selects nothing", () => {
    const stroke = horizontal();
    const items: ItemMap = { [stroke.id]: stroke };
    expect(hitStrokeAt(items, { x: 160, y: 101 }, 1)).toBe(stroke.id);
    expect(hitStrokeAt(items, { x: 160, y: 160 }, 1)).toBeNull();
    expect(hitStrokeAt(items, { x: 360, y: 100 }, 1)).toBeNull();
  });

  it("finds the topmost stroke when two overlap", () => {
    const under = horizontal({ brush: "pen" }, "str_a");
    const over = { ...horizontal({ brush: "marker" }, "str_b"), z: "C" };
    const underZ = { ...under, z: "B" };
    const items: ItemMap = { [under.id]: underZ, [over.id]: over };
    expect(hitStrokeAt(items, { x: 160, y: 100 }, 1)).toBe("str_b");
  });
});

describe("board ink — the eraser removes whole strokes", () => {
  it("erases every stroke the ring covers, ink and highlighter alike", () => {
    const pen = horizontal({ brush: "pen" }, "str_pen");
    const hl = { ...horizontal({ brush: "highlighter" }, "str_hl"), z: "C" };
    const far = { ...horizontal({ brush: "pencil" }, "str_far"), y: 600, z: "D" };
    const items: ItemMap = { [pen.id]: pen, [hl.id]: hl, [far.id]: far };

    expect(eraserHits(items, { x: 170, y: 104 }).sort()).toEqual(["str_hl", "str_pen"]);
    expect(eraserHits(items, { x: 170, y: 700 })).toEqual([]);

    const left = withoutItems(items, eraserHits(items, { x: 170, y: 104 }));
    expect(Object.keys(left).sort()).toEqual(["str_far"]);
  });

  it("respects the eraser size — a small ring misses what a large ring catches", () => {
    const stroke = { ...horizontal({ brush: "highlighter" }, "str_hl"), y: 400, z: "C" };
    const items: ItemMap = { [stroke.id]: stroke };
    expect(eraserHits(items, { x: 160, y: 400 }, eraserRadius("l"))).toEqual(["str_hl"]);
  });
});

describe("board ink — stroke growth", () => {
  it("normalises the stroke origin to its bounding box", () => {
    const first = line();
    let grown = appendStrokePoint(first, first.x, first.y, first.payload.points, { x: 60, y: 70 });
    grown = appendStrokePoint(grown.stroke, first.x, first.y, grown.points, { x: 180, y: 130 });
    const s = grown.stroke;
    expect(s.x).toBe(60);
    expect(s.y).toBe(70);
    expect(s.w).toBe(120);
    expect(s.h).toBe(60);
    expect(Math.min(...s.payload.points.map((p) => p[0]))).toBe(0);
    expect(Math.max(...s.payload.points.map((p) => p[0]))).toBe(120);
  });

  it("drops a tap that never travelled", () => {
    const s = line();
    expect(strokeHasLength(s.payload.points, s)).toBe(false);
    expect(strokeWidth(s)).toBe(brushPreset("pen", "m").width);
  });
});

describe("board ink — persistence per board and per session", () => {
  it("remembers each board's brush, colour and size", () => {
    const store = memoryStorage();
    const a: InkPrefs = { brush: "highlighter", color: "amber", size: "l" };
    const b: InkPrefs = { brush: "pencil", color: "sky", size: "s" };
    saveInkPrefs("brd_a", a, store);
    saveInkPrefs("brd_b", b, store);
    expect(loadInkPrefs("brd_a", store)).toEqual(a);
    expect(loadInkPrefs("brd_b", store)).toEqual(b);
  });

  it("a fresh board inherits the session's last choice, else the default", () => {
    const store = memoryStorage();
    expect(loadInkPrefs("brd_new", store)).toEqual(DEFAULT_INK);
    const chosen: InkPrefs = { brush: "marker", color: "green", size: "s" };
    saveInkPrefs("brd_a", chosen, store);
    expect(loadInkPrefs("brd_new", store)).toEqual(chosen);
  });

  it("ignores junk in storage rather than breaking drawing", () => {
    const store = memoryStorage();
    store.setItem("aswattha.board.ink.brd_x", JSON.stringify({ brush: "crayon", color: 7, size: "xxl" }));
    expect(loadInkPrefs("brd_x", store)).toEqual(DEFAULT_INK);
    store.setItem("aswattha.board.ink.brd_y", "not json");
    expect(loadInkPrefs("brd_y", store)).toEqual(DEFAULT_INK);
  });
});

describe("board ink — the stroke style survives the board file", () => {
  it("round-trips brush, colour and size through serialize / deserialize", () => {
    const doc = createBoardDoc("brd_1", "Thinking");
    const stroke = horizontal({ brush: "highlighter", color: "violet", size: "l" }, "str_hl");
    doc.items[stroke.id] = stroke;
    const back = deserializeBoard(serializeBoard(doc));
    const read = back.items[stroke.id];
    expect(read && read.kind === "stroke").toBe(true);
    if (read && read.kind === "stroke") {
      expect(read.payload.brush).toBe("highlighter");
      expect(read.payload.color).toBe("violet");
      expect(read.payload.size).toBe("l");
      expect(read.payload.width).toBe(stroke.payload.width);
    }
  });

  it("reads a pre-W86 stroke as a plain pen in neutral ink", () => {
    const back = deserializeBoard({
      schema: 1,
      id: "brd_old",
      title: "Old board",
      items: {
        str_old: { id: "str_old", kind: "stroke", x: 0, y: 0, w: 20, h: 4, z: "A", payload: { points: [[0, 0], [20, 4]], width: 2 } },
      },
    });
    const item = back.items["str_old"];
    expect(item && item.kind === "stroke").toBe(true);
    if (item && item.kind === "stroke") {
      expect(item.payload.brush).toBeUndefined();
      expect(strokeBrush(item)).toBe("pen");
      expect(item.payload.width).toBe(2);
    }
  });
});
