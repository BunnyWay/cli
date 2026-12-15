import { Progress } from "@bunny.net/effect-kit";
// TODO(effect-migration): the pull zone and custom domain helpers below take the old core client.
import { createCoreClient } from "@bunny.net/openapi-client";
import { Effect, Either } from "effect";
import { call } from "@/catalogue/operation.ts";
import {
  type StorageZoneModel,
  toSafeStorageZone,
} from "@/commands/storage/api.ts";
import { StorageRefused, storage } from "@/commands/storage/commands.ts";
import {
  CLIENT_FORMATS,
  type ClientFormat,
  CONNECTION_TYPES,
  type ConnectionType,
  clientType,
  connectionFor,
  connectionJson,
  hasSecret,
  offerConnectionEnv,
  pickClient,
  pickConnectionType,
  printConnection,
  type StorageConnection,
} from "@/commands/storage/connection.ts";
import {
  DEFAULT_MAIN_REGION,
  mainRegionChoices,
  normalizeReplicationRegions,
  replicationChoices,
  SSD_PRIMARY_REGION,
  suggestedReplicationRegions,
  ZONE_TIER_CHOICES,
  type ZoneTierChoice,
  zoneTierValue,
} from "@/commands/storage/constants.ts";
import { fetchStorageRegions } from "@/commands/storage/regions-api.ts";
import { isS3Enabled } from "@/commands/storage/s3.ts";
import {
  getZone,
  linkedZone,
  writeStorageManifest,
} from "@/commands/storage/zones.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag, list, positional } from "@/core/cli-spec/spec.ts";
// TODO(effect-migration): builds the old core client for the pull zone and custom domain helpers.
import { clientOptions } from "@/core/client-options.ts";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy, type LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { examplesUrl } from "@/core/examples.ts";
import { formatKeyValue } from "@/core/format.ts";
// TODO(effect-migration): pull zone creation (the Effect client decodes its 201 as empty) and hostname helpers shared with sites.
import {
  addHostname,
  createPullZone,
  normalizeHostname,
  systemHostname,
} from "@/core/hostnames/client.ts";
// TODO(effect-migration): the interactive custom domain flow (DNS, SSL) shared with sites.
import { setupHostname } from "@/core/hostnames/flow.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import { zoneDetailRows } from "./details.ts";

interface ZoneCreateArgs {
  name?: string;
  region?: string;
  tier?: ZoneTierChoice;
  s3?: boolean;
  replication?: ReadonlyArray<string>;
  pullZone?: boolean;
  pullZoneName?: string;
  domain?: string;
  link?: boolean;
  connection?: ConnectionType;
  format?: ClientFormat;
  saveEnv?: boolean;
  force?: boolean;
}

interface PullZoneResult {
  readonly id?: number;
  readonly name?: string | null;
  readonly url?: string;
}

// The client is built outside a promise: a thenable client would be awaited away.
const legacyClient = (args: GlobalArgs) =>
  Effect.map(
    fromLegacy(() => resolveConfig(args.profile, args.apiKey, args.verbose)),
    (config) => createCoreClient(clientOptions(config, args.verbose)),
  );

/** The zone as created usually carries its password; read it back when it does not. */
const zoneWithPassword = (zone: StorageZoneModel) =>
  zone.Password || !zone.Id ? Effect.succeed(zone) : getZone(zone.Id);

// S3 support is create-time only, so credentials for a zone without it can never work.
const warnUnusableS3 = (zone: StorageZoneModel, type: ConnectionType) =>
  Effect.gen(function* () {
    if (type === "s3" && !isS3Enabled(zone)) {
      const output = yield* Output;
      yield* output.warn(
        `S3 is not enabled on ${zone.Name}, so these credentials will not work.`,
      );
    }
  });

