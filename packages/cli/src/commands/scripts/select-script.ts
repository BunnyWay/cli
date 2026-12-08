import { Progress } from "@bunny.net/effect-kit";
import {
  linkDirectory,
  resolveScript,
  type Script,
  ScriptRepository,
  scriptIdFrom,
} from "@bunny.net/scripting";
import { Effect, Option } from "effect";
import { requireLogin } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { OutputFormat } from "@/core/types.ts";
import { InvalidScriptId, NoScriptsToPick } from "./family.ts";
import type { ScriptSelectorArgs } from "./selector-flags.ts";

/** The script a command acts on, and how it was found. */
export interface SelectedScript {
  readonly script: Script;
  /** True only when it was chosen at the picker, which is when linking is worth offering. */
  readonly picked: boolean;
}

/**
 * The script a command means: the id given, else the linked one, else the
 * one the person picks.
 *
 * The login is checked first, before the id is looked at, which is the
 * order of the commands this serves on the old stack. An id that was given
 * and is not one a script can have (zero, a negative, a fraction) is
 * refused: it is never replaced by the link. The picker opens only in text
 * mode; under `--output json` a command with no id and no link fails with
 * `NoLinkedScript`.
 */
export const selectScript = (
  args: ScriptSelectorArgs & { readonly output: OutputFormat },
) =>
  Effect.gen(function* () {
    yield* requireLogin;
    const scripts = yield* ScriptRepository;
    const given = args.id;
    const id =
      given === undefined
        ? Option.none()
        : Option.some(
            yield* Option.match(scriptIdFrom(given), {
              onSome: Effect.succeed,
              onNone: () => Effect.fail(new InvalidScriptId({ given })),
            }),
          );
    const known = yield* Effect.either(resolveScript(id));
    if (known._tag === "Right") {
      const script = yield* Progress.step("Fetching Edge Script...")(
        scripts.get(known.right),
      );
      return { script, picked: false } satisfies SelectedScript;
    }
    // Only "no script named, none linked" opens the picker. A link that is there and cannot be read is the command's failure.
    if (known.left._tag !== "NoLinkedScript" || args.output === "json") {
      return yield* Effect.fail(known.left);
    }
    const listed = yield* Progress.step("Fetching Edge Scripts...")(
      scripts.list,
    );
    if (listed.length === 0) return yield* Effect.fail(new NoScriptsToPick());
    const prompt = yield* Prompt;
    const chosen = yield* prompt.select({
      message: "Select a script:",
      choices: listed.map((script) => ({
        title: `${script.name} (${script.id})`,
        value: script,
      })),
    });
    // A listing does not carry a script's variables: read the one chosen.
    const script = yield* scripts.get(chosen.id);
    return { script, picked: true } satisfies SelectedScript;
  });

/**
 * After a command's own output: offer to link the directory to a script
 * that was picked. `--link` and `--no-link` answer in advance. Does nothing
 * for a script that was named or already linked.
 */
export const offerLink = (
  selected: SelectedScript,
  link: boolean | undefined,
) =>
  Effect.gen(function* () {
    if (!selected.picked) return;
    const output = yield* Output;
    const prompt = yield* Prompt;
    const { script } = selected;
    yield* output.log();
    const wanted =
      link ??
      (yield* prompt.offer({
        message: `Link this directory to ${script.name}?`,
      }));
    if (!wanted) return;
    yield* linkDirectory(script);
    yield* output.success(`Linked to ${script.name} (${script.id}).`);
  });
