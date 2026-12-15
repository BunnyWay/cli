import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import {
  forceFlag,
  nameArg,
  refuse,
  required,
  sandboxCommands,
} from "@/commands/sandbox/shared.ts";
import { getSandbox } from "@/config/index.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import { listEndpoints } from "./endpoints.ts";

interface RemoveArgs {
  name: string;
  endpointName: string;
  force?: boolean;
}

export const sandboxUrlRemoveLeaf = toLeaf(
  sandboxCommands.nativeFlow<RemoveArgs>()({
    command: "remove <name> <endpoint-name>",
    aliases: ["delete", "rm"],
    describe: "Remove a public endpoint from a sandbox.",
    examples: [
      [
        "$0 sandbox url remove my-sandbox port-3000",
        "Remove an endpoint by name",
      ],
      [
        "$0 sandbox url remove my-sandbox port-3000 --force",
        "Skip the confirmation",
      ],
    ],
    run: ({ name, endpointName, force, output: format }) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const record = getSandbox(name);
        if (!record) return yield* refuse(`No sandbox named "${name}" found.`);
        const appId = record.app_id;
        const items = yield* Progress.step("Looking up endpoint...")(
          listEndpoints(appId),
        );
        const ep = items.find((e) => e.displayName === endpointName);
        if (!ep?.id)
          return yield* refuse(
            `No endpoint named "${endpointName}" found. Run: bunny sandbox url list ${name}`,
          );
        yield* requireConfirmable(
          { force, output: format },
          {
            message: `Removing endpoint "${endpointName}" requires confirmation.`,
            hint: "Re-run with --force to remove without a prompt.",
          },
        );
        if (!force) {
          const ok = yield* (yield* Prompt).gate({
            message: `Delete endpoint "${endpointName}" from sandbox "${name}"?`,
          });
          if (!ok) {
            yield* output.info("Aborted.");
            return { deleted: false, name, endpoint: endpointName };
          }
        }
        yield* Progress.step("Deleting endpoint...")(
          call("sandbox.endpoints.delete", {
            path: { appId, endpointId: ep.id },
          }),
        );
        if (format !== "json")
          yield* output.log(`Endpoint "${endpointName}" deleted.`);
        return { deleted: true, name, endpoint: endpointName };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      name: nameArg,
      endpointName: required(
        positional.string("endpoint-name", "Endpoint name (from url list)"),
      ),
    },
    flags: { force: forceFlag("Skip confirmation") },
  },
);
