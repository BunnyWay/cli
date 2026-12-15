import { Progress } from "@bunny.net/effect-kit";
import { Data, Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { saveManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { type PullZoneModel, toPullZone } from "@/tools/pullzones/model.ts";
import { pz } from "./commands.ts";
import { PULL_ZONE_MANIFEST, type PullZoneManifest } from "./constants.ts";

export class NoPullZones extends Data.TaggedError("NoPullZones")<
  Record<never, never>
> {}

interface LinkArgs {
  id?: number;
}

/** `bunny pz link [id]`: by ID, else picked from the account's pull zones. */
export const pzLinkLeaf = toLeaf(
  pz.native<LinkArgs>()({
    command: "link [id]",
    describe: "Link the current directory to a pull zone.",
    examples: [
      ["$0 pz link", "Interactive selection"],
      ["$0 pz link 12345", "Link by ID"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        if (args.id) return args.id;
        const zones = (yield* Progress.step("Fetching pull zones...")(
          call("pz.list"),
        )) as ReadonlyArray<PullZoneModel>;
        if (zones.length === 0) return yield* new NoPullZones();
        const prompt = yield* Prompt;
        return yield* prompt.select({
          message: "Link to a pull zone:",
          choices: [...zones]
            .sort((a, b) => (a.Name ?? "").localeCompare(b.Name ?? ""))
            .map((zone) => ({ title: zone.Name ?? "", value: zone.Id ?? 0 })),
        });
      }),
    program: (id) =>
      Effect.gen(function* () {
        const model = (yield* Progress.step("Fetching pull zone...")(
          call("pz.show", { path: { id } }),
        )) as PullZoneModel;
        const zone = toPullZone(model);
        yield* Effect.sync(() =>
          saveManifest<PullZoneManifest>(PULL_ZONE_MANIFEST, {
            id: zone.id,
            name: zone.name,
          }),
        );
        return zone;
      }),
    render: (zone) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Linked to ${zone.name}.`),
      ),
    json: (zone) => zone,
    errors: {},
  }),
  { positionals: { id: positional.number("id", "Pull zone ID") } },
);
