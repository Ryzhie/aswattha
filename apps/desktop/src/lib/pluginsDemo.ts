// W117 — the browser demo vault's Plugins. The real vault reads folders under
// `.aswattha/plugins/`; here the list starts empty and "Create example plugin"
// adds the same reading-notes plugin so the shape can be exercised without a
// vault on disk.

import type { InstalledPlugin, PluginList } from "./types";

export interface PluginBackendMethods {
  pluginsList(): Promise<PluginList>;
  pluginsCreateExample(): Promise<PluginList>;
  pluginsOpenFolder(): Promise<string>;
}

const DEMO_DIR = ".aswattha/plugins";

const EXAMPLE_PLUGIN: InstalledPlugin = {
  id: "reading-notes",
  name: "Reading notes",
  version: "0.1.0",
  description:
    "A small reading companion — a seeded reading note, a two-line log to drop into any stream, and a link to the free library.",
  commands: [
    {
      id: "new-reading-note",
      title: "New reading note",
      kind: "note",
      note_title: "Reading note — {{date}}",
      template: "# Reading note\n\nWhat I read:\n\n\nWhat it argues:\n\n\nOne line to keep:\n",
    },
    {
      id: "log-reading",
      title: "Insert a reading log",
      kind: "template",
      text: "What I read:\nI want from it:",
    },
    {
      id: "open-gutenberg",
      title: "Open Project Gutenberg",
      kind: "url",
      url: "https://www.gutenberg.org/",
    },
  ],
};

function clonePlugin(plugin: InstalledPlugin): InstalledPlugin {
  return {
    ...plugin,
    commands: plugin.commands.map((c) => ({ ...c })),
  };
}

export function createDemoPlugins(): PluginBackendMethods {
  let plugins: InstalledPlugin[] = [];
  const list = (): PluginList => ({
    dir: DEMO_DIR,
    plugins: plugins.map(clonePlugin),
    skipped: [],
  });
  return {
    async pluginsList() {
      return list();
    },
    async pluginsCreateExample() {
      if (!plugins.some((p) => p.id === EXAMPLE_PLUGIN.id)) {
        plugins = [...plugins, clonePlugin(EXAMPLE_PLUGIN)];
      }
      return list();
    },
    async pluginsOpenFolder() {
      return DEMO_DIR;
    },
  };
}

export function emptyPluginsBackend(): PluginBackendMethods {
  const fail = (): never => {
    throw new Error("Plugins are not available in the synthetic vault.");
  };
  const state: PluginList = { dir: "", plugins: [], skipped: [] };
  return {
    pluginsList: async () => state,
    pluginsCreateExample: async () => fail(),
    pluginsOpenFolder: async () => fail(),
  };
}
