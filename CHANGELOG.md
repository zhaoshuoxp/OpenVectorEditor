# Changelog

## 2.3.0

- Alignments can now use MAFFT 7.526, MUSCLE 5.3 or Clustal Omega 1.2.4 besides the built-in BioMSA. The Alignment panel gains a Method choice, MAFFT strategies (auto, FFT-NS-2, FFT-NS-i, L-INS-i, G-INS-i, E-INS-i) and Clustal Omega refinement iterations; the alignment tab names the method used. The aligners run locally and are fetched from checksum-pinned upstream releases while packaging, so they are not stored in the repository. Clustal Omega, and MUSCLE on macOS and Windows, are compiled from source because no self-contained binaries exist.
- On macOS the system menu bar now only holds the OVE and Window menus, so File, Edit, View, Tools and Help are no longer listed twice. Their shortcuts (New Window, Open, Close, Cut, Copy, Paste) keep working, and Appearance moved to the OVE menu.
- The Export and Import toolbar icons are swapped so Export shows an arrow leaving the tray and Import one entering it.
- Restyled the interface after classic desktop sequence editors such as SnapGene: grey gradient window chrome, colour-coded toolbar icons with captions (Save, Enzymes, Features, Align, Primers, ...), view tabs along the bottom of each pane, square-cornered menus with light-blue highlights, pale-yellow tooltips, gridded data tables and dialog-style tool panels, in both light and dark themes.
- Map labels now use a proportional sans-serif font, and restriction enzyme names are drawn in plain dark text instead of salmon italics.
- Fixed opening SnapGene (`.dna`, `.prot`) and ABI chromatogram (`.ab1`) files, which always failed with "No sequence could be parsed" when opened from File > Open, by double-clicking or by dropping a file on the Dock icon.
- FASTA and GenBank files saved with classic Mac (CR) line endings or a UTF-8 byte-order mark now open correctly instead of producing an empty sequence.
- A failed update check no longer fills the left pane with the raw HTTP error and stack trace (seen on macOS 2.2.0 at every launch). Failed checks are only logged, and a failed download shows a one-line notice pointing to the Releases page.
- The bundled Clustal Omega and MUSCLE builds are statically linked on Windows and Linux, so they do not depend on compiler runtime libraries that are missing on users' machines.
- Fixed alignments doing nothing visible: the finished alignment now opens as its own closable editor tab, labelled with its alignment type.
- Saving, restoring a revision or auto-annotating no longer resets the editor tabs, so open alignment results stay open.
- On Windows and Linux the native menu bar is no longer drawn inside the window above the editor's own File/Edit/View menu. Its keyboard shortcuts keep working, and the editor's File menu gains New Window and Open… entries.
- Simplified releases to one file per platform and format: a DMG each for Apple Silicon and Intel Macs, a Windows x64 installer, and for Linux an AppImage and a .deb package for both x64 and arm64. Every file name states its platform, architecture and format (for example `OpenVectorEditor-2.3.0-linux-arm64.deb`). The portable Windows executable, macOS updater ZIPs, blockmaps and `SHA256SUMS.txt` are no longer published; GitHub shows each file's SHA-256 digest on the release page.
- macOS no longer checks for automatic updates, because the unsigned DMG builds cannot install them; download the new DMG from the release page instead. The Windows installer and the Linux AppImage (x64 and arm64, each from its own `latest-linux*.yml`) keep updating in place; .deb installs do not update themselves, so install the new .deb to upgrade.
- The Linux arm64 AppImage and .deb include MAFFT, MUSCLE and Clustal Omega like the other platforms. Its MAFFT and MUSCLE are compiled from source because their authors publish x86-64 Linux binaries only, and like every bundled Linux aligner they are linked statically. The Linux section of the README covers AppImage FUSE requirements and which systems are not supported yet (LoongArch, and NeoKylin releases based on CentOS 7).
- The bundled Linux Primer3 binaries are now statically linked (musl), so primer design no longer needs glibc 2.29 (x64) or 2.34 (arm64) and works on older distributions such as UnionTech UOS 20 and Galaxy Kylin V10.

## 2.2.0

- Redesigned the interface styling with a shared light/dark token palette while keeping the existing layout: neutral toolbar and menu chrome, rounded menus, tooltips, dialogs, inputs and data tables, and refreshed tool panels.
- Added a theme preference (System, Light, Dark) that follows the operating system by default, available from the switch at the top right and from View > Appearance in the native menu. Changes apply to every open window, native dialogs and menus.
- Windows open with a theme-matched background to avoid a white flash in dark mode.
- Stored preferences are now validated on load; legacy `isDarkMode` settings migrate once, and the duplicate localStorage copy is no longer written.
- Update notifications show download progress and highlight errors.
- Circular map labels now default to 125% (View > Labels > Circular Label Size); a size you already chose is kept.
- `npm test` no longer deletes the renderer build, so `electron .` keeps working after running the tests.
- Upgraded Electron to 43.7.9 for the sandboxed preload code cache advisory (GHSA-qmv3-fv6v-rmhq), and updated locked dependencies to clear the critical `shell-quote` advisory (GHSA-pqg4-j6r4-53mv).

## 2.1.3

- Fixed repository resolution when publishing the assembled GitHub Release.
- Avoided duplicate cross-architecture Linux packages in matrix release jobs.
- Made Windows installer and portable artifact names URL-safe and deterministic.

## 2.1.2

- Fixed unsigned macOS packaging when signing secrets are not configured.

## 2.1.1

- Added the application screenshot and downloadable release information to the README.
- Added automated Windows, macOS Intel/Apple Silicon and Linux x64/arm64 release packaging.
- Fixed Electron E2E toolbar selectors for OVE's accessible anchor buttons.

## 2.1.0

- Re-established the project as an independent TypeScript desktop application.
- Removed legacy Electron 22 JavaScript, old CI configuration, build caches, duplicate fixtures and historical archives.
- Kept OVE exclusively as the pinned `@teselagen/ove@0.8.42` npm dependency behind `EditorEngine`.
- Added Electron 43, React, strict TypeScript, named IPC, sandboxed preload and cross-platform packaging.
- Added local Primer3, BioMSA alignment, version history, automatic annotation and compatibility tooling.
- Added unit, Electron E2E, visual regression, performance and three-platform CI suites.
- Fixed packaged renderer asset paths and sandbox preload loading on macOS.

## 2.0.2

- Fixed the sandboxed preload bundle so it has no unsupported runtime dependencies.
- Added build-time validation for preload isolation and packaged renderer assets.

## 2.0.1

- Fixed blank packaged windows caused by absolute Vite asset paths under `file://`.
