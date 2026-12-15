import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { resolveConfig } from "@/config/index.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { examplesUrl } from "@/core/examples.ts";
import { saveManifest } from "@/core/manifest.ts";
import { toolContext } from "@/core/tool-context.ts";
import { toLeaf } from "@/root/native.ts";
import { pullZonesCreate } from "@/tools/pullzones/index.ts";
import { pz } from "./commands.ts";
import { PULL_ZONE_MANIFEST, type PullZoneManifest } from "./constants.ts";

interface CreateArgs {
  name?: string;
  origin?: string;
}

// The Effect client decodes the create answer as empty, so the pull zone comes back through the tool, as it did before.
/** `bunny pz create <name> <origin>`: then an offer to link the directory. */
export const pzCreateLeaf = toLeaf(
  pz.native<CreateArgs>()({
    command: "create <name> <origin>",
    describe: "Create a new pull zone.",
    examples: [
      ["$0 pz create my-zone https://origin.example.com", "Create a pull zone"],
      [
        "$0 pz create my-zone origin.example.com",
        "https:// is prepended to a bare origin",
      ],
      [
        "$0 pz create my-zone https://origin.example.com --output json",
        "JSON output, with no link prompt",
      ],
    ],
    prepare: (args) =>
      Effect.succeed({
        name: args.name ?? "",
        origin: args.origin ?? "",
        config: resolveConfig(args.profile, args.apiKey, args.verbose),
        verbose: args.verbose,
      }),
    program: ({ name, origin, config, verbose }) =>
      Progress.step("Creating pull zone...")(
        fromLegacy(() =>
          pullZonesCreate.invoke(toolContext(config, { verbose }), {
            name,
            origin,
          }),
        ),
      ),
    render: (zone) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Pull zone "${zone.name}" created.`),
      ),
    after: (zone) =>
      Effect.gen(function* () {
        const prompt = yield* Prompt;
        const output = yield* Output;
        if (
          yield* prompt.offer({
            message: `Link this directory to "${zone.name}"?`,
          })
        ) {
          yield* Effect.sync(() =>
            saveManifest<PullZoneManifest>(PULL_ZONE_MANIFEST, {
              id: zone.id,
              name: zone.name,
            }),
          );
          yield* output.success(`Linked to ${zone.name}.`);
        }
        yield* output.log();
        yield* output.dim(`  Examples:  ${examplesUrl("cdn")}`);
      }),
    json: (zone) => zone,
    errors: {},
  }),
  {
    positionals: {
      name: { ...positional.string("name", "Pull zone name"), required: true },
      origin: {
        ...positional.string(
          "origin",
          "Origin URL (https:// is prepended if missing)",
        ),
        required: true,
      },
    },
  },
);
