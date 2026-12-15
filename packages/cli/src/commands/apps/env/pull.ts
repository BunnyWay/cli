import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { apps, confirmed, linkedApp } from "../shared.ts";
import { containerEnv, ENV_FLAGS } from "./container.ts";

interface PullArgs {
  id?: string;
  container?: string;
  force?: boolean;
}

export const appsEnvPullLeaf = toLeaf(
  apps.native<PullArgs>()({
    command: "pull",
    describe: "Pull environment variables to a local .env file.",
    prepare: (args) =>
      Effect.gen(function* () {
        const appId = yield* linkedApp(args.id);
        const { vars } = yield* Progress.step(
          "Fetching environment variables...",
        )(containerEnv(appId, args.container));
        const envPath = join(process.cwd(), ".env");
        if (vars.length > 0 && existsSync(envPath)) {
          if (!(yield* confirmed(args, ".env already exists. Overwrite?")))
            return Declined;
        }
        return { vars, envPath };
      }),
    program: ({ vars, envPath }) =>
      Effect.as(
        fromLegacy(() => {
          if (vars.length === 0) return;
          const content = `${vars.map((v) => `${v.name}=${v.value ?? ""}`).join("\n")}\n`;
          writeFileSync(envPath, content, { mode: 0o600 });
        }),
        vars,
      ),
    render: (vars) =>
      Effect.flatMap(Output, (output) =>
        vars.length === 0
          ? output.info("No environment variables to pull.")
          : output.success(`Pulled ${vars.length} variables to .env.`),
      ),
    json: (vars) => vars,
    errors: {},
  }),
  {
    flags: {
      ...ENV_FLAGS,
      force: flag.boolean("force", "Overwrite .env without prompting", {
        alias: "f",
      }),
    },
  },
);
