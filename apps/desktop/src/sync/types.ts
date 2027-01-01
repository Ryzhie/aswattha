// Wire types for the W12 settings / sync / publish commands. Field names
// mirror the serde structs in crates/aswattha-app (snake_case) and the
// aswattha-publish contract (camelCase for API responses).

export type ThemeMode = "night" | "day" | "auto";
export type AccentName = "indigo" | "sky" | "violet" | "amber" | "emerald" | "rose";
export type NightStyle = "onyx" | "ink";
export type GlassLevel = "off" | "subtle" | "regular" | "strong";
export type Visibility = "private" | "unlisted" | "public";
export type SyncState = "synced" | "syncing" | "offline" | "error";
/** W57 — in-text highlight threshold: Rare only · Uncommon + Rare · All. */
export type LexiconHighlightBand = "rare" | "uncommon" | "all";

export interface AppSettings {
  theme_mode: ThemeMode;
  night_style: NightStyle;
  accent: AccentName;
  glass: GlassLevel;
  font_size: number;
  grain: boolean;
  reduced_motion: boolean;
  serif_face: boolean;
  /** W101 — window transparency percent (0 = solid, 30 = most glass). */
  window_transparency: number;
  editor_mode: "stream" | "document";
  indent_guides: boolean;
  show_rail: boolean;
  link_autocomplete: boolean;
  embeds_live: boolean;
  lexicon_highlight: boolean;
  lexicon_highlight_band: LexiconHighlightBand;
  auto_sync: boolean;
  metered_sync: boolean;
  github_repo: string;
  github_branch: string;
  github_auto_push: boolean;
  github_connected: boolean;
  publish_site: string;
  publish_token: string;
  gemini_api_key: string;
  bond_semantic_weight: number;
  default_visibility: Visibility;
  auto_publish: boolean;
  update_auto_check: boolean;
  update_last_check_ms: number | null;
  update_dismissed_version: string | null;
  recovery_saved_at_ms: number | null;
  last_sync_ms: number | null;
  last_push_ms: number | null;
  last_pull_ms: number | null;
}

export interface ReindexReport {
  notes: number;
  elapsed_ms: number;
  indexed_at_ms: number;
}

export interface DeviceView {
  device_id: string;
  short_id: string;
  name: string;
  wrap_recipient: string;
  added_at_ms: number;
  revoked_at_ms: number | null;
  key_epoch: number;
  is_current: boolean;
}

export interface GithubView {
  connected: boolean;
  repo: string;
  branch: string;
  remote_url: string;
  auto_push: boolean;
  last_push_ms: number | null;
  last_pull_ms: number | null;
  last_sync_ms: number | null;
  last_error: string | null;
  last_action: string | null;
}

export interface KeyView {
  has_keys: boolean;
  epoch: number;
  fingerprint: string;
  recovery_saved_at_ms: number | null;
}

export interface PairingView {
  active: boolean;
  role: "host" | "joiner" | null;
  state: "idle" | "waiting" | "confirm" | "paired" | "cancelled" | "error";
  sas: string | null;
  ticket: string | null;
  peer_name: string | null;
  device_id: string | null;
  error: string | null;
}

export interface SyncConflictView {
  kind: "merged" | "skipped" | "rejected";
  message: string;
  at_ms: number;
}

export interface SyncView {
  state: SyncState;
  configured: boolean;
  last_synced_ms: number | null;
  last_error: string | null;
  pending_docs: number;
  peer: string | null;
  transport: string;
  vault_id: string;
  vault_name: string;
  this_device_id: string;
  this_device_name: string;
  devices: DeviceView[];
  github: GithubView;
  keys: KeyView;
  pairing: PairingView;
  conflict: SyncConflictView | null;
  auto_sync: boolean;
  metered_sync: boolean;
}

export interface PublishCounts {
  new: number;
  changed: number;
  unchanged: number;
  removed: number;
}

export interface DiffEntry {
  slug: string;
  title: string;
  kind: "new" | "changed" | "unchanged" | "removed";
  local_hash?: string;
  remote_hash?: string;
  remote_rev?: number;
  visibility: string;
  status: string;
  links: string[];
}

export interface PublishDiff {
  new: DiffEntry[];
  changed: DiffEntry[];
  unchanged: DiffEntry[];
  removed: DiffEntry[];
  redirects: Record<string, string>;
}

export interface PublishOverview {
  base_url: string;
  site: string;
  configured: boolean;
  token_source: string | null;
  remote_rev: number;
  remote_updated_at: string | null;
  counts: PublishCounts;
  diff: PublishDiff;
  default_visibility: Visibility;
  auto_publish: boolean;
}

export interface PublishNoteView {
  slug: string;
  title: string;
  description: string;
  tags: string[];
  aliases: string[];
  date: string;
  markdown: string;
  kind: string;
  visibility: string;
  status: string;
  publish_flag: boolean;
  draft_flag: boolean;
  links: string[];
  source_path: string | null;
  local_hash: string;
  change: "new" | "changed" | "unchanged" | "removed";
  remote_exists: boolean;
  remote_rev: number | null;
  remote_hash: string | null;
  remote_status: string | null;
  remote_visibility: string | null;
  remote_updated: string | null;
  remote_markdown: string | null;
  url: string;
  overview: PublishOverview;
}

export interface PublishResponse {
  ok: boolean;
  slug: string;
  rev: number;
  status: string;
  visibility: string;
  kind?: string;
  url?: string;
  previewUrl?: string;
  hash?: string;
  publishedAt?: string;
  expiresAt?: string;
  rolledBackTo?: number;
}

export interface UnpublishResponse {
  ok: boolean;
  slug: string;
  status: string;
}

// ----- in-app updates (W88) ------------------------------------------------

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface ReleaseInfo {
  tag: string;
  version: string;
  title: string;
  notes: string;
  published_at: string | null;
  appimage: ReleaseAsset | null;
  checksum: ReleaseAsset | null;
}

export interface UpdateStatus {
  current: string;
  latest: string | null;
  available: boolean;
  release: ReleaseInfo | null;
  checked_at_ms: number | null;
  dismissed_version: string | null;
  auto_check: boolean;
  can_install: boolean;
  install_path: string | null;
  note: string | null;
  /** The operating system the build runs on: "linux" | "windows" | "macos". */
  platform?: string;
}

export interface UpdateProgress {
  phase: "download" | "verify" | "install" | "done" | string;
  downloaded: number;
  total: number;
  percent: number;
}
