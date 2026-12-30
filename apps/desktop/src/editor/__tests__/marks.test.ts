import { describe, expect, it } from "vitest";
import { byteToUtf16, utf16ToByte } from "../bytes";
import {
  applyLink,
  applyLinkAt,
  applyMark,
  applyWikilink,
  linkUrlAt,
  parseMarks,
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
