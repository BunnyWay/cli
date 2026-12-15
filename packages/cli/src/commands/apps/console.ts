import { Effect } from "effect";
import { resolveConfig } from "@/config/index.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import { toolContext } from "@/core/tool-context.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import {
  appsConsole,
  appsList,
  appsPodsList,
  type ConsoleSession,
  findContainer,
  findPod,
  type Pod,
  type PodContainer,
} from "@/tools/apps/index.ts";
import type { ToolContext } from "@/tools/context.ts";
import { ask, spinner, spinning, withLegacy } from "./bridge.ts";
import { findLinkedAppId } from "./config.ts";
import { assertTypeable, runConsoleCommand } from "./console-command.ts";
import { runConsoleSession } from "./console-session.ts";
import { apps, canPrompt } from "./shared.ts";

/** Close codes that end a session normally; 1006 is included because exiting the shell can't be told apart from a network drop. */
export function endedNormally(code: number): boolean {
  return code === 1000 || code === 1005 || code === 1006;
}

interface ConsoleArgs {
  id?: string;
  /** The command after a `--` separator. */
  "--"?: string[];
  pod?: string;
  container?: string;
}

// Ready pods first, so the default choice is one that can take a shell.
function byReadiness(a: Pod, b: Pod): number {
  return Number(b.status === "ready") - Number(a.status === "ready");
}

// With JSON output a prompt would land on stdout ahead of the result, and unattended there's nobody to answer it.
function choiceNeeded(what: "pod" | "container", options: string[]): UserError {
  return new UserError(
    `Pass --${what}: there's more than one to choose from.`,
    `Choose one of: ${options.join(", ")}.`,
  );
}

/** The app to open a shell in: --id, then the linked app, then a prompt listing the account's apps. */
export async function resolveApp(
  ctx: ToolContext,
  explicit: string | undefined,
  interactive: boolean,
): Promise<string> {
  if (explicit) return explicit;
  const linked = findLinkedAppId();
  if (linked) return linked;

  if (!interactive) {
    throw new UserError(
      "No linked app.",
      "Pass --id <app-id>, or run `bunny apps link` to link this directory.",
    );
  }

  const listed = await spinning("Fetching apps...", () =>
    appsList.invoke(ctx, {}),
  );

  if (listed.length === 0) {
    throw new UserError(
      "No apps found on this account.",
      "Deploy one with `bunny apps deploy`.",
    );
  }

  const id = await ask.select(
    "App:",
    listed.map((app) => ({
      title: app.name,
      description: [app.id, app.status].filter(Boolean).join(" · "),
      value: app.id,
    })),
  );
  if (id === undefined) throw new UserError("An app is required.");
  logger.dim(`Tip: run \`bunny apps link ${id}\` to skip this next time.`);
  return id;
}

async function pickPod(
  pods: Pod[],
  appId: string,
  interactive: boolean,
): Promise<Pod> {
  if (pods.length === 0) {
    throw new UserError(
      `App ${appId} has no running instances.`,
      "Deploy it with `bunny apps deploy`, or check `bunny apps show`.",
    );
  }
  if (pods.length === 1) {
    const [only] = pods as [Pod];
    logger.dim(`Pod: ${only.name}`);
    // Mid-redeploy the only pod may still be starting; say so rather than fail with a less obvious error.
    if (only.status && only.status !== "ready") {
      logger.warn(`Pod ${only.name} is ${only.status}, not ready yet.`);
    }
    return only;
  }
  if (!interactive)
    throw choiceNeeded(
      "pod",
      pods.map((p) => p.name),
    );

  const name = await ask.select(
    "Pod:",
    [...pods].sort(byReadiness).map((pod) => ({
      title: pod.name,
      description: [pod.region, pod.status].filter(Boolean).join(" · "),
      value: pod.name,
    })),
  );
  if (name === undefined) throw new UserError("A pod is required.");
  return findPod(pods, appId, name);
}

async function pickContainer(
  pod: Pod,
  interactive: boolean,
): Promise<PodContainer> {
  if (pod.containers.length === 0) {
    throw new UserError(`Pod ${pod.name} has no containers.`);
  }
  if (pod.containers.length === 1) {
    const [only] = pod.containers as [PodContainer];
    logger.dim(`Container: ${only.name}`);
    return only;
  }
  if (!interactive) {
    throw choiceNeeded(
      "container",
      pod.containers.map((c) => c.name),
    );
  }

  const id = await ask.select(
    "Container:",
    pod.containers.map((container) => ({
      title: container.name,
      description: container.status,
      value: container.id,
    })),
  );
  if (id === undefined) throw new UserError("A container is required.");
  return findContainer(pod, id);
}

