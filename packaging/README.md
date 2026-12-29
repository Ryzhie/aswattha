# Packaging

Aswattha ships as a portable AppImage (x86_64) and an Arch Linux source
package.

## AppImage

Built inside a Debian 12 container (glibc 2.36 baseline) because Tauri's
AppImage bundler does not produce an AppImage when run on Arch — linuxdeploy
fails and leaves only the AppDir.

```sh
packaging/scripts/build-in-debian.sh [git-ref] [output-dir]
# -> release-out/aswattha-<version>-x86_64.AppImage (+ .sha256)
```

The build uses Node 22, pnpm 12.25.1, stable Rust and
`@tauri-apps/cli@2.12.6`; it archives the git ref so no local build artifacts
leak in. `bundleMediaFramework` is false (no audio/video embedding in slice 1).

The AppImage bundles WebKitGTK 4.1 (2.50.6) and GTK 3. Verified on Arch Linux
(Mesa 26.3.1): WebGL 2.0 at 60 fps with 5,000 additive sprites under Wayland
and XWayland, using the bundled WebKit with no environment workarounds.

## Arch (PKGBUILD)

`packaging/arch/PKGBUILD` builds from the release tag
(`git+https://github.com/Ryzhie/aswattha.git#tag=v$pkgver`):

```sh
git clone https://github.com/Ryzhie/aswattha.git
cd aswattha/packaging/arch
makepkg -si
```

or `yay -Bi packaging/arch` from a checkout. Runtime deps come from the
binary's DT_NEEDED: `webkit2gtk-4.1`, `gtk3`, `libsoup3`, `glib2`, `cairo`,
`pango`, `gdk-pixbuf2`, plus `hicolor-icon-theme` and `desktop-file-utils`.
Installs `/usr/bin/aswattha-desktop`, the `.desktop` entry and hicolor icons.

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
