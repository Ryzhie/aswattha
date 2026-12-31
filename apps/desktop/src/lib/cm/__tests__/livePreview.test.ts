import { describe, expect, it } from "vitest";
import { streamMarkdown } from "../markdown";
import { EditorState } from "@codemirror/state";
import { buildPreviewDecorations } from "../livePreview";

interface MarkHit {
  from: number;
  to: number;
  cls: string;
  text: string;
}

function preview(doc: string, selection?: { anchor: number; head?: number }) {
  const state = EditorState.create({
    doc,
    selection: selection ?? { anchor: doc.length },
    extensions: [streamMarkdown],
  });
  const set = buildPreviewDecorations(state, 0, state.doc.length);
  const hidden: Array<[number, number]> = [];
  const marks: MarkHit[] = [];
  set.between(0, state.doc.length, (from, to, deco) => {
    const cls = (deco.spec as { class?: string } | undefined)?.class ?? "";
    if (cls) marks.push({ from, to, cls, text: doc.slice(from, to) });
    else hidden.push([from, to]);
  });
  return { hidden, marks };
}

const hiddenText = (doc: string, hidden: Array<[number, number]>) => hidden.map(([a, b]) => doc.slice(a, b));

describe("livePreview decorations", () => {
  it("styles bold, strike, underline, code, highlight and colour with markers hidden away from the caret", () => {
    const doc = "**bold** and ~~gone~~ and <u>under</u> and ==amber:hot== and ==plain== and {sky:blue} and `code`";
    const { hidden, marks } = preview(doc, { anchor: doc.indexOf(" and ") + 1 });
    const hid = hiddenText(doc, hidden);
    expect(hid.filter((h) => h === "**").length).toBe(2);
    expect(hid.filter((h) => h === "~~").length).toBe(2);
    expect(hid).toContain("<u>");
    expect(hid).toContain("</u>");
    expect(hid).toContain("==amber:");
    expect(hid).toContain("{sky:");
    expect(hid).toContain("}");
    expect(hid.filter((h) => h === "==").length).toBe(3);
    expect(hid).toContain("==amber:");

    const hit = (cls: string, text: string) => marks.some((m) => m.cls.includes(cls) && m.text === text);
    expect(hit("cm-strong", "bold")).toBe(true);
    expect(hit("cm-strike", "gone")).toBe(true);
    expect(hit("cm-underline", "under")).toBe(true);
    expect(hit("cm-inline-code", "code")).toBe(true);
    expect(hit("cm-hl-amber", "hot")).toBe(true);
    expect(hit("cm-hl-default", "plain")).toBe(true);
    expect(hit("cm-fg-sky", "blue")).toBe(true);
    // The hidden markers are not styled as content.
    expect(marks.some((m) => m.text.includes("**"))).toBe(false);
    expect(marks.some((m) => m.text.includes("<u>"))).toBe(false);
  });

  it("reveals markers when the caret enters the marked range", () => {
    const doc = "**bold** and ~~gone~~ and <u>under</u>";
    const { hidden, marks } = preview(doc, { anchor: 3 });
    const hid = hiddenText(doc, hidden);
    expect(hid).not.toContain("**");
    expect(marks.filter((m) => m.cls.includes("cm-md-mark") && m.text === "**").length).toBe(2);
    expect(marks.some((m) => m.cls.includes("cm-strong") && m.text.includes("bold"))).toBe(true);
    // Other marks away from the caret stay rendered with hidden markers.
    expect(hid.filter((h) => h === "~~").length).toBe(2);
    expect(hid).toContain("<u>");
    expect(hid).toContain("</u>");
  });

  it("reveals strike and underline markers when the selection touches them", () => {
    const doc = "~~gone~~ and <u>under</u>";
    const s = doc.indexOf("under");
    const { hidden, marks } = preview(doc, { anchor: s, head: s + 5 });
    const hid = hiddenText(doc, hidden);
    expect(hid).not.toContain("<u>");
    expect(hid).not.toContain("</u>");
    expect(marks.filter((m) => m.cls.includes("cm-md-mark") && (m.text === "<u>" || m.text === "</u>")).length).toBe(2);
    expect(marks.some((m) => m.cls.includes("cm-underline") && m.text === "under")).toBe(true);
    expect(hid.filter((h) => h === "~~").length).toBe(2);
  });

  it("renders {colour:text} and <span style=color> spans, revealing delimiters at the caret", () => {
    const doc = "{sky:blue} and <span style=\"color:#ff7ab8\">rose</span>";
    const away = preview(doc, { anchor: doc.indexOf(" and ") + 1 });
    expect(hiddenText(doc, away.hidden)).toContain("{sky:");
    expect(hiddenText(doc, away.hidden)).toContain("}");
    expect(away.marks.some((m) => m.cls.includes("cm-fg-sky") && m.text === "blue")).toBe(true);
    expect(away.marks.some((m) => m.cls.includes("cm-fg-rose") && m.text === "rose")).toBe(true);
    expect(hiddenText(doc, away.hidden)).toContain("</span>");

    const inside = preview(doc, { anchor: 6 });
    expect(hiddenText(doc, inside.hidden)).not.toContain("{sky:");
    expect(hiddenText(doc, inside.hidden)).not.toContain("}");
    expect(inside.marks.some((m) => m.cls.includes("cm-md-mark") && m.text === "{sky:")).toBe(true);
    expect(inside.marks.some((m) => m.cls.includes("cm-fg-sky") && m.text.includes("blue"))).toBe(true);
  });

  it("renders markdown links as link text with the URL hidden away from the caret", () => {
    const doc = "see [the site](https://example.com/x) now";
    const away = preview(doc, { anchor: 0 });
    const hid = hiddenText(doc, away.hidden);
    expect(hid).toContain("[");
    expect(hid).toContain("](https://example.com/x)");
    expect(away.marks.some((m) => m.cls.includes("cm-link") && m.text === "the site")).toBe(true);
    expect(away.marks.some((m) => m.cls.includes("cm-md-mark"))).toBe(false);

    const inside = preview(doc, { anchor: 7 });
    expect(hiddenText(doc, inside.hidden)).not.toContain("[");
    expect(inside.marks.some((m) => m.cls.includes("cm-md-mark") && m.text === "[")).toBe(true);
    expect(inside.marks.some((m) => m.cls.includes("cm-md-mark") && m.text === "]")).toBe(true);
    expect(inside.marks.some((m) => m.cls.includes("cm-md-mark") && m.text === "(")).toBe(true);
    expect(inside.marks.some((m) => m.cls.includes("cm-md-mark") && m.text === ")")).toBe(true);
    expect(inside.marks.some((m) => m.cls.includes("cm-link") && m.text === "the site")).toBe(true);
  });

  it("parses inline marks inside a 4-space-indented depth-2 branch line", () => {
    const doc = "    ~ **Maybe** the *stream* is ==amber:less== a [line](https://example.com/notes) a <u>tree</u> ~~that~~ `grows` while you write.";
    const { hidden, marks } = preview(doc, { anchor: 4 });
    const hid = hiddenText(doc, hidden);
    expect(hid).toContain("**");
    expect(hid).toContain("<u>");
    expect(hid).toContain("](https://example.com/notes)");
    expect(marks.some((m) => m.cls.includes("cm-strong") && m.text === "Maybe")).toBe(true);
    expect(marks.some((m) => m.cls.includes("cm-em") && m.text === "stream")).toBe(true);
    expect(marks.some((m) => m.cls.includes("cm-hl-amber") && m.text === "less")).toBe(true);
    expect(marks.some((m) => m.cls.includes("cm-link") && m.text === "line")).toBe(true);
    expect(marks.some((m) => m.cls.includes("cm-underline") && m.text === "tree")).toBe(true);
    expect(marks.some((m) => m.cls.includes("cm-strike") && m.text === "that")).toBe(true);
    expect(marks.some((m) => m.cls.includes("cm-inline-code") && m.text === "grows")).toBe(true);
  });

  it("keeps nested marks working (highlight inside bold)", () => {
    const doc = "**==amber:hot==** x";
    const { hidden, marks } = preview(doc);
    expect(hiddenText(doc, hidden)).toEqual(["**", "==amber:", "==", "**"]);
    expect(marks.some((m) => m.cls.includes("cm-strong") && m.from <= 10 && m.to >= 13)).toBe(true);
    expect(marks.some((m) => m.cls.includes("cm-hl-amber") && m.text === "hot")).toBe(true);
  });
});
