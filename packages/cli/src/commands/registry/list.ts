import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { registryRepositories } from "@/tools/registry/index.ts";
import { apps, invoke } from "../apps/shared.ts";

export const registryListLeaf = toLeaf(
  apps.native()({
    command: "list",
    aliases: ["ls"],
    describe: "List repositories in the bunny.net registry.",
    examples: [
      ["$0 registry list", "List repositories"],
      ["$0 registry list --output json", "JSON output"],
    ],
    prepare: (args) => Effect.succeed(args),
    program: (args) =>
      invoke(args, registryRepositories, {}, "Fetching repositories..."),
    render: (repositories, args) =>
      Effect.flatMap(Output, (output) =>
        repositories.length === 0
          ? output.info("No repositories found.")
          : output.log(
              formatTable(
                ["Repository"],
                repositories.map((repository) => [repository]),
                args.output,
              ),
            ),
      ),
    json: (repositories) => repositories,
    errors: {},
  }),
);
