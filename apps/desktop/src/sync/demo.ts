// Demo implementation of the W12 settings / sync / publish backend. Used in
// a plain browser (Playwright harness, `pnpm dev`) where Tauri IPC is not
// available. State persists in localStorage so settings, GitHub connection
// and published revisions survive a reload; the vault notes come from the
// live demo Backend.

import type { Backend, NoteRead } from "../lib/types";
import { normalizeSettings, siteDisplay, slugifyTitle, DEFAULT_PUBLISH_SITE } from "./defaults";
import type {
  AppSettings,
  DeviceView,
  GithubView,
  KeyView,
  PairingView,
  PublishCounts,
  PublishNoteView,
  PublishOverview,
  PublishResponse,
  ReindexReport,
  SyncConflictView,
  SyncView,
  UnpublishResponse,
  ReleaseInfo,
  UpdateProgress,
  UpdateStatus,
} from "./types";

const STORAGE_KEY = "aswattha.demo.w12.v2";

interface RemoteNote {
  slug: string;
  title: string;
  description: string;
  tags: string[];
  aliases: string[];
  date: string;
  updated: string;
  visibility: string;
  kind: string;
  rev: number;
  hash: string;
  status: "published" | "draft" | "unpublished";
  markdown: string;
  links: string[];
  revisions: Record<string, string>;
}

interface StoredPairing extends PairingView {
  started_at?: number;
}

interface StoredState {
  settings: AppSettings;
  sync: {
    state: SyncView["state"];
    last_synced_ms: number | null;
    last_error: string | null;
    pending_docs: number;
    peer: string | null;
    devices: DeviceView[];
    github: GithubView;
    keys: KeyView;
    conflict: SyncConflictView | null;
  };
  pairing: StoredPairing;
  remote: Record<string, RemoteNote>;
  index_rev: number;
  seeded: boolean;
}

interface LocalNote {
  note_id: string;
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
  links: string[];
  hash: string;
  source_path: string;
}

const DAY = 86_400_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function hashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 ^ c, 0x85ebca6b) + i) >>> 0;
  }
  return (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")).repeat(4);
}

function contentHash(fields: {
  kind: string;
  title: string;
  description: string;
  tags: string[];
  aliases: string[];
  date: string;
  visibility: string;
  status: string;
  markdown: string;
  links: string[];
}): string {
  return hashString(
    [
      fields.kind,
      fields.title,
      fields.description,
      fields.tags.join(","),
      fields.aliases.join(","),
      fields.date,
      fields.visibility,
      fields.status,
      fields.markdown,
      fields.links.join(","),
    ].join("\u0001"),
  );
}

function randomFingerprint(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return `${out.slice(0, 4)}·${out.slice(4, 8)}`;
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function oldMarkdownFor(markdown: string): string {
  const blocks = markdown
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  let head = blocks.slice(0, Math.max(1, blocks.length - 1)).join("\n\n");
  head = head
    .replace(/\bclaim\b/, "promise")
    .replace(/\bevery\b/, "each")
    .replace(/\bshould\b/, "ought to")
    .replace(/\bThe\b/, "This");
  return `${head}\n`;
}

function seedDevices(now: number): DeviceView[] {
  return [
    {
      device_id: "k7f2q9axqm4v8n2p7w3e",
      short_id: "k7f2·7w3e",
      name: "pzyche",
      wrap_recipient: "age1pq1q7f2x9axq4m2v8n2p7w3e",
      added_at_ms: now - 5 * DAY,
      revoked_at_ms: null,
      key_epoch: 1,
      is_current: true,
    },
    {
      device_id: "p9x2m4v7r8t1n6c3b5a0",
      short_id: "p9x2·b5a0",
      name: "pixel-9",
      wrap_recipient: "age1pq1p9x2m4v7r8t1n6c3b5a0",
      added_at_ms: now - 2 * DAY,
      revoked_at_ms: null,
      key_epoch: 1,
      is_current: false,
    },
  ];
}

function freshState(now: number): StoredState {
  return {
    settings: normalizeSettings({
      github_repo: "Ryzhie/aswattha-vault",
      github_branch: "main",
      publish_token: "aw_demo_token_local_only",
      recovery_saved_at_ms: now - DAY,
    }),
    sync: {
      state: "synced",
      last_synced_ms: now - 14_000,
      last_error: null,
      pending_docs: 0,
      peer: "pixel-9",
      devices: seedDevices(now),
      github: {
        connected: false,
        repo: "Ryzhie/aswattha-vault",
        branch: "main",
        remote_url: "",
        auto_push: false,
        last_push_ms: null,
        last_pull_ms: null,
        last_sync_ms: null,
        last_error: null,
        last_action: null,
      },
      keys: {
        has_keys: true,
        epoch: 1,
        fingerprint: "k7f2·9axq",
        recovery_saved_at_ms: now - DAY,
      },
      conflict: null,
    },
    pairing: {
      active: false,
      role: null,
      state: "idle",
      sas: null,
      ticket: null,
      peer_name: null,
      device_id: null,
      error: null,
    },
    remote: {},
    index_rev: 0,
    seeded: false,
  };
}

function loadState(): StoredState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredState;
      parsed.settings = normalizeSettings(parsed.settings);
      if (!parsed.sync) parsed.sync = freshState(Date.now()).sync;
      if (!parsed.remote) parsed.remote = {};
      return parsed;
    }
  } catch {
    /* ignore corrupt state */
  }
  return freshState(Date.now());
}

