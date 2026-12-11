#!/usr/bin/env bash
# Usage: npm-publish.sh <package-dir>. Packs with bun (rewrites workspace: deps) and publishes with npm trusted publishing.
set -euo pipefail

cd "$1"
name=$(node -p "require('./package.json').name")
version=$(node -p "require('./package.json').version")

if [ -n "$(npm view "$name@$version" version 2>/dev/null)" ]; then
  echo "Skipping $name@$version (already published)"
  exit 0
fi

dest=$(mktemp -d)
bun pm pack --destination "$dest"
tarball=$(ls "$dest"/*.tgz)

if [ -z "$(npm view "$name" name 2>/dev/null)" ]; then
  # A package's first publish needs the token: trusted publishing is configured per existing package.
  NODE_AUTH_TOKEN="$NPM_TOKEN" npm publish "$tarball" --access public
else
  npm publish "$tarball" --access public
fi
