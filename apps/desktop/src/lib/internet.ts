// W111 — Internet: what the address bar does with what was typed. A web
// address (typed with or without https://) is read in the surface; anything
// else is a search, sent to DuckDuckGo's plain HTML page — no key, no account.

export type WebLocation =
  | { kind: "url"; url: string }
  | { kind: "search"; query: string };

export const SEARCH_ENDPOINT = "https://html.duckduckgo.com/html/";

function hasScheme(s: string): boolean {
  return /^https?:\/\//i.test(s);
}

export function looksLikeAddress(input: string): boolean {
  const s = input.trim();
  if (!s || s.split(/\s+/).length > 1) return false;
  if (hasScheme(s)) return true;
  if (s.includes("://")) return false;
  const host = s.split(/[/?#]/)[0].split("@").pop() ?? "";
  const hostname = host.split(":")[0];
  if (hostname.toLowerCase() === "localhost") return true;
  const dot = hostname.lastIndexOf(".");
  if (dot <= 0) return false;
  const name = hostname.slice(0, dot);
  const tld = hostname.slice(dot + 1);
  return (
    name.length > 0 &&
    tld.length >= 2 &&
    /^[a-z0-9]+$/i.test(tld) &&
    /^[a-z0-9._-]+$/i.test(hostname)
  );
}

/** The address to fetch: `https://` is added when the person left it off. */
export function normalizeAddress(input: string): string {
  const s = input.trim();
  if (hasScheme(s)) return s;
  return `https://${s.replace(/^\/+/, "")}`;
}

/** What the address bar resolves to — a page to read, or a search. */
export function resolveAddress(input: string): WebLocation | null {
  const s = input.trim();
  if (!s) return null;
  if (looksLikeAddress(s)) return { kind: "url", url: normalizeAddress(s) };
  return { kind: "search", query: s };
}

/** The site's name as a page shows it: the host without `www.`. */
export function domainOf(url: string): string {
  const rest = url.replace(/^[a-z]+:\/\//i, "");
  const host = rest.split(/[/?#]/)[0].split("@").pop() ?? "";
  return host.replace(/^www\./i, "").toLowerCase();
}

/** The address as a person reads it: no scheme, no trailing slash. */
export function prettyAddress(url: string): string {
  return url
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "");
}

export function searchUrlFor(query: string): string {
  return `${SEARCH_ENDPOINT}?q=${encodeURIComponent(query.trim())}`;
}

/** A short, plain line for a failed fetch — never a stack trace. */
export function plainError(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const line = raw.split("\n")[0]?.trim() ?? "";
  return line.length > 0 && line.length <= 200 ? line : "Something went wrong — try again.";
}