function saveState(state: StoredState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* storage may be unavailable */
  }
}

async function buildLocalNotes(backend: Backend, settings: AppSettings): Promise<LocalNote[]> {
  const summaries = await backend.listNotes();
  const out: LocalNote[] = [];
  for (const s of summaries) {
    let read: NoteRead;
    try {
      read = await backend.readNote(s.id);
    } catch {
      continue;
    }
    const title = read.note.title || s.title;
    const slug = slugifyTitle(title);
    const date = isoDate(read.note.updated_ms || s.updated_ms || Date.now());
    const markdown = read.markdown;
    const visibility = settings.default_visibility;
    const status = "published";
    const links: string[] = [];
    out.push({
      note_id: read.note.id,
      slug,
      title,
      description: "",
      tags: read.note.tags ?? [],
      aliases: read.note.aliases ?? [],
      date,
      markdown,
      kind: "note",
      visibility,
      status,
      links,
      hash: contentHash({
        kind: "note",
        title,
        description: "",
        tags: read.note.tags ?? [],
        aliases: read.note.aliases ?? [],
        date,
        visibility,
        status,
        markdown,
        links,
      }),
      source_path: read.note.path,
    });
  }
  return out;
}

async function seedRemote(state: StoredState, backend: Backend): Promise<void> {
  if (state.seeded) return;
  const local = await buildLocalNotes(backend, state.settings);
  const byTitle = new Map(local.map((n) => [n.title, n]));
  const now = Date.now();
  const add = (
    slug: string,
    title: string,
    markdown: string,
    meta: { tags?: string[]; aliases?: string[]; date?: string; visibility?: string; description?: string },
    rev: number,
    status: RemoteNote["status"] = "published",
  ) => {
    const fields = {
      kind: "note",
      title,
      description: meta.description ?? "",
      tags: meta.tags ?? [],
      aliases: meta.aliases ?? [],
      date: meta.date ?? isoDate(now),
      visibility: meta.visibility ?? "unlisted",
      status,
      markdown,
      links: [] as string[],
    };
    state.remote[slug] = {
      slug,
      title,
      description: fields.description,
      tags: fields.tags,
      aliases: fields.aliases,
      date: fields.date,
      updated: new Date(now - DAY).toISOString(),
      visibility: fields.visibility,
      kind: "note",
      rev,
      hash: contentHash(fields),
      status,
      markdown,
      links: [],
      revisions: Object.fromEntries(
        Array.from({ length: rev }, (_, i) => [String(i + 1), markdown]),
      ),
    };
  };

  const spec = byTitle.get("spec.ma");
  if (spec) {
    add("spec-ma", spec.title, oldMarkdownFor(spec.markdown), { tags: spec.tags, date: spec.date }, 2);
  }
  const planner = byTitle.get("Rebuilding the planner");
  if (planner) {
    add("rebuilding-the-planner", planner.title, oldMarkdownFor(planner.markdown), { tags: planner.tags, date: planner.date }, 1);
  }
  const unchangedTitles = ["Differentiating from first principles", "Chain rule, geometrically"];
  for (const title of unchangedTitles) {
    const n = byTitle.get(title);
    if (!n) continue;
    add(n.slug, n.title, n.markdown, { tags: n.tags, date: n.date }, 3);
  }
  add(
    "archive-2024",
    "Archive — 2024 streams",
    "Old streams from 2024 kept on the site.\n",
    { tags: ["archive"], date: "2024-12-31", visibility: "public" },
    1,
  );
  state.index_rev = 12;
  state.seeded = true;
  saveState(state);
}

