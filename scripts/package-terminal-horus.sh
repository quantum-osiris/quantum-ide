#!/bin/bash
# Bundle a reviewed, committed Project HORUS tree without credentials or build output.
set -euo pipefail
cd "$(dirname "$0")/.."
repo=${1:-../horus}
pin=$(git -C "$repo" rev-parse --verify "${2:-HEAD}^{commit}")
git -C "$repo" cat-file -e "$pin:src/horus/inference/terminal.py"
if git -C "$repo" ls-tree -r "$pin" -- src/horus LICENSE | grep -v '^100644 blob '; then
  echo 'Only regular source files are supported.' >&2
  exit 1
fi
dest=infra/terminal-lab
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$repo" -c tar.umask=0022 archive --format=tar "$pin" -- LICENSE src/horus | gzip -n -9 > "$tmp/horus.tar.gz"
sha=$(sha256sum "$tmp/horus.tar.gz" | cut -d ' ' -f1)
printf '%s %s\n' "$pin" "$sha" > "$tmp/horus.lock"
install -m644 "$tmp"/horus.{tar.gz,lock} "$dest/"
cat "$dest/horus.lock"
