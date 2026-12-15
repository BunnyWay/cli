import { Effect } from "effect";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { registryTags } from "@/tools/registry/index.ts";
import { apps, invoke } from "../apps/shared.ts";

export const registryTagsLeaf = toLeaf(
  apps.native<{ repository?: string }>()({
    command: "tags <repository>",
    describe: "List tags for a repository in the bunny.net registry.",
    examples: [["$0 registry tags myapp", "List tags for myapp"]],
    prepare: (args) => Effect.succeed(args),
    program: (args) =>
      invoke(
        args,
        registryTags,
        { repository: args.repository ?? "" },
        "Fetching tags...",
      ),
    render: ({ repository, tags }, args) =>
      Effect.flatMap(Output, (output) =>
        tags.length === 0
          ? output.info(`No tags found for ${repository}.`)
          : output.log(
              formatTable(
                ["Tag"],
                tags.map((tag) => [tag]),
                args.output,
              ),
            ),
      ),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      repository: {
        ...positional.string(
          "repository",
          "Repository to list tags for (e.g. myapp)",
        ),
        required: true,
      },
    },
  },
);
