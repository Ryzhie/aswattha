// Textarea caret/selection geometry via a hidden mirror element, and
// auto-height for the block edit textareas.

export interface CaretRect {
  left: number;
  top: number;
  bottom: number;
  height: number;
}

const MIRROR_PROPS = [
  "boxSizing",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
  "textIndent",
  "tabSize",
] as const;

export function caretRect(el: HTMLTextAreaElement, index: number): CaretRect {
  const style = window.getComputedStyle(el);
  const div = document.createElement("div");
  for (const prop of MIRROR_PROPS) {
    div.style[prop] = style[prop];
  }
  div.style.position = "absolute";
  div.style.visibility = "hidden";
  div.style.top = "0";
  div.style.left = "0";
  div.style.whiteSpace = "pre-wrap";
  div.style.overflowWrap = "break-word";
  div.style.wordBreak = "break-word";
  div.style.width = `${el.offsetWidth}px`;
  div.style.height = "auto";
  const before = el.value.slice(0, index);
  div.textContent = before;
  const span = document.createElement("span");
  span.textContent = el.value.slice(index) || ".";
  div.appendChild(span);
  document.body.appendChild(div);
  const rect = el.getBoundingClientRect();
  const fontSize = parseFloat(style.fontSize) || 15;
  const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.55;
  const left = rect.left + el.clientLeft + span.offsetLeft - el.scrollLeft;
  const top = rect.top + el.clientTop + span.offsetTop - el.scrollTop;
  document.body.removeChild(div);
  return { left, top, bottom: top + lineHeight, height: lineHeight };
}

export function autoSizeTextarea(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${Math.max(el.scrollHeight, 26)}px`;
}
