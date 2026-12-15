import { Progress } from "@bunny.net/effect-kit";
import { Sandbox } from "@bunny.net/sandbox";
import { Effect } from "effect";
import { sandboxAuth } from "@/commands/sandbox/resolve.ts";
import {
  fromSdk,
  nameArg,
  refuse,
  required,
  sandboxCommands,
} from "@/commands/sandbox/shared.ts";
import { getSandbox, resolveConfig } from "@/config/index.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

interface AddArgs {
  name: string;
  port: number;
  label?: string;
}

export const sandboxUrlAddLeaf = toLeaf(
  sandboxCommands.native<AddArgs>()({
    command: "add <name> <port>",
    describe: "Expose a port as a public CDN endpoint.",
    examples: [
      ["$0 sandbox url add my-sandbox 3000", "Expose port 3000"],
      [
        "$0 sandbox url add my-sandbox 8080 --label api",
        "Expose port 8080 as 'api'",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const record = getSandbox(args.name);
        if (!record)
          return yield* refuse(`No sandbox named "${args.name}" found.`);
        const config = yield* fromLegacy(() =>
          resolveConfig(args.profile, args.apiKey, args.verbose),
        );
        return { args, record, auth: sandboxAuth(config, args.verbose) };
      }),
    program: ({ args: { name, port, label }, record, auth }) =>
      Progress.step(`Exposing port ${port}...`)(
        fromSdk(async () => {
          const sandbox = Sandbox.fromHandle(
            {
              appId: record.app_id,
              name,
              agentToken: record.agent_token,
              sshHost: record.ssh_host ?? "",
            },
            auth,
          );
          const url = await sandbox.exposePort(port, label);
          return { displayName: label ?? `port-${port}`, port, url };
        }),
      ),
    render: (endpoint) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.log(`Endpoint "${endpoint.displayName}" created.`);
        yield* output.log(`  Port: ${endpoint.port}`);
        yield* output.log(`  URL:  ${endpoint.url}`);
      }),
    json: (endpoint) => endpoint,
    errors: {},
  }),
  {
    positionals: {
      name: nameArg,
      port: required(positional.number("port", "Container port to expose")),
    },
    flags: {
      label: flag.string(
        "label",
        "Endpoint display name (defaults to 'port-<port>')",
      ),
    },
  },
);
