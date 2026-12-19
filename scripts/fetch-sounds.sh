#!/bin/sh
# Fetch the two open-source sound libraries Permission's recordings come from,
# at the exact commits the shipped files were built from, into $1 (default
# ./.sound-src, ignored by git). Then: scripts/build-sounds.py "$1".
# Runs on a dev machine or a cloud session; the app never downloads anything.
set -eu
DIR="${1:-.sound-src}"
mkdir -p "$DIR"
get() {  # name url commit
  if [ ! -d "$DIR/$1/.git" ]; then git clone -q --filter=blob:none "$2" "$DIR/$1"; fi
  git -C "$DIR/$1" -c advice.detachedHead=false checkout -q "$3"
}
get blanket https://github.com/rafaelmardojai/blanket 89a0c289efc2fb3a6c0f302166011fb90798211e
get moodist https://github.com/remvze/moodist        11c0be2200116a3635880d600fd6953899cc51a3
echo "sources ready in $DIR"
