"""Builds the demo vault's PDF page source (W96).

The browser demo vault has one book in the reader that is a real, selectable
PDF: 9 typeset pages of Thinking, Fast and Slow (a sample reading edition)
with a title page, running heads, body text and one figure page, so the page
viewer, the text layer, annotations and snapshots can all be exercised
without a private library on disk.

Usage: python3 packaging/scripts/build-demo-pdf.py
"""
from pathlib import Path

from reportlab.lib.colors import Color, HexColor
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parents[2] / "apps/desktop/public/demo/thinking-fast-and-slow.pdf"

W, H = 432, 648  # 6 x 9 in
M = 54
INK = HexColor("#1e1a14")
DIM = HexColor("#8a7f6a")
RULE = HexColor("#d8cfbb")
ACCENT = HexColor("#8a5a2b")
WASH = HexColor("#f3ead8")

TITLE = "Thinking, Fast and Slow"
AUTHOR = "Daniel Kahneman"

PAGES = [
    {
        "part": "Part I · Two Systems",
        "heading": "The Characters of the Story",
        "paras": [
            "Every morning the mind wakes into a story it did not write. A face is recognised before it is named, a voice is placed before its words are finished, a threat is felt before it is understood. Much of what the mind does is done without the sense of doing it, and the work of this book begins by giving those two ways of working their names.",
            "System 1 operates automatically and quickly, with little or no effort and no sense of voluntary control. It reads the expression on a face, completes the phrase “bread and …”, detects that one object is farther than another, and answers the question two plus two before the question has quite ended.",
            "System 2 allocates attention to the effortful mental activities that demand it, including complex computations. It is the system that holds four digits in mind while adding a fifth, that fills in a tax form, that parks a car in a narrow space, and that checks the name on a letter against the address on the envelope.",
            "The division of labour between the two is efficient when it works: System 1 proposes, quickly and cheerfully, and System 2 disposes, slowly and only when it is asked. Most of the time the division holds. The failures begin when System 2 is busy, or tired, or simply willing to let a good story stand.",
        ],
    },
    {
        "part": "Part I · Two Systems",
        "heading": "The Lazy Controller",
        "paras": [
            "The effort that System 2 spends is real effort. Pupils widen when a person is asked to hold several digits in mind; the heart rate rises; the muscles that steady the posture tighten. A person who is walking fast while solving a problem will slow down, and a person who is walking fast while thinking hard may stop altogether.",
            "The most important limit of System 2 is that it is lazy. It will accept the suggestion of System 1 whenever the suggestion looks coherent, and coherence is cheap. A story that hangs together is taken as a story that is true. Nothing in life is as important as you think it is when you are thinking about it — the attention of the moment makes its subject look larger than it is.",
            "This is why the first corrections in this book are not moral but practical. You cannot will System 2 to stay awake at all times. You can, however, notice the occasions when it is likely to be asleep: when the answer arrives quickly, when the matter is unfamiliar but the feeling is certain, when you are tired, and when the same question has been asked of you in different words.",
        ],
    },
    {
        "part": "Part I · Two Systems",
        "heading": "Attention and Effort",
        "figure": True,
        "paras": [
            "Attention is the scarce resource. When it is spent on one task it is not available for another, and the price is paid in the same currency whether the task is arithmetic, memory or self-control.",
            "The figure above makes the exchange visible: one arrow in, one arrow out. Where System 1 runs along the top of the page for nothing, System 2 has to be paid in attention before it moves at all.",
        ],
    },
    {
        "part": "Part II · Heuristics and Biases",
        "heading": "The Anchoring Effect",
        "paras": [
            "A classic experiment: ask people to estimate the share of African countries in the United Nations, after they have been shown a number spun on a wheel of fortune. Those who saw a small number guess a smaller share, and those who saw a large number guess a larger one. The wheel was random and everyone knew it was random, and still the anchor pulled the estimate.",
            "Anchoring works because an estimate sits close to the last number that was seen. The mind begins from what it has, adjusts towards what it needs, and stops too early. Knowing the effect does not make it go away, though it does make it easier to notice, and to decide on your own number before you hear someone else's.",
            "The same pull is present in ordinary life. A price that is stated first sets the range of the bargain. A question with a suggested answer receives that answer more often. A plan begins from the date that was named first, and is revised, insufficiently, from there.",
        ],
    },
    {
        "part": "Part II · Heuristics and Biases",
        "heading": "WYSIATI",
        "paras": [
            "What you see is all there is. The phrase names the habit of System 1 to build the best story it can from the evidence that is present, and to behave as if the evidence that is absent did not exist.",
            "It explains a great deal at once. It explains why confidence is not a reading of evidence but a reading of the coherence of a story. It explains why a small amount of information is often enough to produce a confident opinion, and why the quality of that opinion barely improves when the amount is doubled.",
            "It is not a defect that could be corrected by trying harder. The story has to be built quickly to be useful at all. The correction is slower: ask what is missing, and whether the answer would change if the missing thing were known.",
        ],
    },
    {
        "part": "Part II · Heuristics and Biases",
        "heading": "The Machinery of Judgement",
        "paras": [
            "When people are asked for a number that they do not know, they often substitute an easier question that they can answer, and report an answer to that instead. The target question — how happy is this person? — is replaced by the heuristic question — does this person look happy?",
            "Substitution happens quietly. The person who has answered the easier question does not experience a change of question, only a change of confidence. What is reported as a judgement is often a description of a feeling, and the feeling is generated by whatever happens to be vivid just then.",
            "The machinery is fast, involuntary and usually right enough. Its mistakes are systematic rather than random, which is the reason they can be studied at all. A pattern of mistakes is a fingerprint, and the fingerprint tells you what the system is doing when it has no time to check.",
        ],
    },
    {
        "part": "Part III · Overconfidence",
        "heading": "The Illusion of Understanding",
        "paras": [
            "A success is told as a story in which the outcome was never in doubt. The risks that were taken are remembered as foresight; the luck is remembered as skill. This is the illusion of understanding, and it makes the world look more predictable after the fact than it was before it.",
            "The storyteller is not lying. The story is what the mind has left after it has discarded the alternatives that were live at the time. The narrative explains the outcome, and the explanation feels like a prediction, though it could not have been made when the decision was taken.",
            "The remedy is to keep a record of what was known before the event, and to ask whether the same decision would be taken again by a person who had only that record. Nothing in life is as important as you think it is when you are thinking about it; the log is a way of thinking about it later with better information.",
        ],
    },
    {
        "part": "Part III · Overconfidence",
        "heading": "Two Selves",
        "paras": [
            "One self lives the experience, moment by moment, and another remembers it. The remembering self is the one that keeps the score, and it keeps it from two things: the peak of the experience and the way it ended. Duration, strangely, is mostly lost.",
            "A person who listens to twenty minutes of music and a person who listens to twenty minutes followed by a short unpleasant burst will remember the second version less favourably, though the second version contained every moment of the first. The self that experiences had more, and the self that remembers had worse.",
            "It follows that the question “how are you living?” cannot be answered by the experience alone, and that the person answering for their life is always a storyteller. A journal keeps the record honest.",
        ],
    },
]


