import { type FakeApi, IDS } from "@bunny.net/scripting/testing";
import { CANCEL } from "../harness/scenario.ts";
import {
  ALPHA,
  atTerminal,
  BETA,
  DELTA,
  fault,
  GAMMA,
  LINKED_ALPHA,
  LINKED_GAMMA,
  MISSING,
  PICK_ALPHA,
  spawned,
} from "./helpers.ts";

/** The alpha zone as some real zones are: one property outside its list in the spec, and a hostname with null flags. */
const zoneOutsideTheSpec = (fake: FakeApi) => {
  const zone = fake.state.pullZones.get(IDS.alphaZone);
  if (!zone) return;
  Object.assign(zone, { EdgeScriptExecutionPhase: 9 });
  Object.assign(zone.Hostnames[1] ?? {}, {
    HasCertificate: null,
    CertificateKeyType: null,
    CertificateProvisionType: null,
  });
};

export const showScenarios = [
  spawned(
    "show/text",
    `scripts show ${ALPHA}`,
    "Every section of the text output; `Last Modified` formatted like the other dates, in local time (D9, D15).",
  ),
  spawned(
    "show/json",
    `scripts show ${ALPHA} --output json`,
    "The document (D1): the script, its variables and its hostnames, eight fields each; no deployment key and no certificate material.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "show/linked",
    "scripts show --output json",
    "With no id, the linked script is read.",
    { files: LINKED_ALPHA, declared: ["D1", "D20"] },
  ),
  spawned(
    "show/link-file-is-a-directory",
    "scripts show --output json",
    "`.bunny/script.json` is a directory: the link is there and cannot be read, which is an error with the system's code, exit 1, on every command that reads the link. Recorded on the Effect stack only; it ended as an unexpected error, exit 2.",
    { files: { ".bunny/script.json/inside": "" } },
  ),
  atTerminal(
    "show/link-file-is-a-directory-at-terminal",
    "scripts show",
    [],
    "The same at a terminal, in text: the error, and no picker. A link that cannot be read is not a directory without a link. Recorded on the Effect stack only.",
    { files: { ".bunny/script.json/inside": "" } },
  ),
  spawned(
    "show/linked-from-subdirectory",
    "scripts show --output json",
    "The link is found in a parent directory.",
    { files: LINKED_ALPHA, cwd: "src/deep", declared: ["D1", "D20"] },
  ),
  spawned(
    "show/bare-script",
    `scripts show ${GAMMA}`,
    "A script with no pull zone, variables or release: the optional sections are absent.",
  ),
  spawned(
    "show/bare-script-json",
    `scripts show ${GAMMA} --output json`,
    "The same script under JSON: nulls and empty arrays.",
    { declared: ["D1"] },
  ),
  spawned(
    "show/dns-script",
    `scripts show ${DELTA}`,
    "A DNS script can be shown and its type prints as DNS.",
  ),
  spawned(
    "show/dns-script-json",
    `scripts show ${DELTA} --output json`,
    "A DNS script under JSON.",
    { declared: ["D1"] },
  ),
  spawned(
    "show/not-found",
    `scripts show ${MISSING}`,
    "A missing script in text mode.",
  ),
  spawned(
    "show/not-found-json",
    `scripts show ${MISSING} --output json`,
    "A missing script keeps `status: 404` and the `field` of the API's error body in the JSON error document.",
    { declared: ["D21"] },
  ),
  spawned(
    "show/not-found-no-field-json",
    `scripts show ${MISSING} --output json`,
    "A 404 that names no field prints no `field` key: the key is the API's, not a constant of the CLI.",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${MISSING}`,
        status: 404,
        body: { Message: "No such thing." },
      }),
    },
  ),
  spawned(
    "show/no-id-json",
    "scripts show --output json",
    "No id and no link under JSON: an error naming `link`, after the login check, with no request.",
  ),
  spawned(
    "show/no-id-json-logged-out",
    "scripts show --output json",
    "Login is checked before the missing id.",
    { auth: "none" },
  ),
  spawned(
    "show/no-id-no-terminal",
    "scripts show",
    "No id, no link, no terminal: the list is read, the picker is refused, exit 1, a blank line on stdout.",
  ),
  spawned(
    "show/no-id-no-scripts",
    "scripts show",
    "No id, no link and no scripts: an error pointing at `init`.",
    { api: (fake) => fake.state.scripts.clear() },
  ),
  spawned(
    "show/invalid-id",
    "scripts show abc",
    "A non-numeric id is a usage error before anything else.",
    { auth: "none" },
  ),
  spawned(
    "show/verbose",
    `scripts show ${ALPHA} --verbose`,
    "Both clients under --verbose: one credential line, the four kinds of line, the deployment key redacted.",
  ),
  spawned(
    "show/unreadable-zone",
    `scripts show ${ALPHA}`,
    "A pull zone that cannot be read does not fail the command and says nothing today (D7 adds a warning on stderr, which is presentation).",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "show/unreadable-zone-json",
    `scripts show ${ALPHA} --output json`,
    "Under JSON a pull zone that cannot be read leaves the hostnames empty and the command succeeds, as before the move; the warning is on stderr, the document on stdout (D7).",
    {
      declared: ["D1", "D20"],
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "show/missing-zone",
    `scripts show ${ALPHA}`,
    "A linked pull zone that no longer exists is one that cannot be read: a warning (D7), the rest is shown.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 404,
      }),
    },
  ),
  spawned(
    "show/zone-drift",
    `scripts show ${ALPHA} --verbose`,
    "A pull zone whose answer does not decode (a hostname without a name) is one that cannot be read, not a failed command (D7): for this command only the script route is strict.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 200,
        body: { Id: IDS.alphaZone, Hostnames: [{ Id: 1 }] },
      }),
    },
  ),
  spawned(
    "show/zone-outside-the-spec",
    `scripts show ${ALPHA}`,
    "A pull zone with a property outside its list in the spec, (`EdgeScriptExecutionPhase: 9`; staging sent 3, which the client accepts since core 1.4), and a hostname whose flags are null: the hostnames are listed, as before the move.",
    { api: zoneOutsideTheSpec },
  ),
  spawned(
    "show/zone-outside-the-spec-json",
    `scripts show ${ALPHA} --output json`,
    "The same under JSON.",
    { declared: ["D1", "D20"], api: zoneOutsideTheSpec },
  ),
  spawned(
    "show/unreadable-zone-verbose",
    `scripts show ${ALPHA} --verbose`,
    "Under --verbose the unreadable pull zone is a debug line.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "show/table-format",
    `scripts show ${ALPHA} --output table`,
    "The `table` format.",
  ),
  spawned(
    "show/markdown-format",
    `scripts show ${ALPHA} --output markdown`,
    "The `markdown` format.",
  ),
  spawned(
    "show/from-profile",
    `scripts show ${GAMMA}`,
    "The key and the API URL both come from the profile file.",
    {
      auth: "none",
      profile: { name: "default", apiUrl: true },
      noApiUrlEnv: true,
    },
  ),
  spawned(
    "show/named-profile",
    `scripts show ${GAMMA} --profile staging`,
    "A named profile supplies the key; the environment supplies the URL.",
    { auth: "none", profile: { name: "staging" } },
  ),
  spawned(
    "show/unknown-profile",
    `scripts show ${GAMMA} --profile nowhere`,
    "A profile that does not exist is an error before any request.",
    { auth: "none" },
  ),
  spawned(
    "show/flag-key-wins",
    `scripts show ${GAMMA} --api-key {KEY:flag}`,
    "`--api-key` wins over the environment key.",
  ),
  spawned(
    "show/env-key-wins-over-profile",
    `scripts show ${GAMMA}`,
    "The environment key wins over the profile.",
    { profile: { name: "default" } },
  ),
  atTerminal(
    "show/picker-link-accepted",
    "scripts show",
    [PICK_ALPHA, true],
    "The picker, then the output, then the link offer: accepted, the manifest is written.",
  ),
  atTerminal(
    "show/picker-link-declined",
    "scripts show",
    [PICK_ALPHA, false],
    "The link offer declined: no file, exit 0.",
  ),
  atTerminal(
    "show/picker-link-flag",
    "scripts show --link",
    [PICK_ALPHA],
    "`--link` links without asking.",
  ),
  atTerminal(
    "show/picker-no-link-flag",
    "scripts show --no-link",
    [PICK_ALPHA],
    "`--no-link` skips the offer.",
  ),
  atTerminal(
    "show/picker-cancelled",
    "scripts show",
    [CANCEL],
    "A cancelled pick is an error, exit 1.",
  ),
  atTerminal(
    "show/picker-csv-offers-link",
    "scripts show --output csv",
    [PICK_ALPHA, true],
    "The link offer runs in every format but JSON.",
  ),
  atTerminal(
    "show/id-given-no-offer",
    `scripts show ${ALPHA}`,
    [],
    "With an id there is no picker and no link offer.",
  ),
  spawned(
    "show/several-pull-zones",
    `scripts show ${BETA} --output json`,
    "A middleware script with two pull zones: both are read, and their hostnames listed zone by zone.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "show/id-wins-over-link",
    `scripts show ${ALPHA}`,
    "An explicit id wins over the directory's link to another script.",
    { files: LINKED_GAMMA },
  ),
];
