import { IDS } from "@bunny.net/scripting/testing";
import {
  ALPHA,
  atTerminal,
  BETA,
  fault,
  GAMMA,
  LINKED_ALPHA,
  MISSING,
  spawned,
} from "./helpers.ts";

/**
 * Not covered here, and why: `domains add` at a terminal and `--wait` enter
 * the Bunny DNS lookup and the DNS wait, which query real resolvers. They are
 * specified from `core/hostnames/flow.ts` and tested under a scripted
 * resolver and `TestClock` when they are rewritten.
 *
 * After a certificate is issued in text mode the command probes
 * `https://<domain>/`. The guard refuses it, which the command reads as
 * "unreachable" and still reports `Live at`; the refusal is in the snapshot.
 */
export const domainsScenarios = [
  // Choosing the pull zone
  spawned(
    "domains-list/text",
    `scripts domains list ${ALPHA}`,
    "The one linked pull zone is used; hostnames list the system one first, then by name.",
  ),
  spawned(
    "domains-list/json",
    `scripts domains list ${ALPHA} --output json`,
    "Today's document: the eight safe fields in the API's spelling; no certificate material.",
    { declared: ["D1"] },
  ),
  spawned(
    "domains-list/alias-ls-linked",
    "scripts domains ls --output json",
    "The `ls` alias, on the linked script.",
    { files: LINKED_ALPHA, declared: ["D1"] },
  ),
  spawned(
    "domains-list/hidden-hostnames-alias",
    `scripts hostnames list ${ALPHA} --output json`,
    "The hidden `hostnames` alias still works.",
    { declared: ["D1"] },
  ),
  spawned(
    "domains-list/no-pull-zone",
    `scripts domains list ${GAMMA}`,
    "A script without a linked pull zone: an error with a hint.",
  ),
  spawned(
    "domains-list/several-pull-zones",
    `scripts domains list ${BETA}`,
    "Several linked pull zones: --pull-zone is required and the hint lists them.",
  ),
  spawned(
    "domains-list/several-pull-zones-json",
    `scripts domains list ${BETA} --output json`,
    "The same under JSON.",
  ),
  spawned(
    "domains-list/pull-zone-chosen",
    `scripts domains list ${BETA} --pull-zone ${IDS.betaZoneB} --output json`,
    "--pull-zone chooses among several.",
    { declared: ["D1"] },
  ),
  spawned(
    "domains-list/pull-zone-not-linked",
    `scripts domains list ${ALPHA} --pull-zone ${IDS.strayZone}`,
    "A pull zone that is not linked to the script is refused.",
  ),
  spawned(
    "domains-list/script-not-found-json",
    `scripts domains list ${MISSING} --output json`,
    "A missing script: `status: 404` and the `field` of the API's error body.",
    { declared: ["D20"] },
  ),
  spawned(
    "domains-list/no-id",
    "scripts domains list",
    "No id and no link: an error naming `link`; `domains` never picks.",
  ),
  spawned(
    "domains-list/no-id-logged-out",
    "scripts domains list",
    "Login is checked before the missing id.",
    { auth: "none" },
  ),
  spawned(
    "domains-list/zone-unreadable-json",
    `scripts domains list ${ALPHA} --output json`,
    "Here the pull zone is the subject: failing to read it fails the command.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),

  // add
  spawned(
    "domains-add/text",
    `scripts domains add new.example.net ${ALPHA}`,
    "Added without SSL: the CNAME to set and the SSL hint; nothing waits.",
  ),
  spawned(
    "domains-add/json",
    `scripts domains add new.example.net ${ALPHA} --output json`,
    "The add document: `ssl: false`, `forceSSL: false`, `sslError: null`.",
  ),
  spawned(
    "domains-add/normalised",
    [
      "scripts",
      "domains",
      "add",
      " https://New.Example.net/ ",
      ALPHA,
      "--output",
      "json",
    ],
    "The scheme, the trailing slash and the spaces are dropped; the case is kept as typed.",
  ),
  spawned(
    "domains-add/linked-hint",
    "scripts domains add new.example.net",
    "On the linked script the SSL hint carries no id.",
    { files: LINKED_ALPHA },
  ),
  spawned(
    "domains-add/already-attached",
    `scripts domains add plain.example.org ${ALPHA}`,
    "A hostname the zone already has is not a failure: the add is refused, the zone re-read, and setup finishes.",
  ),
  spawned(
    "domains-add/already-attached-json",
    `scripts domains add PLAIN.example.org ${ALPHA} --output json`,
    "The same under JSON; hostnames compare without regard to case.",
  ),
  spawned(
    "domains-add/taken-elsewhere-json",
    `scripts domains add beta-zone-a.b-cdn.test ${ALPHA} --output json`,
    "A hostname registered on another zone: the re-read does not show it, so the API's refusal stands, with `status` and `field`.",
  ),
  spawned(
    "domains-add/invalid-name",
    `scripts domains add not_a_domain ${ALPHA}`,
    "A name the fake takes for malformed. The API was recorded answering 500 to one such name (a space and a `!`), not to this one: the fake answers alike for every name its pattern rejects.",
  ),
  spawned(
    "domains-add/reread-fails-json",
    `scripts domains add plain.example.org ${ALPHA} --output json`,
    "When the add is refused and the re-read fails too, the original refusal is reported.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "domains-add/ssl",
    `scripts domains add new.example.net ${ALPHA} --ssl`,
    "--ssl: added, a certificate issued, force SSL set to true by default; the HTTPS check is attempted.",
  ),
  spawned(
    "domains-add/ssl-json",
    `scripts domains add new.example.net ${ALPHA} --ssl --output json`,
    "The same under JSON: `ssl: true`, `forceSSL: true`; no HTTPS check.",
  ),
  spawned(
    "domains-add/ssl-no-force-json",
    `scripts domains add new.example.net ${ALPHA} --ssl --no-force-ssl --output json`,
    "--no-force-ssl sets force SSL to false after issuing.",
  ),
  spawned(
    "domains-add/ssl-refused",
    `scripts domains add plain.example.org ${ALPHA} --ssl`,
    "Issuance refused in text mode: an error with the SSL hint, exit 1, force SSL not touched.",
  ),
  spawned(
    "domains-add/ssl-refused-json",
    `scripts domains add plain.example.org ${ALPHA} --ssl --output json`,
    "A result with exit 1: the document with `sslError`, exit 1.",
    { declared: ["D20"] },
  ),
  spawned(
    "domains-add/ssl-no-certificate-json",
    `scripts domains add new.example.net ${ALPHA} --ssl --output json`,
    "The API accepts the request and no certificate lands: exit 1, force SSL not set.",
    { api: (fake) => fake.state.certificateSilent.add("new.example.net") },
  ),
  spawned(
    "domains-add/ssl-check-unreadable-json",
    `scripts domains add new.example.net ${ALPHA} --ssl --output json`,
    "A failed check after issuing does not fail the issuance: force SSL is still set.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
        after: 1,
      }),
    },
  ),
  spawned(
    "domains-add/several-pull-zones",
    `scripts domains add new.example.net ${BETA}`,
    "Several pull zones: nothing is added.",
  ),
  spawned(
    "domains-add/pull-zone-chosen-json",
    `scripts domains add new.example.net ${BETA} --pull-zone ${IDS.betaZoneA} --output json`,
    "--pull-zone chooses where the hostname goes.",
  ),
  spawned(
    "domains-add/verbose",
    `scripts domains add new.example.net ${ALPHA} --verbose --output json`,
    "Both clients under --verbose: one credential line today.",
  ),

  // ssl
  spawned(
    "domains-ssl/text",
    `scripts domains ssl plain.example.org ${ALPHA}`,
    "A certificate is issued for a hostname on the zone, then force SSL set; the HTTPS check is attempted.",
    { api: (fake) => fake.state.certificateRefused.clear() },
  ),
  spawned(
    "domains-ssl/json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The ssl document.",
    { api: (fake) => fake.state.certificateRefused.clear() },
  ),
  spawned(
    "domains-ssl/no-force-on-forcing-hostname",
    `scripts domains ssl shop.example.com ${ALPHA} --no-force-ssl --output json`,
    "--no-force-ssl on a hostname that forces SSL turns it off.",
  ),
  spawned(
    "domains-ssl/not-on-zone",
    `scripts domains ssl elsewhere.example.net ${ALPHA}`,
    "A hostname that is not on this zone: refused by the CLI, nothing is issued.",
  ),
  spawned(
    "domains-ssl/on-another-zone-json",
    `scripts domains ssl beta-zone-a.b-cdn.test ${ALPHA} --output json`,
    "A hostname on another zone of the account is not issued for either.",
  ),
  spawned(
    "domains-ssl/refused",
    `scripts domains ssl plain.example.org ${ALPHA}`,
    "Issuance refused by the API: the message is wrapped with a DNS hint, exit 1.",
  ),
  spawned(
    "domains-ssl/refused-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The same under JSON: a user error, so no `status` key.",
    { declared: ["D20"] },
  ),
  spawned(
    "domains-ssl/no-certificate",
    `scripts domains ssl plain.example.org ${ALPHA}`,
    "Accepted, but no certificate lands: an error, force SSL not set.",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.state.certificateSilent.add("plain.example.org");
      },
    },
  ),

  // remove
  spawned(
    "domains-remove/force",
    `scripts domains remove plain.example.org ${ALPHA} --force`,
    "Removed after reading the zone.",
  ),
  spawned(
    "domains-remove/force-json",
    `scripts domains rm PLAIN.example.org ${ALPHA} -f --output json`,
    "The removal document; the `rm` alias, `-f`, and a name in another case.",
  ),
  spawned(
    "domains-remove/not-on-zone",
    `scripts domains remove elsewhere.example.net ${ALPHA} --force`,
    "A hostname that is not on the zone cannot be removed.",
  ),
  spawned(
    "domains-remove/system-hostname",
    `scripts domains remove alpha-zone.b-cdn.test ${ALPHA} --force`,
    "A system hostname cannot be removed.",
  ),
  spawned(
    "domains-remove/no-force-no-terminal",
    `scripts domains remove plain.example.org ${ALPHA}`,
    "Without --force and without a terminal: refused before any prompt, with its own message.",
  ),
  spawned(
    "domains-remove/no-force-json",
    `scripts domains remove plain.example.org ${ALPHA} --output json`,
    "The same under JSON.",
  ),
  atTerminal(
    "domains-remove/confirmed",
    `scripts domains remove plain.example.org ${ALPHA}`,
    [true],
    "Confirmed at the prompt.",
  ),
  atTerminal(
    "domains-remove/declined",
    `scripts domains remove plain.example.org ${ALPHA}`,
    [false],
    "Declined: `Cancelled.` on stdout, exit 0.",
  ),
  spawned(
    "domains-list/http01-zone-json",
    `scripts domains list ${BETA} --pull-zone ${IDS.betaZoneA} --output json`,
    "A hostname with an HTTP-01 certificate.",
    { declared: ["D1"] },
  ),
  ...[
    "add new.example.net",
    "ssl new.example.net",
    "remove new.example.net --force",
  ].map((command) =>
    spawned(
      `domains-${command.split(" ")[0]}/no-id-logged-out`,
      `scripts domains ${command}`,
      "Login is checked before the missing id.",
      { auth: "none" },
    ),
  ),
  spawned(
    "domains-add/empty-domain-logged-out",
    ["scripts", "domains", "add", " ", ALPHA],
    "An empty domain is refused before the login is checked.",
    { auth: "none" },
  ),
  spawned(
    "domains-remove/not-on-zone-no-force",
    `scripts domains remove elsewhere.example.net ${ALPHA}`,
    "Membership is checked before the confirmation is refused.",
  ),
  spawned(
    "domains-add/pull-zone-chosen",
    `scripts domains add new.example.net ${BETA} --pull-zone ${IDS.betaZoneA}`,
    "In text mode the SSL hint repeats the script id and --pull-zone.",
  ),
  spawned(
    "domains-add/undeclared-success-status",
    `scripts domains add new.example.net ${ALPHA}`,
    "The add answered 200 where the spec declares 204: added, exit 0, nothing said today (D14 adds a warning on stderr, which is presentation).",
    {
      api: fault({
        method: "POST",
        path: /\/addHostname$/,
        status: 200,
        body: {},
      }),
    },
  ),
];
