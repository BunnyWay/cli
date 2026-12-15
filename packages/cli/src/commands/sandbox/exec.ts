import { Effect } from "effect";
import { getSandbox } from "@/config/index.ts";
import { flag, list } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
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

interface ExecArgs {
  name: string;
  command?: ReadonlyArray<string>;
  "--"?: ReadonlyArray<string>;
  cwd: string;
  timeout?: number;
  env?: ReadonlyArray<string>;
  envFile?: string;
}

const VALUED = new Set(["--cwd", "--timeout", "--env", "--env-file"]);

/** Everything from the first word after the sandbox name that is not one of exec's own flags goes to the remote command. */
export const splitRemoteCommand = (
  args: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const out: string[] = [];
  let named = false;
  for (let i = 0; i < args.length; i++) {
    const token = args[i] ?? "";
    if (token === "--") return [...out, ...args.slice(i)];
    const isFlag = token.startsWith("-") && token !== "-";
    if (isFlag && VALUED.has(token.split("=")[0] ?? "")) {
      out.push(token);
      if (!token.includes("=") && i + 1 < args.length)
        out.push(args[++i] ?? "");
      continue;
    }
    if (!named) {
      if (!isFlag) named = true;
      out.push(token);
      continue;
    }
    return [...out, "--", ...args.slice(i)];
  }
  return out;
};

const leaf = toLeaf(
  sandboxCommands.nativeFlow<ExecArgs>()({
    command: "exec <name> [command..]",
    describe: "Run a shell command inside a sandbox via SSH.",
    examples: [
      ["$0 sandbox exec my-sandbox uname -a", "Run a command"],
      [
        "$0 sandbox exec my-sandbox --cwd /tmp ls -la",
        "Run with a working directory",
      ],
      [
        "$0 sandbox exec my-sandbox --env DEBUG=1 -- node app.js",
        "Run with a temporary environment variable",
      ],
      [
        "$0 sandbox exec my-sandbox --timeout 30 -- bun run build",
        "Kill the command after 30 seconds",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { name, cwd, timeout } = args;
        const command = [...(args.command ?? []), ...(args["--"] ?? [])];
        if (command.length === 0)
          return yield* refuse(
            "No command given. Usage: exec <name> <command..>",
          );
        if (
          timeout !== undefined &&
          (!Number.isFinite(timeout) || timeout <= 0)
        )
          return yield* refuse(
            "--timeout must be a positive number of seconds.",
          );
        const record = getSandbox(name);
        if (!record) return yield* missingSandbox(name);
        if (!record.ssh_host)
          return yield* refuse(
            `Sandbox "${name}" has no SSH endpoint recorded. Re-create it.`,
          );
        const prefix = envPrefix(
          yield* fromLegacy(() =>
            collectEnv(rejoinPairs(args.env), args.envFile),
          ),
        );
        const remoteCmd = `cd ${JSON.stringify(cwd)} && ${prefix}${command
          .map((arg) => JSON.stringify(arg))
          .join(" ")}`;
        const result = yield* fromLegacy(() =>
          withSshEnv(record, async (env) => {
            const proc = Bun.spawn(sshArgs(record, remoteCmd), {
              stdin: "inherit",
              stdout: "inherit",
              stderr: "inherit",
              env,
            });
            let timedOut = false;
            const timer =
              timeout === undefined
                ? undefined
                : setTimeout(() => {
                    timedOut = true;
                    proc.kill();
                  }, timeout * 1000);
            const code = await proc.exited;
            clearTimeout(timer);
            return { code, timedOut };
          }),
        );
        if (result.timedOut) {
          yield* (yield* Output).error(`Command timed out after ${timeout}s.`);
          process.exitCode = 124;
          return;
        }
        process.exitCode = result.code;
      }),
    json: () => undefined,
    errors: {},
  }),
  {
    positionals: {
      name: nameArg,
      command: list.positional("command", "Command to execute"),
    },
    flags: {
      cwd: {
        ...flag.string("cwd", "Working directory inside the sandbox"),
        default: WORKPLACE,
      },
      timeout: flag.number(
        "timeout",
        "Close the SSH connection and exit 124 after this many seconds",
      ),
      ...envFlags({ shortAlias: false }),
    },
  },
);

/** Remote argv passes through untouched, and a remote command prints no document, so it always runs as text. */
export const sandboxExecLeaf: NativeLeaf = {
  ...leaf,
  run: (path, args, globals) =>
    leaf.run(path, splitRemoteCommand(args), { ...globals, output: "text" }),
};
