import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { InlineProse, Prose } from "../../ui";

const noop = () => {};

describe("read-only prose renders wikilinks as links", () => {
  it("turns [[target]], aliases and block anchors into anchors when a handler is given", () => {
    const html = renderToStaticMarkup(
      <InlineProse text="See [[Kirchhoff in one page]] and [[Spec#Claims|the claims]] and [[Spec#^blk01]]." onWikiLink={noop} />,
    );
    expect(html).toContain('<a class="pr-wikilink" href="#Kirchhoff in one page" data-target="Kirchhoff in one page"');
    expect(html).toContain('data-target="Spec#Claims"');
    expect(html).toContain(">the claims</a>");
    expect(html).toContain('data-target="Spec#^blk01"');
    expect(html).not.toContain("[[");
    expect(html).not.toContain("]]");
  });

  it("keeps the plain styled span when no handler is given (publish preview)", () => {
    const html = renderToStaticMarkup(<InlineProse text="See [[Spec]]." />);
    expect(html).not.toContain("<a ");
    expect(html).toContain('<span class="pr-wikilink"');
    expect(html).not.toContain("[[");
  });

  it("a whole note through Prose carries clickable links in its body", () => {
    const html = renderToStaticMarkup(
      <Prose markdown={"Current is charge per second. See [[Kirchhoff in one page]].\n\n- item [[Spec]]"} variant="compact" onWikiLink={noop} />,
    );
    expect(html.match(/<a class="pr-wikilink"/g)?.length).toBe(2);
    expect(html).not.toContain("[[");
  });

  it("external markdown links open as anchors in either case", () => {
    const html = renderToStaticMarkup(<InlineProse text="[Feynman](https://example.org/x)" />);
    expect(html).toContain('class="pr-link"');
    expect(html).toContain('href="https://example.org/x"');
  });
});
