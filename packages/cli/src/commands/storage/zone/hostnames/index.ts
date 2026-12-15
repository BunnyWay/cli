import { Progress } from "@bunny.net/effect-kit";
// TODO(effect-migration): the hostname helpers below take the old core client.
import { createCoreClient } from "@bunny.net/openapi-client";
import { Effect, Either, Option } from "effect";
import type { StorageZoneModel } from "@/commands/storage/api.ts";
import { StorageRefused, storage } from "@/commands/storage/commands.ts";
import { resolveZone } from "@/commands/storage/zones.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
// TODO(effect-migration): builds the old core client for the hostname helpers.
import { clientOptions } from "@/core/client-options.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { formatTable } from "@/core/format.ts";
// TODO(effect-migration): the pull zone hostname calls shared with sites; they go when core/hostnames moves to Effect.
import {
  addHostname,
  enableSsl,
  fetchPullZoneHostnames,
  hostnameUrl,
  normalizeHostname,
  toSafeHostname,
} from "@/core/hostnames/client.ts";
import {
  hostnameErrors,
  hostnameTarget,
  offerBunnyDnsThenSsl,
  offerWaitThenSsl,
  printSslHint,
  setupFailureMessage,
} from "@/core/hostnames/flow.ts";
import { reportIssued } from "@/core/hostnames/https-check.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";

interface TargetArgs {
  zone?: string;
  pullZone?: number;
}

const COMMAND_PATH = "storage zones domains";

const targetSpecs = {
  zone: positional.string("zone", "Storage zone name or ID"),
};
const pullZoneFlag = flag.number(
  "pull-zone",
  "Pull zone ID (required if the storage zone has multiple)",
);

const errorText = (thrown: unknown) =>
  thrown instanceof Error ? thrown.message : String(thrown);

/** Run old-stack code whose every throw is a message to report, not a defect. */
const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: errorText });

// Pick the storage zone's pull zone; require --pull-zone when several exist.
const pullZoneOf = (zone: StorageZoneModel, wanted?: number) =>
  Effect.gen(function* () {
    const zones = zone.PullZones ?? [];
    if (wanted != null) {
      if (!zones.some((z) => z.Id === wanted)) {
        return yield* new StorageRefused({
          message: `Pull zone ${wanted} is not linked to storage zone ${zone.Name}.`,
        });
      }
      return wanted;
    }
    if (zones.length === 0) {
      return yield* new StorageRefused({
        message: `Storage zone ${zone.Name} has no pull zone.`,
        hint: "The CLI only creates one during `zones create --pull-zone`; for an existing zone, create a pull zone with it as the origin in the dashboard (https://dash.bunny.net/cdn/add).",
      });
    }
    if (zones.length > 1) {
      return yield* new StorageRefused({
        message: "Storage zone has multiple pull zones.",
        hint: `Pass --pull-zone <id> to choose one: ${zones.map((z) => `${z.Id} (${z.Name})`).join(", ")}`,
      });
    }
    const id = zones[0]?.Id;
    if (id == null)
      return yield* new StorageRefused({
        message: "Linked pull zone has no ID.",
      });
    return id;
  });

// The client is built outside a promise: a thenable client would be awaited away.
const legacyClient = (args: GlobalArgs) =>
  Effect.map(
    fromLegacy(() => resolveConfig(args.profile, args.apiKey, args.verbose)),
    (config) => createCoreClient(clientOptions(config, args.verbose)),
  );

/** Explicit ref, else the linked zone, else a picker; then its pull zone and an old core client for the hostname helpers. */
const resolveTarget = (args: TargetArgs & GlobalArgs) =>
  Effect.gen(function* () {
    const zone = yield* resolveZone(args.zone, {
      output: args.output,
      offerLink: true,
    });
    const pullZoneId = yield* pullZoneOf(zone, args.pullZone);
    const coreClient = yield* legacyClient(args);
    return { pullZoneId, coreClient };
  });

/** The targeting the user typed, echoed into follow-up hints so they keep the same scope. */
const targetSuffix = (args: TargetArgs) => {
  const parts = [
    ...(args.zone != null ? [args.zone] : []),
    ...(args.pullZone != null ? [`--pull-zone ${args.pullZone}`] : []),
  ];
  return parts.length ? ` ${parts.join(" ")}` : "";
};

