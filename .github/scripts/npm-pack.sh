#!/usr/bin/env bash
# Usage: npm-pack.sh <package-dir> <dest>. Packs one package into <dest> as npm-publish.sh expects it.
# bun pm pack rewrites workspace: dependencies to versions.
set -euo pipefail

mkdir -p "$2"
dest=$(cd "$2" && pwd)
cd "$1"
bun pm pack --destination "$dest"
