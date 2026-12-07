import {
  PROJECT_CONFIG_FILE,
  ProjectConfig,
  type ProjectConfigFile,
  type ProjectFileUnavailable,
} from "@bunny.net/effect-kit";
import { Effect, Either, Option } from "effect";
import { type CreatableKind, ScriptId } from "../../script/domain/script.ts";
import {
  type CreationRecordRefusal,
  type CreationTarget,
  type CreationWritten,
  creationFileText,
  creationRecordChange,
  type FileHereRead,
  RecordedZoneId,
} from "../domain/recording.ts";
import type {
  CreationJudge,
  CreationRecordHow,
  CreationUnpreparable,
} from "./record-created-here.ts";

/**
 * What the two use cases that record a script in the working directory's
 * `bunny.jsonc` share: `create`'s (`recordCreatedHere`) and `link`'s and
 * the picker's offer's (`recordExistingHere`). The file here as the rule
 * takes it, and whether the write the rule plans can be made, found out
 * before anything is sent. Internal: the package's entry does not export
 * it.
 */

/** Which of the keys beside the id a run would write: decided once, before anything is sent. An upper bound: what is known only once the script is there can take a key away, never add one. */
export interface PlannedKeys {
  readonly name: boolean;
  readonly type: boolean;
  /** The linked zone: only when one was asked for with a script `create` makes and the file's list has no entry. `link` writes none. */
  readonly zone: boolean;
}

/** A file that was read, as the rule takes it: the format's judgement of its text, with the handle on it. */
export const judgedFile = <Why>(
  file: ProjectConfigFile,
  how: CreationJudge<Why>,
): FileHereRead<Why, ProjectConfigFile> => {
  const judged = how.judge(file.text);
  switch (judged.kind) {
    case "unusable":
    case "section-invalid":
      return judged;
    case "no-section":
      return { kind: "no-section", file, version: judged.version };
    case "section":
      return { ...judged, file };
  }
};

/** The working directory's file, read once: the working directory, absolute, the file as the rule takes it, and the handle on what was read, when something was. */
export interface FileHereFound<Why> {
  readonly directory: string;
  readonly file: FileHereRead<Why, ProjectConfigFile>;
  readonly read: Option.Option<ProjectConfigFile>;
}

/**
 * The working directory's own `bunny.jsonc`, never one above, read once
 * and judged. It is read through a link, as every command reads it: this
 * form never answers `not-plain`. What is there and cannot be read is
 * `unusable`, with the caller's reason for its code.
 */
export const fileHere = <Why>(
  how: CreationJudge<Why>,
): Effect.Effect<FileHereFound<Why>, never, ProjectConfig> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    const directory = yield* config.directory();
    const found = yield* Effect.either(config.readHere());
    if (Either.isLeft(found)) {
      return {
        directory,
        file: { kind: "unusable", why: how.unreadable(found.left.code) },
        read: Option.none(),
      };
    }
    if (Option.isNone(found.right)) {
      return { directory, file: { kind: "absent" }, read: Option.none() };
    }
    return {
      directory,
      file: judgedFile(found.right.value, how),
      read: found.right,
    };
  });

/** The id the dry run puts into the text. Never sent anywhere and never written. */
const STAND_IN = ScriptId.make(1);

/** What the dry run writes: exactly the keys the run would write, with values that are nobody's. Whether an edit can be placed does not depend on the values, and where it can be placed for these keys it can for fewer: the edit's own tests hold both. */
const standIn = (keys: PlannedKeys): CreationWritten => ({
  id: STAND_IN,
  name: keys.name ? Option.some("stand-in") : Option.none(),
  type: keys.type ? Option.some<CreatableKind>("standalone") : Option.none(),
  zone: keys.zone
    ? Option.some({ id: RecordedZoneId.make(1), name: Option.none() })
    : Option.none(),
});

/**
 * Whether the directory can take the write the rule plans, found out
 * before anything is sent; none when it can.
 *
 * - **An existing file** is asked writable first, which is also what makes
 *   a file object the service did not hand out a defect here; then the
 *   write is tried on its text under the rule of the real one, with
 *   stand-in values holding exactly the keys this run would write.
 * - **No file**: the directory is asked whether a file can be made in it
 *   (`creatableIn`), which makes nothing, and the new file's text is tried
 *   likewise.
 *
 * All of it can be stale by the time of the write. A throw of what was
 * handed in is a text that does not take the keys.
 */
export const writeRefusal = (
  directory: string,
  target: CreationTarget<ProjectConfigFile>,
  keys: PlannedKeys,
  how: CreationRecordHow,
): Effect.Effect<Option.Option<CreationUnpreparable>, never, ProjectConfig> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    const cannotTake = (
      failure: Pick<ProjectFileUnavailable, "path" | "code">,
    ): CreationUnpreparable => ({
      kind: "cannot-take",
      path: failure.path,
      why: { kind: "unavailable", code: failure.code },
    });

    if (target.row === "new-file") {
      const asked = yield* Effect.either(config.creatableIn(directory));
      if (Either.isLeft(asked)) {
        return Option.some<CreationUnpreparable>({
          kind: "cannot-create",
          path: asked.left.path,
          code: asked.left.code,
        });
      }
      // The edit handed in gives no text for a new file: nothing of the system refused, so no code. Said as a file that cannot take the record, at the name it would have had.
      if (Option.isNone(creationFileText(standIn(keys), how))) {
        return Option.some<CreationUnpreparable>({
          kind: "cannot-take",
          path: PROJECT_CONFIG_FILE,
          why: { kind: "edit" },
        });
      }
      return Option.none();
    }
    const { file, row } = target;
    const asked = yield* Effect.either(config.writable(file));
    if (Either.isLeft(asked)) return Option.some(cannotTake(asked.left));
    const tried = yield* Effect.try(() =>
      creationRecordChange({ row, written: standIn(keys) }, how)(file.text),
    ).pipe(
      Effect.orElseSucceed(
        (): Either.Either<string, CreationRecordRefusal> =>
          Either.left({ kind: "changed", zones: Option.none() }),
      ),
    );
    if (Either.isLeft(tried)) {
      return Option.some<CreationUnpreparable>({
        kind: "cannot-take",
        path: file.path,
        why: { kind: "edit" },
      });
    }
    return Option.none();
  });