function liveRemote(state: StoredState): RemoteNote[] {
  return Object.values(state.remote)
    .filter((n) => n.status === "published")
    .sort((a, b) => a.slug.localeCompare(b.slug));
}

function computeCounts(state: StoredState, local: LocalNote[]) {
  const live = new Map(liveRemote(state).map((n) => [n.slug, n]));
  const localSlugs = new Set(local.map((n) => n.slug));
  const counts: PublishCounts = { new: 0, changed: 0, unchanged: 0, removed: 0 };
  for (const n of local) {
    const remote = live.get(n.slug);
    if (!remote) counts.new++;
    else if (remote.hash === n.hash) counts.unchanged++;
    else counts.changed++;
  }
  for (const r of live.values()) {
    if (!localSlugs.has(r.slug)) counts.removed++;
  }
  return { counts, live, localSlugs };
}

export interface DemoW12Backend {
  kind: "demo";
  settingsGet(): Promise<AppSettings>;
  settingsUpdate(patch: Partial<AppSettings>): Promise<AppSettings>;
  vaultReindex(): Promise<ReindexReport>;
  syncStatus(): Promise<SyncView>;
  syncNow(): Promise<SyncView>;
  githubConnect(repo: string, branch: string): Promise<SyncView>;
  githubDisconnect(): Promise<SyncView>;
  githubPush(): Promise<SyncView>;
  githubPull(): Promise<SyncView>;
  githubSync(): Promise<SyncView>;
  syncInitKeys(passphrase: string): Promise<SyncView>;
  syncRevokeDevice(deviceId: string): Promise<SyncView>;
  syncRotateKey(passphrase: string): Promise<SyncView>;
  syncExportRecovery(): Promise<number[]>;
  pairStart(): Promise<PairingView>;
  pairJoin(ticket: string): Promise<PairingView>;
  pairConfirm(accept: boolean): Promise<PairingView>;
  pairCancel(): Promise<PairingView>;
  pairingStatus(): Promise<PairingView>;
  publishOverview(): Promise<PublishOverview>;
  publishNoteDetail(query: string): Promise<PublishNoteView>;
  publishNote(slug: string, visibility: string, opts?: { force?: boolean; expectedRev?: number | null }): Promise<PublishResponse>;
  publishPreview(slug: string, visibility: string): Promise<PublishResponse>;
  publishUnpublish(slug: string): Promise<UnpublishResponse>;
  publishRollback(slug: string, rev: number): Promise<PublishResponse>;
  updateStatus(): Promise<UpdateStatus>;
  updateCheck(force: boolean): Promise<UpdateStatus>;
  updateInstall(): Promise<string>;
  updateDismiss(version: string): Promise<AppSettings>;
  onUpdateProgress(handler: (p: UpdateProgress) => void): Promise<() => void>;
}

/** The demo vault's release feed: one patch release ahead of the running app,
 *  so the notice, dialog and progress states are all reachable in a browser. */
function demoRelease(current: string): ReleaseInfo {
  const parts = current.split(".").map((n) => parseInt(n, 10));
  const major = Number.isFinite(parts[0]) ? parts[0] : 0;
  const minor = Number.isFinite(parts[1]) ? parts[1] : 3;
  const patch = (Number.isFinite(parts[2]) ? parts[2] : 0) + 3;
  const version = `${major}.${minor}.${patch}`;
  const name = `aswattha-${version}-x86_64.AppImage`;
  return {
    tag: `v${version}`,
    version,
    title: `Aswattha v${version}`,
    notes: [
      "## What changed",
      "",
      "- The graph opens in half the time on large vaults",
      "- Reading mode keeps your place when a note is edited",
      "- Library covers now scale properly on narrow windows",
      "",
      "## Fixes",
      "",
      "- Fixed a crash when a board was opened while sync was running",
    ].join("\n"),
    published_at: "2027-01-01T11:00:00Z",
    appimage: { name, url: "https://github.com/Ryzhie/aswattha/releases/download/latest/" + name, size: 108_000_000 },
    checksum: { name: `${name}.sha256`, url: "https://github.com/Ryzhie/aswattha/releases/download/latest/" + name + ".sha256", size: 90 },
  };
}

