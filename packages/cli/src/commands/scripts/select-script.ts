import { Progress } from "@bunny.net/effect-kit";
import {
  isCreatable,
  recordExistingHere,
  type Script,
  ScriptRepository,
  scriptIdFrom,
} from "@bunny.net/scripting";
import { Effect, Either, Option } from "effect";
import { requireLogin } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { OutputFormat } from "@/core/types.ts";
import { boundConfig } from "./config-flag.ts";
import { InvalidScriptId, NoScriptsToPick } from "./family.ts";
import {
  dnsNotLinkedLine,
  linkedSays,
  linkRefusedReasonOf,
  notOfferedLine,
  offerQuestion,
  offerRefusedLine,
  prepareHere,
} from "./link-record.ts";
import type { ScriptsProjectFile } from "./project-config.ts";
import {
  type IdArgument,
  noScript,
  onNamedScript,
  recordPicked,
  resolveProjectScript,
} from "./project-script.ts";
import { shownFrom } from "./recording-lines.ts";
import type { ScriptSelectorArgs } from "./selector-flags.ts";

/** The script a command acts on, and how it was found. */
export interface SelectedScript {
  readonly script: Script;
  /** Where the script is remembered when it was chosen at the picker, which is when remembering it is worth offering: the working directory's `bunny.jsonc`, or the section of the configuration. None for a script that was named. */
  readonly picked: Option.Option<
    "here" | { readonly configuration: ScriptsProjectFile }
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
      return yield* noScript(known, argument);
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
 * picked, as `scripts.id` in `bunny.jsonc`. `--link` and `--no-link`
 * answer in advance. Does nothing for a script that was named. It never
 * fails the command: what stops it is said, and it returns.
 *
 * In order: the blank line; `--no-link`, done; a DNS script, which
 * `bunny.jsonc` does not record, one line and done, in either branch.
 * Then:
 *
 * - **In a configured project** (a section with no id, here or above): the
 *   question names that file, and a yes writes `scripts.id` into it.
 * - **Outside one**: the working directory's file is judged as `link`
 *   judges it. Below a `bunny.jsonc` that has no section, with none here,
 *   nothing is asked without `--link`, since a file made here would hide
 *   that one: one line says so. In this branch a file above has no
 *   section, or cannot be read or parsed: the resolver routes a file above
 *   with a section to the configured branch, and fails the command on one
 *   it cannot read before the picker. A refusal is a warning and nothing
 *   is asked; otherwise the question names what a yes writes, and a yes
 *   records the script as `link` does, with its lines.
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
    if (link === false) return;
    const config = yield* boundConfig;
    // Before the two branches split: no branch records a DNS script, and the check is not to be moved into one.
    if (!isCreatable(script.kind)) {
      yield* output.info(dnsNotLinkedLine(script.id, config));
      return;
    }
    if (remember !== "here") {
      const wanted =
        link ??
        (yield* prompt.offer({
          message: `Write scripts.id ${script.id} to ${remember.configuration.shown}?`,
        }));
      if (!wanted) return;
      yield* recordPicked(remember.configuration, script.id);
      return;
    }
    const given = Option.some(script.id);
    const prepared = yield* prepareHere(given);
    const { directory, above } = Either.merge(prepared);
    if (Option.isSome(above) && link !== true) {
      yield* output.info(
        notOfferedLine(shownFrom(directory, above.value), script.id),
      );
      return;
    }
    if (Either.isLeft(prepared)) {
      yield* output.warn(
        offerRefusedLine(
          linkRefusedReasonOf(prepared.left.refused, given),
          config,
        ),
      );
      return;
    }
    const { recordable } = prepared.right;
    const wanted =
      link ??
      (yield* prompt.offer({
        message: offerQuestion(
          recordable.target.kind === "file",
          script.id,
          script.name,
          config,
        ),
      }));
    if (!wanted) return;
    const recorded = yield* recordExistingHere(
      recordable,
      script,
      linkedSays(output, {
        text: true,
        from: directory,
        above,
        asked: given,
        caller: "offer",
        config,
      }),
    );
    switch (recorded.kind) {
      case "dns-script":
        return yield* Effect.dieMessage(
          "offerLink recorded a DNS script, which the check before the two branches refuses.",
        );
      case "written":
      case "already":
      case "not-written":
        return;
    }
  });
