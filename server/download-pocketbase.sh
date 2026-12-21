#!/bin/sh
set -eu

version=0.43.3
if [ "${1:-}" = --version ]; then
  printf '%s\n' "$version"
  exit 0
fi
if [ "$#" -lt 1 ] || [ "$#" -gt 3 ]; then
  printf 'Usage: %s DESTINATION_DIRECTORY [OS [ARCHITECTURE]]\n' "$0" >&2
  exit 2
fi

dest=$1
os=${2:-$(uname -s | tr '[:upper:]' '[:lower:]')}
arch=${3:-$(uname -m)}
case "$arch" in
  x86_64|amd64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
esac
# Pinned against the release checksums.txt on the vendor download host.
case "$os/$arch" in
  linux/amd64) digest=9e34bd66faa6fbb972d17964f980a47947c1f1e8175edaecc9ad02845f07f607 ;;
  linux/arm64) digest=003b7f6a7046bd6643df71cb9f467e452b64c0a57294ba84f71966e409a7e366 ;;
  darwin/amd64) digest=e18ed6c8e8335feb5a0808fb0624e3e31cf7f11300832247f68247dd4c3ee9c8 ;;
  darwin/arm64) digest=e8adbd86a6cbd5893dab691979d7dd1884746b25a12666c90703f9fc3398271d ;;
  *) printf 'PocketBase %s is not pinned for %s/%s\n' "$version" "$os" "$arch" >&2; exit 2 ;;
esac

mkdir -p -- "$dest"
if [ -d "$dest/pocketbase" ]; then
  printf 'Cannot replace directory: %s/pocketbase\n' "$dest" >&2
  exit 2
fi
tmp=$(mktemp -d "$dest/.pocketbase-install.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

name="pocketbase_${version}_${os}_${arch}.zip"
base=https://ganigeorgiev.com/meta/pocketbase/pocketbase/download
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --retry 2 --connect-timeout 15 --max-time 180 "$base/v$version/$name" -o "$tmp/$name"
(
  cd "$tmp"
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s  %s\n' "$digest" "$name" | sha256sum -c -
  else
    printf '%s  %s\n' "$digest" "$name" | shasum -a 256 -c -
  fi
)
unzip -p "$tmp/$name" pocketbase > "$tmp/pocketbase"
chmod 755 "$tmp/pocketbase"
mv -f -- "$tmp/pocketbase" "$dest/pocketbase"
