import { ProjectConfig, type ProjectConfigFile } from "@bunny.net/effect-kit";
import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Data, Effect, Either, Option, type Scope } from "effect";
import {
  type CreatableKind,
  pullZoneNamed,
  type Script,
  type ScriptCreationUnread,
  ScriptId,
} from "../../script/domain/script.ts";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import type { ConfiguredName } from "../domain/deploy-target.ts";

/** How a script's id is put into a configuration's text, handed in by whoever knows the file's format: the new text, or nothing when it cannot be done. */
export type RecordId = (text: string, id: ScriptId) => Option.Option<string>;

/** The script a configuration's text names by id, handed in likewise: none when it names none. */
export type IdIn = (text: string) => Option.Option<ScriptId>;

/**
 * A new script's id could not be recorded in the configuration, found out
 * before anything was created: the file may not be written, or the id
 * cannot be put into its text. Nothing exists remotely.
 */
export class ScriptIdNotRecordable extends Data.TaggedError(
  "ScriptIdNotRecordable",
)<{
  /** The configuration file. Absolute here; whoever words it makes it relative. */
  readonly path: string;
  readonly reason:
    | { readonly kind: "unavailable"; readonly code: string }
    | { readonly kind: "edit" };
}> {}

/**
 * A script was created and its id is not in the configuration: the script
 * exists, and a deploy that creates would make another.
 */
export class ScriptCreatedNotRecorded extends Data.TaggedError(
  "ScriptCreatedNotRecorded",
)<{
  readonly id: ScriptId;
  /** The name the API answered. */
  readonly name: string;
  /** The configuration file. Absolute here; whoever words it makes it relative. */
  readonly path: string;
  readonly reason: /** The system refused the file, with its code. A write it cut short can have left the file damaged. */
    | { readonly kind: "unavailable"; readonly code: string }
    /** Nothing has the name any more. */
    | { readonly kind: "gone" }
    /** The text no longer takes the id, and names none. */
    | { readonly kind: "changed" }
    /** The text names a script now, written meanwhile. It is not overwritten. */
    | { readonly kind: "has-id"; readonly found: ScriptId };
}> {}

/** The id the dry run puts into the text. Never sent anywhere and never written. */
const STAND_IN = ScriptId.make(1);

const made = Symbol("Recordable");

/**
 * A configuration file found fit to take a new script's id. Only
 * `prepareRecording` makes one; `createRecorded` refuses anything else
 * before it creates.
 */
export class Recordable {
  readonly #made = made;
  readonly file: ProjectConfigFile;
  readonly edit: RecordId;
  readonly idIn: IdIn;

  /** @internal */
  constructor(
    token: typeof made,
    file: ProjectConfigFile,
    edit: RecordId,
    idIn: IdIn,
  ) {
    if (token !== this.#made) {
      throw new Error("A Recordable is made by prepareRecording.");
    }
    this.file = file;
    this.edit = edit;
    this.idIn = idIn;
    // What was found fit stays what is recorded on: nothing of it can be swapped once it is made.
    Object.freeze(this);
  }

  static is(value: unknown): value is Recordable {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/**
 * Find out, before anything is created, whether a new script's id can be
 * recorded in the configuration file that was read.
 *
 * - The file is asked writable **first**. That is also what makes a file
 *   object the service did not hand out a defect here, before a script
 *   exists.
 * - Then the text must name no script yet, and the edit is tried on it
 *   with a stand-in id.
 *
 * Both can be stale by the time of the recording; they refuse the ordinary
 * cases (a read-only checkout, a text the edit cannot place an id in)
 * while nothing has been done.
 */
export const prepareRecording = (
  file: ProjectConfigFile,
  how: { readonly edit: RecordId; readonly idIn: IdIn },
): Effect.Effect<Recordable, ScriptIdNotRecordable, ProjectConfig> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    yield* Effect.mapError(
      config.writable(file),
      (refused) =>
        new ScriptIdNotRecordable({
          path: refused.path,
          reason: { kind: "unavailable", code: refused.code },
        }),
    );
    // A text that names a script already takes no other, whatever the edit handed in would do with it.
    const tried = yield* Effect.try(() =>
      Option.isSome(how.idIn(file.text))
        ? Option.none<string>()
        : how.edit(file.text, STAND_IN),
    ).pipe(Effect.orElseSucceed(() => Option.none<string>()));
    if (Option.isNone(tried)) {
      return yield* Effect.fail(
        new ScriptIdNotRecordable({
          path: file.path,
          reason: { kind: "edit" },
        }),
      );
    }
    return new Recordable(made, file, how.edit, how.idIn);
  });

