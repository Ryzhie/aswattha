import { describe, expect, it } from "vitest";
import { byteToUtf16, utf16ToByte } from "../bytes";
import {
  activeMarksAt,
  applyChanges,
  applyLink,
  applyLinkAt,
  applyMark,
  applyWikilink,
  linkUrlAt,
  parseMarks,
  planApplyLink,
  planApplyWikilink,
  planClearMarks,
  stripMarks,
  toggleMarkAt,
} from "../marks";

describe("parseMarks", () => {
  it("parses every mark kind with byte ranges", () => {
    const text =
      "**bold** *ital* `code` [label](https://x.test) [[Alpha#H|al]] ==hl== ==amber:hot== {red:red text} ![[B#^blk_1]]";
    const marks = parseMarks(text);
    expect(marks.map((m) => [m.kind, m.color ?? null])).toEqual([
      ["bold", null],
      ["italic", null],
      ["code", null],
      ["link", null],
      ["wikilink", null],
      ["highlight", null],
      ["highlight", "amber"],
      ["color", "red"],
      ["embed", null],
    ]);
    const bold = marks[0];
    expect(bold.text).toBe("bold");
    expect(text.slice(byteToUtf16(text, bold.start), byteToUtf16(text, bold.end))).toBe("bold");
    expect(text.slice(byteToUtf16(text, bold.raw_start), byteToUtf16(text, bold.raw_end))).toBe("**bold**");
    const link = marks.find((m) => m.kind === "link")!;
    expect(link.target).toBe("https://x.test");
    expect(link.text).toBe("label");
    const wiki = marks.find((m) => m.kind === "wikilink")!;
    expect(wiki.target).toBe("Alpha#H");
    expect(wiki.text).toBe("al");
    const hl = marks.find((m) => m.kind === "highlight" && m.color)!;
    expect(hl.text).toBe("hot");
    expect(text.slice(byteToUtf16(text, hl.start), byteToUtf16(text, hl.end))).toBe("hot");
    const color = marks.find((m) => m.kind === "color")!;
    expect(color.text).toBe("red text");
    const embed = marks.find((m) => m.kind === "embed")!;
    expect(embed.target).toBe("B#^blk_1");
  });

  it("strips marks to plain text", () => {
    expect(stripMarks("A **bold** and *it* with `code` [link](u) [[N|lab]] ==hl== {blue:blue} end.")).toBe(
      "A bold and it with code link lab hl blue end.",
    );
    expect(stripMarks("no marks here")).toBe("no marks here");
    expect(stripMarks("5 * 3 = 15")).toBe("5 * 3 = 15");
  });

  it("handles nested marks, escapes and bold-italic", () => {
    const marks = parseMarks("**bold ==and hl==** and \\*literal\\*");
    expect(marks.some((m) => m.kind === "bold" && m.text === "bold and hl")).toBe(true);
    expect(marks.some((m) => m.kind === "highlight" && m.text === "and hl")).toBe(true);
    expect(stripMarks("**bold ==and hl==** and \\*literal\\*")).toBe("bold and hl and *literal*");
    const bi = parseMarks("***both***");
    expect(bi.some((m) => m.kind === "bold")).toBe(true);
    expect(bi.some((m) => m.kind === "italic")).toBe(true);
  });

  it("leaves unknown colour names literal", () => {
    const text = "{chartreuse:not a colour} and ==teal:ok==";
    const marks = parseMarks(text);
    expect(marks.length).toBe(1);
    expect(marks[0].kind).toBe("highlight");
    expect(marks[0].color).toBe("teal");
    expect(stripMarks(text)).toBe("{chartreuse:not a colour} and ok");
  });

  it("uses UTF-8 byte offsets for multi-byte text", () => {
    const text = "café **naïve** — 3.14";
    const marks = parseMarks(text);
    const bold = marks.find((m) => m.kind === "bold")!;
    expect(bold.text).toBe("naïve");
    // "café " = 6 bytes; "**" = 2 bytes → start byte 8
    expect(bold.start).toBe(8);
    expect(bold.end).toBe(8 + "naïve".length + 1);
    expect(utf16ToByte(text, text.indexOf("naïve"))).toBe(8);
    expect(byteToUtf16(text, bold.start)).toBe(text.indexOf("naïve"));
  });
});