const domainOf = (value: string | undefined) =>
  Effect.gen(function* () {
    const hostname = normalizeHostname(value ?? "");
    if (!hostname)
      return yield* new StorageRefused({ message: "A domain is required." });
    return hostname;
  });

interface AddArgs extends TargetArgs {
  domain?: string;
  ssl?: boolean;
  forceSsl?: boolean;
  wait?: boolean;
}

interface AddDocument {
  readonly hostname: string;
  readonly pullZoneId: number;
  readonly cnameTarget: string | null;
  readonly ssl: boolean;
  readonly forceSSL: boolean;
  readonly sslError: string | null;
  readonly failed: boolean;
}

/** `bunny storage zones domains add <domain> [zone]`. */
export const storageDomainAddLeaf = toLeaf(
  storage.nativeFlow<AddArgs>()({
    command: "add <domain> [zone]",
    describe: "Add a custom domain to a pull zone.",
    examples: [
      [`$0 ${COMMAND_PATH} add shop.example.com`, "Add a domain (no SSL)"],
      [
        `$0 ${COMMAND_PATH} add shop.example.com --ssl`,
        "Add and request SSL now",
      ],
      [
        `$0 ${COMMAND_PATH} add shop.example.com --wait`,
        "Add, wait for DNS, then enable HTTPS",
      ],
      [
        `$0 ${COMMAND_PATH} add shop.example.com my-zone`,
        "Target an explicit zone",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const hostname = yield* domainOf(args.domain);
        const requestSsl = args.ssl === true;
        const force = args.forceSsl !== false;
        const interactivity = yield* Interactivity;
        const interactive = yield* interactivity.canPrompt(args.output);
        const output = yield* Output;
        const { pullZoneId, coreClient } = yield* resolveTarget(args);

        const added = yield* Progress.step(`Adding ${hostname}...`)(
          fromLegacy(() => addHostname(coreClient, pullZoneId, hostname)),
        );
        const cnameTarget = added.cnameTarget;

        let sslIssued = false;
        let sslError: string | undefined;
        if (requestSsl) {
          const issued = yield* Progress.step(
            "Requesting free SSL certificate...",
          )(
            Effect.either(
              attempt(() =>
                enableSsl(
                  coreClient,
                  pullZoneId,
                  hostname,
                  force,
                  added.hostnames,
                ),
              ),
            ),
          );
          if (Either.isRight(issued)) sslIssued = true;
          else sslError = issued.left;
        }

        const sslHint = `bunny ${COMMAND_PATH} ssl ${hostname}${targetSuffix(args)}`;
        const waitFor = (target: string) => ({
          ...hostnameTarget(pullZoneId, hostname),
          forceSsl: force,
          sslHint,
          cnameTarget: target,
        });
        // A requested certificate that failed to issue is a command error, like `ssl`.
        const sslFailed = requestSsl && sslError != null;

        // Only JSON exits 1 for a wanted certificate that did not issue; text reports it in words.
        const document = (json = false): AddDocument => {
          const sslWanted =
            requestSsl || (args.wait === true && cnameTarget != null);
          return {
            hostname,
            pullZoneId,
            cnameTarget: cnameTarget ?? null,
            ssl: sslIssued,
            forceSSL: sslIssued && force,
            sslError: sslError ?? null,
            failed: json && sslWanted && !sslIssued,
          };
        };

        if (args.output === "json") {
          // With --wait, finish the DNS/SSL flow first so the JSON reflects the real certificate outcome.
          if (cnameTarget && args.wait === true && !sslIssued) {
            const waited = yield* Effect.either(
              offerWaitThenSsl({
                ...waitFor(cnameTarget),
                assumeYes: true,
                json: true,
              }),
            );
            if (Either.isRight(waited)) {
              sslIssued = waited.right;
              if (sslIssued) sslError = undefined;
            } else {
              sslError = setupFailureMessage(waited.left);
            }
          }
          return document(true);
        }

        yield* added.alreadyAttached
          ? output.info(
              `${hostname} is already on pull zone ${pullZoneId}; finishing setup.`,
            )
          : output.success(`Added ${hostname} to pull zone ${pullZoneId}.`);

        if (sslIssued) {
          yield* output.log();
          yield* reportIssued(hostname, force);
          return document();
        }

        // Offer to wait for DNS and finish HTTPS in one go (or just do it with --wait).
        const offerWait =
          cnameTarget != null && (args.wait === true || interactive);
        if (sslFailed && offerWait) {
          yield* output.warn(`Couldn't issue a certificate yet: ${sslError}`);
          yield* output.dim("  This is normal until DNS propagates.");
        }

        // If the domain is on Bunny DNS, offer to add the record (prompted) so SSL can issue right away.
        if (cnameTarget && interactive) {
          const issued = yield* offerBunnyDnsThenSsl({
            ...waitFor(cnameTarget),
            verbose: args.verbose,
          });
          if (Option.isSome(issued)) return document();
        }

        if (cnameTarget) {
          yield* output.log();
          yield* output.log("Point your DNS at bunny.net to activate it:");
          yield* output.accent(`  CNAME  ${hostname}  →  ${cnameTarget}`);
        }
        yield* output.log();

        if (cnameTarget && offerWait) {
          yield* offerWaitThenSsl({
            ...waitFor(cnameTarget),
            assumeYes: args.wait === true,
          });
          return document();
        }

        if (sslFailed) {
          return yield* new StorageRefused({
            message: `Couldn't issue a certificate for ${hostname} yet: ${sslError}`,
            hint: `This is normal until DNS propagates. Once it's live, run: ${sslHint}`,
          });
        }
        yield* printSslHint(sslHint);
        return document();
      }),
    json: ({ failed: _failed, ...document }) => document,
    // Under JSON the whole result prints, then a wanted certificate that did not issue exits 1.
    exitCode: (document) => (document.failed ? 1 : 0),
    errors: hostnameErrors,
  }),
  {
    positionals: {
      domain: {
        ...positional.string(
          "domain",
          "Custom domain to add (e.g. shop.example.com)",
        ),
        required: true,
      },
      ...targetSpecs,
    },
    flags: {
      ssl: flag.boolean(
        "ssl",
        "Issue a free SSL certificate now and force HTTPS (requires DNS to already point at bunny.net)",
      ),
      forceSsl: {
        ...flag.boolean(
          "force-ssl",
          "Force HTTP→HTTPS when issuing SSL (default: true). Use --no-force-ssl to keep HTTP.",
        ),
        default: true,
      },
      wait: flag.boolean(
        "wait",
        "Wait for DNS to point at bunny.net (up to 10 minutes), then issue SSL automatically",
      ),
      pullZone: pullZoneFlag,
    },
  },
);

