import { ProjectConfig, type ProjectConfigFile } from "@bunny.net/effect-kit";
import { Effect, Either, Option } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import {
  type IdIn,
  type RecordId,
  recordingChange,
} from "../domain/recording.ts";

/**
 * What recording a script picked for the project came to: `written`; the
 * configuration names that script `already`; it names an`other` by now and
 * was not changed; the id could not be put into the text (`not-placed`);
 * or the system refused (`write-failed`), where a write it cut short can
 * have left the file damaged.
 */
export type ChosenOutcome =
  | { readonly kind: "written" }
  | { readonly kind: "already" }
  | { readonly kind: "other"; readonly found: ScriptId }
  | { readonly kind: "not-placed" }
  | { readonly kind: "write-failed"; readonly code: string };

/**
 * Record a script picked for the project as its configuration's `id`: one
 * rewrite of the file that was read, under the rule of every recording. It
 * never fails: the command it follows has done what it was asked.
 */
export const recordChosenScript = (
  file: ProjectConfigFile,
  id: ScriptId,
  how: { readonly edit: RecordId; readonly idIn: IdIn },
): Effect.Effect<ChosenOutcome, never, ProjectConfig> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    const written = yield* Effect.either(
      config.rewrite(file, recordingChange(how, id)),
    );
    if (Either.isLeft(written)) {
      return { kind: "write-failed", code: written.left.code } as const;
    }
    if (Option.isNone(written.right)) return { kind: "written" } as const;
    const refusal = written.right.value;
    if (refusal.kind === "changed") return { kind: "not-placed" } as const;
    return refusal.found === id
      ? ({ kind: "already" } as const)
      : ({ kind: "other", found: refusal.found } as const);
  });
