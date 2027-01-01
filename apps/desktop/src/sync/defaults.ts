// Default settings and normalisation mirroring crates/aswattha-app/src/settings.rs.

import type { AccentName, AppSettings, GlassLevel, LexiconHighlightBand, NightStyle, ThemeMode, Visibility } from "./types";

export const THEME_MODES: ThemeMode[] = ["night", "day", "auto"];
export const NIGHT_STYLES: NightStyle[] = ["onyx", "ink"];
export const ACCENTS: AccentName[] = ["indigo", "sky", "violet", "amber", "emerald", "rose"];
export const GLASS_LEVELS: GlassLevel[] = ["off", "subtle", "regular", "strong"];
export const VISIBILITIES: Visibility[] = ["private", "unlisted", "public"];
export const LEXICON_HIGHLIGHT_BANDS: LexiconHighlightBand[] = ["rare", "uncommon", "all"];
export const DEFAULT_PUBLISH_SITE = "https://study.ryzhe.me";

export const DEFAULT_SETTINGS: AppSettings = {
  theme_mode: "night",
  night_style: "onyx",
  accent: "indigo",
  glass: "regular",
  font_size: 100,
  grain: false,
  reduced_motion: false,
  serif_face: false,
  window_transparency: 0,
  editor_mode: "stream",
  indent_guides: true,
  show_rail: true,
  link_autocomplete: true,
  embeds_live: true,
  lexicon_highlight: true,
  lexicon_highlight_band: "rare",
  auto_sync: true,
  metered_sync: false,
  github_repo: "",
  github_branch: "main",
  github_auto_push: false,
  github_connected: false,
  publish_site: DEFAULT_PUBLISH_SITE,
  publish_token: "",
  gemini_api_key: "",
  bond_semantic_weight: 0.3,
  default_visibility: "unlisted",
  auto_publish: false,
  update_auto_check: true,
  update_last_check_ms: null,
  update_dismissed_version: null,
  recovery_saved_at_ms: null,
  last_sync_ms: null,
  last_push_ms: null,
  last_pull_ms: null,
};

export function normalizeSite(raw: string): string {
  let site = raw.trim();
  if (!site) return DEFAULT_PUBLISH_SITE;
  if (!site.startsWith("http://") && !site.startsWith("https://")) site = `https://${site}`;
  return site.replace(/\/+$/, "");
}

export function siteDisplay(site: string): string {
  return normalizeSite(site).replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

export function normalizeSettings(input: Partial<AppSettings> | null | undefined): AppSettings {
  const merged: AppSettings = { ...DEFAULT_SETTINGS, ...(input ?? {}) };
  if (!THEME_MODES.includes(merged.theme_mode)) merged.theme_mode = "night";
  if (!NIGHT_STYLES.includes(merged.night_style)) merged.night_style = "onyx";
  if (!ACCENTS.includes(merged.accent)) merged.accent = "indigo";
  if (!GLASS_LEVELS.includes(merged.glass)) merged.glass = "regular";
  if (!VISIBILITIES.includes(merged.default_visibility)) merged.default_visibility = "unlisted";
  if (merged.editor_mode !== "stream" && merged.editor_mode !== "document") merged.editor_mode = "stream";
  if (!LEXICON_HIGHLIGHT_BANDS.includes(merged.lexicon_highlight_band)) merged.lexicon_highlight_band = "rare";
  const size = Number(merged.font_size);
  merged.font_size = Number.isFinite(size) ? Math.min(160, Math.max(80, Math.round(size))) : 100;
  const transparency = Number(merged.window_transparency);
  merged.window_transparency = Number.isFinite(transparency)
    ? Math.min(30, Math.max(0, Math.round(transparency)))
    : 0;
  merged.publish_site = normalizeSite(merged.publish_site ?? "");
  merged.publish_token = (merged.publish_token ?? "").trim();
  merged.gemini_api_key = (merged.gemini_api_key ?? "").trim();
  merged.bond_semantic_weight = Math.min(1, Math.max(0, Number(merged.bond_semantic_weight ?? 0.3)));
  merged.github_repo = (merged.github_repo ?? "").trim();
  merged.github_branch = (merged.github_branch ?? "").trim() || "main";
  return merged;
}

export function slugifyTitle(title: string): string {
  const s = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");
  return s || "note";
}

export function isValidSlug(slug: string): boolean {
  return slug.length > 0 && slug.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}
