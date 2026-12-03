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
    "The document: one entry per hostname with the keys `show` gives them (D1); no certificate material. Before the move, the eight safe fields in the API's spelling.",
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
    "Issuance refused by the API: its sentence as sent, exit 1.",
  ),
  spawned(
    "domains-ssl/refused-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The same under JSON: the API's refusal as it sent it, with `status: 400` and its `field`.",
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

  // `domains list`, `remove` and `ssl` on Effect: each scenario was recorded on the old command first, unless its description says otherwise.
  ...(
    [
      "list",
      "remove plain.example.org --force",
      "ssl plain.example.org",
    ] as const
  ).flatMap((command) => {
    const name = `domains-${command.split(" ")[0]}`;
    return [
      spawned(
        `${name}/script-drift`,
        `scripts domains ${command} ${ALPHA}`,
        "A script the API sends without a name is an error naming the operation, exit 1, and the pull zone is not read (D16). Before the move the command went on.",
        {
          api: fault({
            method: "GET",
            path: `/compute/script/${ALPHA}`,
            status: 200,
            body: {
              Id: 1001,
              ScriptType: 1,
              DeploymentKey: "CANARY-deployment-key-do-not-print",
              LinkedPullZones: [
                {
                  Id: IDS.alphaZone,
                  PullZoneName: "alpha-zone",
                  DefaultHostname: "alpha-zone.b-cdn.test",
                },
              ],
            },
          }),
          declared: ["D16"],
        },
      ),
      spawned(
        `${name}/script-broken-json`,
        `scripts domains ${command} ${ALPHA} --verbose --output json`,
        "The script's answer sent as JSON and cut short, under --verbose and JSON: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
        {
          api: fault({
            method: "GET",
            path: `/compute/script/${ALPHA}`,
            status: 200,
            body: '{"Id":1001,"Name":"alpha-standalone","Value":"CANARY-deployment-key-do-not-print","Sc',
            contentType: "application/json",
          }),
          declared: ["D19"],
        },
      ),
      spawned(
        `${name}/zero-id-linked`,
        `scripts domains ${command} 0`,
        "An id of zero in a linked directory is refused, and the link is not used in its place (D17). Before the move it was read as no id, and the link was used.",
        { files: LINKED_ALPHA, declared: ["D17"] },
      ),
      spawned(
        `${name}/fraction-id-json`,
        `scripts domains ${command} 1.5 --output json`,
        "An id that is not a whole number is refused before any request, under JSON: an error and a hint, no status (D17). Recorded after the move only: before it the id was sent to an API route the fake does not serve.",
        { declared: ["D17"] },
      ),
      spawned(
        `${name}/zone-drift-json`,
        `scripts domains ${command} ${ALPHA} --output json`,
        "A hostname the API sends without an id fails the zone's reading (D16). Before the move it was listed, removed or certified all the same.",
        {
          api: (fake) => {
            const zone = fake.state.pullZones.get(IDS.alphaZone);
            const plain = zone?.Hostnames?.find(
              (hostname) => hostname.Value === "plain.example.org",
            );
            // The fake's own type always has an id: taken off untyped, as an API that drifts would.
            if (plain) Reflect.deleteProperty(plain, "Id");
          },
          declared: ["D16"],
        },
      ),
      spawned(
        `${name}/zone-not-found`,
        `scripts domains ${command} ${ALPHA}`,
        "The script's pull zone is gone: the zone read's 404. Before the move the API's sentence; after it `Pull zone N not found.` (D2).",
        {
          api: (fake) => {
            fake.state.pullZones.delete(IDS.alphaZone);
          },
          declared: ["D2"],
        },
      ),
      spawned(
        `${name}/zone-not-found-json`,
        `scripts domains ${command} ${ALPHA} --output json`,
        "The same under JSON: `status: 404` and the API's `field` are kept (D2 changes the sentence only).",
        {
          api: (fake) => {
            fake.state.pullZones.delete(IDS.alphaZone);
          },
        },
      ),
    ];
  }),
  spawned(
    "domains-remove/empty-domain-logged-out",
    ["scripts", "domains", "remove", " ", ALPHA, "--force"],
    "An empty domain is refused before the login is checked.",
    { auth: "none" },
  ),
  spawned(
    "domains-ssl/empty-domain-logged-out",
    ["scripts", "domains", "ssl", " https:// ", ALPHA],
    "An empty domain, here a bare scheme, is refused before the login is checked.",
    { auth: "none" },
  ),
  spawned(
    "domains-ssl/normalised-json",
    [
      "scripts",
      "domains",
      "ssl",
      " https://PLAIN.example.org/ ",
      ALPHA,
      "--output",
      "json",
    ],
    "The scheme, the trailing slash and the spaces are dropped; the certificate is asked for, and the document printed, in the spelling typed.",
    { api: (fake) => fake.state.certificateRefused.clear() },
  ),
  spawned(
    "domains-ssl/zone-read-500",
    `scripts domains ssl plain.example.org ${ALPHA}`,
    "The zone read answers 500: the API's answer, with no certificate wording around it.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "domains-ssl/zone-read-500-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The same under JSON: `status: 500`.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "domains-ssl/zone-read-broken-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The zone read answers JSON cut short: reworded as a certificate that could not be issued, with the DNS hint, exit 1 and no `status`. The reason inside the sentence is the stack's own wording of an answer that does not parse.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 200,
        body: '{"Hostnames":[{"Id":6002,"Value":"CANARY-cut-sh',
        contentType: "application/json",
      }),
    },
  ),
  spawned(
    "domains-ssl/zone-read-text-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The zone read answers 200 with a page of text: refused, and no certificate is asked for. The sentence names the content type and the start of the page, with `status: 200`, before and after the move.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 200,
        body: "<html>CANARY-proxy-page</html>",
        contentType: "text/html",
      }),
    },
  ),
  spawned(
    "domains-ssl/certificate-text-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The certificate request answers 200 with a page of text: not the API's yes. Before the move the old client's sentence quoting the page, with `status: 200`; after it the family's (D16).",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.faults.push({
          method: "GET",
          path: "/pullzone/loadFreeCertificate",
          status: 200,
          body: "<html>CANARY-proxy-page</html>",
          contentType: "text/html",
        });
      },
      declared: ["D16"],
    },
  ),
  spawned(
    "domains-ssl/force-ssl-text-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "Force SSL answers 200 with a page of text after the certificate landed: not the API's yes. Before the move the old client's sentence quoting the page; after it the family's (D16).",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.faults.push({
          method: "POST",
          path: /\/setForceSSL$/,
          status: 200,
          body: "<html>CANARY-proxy-page</html>",
          contentType: "text/html",
        });
      },
      declared: ["D16"],
    },
  ),
  spawned(
    "domains-ssl/force-ssl-refused-uncertified",
    `scripts domains ssl plain.example.org ${ALPHA}`,
    "The request is accepted, no certificate lands and the check after it cannot be read: force SSL is sent all the same and the API refuses it, as recorded (400 `pullzone.hostname_ssl_not_enabled`): its sentence as sent, with no certificate wording around it, exit 1.",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.state.certificateSilent.add("plain.example.org");
        fake.faults.push({
          method: "GET",
          path: `/pullzone/${IDS.alphaZone}`,
          status: 500,
          after: 1,
        });
      },
    },
  ),
  spawned(
    "domains-ssl/force-ssl-refused-uncertified-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The same under JSON.",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.state.certificateSilent.add("plain.example.org");
        fake.faults.push({
          method: "GET",
          path: `/pullzone/${IDS.alphaZone}`,
          status: 500,
          after: 1,
        });
      },
    },
  ),
  spawned(
    "domains-ssl/check-unreadable-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The certificate lands and the check after it cannot be read: not a failure, force SSL is set.",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.faults.push({
          method: "GET",
          path: `/pullzone/${IDS.alphaZone}`,
          status: 500,
          after: 1,
        });
      },
    },
  ),
  spawned(
    "domains-ssl/certificate-not-on-account-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The certificate request answers 404 for a name the zone listed a moment before: the API's refusal.",
    {
      api: fault({
        method: "GET",
        path: "/pullzone/loadFreeCertificate",
        status: 404,
        body: {
          ErrorKey: "pullzone.hostname_not_found",
          Field: "hostname",
          Message: "The requested hostname was not found",
        },
      }),
    },
  ),
  spawned(
    "domains-remove/refused",
    `scripts domains remove plain.example.org ${ALPHA} --force`,
    "The delete is refused by the API: its sentence, exit 1.",
    {
      api: fault({
        method: "DELETE",
        path: /\/removeHostname$/,
        status: 400,
        body: {
          ErrorKey: "pullzone.hostname_not_found",
          Field: "Hostname",
          Message: "The requested hostname was not found",
        },
      }),
    },
  ),
  spawned(
    "domains-remove/refused-json",
    `scripts domains remove plain.example.org ${ALPHA} --force --output json`,
    "The same under JSON: `status: 400` and the API's `field`.",
    {
      api: fault({
        method: "DELETE",
        path: /\/removeHostname$/,
        status: 400,
        body: {
          ErrorKey: "pullzone.hostname_not_found",
          Field: "Hostname",
          Message: "The requested hostname was not found",
        },
      }),
    },
  ),
  spawned(
    "domains-remove/text-answer-json",
    `scripts domains remove plain.example.org ${ALPHA} --force --output json`,
    "The delete answers 200 with a page of text: not the API's yes. Before the move the old client's sentence quoting the page; after it the family's (D16).",
    {
      api: fault({
        method: "DELETE",
        path: /\/removeHostname$/,
        status: 200,
        body: "<html>CANARY-proxy-page</html>",
        contentType: "text/html",
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "domains-remove/undeclared-success-status",
    `scripts domains remove plain.example.org ${ALPHA} --force`,
    "The delete answered 200 with an empty JSON body where the spec declares 204: removed, exit 0.",
    {
      api: fault({
        method: "DELETE",
        path: /\/removeHostname$/,
        status: 200,
        body: {},
      }),
    },
  ),
  spawned(
    "domains-list/forcing-without-certificate",
    `scripts domains list ${ALPHA}`,
    "A hostname that forces SSL and that the API says has no certificate is listed under `http`.",
    {
      api: (fake) => {
        const plain = fake.state.pullZones
          .get(IDS.alphaZone)
          ?.Hostnames?.find(
            (hostname) => hostname.Value === "plain.example.org",
          );
        if (plain) plain.ForceSSL = true;
      },
    },
  ),
  spawned(
    "domains-list/forcing-certificate-unstated",
    `scripts domains list ${ALPHA}`,
    "A hostname that forces SSL and whose certificate the API does not state is listed under `https`, with `No` in the SSL column.",
    {
      api: (fake) => {
        const plain = fake.state.pullZones
          .get(IDS.alphaZone)
          ?.Hostnames?.find(
            (hostname) => hostname.Value === "plain.example.org",
          );
        if (plain) {
          plain.ForceSSL = true;
          // Outside the fake's own type, as the spec allows: the API not saying.
          Reflect.set(plain, "HasCertificate", null);
        }
      },
    },
  ),
  spawned(
    "domains-list/empty-zone",
    `scripts domains list ${ALPHA}`,
    "A zone that answers with no hostname at all: `No domains found.`",
    {
      api: (fake) => {
        const zone = fake.state.pullZones.get(IDS.alphaZone);
        if (zone) zone.Hostnames = [];
      },
    },
  ),
  spawned(
    "domains-list/verbose",
    `scripts domains list ${ALPHA} --verbose`,
    "Under --verbose the zone's answer is printed with each hostname's `Certificate` and `CertificateKey` redacted, and one credential line. Recorded after the move: before it both bodies were printed too, with the certificate as sent.",
  ),
  spawned(
    "domains-list/pull-zone-zero",
    `scripts domains list ${ALPHA} --pull-zone 0`,
    "`--pull-zone 0` is a zone the script is not linked to, not a missing flag.",
  ),
  spawned(
    "domains-add/ssl-force-refused-uncertified-json",
    `scripts domains add plain.example.org ${ALPHA} --ssl --output json`,
    "With --ssl: accepted, no certificate lands, the check cannot be read, and force SSL is refused as recorded: the document with `sslError`, exit 1.",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.state.certificateSilent.add("plain.example.org");
        fake.faults.push({
          method: "GET",
          path: `/pullzone/${IDS.alphaZone}`,
          status: 500,
          after: 1,
        });
      },
    },
  ),

  spawned(
    "domains-ssl/certificate-broken-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The certificate request answers 200 with JSON cut short: not the API's yes: the family's sentence for an answer it cannot read, with its hint. Before the move it was reworded as a certificate that could not be issued, with the DNS hint. Exit 1 and the same keys both times, so the feature snapshot does not move; the wording does.",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.faults.push({
          method: "GET",
          path: "/pullzone/loadFreeCertificate",
          status: 200,
          body: '{"CANARY-cut-sh',
          contentType: "application/json",
        });
      },
    },
  ),
  spawned(
    "domains-ssl/force-ssl-broken-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "Force SSL answers 200 with JSON cut short after the certificate landed: the family's sentence for an answer it cannot read, with its hint. Before the move it was reworded with the DNS hint. Exit 1 and the same keys both times.",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.faults.push({
          method: "POST",
          path: /\/setForceSSL$/,
          status: 200,
          body: '{"CANARY-cut-sh',
          contentType: "application/json",
        });
      },
    },
  ),
  ...(["list", "remove plain.example.org --force"] as const).map((command) =>
    spawned(
      `domains-${command.split(" ")[0]}/zone-broken-json`,
      `scripts domains ${command} ${ALPHA} --output json`,
      "The pull zone sent as JSON cut short: an error that quotes none of it, exit 1, with `status` (D19). Before the move, exit 2.",
      {
        api: fault({
          method: "GET",
          path: `/pullzone/${IDS.alphaZone}`,
          status: 200,
          body: '{"Hostnames":[{"Id":6002,"Value":"CANARY-cut-sh',
          contentType: "application/json",
        }),
        declared: ["D19"],
      },
    ),
  ),
  spawned(
    "domains-remove/delete-broken-json",
    `scripts domains remove plain.example.org ${ALPHA} --force --output json`,
    "The delete answers 200 with JSON cut short: not the API's yes, exit 1 with the family's sentence for an answer it cannot read (D16). Before the move, an unexpected error with exit 2.",
    {
      api: fault({
        method: "DELETE",
        path: /\/removeHostname$/,
        status: 200,
        body: '{"CANARY-cut-sh',
        contentType: "application/json",
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "domains-ssl/certificate-400-broken-json",
    `scripts domains ssl plain.example.org ${ALPHA} --output json`,
    "The certificate request is refused with a 400 whose JSON body is cut short: still the API's refusal, with `status: 400` and no certificate wording around it.",
    {
      api: (fake) => {
        fake.state.certificateRefused.clear();
        fake.faults.push({
          method: "GET",
          path: "/pullzone/loadFreeCertificate",
          status: 400,
          body: '{"ErrorKey":"CANARY-cut-sh',
          contentType: "application/json",
        });
      },
    },
  ),
  spawned(
    "domains-remove/delete-400-broken-json",
    `scripts domains remove plain.example.org ${ALPHA} --force --output json`,
    "The delete is refused with a 400 whose JSON body is cut short: `status: 400`, exit 1.",
    {
      api: fault({
        method: "DELETE",
        path: /\/removeHostname$/,
        status: 400,
        body: '{"ErrorKey":"CANARY-cut-sh',
        contentType: "application/json",
      }),
    },
  ),
  spawned(
    "domains-ssl/no-force-text",
    `scripts domains ssl plain.example.org ${ALPHA} --no-force-ssl`,
    "--no-force-ssl in text: the issued line does not say HTTPS was forced.",
    { api: (fake) => fake.state.certificateRefused.clear() },
  ),
  spawned(
    "domains-remove/system-hostname-no-force",
    `scripts domains remove alpha-zone.b-cdn.test ${ALPHA}`,
    "A system hostname is refused before the confirmation is: with no --force and no terminal the message is the hostname's, not the prompt's.",
  ),
  spawned(
    "domains-list/zero-id-logged-out",
    "scripts domains list 0",
    "Login is checked before the id is looked at.",
    { auth: "none" },
  ),
  spawned(
    "domains-remove/pull-zone-word",
    `scripts domains remove plain.example.org ${ALPHA} --pull-zone abc --force`,
    "--pull-zone given a word is refused by the parser: nothing is read and nothing removed.",
  ),
];
