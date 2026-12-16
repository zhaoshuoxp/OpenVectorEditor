# Changelog

## 2.4.2

- Version History rejects malformed checkpoints and keeps valid versions available during index recovery.
- File dialogs remember the most recent folder when multiple windows save at the same time.
- Updated Electron to 43.9.2 to block compromised eMudhra intermediate certificates (GHSA-jr5w-w6x2-84p9).
- Large DNA files open faster and use less memory. The sequence view loads rows and annotations as you scroll.
- Cut sites and ORFs run in the background when needed. Reopening the cut site track reuses completed results for the current sequence and enzyme library.
- Cut site filters skip unnecessary work. Dense tracks load visible sites on demand and retain the full counts and positions for inspection.

## 2.4.1

- Import asks what to do with unsaved changes before replacing the document. Closing a new Clone Wizard result also prompts you to save it.
- Saves in one window finish in order. Two windows can no longer claim the same Save As destination while a write is in progress. Importing during a save keeps the new document separate from the old file.
- If you edit while saving from the close prompt, the window stays open with the new changes. A failed file replacement leaves the original intact.
- Version History recovers checkpoints when the index is missing or damaged. A pending restore stops if you close the panel, edit the document or switch files.
- FASTA files keep their topology and headers across repeated saves. Annotations omitted from FASTA still count as unsaved changes.
- Save As checks that the file extension matches the sequence type. Opening an empty JSON list now reports a file error.
- Auto Annotate, Primer Design and Clone Wizard clear outdated results when their inputs change. Alignment shows protein lengths in amino acids.

## 2.4.0

