# Third-party notices

## Open Vector Editor

[`@teselagen/ove@0.8.42`](https://github.com/TeselaGen/tg-oss/tree/main/packages/ove) and its npm dependencies are distributed under their respective package licenses. OVE source is not copied into this repository; the npm lockfile pins the exact dependency graph used for builds.

## Primer3 2.6.1

Primer3 is licensed under GPLv2. The complete license is included at `primer3-2.6.1/LICENSE` and beside each packaged binary under `bin/primer3/`. Corresponding source for the shipped version is provided in `primer3-2.6.1/`. The Linux binaries are built unmodified from that source by `scripts/build-primer3-linux.sh` as static programs linked with the musl C library (MIT license) and LLVM libc++ (Apache-2.0 with LLVM exception) that Zig provides.

## BioMSA 0.2.4

BioMSA is distributed under the MIT license. It runs locally in a Node Worker; no sequence is sent to a remote service.

## Multiple sequence aligners

Release packages bundle three command-line aligners next to the built-in BioMSA. They run as local child processes; no sequence leaves the computer. None of them is committed to this repository: `scripts/prepare-aligners.js` and `scripts/build-aligners.sh` fetch pinned, checksum-verified upstream releases while packaging, and each tool's license is installed beside its binary under `resources/bin/aligners/<platform>-<arch>/`.

- **MAFFT 7.526** (Kazutaka Katoh), BSD-style license. Taken unmodified from the official packages at https://mafft.cbrc.jp/alignment/software/, keeping only the helper programs used by the offered strategies. Those packages are x86-64 only on Linux, so the arm64 Linux build compiles the same helpers and driver script, statically linked and without source changes, from the author's v7.526 source at https://gitlab.com/sysimm/mafft/-/archive/v7.526/mafft-v7.526.tar.gz (the `core/` directory, BSD license). The Windows package includes the MSYS2 runtime and tools (bash, coreutils and others) that MAFFT's own Windows distribution ships; their licenses and sources are available from https://www.msys2.org/.
- **MUSCLE 5.3** (Robert C. Edgar), GPL-3.0. x64 Linux uses the official static binary from https://github.com/rcedgar/muscle/releases/tag/v5.3; arm64 Linux, which has no official binary, is compiled with one change (`myutils.h` also tests GCC's `__aarch64__` macro next to Apple's `__arm64__`, so the program detects that it is 64-bit) and linked statically with GCC's OpenMP runtime (GPL with the GCC Runtime Library Exception); macOS and Windows builds are compiled single-threaded from https://github.com/rcedgar/muscle/archive/refs/tags/v5.3.tar.gz, which is the corresponding source for all of them. The Windows build changes two portability details while compiling with MinGW-w64: Windows-only code paths are selected by `_WIN32` instead of `_MSC_VER`, and the MSVC `fseeko` shim is renamed so it does not clash with MinGW's own; `scripts/build-aligners.sh` applies these edits and records them in the bundled `SOURCE.txt`.
- **Clustal Omega 1.2.4** (Sievers et al.), GPL-2.0, statically linked with **argtable2 13** (LGPL-2.0). Built from https://github.com/GSLBiotech/clustal-omega/archive/refs/tags/1.2.4.tar.gz and https://prdownloads.sourceforge.net/argtable/argtable2-13.tar.gz. The only changes are refreshed `config.guess`/`config.sub` files and one renamed constant in argtable2 (`EOVERFLOW` to `ARG_EOVERFLOW` in `src/arg_int.c`, which clashes with MinGW); `SOURCE.txt` beside the binary records this.
