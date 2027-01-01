import { describe, expect, it } from "vitest";
import type { ItemMap, StrokeItem } from "../model";
import {
  DEFAULT_ERASER,
  ERASE_MODES,
  appendStrokePoint,
  beginStroke,
  eraseAt,
  eraserRadius,
  loadEraserPrefs,
  partialEraseStroke,
  saveEraserPrefs,
  strokeWidth,
  type EraserPrefs,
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

function makeIdGen(): () => string {
  let n = 0;
  return () => `str_new_${++n}`;
}

/** a horizontal stroke sampled every 10 world units from `from` to `to` */
function line(overrides: Partial<InkPrefs> = {}, id = "str_1", from = 100, to = 220, y = 100): StrokeItem {
  const prefs: InkPrefs = { brush: "pen", color: "ink", size: "m", ...overrides };
  const start = beginStroke(id, { x: from, y }, prefs, "B");
  let stroke = start;
  let points = start.payload.points;
  for (let x = from + 10; x <= to; x += 10) {
    const grown = appendStrokePoint(stroke, start.x, start.y, points, { x, y });
    stroke = grown.stroke;
    points = grown.points;
  }
  return stroke;
}

function strokesOf(items: ItemMap): StrokeItem[] {
  return Object.values(items).filter((it): it is StrokeItem => it.kind === "stroke");
}

describe("board eraser — mode and thickness (W99)", () => {
  it("offers whole-stroke and partial, both named and explained", () => {
    expect(ERASE_MODES.map((m) => m.id)).toEqual(["stroke", "partial"]);
    for (const m of ERASE_MODES) {
      expect(m.label.length).toBeGreaterThan(3);
      expect(m.hint.length).toBeGreaterThan(8);
    }
  });

  it("starts as a whole-stroke eraser at the medium thickness", () => {
    expect(DEFAULT_ERASER).toEqual({ mode: "stroke", size: "m" });
    expect(loadEraserPrefs("brd_none", memoryStorage())).toEqual(DEFAULT_ERASER);
  });

  it("remembers the eraser's mode and thickness per board and per session", () => {
    const store = memoryStorage();
    const a: EraserPrefs = { mode: "partial", size: "l" };
    const b: EraserPrefs = { mode: "stroke", size: "s" };
    saveEraserPrefs("brd_a", a, store);
    saveEraserPrefs("brd_b", b, store);
    expect(loadEraserPrefs("brd_a", store)).toEqual(a);
    expect(loadEraserPrefs("brd_b", store)).toEqual(b);
    // a fresh board inherits the session's last choice
    expect(loadEraserPrefs("brd_new", store)).toEqual(b);
  });

  it("ignores junk in storage rather than breaking erasing", () => {
    const store = memoryStorage();
    store.setItem("aswattha.board.eraser.brd_x", JSON.stringify({ mode: "nibble", size: 9 }));
    expect(loadEraserPrefs("brd_x", store)).toEqual(DEFAULT_ERASER);
    store.setItem("aswattha.board.eraser.brd_y", "not json");
    expect(loadEraserPrefs("brd_y", store)).toEqual(DEFAULT_ERASER);
  });

  it("scales the ring with the thickness and cuts a wider gap at L than at S", () => {
    expect(eraserRadius("s")).toBeLessThan(eraserRadius("m"));
    expect(eraserRadius("m")).toBeLessThan(eraserRadius("l"));
    const cut = (size: "s" | "l") => {
      const stroke = line();
      const { pieces } = partialEraseStroke(stroke, { x: 160, y: 100 }, eraserRadius(size));
      expect(pieces.length).toBe(2);
      const leftEnd = Math.max(...pieces[0].map((p) => p.x));
      const rightStart = Math.min(...pieces[1].map((p) => p.x));
      return rightStart - leftEnd;
    };
    expect(cut("l")).toBeGreaterThan(cut("s"));
  });
});

describe("board eraser — whole strokes vs partial", () => {
  it("whole-stroke mode removes every stroke the ring touches", () => {
    const pen = line({ brush: "pen" }, "str_pen");
    const hl = { ...line({ brush: "highlighter" }, "str_hl"), z: "C" };
    const items: ItemMap = { [pen.id]: pen, [hl.id]: hl };
    const res = eraseAt(items, { x: 170, y: 104 }, eraserRadius("m"), "stroke", makeIdGen());
    expect(res.changed).toBe(true);
    expect(Object.keys(res.items)).toEqual([]);
  });

  it("partial mode cuts a hole in the stroke and keeps both surviving pieces", () => {
    const stroke = line();
    const items: ItemMap = { [stroke.id]: stroke };
    const res = eraseAt(items, { x: 160, y: 100 }, 8, "partial", makeIdGen());
    expect(res.changed).toBe(true);
    const pieces = strokesOf(res.items);
    expect(pieces.length).toBe(2);
    // the left piece keeps the original id; the right piece is a new stroke
    expect(res.items[stroke.id]).toBeDefined();
    expect(pieces.some((p) => p.id === "str_new_1")).toBe(true);
    // nothing inside the erased ring survives
    const reach = 8 + strokeWidth(stroke) / 2;
    for (const p of pieces) {
      for (const [px, py] of p.payload.points) {
        expect(Math.hypot(p.x + px - 160, p.y + py - 100)).toBeGreaterThan(reach);
      }
    }
    const left = res.items[stroke.id] as StrokeItem;
    const right = pieces.find((p) => p.id === "str_new_1") as StrokeItem;
    expect(left.x).toBe(100);
    expect(left.x + left.w).toBeLessThan(160);
    expect(right.x).toBeGreaterThan(160);
    expect(Math.abs(right.x + right.w - 220)).toBeLessThanOrEqual(1);
  });

  it("partial mode leaves a stroke the ring never touches exactly as it was", () => {
    const stroke = line();
    const items: ItemMap = { [stroke.id]: stroke };
    const res = eraseAt(items, { x: 600, y: 600 }, 8, "partial", makeIdGen());
    expect(res.changed).toBe(false);
    expect(res.items).toBe(items);
  });

  it("partial mode keeps the brush, colour and nib of the pieces it leaves", () => {
    const hl = line({ brush: "highlighter", color: "amber", size: "l" }, "str_hl");
    const items: ItemMap = { [hl.id]: hl };
    const res = eraseAt(items, { x: 160, y: 100 }, 12, "partial", makeIdGen());
    const pieces = strokesOf(res.items);
    expect(pieces.length).toBe(2);
    for (const p of pieces) {
      expect(p.payload.brush).toBe("highlighter");
      expect(p.payload.color).toBe("amber");
      expect(p.payload.size).toBe("l");
      expect(p.z).toBe(hl.z);
    }
  });

  it("a ring that covers a whole short stroke clears it away", () => {
    const dot = line({}, "str_dot", 100, 110);
    const items: ItemMap = { [dot.id]: dot };
    const res = eraseAt(items, { x: 105, y: 100 }, 40, "partial", makeIdGen());
    expect(res.changed).toBe(true);
    expect(strokesOf(res.items)).toHaveLength(0);
  });
});
