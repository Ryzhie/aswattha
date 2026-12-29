# Aswattha

A local-first personal thinking system, written in Rust.

Named for the ashvattha of the Bhagavad Gita — the tree rooted above, growing
downward — Aswattha treats thinking as a tree:

```mermaid
graph TD
    R["Roots — curated inputs"] --> T["Trunk — processing"]
    T --> C["Crown — leaves and fruit"]
```

- **Roots** — what you deliberately take in: sources, reading, captures.
- **Trunk** — the processing: a vault of plain Markdown notes, the knowledge
  graph that connects them, the edgeless canvas where they live, and the
  guided flows that direct work.
- **Leaves and fruit** — what you produce: versioned writing, published
  pages, everything given back out.

## First slice

- Notes as plain Markdown with a JSON sidecar per note
- Knowledge graph — links, backlinks, visual graph
- Edgeless infinite canvas
- Guided flows (ZettelFlow-style)
- Versioned writing (Variorum-style)
- Publishing to the study site
- Encrypted P2P sync layered on top of GitHub sync

Deferred but designed for: lexicon, book/video library, moodboards, essay
refinement, and further AI agent surfaces. The CLI, local HTTP API, and MCP
server crates exist from day one — agents are a first-class audience.

## Status

**W1 foundation built.** `aswattha-core` and `aswattha-cli` implement the
vault, blocks/takes/moments history, the Loro document + Markdown projector,
the SQLite FTS5 + graph index (wikilinks + typed frontmatter relations), the
view-time word diff, whole-note versions, and the `aswattha` command-line
tool, with 78 tests green. The remaining crates are stubs for
W2+ (app shell, API/MCP, canvas, sync, publish, packaging). See
[docs/architecture.md](docs/architecture.md),
[docs/decisions.md](docs/decisions.md), and [docs/vision.md](docs/vision.md).

## Install

### Arch Linux (from source)

The package builds the desktop app from the release tag and installs
`aswattha-desktop`, the `.desktop` entry, and the icons. Requires
`base-devel`; the runtime dependencies (`webkit2gtk-4.1`, `gtk3`, `libsoup3`,
`glib2`, `cairo`, `pango`, `gdk-pixbuf2`, `hicolor-icon-theme`,
`desktop-file-utils`) are pulled in by pacman.

```sh
git clone https://github.com/Ryzhie/aswattha.git
cd aswattha/packaging/arch
makepkg -si
```

From a checkout of this repository with an AUR helper:

```sh
yay -Bi packaging/arch
```

Launch **Aswattha** from your app launcher, or run `aswattha-desktop`.

### AppImage (x86_64 Linux)

The AppImage is built on Debian 12 (glibc 2.36 baseline) in CI and attaches to
each [release](https://github.com/Ryzhie/aswattha/releases). It uses the
system's WebKitGTK 4.1 and GTK 3 rather than bundling them.

```sh
mkdir -p ~/Applications
curl -L -o ~/Applications/Aswattha.AppImage \
  https://github.com/Ryzhie/aswattha/releases/download/v0.1.0/aswattha-0.1.0-x86_64.AppImage
chmod +x ~/Applications/Aswattha.AppImage
~/Applications/Aswattha.AppImage
```

On Arch: `sudo pacman -S webkit2gtk-4.1 gtk3` if they are not already
installed. A desktop entry for the app launcher:

```ini
[Desktop Entry]
Type=Application
Name=Aswattha
Comment=A local-first personal thinking system
Exec=/home/YOU/Applications/Aswattha.AppImage
Icon=aswattha
Terminal=false
Categories=Office;
```

Save it as `~/.local/share/applications/aswattha.desktop`, put the icon at
`~/.local/share/icons/hicolor/512x512/apps/aswattha.png`, then run
`update-desktop-database ~/.local/share/applications`.

### Launching

Aswattha opens on the Welcome screen where you can pick or create a vault, or
set `ASWATTHA_VAULT=/path/to/vault` before launching. Settings are stored in
`~/.config/me.ryzhe.aswattha/settings.json`.

## Build

Rust stable, edition 2021:

```sh
cargo check --workspace
cargo test --workspace
cargo run -p aswattha-cli -- --help
```

CI runs check + test on every push to `main` and every pull request.

### Quick start

```sh
aswattha init ~/notes/vault
cd ~/notes/vault
aswattha note new "My first note" --body "Hello [[Second Note]]."
aswattha note list
aswattha note show "My first note" --json
aswattha search hello
aswattha graph --json
aswattha version save "My first note" --label "draft one"
aswattha version list "My first note"
aswattha index rebuild
```

No system libraries are needed: SQLite is bundled by `rusqlite` and Loro is
pure Rust. CI runs `cargo clippy --workspace --all-targets -- -D warnings` and
`cargo test --workspace`.

## Layout

| Crate | Role |
| --- | --- |
| `aswattha-core` | Vault model: Loro note documents, blocks/takes/moments, Markdown projector, FTS5 index, graph export, diff |
| `aswattha-sync` | GitHub sync base + encrypted P2P replication above it (W6) |
| `aswattha-publish` | Publish API for the study site (W7) |
| `aswattha-api` | Local HTTP API on 127.0.0.1 (W2) |
| `aswattha-mcp` | MCP server for AI agents (W2) |
| `aswattha-cli` | Command-line interface (`aswattha`) |
| `aswattha-app` | App shell: editor, edgeless canvas, flows (W2+) |

## License

MIT — see [LICENSE](LICENSE).
