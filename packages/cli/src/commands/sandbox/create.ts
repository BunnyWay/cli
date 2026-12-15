import { Progress } from "@bunny.net/effect-kit";
import { Sandbox } from "@bunny.net/sandbox";
import { Effect } from "effect";
import { resolveConfig, setSandbox } from "@/config/index.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { collectEnv } from "@/core/env.ts";
import { toLeaf } from "@/root/native.ts";
import { sandboxAuth } from "./resolve.ts";
import {
  envFlags,
  fromSdk,
  refuse,
  rejoinPairs,
  sandboxCommands,
} from "./shared.ts";

const DEFAULT_REGION = "AMS";

interface CreateArgs {
  name?: string;
  region: string;
  env?: ReadonlyArray<string>;
  envFile?: string;
}

export const sandboxCreateLeaf = toLeaf(
  sandboxCommands.native<CreateArgs>()({
    command: "create [name]",
    describe: "Create and start a new sandbox.",
    examples: [
      ["$0 sandbox create", "Interactive: prompts for a sandbox name"],
      ["$0 sandbox create my-sandbox", "Create a sandbox named my-sandbox"],
      [
        "$0 sandbox create my-sandbox --region NY",
        "Create a sandbox in New York",
      ],
      [
        "$0 sandbox create my-sandbox -e NODE_ENV=production --env-file .env",
        "Bake environment variables into the sandbox",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const config = yield* fromLegacy(() =>
          resolveConfig(args.profile, args.apiKey, args.verbose),
        );
        const env = yield* fromLegacy(() =>
          collectEnv(rejoinPairs(args.env), args.envFile),
        );
        let name = args.name;
        // JSON output stays non-interactive; the name must come from the positional.
        if (!name && (yield* (yield* Interactivity).canPrompt(args.output))) {
          name = yield* (yield* Prompt).text({ message: "Sandbox name:" });
        }
        if (!name) return yield* refuse("A sandbox name is required.");
        return {
          name,
          env,
          region: args.region,
          auth: sandboxAuth(config, args.verbose),
        };
      }),
    program: ({ name, env, region, auth }) =>
      Progress.step("Creating sandbox...")(
        fromSdk(async () => {
          const sandbox = await Sandbox.create({ ...auth, name, region, env });
          const handle = sandbox.toHandle();
          sandbox.disconnect();
          setSandbox(name, {
            app_id: handle.appId,
            agent_token: handle.agentToken,
            ssh_host: handle.sshHost,
          });
          return { name, appId: handle.appId, sshHost: handle.sshHost };
        }),
      ),
    render: (created) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.log(`Sandbox "${created.name}" is ready.`);
        yield* output.log(`  App ID: ${created.appId}`);
        yield* output.log(`  SSH:    ${created.sshHost}`);
        yield* output.log(
          `\nRun commands with: bunny sandbox exec ${created.name} <command>`,
        );
      }),
    json: (created) => created,
    errors: {},
  }),
  {
    positionals: { name: positional.string("name", "Name for the sandbox") },
    flags: {
      region: {
        ...flag.string(
          "region",
          "Region ID to deploy the sandbox in (e.g. AMS, NY, LA)",
        ),
        default: DEFAULT_REGION,
      },
      ...envFlags(),
    },
  },
);
