// Generated cover art shared by the demo backend and the library UI: when a
// book has no cover.jpg yet, its placeholder is a deterministic typographic
// cover derived from the title and author.

export function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const COVER_PALETTES: [string, string, string][] = [
  ["#151a3d", "#352a63", "#f1d08a"],
  ["#0c2429", "#1d4744", "#f0c57c"],
  ["#2a171c", "#542431", "#f0d6c2"],
  ["#14213a", "#274364", "#dbe8f4"],
  ["#221f38", "#413a66", "#e8c1ff"],
  ["#1c2a19", "#365230", "#e4eec0"],
  ["#33200f", "#603a20", "#f6d7a8"],
  ["#1e1b1c", "#383234", "#e8e1d5"],
];

function wrapWords(text: string, perLine: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= perLine) cur += " " + w;
    else {
      lines.push(cur);
      cur = w;
    }
    if (lines.length === maxLines) break;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && words.length > lines.join(" ").split(/\s+/).length) {
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = last.length > perLine - 1 ? last.slice(0, perLine - 1) + "…" : last + "…";
  }
  return lines;
}

export function coverSvg(title: string, author: string, seed = 0): string {
  let hash = seed;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  const [c1, c2, ink] = COVER_PALETTES[hash % COVER_PALETTES.length];
  const lines = wrapWords(title, 15, 4);
  const authorLine = wrapWords(author || "Unknown Author", 26, 2);
  const initial = (title.trim()[0] ?? "?").toUpperCase();
  const titleStart = 236 - lines.length * 18;
  const titleSpans = lines
    .map((l, i) => `<tspan x="44" dy="${i === 0 ? 0 : 38}">${escapeXml(l)}</tspan>`)
    .join("");
  const authorSpans = authorLine
    .map((l, i) => `<tspan x="44" dy="${i === 0 ? 0 : 19}">${escapeXml(l.toUpperCase())}</tspan>`)
    .join("");
  const ring = (hash % 3) as 0 | 1 | 2;
  const motif =
    ring === 0
      ? `<circle cx="320" cy="150" r="108" fill="none" stroke="${ink}" stroke-opacity=".22" stroke-width="1.4"/><circle cx="320" cy="150" r="66" fill="none" stroke="${ink}" stroke-opacity=".16" stroke-width="1.2"/>`
      : ring === 1
        ? `<path d="M210 300 L400 80 M250 330 L400 150 M170 270 L360 50" stroke="${ink}" stroke-opacity=".18" stroke-width="1.4"/><rect x="268" y="98" width="84" height="84" fill="none" stroke="${ink}" stroke-opacity=".24" transform="rotate(18 310 140)"/>`
        : `<path d="M0 420 C 110 340 190 470 400 360 L400 600 L0 600 Z" fill="${ink}" fill-opacity=".08"/><path d="M0 470 C 130 400 250 510 400 430" fill="none" stroke="${ink}" stroke-opacity=".22" stroke-width="1.3"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${c1}"/>
      <stop offset="1" stop-color="${c2}"/>
    </linearGradient>
    <radialGradient id="glow" cx="78%" cy="16%" r="70%">
      <stop offset="0" stop-color="${ink}" stop-opacity=".20"/>
      <stop offset="1" stop-color="${ink}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="spine" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#000" stop-opacity=".38"/>
      <stop offset="1" stop-color="#000" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="400" height="600" fill="url(#bg)"/>
  <rect width="400" height="600" fill="url(#glow)"/>
  ${motif}
  <text x="332" y="118" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="150" font-weight="700" fill="${ink}" fill-opacity=".10">${escapeXml(initial)}</text>
  <rect x="0" y="0" width="16" height="600" fill="url(#spine)"/>
  <rect x="16.5" y="0" width="1" height="600" fill="${ink}" fill-opacity=".16"/>
  <rect x="30" y="30" width="340" height="540" fill="none" stroke="${ink}" stroke-opacity=".22" stroke-width="1"/>
  <text font-family="Georgia, 'Times New Roman', serif" font-size="31" font-weight="600" fill="${ink}" letter-spacing="-.4">${titleSpans.replace(/<tspan x="44" dy="0">/, `<tspan x="44" y="${titleStart}">`)}</text>
  <line x1="44" y1="446" x2="104" y2="446" stroke="${ink}" stroke-opacity=".55" stroke-width="1.6"/>
  <text font-family="Inter, 'Helvetica Neue', Arial, sans-serif" font-size="13" font-weight="600" fill="${ink}" fill-opacity=".86" letter-spacing="1.6">${authorSpans.replace(/<tspan x="44" dy="0">/, `<tspan x="44" y="478">`)}</text>
  <text x="44" y="548" font-family="'JetBrains Mono', ui-monospace, monospace" font-size="9" fill="${ink}" fill-opacity=".5" letter-spacing="1.4">ASWATTHA LIBRARY</text>
</svg>`;
}

export function svgDataUrl(title: string, author: string, seed = 0): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(coverSvg(title, author, seed))}`;
}
