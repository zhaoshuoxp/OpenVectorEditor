#!/usr/bin/env bash
# Rebuilds the Linux Primer3 binaries (bin/primer3/linux-x64 and linux-arm64) from the retained
# primer3-2.6.1/ source as fully static musl programs, and updates bin/primer3/SHA256SUMS.
#
#   scripts/build-primer3-linux.sh
#
# Static linking keeps Primer3 independent of the system glibc, so primer design works on every
# distribution the app runs on (including older UnionTech UOS and Kylin releases), not only on
# ones at least as new as the build machine. Cross-compiles from any host with Zig
# (https://ziglang.org) and make; the output is verified by test/unit/primer3.test.ts on x64 and
# arm64 Linux in the release workflow.
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source_dir="${project_root}/primer3-2.6.1"
work="${project_root}/.cache/primer3/linux-static"
command -v zig >/dev/null || { echo "Zig is required (https://ziglang.org/download/)." >&2; exit 1; }

for pair in x64:x86_64 arm64:aarch64; do
  arch="${pair%%:*}"
  triple="${pair#*:}-linux-musl"
  build="${work}/${arch}"
  rm -rf "$build"
  mkdir -p "$work"
  cp -R "$source_dir" "$build"
  make -C "${build}/src" -j"$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)" primer3_core \
    CC="zig cc -target ${triple}" CXX="zig c++ -target ${triple}" AR="zig ar" RANLIB="zig ranlib" \
    CC_OPTS="-Wall" O_OPTS="-O2" LDFLAGS="-static -s"
  install -m 755 "${build}/src/primer3_core" "${project_root}/bin/primer3/linux-${arch}/primer3_core"
  echo "Built static Primer3 for linux-${arch}"
done

# Refresh the two Linux lines of SHA256SUMS and keep the others.
sums="${project_root}/bin/primer3/SHA256SUMS"
{
  grep -v ' linux-' "$sums" || true
  for arch in x64 arm64; do
    file="${project_root}/bin/primer3/linux-${arch}/primer3_core"
    if command -v sha256sum >/dev/null; then hash="$(sha256sum "$file" | cut -d' ' -f1)"
    else hash="$(shasum -a 256 "$file" | cut -d' ' -f1)"; fi
    echo "${hash}  linux-${arch}/primer3_core"
  done
} | sort -k2 > "${sums}.new"
mv "${sums}.new" "$sums"
node "${project_root}/scripts/validate-primer3-resources.js" linux-x64 linux-arm64
