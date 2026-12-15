# Open Vector Editor Desktop

An independent cross-platform desktop application with a strict TypeScript application layer around [`@teselagen/ove@0.8.42`](https://github.com/TeselaGen/tg-oss/tree/main/packages/ove).

This repository is not a source fork or vendored copy of OVE. OVE is consumed only through the pinned npm dependency and isolated behind `EditorEngine`, so its implementation can be upgraded or replaced without coupling desktop services to OVE internals.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/open-vector-editor-desktop-dark.png">
  <img alt="Open Vector Editor Desktop showing the circular and sequence maps" src="docs/open-vector-editor-desktop.png">
</picture>

## Releases

Installers are available from [GitHub Releases](https://github.com/zhaoshuoxp/OpenVectorEditor/releases):

| Platform | File |
| --- | --- |
| macOS Apple Silicon | `OpenVectorEditor-<version>-mac-arm64.dmg` |
| macOS Intel | `OpenVectorEditor-<version>-mac-x64.dmg` |
| Windows x64 | `OpenVectorEditor-<version>-win-x64.exe` (installer) |
| **Linux** | |
| AppImage x64 | `OpenVectorEditor-<version>-linux-x64.AppImage` |
| AppImage arm64 | `OpenVectorEditor-<version>-linux-arm64.AppImage` |
| .deb x64 | `OpenVectorEditor-<version>-linux-x64.deb` |
| .deb arm64 | `OpenVectorEditor-<version>-linux-arm64.deb` |

Each file name states its platform, architecture and format. The `latest.yml`, `latest-linux.yml` (x64 AppImage) and `latest-linux-arm64.yml` (arm64 AppImage) assets are update metadata read by the application itself. The Windows installer and the AppImages update in place; macOS users update by downloading the new DMG, and .deb users by installing the new .deb.

### Linux

- **AppImage** runs on most x64 and arm64 distributions without installation: make it executable (`chmod +x OpenVectorEditor-*.AppImage`) and run it. AppImages need FUSE 2. On distributions that only ship FUSE 3 (for example Ubuntu 22.04 and later, Debian 12 and later), install `libfuse2` (`libfuse2t64` on Ubuntu 24.04 and later), or start it with `--appimage-extract-and-run`.
- **.deb** is for Debian-based distributions such as Debian, Ubuntu, UnionTech UOS and Galaxy Kylin (银河麒麟): `sudo apt install ./OpenVectorEditor-<version>-linux-<arch>.deb`. It installs to `/opt/OpenVectorEditor` with a desktop entry and does not update itself.
- The app needs glibc 2.25 or newer. The bundled MAFFT, MUSCLE, Clustal Omega and Primer3 are statically linked and do not depend on the system's libraries.
- Not supported yet: LoongArch (龙芯) machines, and older NeoKylin (中标麒麟) releases built on CentOS 7, whose glibc 2.17 is too old for Electron.

The Release workflow can be run manually to produce downloadable Actions artifacts without publishing. Pushing a version tag matching `package.json` (for example, `v2.3.0`) builds every platform and publishes one GitHub Release with these files and a download table followed by that version's CHANGELOG entry.

To release without building twice, run the Release workflow manually on a branch, merge that exact commit into `main` once it passes, then start the **Publish release from a run** workflow with that run's ID (the number at the end of its URL). It checks the run succeeded and its commit is on `main`, verifies every package against its update metadata, tags that commit `v<version>` and publishes the run's files and release notes. Tick *replace* to overwrite an existing release and tag of the same version. A tag created this way does not start another build.

### Opening an unsigned macOS build

Release artifacts are unsigned unless the repository's Apple signing secrets are configured. If macOS blocks the application after you have downloaded it from this repository's GitHub Releases page and verified its SHA-256 digest (shown next to each file on the release page), move the application to `/Applications`, then remove its quarantine attribute:

```sh
xattr -dr com.apple.quarantine "/Applications/OpenVectorEditor.app"
```

Only run this command for an application whose source you trust. It recursively removes the Gatekeeper quarantine attribute from that application bundle.

## Architecture

- Electron 43 main process: windows, native menus, file associations, atomic save, updates and named IPC.
- Sandboxed preload: the renderer receives only the typed `DesktopApi`; arbitrary IPC channels are not exposed.
- React 18 renderer: desktop state, compatibility theme and local analysis panels.
- `EditorEngine`: the only application boundary allowed to read or update OVE editor state. `TeselagenOveAdapter` is the current implementation.
- Local tools: Primer3 2.6.1, multiple and pairwise alignment with BioMSA, MAFFT, MUSCLE or Clustal Omega, version checkpoints and auto annotation.

Internal sequence coordinates are 0-based inclusive. Displayed vector and Primer Design coordinates are converted explicitly at the UI boundary.

## Requirements

- Node.js 22.12 or later (required by Electron 43 tooling)
- npm 10 or later recommended
- Platform packaging toolchains when building installers

OVE 0.8.42 declares historical peer ranges for several Blueprint-era dependencies. `.npmrc` enables legacy peer resolution so the React 18 version declared and tested by OVE itself remains pinned reproducibly.

## Development

```sh
npm ci
npm run dev
```

Useful checks:

```sh
npm run typecheck
npm test
npm run audit:ci
npm run validate-primer3
npm run build
npm run test:e2e
```

Linux E2E requires an X server; CI uses `xvfb-run`.

## Packaging

```sh
npm run package:win
npm run package:mac
npm run package:linux
```

Outputs are written to `release/`. Targets are a Windows x64 NSIS installer, macOS DMGs for x64 and arm64, and a Linux AppImage and .deb for x64 and arm64. `npm run package:linux` builds both Linux architectures; pass one to build only it (`npm run package:linux -- arm64`). Each architecture needs its aligners staged first (see below), and the AppImage tools electron-builder downloads need Linux or an Intel Mac (Rosetta on Apple Silicon).

For signed CI releases, configure `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLEID`, `APPLEIDPASS`, and `APPLETEAMID` as GitHub Actions secrets for macOS, and `WIN_CSC_LINK` plus `WIN_CSC_KEY_PASSWORD` for Windows. Without those secrets the workflow still produces unsigned packages. Auto-update metadata is generated by `electron-builder`, while the final GitHub Release is assembled by the GitHub CLI after all platform jobs succeed.

## Primer3

Primer3 2.6.1 binaries and thermodynamic configuration are under `bin/primer3/<platform>-<arch>`. `bin/primer3/SHA256SUMS` is enforced by the validation script. The GPLv2 license is copied beside every binary, and the corresponding 2.6.1 source is retained in `primer3-2.6.1/`. Build downloads and staging files are temporary `.cache/` content and are never committed.

To rebuild the current platform binary from that release source:

```sh
npm run prepare-primer3:source
```

The Linux binaries are static programs, so they work regardless of the distribution's glibc. Rebuild both from any host with [Zig](https://ziglang.org) installed; the script also updates `SHA256SUMS`, and the output is byte-for-byte reproducible:

```sh
bash scripts/build-primer3-linux.sh
```

## Alignment programs

Besides the built-in BioMSA, release packages include MAFFT 7.526, MUSCLE 5.3 and Clustal Omega 1.2.4 under `bin/aligners/<platform>-<arch>/`. They are not committed: packaging fetches MAFFT (and MUSCLE on x64 Linux) from the official releases, pinned by SHA-256, and compiles Clustal Omega, MUSCLE on macOS and Windows, and MAFFT and MUSCLE on arm64 Linux (which have no official binaries) from pinned source releases. All Linux aligners are statically linked; the release workflow checks this and the CPU type of every program. The macOS and Windows MUSCLE builds are single-threaded because no OpenMP runtime can be linked into them statically. A build without them still runs and shows those methods as not included.

```sh
npm run prepare-aligners -- darwin-arm64   # or darwin-x64, linux-x64, linux-arm64, win32-x64
npm run build-aligners -- darwin-arm64     # needs a C/C++ toolchain, perl and automake; MSYS2 MINGW64 on Windows; linux-arm64 builds on an arm64 Linux host
npm run validate-aligners
```

Set `OVE_ALIGNERS_DIR` to point a development build at another aligner folder.

## Compatibility acceptance

The E2E suite verifies native/editor menus, fixed toolbar order, tools and preference persistence. The legacy baseline contract is in `test/baseline/manifest.json`.

Approved platform screenshots live under `test/e2e/__screenshots__/<platform>/`. Run visual checks with `OVE_VISUAL_BASELINE=1`; screenshots use a maximum changed-pixel ratio of 0.005, with caret/toast instability masked. Golden images must be captured and reviewed separately on Windows, macOS and Linux before enabling that flag in release CI.

The production editor core is the pinned `@teselagen/ove@0.8.42` package.
