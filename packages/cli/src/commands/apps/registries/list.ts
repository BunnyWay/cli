import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { type Registry, registriesList } from "@/tools/apps/index.ts";
import { apps, invoke } from "../shared.ts";

// The account's own connections sit alongside registries bunny.net provides, which cannot be edited or removed.
function source(registry: Registry): string {
  if (registry.platformManaged) return "bunny.net";
  return registry.public ? "Public" : "Connected";
}

export const registriesListLeaf = toLeaf(
  apps.native()({
    command: "list",
    aliases: ["ls"],
    describe: "List container registries.",
    prepare: (args) => Effect.succeed(args),
    program: (args) =>
      invoke(args, registriesList, {}, "Fetching registries..."),
    render: (registries, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (registries.length === 0)
          return yield* output.info("No registries configured.");
        yield* output.log(
          formatTable(
            ["ID", "Name", "Hostname", "Username", "Source"],
            registries.map((r) => [
              String(r.id),
              r.name,
              r.hostname ?? "",
              r.username ?? "",
              source(r),
            ]),
            args.output,
          ),
        );
      }),
    json: (registries) => registries,
    errors: {},
  }),
);
