#!/usr/bin/env bash
# Usage: npm-publish.sh <package-dir>. Packs the package and publishes it with npm trusted publishing.
# pnpm pack rewrites workspace: dependencies to versions; npm pack keeps file modes (the bsql binaries),
# so a package with workspace: dependencies, or publishConfig.exports (which only pnpm applies), packs with pnpm and any other with npm.
set -euo pipefail

cd "$1"
name=$(node -p "require('./package.json').name")
version=$(node -p "require('./package.json').version")

if [ -n "$(npm view "$name@$version" version 2>/dev/null)" ]; then
  echo "Skipping $name@$version (already published)"
  exit 0
fi

dest=$(mktemp -d)
if grep -q '"workspace:' package.json || node -e 'process.exit(require("./package.json").publishConfig?.exports ? 0 : 1)'; then
  pnpm pack --pack-destination "$dest"
else
  npm pack --pack-destination "$dest"
fi
tarball=$(ls "$dest"/*.tgz)

if [ -z "$(npm view "$name" name 2>/dev/null)" ]; then
  # A package's first publish needs the token: trusted publishing is configured per existing package.
  NODE_AUTH_TOKEN="$NPM_TOKEN" npm publish "$tarball" --access public
else
  npm publish "$tarball" --access public
fi