/** Fill in whichever of pod and container wasn't passed: the only one when there's one, otherwise a prompt, or an error when it can't prompt. */
export async function resolveTarget(
  ctx: ToolContext,
  appId: string,
  args: Pick<ConsoleArgs, "pod" | "container">,
  interactive: boolean,
): Promise<{ pod: string; container: string }> {
  if (args.pod && args.container) {
    return { pod: args.pod, container: args.container };
  }

  const pods = (await spinning("Fetching pods...", () =>
    appsPodsList.invoke(ctx, { app: appId }),
  )) as Pod[];

  const pod = args.pod
    ? findPod(pods, appId, args.pod)
    : await pickPod(pods, appId, interactive);
  const container = args.container
    ? findContainer(pod, args.container)
    : await pickContainer(pod, interactive);
  return { pod: pod.name, container: container.id };
}

/** Run one command and exit with its status; JSON output collects it and never includes the token. */
async function runCommand(
  session: ConsoleSession,
  command: string[],
  json: boolean,
): Promise<CommandRun> {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);

  let output = "";
  let exitCode: number;
  try {
    exitCode = await runConsoleCommand(session.url, session.token, command, {
      write: (text) => {
        if (json) output += text;
        else process.stdout.write(text);
      },
      size:
        process.stdout.isTTY && process.stdout.columns && process.stdout.rows
          ? { cols: process.stdout.columns, rows: process.stdout.rows }
          : undefined,
      signal: controller.signal,
    });
  } finally {
    process.off("SIGINT", interrupt);
  }

  process.exitCode = exitCode;
  return {
    app: session.app,
    pod: session.pod,
    container: session.container,
    command,
    exitCode,
    output,
  };
}

interface CommandRun {
  readonly app: ConsoleSession["app"];
  readonly pod: ConsoleSession["pod"];
  readonly container: ConsoleSession["container"];
  readonly command: string[];
  readonly exitCode: number;
  readonly output: string;
}

// Checked before any API call, so a piped run fails fast instead of starting a session nobody can type into.
function checkTerminal(args: ConsoleArgs & GlobalArgs): void {
  const command = args["--"];
  if (command) {
    assertTypeable(command);
    return;
  }
  // Both ends must be a terminal: `apps console | tee log` would otherwise write escape codes into the log.
  if (
    args.output !== "json" &&
    !(process.stdin.isTTY && process.stdout.isTTY)
  ) {
    throw new UserError(
      "apps console needs an interactive terminal.",
      "Run one command with `bunny apps console -- <command>`, or pass --output json to get the session URL for another client.",
    );
  }
}

async function openConsole(
  args: ConsoleArgs & GlobalArgs,
  interactive: boolean,
): Promise<CommandRun | ConsoleSession | null> {
  checkTerminal(args);
  const ctx = toolContext(
    resolveConfig(args.profile, args.apiKey, args.verbose),
    {
      verbose: args.verbose,
    },
  );
  const app = await resolveApp(ctx, args.id, interactive);
  const target = await resolveTarget(ctx, app, args, interactive);
  const session = await spinning("Starting console session...", () =>
    appsConsole.invoke(ctx, { app, ...target }),
  );

  const command = args["--"];
  if (command && command.length > 0) {
    return runCommand(session, command, args.output === "json");
  }
  if (args.output === "json") return session;

  const spin = spinner("Connecting...");
  let end: Awaited<ReturnType<typeof runConsoleSession>>;
  try {
    end = await runConsoleSession(session.url, session.token, {
      onOpen: () => {
        spin.stop();
        logger.dim(
          `Connected to ${session.container.name} in ${session.pod}. Press Ctrl-] to disconnect.`,
        );
      },
    });
  } finally {
    spin.stop();
  }

  if (end.detached) logger.dim("\nDisconnected.");
  else if (endedNormally(end.code)) {
    logger.dim("Session ended.");
  } else {
    // Only error closes like 1008 fail; a dropped connection (1006) already counted as a normal end above.
    throw new UserError(
      `Session closed unexpectedly (${end.code}${end.reason ? `: ${end.reason}` : ""}).`,
      "Run the command again to reconnect.",
    );
  }
  return null;
}

export const appsConsoleLeaf = toLeaf(
  apps.nativeFlow<ConsoleArgs>()({
    command: "console",
    describe:
      "Open an interactive shell in a running container, or run one command with `-- <command>`.",
    examples: [
      ["$0 apps console", "Pick a pod and container, then open a shell"],
      [
        "$0 apps console --pod <pod> --container api",
        "Open a shell in the api container of one pod",
      ],
      ["$0 apps console -- whoami", "Run one command and print its output"],
      [
        "$0 apps console --container api -- sh -c 'ls /app | head'",
        "Run a pipeline through the container's shell",
      ],
      [
        "$0 apps console --pod <pod> --container api --output json",
        "Print the session's WebSocket URL instead of connecting",
      ],
    ],
    run: (args) =>
      Effect.flatMap(canPrompt(args.output), (interactive) =>
        withLegacy(() => openConsole(args, interactive)),
      ),
    json: (result) => result,
    errors: {},
  }),
  {
    flags: {
      id: flag.string(
        "id",
        "App ID (defaults to the linked app; prompts when none)",
      ),
      pod: flag.string("pod", "Pod (instance) name; prompts when left out"),
      container: flag.string(
        "container",
        "Container name or ID; prompts when left out",
      ),
    },
  },
);
