import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { nameArg, refuse, sandboxCommands } from "@/commands/sandbox/shared.ts";
import { getSandbox } from "@/config/index.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { listEndpoints } from "./endpoints.ts";

const DEFAULT_ENDPOINTS = new Set(["api", "ssh"]);

export const sandboxUrlListLeaf = toLeaf(
  sandboxCommands.native<{ name: string }>()({
    command: "list <name>",
    aliases: ["ls"],
    describe: "List public endpoints for a sandbox.",
    examples: [["$0 sandbox url list my-sandbox", "List all endpoints"]],
    prepare: ({ name }) =>
      Effect.gen(function* () {
        const record = getSandbox(name);
        if (!record) return yield* refuse(`No sandbox named "${name}" found.`);
        return record.app_id;
      }),
    program: (appId) =>
      Progress.step("Fetching endpoints...")(
        Effect.map(listEndpoints(appId), (items) =>
          items.filter((ep) => !DEFAULT_ENDPOINTS.has(ep.displayName ?? "")),
        ),
      ),
    render: (items, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (items.length === 0)
          return yield* output.info("No endpoints found.");
        yield* output.log(
          formatTable(
            ["ID", "Name", "Type", "Port", "URL"],
            items.map((ep) => [
              ep.id ?? "",
              ep.displayName ?? "",
              ep.type ?? "",
              String(ep.portMappings?.[0]?.containerPort ?? ""),
              ep.publicHost ? `https://${ep.publicHost}` : "-",
            ]),
            args.output,
          ),
        );
      }),
    json: (items) => items,
    errors: {},
  }),
  { positionals: { name: nameArg } },
);