- New: Tools > Clone Wizard builds a clone from the open vector in four steps — choose the cut sites, paste the insert, pick the primers, make the plasmid.
- The wizard digests the open sequence with all 267 enzymes and lists every cutter with its recognition site, its positions and the end it leaves. Single digests (one enzyme) and double digests (two) are both supported; Type IIS enzymes are listed but cannot be chosen, since they cut away from their site.
- It points out where the cloning sites sit. An annotated polylinker is used when the vector has one — a feature or part named MCS, polylinker or multiple cloning site — and otherwise the densest run of unique sites is reported as what it is. Sites in that region are marked in the table and offered first in both pickers, and a checkbox hides everything else.
- An enzyme can be found by any name it goes by: a search for PaeR7I finds the XhoI row. Where several enzymes cut in the same place, the name a protocol would use is the one shown.
- The insert can be pasted in any form: plain bases, a FASTA record, a GenBank or EMBL file, or a numbered block copied from a web page. Numbers, spaces and line breaks are dropped, U is read as T, and the wizard says what it read and what it removed. A pasted protein is refused instead of being read as damaged DNA.
- Primers are optional and come in two kinds. Gibson assembly primers carry the vector ends as overlaps; T4 ligation primers carry the chosen sites, with protective bases if you want them. The annealing region is chosen by Primer3 or by melting temperature, and the table gives each primer's Tm, GC content and full sequence with its tail marked.
- The reading frame can be checked as the clone is built: the wizard says whether the insert reads in frame through the finished plasmid, translates it and counts any stop codons inside it.
- The finished clone opens in a window of its own with the insert and the primers annotated. Nothing is written to disk until you save it.
- A designed primer pair belongs to one insert cut with one pair of enzymes: changing the insert, the enzymes, the method or the tail settings drops the pair, so the table can never show primers that no longer fit.
- The annealing temperature and lengths are checked before Primer3 runs; an empty or impossible setting says why instead of producing a primer with nothing to anneal to.
- The wizard says so when a chosen enzyme cuts the vector more than once, when it also cuts the insert (found by digesting the insert, so a degenerate site such as AccI's GTMKAC is caught wherever it matches), when a single digest lets the insert go in either way round, and when a Gibson overlap melts too low to anneal.
- Primer3 failures are reported without the path of the executable in front of them, in the Clone Wizard and in Primer Design alike.
- The Clone Wizard has a toolbar button of its own, next to Primers, as well as its entry in the Tools menu.
- The wizard checks the insert for the cloning enzymes' own sites as soon as it is pasted, and says what that means: a site in the middle would cut the insert apart in a ligation, while one at an end usually means the fragment already carries the site and should be pasted without it. Gibson assembly, which does not digest the insert, is described separately.
- The clone no longer carries the polylinker annotation it was cloned into: the insert now sits where it was, so the annotation would label the insert as a cloning site. A polylinker the digest never touched is kept.
- The Clone step suggests enzymes for checking the finished plasmid: the cloning pair that cuts the insert back out, single enzymes whose bands tell the clone from the vector it was built from, and, when the insert could have gone in either way round, one that reads its direction. Fragment sizes are given for the clone and for the parent vector, bands too small or too close together to read off a gel are left out, and the enzymes a protocol would name are preferred over their isoschizomers.
- Notifications clear themselves sooner: 3 seconds for a confirmation, 4 for a notice, 6 for a warning and 10 for an error. Warnings and errors used to stay on screen for a full minute.
- Fixed: a change that was saved and then undone counted as saved, so the window closed without asking and the file kept the undone edit. Undo now always counts as an unsaved change, including after restoring a version.
- Fixed: on Linux, opening a sequence from the file manager failed with "Unable to Open Sequence". Files are handed over as `file://` addresses there, which the app read as a path.
- The File menu has Close Window, in the editor's own menu and in the native menu on Windows and Linux. It asks about unsaved changes like the window's close button.
- Auto Annotate and restoring a version can be undone, and Undo no longer skips the edit before them. Auto Annotate's Add refuses to write over an edit made while the panel was open instead of silently undoing it, and the three Auto Annotate tools no longer share one panel's state.
- Saving no longer turns off cut sites on sequences over 20 kb, or ORF translations on any sequence.
- Closing the Alignment panel cancels the alignment it was running. A result that arrived afterwards used to add its tab and close whichever tool was open by then.
- The Clone Wizard says so instead of handing over its result when the open sequence changed while the panel was in use.
- Save As refuses a file that another window has open, instead of leaving both windows overwriting each other's saves. On macOS and Windows a name that differs only in capitals is recognised as the same file. A file saved into a folder reached through a symbolic link is recognised as the same file when it is opened again.
- Saving keeps the file's permissions and, on macOS and Linux, its group, so a group-writable file in a shared folder stays writable for everyone after someone saves it.
- Version checkpoints are stored one file per revision. Saving a large sequence no longer freezes every window while the whole history is rewritten, and the history list no longer sends every stored sequence to show names and sizes. Histories from earlier releases are converted on first use. Quitting right after a save waits for that version to be recorded, a damaged history index is rebuilt from the revisions beside it, and a failed checkpoint no longer makes the history list fail with it.
- Primer Design works for Windows users whose account name is not spelled in plain ASCII letters; it failed with "Unable to open file" for every design. MUSCLE and Clustal Omega had the same trouble with temporary folders.
- An update that finished downloading is offered in windows opened afterwards, and after a window is reloaded.
- Opening a file while the app is still starting no longer leaves an extra empty window behind it, and a second launch restores a minimized window instead of leaving it minimized.
- Changing the theme and the axis font scale at the same time keeps both.
- Primer Design: a cleared length, Tm or GC box asks for a value instead of becoming 0; "Number to return" is checked before the design runs; a product size range is only required for a pair; and a clipboard that refuses the copy says so.
- Choosing Save in the unsaved-changes prompt explains itself when the window has stopped responding or crashed, instead of leaving the window open and closing it at some later save.
- Restoring a version or running Auto Annotate keeps the annotations you chose to show; they used to be reset as if the sequence had just been opened.
- A failure while the app starts is reported and the app quits, instead of staying behind with no window.
- The same sequence added twice to an alignment gets a track of its own rather than sharing the first one's.
- Packaged builds give the bundled Primer3 and aligners the permissions they need: installed from a .deb, they could not be run by anyone but root.

## 2.3.1

- File dialogs remember the folder you used last: File > Open, Save and Save As for a new document, Add Files in the Alignment panel and the Export commands all start there, also after restarting the app.
- Closing a window or quitting now asks whether to save a sequence with unsaved changes (Save, Don't Save, Cancel) instead of discarding it, and reloading a window asks before discarding them. On macOS the window's close button shows the unsaved dot.
- Fixed Auto Annotate: "Add" failed with "is not iterable" and added nothing. A palindromic sequence such as GAATTC is annotated once instead of once per strand.
- Save no longer overwrites a file with a format it cannot write. SnapGene (`.dna`, `.prot`), GFF, ABI traces and other read-only formats open as a copy, and Save asks for a new GenBank file next to the original; previously the original was replaced with GenBank text under its old extension.
- A file with several sequences (multi-record FASTA or GenBank) opens its first sequence as a copy and says so, so Save can no longer replace the whole file with that one record.
- Importing a file into a window (File > Import or the Import button) detaches the window from the file it was opened from. Save then asks for a new file instead of overwriting the original with the imported sequence, and the window title follows the import.
- A save that fails (read-only folder, full disk) now shows the reason instead of failing silently, and the document stays marked as unsaved. Saving annotated sequences as FASTA warns that the annotations are not stored.
- Messages from the file parser are shown when a file opens, for example when characters were removed from a sequence. Protein FASTA files (including `.faa`) open as proteins instead of being read as damaged DNA.
- Files with upper-case extensions (`.DNA`, `.AB1`, `.GB`) and `.abi` traces open correctly, and File > Open lists `.ab1`, `.abi`, `.prot` and `.faa`.
- Alignments reverse-complement reads sequenced from the opposite strand before aligning (new checkbox in the Alignment panel, on by default); such reads used to produce a meaningless alignment. Chromatogram traces are flipped with their read.
- Alignments keep IUPAC ambiguity codes, U and amino acids instead of turning every character other than A, C, G and T into N, so protein sequences added through Add Files can be aligned.
- The app starts when its installation path contains `%`, `[`, `]` or `~`; it used to stop with "IPC request came from an untrusted renderer URL".
- Links in the Help menu open in the system browser. Help > OVE Version no longer fails with "Cannot read properties of null".
- If a file given at launch cannot be opened, a blank window opens and shows the reason, instead of leaving the app running without any window.
- Opening a file by relative path while the app is already running resolves it against the folder the command was run in.
- Alignment, primer design and version history errors are shown as a sentence instead of raw validation output, and aligning from an empty document explains what is missing.
- Save As no longer writes GenBank text under a name the app cannot read back: a name typed without an extension, or with one such as `.dna` or `.txt`, gets `.gb` appended. The Save dialog also accepts `.gbk`, `.gp` and the other FASTA extensions.
- Saving as BED is an export: the annotations are written, the window keeps its own file and its unsaved state, and a notice says the sequence was not saved. Before, the window switched to the BED file, later saves wrote BED again and the window could be closed without the sequence ever being saved.
- Restarting to install an update is refused while a window has unsaved changes, because the installer starts before the windows could ask about them.
- Cancelling a primer design or an alignment says it was cancelled instead of "exited with code null" or "was stopped (SIGTERM)".
- A sequence name containing `/`, `:` or other characters that are not allowed in file names no longer produces a broken suggestion in the Save dialog.
- Version History shows protein lengths in aa.
- On macOS, Cmd+A, Cmd+Z and Shift+Cmd+Z work again in text boxes such as the Primer Design template and the annotation list. Outside a text box they are left to the sequence editor.
- A window showing the first record of a multi-record GenBank file no longer suggests that same file when saving, which would have replaced every record with one.
- The built-in aligner (BioMSA) aligns DNA and RNA containing N or other ambiguity codes such as B or R, RNA against DNA, and degenerate primers against their template, instead of failing with "All sequences must be of same type" or misplacing them; the original letters are kept in the result. A reverse-complemented RNA read stays RNA.
- An edit made immediately after saving is no longer missed by the unsaved-changes check, an edit made while the Save dialog is open is kept and still counts as unsaved, and a window that imported another sequence lets go of the file it was a copy of, so that file can be opened again.
- A DNA FASTA file with an indented header line or with inosine (I) is no longer opened as a protein.
- Cancelling an alignment with MAFFT, MUSCLE or Clustal Omega between two reads now stops it instead of starting the next read.
- A FASTA file that mixes protein and DNA or RNA sequences is still opened as proteins, but now says how many of its sequences look like DNA or RNA and why they were read as proteins.
- New windows are offset from the current one instead of covering it exactly, cancelling Save As no longer marks the document as saved, and temporary files are removed when a save fails.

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
