import { Progress } from "@bunny.net/effect-kit";
import { createCoreClient } from "@bunny.net/openapi-client";
import { Effect } from "effect";
import type { CoreClient } from "@/commands/storage/api.ts";
import { type ResolvedConfig, resolveConfig } from "@/config/index.ts";
import { clientOptions } from "@/core/client-options.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import type { ConfirmationNeedsForce } from "@/core/effect/confirm.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { edgeLayer } from "@/core/effect/layer.ts";
import { fromLegacy, LegacyFailure } from "@/core/effect/legacy.ts";
import type { PromptUnanswered } from "@/core/effect/prompt.ts";
import { logger } from "@/core/logger.ts";
import type { GlobalArgs, OutputFormat } from "@/core/types.ts";
import type { NativeLeaf } from "@/root/native.ts";

/** `bunny sites` on Effect: its commands run on the edge layer and call the API through the openapi client. */
export const sites = effectCommands({
  layer: edgeLayer,
  errors: {
    ...sharedErrors,
    ConfirmationNeedsForce: (failure: ConfirmationNeedsForce) => ({
      message: failure.message,
      hint: failure.hint,
    }),
    PromptUnanswered: (_: PromptUnanswered) => ({
      message:
        "Confirmation required, but stdin is not an interactive terminal.",
      hint: "Re-run with --force to skip the confirmation.",
    }),
  },
});

/** The resolved config and a core client for one run. */
export const coreClientFor = (
  args: GlobalArgs,
): Effect.Effect<
  { readonly config: ResolvedConfig; readonly coreClient: CoreClient },
  LegacyFailure
> =>
  fromLegacy(() => {
    const config = resolveConfig(args.profile, args.apiKey, args.verbose);
    return {
      config,
      coreClient: createCoreClient(clientOptions(config, args.verbose)),
    };
  });

/** Old-stack work under a spinner whose label the work can change. */
export const withProgress = <A>(
  label: string,
  run: (relabel: (text: string) => void) => Promise<A>,
): Effect.Effect<A, LegacyFailure, Progress> =>
  Effect.scoped(
    Effect.gen(function* () {
      const progress = yield* Progress;
      const step = yield* progress.start(label);
      return yield* fromLegacy(() =>
        run((text) => Effect.runSync(step.relabel(text))),
      );
    }),
  );

/** Old-stack work under a fixed spinner label. */
export const step = <A>(
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, LegacyFailure, Progress> =>
  Progress.step(label)(fromLegacy(run));

/** A refusal worded as the old `UserError` was. */
export const refuse = (message: string, hint?: string) =>
  Effect.fail(
    new LegacyFailure({ message, ...(hint === undefined ? {} : { hint }) }),
  );

/** A pick or text prompt left unanswered reads as the old command's own refusal. */
export const answered = <A, R>(
  effect: Effect.Effect<A, PromptUnanswered, R>,
  message: string,
  hint?: string,
): Effect.Effect<A, LegacyFailure, R> =>
  Effect.catchTag(effect, "PromptUnanswered", () => refuse(message, hint));

/** Whether a question can be asked and answered: `isInteractive` of the old stack. */
export const canPrompt = (output: OutputFormat) =>
  Effect.flatMap(Interactivity, (interactivity) =>
    interactivity.canPrompt(output),
  );

const PREVIEW_NOTE =
  "Sites is a starting point: it sets up a pull zone, storage zone, and edge rules for you. If you already manage those yourself, or want more control, eject and manage them directly.";

/** A leaf that prints the Public Preview notice on stderr first, as before, unless the output is JSON. */
export const previewed =
  (load: () => Promise<NativeLeaf>) => async (): Promise<NativeLeaf> => {
    const leaf = await load();
    return {
      ...leaf,
      run: (path, args, globals) =>
        Effect.zipRight(
          Effect.sync(() => {
            if (globals.output === "json") return;
            logger.info(
              "The `bunny sites` commands are in Public Preview and may change. Report feedback and bugs at https://github.com/BunnyWay/cli/issues",
            );
            logger.dim(PREVIEW_NOTE);
          }),
          leaf.run(path, args, globals),
        ),
    };
  };
