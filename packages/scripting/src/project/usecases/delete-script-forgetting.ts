import {
  ProjectConfig,
  type ProjectConfigFile,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect, Either, Option, type Scope } from "effect";
import type { ScriptId, ScriptNotFound } from "../../script/domain/script.ts";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import {
  type LinkRefusal,
  linkedScriptId,
  SCRIPT_LINK_FILE,
} from "../domain/link.ts";
import {
  type IdIn,
  type RemoveId,
  removalChange,
} from "../domain/recording.ts";
import { linkRefusal, removeLinkBeside } from "./project-script.ts";

/**
 * What became of a deleted script's id in the configuration that named it:
 * taken out; `held`, when it cannot be taken out of the text alone; or
 * `write-failed`, with the system's code, where a write cut short can have
 * left the file damaged. In the last two the file still names the script,
 * as far as is known.
 */
export type IdFate =
  | { readonly kind: "removed" }
  | { readonly kind: "held" }
  | { readonly kind: "write-failed"; readonly code: string };

/**
 * What became of the link beside the configuration: `removed` when it
 * named the deleted script; `not-removed` when it names it and is still
 * there; `not-read` when it could not be used, so that whether it names
 * the script is not known.
 */
export type ForgottenLink =
  | { readonly kind: "removed" }
  | { readonly kind: "not-removed"; readonly reason: LinkRefusal }
  | { readonly kind: "not-read"; readonly reason: LinkRefusal };

/** What a project still held of a deleted script, and what was done about each. None where the project did not name the script there. The two paths are absolute as the use case answers them; a command makes them relative before it words them. */
export interface Forgotten {
  /** The configuration file. */
  readonly path: string;
  /** The link file beside it. */
  readonly linkPath: string;
  readonly id: Option.Option<IdFate>;
  readonly link: Option.Option<ForgottenLink>;
}

/** Whether a text names the script, by what was handed in; a throw of it is taken as a yes, since the deletion has happened and a file that may name the script is worth saying. Never throws. */
const namedIn = (idIn: IdIn, text: string, id: ScriptId): boolean => {
  try {
    return Option.contains(idIn(text), id);
  } catch {
    return true;
  }
};

/**
 * Take a deleted script out of the project that named it: its id out of
 * the configuration **that was read** (never one looked for again), and
 * the link beside that file when it names the script. Without the second,
 * a link to a script that is gone would be merged into the configuration
 * by the next command. Never fails: the deletion has happened.
 *
 * This holds when the run was given its configuration file too, though no
 * other reader of a link looks at one then (`linksCounted`): the owner
 * ruled on 2026-12-08 that a deletion still removes the link beside the
 * named file when it names the deleted script, so that a later run without
 * the file named, in that directory, merges no dead id. The link is read
 * here through this function's own `readPlain`, not through a gated
 * reader; the working directory's link is never read.
 */
export const forgetDeletedScript = (
  id: ScriptId,
  file: ProjectConfigFile,
  how: { readonly remove: RemoveId; readonly idIn: IdIn },
): Effect.Effect<Forgotten, never, ProjectConfig | ProjectDirectory> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    const directory = yield* ProjectDirectory;
    const root = yield* config.directoryOf(file);
    const linkPath = directory.pathOf(root, SCRIPT_LINK_FILE);

    const rewritten = yield* Effect.either(
      config.rewrite(file, removalChange(how, id)),
    );
    const idFate: Option.Option<IdFate> = Either.isLeft(rewritten)
      ? // Whether the text named the script is not known when it could not be opened; the text that was read says.
        namedIn(how.idIn, file.text, id)
        ? Option.some({ kind: "write-failed", code: rewritten.left.code })
        : Option.none()
      : Option.match(rewritten.right, {
          onNone: () => Option.some<IdFate>({ kind: "removed" }),
          onSome: (refusal): Option.Option<IdFate> => {
            switch (refusal.kind) {
              case "held":
                return Option.some({ kind: "held" });
              case "not-named":
                return Option.none();
            }
          },
        });

    const read = yield* Effect.either(
      directory.readPlain(root, SCRIPT_LINK_FILE),
    );
    let link: Option.Option<ForgottenLink>;
    if (Either.isLeft(read)) {
      link = Option.some({
        kind: "not-read",
        reason: yield* linkRefusal(read.left),
      });
    } else if (
      Option.contains(Option.flatMap(read.right, linkedScriptId), id)
    ) {
      const fate = yield* removeLinkBeside(file);
      link = Option.some(
        fate.removed
          ? { kind: "removed" }
          : { kind: "not-removed", reason: fate.reason },
      );
    } else {
      link = Option.none();
    }
    return { path: file.path, linkPath, id: idFate, link };
  });

/**
 * Delete a script for good, then take it out of the project that named
 * it. Whoever calls has asked the person first.
 *
 * The deletion is the request it always was and can be interrupted like
 * any other. **Once the API has answered (once the repository's effect
 * has returned), the forgetting is not cut by an interrupt**: a project that still names a script that is gone sends the
 * next command to it. `deleting` is what is shown while the request runs,
 * as a resource released when it ends.
 *
 * What was forgotten is the answer, and the caller says it: an interrupt
 * that arrives during the forgetting lets it finish and then ends the
 * command before anything is said. The window is a few file calls; it is
 * recorded, not closed (a staged command's use case may not print).
 *
 * It fails with the deletion's own failure and nothing else; `forgotten`
 * is none for a project without a configuration.
 */
export const deleteScriptForgetting = (
  id: ScriptId,
  configuration: Option.Option<ProjectConfigFile>,
  how: {
    readonly remove: RemoveId;
    readonly idIn: IdIn;
    readonly deleting: Effect.Effect<void, never, Scope.Scope>;
  },
): Effect.Effect<
  Option.Option<Forgotten>,
  ScriptNotFound | RemoteFailure,
  ScriptRepository | ProjectConfig | ProjectDirectory
> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const repository = yield* ScriptRepository;
      yield* restore(
        Effect.scoped(Effect.zipRight(how.deleting, repository.delete(id))),
      );
      if (Option.isNone(configuration)) return Option.none();
      return Option.some(
        yield* forgetDeletedScript(id, configuration.value, how),
      );
    }),
  );
