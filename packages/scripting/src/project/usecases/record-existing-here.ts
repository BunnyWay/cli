import {
  ProjectConfig,
  type ProjectConfigFile,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import { Effect, Either, Option } from "effect";
import {
  type CreatableKind,
  isCreatable,
  type ScriptId,
  type ScriptSummary,
} from "../../script/domain/script.ts";
import {
  type ConfiguredName,
  configuredNameFrom,
} from "../domain/deploy-target.ts";
import { SCRIPT_LINK_FILE } from "../domain/link.ts";
import {
  type CreationWritten,
  creationFileText,
  creationRecordChange,
  type ExistingPlan,
  type ExistingRecordRefusal,
  existingRecord,
  keptFate,
} from "../domain/recording.ts";
import { linksCounted } from "./project-link.ts";
import { linkPathBeside, removeLinkBeside } from "./project-script.ts";
import type {
  CreatedHere,
  CreatedKeyFate,
  CreationJudge,
  CreationRecordHow,
  CreationUnpreparable,
} from "./record-created-here.ts";
import { said } from "./record-created-script.ts";
import { fileHere, writeRefusal } from "./record-here.ts";

/**
 * `link` and the picker's offer record an existing script in the run's
 * file (the working directory's `bunny.jsonc`, unless the run was given a
 * file): the file is judged before anything is sent
 * (`prepareExistingRecord`), and written once the script is read
 * (`recordExistingHere`). "Link" here means `.bunny/script.json` alone:
 * whatever is there is removed once the file is written, unless links do
 * not count for the run, when it is neither read nor removed.
 */

const made = Symbol("ExistingRecordable");

/**
 * The run's file found fit to take the record of a script that exists: an
 * existing file that takes a section or the missing keys of one, one whose
 * section names that script already, or a run's file that can be made.
 * Only `prepareExistingRecord` makes one, and `recordExistingHere` writes
 * only with one in hand.
 */
export class ExistingRecordable {
  readonly #made = made;
  /** Where the record goes: the file as the service handed it out, or the run's file to make (its absolute path, as it was read once). */
  readonly target:
    | {
        readonly kind: "file";
        readonly row: "add-section" | "fill-section" | "already";
        readonly file: ProjectConfigFile;
      }
    | {
        readonly kind: "new";
        readonly at: { readonly kind: "here"; readonly path: string };
      };
  /** Which of the two keys beside the id are to be written. */
  readonly keys: ExistingPlan<ProjectConfigFile>["keys"];
  /** The name and the type the section had when it was read: a key it had is left as it is, with this value. */
  readonly kept: ExistingPlan<ProjectConfigFile>["kept"];
  readonly how: CreationRecordHow;
  /** Whether anything was at `.bunny/script.json` here when the directory was judged, links counting. Only then is a removal tried after the write. */
  readonly linkHere: boolean;
  /** The id the directory was judged with, when one was given: the script recorded must be that one. */
  readonly given: Option.Option<ScriptId>;

  /** @internal */
  constructor(
    token: typeof made,
    plan: ExistingPlan<ProjectConfigFile>,
    how: CreationRecordHow,
    path: string,
    linkHere: boolean,
    given: Option.Option<ScriptId>,
  ) {
    if (token !== this.#made) {
      throw new Error(
        "An ExistingRecordable is made by prepareExistingRecord.",
      );
    }
    const { target } = plan;
    this.target = Object.freeze(
      target.row === "new-file"
        ? { kind: "new", at: { kind: "here" as const, path } }
        : { kind: "file", row: target.row, file: target.file },
    );
    this.keys = Object.freeze({ ...plan.keys });
    this.kept = Object.freeze({ ...plan.kept });
    // A copy of its own: what was found fit stays what is recorded with, whatever becomes of the object handed in.
    this.how = Object.freeze({ ...how });
    this.linkHere = linkHere;
    this.given = given;
    Object.freeze(this);
  }

  static is(value: unknown): value is ExistingRecordable {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/** The run's file found fit, with the working directory (absolute, as it was read once) and the nearest `bunny.jsonc` above, looked for by name only when none is here and the run was not given its file. */
export interface ExistingRecordPrepared {
  readonly recordable: ExistingRecordable;
  readonly directory: string;
  readonly above: Option.Option<string>;
}

/** A working directory that cannot take the record: why, the directory, and the file above, as for a directory found fit. */
export interface ExistingNotPrepared<Why> {
  readonly directory: string;
  readonly above: Option.Option<string>;
  readonly refused: ExistingRecordRefusal<Why> | CreationUnpreparable;
}

/**
 * Whether anything is at `.bunny/script.json` in the working directory, as
 * a removal would find it: a text, a file that cannot be read, a symbolic
 * link, something that is not a file and a file over the bound are all
 * there; nothing is, and neither is anything under a `.bunny` that is a
 * symbolic link, which is never read or removed. A name that is not one
 * file name cannot happen for the link file's own: a defect. False, with
 * nothing read, when links do not count for the run.
 */
const linkSeenHere = (
  directory: string,
): Effect.Effect<boolean, never, ProjectConfig | ProjectDirectory> =>
  Effect.gen(function* () {
    if (!(yield* linksCounted)) return false;
    const state = yield* ProjectDirectory;
    const read = yield* Effect.either(
      state.readPlain(directory, SCRIPT_LINK_FILE),
    );
    if (Either.isRight(read)) return Option.isSome(read.right);
    const failure = read.left;
    switch (failure._tag) {
      case "ProjectFileUnavailable":
        return true;
      case "ProjectFileNotPlain":
        switch (failure.why) {
          case "link":
          case "not-file":
          case "too-long":
            return true;
          case "directory-link":
            return false;
        }
        break;
      case "UnsafeProjectPath":
        return yield* Effect.dieMessage(
          "The link file's name is not a file name.",
        );
    }
  });

/**
 * Find out, before anything is sent, whether and how an existing script is
 * recorded in the run's file, and whether it can take that write: gathered
 * and judged in one call.
 *
 * - **The file** is the run's file (`fileHere`), read once through a link,
 *   as every command reads it, and judged by `how`; the rule is
 *   `existingRecord`, asked with the id `given`.
 * - **The file above** is looked for only when nothing has the name and the
 *   run was not given its file, by name alone (`readAbove`): nothing of it
 *   is read, so a file nobody may read, a directory and a link leading
 *   nowhere are found all the same.
 * - **What is at `.bunny/script.json` here** is noted, never read for what
 *   it names, and only when links count: whatever is there is removed once
 *   the file is written.
 * - **The write** is tried as `prepareCreationRecord` tries it: a file is
 *   asked writable and the keys tried on its text with stand-in values; no
 *   file, the run's file is asked whether it can be made
 *   (`creatableHere`). A section that names the script already asks
 *   nothing of the file.
 *
 * It never fails: the answer is the recordable or the refusal, each with
 * the directory and the file above.
 */
export const prepareExistingRecord = <Why>(
  given: Option.Option<ScriptId>,
  how: CreationRecordHow & CreationJudge<Why>,
): Effect.Effect<
  Either.Either<ExistingRecordPrepared, ExistingNotPrepared<Why>>,
  never,
  ProjectConfig | ProjectDirectory
> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    const { from: directory, run, file } = yield* fileHere(how);
    const above =
      file.kind === "absent" && !run.given
        ? yield* config.readAbove(directory)
        : Option.none<string>();
    const refused = (
      refusal: ExistingRecordRefusal<Why> | CreationUnpreparable,
    ): Either.Either<ExistingRecordPrepared, ExistingNotPrepared<Why>> =>
      Either.left({ directory, above, refused: refusal });
    const ruled = existingRecord<Why, ProjectConfigFile>({ file, given });
    if (Either.isLeft(ruled)) return refused(ruled.left);
    const plan = ruled.right;
    const { target } = plan;
    if (target.row !== "already") {
      const cannot = yield* writeRefusal(
        { kind: "here", path: run.path },
        target,
        { ...plan.keys, zone: false },
        how,
      );
      if (Option.isSome(cannot)) return refused(cannot.value);
    }
    const linkHere = yield* linkSeenHere(directory);
    return Either.right({
      recordable: new ExistingRecordable(
        made,
        plan,
        how,
        run.path,
        linkHere,
        given,
      ),
      directory,
      above,
    });
  });

/** Why an existing script was not recorded at the write. */
export type ExistingNotWrittenReason =
  /** The text names another script by now. It is not overwritten. */
  | { readonly kind: "other"; readonly found: ScriptId }
  /** The text no longer takes what was to be written: it changed, no longer parses, or gained a section or a key; or the edit gives no text for a new file. */
  | { readonly kind: "changed" }
  /** A file was to be made, and something has the name by now. It was left as it is. */
  | { readonly kind: "appeared" }
  /** Nothing has the name any more; for a file to make, the directory is gone. */
  | { readonly kind: "gone" }
  /** The system refused the write, with its code. For a file made new, the file can be there, empty or cut short. */
  | { readonly kind: "unavailable"; readonly code: string }
  /** bunny.net answered with another script than the one the directory was judged with: nothing is written. */
  | { readonly kind: "answered-another"; readonly answered: ScriptId };

/**
 * What `recordExistingHere` did, for the command to word: it compares
 * nothing.
 *
 * - `written`: a file made new, or the section of one that was there
 *   (added or filled), with what became of the name, the type and the
 *   link here.
 * - `already`: the section names that script by now, or did when it was
 *   judged: nothing was written; a link here was removed all the same.
 * - `not-written`: nothing was written, with why, and the row that was
 *   planned.
 * - `dns-script`: the script is a DNS script, which a configuration does
 *   not record: nothing was written or removed, and nothing was said.
 */
export type RecordedExisting =
  | {
      readonly kind: "written";
      /** The file that was written. Absolute; whoever words it makes it relative. */
      readonly path: string;
      readonly wrote: "file" | "section";
      /** The name: the script's on bunny.net, written when the section can hold it and left out otherwise, or kept. */
      readonly name:
        | CreatedKeyFate<ConfiguredName, ConfiguredName>
        | { readonly kind: "left-out"; readonly answered: string };
      /** A DNS script never reaches the write. */
      readonly type: CreatedKeyFate<CreatableKind, CreatableKind>;
      readonly link: CreatedHere["link"];
    }
  | {
      readonly kind: "already";
      readonly path: string;
      readonly link: CreatedHere["link"];
    }
  | {
      readonly kind: "not-written";
      /** The configuration file, absolute, or its bare name where no write was tried at a path. */
      readonly path: string;
      readonly reason: ExistingNotWrittenReason;
      readonly row: "new-file" | "add-section" | "fill-section" | "already";
    }
  | { readonly kind: "dns-script"; readonly id: ScriptId };

/**
 * What `recordExistingHere` says as it learns it, inside its region; a
 * notification that dies is dropped and changes nothing of what follows.
 */
export interface RecordedExistingSaid {
  /** The script is in the file, written now or there already. Told once the link here is dealt with. */
  readonly recorded: (
    script: ScriptSummary,
    outcome: Extract<RecordedExisting, { kind: "written" | "already" }>,
  ) => Effect.Effect<void>;
  /** Nothing was written. */
  readonly notRecorded: (
    script: ScriptSummary,
    outcome: Extract<RecordedExisting, { kind: "not-written" }>,
  ) => Effect.Effect<void>;
}

/**
 * Record a script that exists in the run's file, as
 * `prepareExistingRecord` found it fit: one write, the removal of what was
 * at `.bunny/script.json` here, and every line, as one region an interrupt
 * does not cut. No request is made in it.
 *
 * - **It dies** on what `prepareExistingRecord` did not make, before
 *   anything is written.
 * - **A DNS script** is answered `dns-script` before anything else:
 *   nothing is written or removed, and nothing is said.
 * - **The script recorded is the one judged**: when an id was given and
 *   bunny.net answered another, nothing is written (`answered-another`).
 * - **One write**, `createHere` or `rewrite`, under `creationRecordChange`:
 *   a file that names another script by now is not overwritten, one that
 *   names this one is `already`, and a file is never made over one that
 *   appeared. A section that named the script when it was judged is not
 *   written.
 * - **What reaches the file**: the script's id, its kind, and its name
 *   when `configuredNameFrom` takes it, each only where the section has no
 *   such key.
 * - **What was at `.bunny/script.json` here** is removed once the file is
 *   written or found naming the script, by `removeLinkBeside`, unread;
 *   when links do not count, nothing was seen there and nothing is
 *   removed.
 *
 * It never fails: every outcome is in the answer; each but `dns-script`
 * is said through `says`, once.
 */
export const recordExistingHere = (
  recordable: ExistingRecordable,
  script: ScriptSummary,
  says: RecordedExistingSaid,
): Effect.Effect<RecordedExisting, never, ProjectConfig | ProjectDirectory> => {
  if (!ExistingRecordable.is(recordable)) {
    return Effect.dieMessage(
      "recordExistingHere was given what prepareExistingRecord did not make.",
    );
  }
  const scriptKind = script.kind;
  if (!isCreatable(scriptKind)) {
    return Effect.succeed({ kind: "dns-script", id: script.id });
  }
  const kind: CreatableKind = scriptKind;
  const { target, keys, kept, how, given } = recordable;
  const row = target.kind === "new" ? "new-file" : target.row;
  const plannedPath = target.kind === "new" ? target.at.path : target.file.path;
  const notWritten = (
    reason: ExistingNotWrittenReason,
    path: string,
  ): Effect.Effect<RecordedExisting> => {
    const outcome = { kind: "not-written", path, reason, row } as const;
    return Effect.as(
      said(() => says.notRecorded(script, outcome)),
      outcome,
    );
  };
  if (Option.isSome(given) && given.value !== script.id) {
    return notWritten(
      { kind: "answered-another", answered: script.id },
      plannedPath,
    );
  }
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const config = yield* ProjectConfig;
      // The name: the script's on bunny.net, held to the section's rule; kept where the section has one.
      const name: Extract<RecordedExisting, { kind: "written" }>["name"] =
        Option.getOrElse(keptFate(kept.name, script.name), () =>
          Either.match(configuredNameFrom(script.name), {
            onRight: (value) => ({ kind: "written", value }) as const,
            onLeft: () =>
              ({ kind: "left-out", answered: script.name }) as const,
          }),
        );
      const type: Extract<RecordedExisting, { kind: "written" }>["type"] =
        Option.getOrElse(
          keptFate(kept.type, kind),
          () => ({ kind: "written", value: kind }) as const,
        );
      const written: CreationWritten = {
        id: script.id,
        name:
          keys.name && name.kind === "written"
            ? Option.some(name.value)
            : Option.none(),
        type:
          keys.type && type.kind === "written"
            ? Option.some(type.value)
            : Option.none(),
        zone: Option.none(),
      };

      let file: ProjectConfigFile;
      let already = false;
      if (target.kind === "new") {
        const text = creationFileText(written, how);
        // The edit gave a text for the stand-in and gives none now: no file is made of nothing.
        if (Option.isNone(text)) {
          return yield* notWritten({ kind: "changed" }, target.at.path);
        }
        const made = yield* Effect.either(config.createHere(text.value));
        if (Either.isLeft(made)) {
          const { code, path } = made.left;
          return yield* notWritten(
            code === "EEXIST"
              ? { kind: "appeared" }
              : code === "ENOENT"
                ? { kind: "gone" }
                : { kind: "unavailable", code },
            path,
          );
        }
        file = made.right;
      } else if (target.row === "already") {
        file = target.file;
        already = true;
      } else {
        const rewritten = yield* Effect.either(
          config.rewrite(
            target.file,
            creationRecordChange({ row: target.row, written }, how),
          ),
        );
        if (Either.isLeft(rewritten)) {
          const { code, path } = rewritten.left;
          return yield* notWritten(
            code === "ENOENT"
              ? { kind: "gone" }
              : { kind: "unavailable", code },
            path,
          );
        }
        if (Option.isSome(rewritten.right)) {
          const refusal = rewritten.right.value;
          switch (refusal.kind) {
            case "has-id":
              if (refusal.found !== script.id) {
                return yield* notWritten(
                  { kind: "other", found: refusal.found },
                  target.file.path,
                );
              }
              already = true;
              break;
            case "changed":
              return yield* notWritten({ kind: "changed" }, target.file.path);
          }
        }
        file = target.file;
      }
      let link: CreatedHere["link"] = { kind: "none-seen" };
      if (recordable.linkHere) {
        const fate = yield* removeLinkBeside(file);
        const path = yield* linkPathBeside(file);
        link = fate.removed
          ? { kind: "removed", path }
          : { kind: "not-removed", path, reason: fate.reason };
      }
      const outcome: Extract<
        RecordedExisting,
        { kind: "written" | "already" }
      > = already
        ? { kind: "already", path: file.path, link }
        : {
            kind: "written",
            path: file.path,
            wrote: target.kind === "new" ? "file" : "section",
            name,
            type,
            link,
          };
      yield* said(() => says.recorded(script, outcome));
      return outcome;
    }),
  );
};
