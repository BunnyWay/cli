import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { registriesDelete } from "@/tools/apps/index.ts";
import { apps, confirmed, invoke } from "../shared.ts";

interface RemoveArgs {
  registryId?: number;
  force?: boolean;
}

export const registriesRemoveLeaf = toLeaf(
  apps.native<RemoveArgs>()({
    command: "remove <registry-id>",
    aliases: ["rm"],
    describe: "Remove a container registry.",
    prepare: (args) =>
      Effect.map(confirmed(args, "Remove this registry?"), (yes) =>
        yes ? args : Declined,
      ),
    program: (args) =>
      invoke(
        args,
        registriesDelete,
        { registry: args.registryId ?? 0 },
        "Removing registry...",
      ),
    render: () =>
      Effect.flatMap(Output, (output) => output.success("Registry removed.")),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      registryId: {
        ...positional.number("registry-id", "Registry ID"),
        required: true,
      },
    },
    flags: {
      force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
    },
  },
);
