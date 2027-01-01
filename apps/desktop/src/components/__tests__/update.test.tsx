// W88 — in-app updates: the notice only appears for a newer release the
// person has not dismissed, the dialog names the version, the size and what
// changed, and a failed install says so plainly.

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { UpdateDialog, UpdateNotice } from "../UpdateDialog";
import {
  checkedLabel,
  formatBytes,
  isUpdateNoticeVisible,
  notesBlocks,
  progressLabel,
  progressPercent,
} from "../../lib/update";
import type { UpdateProgress, UpdateStatus } from "../../sync/types";

/** What the Rust check produces when GitHub answers with a v0.3.9 release. */
function checkedStatus(overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return {
    current: "0.3.6",
    latest: "0.3.9",
    available: true,
    release: {
      tag: "v0.3.9",
      version: "0.3.9",
      title: "Aswattha v0.3.9",
      notes: "## What changed\n\n- One-click updates\n- Faster graph opening\n\nFixes a sync crash.",
      published_at: "2027-01-01T11:00:00Z",
      appimage: { name: "aswattha-0.3.9-x86_64.AppImage", url: "https://example.test/appimage", size: 108_000_000 },
      checksum: { name: "aswattha-0.3.9-x86_64.AppImage.sha256", url: "https://example.test/sha", size: 90 },
    },
    checked_at_ms: 1_767_268_800_000,
    dismissed_version: null,
    auto_check: true,
    can_install: true,
    install_path: "/home/ryzhe/Applications/appimage/aswattha-0.3.6-x86_64.AppImage",
    note: null,
    ...overrides,
  };
}

describe("W88 — update notice", () => {
  it("shows for a newer tag the person has not dismissed", () => {
    expect(isUpdateNoticeVisible(checkedStatus())).toBe(true);
    expect(isUpdateNoticeVisible(checkedStatus({ latest: "0.3.6", available: false }))).toBe(false);
    expect(isUpdateNoticeVisible(checkedStatus({ dismissed_version: "0.3.9" }))).toBe(false);
    expect(isUpdateNoticeVisible(null)).toBe(false);
  });

  it("renders the quiet affordance when the check returns a newer release", () => {
    const html = renderToStaticMarkup(<UpdateNotice status={checkedStatus()} onOpen={() => {}} />);
    expect(html).toContain('data-testid="update-notice"');
    expect(html).toContain("Update v0.3.9 available");
    expect(html).toContain(">Update<");
  });

  it("renders nothing when the release is not newer or was dismissed", () => {
    const upToDate = renderToStaticMarkup(
      <UpdateNotice status={checkedStatus({ latest: "0.3.6", available: false })} onOpen={() => {}} />,
    );
    expect(upToDate).toBe("");
    const dismissed = renderToStaticMarkup(
      <UpdateNotice status={checkedStatus({ dismissed_version: "0.3.9" })} onOpen={() => {}} />,
    );
    expect(dismissed).toBe("");
  });
});

describe("W88 — update dialog", () => {
  const base = {
    open: true,
    status: checkedStatus(),
    installing: false,
    installed: false,
    progress: null as UpdateProgress | null,
    error: null as string | null,
    simulated: false,
    onInstall: () => {},
    onLater: () => {},
    onClose: () => {},
  };

  it("names the version, the size and what changed", () => {
    const html = renderToStaticMarkup(<UpdateDialog {...base} />);
    expect(html).toContain("Aswattha v0.3.9 is ready");
    expect(html).toContain("You are on v0.3.6");
    expect(html).toContain("103 MB download");
    expect(html).toContain("What changed");
    expect(html).toContain("One-click updates");
    expect(html).toContain('data-testid="update-install"');
    expect(html).toContain("Update now");
    expect(html).toContain('data-testid="update-later"');
  });

  it("renders nothing when closed", () => {
    expect(renderToStaticMarkup(<UpdateDialog {...base} open={false} />)).toBe("");
  });

  it("walks the download from percent to MB", () => {
    const downloading: UpdateProgress = { phase: "download", downloaded: 55_000_000, total: 108_000_000, percent: 51 };
    const html = renderToStaticMarkup(<UpdateDialog {...base} installing progress={downloading} />);
    expect(html).toContain("Downloading… 51% · 103 MB");
    expect(html).toContain('aria-valuenow="51"');
    expect(html).not.toContain('data-testid="update-install"');
    expect(progressPercent(downloading)).toBe(51);
    expect(progressLabel({ phase: "verify", downloaded: 0, total: 0, percent: 0 })).toBe("Verifying SHA-256…");
    expect(progressLabel({ phase: "done", downloaded: 0, total: 0, percent: 100 })).toContain("restarting");
    expect(progressPercent({ phase: "done", downloaded: 0, total: 0, percent: 100 })).toBe(100);
  });

  it("says plainly when the install failed", () => {
    const html = renderToStaticMarkup(
      <UpdateDialog
        {...base}
        error="The downloaded update did not match its SHA-256 — nothing was changed"
      />,
    );
    expect(html).toContain('data-testid="update-error"');
    expect(html).toContain("did not match its SHA-256");
    expect(html).toContain("the version you are on is left untouched");
    expect(html).toContain('data-testid="update-install"');
  });

  it("explains a dev run instead of offering an install", () => {
    const html = renderToStaticMarkup(
      <UpdateDialog
        {...base}
        status={checkedStatus({ can_install: false, install_path: null })}
      />,
    );
    expect(html).toContain('data-testid="update-dev-note"');
    expect(html).toContain("development run");
    expect(html).toMatch(/data-testid="update-install"[^>]*disabled/);
  });

  it("says updates are manual on Windows instead of offering an install", () => {
    const html = renderToStaticMarkup(
      <UpdateDialog
        {...base}
        status={checkedStatus({
          platform: "windows",
          can_install: false,
          install_path: null,
          note: "Updates for Windows are manual for now — download the new installer from the GitHub release page.",
        })}
      />,
    );
    expect(html).toContain("Windows installer");
    expect(html).toContain("Updates for Windows are manual for now");
    expect(html).toMatch(/data-testid="update-install"[^>]*disabled/);
  });

  it("says the restart is a preview after a simulated install", () => {
    const html = renderToStaticMarkup(<UpdateDialog {...base} installed simulated />);
    expect(html).toContain("Installed in preview");
  });
});

describe("W88 — update helpers", () => {
  it("flattens release notes into headings, bullets and paragraphs", () => {
    const blocks = notesBlocks(
      "## What changed\n- **Bold** lead\n- *Plain italic* item with `code`\n\nA closing [link](https://example.test).",
    );
    expect(blocks).toEqual([
      { kind: "heading", text: "What changed" },
      { kind: "item", text: "Bold lead" },
      { kind: "item", text: "Plain italic item with code" },
      { kind: "para", text: "A closing link." },
    ]);
  });

  it("formats sizes and check times in plain words", () => {
    expect(formatBytes(108_000_000)).toBe("103 MB");
    expect(formatBytes(0)).toBe("—");
    expect(checkedLabel(null, 1000)).toBe("never");
    expect(checkedLabel(1000, 1000 + 30_000)).toBe("just now");
    expect(checkedLabel(1000, 1000 + 5 * 60_000)).toBe("5 minutes ago");
    expect(checkedLabel(1000, 1000 + 2 * 3_600_000)).toBe("2 hours ago");
    expect(checkedLabel(1000, 1000 + 3 * 86_400_000)).toBe("3 days ago");
  });
});
