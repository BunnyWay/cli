import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import type {
  StorageZoneModel,
  StorageZoneSettingsModel,
} from "@/commands/storage/api.ts";
import { StorageRefused, storage } from "@/commands/storage/commands.ts";
import {
  normalizeReplicationRegions,
  type RegionScope,
  replicationChoices,
  zoneTierChoice,
} from "@/commands/storage/constants.ts";
import { fetchStorageRegions } from "@/commands/storage/regions-api.ts";
import { isS3Enabled } from "@/commands/storage/s3.ts";
import { resolveZone } from "@/commands/storage/zones.ts";
import { flag, list, positional } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";

interface ZoneUpdateArgs {
  zone?: string;
  custom404Path?: string;
  rewrite404To200?: boolean;
  replication?: ReadonlyArray<string>;
  force?: boolean;
}

const FLAG_HINT =
  "Pass at least one of --custom-404-path, --rewrite-404-to-200, --replication.";

const hasAnyFlag = (args: ZoneUpdateArgs): boolean =>
  args.custom404Path !== undefined ||
  args.rewrite404To200 !== undefined ||
  args.replication !== undefined;

const zoneScope = (zone: StorageZoneModel): RegionScope => ({
  tier: zoneTierChoice(zone),
  s3: isS3Enabled(zone),
});

const upper = (codes: ReadonlyArray<string> | null | undefined) =>
  (codes ?? []).map((code) => code.toUpperCase());

const settingsFromFlags = (args: ZoneUpdateArgs, zone: StorageZoneModel) =>
  Effect.gen(function* () {
    const settings: StorageZoneSettingsModel = {};
    // The API ignores null; only an empty string clears the custom 404.
    if (args.custom404Path !== undefined)
      settings.Custom404FilePath = args.custom404Path;
    if (args.rewrite404To200 !== undefined)
      settings.Rewrite404To200 = args.rewrite404To200;
    const replication = args.replication;
    if (replication !== undefined) {
      const rows = yield* fetchStorageRegions;
      settings.ReplicationZones = yield* fromLegacy(() =>
        normalizeReplicationRegions(
          rows,
          replication,
          zone.Region ?? undefined,
          zoneScope(zone),
          zone.ReplicationRegions ?? [],
        ),
      );
    }
    return settings;
  });

const promptSettings = (zone: StorageZoneModel) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const prompt = yield* Prompt;
    const existing = upper(zone.ReplicationRegions);
    const rows = yield* fetchStorageRegions;
    if (existing.length)
      yield* output.dim(
        `Already replicated (permanent): ${existing.join(", ")}`,
      );
    const addable = replicationChoices(
      rows,
      zone.Region ?? undefined,
      zoneScope(zone),
    ).filter((region) => !existing.includes(region.code));

    const custom404Path = yield* prompt.text({
      message: "Custom 404 file path (blank for none):",
      initial: zone.Custom404FilePath ?? "",
    });
    const rewrite404To200 = yield* prompt.confirm({
      message: "Rewrite 404 to 200?",
      initial: zone.Rewrite404To200 ?? false,
    });
    const picked = addable.length
      ? yield* prompt.multiselect({
          message:
            "Add replication regions (permanent once added; space to toggle):",
          choices: addable.map((region) => ({
            title: `${region.name} (${region.code})`,
            value: region.code,
          })),
        })
      : [];

    // Omit ReplicationZones when nothing new was picked so the body leaves replication untouched.
    return {
      Custom404FilePath: custom404Path,
      Rewrite404To200: rewrite404To200,
      ReplicationZones: picked.length ? [...existing, ...picked] : undefined,
    } satisfies StorageZoneSettingsModel;
  });

/** `bunny storage zones update [zone]`: flags, or an editor when none are given; replication only ever grows. */
export const storageZoneUpdateLeaf = toLeaf(
  storage.nativeFlow<ZoneUpdateArgs>()({
    command: "update [zone]",
    describe: "Update a storage zone's settings.",
    examples: [
      ["$0 storage zones update my-zone", "Edit settings interactively"],
      [
        "$0 storage zones update my-zone --custom-404-path /404.html",
        "Set the custom 404 file non-interactively",
      ],
      [
        "$0 storage zones update my-zone --custom-404-path /index.html --rewrite-404-to-200",
        "Serve index.html with a 200 for unknown routes",
      ],
      [
        "$0 storage zones update my-zone --replication LA",
        "Add replication regions (they can't be removed later)",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const hasFlags = hasAnyFlag(args);
        const interactivity = yield* Interactivity;
        // JSON output, non-TTY, and --force all stay non-interactive; settings must come from flags.
        const interactive =
          (yield* interactivity.canPrompt(args.output)) && !args.force;
        if (!hasFlags && !interactive) {
          return yield* new StorageRefused({
            message: "No changes requested.",
            hint: FLAG_HINT,
          });
        }

        const zone = yield* resolveZone(args.zone, {
          output: args.output,
          force: args.force,
          offerLink: true,
        });
        // Flags take full precedence over the editor: a partial set of flags is a partial update.
        const settings: StorageZoneSettingsModel = hasFlags
          ? yield* settingsFromFlags(args, zone)
          : yield* promptSettings(zone);

        const output = yield* Output;
        if (settings.ReplicationZones) {
          const existing = upper(zone.ReplicationRegions);
          const requested = upper(settings.ReplicationZones);
          const added = requested.filter((r) => !existing.includes(r));
          const omitted = existing.filter((r) => !requested.includes(r));

          // Replicas can't be removed, so the final set is always the existing ones plus any new picks.
          settings.ReplicationZones = [...new Set([...existing, ...requested])];

          if (omitted.length)
            yield* output.warn(
              `Replication regions can't be removed; ${omitted.join(", ")} stays replicated.`,
            );
          if (added.length > 0) {
            const confirmed = yield* gateUnlessForced(
              args.force,
              `Add replication region(s) ${added.join(", ")}? They cannot be removed once added.`,
            );
            if (!confirmed) {
              yield* output.log("Cancelled.");
              return undefined;
            }
          }
        }

        yield* Progress.step("Updating storage zone...")(
          call("storage.zones.update", {
            path: { id: zone.Id },
            body: settings,
          }),
        );

        if (args.output !== "json") {
          yield* output.success(`Updated storage zone ${zone.Name}.`);
        }
        return { id: zone.Id, name: zone.Name, settings };
      }),
    json: (result) => result ?? { cancelled: true },
    errors: {},
  }),
  {
    positionals: { zone: positional.string("zone", "Storage zone name or ID") },
    flags: {
      custom404Path: flag.string(
        "custom-404-path",
        "Path to the file returned for missing files",
      ),
      rewrite404To200: flag.boolean(
        "rewrite-404-to-200",
        "Rewrite 404 responses to 200 for extensionless URLs",
      ),
      replication: list.flag(
        "replication",
        "Replication region codes (comma-separated or repeated)",
      ),
      force: flag.boolean(
        "force",
        "Skip prompts and confirmations (use flag values only)",
        { alias: "f" },
      ),
    },
  },
);
