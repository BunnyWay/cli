import {
  PROJECT_CONFIG_FILE,
  ProjectConfig,
  type ProjectConfigFile,
  type ProjectDirectory,
  type ProjectFileUnavailable,
} from "@bunny.net/effect-kit";
import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Data, Effect, Either, Option, type Scope } from "effect";
import {
  type CreatableKind,
  type NewScript,
  type Script,
  type ScriptCreationUnread,
  ScriptId,
} from "../../script/domain/script.ts";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import {
  type ConfiguredName,
  configuredNameFrom,
  type LinkedInFile,
} from "../domain/deploy-target.ts";
import type { LinkRefusal } from "../domain/link.ts";
import {
  type CreatedKeysIn,
  type CreationFacts,
  type CreationPlan,
  type CreationRecordRefusal,
  type CreationRefusal,
  type CreationWritten,
  creationFileText,
  creationRecord,
  creationRecordChange,
  type RecordCreated,
  RecordedZoneId,
  recordableZoneName,
} from "../domain/recording.ts";
import { linkPathBeside, removeLinkBeside } from "./project-script.ts";
import {
  type RecordedZone,
  recordableLinkedZone,
  said,
} from "./record-created-script.ts";

/** How a new script is written into the configuration, and how the keys it is written with are read back: both handed in by whoever knows the file's format. */
export interface CreationRecordHow {
  readonly edit: RecordCreated;
  readonly keysIn: CreatedKeysIn;
}

/** Which of the keys beside the id a run would write: decided once, before the creation. An upper bound: what is known only once the script exists can take a key away, never add one. */
export interface PlannedKeys {
  readonly name: boolean;
  readonly type: boolean;
  /** The linked zone: only when one was asked for with the script and the file's list has no entry. */
  readonly zone: boolean;
}

const made = Symbol("CreationRecordable");

/**
 * A working directory found fit to take the record of a script that is
 * about to be created: an existing `bunny.jsonc` that takes a section or
 * the missing keys of one, or a directory a new file can be made in. Only
 * `prepareCreationRecord` makes one, and `recordCreatedHere` creates only
 * with one in hand: it is the gate of the creation, and refuses anything
 * else before a script exists.
 */
export class CreationRecordable {
  readonly #made = made;
  /** Where the record goes: the file as the service handed it out, or a file to make in the working directory. */
  readonly target:
    | {
        readonly kind: "file";
        readonly row: "add-section" | "fill-section";
        readonly file: ProjectConfigFile;
      }
    | { readonly kind: "new" };
  /** The name and the type the section had when it was read: a key it had is left as it is, with this value, and one it had not is written. */
  readonly kept: CreationPlan<ProjectConfigFile>["kept"];
  /** Whether the script's linked zone is to be written. */
  readonly zone: boolean;
  readonly linked: LinkedInFile;
  /** Whether a link file was read beside the file that is written, when the directory was judged. Only then is one removed after the write. */
  readonly linkBeside: boolean;
  readonly how: CreationRecordHow;

  /** @internal */
  constructor(
    token: typeof made,
    plan: CreationPlan<ProjectConfigFile>,
    zone: boolean,
    how: CreationRecordHow,
  ) {
    if (token !== this.#made) {
      throw new Error("A CreationRecordable is made by prepareCreationRecord.");
    }
    const { target } = plan;
    this.target = Object.freeze(
      target.row === "new-file"
        ? { kind: "new" }
        : { kind: "file", row: target.row, file: target.file },
    );
    this.kept = Object.freeze({ ...plan.kept });
    this.zone = zone;
    this.linked = plan.linked;
    this.linkBeside = plan.linkBeside;
    // A copy of its own: what was found fit stays what is recorded with, whatever becomes of the object handed in.
    this.how = Object.freeze({ ...how });
    Object.freeze(this);
  }

