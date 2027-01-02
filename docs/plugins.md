# Plugins

A plugin is a folder under the vault's `.aswattha/plugins/<id>/` holding one
file, `plugin.json`. The manifest names plain commands — a seeded note, a block
of text, or a URL. Nothing is executed: there is no scripting engine, no code
loaded from a plugin folder, and every action is deterministic.

## Layout

```
<vault>/.aswattha/plugins/
  reading-notes/
    plugin.json
```

The folder name must be the plugin's `id`. Drop in a folder, open
**Settings → Modules → Plugins**, and switch it on; its commands then appear
in the Ctrl+K palette under the plugin's name. Plugins start switched off. The
switch is kept per vault.

A manifest that cannot be read, or does not fit this schema, is skipped and
shown as one plain line in Settings → Modules → Plugins. Other plugins keep
loading. Unknown fields in a manifest are ignored, so manifests can carry extra
metadata freely.

## Manifest

```json
{
  "id": "reading-notes",
  "name": "Reading notes",
  "version": "0.1.0",
  "description": "A small reading companion.",
  "commands": [
    {
      "id": "new-reading-note",
      "title": "New reading note",
      "kind": "note",
      "note_title": "Reading note — {{date}}",
      "template": "# Reading note\n\nWhat I read:\n"
    },
    {
      "id": "log-reading",
      "title": "Insert a reading log",
      "kind": "template",
      "text": "What I read:\nI want from it:"
    },
    {
      "id": "open-gutenberg",
      "title": "Open Project Gutenberg",
      "kind": "url",
      "url": "https://www.gutenberg.org/"
    }
  ]
}
```

### Top-level fields

| Field | Required | What it is |
| --- | --- | --- |
| `id` | yes | Kebab-case (`lower-case letters, digits, dashes`); must equal the folder name. |
| `name` | yes | What the plugin is called in Settings and in the palette. |
| `version` | yes | A version string, e.g. `0.1.0`. |
| `description` | no | One line about what the plugin does. |
| `commands` | yes | A list of commands (may be empty). Each has a unique kebab-case `id` and a `title`. |

### Command kinds

Every command has `id`, `title`, and `kind`; the rest depends on the kind.

**`note`** — opens the note named by `note_title` (or the command's `title`)
when a note with that title already exists; otherwise creates it with `template`
as its starting body.

| Field | Required | What it does |
| --- | --- | --- |
| `note_title` | no | Title of the note to open or create. Defaults to `title`. |
| `template` | no | The starting text. Defaults to an empty note. |

**`template`** — inserts `text` at the end of the stream that is open. If no
stream is open, the app says so in one plain line and nothing changes.

| Field | Required | What it does |
| --- | --- | --- |
| `text` | yes | The text to insert. Blank lines in it become separate thoughts in the stream. |

**`url`** — opens a web address. When the Internet module is on, the page opens
in the app's Internet reader; otherwise it opens in the system browser. Only
`http://` and `https://` addresses are accepted.

| Field | Required | What it does |
| --- | --- | --- |
| `url` | yes | The address to open. |

### Placeholders

Two placeholders are filled in text fields (`note_title` and `template` for a
`note` command; `text` for a `template` command):

| Placeholder | Becomes |
| --- | --- |
| `{{date}}` | Today's local date, `YYYY-MM-DD` |
| `{{title}}` | The command's `title` |

Nothing else is interpreted. There are no expressions, loops, or scripts.

## Example

**Settings → Modules → Plugins → Create example plugin** writes
`.aswattha/plugins/reading-notes/plugin.json` — a reading note (a `note`
command), a two-line reading log (a `template` command) and a link to Project
Gutenberg (a `url` command). It is the shortest way to see the shape.

## Limits

- A plugin is data only. A plugin folder's other files are never read or run.
- A plugin's manifest is validated on every list: missing or unreadable
  `plugin.json`, invalid JSON, a non-kebab `id`, an `id` that differs from its
  folder, a missing `name` or `version`, a missing `commands` list, a duplicate
  command id, an unknown command kind, a `template` command without `text`, or a
  `url` command without an `http(s)` address all skip that plugin with one plain
  line.
- The on/off switch lives with the app's per-vault preferences
  (`aswattha.plugins.v1:<vault path>` in the app's local storage), not in the
  vault.
