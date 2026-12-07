import { Progress } from "@bunny.net/effect-kit";
import {
  linkDirectory,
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
import type { ScriptsProjectFile } from "./project-config.ts";
import {
  type IdArgument,
  noScript,
  onNamedScript,
  recordPicked,
  resolveProjectScript,
} from "./project-script.ts";
import type { ScriptSelectorArgs } from "./selector-flags.ts";

/** The script a command acts on, and how it was found. */
export interface SelectedScript {
  readonly script: Script;
  /** Where the script is remembered when it was chosen at the picker, which is when remembering it is worth offering: the link, or the project's configuration. None for a script that was named. */
  readonly picked: Option.Option<
    "link" | { readonly configuration: ScriptsProjectFile }
  >;
}

/**
 * The script a command means: the id given, else the project's (its
 * configuration's, or the linked one), else the one the person picks.
 *
 * The login is checked first, before the id is looked at, which is the
 * order of the commands this serves on the old stack: logged out, nothing
 * of the project is read or written. An id that was given and is not one
 * a script can have (zero, a negative, a fraction) is refused: it is never
 * replaced by the project's. The picker opens only in text mode; under
 * `--output json` a command with no script fails with `NoLinkedScript`,
 * or with `ScriptsIdMissing` in a project that has a configuration.
 * `argument` is how the command takes the id, for that failure's hint.
 */
export const selectScript = (
  args: ScriptSelectorArgs & { readonly output: OutputFormat },
  argument: IdArgument = "positional",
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
    // A link that is there and cannot be read is the command's failure, and so is a configuration that cannot be read when no id was given: only "nothing names a script" opens the picker. With an id given, such a configuration is passed over.
    const resolved = yield* resolveProjectScript(id);
    const known = resolved.script;
    if (known._tag === "named") {
      const script = yield* onNamedScript(resolved)(
        Progress.step("Fetching Edge Script...")(scripts.get(known.id)),
      );
      return { script, picked: Option.none() } satisfies SelectedScript;
    }
    if (args.output === "json") {
      return yield* Effect.fail(noScript(known, argument));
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
    return {
      script,
      picked: Option.some(known.remember),
    } satisfies SelectedScript;
  });

/**
 * After a command's own output: offer to remember a script that was
 * picked, as the directory's link or, in a project with a configuration,
 * as its `scripts.id`. `--link` and `--no-link` answer in advance. Does
 * nothing for a script that was named.
 */
export const offerLink = (
  selected: SelectedScript,
  link: boolean | undefined,
) =>
  Effect.gen(function* () {
    if (Option.isNone(selected.picked)) return;
    const remember = selected.picked.value;
    const output = yield* Output;
    const prompt = yield* Prompt;
    const { script } = selected;
    yield* output.log();
    const wanted =
      link ??
      (yield* prompt.offer({
        message:
          remember === "link"
            ? `Link this directory to ${script.name}?`
            : `Write scripts.id ${script.id} to ${remember.configuration.path}?`,
      }));
    if (!wanted) return;
    if (remember === "link") {
      yield* linkDirectory(script);
      yield* output.success(`Linked to ${script.name} (${script.id}).`);
      return;
    }
    yield* recordPicked(remember.configuration, script.id);
  });
