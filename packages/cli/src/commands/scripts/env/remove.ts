import { Progress } from "@bunny.net/effect-kit";
import {
  type EnvEntry,
  EnvEntryNotFound,
  findEntry,
  listEnvironment,
  removeEntry,
} from "@bunny.net/scripting";
import { Data, Effect, Option } from "effect";
import { scripts } from "@/commands/scripts/define.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  LINK_FLAG,
  type ScriptSelectorArgs,
  SELECTOR_ID_FLAG,
} from "@/commands/scripts/selector-flags.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";

const COMMAND = "remove [name]";
const ALIASES = ["rm"] as const;
const DESCRIPTION =
  "Remove an environment variable or secret from an Edge Script.";

const ARG_NAME = "name";
const ARG_NAME_DESCRIPTION = "Variable or secret name to remove";
const ARG_FORCE = "force";
const ARG_FORCE_ALIAS = "f";
const ARG_FORCE_DESCRIPTION = "Skip confirmation prompt";

interface RemoveArgs extends ScriptSelectorArgs {
  [ARG_NAME]?: string;
  [ARG_FORCE]?: boolean;
}

/** Under `--output json` nobody picks: the name must be given. */
class RemoveNeedsName extends Data.TaggedError("RemoveNeedsName") {}

/** The pick of an entry went unanswered. */
class PickCancelled extends Data.TaggedError("PickCancelled") {}

const kindOf = (entry: EnvEntry) =>
  entry._tag === "Secret" ? "secret" : "variable";

/**
 * Remove an environment variable or secret from an Edge Script.
 *
 * When no name is provided, shows an interactive select list.
 * Prompts for confirmation before deleting (skipped with --force).
 *
 * @example
 * ```bash
 * # Remove by name
 * bunny scripts env remove MY_VAR
 *
 * # Interactive select
 * bunny scripts env remove
 *
 * # Skip confirmation
 * bunny scripts env remove MY_VAR --force
 *
 * # Short alias
 * bunny scripts env rm MY_VAR -f
 *
 * # Specify script ID
 * bunny scripts env remove MY_VAR --id 12345
 * ```
 */
export const scriptsEnvRemoveLeaf = toLeaf(
  scripts.native<RemoveArgs>()({
    command: COMMAND,
    aliases: ALIASES,
    describe: DESCRIPTION,
    examples: [
      ["$0 scripts env remove MY_VAR", "Remove by name"],
      ["$0 scripts env remove", "Interactive select"],
      ["$0 scripts env remove MY_VAR --force", "Skip confirmation"],
    ],

    prepare: (args) =>
      Effect.gen(function* () {
        const name = args[ARG_NAME];
        if (args.output === "json" && !name) {
          // Nobody picks under JSON: said after the login check and before any request.
          yield* requireLogin;
          return yield* Effect.fail(new RemoveNeedsName());
        }
        const selected = yield* selectScript(args);
        const entries = yield* Progress.step(
          "Fetching environment variables...",
        )(listEnvironment(selected.script));
        if (entries.length === 0) {
          return { selected, entry: Option.none<EnvEntry>() };
        }
        // The pick answers with a name, as the argument does, and both go through the same lookup.
        const asked =
          name ||
          (yield* Effect.flatMap(Prompt, (prompt) =>
            prompt.select({
              message: "Select a variable to remove:",
              choices: entries.map((candidate) => ({
                title:
                  candidate._tag === "Secret"
                    ? `${candidate.name} (secret)`
                    : candidate.name,
                value: candidate.name,
              })),
            }),
          ).pipe(Effect.mapError(() => new PickCancelled())));
        const entry = yield* Option.match(findEntry(entries, asked), {
          onSome: Effect.succeed,
          onNone: () => Effect.fail(new EnvEntryNotFound({ name: asked })),
        });
        yield* requireConfirmable(args, {
          message: `Removing "${entry.name}" needs a confirmation prompt.`,
          hint: "Re-run with --force to remove it non-interactively.",
        });
        const sure = yield* gateUnlessForced(
          args[ARG_FORCE],
          `Remove ${kindOf(entry)} "${entry.name}"?`,
        );
        if (!sure) return Declined;
        return { selected, entry: Option.some(entry) };
      }),

    program: ({ selected, entry }) =>
      Effect.as(
        Option.match(entry, {
          onNone: () => Effect.void,
          onSome: (held) =>
            Progress.step(`Removing "${held.name}"...`)(
              removeEntry(selected.script.id, held),
            ),
        }),
        entry,
      ),

    render: (entry) =>
      Effect.flatMap(Output, (output) =>
        Option.match(entry, {
          onNone: () =>
            output.info("No environment variables or secrets found."),
          onSome: (held) =>
            output.success(`Removed ${kindOf(held)} "${held.name}".`),
        }),
      ),

    json: (entry) =>
      Option.match(entry, {
        onNone: (): unknown => ({ removed: false }),
        onSome: (held) => ({ name: held.name, secret: held._tag === "Secret" }),
      }),

    after: (_, { selected }, args) => offerLink(selected, args.link),

    errors: {
      RemoveNeedsName: {
        message: "A variable or secret name is required under --output json.",
        hint: "Pass the name: `bunny scripts env remove <name> --force`.",
      },
      EnvEntryNotFound: (failure) => ({
        message: `No variable or secret named "${failure.name}" found.`,
      }),
      PickCancelled: { message: "Cancelled." },
      ConfirmationNeedsForce: (failure) => ({
        message: failure.message,
        hint: failure.hint,
      }),
      PromptUnanswered: (failure) =>
        failure.operation === "select"
          ? { message: "A script is required." }
          : {
              message:
                "Confirmation required, but stdin is not an interactive terminal.",
              hint: "Re-run with --force to skip the confirmation.",
            },
    },
  }),
  {
    positionals: {
      [ARG_NAME]: positional.string(ARG_NAME, ARG_NAME_DESCRIPTION),
    },
    flags: {
      ...SELECTOR_ID_FLAG,
      ...LINK_FLAG,
      [ARG_FORCE]: {
        ...flag.boolean(ARG_FORCE, ARG_FORCE_DESCRIPTION, {
          alias: ARG_FORCE_ALIAS,
        }),
        default: false,
      },
    },
  },
);