interface SslArgs extends TargetArgs {
  domain?: string;
  forceSsl?: boolean;
}

/** `bunny storage zones domains ssl <domain> [zone]`. */
export const storageDomainSslLeaf = toLeaf(
  storage.native<SslArgs>()({
    command: "ssl <domain> [zone]",
    describe: "Request a free SSL certificate for a custom domain.",
    examples: [
      [
        `$0 ${COMMAND_PATH} ssl shop.example.com`,
        "Issue a free certificate and force HTTPS",
      ],
      [
        `$0 ${COMMAND_PATH} ssl shop.example.com --no-force-ssl`,
        "Issue without forcing HTTPS",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const hostname = yield* domainOf(args.domain);
        const target = yield* resolveTarget(args);
        return { ...target, hostname, force: args.forceSsl !== false };
      }),
    program: ({ coreClient, pullZoneId, hostname, force }) =>
      Progress.step("Requesting free SSL certificate...")(
        Effect.tryPromise({
          try: () => enableSsl(coreClient, pullZoneId, hostname, force),
          // A refusal of ours (not on the zone) keeps its own words; anything else is a failed issue.
          catch: (err) =>
            err instanceof UserError
              ? new StorageRefused({
                  message: err.message,
                  ...(err.hint ? { hint: err.hint } : {}),
                })
              : new StorageRefused({
                  message: `Couldn't issue a certificate for ${hostname}: ${errorText(err)}`,
                  hint: "Make sure the domain's DNS points at bunny.net, then try again.",
                }),
        }),
      ).pipe(Effect.as({ hostname, pullZoneId, ssl: true, forceSSL: force })),
    render: () => Effect.void,
    // The HTTPS check runs a spinner, which `render` cannot.
    after: (result) => reportIssued(result.hostname, result.forceSSL),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      domain: {
        ...positional.string(
          "domain",
          "Custom domain to secure (e.g. shop.example.com)",
        ),
        required: true,
      },
      ...targetSpecs,
    },
    flags: {
      forceSsl: {
        ...flag.boolean(
          "force-ssl",
          "Force HTTP→HTTPS after issuing the certificate (default: true). Use --no-force-ssl to keep HTTP.",
        ),
        default: true,
      },
      pullZone: pullZoneFlag,
    },
  },
);

