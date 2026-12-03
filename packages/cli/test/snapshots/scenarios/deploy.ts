import { IDS } from "@bunny.net/scripting/testing";
import {
  ALPHA,
  fault,
  GAMMA,
  LINKED_ALPHA,
  MISSING,
  spawned,
} from "./helpers.ts";

const BUILD = { "dist/index.js": "export default { fetch() {} };\n" };

export const deployScenarios = [
  spawned(
    "deploy/publish",
    `scripts deploy dist/index.js ${ALPHA}`,
    "Upload, publish, then read the script and its pull zone to print where it is live.",
    { files: BUILD },
  ),
  spawned(
    "deploy/publish-json",
    `scripts deploy dist/index.js ${ALPHA} --output json`,
    "Under JSON nothing is read after the publish.",
    { files: BUILD },
  ),
  spawned(
    "deploy/skip-publish",
    `scripts deploy dist/index.js ${ALPHA} --skip-publish`,
    "Upload only.",
    { files: BUILD },
  ),
  spawned(
    "deploy/skip-publish-json",
    `scripts deploy dist/index.js ${ALPHA} --skip-publish --output json`,
    "Upload only, `published: false`.",
    { files: BUILD },
  ),
  spawned(
    "deploy/linked",
    "scripts deploy dist/index.js --output json",
    "With no id the linked script is deployed.",
    { files: { ...BUILD, ...LINKED_ALPHA } },
  ),
  spawned(
    "deploy/no-pull-zone",
    `scripts deploy dist/index.js ${GAMMA}`,
    "A script without a pull zone: no `Live at` line.",
    { files: BUILD },
  ),
  spawned(
    "deploy/no-id-logged-out",
    "scripts deploy dist/index.js",
    "Order of checks, first: the script id.",
    { files: BUILD, auth: "none" },
  ),
  spawned(
    "deploy/missing-file-logged-out",
    `scripts deploy dist/absent.js ${ALPHA}`,
    "Order of checks, second: the file, before the login.",
    { auth: "none" },
  ),
  spawned(
    "deploy/logged-out",
    `scripts deploy dist/index.js ${ALPHA}`,
    "Order of checks, third: the login; no request is sent.",
    { files: BUILD, auth: "none" },
  ),
  spawned(
    "deploy/nothing-to-publish",
    `scripts deploy dist/index.js ${ALPHA}`,
    "Publishing unchanged code: the API's 400 message is shown; the upload was already sent.",
    {
      files: BUILD,
      api: (fake) => {
        const live = fake.state.scripts
          .get(IDS.alpha)
          ?.releases.find((release) => release.Status === 1);
        if (live) live.Code = BUILD["dist/index.js"];
      },
    },
  ),
  spawned(
    "deploy/nothing-to-publish-json",
    `scripts deploy dist/index.js ${ALPHA} --output json`,
    "The same under JSON: `status: 400` and `field` from the API's error body.",
    {
      files: BUILD,
      api: (fake) => {
        const live = fake.state.scripts
          .get(IDS.alpha)
          ?.releases.find((release) => release.Status === 1);
        if (live) live.Code = BUILD["dist/index.js"];
      },
    },
  ),
  spawned(
    "deploy/not-found-json",
    `scripts deploy dist/index.js ${MISSING} --output json`,
    "A missing script fails on the upload with `status: 404`.",
    { files: BUILD },
  ),
  spawned(
    "deploy/unreadable-zone",
    `scripts deploy dist/index.js ${ALPHA}`,
    "A pull zone that cannot be read after publishing: the zone's default hostname is printed, silently.",
    {
      files: BUILD,
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
];