  static is(value: unknown): value is CreationRecordable {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/** Why a directory that the rule would record in cannot take the write, found out before anything is created. */
export type CreationUnpreparable =
  /** The file here cannot take the record: the system refuses a write to it, or the keys this run would write cannot be placed in its text (a comment where they would go). */
  | {
      readonly kind: "cannot-take";
      /** The configuration file. Absolute here; whoever words it makes it relative. */
      readonly path: string;
      readonly why:
        | { readonly kind: "unavailable"; readonly code: string }
        | { readonly kind: "edit" };
    }
  /** No file here, and one cannot be made in the working directory, with the system's code. `path` is the file that would be made. */
  | {
      readonly kind: "cannot-create";
      readonly path: string;
      readonly code: string;
    };

/** What was prepared for a script about to be created: the gate of the creation, and what the rule gave the name and the kind to create with. */
export interface CreationRecordPrepared {
  readonly recordable: CreationRecordable;
  readonly name: CreationPlan<ProjectConfigFile>["name"];
  readonly kind: CreationPlan<ProjectConfigFile>["kind"];
}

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
 * Find out, before anything is created, prompted for or sent, whether and
 * how `create` records its script in the working directory, and whether
 * the directory can take that write.
 *
 * - The rule is `creationRecord`'s, on the facts handed in: its refusal is
 *   answered as it is.
 * - The keys the run would write are computed here, once: `name` and
 *   `type` by the rule, and the zone only when one is asked for with the
 *   script (`wantsZone`) and the rule says `record`.
 * - **An existing file** is asked writable first, which is also what makes
 *   a file object the service did not hand out a defect here; then the
 *   write is tried on its text under the rule of the real one, with
 *   stand-in values holding exactly the keys this run would write. A file
 *   that can take the id and has no room for a zone is so not refused to a
 *   run that asks for no zone.
 * - **No file**: the directory is asked whether a file can be made in it,
 *   which makes nothing, and the new file's text is tried likewise.
 *
 * All of it can be stale by the time of the write; it refuses the ordinary
 * cases (a read-only checkout, a comment where the section would go) while
 * nothing has been done. A throw of what was handed in is a text that
 * does not take the keys. It never fails: the answer is the recordable
 * with the name and the kind the rule gave, or the refusal.
 */
export const prepareCreationRecord = <Why>(
  facts: CreationFacts<Why, ProjectConfigFile>,
  wants: { readonly wantsZone: boolean },
  how: CreationRecordHow,
): Effect.Effect<
  Either.Either<
    CreationRecordPrepared,
    CreationRefusal<Why> | CreationUnpreparable
  >,
  never,
  ProjectConfig
> =>
  Effect.gen(function* () {
    const ruled = creationRecord(facts);
    if (Either.isLeft(ruled)) return Either.left(ruled.left);
    const plan = ruled.right;
    let zone: boolean;
    switch (plan.linked.kind) {
      case "record":
        zone = wants.wantsZone;
        break;
      case "leave":
      case "no-creation":
        zone = false;
        break;
    }
    const keys: PlannedKeys = { ...plan.keys, zone };
    const config = yield* ProjectConfig;
    const { target } = plan;
    const cannotTake = (
      refused: Pick<ProjectFileUnavailable, "path" | "code">,
    ): CreationUnpreparable => ({
      kind: "cannot-take",
      path: refused.path,
      why: { kind: "unavailable", code: refused.code },
    });

    if (target.row === "new-file") {
      const asked = yield* Effect.either(config.creatableHere());
      if (Either.isLeft(asked)) {
        return Either.left<CreationUnpreparable>({
          kind: "cannot-create",
          path: asked.left.path,
          code: asked.left.code,
        });
      }
      // The edit handed in gives no text for a new file: nothing of the system refused, so no code. Said as a file that cannot take the record, at the name it would have had.
      if (Option.isNone(creationFileText(standIn(keys), how))) {
        return Either.left<CreationUnpreparable>({
          kind: "cannot-take",
          path: PROJECT_CONFIG_FILE,
          why: { kind: "edit" },
        });
      }
    } else {
      const { file, row } = target;
      const asked = yield* Effect.either(config.writable(file));
      if (Either.isLeft(asked)) return Either.left(cannotTake(asked.left));
      const tried = yield* Effect.try(() =>
        creationRecordChange({ row, written: standIn(keys) }, how)(file.text),
      ).pipe(
        Effect.orElseSucceed(
          (): Either.Either<string, CreationRecordRefusal> =>
            Either.left({ kind: "changed", zones: Option.none() }),
        ),
      );
      if (Either.isLeft(tried)) {
        return Either.left<CreationUnpreparable>({
          kind: "cannot-take",
          path: file.path,
          why: { kind: "edit" },
        });
      }
    }
    return Either.right({
      recordable: new CreationRecordable(made, plan, zone, how),
      name: plan.name,
      kind: plan.kind,
    });
  });

/**
 * A script was created by `create` and nothing of it is in the working
 * directory's `bunny.jsonc`: the script exists, and a deploy that creates
 * would make another. `create`'s own failure: `ScriptCreatedNotRecorded`
 * is `deploy --force`'s, with its own wording.
 */
export class NewScriptNotRecorded extends Data.TaggedError(
  "NewScriptNotRecorded",
)<{
  readonly id: ScriptId;
  /** The name the API answered: print it escaped. Not `name`, which an error has of its own. */
  readonly scriptName: string;
  /** The configuration file. Absolute here, unless the working directory is gone, when it is the file's bare name; whoever words it makes it relative. */
  readonly path: string;
  readonly reason: /** The system refused the write, with its code. For a file made new, the file can be there, empty or cut short. */
    | { readonly kind: "unavailable"; readonly code: string }
    /** Nothing has the name any more; for a file to make, the directory is gone. */
    | { readonly kind: "gone" }
    /** A file was to be made, and something has the name by now. It was left as it is. */
    | { readonly kind: "appeared" }
    /** The text names a script now, written meanwhile. It is not overwritten. */
    | { readonly kind: "has-id"; readonly found: ScriptId }
    /** The text no longer takes what was to be written: it changed during the creation, no longer parses, or gained a section or a key. `zones` is how many pull zones its section lists by now, none when that is not known (`CreationRecordRefusal`). */
    | { readonly kind: "changed"; readonly zones: Option.Option<number> };
  /** What was to be written, and in which of the three forms, so that the remedy can say exactly what to add by hand. The values are those the write was made with: the asked name when the section can hold it, the zone's name when `recordableZoneName` takes it. */
  readonly planned: {
    readonly row: "new-file" | "add-section" | "fill-section";
    readonly written: CreationWritten;
  };
}> {}

/**
 * What `recordCreatedHere` says as it learns it. Each is run inside its
 * uninterruptible region, so an interrupt cannot swallow what was learned;
 * a notification that dies is dropped and changes nothing of what follows.
 */
export interface CreatedHereSaid {
  /**
   * What is shown while the creation runs, as a resource: acquired before
   * the creation, released when it ends, and gone before anything else is
   * said. Not a wrapper: the use case runs the creation itself, once. A
   * progress step fits as it is. A defect of it is the region's.
   */
  readonly creating: Effect.Effect<void, never, Scope.Scope>;
  /** The creation answered, before anything is written. */
  readonly created: (script: Script) => Effect.Effect<void>;
  /** The creation failed, with its failure as it is: whether a script may exist is the caller's to judge. */
  readonly creationFailed: (
    failure: ScriptCreationUnread | RemoteFailure,
  ) => Effect.Effect<void>;
  /** The script is in the file: a file made new, or the section of one that was there. Told once the link beside the file is dealt with, with what became of it, so that its line can say whether that link was removed and which. */
  readonly recorded: (
    script: Script,
    file: Pick<CreatedHere, "path" | "wrote" | "link">,
  ) => Effect.Effect<void>;
  /** The script exists and is not in the file. */
  readonly notRecorded: (failure: NewScriptNotRecorded) => Effect.Effect<void>;
}

/** What became of one of the two keys written beside the id. */
export type CreatedKeyFate<Value, Kept> =
  | { readonly kind: "written"; readonly value: Value }
  /** The section had the key: it keeps its value. `differs` is whether that value is another than the script's: for the name, the name the API answered; for the type, the kind that was asked for. */
  | { readonly kind: "kept"; readonly value: Kept; readonly differs: boolean };

/** What `recordCreatedHere` did, for the command to word: it compares nothing. */
export interface CreatedHere {
  readonly script: Script;
  /** The file that was written. Absolute; whoever words it makes it relative. */
  readonly path: string;
  /** A file made new, or the section of one that was there (added or filled). */
  readonly wrote: "file" | "section";
  /** The name: written as it was asked for, kept, or left out because the section cannot hold the asked name (`configuredNameFrom` refuses it: a file holding it would be refused by every later command). */
  readonly name:
    | CreatedKeyFate<ConfiguredName, ConfiguredName>
    | { readonly kind: "left-out"; readonly asked: string };
  readonly type: CreatedKeyFate<CreatableKind, CreatableKind>;
  /**
   * The script's linked zone, as `recordableLinkedZone` answers it:
   * - `written`, with the name only when `recordableZoneName` takes it;
   * - `none`: the script has no linked zone a configuration can list;
   * - `left`: the file's list has entries. Those are the script's zones,
   *   and this one was not added;
   * - `not-planned`: no zone was asked for with the script, and the API
   *   answered one all the same. Nothing was prepared for it.
   */
  readonly zone:
    | {
        readonly kind: "written";
        readonly id: RecordedZoneId;
        readonly name: Option.Option<string>;
      }
    | { readonly kind: "none" }
    | { readonly kind: "left"; readonly zone: RecordedZone }
    | { readonly kind: "not-planned"; readonly zone: RecordedZone };
  /**
   * What became of the link file beside the written file:
   * - `none-seen`: none was read there when the directory was judged, so
   *   no removal was attempted;
   * - `removed`: the one that was read there, which named no script;
   * - `not-removed`: it could not be removed, with why. It is no longer
   *   read.
   * Where one was seen, `path` is where it is (absolute, as `path` above).
   */
  readonly link:
    | { readonly kind: "none-seen" }
    | { readonly kind: "removed"; readonly path: string }
    | {
        readonly kind: "not-removed";
        readonly path: string;
        readonly reason: LinkRefusal;
      };
}

/**
 * Create a script and record it in the working directory's `bunny.jsonc`,
 * as one region an interrupt does not cut: the creation, its line, the
 * one write, the removal of the link beside the written file, and the
 * write's line. A script whose id is nowhere is what it exists to prevent.
 *
 * - **It creates only with a recordable in hand**, and dies before
 *   anything exists on what `prepareCreationRecord` did not make.
 * - **One write.** Everything recorded goes into the file in one
 *   `rewrite`, or one `createHere`: the id is never there without the
 *   rest. On the text as it is then, under `creationRecordChange`: a file
 *   that names a script by now is not overwritten, and a file is never
 *   made over one that appeared.
 * - **The keys planned are an upper bound.** Once the script exists two
 *   are dropped where they cannot be written: `name`, when the asked name
 *   is not one the section can hold, and the zone, when the script has no
 *   linked zone a configuration can list. The write is asked with the
 *   keys really written, and each drop is in the answer.
 * - **What reaches the file**: the script's id and the zone's id, as
 *   digits; the name that was asked for, never the name the API answered;
 *   the kind that was asked for; and the zone's name, only when
 *   `recordableZoneName` takes it.
 * - **A link beside the written file is removed only when one was read
 *   there** as the directory was judged (the recordable carries that), by
 *   `removeLinkBeside` and with no second read: the rule refused a link
 *   that names a script before anything was created. Where none was read,
 *   no removal is attempted, so a link written there by something else
 *   during the creation is left, not removed unread; one that replaced
 *   the link that was read is removed unread. A removal that fails is in
 *   the answer and fails nothing.
 *
 * **What it fails with**: `NewScriptNotRecorded` when the script was
 * created and is not in the file; anything else is the creation's own
 * failure, untouched, and says nothing here of whether a script exists
 * (`creationFailed` is told, and judges).
 *
 * Limits. The region holds a request: if the API never answers, an
 * interrupt waits in silence. What the caller prints from the answer,
 * after the region, is lost to an interrupt that arrived during it.
 */
export const recordCreatedHere = (
  recordable: CreationRecordable,
  request: NewScript,
  says: CreatedHereSaid,
): Effect.Effect<
  CreatedHere,
  ScriptCreationUnread | RemoteFailure | NewScriptNotRecorded,
  ScriptRepository | ProjectConfig | ProjectDirectory
> => {
  if (!CreationRecordable.is(recordable)) {
    return Effect.dieMessage(
      "recordCreatedHere was given what prepareCreationRecord did not make.",
    );
  }
  const { target, kept, linked, how } = recordable;
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const repository = yield* ScriptRepository;
      const config = yield* ProjectConfig;
      const created = yield* Effect.scoped(
        Effect.zipRight(says.creating, repository.create(request)),
      ).pipe(
        Effect.tapError((failure) => said(() => says.creationFailed(failure))),
      );
      yield* said(() => says.created(created));

      // The name: the one asked for, held to the section's rule. Never the answer's.
      const name: CreatedHere["name"] = Option.match(kept.name, {
        onSome: (value) =>
          ({ kind: "kept", value, differs: value !== created.name }) as const,
        onNone: () =>
          Either.match(configuredNameFrom(request.name), {
            onRight: (value) => ({ kind: "written", value }) as const,
            onLeft: () => ({ kind: "left-out", asked: request.name }) as const,
          }),
      });
      const type: CreatedHere["type"] = Option.match(kept.type, {
        onSome: (value) =>
          ({ kind: "kept", value, differs: value !== request.kind }) as const,
        onNone: () => ({ kind: "written", value: request.kind }) as const,
      });
      // The zone: the script's linked one, when a configuration can list it, and its name when it can be written.
      const linkedZone = recordableLinkedZone(created);
      let zone: CreatedHere["zone"];
      if (Option.isNone(linkedZone)) {
        zone = { kind: "none" };
      } else if (recordable.zone) {
        zone = {
          kind: "written",
          id: linkedZone.value.id,
          name: recordableZoneName(linkedZone.value.name),
        };
      } else {
        switch (linked.kind) {
          case "leave": {
            const left = linked.after(linkedZone);
            switch (left.kind) {
              case "left-alone":
                zone = { kind: "left", zone: left.zone };
                break;
              case "nothing":
                zone = { kind: "none" };
                break;
            }
            break;
          }
          case "record":
          case "no-creation":
            zone = { kind: "not-planned", zone: linkedZone.value };
            break;
        }
      }
      const written: CreationWritten = {
        id: created.id,
        name: name.kind === "written" ? Option.some(name.value) : Option.none(),
        type: type.kind === "written" ? Option.some(type.value) : Option.none(),
        zone:
          zone.kind === "written"
            ? Option.some({ id: zone.id, name: zone.name })
            : Option.none(),
      };
      const row = target.kind === "new" ? "new-file" : target.row;
      const notRecorded = (
        reason: NewScriptNotRecorded["reason"],
        path: string,
      ) => {
        const failure = new NewScriptNotRecorded({
          id: created.id,
          scriptName: created.name,
          path,
          reason,
          planned: { row, written },
        });
        return Effect.zipRight(
          said(() => says.notRecorded(failure)),
          Effect.fail(failure),
        );
      };

      let file: ProjectConfigFile;
      if (target.kind === "new") {
        const text = creationFileText(written, how);
        // The edit gave a text for the stand-in and gives none now: no file is made of nothing.
        if (Option.isNone(text)) {
          return yield* notRecorded(
            { kind: "changed", zones: Option.none() },
            PROJECT_CONFIG_FILE,
          );
        }
        const made = yield* Effect.either(config.createHere(text.value));
        if (Either.isLeft(made)) {
          const { code, path } = made.left;
          return yield* notRecorded(
            code === "EEXIST"
              ? { kind: "appeared" }
              : code === "ENOENT"
                ? { kind: "gone" }
                : { kind: "unavailable", code },
            path,
          );
        }
        file = made.right;
      } else {
        const rewritten = yield* Effect.either(
          config.rewrite(
            target.file,
            creationRecordChange({ row: target.row, written }, how),
          ),
        );
        if (Either.isLeft(rewritten)) {
          const { code, path } = rewritten.left;
          return yield* notRecorded(
            code === "ENOENT"
              ? { kind: "gone" }
              : { kind: "unavailable", code },
            path,
          );
        }
        if (Option.isSome(rewritten.right)) {
          return yield* notRecorded(rewritten.right.value, target.file.path);
        }
        file = target.file;
      }
      const wrote = target.kind === "new" ? "file" : "section";
      let link: CreatedHere["link"] = { kind: "none-seen" };
      if (recordable.linkBeside) {
        const fate = yield* removeLinkBeside(file);
        const path = yield* linkPathBeside(file);
        link = fate.removed
          ? { kind: "removed", path }
          : { kind: "not-removed", path, reason: fate.reason };
      }
      yield* said(() =>
        says.recorded(created, { path: file.path, wrote, link }),
      );
      return {
        script: created,
        path: file.path,
        wrote,
        name,
        type,
        zone,
        link,
      } satisfies CreatedHere;
    }),
  );
};
