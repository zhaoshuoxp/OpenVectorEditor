#!/usr/bin/env bash
# Builds Clustal Omega 1.2.4 (with argtable2 linked in statically) into
# bin/aligners/<target>/clustalo/.
#
#   scripts/build-clustalo.sh [darwin-arm64|darwin-x64|linux-x64|win32-x64]
#
# Clustal Omega publishes no maintained binaries, so it is compiled from the pinned source
# releases below. Needs a C/C++ toolchain, make and automake (only for its up-to-date
# config.guess/config.sub). On Windows run it from an MSYS2 MINGW64 shell.
set -euo pipefail

CLUSTALO_VERSION="1.2.4"
CLUSTALO_URL="https://github.com/GSLBiotech/clustal-omega/archive/refs/tags/${CLUSTALO_VERSION}.tar.gz"
CLUSTALO_SHA256="7f61b607d1f69e2f26372ddd80d3ffdcd2b2dd961af22887f6eb60412b7ec776"
ARGTABLE_URL="https://prdownloads.sourceforge.net/argtable/argtable2-13.tar.gz"
ARGTABLE_SHA256="8f77e8a7ced5301af6e22f47302fdbc3b1ff41f2b83c43c77ae5ca041771ddbf"

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

detect_target() {
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) echo darwin-arm64 ;;
    Darwin-x86_64) echo darwin-x64 ;;
    Linux-x86_64) echo linux-x64 ;;
    MINGW64*|MSYS*) echo win32-x64 ;;
    *) echo "Unsupported build host $(uname -s)-$(uname -m)" >&2; exit 1 ;;
  esac
}

target="${1:-$(detect_target)}"
cache="${project_root}/.cache/aligners"
work="${cache}/clustalo-build-${target}"
prefix="${work}/prefix"
output="${project_root}/bin/aligners/${target}/clustalo"
jobs="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)"

host_flags=()
exe=""
cflags="-O2"
ldflags=""
case "$target" in
  darwin-arm64|darwin-x64)
    arch="arm64"; triple="aarch64-apple-darwin"
    if [ "$target" = darwin-x64 ]; then arch="x86_64"; triple="x86_64-apple-darwin"; fi
    export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-11.0}"
    export CC="clang -arch ${arch}" CXX="clang++ -arch ${arch}"
    host_flags=(--host="${triple}")
    ;;
  linux-x64)
    # Fully static so the binary runs on any x86-64 Linux the AppImage supports.
    ldflags="-static"
    ;;
  win32-x64)
    exe=".exe"
    ldflags="-static"
    ;;
  *) echo "Unsupported target ${target}" >&2; exit 1 ;;
esac

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

fetch() {
  local url="$1" expected="$2" file="$3"
  if [ ! -f "$file" ] || [ "$(sha256_of "$file")" != "$expected" ]; then
    echo "Downloading ${url}"
    curl -fsSL --retry 3 -o "${file}.part" "$url"
    mv "${file}.part" "$file"
  fi
  local actual
  actual="$(sha256_of "$file")"
  if [ "$actual" != "$expected" ]; then
    rm -f "$file"
    echo "Checksum mismatch for ${url}: expected ${expected}, got ${actual}" >&2
    exit 1
  fi
}

# Both packages ship autotools helpers that predate arm64 macOS; swap in current ones.
refresh_config_scripts() {
  local libdir
  libdir="$(automake --print-libdir)"
  find "$1" -name config.guess -exec cp "${libdir}/config.guess" {} \;
  find "$1" -name config.sub -exec cp "${libdir}/config.sub" {} \;
}

mkdir -p "$cache"
fetch "$ARGTABLE_URL" "$ARGTABLE_SHA256" "${cache}/argtable2-13.tar.gz"
fetch "$CLUSTALO_URL" "$CLUSTALO_SHA256" "${cache}/clustal-omega-${CLUSTALO_VERSION}.tar.gz"

rm -rf "$work"
mkdir -p "$work/src" "$prefix"
tar -xzf "${cache}/argtable2-13.tar.gz" -C "$work/src"
tar -xzf "${cache}/clustal-omega-${CLUSTALO_VERSION}.tar.gz" -C "$work/src"
argtable_src="${work}/src/argtable2-13"
clustalo_src="${work}/src/clustal-omega-${CLUSTALO_VERSION}"
refresh_config_scripts "$argtable_src"
refresh_config_scripts "$clustalo_src"

(
  cd "$argtable_src"
  # argtable2 (2011) predates C99's ban on implicit declarations that current compilers enforce.
  CFLAGS="$cflags -std=gnu89 -include ctype.h -Wno-error=implicit-function-declaration" ./configure --prefix="$prefix" --disable-shared --enable-static ${host_flags[@]+"${host_flags[@]}"}
  make -C src -j"$jobs"
  make -C src install
)

(
  cd "$clustalo_src"
  # OpenMP is left out so the binary needs no extra runtime library.
  CFLAGS="$cflags" CXXFLAGS="$cflags" CPPFLAGS="-I${prefix}/include" LDFLAGS="-L${prefix}/lib ${ldflags}" \
    ./configure --prefix="$prefix" --disable-openmp --disable-shared --enable-static ${host_flags[@]+"${host_flags[@]}"}
  make -j"$jobs"
  make install
)

rm -rf "$output"
mkdir -p "$output"
cp "${prefix}/bin/clustalo${exe}" "${output}/clustalo${exe}"
chmod 755 "${output}/clustalo${exe}"
strip "${output}/clustalo${exe}" 2>/dev/null || true
cp "${clustalo_src}/COPYING" "${output}/COPYING"
cp "${argtable_src}/COPYING" "${output}/COPYING.argtable2"
{
  echo "Clustal Omega ${CLUSTALO_VERSION}, built from ${CLUSTALO_URL}"
  echo "argtable2 13, built from ${ARGTABLE_URL}"
  echo "Corresponding source: the archives above, unmodified except for refreshed config.guess/config.sub."
} > "${output}/SOURCE.txt"

echo "Built Clustal Omega ${CLUSTALO_VERSION} for ${target} into ${output}"
