import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { withClients } from "@/catalogue/clients.ts";
import type { CatalogueInputError } from "@/catalogue/operation.ts";
import { resolveConfig } from "@/config/index.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import {
  type ConfirmationNeedsForce,
  gateUnlessForced,
  requireConfirmable,
} from "@/core/effect/confirm.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import type { PromptUnanswered } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { toolContext } from "@/core/tool-context.ts";
import type { GlobalArgs, OutputFormat } from "@/core/types.ts";
import type { NativeLeaf } from "@/root/native.ts";
import { SplitVolumeError } from "@/tools/apps/index.ts";
import type { ToolContext } from "@/tools/context.ts";
import type { AppNotFound } from "./api.ts";
import { resolveAppId } from "./config.ts";
import { SPLIT_VOLUME_HINT } from "./constants.ts";

/** `bunny apps` on Effect: the edge plus the API clients, and how the family's failures read. */
export const apps = effectCommands({
  layer: withClients,
  errors: {
    ...sharedErrors,
    AppNotFound: (failure: AppNotFound) => ({
      message: `App ${failure.appId} not found.`,
    }),
    CatalogueInputError: (failure: CatalogueInputError) => ({
      message: failure.message,
      ...(failure.hint === undefined ? {} : { hint: failure.hint }),
    }),
    ConfirmationNeedsForce: (failure: ConfirmationNeedsForce) => ({
      message: failure.message,
      hint: failure.hint,
    }),
    PromptUnanswered: (failure: PromptUnanswered) => ({
      message: `No answer to "${failure.message}".`,
      hint: "Pass the value as a flag instead.",
    }),
  },
});

/** The `--id` flag every app command takes. */
export const ID_DESCRIBE = "App ID (overrides bunny.jsonc)";

/** The app a command acts on: `--id`, else the one this directory is linked to. */
export const linkedApp = (explicit: string | undefined) =>
  fromLegacy(() => resolveAppId(explicit));

/** A yes-or-no gate before a destructive change: `--force` skips it, and without a terminal `--force` is required. */
export const confirmed = (
  args: { readonly force?: boolean; readonly output: OutputFormat },
  message: string,
) =>
  Effect.gen(function* () {
    yield* requireConfirmable(args, {
      message:
        "Confirmation required, but stdin is not an interactive terminal.",
      hint: "Re-run with --force to skip the confirmation.",
    });
    return yield* gateUnlessForced(args.force, message);
  });

/** Whether a person can answer a prompt: both ends a terminal and the output not JSON. */
export const canPrompt = (output: OutputFormat) =>
  Effect.flatMap(Interactivity, (interactivity) =>
    interactivity.canPrompt(output),
  );

/** A tool context for the commands that still call a tool from `src/tools`. */
export const toolsFor = (args: GlobalArgs) =>
  fromLegacy(() =>
    toolContext(resolveConfig(args.profile, args.apiKey, args.verbose), {
      verbose: args.verbose,
    }),
  );

/** Invoke a tool under a spinner; `reword` may turn what it throws into the command's own error. */
export const invoke = <I, O>(
  args: GlobalArgs,
  tool: { readonly invoke: (ctx: ToolContext, input: I) => Promise<O> },
  input: I,
  label: string,
  reword: (error: unknown) => unknown = (error) => error,
) =>
  Effect.flatMap(toolsFor(args), (ctx) =>
    Progress.step(label)(
      fromLegacy(async () => {
        try {
          return await tool.invoke(ctx, input);
        } catch (error) {
          throw reword(error);
        }
      }),
    ),
  );

/** A split-volume refusal from a tool, with the hint that names this CLI's flag. */
export const splitVolumeHint = (error: unknown): unknown =>
  error instanceof SplitVolumeError
    ? new UserError(error.message, SPLIT_VOLUME_HINT)
    : error;

/** `--dockerfile` with no path names ./Dockerfile; the flag parser wants a value, so a bare one is given an empty one. */
export const bareFlag = (
  args: ReadonlyArray<string>,
  name: string,
): ReadonlyArray<string> =>
  args.map((word, index) => {
    if (word !== `--${name}`) return word;
    const next = args[index + 1];
    return next === undefined || next.startsWith("-") ? `--${name}=` : word;
  });

/** `leaf` with a bare `--name` read as `--name=`, since the parser needs a value for a string flag. */
export const withBareFlag = (leaf: NativeLeaf, name: string): NativeLeaf => ({
  ...leaf,
  run: (path, args, globals) => leaf.run(path, bareFlag(args, name), globals),
});

const DEFAULT_DOCKERFILE = "Dockerfile";

/** A bare `--dockerfile` is ./Dockerfile; a path is itself. */
export const dockerfileFrom = (
  value: string | undefined,
): string | undefined =>
  value === undefined ? undefined : value === "" ? DEFAULT_DOCKERFILE : value;