def running_head(c, left, right):
    c.setFont("Times-Roman", 7.5)
    c.setFillColor(DIM)
    c.drawString(M, H - M + 22, left.upper())
    c.drawRightString(W - M, H - M + 22, right.upper())
    c.setStrokeColor(RULE)
    c.setLineWidth(0.5)
    c.line(M, H - M + 14, W - M, H - M + 14)
    c.setFillColor(INK)


def title_page(c):
    c.setFillColor(WASH)
    c.rect(0, 0, W, H, stroke=0, fill=1)
    c.setFillColor(DIM)
    c.setFont("Helvetica", 7.5)
    c.drawCentredString(W / 2, H - 96, "S A M P L E   R E A D I N G   E D I T I O N")
    c.setStrokeColor(ACCENT)
    c.setLineWidth(1.2)
    c.line(W / 2 - 18, H - 112, W / 2 + 18, H - 112)
    c.setFillColor(INK)
    c.setFont("Times-Bold", 30)
    c.drawCentredString(W / 2, H / 2 + 56, "Thinking,")
    c.drawCentredString(W / 2, H / 2 + 18, "Fast and Slow")
    c.setFont("Times-Italic", 12.5)
    c.setFillColor(ACCENT)
    c.drawCentredString(W / 2, H / 2 - 22, "two systems, one mind")
    c.setFillColor(INK)
    c.setFont("Times-Roman", 13)
    c.drawCentredString(W / 2, 132, AUTHOR)
    c.setFont("Helvetica", 7.5)
    c.setFillColor(DIM)
    c.drawCentredString(W / 2, 116, "FARRAR, STRAUS AND GIROUX")
    c.drawCentredString(W / 2, M - 6, "1")