/** Name, tier, S3, main region and replication: each a flag, else asked when somebody can answer. All are permanent but replication, which only grows. */
const zoneInput = (args: ZoneCreateArgs, interactive: boolean) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const prompt = yield* Prompt;

    // Region, tier, and replication all drive storage pricing, so flag it up front.
    if (
      interactive &&
      (args.region === undefined ||
        args.tier === undefined ||
        args.replication === undefined)
    ) {
      yield* output.dim(
        "Region, tier, and replication all affect storage pricing.",
      );
    }

    let name = args.name;
    if (!name && interactive) {
      name = yield* prompt.text({ message: "Storage zone name:" });
    }
    if (!name) {
      return yield* new StorageRefused({
        message: "A storage zone name is required.",
      });
    }

    // Asked before the region because Edge (SSD) fixes it. Neither can change later.
    let tier = args.tier;
    if (!tier && interactive) {
      tier = yield* prompt.select<ZoneTierChoice>({
        message: "Storage tier:",
        choices: [
          {
            title: "Standard (HDD)",
            description: "Lower cost, any primary region",
            value: "hdd",
          },
          {
            title: "Edge (SSD)",
            description: `Faster reads, higher cost, ${SSD_PRIMARY_REGION} only`,
            value: "ssd",
          },
        ],
      });
    }

    let s3 = args.s3;
    if (s3 === undefined && interactive) {
      yield* output.dim("S3 compatibility cannot be turned on later.");
      s3 = yield* prompt.offer({
        message: "Enable S3 compatibility?",
        initial: true,
      });
    }
    const scope = { tier, s3 };
    const rows = yield* fetchStorageRegions;

    let region = args.region;
    if (tier === "ssd") {
      // The API would rewrite this to DE without saying so.
      if (region && region.toUpperCase() !== SSD_PRIMARY_REGION) {
        return yield* new StorageRefused({
          message: `The Edge (SSD) tier is only available with ${SSD_PRIMARY_REGION} as the main region, but --region ${region} was given.`,
          hint: `Drop --region to use ${SSD_PRIMARY_REGION}, or pass --tier hdd to keep ${region.toUpperCase()}.`,
        });
      }
      region = SSD_PRIMARY_REGION;
      if (interactive) {
        yield* output.dim(
          `Edge (SSD) zones are always stored in ${SSD_PRIMARY_REGION} first. Replication can still span other regions.`,
        );
      }
    } else if (!region && interactive) {
      const choices = mainRegionChoices(rows, scope);
      region = yield* prompt.select({
        message: "Main region:",
        choices: choices.map((r) => ({
          title: `${r.name} (${r.code})`,
          value: r.code,
        })),
        initial: Math.max(
          0,
          choices.findIndex((r) => r.code === DEFAULT_MAIN_REGION),
        ),
      });
    }
    if (!region) {
      return yield* new StorageRefused({
        message: "A region is required.",
        hint: "Pass --region with a region code (e.g. DE, NY, LA).",
      });
    }
    region = region.toUpperCase();

    const allowedMain = mainRegionChoices(rows, scope);
    if (!allowedMain.some((r) => r.code === region)) {
      return yield* new StorageRefused({
        message: `${region} cannot be the main region of ${s3 ? "an S3" : "a"} storage zone.`,
        hint: `Available main regions: ${allowedMain.map((r) => r.code).join(", ")}.`,
      });
    }

    let replication = args.replication;
    if (replication === undefined && interactive) {
      const suggested = suggestedReplicationRegions(rows, scope);
      replication = yield* prompt.multiselect({
        message:
          "Replication regions (each adds storage cost; space to toggle):",
        choices: replicationChoices(rows, region, scope).map((r) => ({
          title: `${r.name} (${r.code})`,
          value: r.code,
          selected: suggested.includes(r.code),
        })),
      });
    }
    const mainRegion = region;
    const replicationCodes = replication
      ? yield* fromLegacy(() =>
          normalizeReplicationRegions(
            rows,
            replication ?? [],
            mainRegion,
            scope,
          ),
        )
      : [];

    return { name, tier, s3, region: mainRegion, replicationCodes };
  });

