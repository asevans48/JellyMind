#!/bin/bash
# Builds the ffmpeg that ships with the macOS app into vendor/. Takes a few minutes, once.
# LGPL only, needs nothing that macOS does not have, and cannot open files: it reads from and writes to
# the app alone, so a crafted video cannot make it read anything else.
set -euo pipefail
self=$(shasum -a 256 <"$0")
version=8.1.4
sha256=8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac
[ "$(uname -s)" = Darwin ] || { echo "Only macOS has been set up so far" >&2; exit 1; }
arch=$(node -p process.arch)
out="$(cd "$(dirname "$0")/.." && pwd)/vendor/ffmpeg-darwin-$arch"
if [ -x "$out/ffmpeg" ] && [ "$(cat "$out/version" 2>/dev/null)" = "$version $self" ]; then
  echo "ffmpeg $version is in vendor/"; exit 0
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/jellymind-ffmpeg.XXXXXX")
trap 'rm -rf "$work"' EXIT
curl -fsS -o "$work/source.tar.xz" "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz"
echo "$sha256  $work/source.tar.xz" | shasum -a 256 -c - >/dev/null
tar -xf "$work/source.tar.xz" -C "$work"
cd "$work/ffmpeg-$version"
options=(
  --disable-autodetect --enable-videotoolbox --enable-audiotoolbox --enable-zlib
  --disable-debug --disable-doc --disable-ffplay --disable-ffprobe --disable-avdevice
  --disable-encoders --enable-encoder=h264_videotoolbox,aac,webvtt
  --disable-muxers --enable-muxer=mp4,webvtt
  --disable-protocols --enable-protocol=http,tcp,pipe
  --extra-cflags=-mmacosx-version-min=13.0 --extra-ldflags=-mmacosx-version-min=13.0
)
[ "$arch" = arm64 ] || options+=(--disable-x86asm)
./configure "${options[@]}" >"$work/log" 2>&1 || { tail -20 "$work/log" >&2; exit 1; }
# Leaves some of the computer for other work.
make -j"$(( ($(sysctl -n hw.ncpu) + 1) / 2 ))" ffmpeg >"$work/log" 2>&1 || { tail -20 "$work/log" >&2; exit 1; }
mkdir -p "$out"
strip -x ffmpeg && cp ffmpeg "$out/ffmpeg"
cp COPYING.LGPLv2.1 "$out/COPYING.LGPLv2.1"
cat >"$out/README.txt" <<T
ffmpeg $version, licensed under the GNU Lesser General Public License, version 2.1 or later.
Source: https://ffmpeg.org/releases/ffmpeg-$version.tar.xz
SHA-256: $sha256
Unmodified, and configured with: ${options[*]}
You may replace this program with your own build of ffmpeg.
T
printf '%s' "$version $self" >"$out/version"
echo "ffmpeg $version is in vendor/"
