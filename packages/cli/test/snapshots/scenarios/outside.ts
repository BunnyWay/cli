import { IDS } from "@bunny.net/scripting/testing";
import { atTerminal, fault, spawned } from "./helpers.ts";

/**
 * Commands outside `bunny scripts`, chosen by what they share with it. Their
 * snapshots live under `__snapshots__/outside/` and must not change at all, feature
 * or presentation: the scope check fails on any diff there.
 *
 * - `storage zones domains` runs on `core/hostnames/commands.ts`, the code
 *   `scripts domains` stops using.
 * - Root and namespace help, and the completion script, show a command that
 *   was added, moved or re-described.
 * - One scenario per error class of `defineCommand`, on a command that is not
 *   a scripting one.
 *
 * Not covered, and why: `sites domains` beyond its help. A site's state lives
 * in a storage zone on another host with its own credential, which the fake
 * does not serve; that command shares `core/hostnames/commands.ts` with
 * `storage zones domains`, which is covered. The DNS zone linking that
 * `scripts create` can reach runs only at a terminal, after a lookup against
 * real resolvers.
 */
const NAMESPACES = [
  "apps",
  "auth",
  "config",
  "db",
  "dns",
  "pz",
  "registry",
  "sandbox",
  "sites",
  "sites domains",
  "sites domains add",
  "skills",
  "storage",
  "storage zones",
  "storage zones domains",
  "storage zones domains add",
  "storage zones domains list",
  "storage zones domains remove",
  "storage zones domains ssl",
  "stream",
];

const ZONE = "assets";

export const outsideScenarios = [
  spawned("outside/help-root", "--help", "The root help.", { auth: "none" }),
  spawned("outside/landing", "", "The bare command prints the landing page.", {
    auth: "none",
  }),
  spawned("outside/completion", "completion", "The shell completion script.", {
    auth: "none",
  }),
  ...NAMESPACES.map((name) =>
    spawned(
      `outside/help-${name.replaceAll(" ", "-")}`,
      `${name} --help`,
      `The help text of \`bunny ${name}\`.`,
      { auth: "none" },
    ),
  ),
  spawned(
    "outside/unknown-command",
    "scirpts list",
    "A mistyped top-level command.",
    { auth: "none" },
  ),

  // The hostnames commands, mounted on a storage zone.
  spawned(
    "outside/storage-domains-list",
    `storage zones domains list ${ZONE}`,
    "The shared list command, by zone name.",
  ),
  spawned(
    "outside/storage-domains-list-json",
    `storage zones domains list ${IDS.storageZone} --output json`,
    "The shared list document, by zone id.",
  ),
  spawned(
    "outside/storage-domains-add",
    `storage zones domains add new.example.net ${ZONE}`,
    "The shared add command without SSL.",
  ),
  spawned(
    "outside/storage-domains-add-json",
    `storage zones domains add new.example.net ${ZONE} --output json`,
    "The shared add document.",
  ),
  spawned(
    "outside/storage-domains-add-ssl-json",
    `storage zones domains add new.example.net ${ZONE} --ssl --output json`,
    "The shared add with a certificate.",
  ),
  spawned(
    "outside/storage-domains-add-ssl-refused",
    `storage zones domains add refused.example.net ${ZONE} --ssl`,
    "The shared add when issuance is refused: exit 1 with the SSL hint.",
    { api: (fake) => fake.state.certificateRefused.add("refused.example.net") },
  ),
  spawned(
    "outside/storage-domains-ssl-not-on-zone",
    `storage zones domains ssl elsewhere.example.net ${ZONE}`,
    "The shared ssl command on a hostname that is not on the zone.",
  ),
  spawned(
    "outside/storage-domains-remove-system",
    `storage zones domains remove stray-zone.b-cdn.test ${ZONE} --force`,
    "The shared remove command refuses a system hostname.",
  ),
  spawned(
    "outside/storage-domains-remove-no-force",
    `storage zones domains remove stray-zone.b-cdn.test ${ZONE} --output json`,
    "The shared remove command without --force.",
  ),
  spawned(
    "outside/storage-domains-no-zone",
    "storage zones domains list",
    "No zone and no terminal: an error.",
  ),
  atTerminal(
    "outside/storage-domains-remove-confirmed",
    `storage zones domains remove gone.example.net ${ZONE}`,
    [true],
    "The shared remove command, confirmed at a terminal.",
    {
      api: (fake) => {
        fake.state.pullZones.get(IDS.strayZone)?.Hostnames.push({
          Id: 6901,
          Value: "gone.example.net",
          ForceSSL: false,
          IsSystemHostname: false,
          IsManagedHostname: false,
          HasCertificate: false,
          Certificate: null,
          CertificateKey: null,
          CertificateKeyType: 0,
          CertificateProvisionType: 0,
        });
      },
    },
  ),

  // The error classes of `defineCommand`, on `dns zones list`.
  spawned(
    "outside/error-logged-out",
    "dns zones list",
    "A user error with a hint, in text.",
    { auth: "none" },
  ),
  spawned(
    "outside/error-logged-out-json",
    "dns zones list --output json",
    "A user error with a hint, under JSON.",
    { auth: "none" },
  ),
  spawned(
    "outside/error-401",
    "dns zones list --api-key not-a-known-key",
    "A 401: the rewritten message and the credential hint.",
    { auth: "none" },
  ),
  spawned(
    "outside/error-401-json",
    "dns zones list --output json",
    "A 401 under JSON, the key coming from the environment.",
    { api: fault({ method: "GET", path: "/dnszone", status: 401 }) },
  ),
  spawned(
    "outside/error-403-json",
    "dns zones list --output json",
    "A 403 under JSON.",
    { api: fault({ method: "GET", path: "/dnszone", status: 403 }) },
  ),
  spawned(
    "outside/error-validation",
    "dns zones list",
    "An API error with validation errors, in text.",
    {
      api: fault({
        method: "GET",
        path: "/dnszone",
        status: 422,
        contentType: "application/problem+json",
        body: {
          title: "Validation failed",
          detail: "The request is invalid.",
          errors: [{ field: "page", message: "must be positive" }],
        },
      }),
    },
  ),
  spawned(
    "outside/error-validation-json",
    "dns zones list --output json",
    "An API error with a field and validation errors, under JSON.",
    {
      api: fault({
        method: "GET",
        path: "/dnszone",
        status: 422,
        contentType: "application/problem+json",
        body: {
          title: "Validation failed",
          detail: "The request is invalid.",
          errors: [{ field: "page", message: "must be positive" }],
        },
      }),
    },
  ),
  spawned(
    "outside/error-unexpected",
    "dns zones list",
    "A bug (a body that is not the JSON it claims to be): exit 2, a fixed message. Under JSON the message is the engine's and differs by Bun version, so only text is pinned.",
    {
      api: fault({
        method: "GET",
        path: "/dnszone",
        status: 200,
        body: "{ not json",
        contentType: "application/json",
      }),
    },
  ),
  spawned(
    "outside/dns-zones-list-json",
    "dns zones list --output json",
    "A command outside scripting that succeeds, on the same core client.",
  ),
];
