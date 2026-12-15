import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import { storage } from "@/commands/storage/commands.ts";
import { STORAGE_MANIFEST } from "@/commands/storage/constants.ts";
import { linkedZone, resolveZone } from "@/commands/storage/zones.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";

interface ZoneDeleteArgs {
  zone?: string;
  force?: boolean;
}

/** `bunny storage zones delete [zone]`: a yes-or-no, then the zone's name typed, unless `--force`. */
export const storageZoneDeleteLeaf = toLeaf(
  storage.native<ZoneDeleteArgs>()({
    command: "delete [zone]",
    aliases: ["remove", "rm"],
    describe: "Delete a storage zone and all of its files.",
    examples: [
      ["$0 storage zones delete my-zone", "Delete a zone"],
      ["$0 storage zones delete my-zone --force", "Skip confirmation"],
      ["$0 storage zones delete", "Pick a zone interactively"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        // --force must not silently delete a picked zone, so it disables the picker.
        const zone = yield* resolveZone(args.zone, {
          output: args.output,
          force: args.force,
        });
        yield* requireConfirmable(args, {
          message: `Deleting ${zone.Name} needs a confirmation prompt.`,
          hint: "Re-run with --force to delete non-interactively.",
        });
        if (!args.force) {
          const prompt = yield* Prompt;
          const confirmed = yield* prompt.gate({
            message: `Delete storage zone ${zone.Name} and all ${zone.FilesStored ?? 0} file(s)? This cannot be undone.`,
          });
          if (!confirmed) return Declined;
          if (!(yield* prompt.typedGate(zone.Name ?? ""))) return Declined;
        }
        return zone;
      }),
    program: (zone) =>
      Effect.gen(function* () {
        yield* Progress.step("Deleting storage zone...")(
          call("storage.zones.delete", { path: { id: zone.Id } }),
        );
        // Drop a manifest that pointed at the deleted zone so later commands don't resolve a ghost.
        const manifest = yield* linkedZone;
        const unlinked = manifest.id === zone.Id;
        if (unlinked)
          yield* Effect.sync(() => removeManifest(STORAGE_MANIFEST));
        return { zone, unlinked };
      }),
    render: ({ zone, unlinked }) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.success(`Deleted storage zone ${zone.Name}.`);
        if (unlinked)
          yield* output.dim(`Removed stale .bunny/${STORAGE_MANIFEST}.`);
      }),
    json: ({ zone }) => ({ id: zone.Id, name: zone.Name, removed: true }),
    errors: {},
  }),
  {
    positionals: { zone: positional.string("zone", "Storage zone name or ID") },
    flags: {
      force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
    },
  },
);
