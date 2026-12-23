#!/usr/bin/env bash
# Usage: npm-publish.sh <package-dir> <tarballs>. Publishes the package's tarball, made by npm-pack.sh, with npm trusted publishing.
set -euo pipefail

name=$(node -p "require('./$1/package.json').name")
version=$(node -p "require('./$1/package.json').version")
file="${name#@}"
tarball="$(cd "$2" && pwd)/${file//\//-}-$version.tgz"

if [ -n "$(npm view "$name@$version" version 2>/dev/null)" ]; then
  echo "Skipping $name@$version (already published)"
  exit 0
fi

if [ -z "$(npm view "$name" name 2>/dev/null)" ]; then
  echo "$name isn't on npm yet: publish its first version by hand, then add this workflow as its trusted publisher."
  exit 1
fi

packed=$(tar -xzOf "$tarball" package/package.json | node -p "const p = JSON.parse(require('fs').readFileSync(0, 'utf8')); p.name + '@' + p.version")
[ "$packed" = "$name@$version" ] || { echo "Expected $name@$version in $tarball, got $packed"; exit 1; }

npm publish "$tarball" --access public