def figure(c, top):
    x0, y0, bw, bh = M + 18, top - 150, 130, 54
    c.setFillColor(WASH)
    c.setStrokeColor(RULE)
    c.setLineWidth(0.8)
    for i, (label, sub) in enumerate([("System 1", "fast · automatic"), ("System 2", "slow · effortful")]):
        x = x0 + i * (bw + 44)
        c.roundRect(x, y0, bw, bh, 5, stroke=1, fill=1)
        c.setFillColor(INK)
        c.setFont("Times-Bold", 12)
        c.drawCentredString(x + bw / 2, y0 + bh - 22, label)
        c.setFont("Times-Italic", 8.5)
        c.setFillColor(DIM)
        c.drawCentredString(x + bw / 2, y0 + bh - 37, sub)
        c.setFillColor(WASH)
        c.setStrokeColor(RULE)
    # arrow from System 1 to System 2
    ax1, ax2, ay = x0 + bw + 6, x0 + bw + 38, y0 + bh / 2
    c.setStrokeColor(ACCENT)
    c.setLineWidth(1.1)
    c.line(ax1, ay, ax2, ay)
    c.line(ax2 - 6, ay + 4, ax2, ay)
    c.line(ax2 - 6, ay - 4, ax2, ay)
    # attention bar under System 2
    c.setFillColor(WASH)
    c.setStrokeColor(ACCENT)
    c.setLineWidth(0.8)
    c.rect(x0 + bw + 44 + 10, y0 - 16, bw - 20, 6, stroke=1, fill=0)
    c.setFillColor(ACCENT)
    c.rect(x0 + bw + 44 + 10, y0 - 16, (bw - 20) * 0.72, 6, stroke=0, fill=1)
    c.setFillColor(DIM)
    c.setFont("Helvetica", 7)
    c.drawCentredString(x0 + bw + 44 + bw / 2, y0 - 28, "ATTENTION SPENT")
    c.setFillColor(INK)
    c.setFont("Times-Italic", 8)
    c.drawCentredString(W / 2, y0 - 46, "Figure 1 · One system runs for free; the other has to be paid in attention.")
    return y0 - 58


def wrap(text, width, font, size, c):
    words = text.split()
    lines, line = [], ""
    for w in words:
        t = (line + " " + w).strip()
        if c.stringWidth(t, font, size) <= width:
            line = t
        else:
            lines.append(line)
            line = w
    if line:
        lines.append(line)
    return lines


def body_page(c, page_no, spec):
    running_head(c, TITLE, spec["part"])
    y = H - M - 26
    c.setFillColor(DIM)
    c.setFont("Helvetica", 7.5)
    c.drawString(M, y + 12, spec["part"].upper())
    y -= 6
    c.setFillColor(INK)
    c.setFont("Times-Bold", 19)
    c.drawString(M, y, spec["heading"])
    y -= 26
    if spec.get("figure"):
        y = figure(c, y) - 4
    width = W - M * 2
    for p in spec["paras"]:
        c.setFont("Times-Roman", 10.5)
        c.setFillColor(INK)
        for line in wrap(p, width, "Times-Roman", 10.5, c):
            c.drawString(M, y, line)
            y -= 15.2
        y -= 7
    c.setFont("Helvetica", 7.5)
    c.setFillColor(DIM)
    c.drawCentredString(W / 2, M - 14, str(page_no))


def build():
    OUT.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(OUT), pagesize=(W, H))
    c.setTitle(TITLE)
    c.setAuthor(AUTHOR)
    c.setSubject("Sample reading edition for the Aswattha demo vault")
    title_page(c)
    c.showPage()
    for i, spec in enumerate(PAGES, start=2):
        body_page(c, i, spec)
        c.showPage()
    c.save()
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    build()