describe("applyMark / applyLink / applyWikilink", () => {
  it("wraps and reparses", () => {
    const text = "make this bright";
    const out = applyMark(text, 5, 9, "highlight", "amber");
    expect(out).toBe("make ==amber:this== bright");
    const marks = parseMarks(out);
    expect(marks.length).toBe(1);
    expect(marks[0].kind).toBe("highlight");
    expect(marks[0].color).toBe("amber");
    expect(marks[0].text).toBe("this");

    const colored = applyMark(text, 0, 4, "color", "red");
    expect(colored).toBe("{red:make} this bright");
    expect(stripMarks(colored)).toBe(text);

    const linked = applyLink("click here", 6, 10, "https://x.test");
    expect(linked).toBe("click [here](https://x.test)");
    expect(parseMarks(linked)[0].kind).toBe("link");

    const wikilinked = applyWikilink("see Alpha now", 4, 9, "Alpha");
    expect(wikilinked).toBe("see [[Alpha]] now");
    const labeled = applyWikilink("see the first note now", 4, 18, "Alpha");
    expect(labeled).toBe("see [[Alpha|the first note]] now");
  });

  it("rejects bad ranges and colours", () => {
    const text = "make this bright";
    expect(() => applyMark(text, 5, 9, "color", null)).toThrow();
    expect(() => applyMark(text, 5, 9, "highlight", "nope")).toThrow();
    expect(() => applyMark(text, 9, 5, "bold")).toThrow();
    expect(() => applyMark("éx", 1, 2, "bold")).toThrow();
  });

  it("wraps code with enough backticks", () => {
    expect(applyMark("a b", 2, 3, "code")).toBe("a `b`");
    expect(applyMark("x a`b y", 2, 5, "code")).toBe("x ``a`b`` y");
  });
});

describe("local toggles (textarea helpers)", () => {
  it("toggles bold on and off around the selection", () => {
    const text = "make this bright";
    const on = toggleMarkAt(text, 5, 9, "bold")!;
    expect(on.text).toBe("make **this** bright");
    expect(on.text.slice(on.selStart, on.selEnd)).toBe("this");
    const off = toggleMarkAt(on.text, on.selStart, on.selEnd, "bold")!;
    expect(off.text).toBe(text);
    expect(off.text.slice(off.selStart, off.selEnd)).toBe("this");
  });

  it("recolours and removes a highlight", () => {
    const text = "make this bright";
    const hl = toggleMarkAt(text, 5, 9, "highlight", "amber")!;
    expect(hl.text).toBe("make ==amber:this== bright");
    const recol = toggleMarkAt(hl.text, hl.selStart, hl.selEnd, "highlight", "sky")!;
    expect(recol.text).toBe("make ==sky:this== bright");
    expect(recol.text.slice(recol.selStart, recol.selEnd)).toBe("this");
    const removed = toggleMarkAt(recol.text, recol.selStart, recol.selEnd, "highlight", "sky")!;
    expect(removed.text).toBe(text);
  });

  it("applies and retargets a markdown link", () => {
    const text = "click here";
    const on = applyLinkAt(text, 6, 10, "https://x.test")!;
    expect(on.text).toBe("click [here](https://x.test)");
    expect(on.text.slice(on.selStart, on.selEnd)).toBe("here");
    expect(linkUrlAt(on.text, on.selStart, on.selEnd)).toBe("https://x.test");
    const next = applyLinkAt(on.text, on.selStart, on.selEnd, "https://y.test")!;
    expect(next.text).toBe("click [here](https://y.test)");
  });

  it("handles emoji before the selection", () => {
    const text = "🌳 grow this";
    const selStart = text.indexOf("this");
    const selEnd = selStart + 4;
    const on = toggleMarkAt(text, selStart, selEnd, "italic")!;
    expect(on.text).toBe("🌳 grow *this*");
    expect(on.text.slice(on.selStart, on.selEnd)).toBe("this");
  });
});

