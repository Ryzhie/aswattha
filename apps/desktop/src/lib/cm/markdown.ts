// Markdown language support for the stream's outline projection.
//
// Branch depth is written as 2 spaces per level, so a depth-2 block starts
// with 4 spaces. CommonMark would read that as an indented code block and
// stop parsing inline marks, showing raw **bold** / ==highlight== in Source
// view for deeper branches. The core outline parser treats every indented
// line as a branch block (never indented code), so disable the IndentedCode
// parser and let inline marks parse live at every depth.

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Language } from "@codemirror/language";
import type { MarkdownParser } from "@lezer/markdown";

const outlineParser = (markdownLanguage.parser as MarkdownParser).configure({ remove: ["IndentedCode"] });
const outlineBase = new Language(markdownLanguage.data, outlineParser, [], "markdown");

export const streamMarkdown = markdown({ base: outlineBase });
