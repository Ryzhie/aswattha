# Packaging

Aswattha ships as a portable AppImage (x86_64) and an Arch Linux source
package.

## AppImage

The published release asset is built by `.github/workflows/release.yml` on
ubuntu-22.04 (glibc 2.35 baseline, WebKitGTK 4.1 2.50.4 and GTK 3 bundled).
For local builds, `build-in-debian.sh` builds the same app inside a Debian 12
container (glibc 2.36 baseline, WebKitGTK 4.1 2.50.6 and GTK 3 bundled)
because Tauri's AppImage bundler does not produce an AppImage when run on Arch
— linuxdeploy fails and leaves only the AppDir.

```sh
packaging/scripts/build-in-debian.sh [git-ref] [output-dir]
# -> release-out/aswattha-<version>-x86_64.AppImage (+ .sha256)
```

The build uses Node 22, pnpm 12.25.1, stable Rust and
`@tauri-apps/cli@2.12.6`; it archives the git ref so no local build artifacts
leak in. `bundleMediaFramework` is false (no audio/video embedding in slice 1).

Both bundles were verified on Arch Linux (Mesa 26.3.1) using the bundled
WebKit with no environment workarounds: the Debian 12 build rendered WebGL 2.0
at 60 fps with 5,000 additive sprites under Wayland and XWayland; the
ubuntu-22.04 release build rendered at 59.4 fps under headless weston.

## Arch (PKGBUILD)

`packaging/arch/PKGBUILD` builds from the release tag
(`git+https://github.com/Ryzhie/aswattha.git#tag=v$pkgver`):

```sh
git clone https://github.com/Ryzhie/aswattha.git
cd aswattha/packaging/arch
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper \
GIT_CONFIG_VALUE_0='!/usr/bin/gh auth git-credential' \
makepkg -si
```

`makepkg` runs git with `GIT_CONFIG_GLOBAL=/dev/null`, so it cannot see the
`gh auth git-credential` helper configured in `~/.gitconfig`. While the
repository is private, pass that helper through `GIT_CONFIG_*` environment
variables as above (after `gh auth login` once). Once the repository is
public, plain `makepkg -si` works.

With an AUR helper from a checkout:

```sh
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper \
GIT_CONFIG_VALUE_0='!/usr/bin/gh auth git-credential' \
yay -Bi packaging/arch
```

Runtime deps come from the binary's DT_NEEDED: `webkit2gtk-4.1`, `gtk3`,
`libsoup3`, `glib2`, `cairo`, `pango`, `gdk-pixbuf2`, plus
`hicolor-icon-theme` and `desktop-file-utils`. Installs
`/usr/bin/aswattha-desktop`, the `.desktop` entry and hicolor icons.

## Release

`.github/workflows/release.yml` builds the AppImage on every `v*` tag push on
ubuntu-22.04 and attaches it to the GitHub release.

To cut a release from a local checkout of `main` (bumps versions, builds in
Docker, tags, publishes, installs to `~/Applications/Aswattha.AppImage`):

```sh
packaging/scripts/release.sh 0.1.1 path/to/notes.md
```

On pzyche, AppImageLauncher moves any AppImage executed from outside
`~/Applications/appimage`, so `~/Applications/Aswattha.AppImage` is a symlink
to the real file in that folder; keep it that way when installing a new build.
