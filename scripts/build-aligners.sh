#!/usr/bin/env bash
# Builds the aligners that have no redistributable binaries, into bin/aligners/<target>/:
#
#   - Clustal Omega 1.2.4 with argtable2 13 linked in statically (every target),
#   - MUSCLE 5.3 on macOS and Windows, whose official binaries load Homebrew's gcc@11
#     libraries (macOS) or the MSVC OpenMP runtime (Windows) that users do not have, and on
#     arm64 Linux, which has no official binary. x64 Linux uses the official, statically
#     linked MUSCLE from scripts/prepare-aligners.js.
#   - MAFFT 7.526 on arm64 Linux, whose official Linux package is x86-64 only. Every other
#     target uses MAFFT's official package from scripts/prepare-aligners.js.
#
#   scripts/build-aligners.sh [darwin-arm64|darwin-x64|linux-x64|linux-arm64|win32-x64]
#
# Linux programs are linked fully statically, so they run on any distribution regardless of
# its glibc version.
#
# Sources are pinned by SHA-256. Needs a C/C++ toolchain, make, perl and automake (only for
# current config.guess/config.sub). On Windows run it from an MSYS2 MINGW64 shell.
set -euo pipefail

CLUSTALO_VERSION="1.2.4"
CLUSTALO_URL="https://github.com/GSLBiotech/clustal-omega/archive/refs/tags/${CLUSTALO_VERSION}.tar.gz"
CLUSTALO_SHA256="7f61b607d1f69e2f26372ddd80d3ffdcd2b2dd961af22887f6eb60412b7ec776"
ARGTABLE_URL="https://prdownloads.sourceforge.net/argtable/argtable2-13.tar.gz"
ARGTABLE_SHA256="8f77e8a7ced5301af6e22f47302fdbc3b1ff41f2b83c43c77ae5ca041771ddbf"
MUSCLE_VERSION="5.3"
MUSCLE_URL="https://github.com/rcedgar/muscle/archive/refs/tags/v${MUSCLE_VERSION}.tar.gz"
MUSCLE_SHA256="74b22a94e630b16015c2bd9ae83aa2be2c2048d3e41f560b2d4a954725c81968"
MAFFT_VERSION="7.526"
# The author's GitLab tag; mafft.cbrc.jp only publishes the 7.526 sources as binary packages.
MAFFT_URL="https://gitlab.com/sysimm/mafft/-/archive/v${MAFFT_VERSION}/mafft-v${MAFFT_VERSION}.tar.gz"
MAFFT_SHA256="2d81ba74ad6181df3c662b882f529734f3eb78af9b205d6840ca345612bf6410"

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

detect_target() {
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) echo darwin-arm64 ;;
    Darwin-x86_64) echo darwin-x64 ;;
    Linux-x86_64) echo linux-x64 ;;
    Linux-aarch64) echo linux-arm64 ;;
    MINGW64*|MSYS*) echo win32-x64 ;;
    *) echo "Unsupported build host $(uname -s)-$(uname -m)" >&2; exit 1 ;;
  esac
}

target="${1:-$(detect_target)}"
cache="${project_root}/.cache/aligners"
work="${cache}/source-build-${target}"
prefix="${work}/prefix"
output_root="${project_root}/bin/aligners/${target}"
jobs="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)"

