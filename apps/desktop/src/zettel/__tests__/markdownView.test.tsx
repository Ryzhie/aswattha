import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownView } from "../MarkdownView";

const noop = () => {};

describe("MarkdownView links are live in Read mode", () => {
  it("renders wikilinks as anchors that carry their target", () => {
    const html = renderToStaticMarkup(
      <MarkdownView markdown="See [[Rebuilding the planner]] and [[Spec#Claims|the claims]]." onWikiLink={noop} />,
    );
    expect(html).toContain('<a class="zt-wikilink" href="#Rebuilding the planner" data-target="Rebuilding the planner"');
    expect(html).toContain('data-target="Spec#Claims"');
    expect(html).toContain(">the claims</a>");
  });

  it("renders block anchors, aliases and embeds as links to the note", () => {
    const html = renderToStaticMarkup(<MarkdownView markdown="[[Spec#^blk01]] and ![[Spec]]" onWikiLink={noop} />);
    expect(html).toContain('data-target="Spec#^blk01"');
    expect(html).toMatch(/>Spec<\/a>/);
    expect(html).toContain('class="zt-wikilink zt-embed-link"');
  });

  it("renders markdown links and bare URLs as external anchors", () => {
    const html = renderToStaticMarkup(
      <MarkdownView markdown="[Feynman](https://example.org/x) and https://example.org/y" onUrl={noop} />,
    );
    expect(html).toContain('class="zt-mlink" href="https://example.org/x"');
    expect(html).toContain('href="https://example.org/y"');
  });

  it("keeps a plain read when no handlers are given", () => {
    const html = renderToStaticMarkup(<MarkdownView markdown="See [[Spec]]." />);
    expect(html).not.toContain("<a ");
    expect(html).toContain('<span class="zt-wikilink" data-target="Spec">Spec</span>');
  });

  it("leaves headings, quotes and lists intact around links", () => {
    const html = renderToStaticMarkup(
      <MarkdownView markdown={"## Heading\n\n> quoted [[Spec]]\n\n- item [[Spec]]"} onWikiLink={noop} />,
    );
    expect(html).toContain('class="zt-md-h"');
    expect(html).toContain('class="zt-md-q"');
    expect(html).toContain('class="zt-md-ul"');
    expect(html.match(/<a class="zt-wikilink"/g)?.length).toBe(2);
  });
});