/**
 * What `createRecorded` says as it learns it. Each is run inside its
 * uninterruptible region, so an interrupt cannot swallow what was learned;
 * a notification that dies is dropped and changes nothing of what follows.
 */
export interface RecordingSaid {
  /**
   * What is shown while the creation runs, as a resource: acquired before
   * the creation, released when it ends, and gone before anything else is
   * said. Not a notification, and not a wrapper: the use case runs the
   * creation itself, once, so nothing handed in here can run it twice,
   * leave it out or make it interruptible. A progress step fits as it is.
   * A defect of it is the region's.
   */
  readonly creating: Effect.Effect<void, never, Scope.Scope>;
  /** The creation answered, before anything is written. */
  readonly created: (script: Script) => Effect.Effect<void>;
  /** The creation failed, with its failure as it is. */
  readonly creationFailed: (
    failure: ScriptCreationUnread | RemoteFailure,
  ) => Effect.Effect<void>;
  /** The id is in the file. */
  readonly recorded: (script: Script, path: string) => Effect.Effect<void>;
  /** The script exists and its id is not in the file. */
  readonly notRecorded: (
    failure: ScriptCreatedNotRecorded,
  ) => Effect.Effect<void>;
}

/** A notification, run so that neither a throw when it is called nor a defect of its effect goes any further. */
const said = (notification: () => Effect.Effect<void>): Effect.Effect<void> =>
  Effect.suspend(notification).pipe(Effect.catchAllDefect(() => Effect.void));

/**
 * Create a script with a pull zone and record its id in the configuration
 * file, as one region that an interrupt does not cut: a script whose id is
 * nowhere is what it exists to prevent.
 *
 * **What it fails with**: `ScriptCreatedNotRecorded` when the script was
 * created and its id is not in the file; anything else is the creation's
 * own failure, untouched, and says nothing here of whether a script
 * exists.
 *
 * The recording is one `rewrite` of the file that was read: on the text as
 * it is then, an id found there is not overwritten, and a text the edit
 * cannot place an id in is left as it is. Nothing of the creation's answer
 * reaches the file but the id.
 */
export const createRecorded = (
  recordable: Recordable,
  script: { readonly name: ConfiguredName; readonly kind: CreatableKind },
  says: RecordingSaid,
): Effect.Effect<
  { readonly script: Script; readonly path: string },
  ScriptCreationUnread | RemoteFailure | ScriptCreatedNotRecorded,
  ScriptRepository | ProjectConfig
> => {
  if (!Recordable.is(recordable)) {
    return Effect.dieMessage(
      "createRecorded was given what prepareRecording did not make.",
    );
  }
  const { file, edit, idIn } = recordable;
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const repository = yield* ScriptRepository;
      const config = yield* ProjectConfig;
      const created = yield* Effect.scoped(
        Effect.zipRight(
          says.creating,
          repository.create({
            name: script.name,
            kind: script.kind,
            pullZone: Option.some(pullZoneNamed(undefined)),
          }),
        ),
      ).pipe(
        Effect.tapError((failure) => said(() => says.creationFailed(failure))),
      );
      yield* said(() => says.created(created));

      const notRecorded = (
        reason: ScriptCreatedNotRecorded["reason"],
        path: string,
      ) =>
        new ScriptCreatedNotRecorded({
          id: created.id,
          name: created.name,
          path,
          reason,
        });
      type Refusal = Extract<
        ScriptCreatedNotRecorded["reason"],
        { kind: "changed" | "has-id" }
      >;
      // Never throws: what is handed in is called under a catch, and a throw is a text that does not take the id.
      const change = (text: string): Either.Either<string, Refusal> => {
        try {
          const found = idIn(text);
          if (Option.isSome(found)) {
            return Either.left({ kind: "has-id", found: found.value });
          }
          return Option.match(edit(text, created.id), {
            onNone: () => Either.left({ kind: "changed" } as const),
            onSome: (edited) => Either.right(edited),
          });
        } catch {
          return Either.left({ kind: "changed" });
        }
      };
      const recording = config.rewrite(file, change).pipe(
        Effect.mapError((refused) =>
          notRecorded(
            refused.code === "ENOENT"
              ? { kind: "gone" }
              : { kind: "unavailable", code: refused.code },
            refused.path,
          ),
        ),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (refusal) => Effect.fail(notRecorded(refusal, file.path)),
          }),
        ),
        Effect.tapError((failure) => said(() => says.notRecorded(failure))),
      );
      yield* recording;
      yield* said(() => says.recorded(created, file.path));
      return { script: created, path: file.path };
    }),
  );
};
