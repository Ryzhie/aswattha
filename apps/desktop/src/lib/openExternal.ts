// Every external link in the app goes through here. In the desktop shell the
// Tauri opener plugin hands the URL to the system browser (the webview itself
// never navigates); in the browser demo a new tab is the closest equivalent.
// Only http(s) URLs are allowed through.

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./backend";

export type ExternalOpener = (url: string) => Promise<void> | void;

export function isExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

/** The plugin command the JS `openUrl` wrapper calls; used directly so the
 *  app carries no extra @tauri-apps package. */
export const openInSystemBrowser: ExternalOpener = async (url) => {
  await invoke("plugin:opener|open_url", { url });
};

const openInNewTab: ExternalOpener = (url) => {
  window.open(url, "_blank", "noopener,noreferrer");
};

export async function openExternal(url: string, opener?: ExternalOpener): Promise<boolean> {
  const clean = url.trim();
  if (!isExternalUrl(clean)) return false;
  const run = opener ?? (isTauri() ? openInSystemBrowser : openInNewTab);
  try {
    await run(clean);
    return true;
  } catch {
    return false;
  }
}
