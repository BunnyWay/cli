import { Effect } from "effect";
import { getSandbox } from "@/config/index.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { collectEnv } from "@/core/env.ts";
import { type NativeLeaf, toLeaf } from "@/root/native.ts";
import {
  envFlags,
  missingSandbox,
  nameArg,
  refuse,
  rejoinPairs,
  sandboxCommands,
} from "./shared.ts";
import { envPrefix, sshArgs, WORKPLACE, withSshEnv } from "./ssh-exec.ts";

interface SshArgs {
  name: string;
  env?: ReadonlyArray<string>;
  envFile?: string;
}

const leaf = toLeaf(
  sandboxCommands.nativeFlow<SshArgs>()({
    command: "ssh <name>",
    describe: "Open an interactive SSH session inside a sandbox.",
    examples: [
      ["$0 sandbox ssh my-sandbox", "Open a shell in my-sandbox"],
      [
        "$0 sandbox ssh my-sandbox -e DEBUG=1",
        "Open a shell with a temporary environment variable",
      ],
    ],
    run: ({ name, env, envFile }) =>
      Effect.gen(function* () {
        const record = getSandbox(name);
        if (!record) return yield* missingSandbox(name);
        if (!record.ssh_host)
          return yield* refuse(
            `Sandbox "${name}" has no SSH endpoint recorded. Re-create it.`,
          );
        const prefix = envPrefix(
          yield* fromLegacy(() => collectEnv(rejoinPairs(env), envFile)),
        );
        const code = yield* fromLegacy(() =>
          withSshEnv(
            record,
            (procEnv) =>
              Bun.spawn(
                sshArgs(
                  record,
                  `cd ${WORKPLACE} && ${prefix}exec /bin/bash -l`,
                  {
                    tty: true,
                  },
                ),
                {
                  stdin: "inherit",
                  stdout: "inherit",
                  stderr: "inherit",
                  env: procEnv,
                },
              ).exited,
          ),
        );
        process.exitCode = code;
      }),
    json: () => undefined,
    errors: {},
  }),
  { positionals: { name: nameArg }, flags: envFlags() },
);

/** An interactive shell prints no document, so it always runs as text. */
export const sandboxSshLeaf: NativeLeaf = {
  ...leaf,
  run: (path, args, globals) =>
    leaf.run(path, args, { ...globals, output: "text" }),
};