host_flags=()
strip_tool="strip"
exe=""
cflags="-O2"
ldflags=""
build_muscle=true
build_mafft=false
muscle_openmp=false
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
    build_muscle=false
    ;;
  linux-arm64)
    if [ "$(uname -s)-$(uname -m)" != Linux-aarch64 ]; then
      echo "linux-arm64 aligners are built natively on an arm64 Linux host." >&2
      exit 1
    fi
    export CC="${CC:-gcc}" CXX="${CXX:-g++}"
    ldflags="-static"
    build_mafft=true
    # GCC ships a static libgomp on Linux, so MUSCLE keeps its threads like the official build.
    muscle_openmp=true
    ;;
  win32-x64)
    exe=".exe"
    ldflags="-static"
    # squid's stopwatch otherwise needs POSIX times()/sys/times.h, which MinGW lacks.
    cflags="${cflags} -DSRE_STRICT_ANSI"
    case "$(uname -s)" in
      MINGW64*|MSYS*)
        export CC="${CC:-gcc}" CXX="${CXX:-g++}"
        ;;
      *)
        # Cross-compiling from macOS or Linux with the MinGW-w64 toolchain.
        export CC="x86_64-w64-mingw32-gcc" CXX="x86_64-w64-mingw32-g++"
        host_flags=(--host=x86_64-w64-mingw32)
        strip_tool="x86_64-w64-mingw32-strip"
        ;;
    esac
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

# Both autotools packages ship helpers that predate arm64 macOS; swap in current ones.
refresh_config_scripts() {
  local libdir
  libdir="$(automake --print-libdir)"
  find "$1" -name config.guess -exec cp "${libdir}/config.guess" {} \;
  find "$1" -name config.sub -exec cp "${libdir}/config.sub" {} \;
}

build_clustalo() {
  fetch "$ARGTABLE_URL" "$ARGTABLE_SHA256" "${cache}/argtable2-13.tar.gz"
  fetch "$CLUSTALO_URL" "$CLUSTALO_SHA256" "${cache}/clustal-omega-${CLUSTALO_VERSION}.tar.gz"
  tar -xzf "${cache}/argtable2-13.tar.gz" -C "$work/src"
  tar -xzf "${cache}/clustal-omega-${CLUSTALO_VERSION}.tar.gz" -C "$work/src"
  local argtable_src="${work}/src/argtable2-13"
  local clustalo_src="${work}/src/clustal-omega-${CLUSTALO_VERSION}"
  refresh_config_scripts "$argtable_src"
  refresh_config_scripts "$clustalo_src"
  # arg_int.c names a local error code EOVERFLOW, which MinGW's errno.h already defines.
  perl -pi -e 's/\bEOVERFLOW\b/ARG_EOVERFLOW/g' "${argtable_src}/src/arg_int.c"

  (
    cd "$argtable_src"
    # argtable2 (2011) predates C99's ban on implicit declarations that current compilers enforce.
    CFLAGS="$cflags -std=gnu89 -include ctype.h -Wno-error=implicit-function-declaration" \
      ./configure --prefix="$prefix" --disable-shared --enable-static ${host_flags[@]+"${host_flags[@]}"}
    make -C src -j"$jobs"
    make -C src install
  )

  (
    cd "$clustalo_src"
    # OpenMP is left out so the binary needs no extra runtime library.
    CFLAGS="$cflags" CXXFLAGS="$cflags" CPPFLAGS="-I${prefix}/include" LDFLAGS="-L${prefix}/lib ${ldflags}" \
      ./configure --prefix="$prefix" --disable-openmp --disable-shared --enable-static ${host_flags[@]+"${host_flags[@]}"}
    # libtool drops a plain -static at link time; -all-static is its spelling for a fully
    # static program (only set for Linux and Windows, where ldflags asks for static linking).
    make -j"$jobs" LDFLAGS="-L${prefix}/lib ${ldflags:+-all-static}"
    make install LDFLAGS="-L${prefix}/lib ${ldflags:+-all-static}"
  )

  local output="${output_root}/clustalo"
  rm -rf "$output"
  mkdir -p "$output"
  cp "${prefix}/bin/clustalo${exe}" "${output}/clustalo${exe}"
  chmod 755 "${output}/clustalo${exe}"
  "$strip_tool" "${output}/clustalo${exe}" 2>/dev/null || true
  cp "${clustalo_src}/COPYING" "${output}/COPYING"
  cp "${argtable_src}/COPYING" "${output}/COPYING.argtable2"
  {
    echo "Clustal Omega ${CLUSTALO_VERSION}, built from ${CLUSTALO_URL}"
    echo "argtable2 13, built from ${ARGTABLE_URL}"
    echo "Changes: refreshed config.guess/config.sub, and EOVERFLOW renamed to ARG_EOVERFLOW in argtable2's src/arg_int.c."
  } > "${output}/SOURCE.txt"
  echo "Built Clustal Omega ${CLUSTALO_VERSION} for ${target}"
}