/** `bunny storage zones domains list [zone]`. */
export const storageDomainListLeaf = toLeaf(
  storage.native<TargetArgs>()({
    command: "list [zone]",
    aliases: ["ls"],
    describe: "List the domains on a pull zone.",
    examples: [
      [`$0 ${COMMAND_PATH} list`, "List domains"],
      [`$0 ${COMMAND_PATH} list --output json`, "JSON output"],
    ],
    prepare: resolveTarget,
    program: ({ coreClient, pullZoneId }) =>
      Progress.step("Fetching hostnames...")(
        fromLegacy(() => fetchPullZoneHostnames(coreClient, pullZoneId)),
      ),
    render: (hostnames, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (hostnames.length === 0)
          return yield* output.info("No domains found.");
        yield* output.log(
          formatTable(
            ["Domain", "Type", "SSL", "Force SSL"],
            hostnames.map((h) => [
              hostnameUrl(h.Value ?? "", {
                hasCertificate: h.HasCertificate,
                forceSSL: h.ForceSSL,
              }),
              h.IsSystemHostname ? "System" : "Custom",
              h.HasCertificate ? "Yes" : "No",
              h.ForceSSL ? "Yes" : "No",
            ]),
            args.output,
          ),
        );
      }),
    json: (hostnames) => hostnames.map(toSafeHostname),
    errors: {},
  }),
  { positionals: targetSpecs, flags: { pullZone: pullZoneFlag } },
);

interface RemoveArgs extends TargetArgs {
  domain?: string;
  force?: boolean;
}

/** `bunny storage zones domains remove <domain> [zone]`. */
export const storageDomainRemoveLeaf = toLeaf(
  storage.native<RemoveArgs>()({
    command: "remove <domain> [zone]",
    aliases: ["rm"],
    describe: "Remove a custom domain from a pull zone.",
    examples: [
      [`$0 ${COMMAND_PATH} remove shop.example.com`, "Remove a custom domain"],
      [
        `$0 ${COMMAND_PATH} remove shop.example.com --force`,
        "Skip confirmation",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const hostname = yield* domainOf(args.domain);
        const { coreClient, pullZoneId } = yield* resolveTarget(args);
        const hostnames = yield* Progress.step("Fetching hostnames...")(
          fromLegacy(() => fetchPullZoneHostnames(coreClient, pullZoneId)),
        );
        const match = hostnames.find(
          (h) => (h.Value ?? "").toLowerCase() === hostname.toLowerCase(),
        );
        if (!match) {
          return yield* new StorageRefused({
            message: `Domain "${hostname}" is not on pull zone ${pullZoneId}.`,
          });
        }
        if (match.IsSystemHostname) {
          return yield* new StorageRefused({
            message: `"${hostname}" is a bunny.net system hostname and cannot be removed.`,
          });
        }
        yield* requireConfirmable(args, {
          message: `Removing ${hostname} needs a confirmation prompt.`,
          hint: "Re-run with --force to remove it non-interactively.",
        });
        if (!args.force) {
          const prompt = yield* Prompt;
          if (!(yield* prompt.gate({ message: `Remove ${hostname}?` })))
            return Declined;
        }
        return { coreClient, pullZoneId, hostname };
      }),
    program: ({ coreClient, pullZoneId, hostname }) =>
      Progress.step(`Removing ${hostname}...`)(
        fromLegacy(() =>
          coreClient.DELETE("/pullzone/{id}/removeHostname", {
            params: { path: { id: pullZoneId } },
            body: { Hostname: hostname },
          }),
        ),
      ).pipe(Effect.as({ hostname, pullZoneId, removed: true })),
    render: ({ hostname }) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Removed ${hostname}.`),
      ),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      domain: {
        ...positional.string("domain", "Custom domain to remove"),
        required: true,
      },
      ...targetSpecs,
    },
    flags: {
      force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
      pullZone: pullZoneFlag,
    },
  },
);
