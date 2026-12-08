import {
  PROJECT_CONFIG_FILE,
  ProjectConfig,
  type ProjectConfigFile,
  type ProjectFileUnavailable,
  type RunFile,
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
import type { FetchedProject } from "../domain/scaffold.ts";
import { creatableInProject } from "./project-file.ts";
import type {
  CreationJudge,
  CreationRecordHow,
  CreationUnpreparable,
} from "./record-created-here.ts";

/**
 * What the two use cases that record a script in the run's file (the
 * working directory's `bunny.jsonc`, unless the run was given a file)
 * share: `create`'s (`recordCreatedHere`) and `link`'s and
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

/** The run's file, read once: the working directory, absolute, the run's file as the service says it, the file as the rule takes it, and the handle on what was read, when something was. */
export interface FileHereFound<Why> {
  readonly from: string;
  readonly run: RunFile;
  readonly file: FileHereRead<Why, ProjectConfigFile>;
  readonly read: Option.Option<ProjectConfigFile>;
}

/**
 * The run's file, never one above, read once and judged: the working
 * directory's own `bunny.jsonc`, or the file the run was given, whatever
 * its name. It is read through a link, as every command reads it: this
 * form never answers `not-plain`. What is there and cannot be read is
 * `unusable`, with the caller's reason for its code.
 */
export const fileHere = <Why>(
  how: CreationJudge<Why>,
): Effect.Effect<FileHereFound<Why>, never, ProjectConfig> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    const from = yield* config.directory();
    const run = yield* config.runFile();
    const found = yield* Effect.either(config.readHere());
    if (Either.isLeft(found)) {
      return {
        from,
        run,
        file: { kind: "unusable", why: how.unreadable(found.left.code) },
        read: Option.none(),
      };
    }
    if (Option.isNone(found.right)) {
      return { from, run, file: { kind: "absent" }, read: Option.none() };
    }
    return {
      from,
      run,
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
 * Where a new file is made: the run's file (`here`, its absolute path, as
 * `fileHere` answered it), or the `bunny.jsonc` of a project just fetched
 * (`init`'s step 9).
 */
export type NewFileAt =
  | { readonly kind: "here"; readonly path: string }
  | { readonly kind: "project"; readonly project: FetchedProject };

/** Whether the new file can be made, asked of where it goes. A declared answer per kind, so a third kind does not compile. */
const creatableAt = (
  where: NewFileAt,
): Effect.Effect<void, ProjectFileUnavailable, ProjectConfig> => {
  switch (where.kind) {
    case "here":
      return Effect.flatMap(ProjectConfig, (config) => config.creatableHere());
    case "project":
      return creatableInProject(where.project);
  }
};

/** How a sentence names the new file: the run's file by its path, a project's by the bare name, as `init` prints it. */
const pathAt = (where: NewFileAt): string => {
  switch (where.kind) {
    case "here":
      return where.path;
    case "project":
      return PROJECT_CONFIG_FILE;
  }
};

/**
 * Whether the directory can take the write the rule plans, found out
 * before anything is sent; none when it can.
 *
 * - **An existing file** is asked writable first, which is also what makes
 *   a file object the service did not hand out a defect here; then the
 *   write is tried on its text under the rule of the real one, with
 *   stand-in values holding exactly the keys this run would write.
 * - **No file**: whether it can be made is asked (`creatableHere` for the
 *   run's file, `creatableInProject` for a project), which makes nothing,
 *   and the new file's text is tried likewise. A text refused for the
 *   run's file names its path; for a project, the bare name.
 *
 * All of it can be stale by the time of the write. A throw of what was
 * handed in is a text that does not take the keys.
 */
export const writeRefusal = (
  where: NewFileAt,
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
      const asked = yield* Effect.either(creatableAt(where));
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
          path: pathAt(where),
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