build_muscle() {
  fetch "$MUSCLE_URL" "$MUSCLE_SHA256" "${cache}/muscle-${MUSCLE_VERSION}.tar.gz"
  tar -xzf "${cache}/muscle-${MUSCLE_VERSION}.tar.gz" -C "$work/src"
  local muscle_src="${work}/src/muscle-${MUSCLE_VERSION}"
  local objects="${work}/muscle-obj"
  mkdir -p "$objects"
  # Normally written by gitver.bash from the git checkout; myutils.cpp includes it as a string.
  echo "\"v${MUSCLE_VERSION} (source build)\"" > "${muscle_src}/src/gitver.txt"

  local cxxflags="-O3 -DNDEBUG -Wno-unknown-pragmas -w"
  local muscle_ldflags="$ldflags"
  if [ "$target" = linux-arm64 ]; then
    # myutils.h detects 64-bit ARM by __arm64__, which only Apple's compilers define; GCC on Linux
    # defines __aarch64__. Without it MUSCLE treats itself as a 32-bit program and aborts.
    perl -pi -e 's/defined\(__arm64__\)/defined(__arm64__) || defined(__aarch64__)/' "${muscle_src}/src/myutils.h"
    grep -q '__aarch64__' "${muscle_src}/src/myutils.h"
  fi
  if [ "$target" = win32-x64 ]; then
    # Upstream builds Windows with MSVC only, and its "#ifdef _MSC_VER" branches are really
    # "on Windows" branches (windows.h, psapi, io.h), which MinGW-w64 provides as well.
    perl -pi -e 's/\b_MSC_VER\b/_WIN32/g' "${muscle_src}"/src/*.cpp "${muscle_src}"/src/*.h
    # Its 64-bit fseeko() shim for MSVC would overload MinGW's own fseeko(); keep it private.
    perl -0pi -e 's/int fseeko\(FILE \*stream, off_t offset, int whence\)/static int muscle_fseeko(FILE *stream, off_t offset, int whence)/; s/(#define ftello\(fm\))/#define fseeko muscle_fseeko\n$1/' "${muscle_src}/src/myutils.cpp"
  fi
  if [ "$muscle_openmp" = true ]; then
    cxxflags="${cxxflags} -fopenmp"
    muscle_ldflags="${muscle_ldflags} -fopenmp"
  else
    # No OpenMP runtime can be linked statically for both Mac architectures, and MSYS2 ships no
    # static libgomp, so MUSCLE runs single-threaded on macOS and Windows: the pragmas are
    # ignored and omp.h is a serial stand-in.
    mkdir -p "${work}/serial-omp"
    cat > "${work}/serial-omp/omp.h" <<'EOF'
#pragma once
typedef int omp_lock_t;
static inline int omp_get_thread_num(void) { return 0; }
static inline int omp_get_num_threads(void) { return 1; }
static inline int omp_get_max_threads(void) { return 1; }
static inline void omp_set_num_threads(int n) { (void)n; }
static inline void omp_init_lock(omp_lock_t *lock) { *lock = 0; }
static inline void omp_set_lock(omp_lock_t *lock) { (void)lock; }
static inline void omp_unset_lock(omp_lock_t *lock) { (void)lock; }
static inline void omp_destroy_lock(omp_lock_t *lock) { (void)lock; }
EOF
    cxxflags="${cxxflags} -I${work}/serial-omp"
  fi

  (
    cd "${muscle_src}/src"
    # muscle.vcxproj is upstream's list of the sources that make up the program.
    sed -n 's/.*<ClCompile Include="\([^"]*\.cpp\)".*/\1/p' muscle.vcxproj > "${work}/muscle-sources.txt"
    test -s "${work}/muscle-sources.txt"
    MUSCLE_CXXFLAGS="$cxxflags" MUSCLE_OBJECTS="$objects" xargs -P "$jobs" -n 1 sh -c \
      '$CXX $MUSCLE_CXXFLAGS -c "$1" -o "$MUSCLE_OBJECTS/$(basename "$1" .cpp).o"' compile \
      < "${work}/muscle-sources.txt"
    # shellcheck disable=SC2086
    $CXX -o "${work}/muscle${exe}" "${objects}"/*.o ${muscle_ldflags}
  )

  local output="${output_root}/muscle"
  rm -rf "$output"
  mkdir -p "$output"
  cp "${work}/muscle${exe}" "${output}/muscle${exe}"
  chmod 755 "${output}/muscle${exe}"
  "$strip_tool" "${output}/muscle${exe}" 2>/dev/null || true
  cp "${muscle_src}/LICENSE" "${output}/LICENSE"
  {
    if [ "$target" = win32-x64 ]; then
      echo "MUSCLE ${MUSCLE_VERSION}, built from ${MUSCLE_URL}. Changes: _MSC_VER tests replaced by _WIN32 so MinGW-w64 takes upstream's Windows code paths, and the MSVC fseeko() shim in myutils.cpp renamed to muscle_fseeko."
    elif [ "$target" = linux-arm64 ]; then
      echo "MUSCLE ${MUSCLE_VERSION}, built from ${MUSCLE_URL}. Change: myutils.h also recognises __aarch64__ (GCC's 64-bit ARM macro) next to Apple's __arm64__, so the program knows it is 64-bit."
    else
      echo "MUSCLE ${MUSCLE_VERSION}, built from ${MUSCLE_URL} without source changes."
    fi
    if [ "$muscle_openmp" != true ]; then echo "Built without OpenMP, so it runs single-threaded."; fi
  } > "${output}/SOURCE.txt"
  echo "Built MUSCLE ${MUSCLE_VERSION} for ${target}"
}

build_mafft() {
  fetch "$MAFFT_URL" "$MAFFT_SHA256" "${cache}/mafft-${MAFFT_VERSION}.tar.gz"
  tar -xzf "${cache}/mafft-${MAFFT_VERSION}.tar.gz" -C "$work/src"
  local mafft_src="${work}/src/mafft-v${MAFFT_VERSION}"
  local helpers
  helpers="$(node "${project_root}/scripts/mafft-helpers.js")"
  # Only the driver script and the helpers the app's strategies use (scripts/mafft-helpers.js).
  # shellcheck disable=SC2086
  make -C "${mafft_src}/core" -j"$jobs" CC="$CC" CFLAGS="-O3" LDFLAGS="$ldflags" mafft ${helpers}

  local output="${output_root}/mafft"
  rm -rf "$output"
  mkdir -p "${output}/bin" "${output}/libexec"
  # The app points MAFFT_BINARIES at libexec/, so the driver's built-in library path is unused.
  cp "${mafft_src}/core/mafft" "${output}/bin/mafft"
  chmod 755 "${output}/bin/mafft"
  for helper in $helpers; do
    cp "${mafft_src}/core/${helper}" "${output}/libexec/${helper}"
    chmod 755 "${output}/libexec/${helper}"
    "$strip_tool" "${output}/libexec/${helper}" 2>/dev/null || true
  done
  cp "${mafft_src}/license" "${output}/LICENSE"
  echo "MAFFT ${MAFFT_VERSION}, built without source changes from ${MAFFT_URL} (the core/ directory only, linked statically)." > "${output}/SOURCE.txt"
  echo "Built MAFFT ${MAFFT_VERSION} for ${target}"
}

mkdir -p "$cache"
rm -rf "$work"
mkdir -p "$work/src" "$prefix"
build_clustalo
if [ "$build_muscle" = true ]; then build_muscle; fi
if [ "$build_mafft" = true ]; then build_mafft; fi
echo "Source-built aligners for ${target} are in ${output_root}"