export function createDemoW12Backend(appBackend: Backend): DemoW12Backend {
  let state = loadState();
  const updateListeners = new Set<(p: UpdateProgress) => void>();
  const currentVersion = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.3.6";
  const demoStatus = (): UpdateStatus => {
    const release = demoRelease(currentVersion);
    return {
      current: currentVersion,
      latest: release.version,
      available: true,
      release,
      checked_at_ms: state.settings.update_last_check_ms,
      dismissed_version: state.settings.update_dismissed_version,
      auto_check: state.settings.update_auto_check,
      can_install: true,
      install_path: "~/Applications/appimage/" + release.appimage!.name,
      note: null,
      platform: "linux",
    };
  };

  const view = (): SyncView => {
    const activeOther = state.sync.devices.some((d) => !d.is_current && d.revoked_at_ms === null);
    const configured = state.sync.github.connected || activeOther;
    return {
      state: state.sync.state,
      configured,
      last_synced_ms: state.sync.last_synced_ms,
      last_error: state.sync.last_error,
      pending_docs: state.sync.pending_docs,
      peer: state.sync.peer,
      transport: "iroh · ALPN aswattha/sync/1",
      vault_id: "vault-demo-01",
      vault_name: "aswattha-vault",
      this_device_id: "k7f2q9axqm4v8n2p7w3e",
      this_device_name: "pzyche",
      devices: state.sync.devices,
      github: state.sync.github,
      keys: state.sync.keys,
      pairing: publicPairing(),
      conflict: state.sync.conflict,
      auto_sync: state.settings.auto_sync,
      metered_sync: state.settings.metered_sync,
    };
  };

  const publicPairing = (): PairingView => {
    const p = state.pairing;
    return {
      active: p.active,
      role: p.role,
      state: p.state,
      sas: p.sas,
      ticket: p.ticket,
      peer_name: p.peer_name,
      device_id: p.device_id,
      error: p.error,
    };
  };

  const persist = () => saveState(state);

  const overviewFor = async (local: LocalNote[]): Promise<PublishOverview> => {
    await seedRemote(state, appBackend);
    const { counts } = computeCounts(state, local);
    return {
      base_url: state.settings.publish_site,
      site: siteDisplay(state.settings.publish_site || DEFAULT_PUBLISH_SITE),
      configured: state.settings.publish_token.trim().length > 0,
      token_source: state.settings.publish_token.trim() ? "settings" : null,
      remote_rev: state.index_rev,
      remote_updated_at: new Date().toISOString(),
      counts,
      diff: { new: [], changed: [], unchanged: [], removed: [], redirects: {} },
      default_visibility: state.settings.default_visibility,
      auto_publish: state.settings.auto_publish,
    };
  };

  const requireToken = () => {
    if (!state.settings.publish_token.trim()) {
      throw new Error("no publish token — add one in Settings → Publish");
    }
  };

  const backend: DemoW12Backend = {
    kind: "demo",

    async settingsGet() {
      return state.settings;
    },
    async updateStatus() {
      return demoStatus();
    },
    async updateCheck() {
      await delay(550);
      state.settings = normalizeSettings({ ...state.settings, update_last_check_ms: Date.now() });
      persist();
      return demoStatus();
    },
    async updateInstall() {
      const total = 108_000_000;
      for (const percent of [0, 8, 19, 34, 51, 68, 82, 94, 100]) {
        for (const listener of updateListeners) {
          listener({ phase: "download", downloaded: Math.round((total * percent) / 100), total, percent });
        }
        await delay(140);
      }
      for (const phase of ["verify", "install", "done"]) {
        for (const listener of updateListeners) {
          listener({ phase, downloaded: total, total, percent: 100 });
        }
        await delay(220);
      }
      return "demo";
    },
    async updateDismiss(version) {
      state.settings = normalizeSettings({ ...state.settings, update_dismissed_version: version || null });
      persist();
      return state.settings;
    },
    async onUpdateProgress(handler) {
      updateListeners.add(handler);
      return () => {
        updateListeners.delete(handler);
      };
    },
    async settingsUpdate(patch) {
      state.settings = normalizeSettings({ ...state.settings, ...patch });
      if (patch.github_repo !== undefined) state.sync.github.repo = state.settings.github_repo;
      if (patch.github_branch !== undefined) state.sync.github.branch = state.settings.github_branch;
      if (patch.github_auto_push !== undefined) state.sync.github.auto_push = state.settings.github_auto_push;
      persist();
      return state.settings;
    },

    async vaultReindex() {
      await delay(500);
      const notes = await appBackend.listNotes();
      return { notes: notes.length, elapsed_ms: 182, indexed_at_ms: Date.now() };
    },

    async syncStatus() {
      return view();
    },

    async syncNow() {
      state.sync.state = "syncing";
      state.sync.pending_docs = 2;
      state.sync.last_error = null;
      persist();
      await delay(800);
      const now = Date.now();
      state.sync.state = "synced";
      state.sync.pending_docs = 0;
      state.sync.last_synced_ms = now;
      state.settings.last_sync_ms = now;
      persist();
      return view();
    },

    async githubConnect(repo, branch) {
      const r = repo.trim();
      if (!r) throw new Error("Enter a repository as owner/repo");
      if (/\s/.test(r)) throw new Error("Repository must be owner/repo (no spaces)");
      const looksLikeUrl = /:\/\//.test(r) || r.startsWith("/") || r.startsWith("~") || r.startsWith(".") || r.startsWith("git@") || r.endsWith(".git");
      if (!looksLikeUrl) {
        const parts = r.split("/");
        if (parts.length !== 2 || !parts[0] || !parts[1]) {
          throw new Error("Repository must be owner/repo");
        }
      }
      const b = branch.trim() || "main";
      await delay(700);
      const now = Date.now();
      state.sync.github = {
        ...state.sync.github,
        connected: true,
        repo: r,
        branch: b,
        remote_url: looksLikeUrl ? r : `https://github.com/${r.replace(/\/+$/, "")}.git`,
        last_push_ms: now,
        last_sync_ms: now,
        last_error: null,
        last_action: "Pushed · initial sync commit",
      };
      state.sync.state = "synced";
      state.sync.last_synced_ms = now;
      state.sync.last_error = null;
      state.sync.peer = "github";
      state.settings.github_connected = true;
      state.settings.github_repo = r;
      state.settings.github_branch = b;
      state.settings.last_push_ms = now;
      state.settings.last_sync_ms = now;
      persist();
      return view();
    },

    async githubDisconnect() {
      state.sync.github = { ...state.sync.github, connected: false, last_error: null, last_action: null };
      state.sync.conflict = null;
      state.settings.github_connected = false;
      persist();
      return view();
    },

    async githubPush() {
      if (!state.sync.github.connected) throw new Error("Connect a GitHub repository first");
      await delay(500);
      const now = Date.now();
      state.sync.github = {
        ...state.sync.github,
        last_push_ms: now,
        last_sync_ms: now,
        last_error: null,
        last_action: "Pushed · already up to date",
      };
      state.sync.state = "synced";
      state.sync.last_synced_ms = now;
      state.sync.last_error = null;
      state.settings.last_push_ms = now;
      state.settings.last_sync_ms = now;
      persist();
      return view();
    },

    async githubPull() {
      if (!state.sync.github.connected) throw new Error("Connect a GitHub repository first");
      await delay(500);
      const now = Date.now();
      state.sync.github = {
        ...state.sync.github,
        last_pull_ms: now,
        last_sync_ms: now,
        last_error: null,
        last_action: "Pulled · 0 new bundles",
      };
      state.sync.state = "synced";
      state.sync.last_synced_ms = now;
      state.sync.last_error = null;
      state.settings.last_pull_ms = now;
      state.settings.last_sync_ms = now;
      persist();
      return view();
    },

    async githubSync() {
      if (!state.sync.github.connected) throw new Error("Connect a GitHub repository first");
      await delay(700);
      const now = Date.now();
      state.sync.github = {
        ...state.sync.github,
        last_push_ms: now,
        last_pull_ms: now,
        last_sync_ms: now,
        last_error: null,
        last_action: "Pushed · pulled 1 new bundle",
      };
      state.sync.conflict = {
        kind: "merged",
        message: "Merged remote changes with the CRDT — no conflict files.",
        at_ms: now,
      };
      state.sync.state = "synced";
      state.sync.last_synced_ms = now;
      state.sync.last_error = null;
      state.settings.last_push_ms = now;
      state.settings.last_pull_ms = now;
      state.settings.last_sync_ms = now;
      persist();
      return view();
    },

    async syncInitKeys(passphrase) {
      if (passphrase.trim().length < 8) throw new Error("Recovery passphrase needs at least 8 characters");
      const now = Date.now();
      state.sync.keys = {
        has_keys: true,
        epoch: 1,
        fingerprint: randomFingerprint(),
        recovery_saved_at_ms: now,
      };
      state.settings.recovery_saved_at_ms = now;
      persist();
      return view();
    },

    async syncRevokeDevice(deviceId) {
      const dev = state.sync.devices.find((d) => d.device_id === deviceId);
      if (!dev) throw new Error(`device ${deviceId} not found`);
      if (dev.is_current) throw new Error("You cannot revoke this device");
      await delay(300);
      const now = Date.now();
      dev.revoked_at_ms = now;
      state.sync.keys = { ...state.sync.keys, epoch: state.sync.keys.epoch + 1, fingerprint: randomFingerprint() };
      state.sync.last_synced_ms = now;
      state.sync.state = "synced";
      state.sync.conflict = null;
      persist();
      return view();
    },

    async syncRotateKey(passphrase) {
      if (passphrase.trim().length < 8) throw new Error("Recovery passphrase needs at least 8 characters");
      await delay(300);
      const now = Date.now();
      state.sync.keys = {
        has_keys: true,
        epoch: state.sync.keys.epoch + 1,
        fingerprint: randomFingerprint(),
        recovery_saved_at_ms: now,
      };
      state.settings.recovery_saved_at_ms = now;
      persist();
      return view();
    },

    async syncExportRecovery() {
      if (!state.sync.keys.has_keys) {
        throw new Error("No recovery bundle yet — save a recovery passphrase first");
      }
      const text = [
        "aswattha-recovery-v1",
        "vault: aswattha-vault (demo)",
        `epoch: ${state.sync.keys.epoch}`,
        `fingerprint: ${state.sync.keys.fingerprint}`,
        "demo bundle: in the desktop app this is the age-encrypted recovery.age envelope",
      ].join("\n");
      return Array.from(new TextEncoder().encode(text));
    },

    async pairStart() {
      state.pairing = {
        active: true,
        role: "host",
        state: "waiting",
        sas: null,
        ticket: `aswattha-pair-v1:${JSON.stringify({ demo: true, device: "pzyche", id: "k7f2q9axqm4v8n2p7w3e" })}`,
        peer_name: null,
        device_id: null,
        error: null,
        started_at: Date.now(),
      };
      persist();
      return publicPairing();
    },

    async pairJoin(ticket) {
      const t = ticket.trim();
      if (!t.startsWith("aswattha-pair-v1:")) {
        throw new Error("Pairing ticket should start with aswattha-pair-v1:");
      }
      state.pairing = {
        active: true,
        role: "joiner",
        state: "waiting",
        sas: null,
        ticket: t,
        peer_name: null,
        device_id: null,
        error: null,
        started_at: Date.now(),
      };
      persist();
      return publicPairing();
    },

    async pairingStatus() {
      const p = state.pairing;
      if (p.active && p.state === "waiting" && p.started_at && Date.now() - p.started_at > 900) {
        state.pairing = { ...p, state: "confirm", sas: "K7F2-9AXQ" };
        persist();
      }
      return publicPairing();
    },

    async pairConfirm(accept) {
      const p = state.pairing;
      if (!accept) {
        state.pairing = { ...p, active: false, state: "cancelled", started_at: undefined };
        persist();
        return publicPairing();
      }
      if (p.role === "host") {
        const existing = state.sync.devices.find((d) => d.name === "pixel-9");
        if (existing) {
          existing.revoked_at_ms = null;
        } else {
          state.sync.devices.push({
            device_id: "p9x2m4v7r8t1n6c3b5a0",
            short_id: "p9x2·b5a0",
            name: "pixel-9",
            wrap_recipient: "age1pq1p9x2m4v7r8t1n6c3b5a0",
            added_at_ms: Date.now(),
            revoked_at_ms: null,
            key_epoch: state.sync.keys.epoch,
            is_current: false,
          });
        }
        state.pairing = {
          ...p,
          active: false,
          state: "paired",
          peer_name: "pixel-9",
          device_id: "p9x2m4v7r8t1n6c3b5a0",
          started_at: undefined,
        };
        state.sync.state = "synced";
        state.sync.last_synced_ms = Date.now();
      } else {
        state.pairing = {
          ...p,
          active: false,
          state: "paired",
          peer_name: "pzyche",
          device_id: "k7f2q9axqm4v8n2p7w3e",
          started_at: undefined,
        };
        state.sync.state = "synced";
        state.sync.last_synced_ms = Date.now();
      }
      persist();
      return publicPairing();
    },

    async pairCancel() {
      state.pairing = { ...state.pairing, active: false, state: "cancelled", started_at: undefined };
      persist();
      return publicPairing();
    },

    async publishOverview() {
      requireToken();
      await seedRemote(state, appBackend);
      const local = await buildLocalNotes(appBackend, state.settings);
      const overview = await overviewFor(local);
      const live = new Map(liveRemote(state).map((n) => [n.slug, n]));
      const localSlugs = new Set(local.map((n) => n.slug));
      const entry = (n: LocalNote): PublishOverview["diff"]["new"][number] => {
        const remote = live.get(n.slug);
        const kind = !remote ? "new" : remote.hash === n.hash ? "unchanged" : "changed";
        return {
          slug: n.slug,
          title: n.title,
          kind,
          local_hash: n.hash,
          remote_hash: remote?.hash,
          remote_rev: remote?.rev,
          visibility: n.visibility,
          status: n.status,
          links: n.links,
        };
      };
      for (const n of local) {
        const e = entry(n);
        if (e.kind === "new") overview.diff.new.push(e);
        else if (e.kind === "unchanged") overview.diff.unchanged.push(e);
        else overview.diff.changed.push(e);
      }
      for (const r of live.values()) {
        if (localSlugs.has(r.slug)) continue;
        overview.diff.removed.push({
          slug: r.slug,
          title: r.title,
          kind: "removed",
          remote_hash: r.hash,
          remote_rev: r.rev,
          visibility: r.visibility,
          status: r.status,
          links: r.links,
        });
      }
      return overview;
    },

    async publishNoteDetail(query) {
      requireToken();
      await seedRemote(state, appBackend);
      const local = await buildLocalNotes(appBackend, state.settings);
      const target =
        local.find((n) => n.note_id === query) ??
        local.find((n) => n.slug === query) ??
        local.find((n) => n.title.toLowerCase() === query.toLowerCase());
      if (!target) throw new Error(`no publishable note matches ${query}`);
      const overview = await overviewFor(local);
      const live = liveRemote(state);
      const existing = state.remote[target.slug] ?? null;
      const remote = existing && existing.status === "published" ? existing : null;
      const change: PublishNoteView["change"] = !existing
        ? "new"
        : existing.status !== "published"
          ? "changed"
          : existing.hash === target.hash
            ? "unchanged"
            : "changed";
      const localSlugs = new Set(local.map((n) => n.slug));
      overview.diff.new = local
        .filter((n) => !live.some((r) => r.slug === n.slug))
        .map((n) => ({ slug: n.slug, title: n.title, kind: "new" as const, local_hash: n.hash, visibility: n.visibility, status: n.status, links: n.links }));
      overview.diff.unchanged = local
        .filter((n) => {
          const r = live.find((x) => x.slug === n.slug);
          return r && r.hash === n.hash;
        })
        .map((n) => ({ slug: n.slug, title: n.title, kind: "unchanged" as const, local_hash: n.hash, visibility: n.visibility, status: n.status, links: n.links }));
      overview.diff.changed = local
        .filter((n) => {
          const r = live.find((x) => x.slug === n.slug);
          return r && r.hash !== n.hash;
        })
        .map((n) => {
          const r = live.find((x) => x.slug === n.slug)!;
          return { slug: n.slug, title: n.title, kind: "changed" as const, local_hash: n.hash, remote_hash: r.hash, remote_rev: r.rev, visibility: n.visibility, status: n.status, links: n.links };
        });
      overview.diff.removed = live
        .filter((r) => !localSlugs.has(r.slug))
        .map((r) => ({ slug: r.slug, title: r.title, kind: "removed" as const, remote_hash: r.hash, remote_rev: r.rev, visibility: r.visibility, status: r.status, links: r.links }));
      return {
        slug: target.slug,
        title: target.title,
        description: target.description,
        tags: target.tags,
        aliases: target.aliases,
        date: target.date,
        markdown: target.markdown,
        kind: target.kind,
        visibility: target.visibility,
        status: target.status,
        publish_flag: false,
        draft_flag: false,
        links: target.links,
        source_path: target.source_path,
        local_hash: target.hash,
        change,
        remote_exists: !!existing,
        remote_rev: existing?.rev ?? null,
        remote_hash: existing?.hash ?? null,
        remote_status: existing?.status ?? null,
        remote_visibility: existing?.visibility ?? null,
        remote_updated: existing?.updated ?? null,
        remote_markdown: remote?.markdown ?? null,
        url: `${state.settings.publish_site}/garden/${target.slug}`,
        overview,
      };
    },

    async publishNote(slug, visibility, opts) {
      requireToken();
      await seedRemote(state, appBackend);
      const local = await buildLocalNotes(appBackend, state.settings);
      const target = local.find((n) => n.slug === slug);
      if (!target) throw new Error(`no local note ${slug}`);
      const existing = state.remote[slug];
      const liveExisting = existing && existing.status === "published" ? existing : null;
      if (liveExisting && !opts?.force) {
        if (opts?.expectedRev !== undefined && opts.expectedRev !== null && opts.expectedRev !== liveExisting.rev) {
          throw new Error(`conflict: remote revision is ${liveExisting.rev} (hash ${liveExisting.hash})`);
        }
      }
      await delay(450);
      const now = Date.now();
      const rev = (existing?.rev ?? 0) + 1;
      const hash = contentHash({
        kind: target.kind,
        title: target.title,
        description: target.description,
        tags: target.tags,
        aliases: target.aliases,
        date: target.date,
        visibility,
        status: "published",
        markdown: target.markdown,
        links: target.links,
      });
      const next: RemoteNote = {
        slug,
        title: target.title,
        description: target.description,
        tags: target.tags,
        aliases: target.aliases,
        date: target.date,
        updated: new Date(now).toISOString(),
        visibility,
        kind: target.kind,
        rev,
        hash,
        status: "published",
        markdown: target.markdown,
        links: target.links,
        revisions: { ...(existing?.revisions ?? {}), [String(rev)]: target.markdown },
      };
      state.remote[slug] = next;
      state.index_rev += 1;
      persist();
      return {
        ok: true,
        slug,
        rev,
        status: "published",
        visibility,
        url: `/garden/${slug}`,
        hash,
        publishedAt: new Date(now).toISOString(),
      };
    },

    async publishPreview(slug, visibility) {
      requireToken();
      await seedRemote(state, appBackend);
      const local = await buildLocalNotes(appBackend, state.settings);
      const target = local.find((n) => n.slug === slug);
      if (!target) throw new Error(`no local note ${slug}`);
      await delay(300);
      const existing = state.remote[slug];
      const rev = (existing?.rev ?? 0) + 1;
      state.remote[slug] = {
        slug,
        title: target.title,
        description: target.description,
        tags: target.tags,
        aliases: target.aliases,
        date: target.date,
        updated: new Date().toISOString(),
        visibility,
        kind: target.kind,
        rev,
        hash: target.hash,
        status: "draft",
        markdown: target.markdown,
        links: target.links,
        revisions: { ...(existing?.revisions ?? {}), [String(rev)]: target.markdown },
      };
      persist();
      return {
        ok: true,
        slug,
        rev,
        status: "draft",
        visibility,
        previewUrl: `${state.settings.publish_site}/garden/${slug}?preview=demo-${rev}`,
        expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
      };
    },

    async publishUnpublish(slug) {
      requireToken();
      const existing = state.remote[slug];
      if (!existing) throw new Error(`not found: ${slug}`);
      await delay(300);
      existing.status = "unpublished";
      state.index_rev += 1;
      persist();
      return { ok: true, slug, status: "unpublished" };
    },

    async publishRollback(slug, rev) {
      requireToken();
      const existing = state.remote[slug];
      if (!existing) throw new Error(`not found: ${slug}`);
      const markdown = existing.revisions[String(rev)];
      if (markdown === undefined) throw new Error(`not found: revision ${rev}`);
      await delay(350);
      const newRev = existing.rev + 1;
      const fields = {
        kind: existing.kind,
        title: existing.title,
        description: existing.description,
        tags: existing.tags,
        aliases: existing.aliases,
        date: existing.date,
        visibility: existing.visibility,
        status: "published",
        markdown,
        links: existing.links,
      };
      state.remote[slug] = {
        ...existing,
        rev: newRev,
        hash: contentHash(fields),
        status: "published",
        markdown,
        updated: new Date().toISOString(),
        revisions: { ...existing.revisions, [String(newRev)]: markdown },
      };
      state.index_rev += 1;
      persist();
      return {
        ok: true,
        slug,
        rev: newRev,
        rolledBackTo: rev,
        status: "published",
        visibility: existing.visibility,
        url: `/garden/${slug}`,
        hash: state.remote[slug].hash,
      };
    },
  };

  // Expose a tiny reset hook for tests / the demo settings screen.
  (backend as unknown as { __reset?: () => void }).__reset = () => {
    state = freshState(Date.now());
    persist();
  };
  return backend;
}
