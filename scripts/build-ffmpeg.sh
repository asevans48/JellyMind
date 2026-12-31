#!/bin/bash
# Builds the ffmpeg that ships with the macOS and the Windows app into vendor/. Takes a few minutes, once.
# LGPL only, needs nothing that the system does not have, and cannot open files: it reads from and writes to
# the app alone, so a crafted video cannot make it read anything else.
# On Windows it runs in MSYS2's UCRT64 shell, with these packages:
#   curl tar xz make diffutils mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-nasm mingw-w64-ucrt-x86_64-zlib
# `pnpm ffmpeg` starts it there.
set -euo pipefail
sum() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -d ' ' -f 1; }
self=$(sum <"$0")
version=8.1.4
sha256=8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac
end=
# MSYS2 names its shell in MSYSTEM. There, `uname` does not say UCRT64.
case "${MSYSTEM:-$(uname -s)}" in
  Darwin)
    system=darwin arch=$(node -p process.arch) cores=$(sysctl -n hw.ncpu)
    options=(
      --enable-videotoolbox --enable-audiotoolbox --enable-encoder=h264_videotoolbox
      --extra-cflags=-mmacosx-version-min=13.0 --extra-ldflags=-mmacosx-version-min=13.0
    )
    # Intel's processors need nasm for the fast versions of the decoders. Without it, it builds and is slow.
    if [ "$arch" != arm64 ] && ! command -v nasm >/dev/null; then
      echo "nasm was not found, so this ffmpeg will be slow with large videos" >&2
      options+=(--disable-x86asm)
    fi ;;
  UCRT64)
    # A compiler from elsewhere, such as the runner's own, would make a program that needs other files.
    case "$(command -v gcc)" in /ucrt64/*) ;; *) echo "The compiler of MSYS2 was not found: install the packages named in this script" >&2; exit 1 ;; esac
    # Not a folder of Windows, whose name can hold what the build scripts trip over.
    export TMPDIR=/tmp
    system=win32 arch=x64 cores=$(nproc) end=.exe
    # The encoder is the one in Windows. All else is inside the program, so it needs no other file.
    options=(
      --target-os=mingw32 --enable-mediafoundation --enable-d3d11va --enable-encoder=h264_mf
      --enable-w32threads --disable-pthreads --pkg-config=false --extra-ldflags=-static
    ) ;;
  Linux) echo "The Linux app uses the ffmpeg of the machine, so there is nothing to build"; exit 0 ;;
  *) echo "Run this on macOS, or in the UCRT64 shell of MSYS2 on Windows" >&2; exit 1 ;;
esac
options=(
  --disable-autodetect --enable-zlib
  --disable-debug --disable-doc --disable-ffplay --disable-ffprobe --disable-avdevice
  --disable-encoders --enable-encoder=aac,webvtt
  --disable-muxers --enable-muxer=mp4,webvtt
  --disable-protocols --enable-protocol=http,tcp,pipe
  "${options[@]}"
)
out="$(cd "$(dirname "$0")/.." && pwd)/vendor/ffmpeg-$system-$arch"
if [ -x "$out/ffmpeg$end" ] && [ "$(cat "$out/version" 2>/dev/null)" = "$version $self" ]; then
  echo "ffmpeg $version is in vendor/"; exit 0
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/jellymind-ffmpeg.XXXXXX")
trap 'rm -rf "$work"' EXIT
curl -fsS -o "$work/source.tar.xz" "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz"
[ "$(sum <"$work/source.tar.xz")" = "$sha256" ] || { echo "The checksum of the source does not match" >&2; exit 1; }
tar -xf "$work/source.tar.xz" -C "$work"
cd "$work/ffmpeg-$version"
./configure "${options[@]}" >"$work/log" 2>&1 || { tail -20 "$work/log" >&2; tail -20 ffbuild/config.log >&2; exit 1; }
# Leaves some of the computer for other work.
make -j"$(( (cores + 1) / 2 ))" "ffmpeg$end" >"$work/log" 2>&1 || { grep -i 'error' "$work/log" | head -20 >&2; tail -20 "$work/log" >&2; exit 1; }
if [ "$system" = darwin ]; then strip -x ffmpeg; else strip ffmpeg.exe; fi
# Asked of the program itself, because an encoder that is missing would only be noticed when a video is played.
encoders=$("./ffmpeg$end" -hide_banner -encoders) || { echo "The program that was built does not start" >&2; exit 1; }
[[ $encoders == *" h264_"* ]] || { echo "It was built without an encoder for H.264" >&2; exit 1; }
if [ "$system" = win32 ]; then
  # Files of the compiler that it would need are only on machines with MSYS2.
  needs=$(objdump -p ffmpeg.exe | sed -n 's/.*DLL Name: //p' | tr -d '\r')
  for file in $needs; do
    if [ -e "/ucrt64/bin/$file" ]; then echo "It needs $file, which other computers do not have" >&2; exit 1; fi
  done
fi
mkdir -p "$out"
cp "ffmpeg$end" "$out/ffmpeg$end"
cp COPYING.LGPLv2.1 "$out/COPYING.LGPLv2.1"
cat >"$out/README.txt" <<T
ffmpeg $version, licensed under the GNU Lesser General Public License, version 2.1 or later.
Source: https://ffmpeg.org/releases/ffmpeg-$version.tar.xz
SHA-256: $sha256
Unmodified, and configured with: ${options[*]}
You may replace this program with your own build of ffmpeg.
T
[ "$system" = darwin ] || cat >>"$out/README.txt" <<'T'
It contains zlib, (C) 1995-2026 Jean-loup Gailly and Mark Adler, https://zlib.net, under the zlib licence, and parts of
the compiler that built it: the GCC runtime library, under the GNU General Public License with the GCC Runtime Library
Exception, and the MinGW-w64 runtime, https://www.mingw-w64.org, under its own licences.
T
printf '%s' "$version $self" >"$out/version"
echo "ffmpeg $version is in vendor/"
