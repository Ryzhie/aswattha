// UTF-8 byte offsets ↔ JavaScript UTF-16 indices.
//
// The Rust core stores mark ranges and token offsets as UTF-8 byte offsets;
// the browser edits strings in UTF-16 code units. Every conversion goes
// through these helpers so multi-byte prose (dashes, emoji, accents) never
// drifts when a mark is applied or rendered.

export function cpUtf8Len(cp: number): number {
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  if (cp < 0x10000) return 3;
  return 4;
}

export function utf8Len(text: string): number {
  let n = 0;
  for (const ch of text) n += cpUtf8Len(ch.codePointAt(0)!);
  return n;
}

/** UTF-16 index → UTF-8 byte offset (clamped to the string bounds). */
export function utf16ToByte(text: string, index: number): number {
  if (index <= 0) return 0;
  let byte = 0;
  let u16 = 0;
  for (const ch of text) {
    if (u16 >= index) break;
    byte += cpUtf8Len(ch.codePointAt(0)!);
    u16 += ch.length;
  }
  return byte;
}

/** UTF-8 byte offset → UTF-16 index (snaps to the enclosing code point). */
export function byteToUtf16(text: string, byte: number): number {
  if (byte <= 0) return 0;
  let b = 0;
  let u16 = 0;
  for (const ch of text) {
    const len = cpUtf8Len(ch.codePointAt(0)!);
    if (b + len > byte) break;
    b += len;
    u16 += ch.length;
  }
  return u16;
}

/** Number of Unicode code points in `text` (the core's `char` index). */
export function charLength(text: string): number {
  return Array.from(text).length;
}

/** UTF-16 index → code point index (for core `split_block` char_index). */
export function utf16ToChar(text: string, index: number): number {
  if (index <= 0) return 0;
  let chars = 0;
  let u16 = 0;
  for (const ch of text) {
    if (u16 >= index) break;
    u16 += ch.length;
    chars++;
  }
  return chars;
}