/** `bunny storage zones create [name]`: the zone, then optionally a pull zone, a custom domain, a link and its connection details. */
export const storageZoneCreateLeaf = toLeaf(
  storage.nativeFlow<ZoneCreateArgs>()({
    command: "create [name]",
    aliases: ["add"],
    describe: "Create a new storage zone.",
    examples: [
      [
        "$0 storage zones create",
        "Interactive: prompts for name, tier, region, and S3",
      ],
      [
        "$0 storage zones create my-zone --region DE",
        "Create a zone in Frankfurt",
      ],
      [
        "$0 storage zones create my-zone --region NY --replication LA",
        "Create a zone with replication regions",
      ],
      [
        "$0 storage zones create my-zone --tier ssd --s3",
        "Create an SSD zone (always DE) with S3-compatible access",
      ],
      [
        "$0 storage zones create my-zone --region DE --pull-zone",
        "Also create a pull zone to serve the files on the web",
      ],
      [
        "$0 storage zones create my-zone --region DE --domain cdn.example.com",
        "Create a pull zone and add a custom domain to it",
      ],
      [
        "$0 storage zones create my-zone --region DE --connection http --save-env --link",
        "Link this directory and save the connection details to .env",
      ],
      [
        "$0 storage zones create my-zone --region DE --force",
        "Create without any prompts",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { domain, format, connection, output } = args;
        // A custom domain needs a pull zone to attach to, so the flags can't conflict.
        if (domain !== undefined && args.pullZone === false) {
          return yield* new StorageRefused({
            message:
              "--domain requires a pull zone, but --no-pull-zone was given.",
            hint: "Drop --no-pull-zone, or remove --domain to create the zone without one.",
          });
        }
        // --format only makes sense for the protocol it configures, as in `zones credentials`.
        if (format && connection && clientType(format) !== connection) {
          return yield* new StorageRefused({
            message: `--format ${format} is ${clientType(format)} config, but --connection ${connection} was given.`,
            hint: `Drop --format, or pass --connection ${clientType(format)}.`,
          });
        }
        const requestedType =
          connection ?? (format ? clientType(format) : undefined);
        if (requestedType === "s3" && args.s3 === false) {
          return yield* new StorageRefused({
            message:
              "--connection s3 needs S3 compatibility, but --no-s3 was given.",
            hint: "Drop --no-s3, or pass --connection http or --connection ftp.",
          });
        }

        const interactivity = yield* Interactivity;
        // JSON output, non-TTY, and --force all stay non-interactive; values must come from flags.
        const interactive =
          (yield* interactivity.canPrompt(output)) && !args.force;
        // Only the interactive flow can still pick a protocol, so elsewhere this would be a silent no-op.
        if (args.saveEnv && !requestedType && !interactive) {
          return yield* new StorageRefused({
            message: "--save-env needs connection details to save.",
            hint: "Pass --connection http, ftp, or s3 (or --format).",
          });
        }

        const input = yield* zoneInput(args, interactive);
        const out = yield* Output;
        const prompt = yield* Prompt;

        // Replicas can't be removed once added, so confirm before creating a zone with any.
        if (input.replicationCodes.length > 0) {
          const confirmed = yield* gateUnlessForced(
            args.force,
            `Add replication region(s) ${input.replicationCodes.join(", ")}? They cannot be removed once added.`,
          );
          if (!confirmed) {
            yield* out.log("Cancelled.");
            return { cancelled: true };
          }
        }

        const created = (yield* Progress.step("Creating storage zone...")(
          call("storage.zones.add", {
            body: {
              Name: input.name,
              Region: input.region,
              ReplicationRegions: input.replicationCodes.length
                ? input.replicationCodes
                : null,
              // Omitted when unset so the API keeps applying its own defaults.
              ...(input.tier ? { ZoneTier: zoneTierValue(input.tier) } : {}),
              ...(input.s3 === undefined
                ? {}
                : { StorageZoneType: input.s3 ? 1 : 0 }),
            },
          }),
        )) as StorageZoneModel | undefined;
        const zoneId = created?.Id;
        const zoneName = input.name;

        // A storage zone only holds files; a pull zone serves them on the web, and a custom domain attaches to it.
        let shouldCreatePullZone =
          args.pullZone ?? (domain !== undefined || undefined);
        if (shouldCreatePullZone === undefined && interactive && zoneId) {
          shouldCreatePullZone = yield* prompt.offer({
            message: `Make ${zoneName} available on the web? This creates a pull zone (bunny's CDN layer) in front of it.`,
          });
        }

        let pullZone: PullZoneResult | undefined;
        if (shouldCreatePullZone && zoneId) {
          const client = yield* legacyClient(args);
          const pz = yield* Progress.step("Creating pull zone...")(
            fromLegacy(() =>
              createPullZone(client, args.pullZoneName ?? zoneName, zoneId),
            ),
          );
          const host = systemHostname(pz.Hostnames);
          pullZone = {
            id: pz.Id,
            name: pz.Name,
            url: host ? `https://${host}` : undefined,
          };
        }

        if (output === "json") {
          // No DNS or SSL prompts here; SSL is issued later via `domains ssl` once DNS points at bunny.
          let customDomain:
            | { domain: string; cnameTarget?: string; error?: string }
            | undefined;
          if (domain) {
            const host = normalizeHostname(domain);
            const pullZoneId = pullZone?.id;
            if (pullZoneId) {
              const client = yield* legacyClient(args);
              const added = yield* Effect.either(
                fromLegacy(() => addHostname(client, pullZoneId, host)),
              );
              customDomain = Either.isRight(added)
                ? { domain: host, cnameTarget: added.right.cnameTarget }
                : { domain: host, error: added.left.message };
            } else {
              customDomain = {
                domain: host,
                error: "Pull zone was not created; cannot attach the domain.",
              };
            }
          }

          const linked = args.link === true && Boolean(created);
          if (linked && created) yield* writeStorageManifest(created);

          let conn: StorageConnection | undefined;
          let connJson: Record<string, string> | undefined;
          if (requestedType && created) {
            const zone = yield* zoneWithPassword(created);
            yield* warnUnusableS3(zone, requestedType);
            const made = yield* connectionFor(zone, requestedType, {
              cdnUrl: pullZone?.url,
            });
            conn = made;
            // A requested --format is still honoured here, as a config string beside the fields.
            connJson = yield* fromLegacy(() =>
              connectionJson(made, {
                client: format ? { zone, format } : undefined,
              }),
            );
            // Asked for explicitly, so the JSON carries the secret in full.
            if (hasSecret(made)) {
              yield* out.warn("Treat these credentials like a password.");
            }
          }

          const savedToEnv = conn
            ? yield* offerConnectionEnv(conn, {
                saveEnv: args.saveEnv,
                interactive: false,
              })
            : false;

          return {
            ...(created ? toSafeStorageZone(created) : { Name: zoneName }),
            PullZone: pullZone ?? null,
            CustomDomain: customDomain ?? null,
            Linked: linked,
            Connection: connJson ?? null,
            SavedToEnv: savedToEnv,
          };
        }

        yield* out.success(
          zoneId
            ? `Created storage zone ${zoneName} (ID: ${zoneId}).`
            : `Created storage zone ${zoneName}.`,
        );
        if (created) {
          yield* out.log();
          yield* out.log(
            formatKeyValue(
              zoneDetailRows(created, { usage: false, cdnUrl: pullZone?.url }),
              output,
            ),
          );
          yield* out.log();
        }
        if (pullZone) {
          yield* out.success(`Created pull zone ${pullZone.name}.`);
          if (pullZone.url) {
            yield* out.info(`Files are now served at ${pullZone.url}`);
          }
        }

        let domainFailure: LegacyFailure | undefined;
        const pullZoneId = pullZone?.id;
        if (pullZoneId) {
          let customDomain = domain;
          if (
            customDomain === undefined &&
            interactive &&
            (yield* prompt.offer({ message: "Add a custom domain?" }))
          ) {
            customDomain = yield* prompt.text({
              message: "Domain (e.g. cdn.example.com):",
            });
          }
          if (customDomain) {
            const host = normalizeHostname(customDomain);
            const client = yield* legacyClient(args);
            const outcome = yield* Effect.either(
              fromLegacy(() =>
                setupHostname({
                  coreClient: client,
                  pullZoneId,
                  domain: host,
                  sslHint: `bunny storage zones domains ssl ${host} ${zoneName}`,
                  retryHint: `bunny storage zones domains add ${host} ${zoneName}`,
                  forceSsl: true,
                  interactive,
                  verbose: args.verbose,
                }),
              ),
            );
            // The zone is already created, so finish the requested follow-ups before failing.
            if (Either.isLeft(outcome)) domainFailure = outcome.left;
          }
        }

        if (created) {
          const existing = yield* linkedZone;
          let shouldLink = args.link;
          if (shouldLink === undefined && interactive) {
            shouldLink = yield* prompt.offer({
              message:
                existing.id && existing.id !== zoneId
                  ? `Link this directory to ${zoneName}? (replaces the existing link to ${existing.name ?? existing.id})`
                  : `Link this directory to ${zoneName}?`,
            });
          }
          if (shouldLink) {
            yield* writeStorageManifest(created);
            yield* out.success(
              `Linked this directory to storage zone ${zoneName}.`,
            );
          }

          let connectionType = requestedType;
          let toolFormat = format;
          if (
            connectionType === undefined &&
            interactive &&
            (yield* prompt.offer({ message: "Show connection details?" }))
          ) {
            connectionType = yield* pickConnectionType(created);
            toolFormat = yield* pickClient(connectionType);
          }

          if (connectionType) {
            const zone = yield* zoneWithPassword(created);
            yield* warnUnusableS3(zone, connectionType);
            const conn = yield* connectionFor(zone, connectionType, {
              cdnUrl: pullZone?.url,
            });
            yield* printConnection(zone, conn, { output, format: toolFormat });
            yield* offerConnectionEnv(conn, {
              saveEnv: args.saveEnv,
              interactive,
            });
          }

          yield* out.dim(
            `  Upload files:  bunny storage files upload <file> -z ${zoneName}`,
          );
          yield* out.dim(
            `  Credentials:   bunny storage zones credentials ${zoneName}`,
          );
          yield* out.dim(`  Examples:      ${examplesUrl("storage")}`);
        }

        if (domainFailure) return yield* Effect.fail(domainFailure);
        return { created: true };
      }),
    json: (document) => document,
    errors: {},
  }),
  {
    positionals: {
      name: positional.string("name", "Name for the new storage zone"),
    },
    flags: {
      region: flag.string(
        "region",
        "Main storage region code (e.g. DE, NY, LA)",
      ),
      tier: {
        ...flag.string("tier", "Storage tier: hdd (Standard) or ssd (Edge)"),
        choices: ZONE_TIER_CHOICES,
      },
      s3: flag.boolean("s3", "Enable S3-compatible API access on the zone"),
      replication: list.flag(
        "replication",
        "Replication region codes (comma-separated or repeated)",
      ),
      pullZone: flag.boolean(
        "pull-zone",
        "Create a pull zone to serve the storage zone over the web",
      ),
      pullZoneName: flag.string(
        "pull-zone-name",
        "Name for the pull zone (defaults to the storage zone name)",
      ),
      domain: flag.string(
        "domain",
        "Custom domain to add to the pull zone (implies --pull-zone)",
      ),
      link: flag.boolean(
        "link",
        "Link this directory to the new zone (skips prompt). Use --no-link to skip without prompting.",
      ),
      connection: {
        ...flag.string(
          "connection",
          "Show connection details for http (HTTP API), ftp, or s3",
        ),
        choices: CONNECTION_TYPES,
      },
      format: {
        ...flag.string(
          "format",
          "Emit client config (sdk, rclone, aws, s3cmd, env) instead of the table",
        ),
        choices: CLIENT_FORMATS,
      },
      saveEnv: flag.boolean(
        "save-env",
        "Save the connection details to .env (needs --connection)",
      ),
      force: flag.boolean(
        "force",
        "Skip prompts and confirmations (use flag values only)",
        { alias: "f" },
      ),
    },
  },
);