describe("strikethrough and underline", () => {
  it("parses and strips ~~strike~~ and <u>underline</u>", () => {
    const text = "a ~~gone~~ b <u>under</u> c";
    const marks = parseMarks(text);
    expect(marks.map((m) => [m.kind, m.text])).toEqual([
      ["strikethrough", "gone"],
      ["underline", "under"],
    ]);
    const strike = marks[0];
    expect(text.slice(byteToUtf16(text, strike.raw_start), byteToUtf16(text, strike.raw_end))).toBe("~~gone~~");
    const under = marks[1];
    expect(text.slice(byteToUtf16(text, under.raw_start), byteToUtf16(text, under.raw_end))).toBe("<u>under</u>");
    expect(stripMarks(text)).toBe("a gone b under c");
  });

  it("applies and round-trips the new kinds", () => {
    const text = "make this quiet";
    const struck = applyMark(text, 5, 9, "strikethrough");
    expect(struck).toBe("make ~~this~~ quiet");
    expect(parseMarks(struck).map((m) => m.kind)).toEqual(["strikethrough"]);
    const underlined = applyMark(text, 5, 9, "underline");
    expect(underlined).toBe("make <u>this</u> quiet");
    expect(parseMarks(underlined).map((m) => m.kind)).toEqual(["underline"]);
    expect(stripMarks(struck)).toBe(text);
    expect(stripMarks(underlined)).toBe(text);
  });

  it("keeps fences and unclosed tags literal", () => {
    expect(parseMarks("~~~\ncode\n~~~")).toEqual([]);
    expect(parseMarks("a ~~b")).toEqual([]);
    expect(parseMarks("a <u>b")).toEqual([]);
    expect(stripMarks("~~~\ncode\n~~~")).toBe("~~~\ncode\n~~~");
    expect(stripMarks("a ~single~ tilde")).toBe("a ~single~ tilde");
  });

  it("toggles strike, underline and colour on and off around a selection", () => {
    const text = "make this bright";
    const struck = toggleMarkAt(text, 5, 9, "strikethrough")!;
    expect(struck.text).toBe("make ~~this~~ bright");
    expect(struck.text.slice(struck.selStart, struck.selEnd)).toBe("this");
    expect(toggleMarkAt(struck.text, struck.selStart, struck.selEnd, "strikethrough")!.text).toBe(text);

    const under = toggleMarkAt(text, 5, 9, "underline")!;
    expect(under.text).toBe("make <u>this</u> bright");
    expect(toggleMarkAt(under.text, under.selStart, under.selEnd, "underline")!.text).toBe(text);

    const fg = toggleMarkAt(text, 5, 9, "color", "sky")!;
    expect(fg.text).toBe("make {sky:this} bright");
    expect(toggleMarkAt(fg.text, fg.selStart, fg.selEnd, "color", "rose")!.text).toBe("make {rose:this} bright");
    expect(toggleMarkAt(fg.text, fg.selStart, fg.selEnd, "color", "sky")!.text).toBe(text);
    expect(toggleMarkAt(fg.text, fg.selStart, fg.selEnd, "color", "none")!.text).toBe(text);
  });

  it("toggles bold and italic inside ***both*** without killing the other", () => {
    const text = "***both***";
    expect(toggleMarkAt(text, 3, 7, "bold")!.text).toBe("*both*");
    expect(toggleMarkAt(text, 3, 7, "italic")!.text).toBe("**both**");
  });

  it("wraps empty selections for typing inside the format", () => {
    const bold = toggleMarkAt("ab", 1, 1, "bold")!;
    expect(bold.text).toBe("a****b");
    expect(bold.selStart).toBe(3);
    expect(bold.selEnd).toBe(3);
    expect(toggleMarkAt(bold.text, bold.selStart, bold.selEnd, "bold")!.text).toBe("ab");
    const under = toggleMarkAt("ab", 1, 1, "underline")!;
    expect(under.text).toBe("a<u></u>b");
    expect(under.selStart).toBe(4);
  });

  it("treats default ==highlight== as amber for active state and toggling", () => {
    const text = "make ==this== bright";
    expect(toggleMarkAt(text, 7, 11, "highlight", "amber")!.text).toBe("make this bright");
    expect(toggleMarkAt(text, 7, 11, "highlight", "sky")!.text).toBe("make ==sky:this== bright");
  });
});

