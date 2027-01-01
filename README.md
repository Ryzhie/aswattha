# Aswattha

<p align="center">
  <img src="docs/assets/aswattha-poster.png" alt="Aswattha poster — an etched asvattha tree with its branches above and roots in foliage below, lettered ASWATTHA, ROOTS ABOVE · BRANCHES BELOW, A sacred tool for thinking" width="720">
</p>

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
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper \
GIT_CONFIG_VALUE_0='!/usr/bin/gh auth git-credential' \
makepkg -si
```

`makepkg` ignores your git credential configuration. While this repository is
private, pass the GitHub CLI credential helper in the environment (after
`gh auth login` once); once the repository is public, plain `makepkg -si`
works.

With an AUR helper from a checkout of this repository:

```sh
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper \
GIT_CONFIG_VALUE_0='!/usr/bin/gh auth git-credential' \
yay -Bi packaging/arch
```

Launch **Aswattha** from your app launcher, or run `aswattha-desktop`.

### AppImage (x86_64 Linux)

The AppImage is built by the Release workflow on Ubuntu 22.04 (glibc 2.35
baseline) from each release tag and attaches to each
[release](https://github.com/Ryzhie/aswattha/releases). It bundles WebKitGTK
4.1 (2.50.4) and GTK 3 from Ubuntu 22.04; WebGL 2.0 was verified at 59.4 fps
with this bundle on Arch Linux (Mesa 26.3.1).

```sh
mkdir -p ~/Applications
curl -L -o ~/Applications/Aswattha.AppImage \
  https://github.com/Ryzhie/aswattha/releases/download/v0.1.0/aswattha-0.1.0-x86_64.AppImage
chmod +x ~/Applications/Aswattha.AppImage
~/Applications/Aswattha.AppImage
```

Needs FUSE (or run with `--appimage-extract-and-run`). A desktop entry for the
app launcher:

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
