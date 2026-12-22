#!/usr/bin/env bash
# Usage: npm-pack.sh <package-dir> <dest>. Packs one package into <dest> as npm-publish.sh expects it.
# pnpm pack rewrites workspace: dependencies to versions; npm pack keeps file modes (the bsql binaries),
# so a package with workspace: dependencies, or publishConfig.exports (which only pnpm applies), packs with pnpm and any other with npm.
set -euo pipefail

mkdir -p "$2"
dest=$(cd "$2" && pwd)
cd "$1"
if grep -q '"workspace:' package.json || node -e 'process.exit(require("./package.json").publishConfig?.exports ? 0 : 1)'; then
  pnpm pack --pack-destination "$dest"
else
  npm pack --pack-destination "$dest"
fi