describe("activeMarksAt", () => {
  it("reports the marks covering a selection", () => {
    const text = "**bold** *it* ~~gone~~ <u>under</u> ==amber:hot== {sky:blue}";
    const word = (w: string) => {
      const s = text.indexOf(w);
      return [s, s + w.length] as const;
    };
    const [bs, be] = word("bold");
    expect(activeMarksAt(text, bs, be)).toMatchObject({ bold: true, italic: false, strikethrough: false, underline: false });
    const [is, ie] = word("it");
    expect(activeMarksAt(text, is, ie)).toMatchObject({ italic: true, bold: false });
    const [ss, se] = word("gone");
    expect(activeMarksAt(text, ss, se)).toMatchObject({ strikethrough: true });
    const [us, ue] = word("under");
    expect(activeMarksAt(text, us, ue)).toMatchObject({ underline: true });
    const [hs, he] = word("hot");
    expect(activeMarksAt(text, hs, he)).toMatchObject({ highlight: "amber", color: null });
    const [cs, ce] = word("blue");
    expect(activeMarksAt(text, cs, ce)).toMatchObject({ color: "sky", highlight: null });
    expect(activeMarksAt("plain text", 0, 5)).toMatchObject({ bold: false, highlight: null, color: null, linkUrl: null });
  });

  it("reports marks active when the selection includes the raw syntax", () => {
    const text = "make **this** bright";
    const s = text.indexOf("**this**");
    expect(activeMarksAt(text, s, s + "**this**".length)).toMatchObject({ bold: true });
    const hl = "x ==sky:this== y";
    const h = hl.indexOf("==sky:this==");
    expect(activeMarksAt(hl, h, h + "==sky:this==".length)).toMatchObject({ highlight: "sky" });
  });

  it("reports link targets and code", () => {
    const text = "see [here](https://x.test) and `code`";
    const l = text.indexOf("here");
    expect(activeMarksAt(text, l, l + 4)).toMatchObject({ link: true, linkUrl: "https://x.test" });
    const c = text.indexOf("code");
    expect(activeMarksAt(text, c, c + 4)).toMatchObject({ code: true });
  });
});

describe("planApplyLink and planClearMarks", () => {
  it("plans a markdown link wrap and retarget", () => {
    const text = "click here";
    const plan = planApplyLink(text, 6, 10, "https://x.test")!;
    expect(applyChanges(text, plan.changes)).toBe("click [here](https://x.test)");
    expect(plan.selStart).toBe(7);
    expect(plan.selEnd).toBe(11);
    const retarget = planApplyLink("click [here](https://x.test)", 7, 11, "https://y.test")!;
    expect(applyChanges("click [here](https://x.test)", retarget.changes)).toBe("click [here](https://y.test)");
  });

  it("plans a wikilink wrap", () => {
    const text = "see the first note now";
    const plan = planApplyWikilink(text, 4, 18, "Alpha")!;
    expect(applyChanges(text, plan.changes)).toBe("see [[Alpha|the first note]] now");
  });

  it("clears every covering mark in one plan", () => {
    const text = "make **==amber:this==** bright";
    const plan = planClearMarks(text, text.indexOf("this"), text.indexOf("this") + 4)!;
    expect(applyChanges(text, plan.changes)).toBe("make this bright");
  });
});
