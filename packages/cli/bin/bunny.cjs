#!/usr/bin/env node
/**
 * `bunny` as npm installs it: the bundled JavaScript (`dist/bunny.mjs`), run
 * in this process. Standalone binaries aren't on npm; install.sh and the
 * GitHub release have them, for machines without Node.
 *
 * CommonJS and no syntax newer than Node 18, so an old Node gets a clear
 * message rather than a syntax error.
 */
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const MINIMUM = 22;
const major = Number(process.versions.node.split(".")[0]);
if (major < MINIMUM) {
  console.error(
    `bunny needs Node ${MINIMUM} or later (this is ${process.version}).\n` +
      "Upgrade Node, or install the standalone binary: curl -fsSL https://cli.bunny.net/install.sh | sh",
  );
  process.exit(1);
}

import(pathToFileURL(path.join(__dirname, "..", "dist", "bunny.mjs")).href).catch((error) => {
  console.error(error);
  process.exit(2);
});
