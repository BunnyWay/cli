import { ProjectConfig, type ProjectConfigFile } from "@bunny.net/effect-kit";
import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Data, Effect, Either, Option, type Scope } from "effect";
import {
  type CreatableKind,
  linkedZoneOf,
  pullZoneNamed,
  type Script,
  type ScriptCreationUnread,
  ScriptId,
} from "../../script/domain/script.ts";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import type { ConfiguredName } from "../domain/deploy-target.ts";
import {
  type IdIn,
  type RecordedZoneId,
  type RecordId,
  recordedZoneIdFrom,
  recordingChange,
} from "../domain/recording.ts";
import {
  type PullZoneNotRecordable,
  PullZoneNotRecorded,
  recordZone,
  ZoneRecordable,
} from "./record-zone.ts";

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
    | { readonly kind: "has-id"; readonly found: ScriptId }
    /** The file had been found unfit before the script was created, and that failure was kept: nothing was tried and nothing changed. `why` is the preparation's own reason. No command hands `recordCreation` a kept failure since `create` records through `recordCreatedHere` (2026-12-04): the reason is reached through the package's entry alone. */
    | {
        readonly kind: "not-recordable";
        readonly why: ScriptIdNotRecordable["reason"];
      };
  /** The linked zone that was to be written after the id, and was not attempted: what is to be added by hand is then the id and this zone. None when no zone was to follow. Set by `recordCreation`, and by nothing else. */
  readonly linkedZone: Option.Option<RecordedZoneId>;
}> {}

/** The id the dry run puts into the text. Never sent anywhere and never written. */
const STAND_IN = ScriptId.make(1);

const made = Symbol("Recordable");

/**
 * A configuration file found fit to take a new script's id. Only
 * `prepareRecording` makes one, and it is spent in two places:
 *
 * - `createRecorded` creates only with one in hand, and refuses anything
 *   else before it creates: there a `Recordable` is the gate of the
 *   creation.
 * - `recordCreation` takes one for a script that exists already, or the
 *   failure of its preparation in its place: there a `Recordable` gates
 *   nothing, and its absence is an id that was not written. No command
 *   creates without one any more: `create`, which did, has its own gate
 *   (`CreationRecordable`) and its own single write.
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
 *
 * What a failure means is the caller's: `deploy --force` refuses to create
 * on it, since without the record it would create a script on every run.
 * A caller that kept the failure and created all the same would hand it
 * to `recordCreation`, which answers it as an id that was not written; no
 * command does since `create` prepares with `prepareCreationRecord`.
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

/**
 * A notification, run so that neither a throw when it is called nor a
 * defect of its effect goes any further. For everything said inside a
 * region an interrupt does not cut: what was learned is said, and what
 * the saying does cannot undo what was done. Exported for a command that
 * holds such a region of its own.
 */
export const said = (
  notification: () => Effect.Effect<void>,
): Effect.Effect<void> =>
  Effect.suspend(notification).pipe(Effect.catchAllDefect(() => Effect.void));

/** What was prepared for a created script, before it was created: per slot, the recordable or the failure of its preparation, kept. */
export interface CreationPrepared {
  /** For the script's id. */
  readonly id: Either.Either<Recordable, ScriptIdNotRecordable>;
  /** For the script's linked zone; none when no recording of one was prepared (no zone was asked for, or the file lists zones already). */
  readonly zone: Option.Option<
    Either.Either<ZoneRecordable, PullZoneNotRecordable>
  >;
}

/** The zone of a created script, as a recording names it. */
export interface RecordedZone {
  readonly id: RecordedZoneId;
  /** The name the API answered: print it escaped. */
  readonly name: string;
}

/**
 * The linked zone of a script that was just created, as a configuration
 * can list it: `linkedZoneOf`'s answer, when its id is one a configuration
 * lists. A zone whose id is not is no linked zone: to the recording here,
 * and to whoever sets the zone up or speaks of it, who ask this and not
 * the script.
 */
export const recordableLinkedZone = (
  script: Pick<Script, "pullZones">,
): Option.Option<RecordedZone> =>
  Option.flatMap(linkedZoneOf(script), (zone) =>
    Option.map(
      recordedZoneIdFrom(zone.id),
      (id): RecordedZone => ({ id, name: zone.name }),
    ),
  );

/**
 * What `recordCreation` says as it learns it, each guarded by `said`: a
 * notification that dies is dropped and changes nothing of what follows.
 */
export interface CreationSaid {
  /** The id is in the file. */
  readonly recorded: (script: Script, path: string) => Effect.Effect<void>;
  /** The script exists and its id is not in the file. */
  readonly notRecorded: (
    failure: ScriptCreatedNotRecorded,
  ) => Effect.Effect<void>;
  /** The script's linked zone is in the file. */
  readonly zoneRecorded: (
    zone: RecordedZone,
    path: string,
  ) => Effect.Effect<void>;
  /** The id is in the file and the linked zone is not. */
  readonly zoneNotRecorded: (
    failure: PullZoneNotRecorded,
  ) => Effect.Effect<void>;
}

/**
 * What became of the two writes, as the pairs that can be: the zone is
 * written, or fails to be, only beside an id that was written, and is
 * `skipped` only beside one that was not.
 *
 * `zone`:
 * - `written`;
 * - `no-linked-zone`: the script has none (`recordableLinkedZone`);
 * - `not-prepared`: the script has one, and no recording of it was handed
 *   in: it was left alone;
 * - `not`: it was to be written and was not, a failed preparation
 *   included;
 * - `skipped`: it was to be written after the id, and the id was not
 *   written. The zone is named, since it is then to be added by hand.
 */
export type CreationRecorded =
  | {
      readonly id: "written";
      readonly zone:
        | "written"
        | "no-linked-zone"
        | "not-prepared"
        | { readonly not: PullZoneNotRecorded["reason"] };
    }
  | {
      readonly id: { readonly not: ScriptCreatedNotRecorded["reason"] };
      readonly zone:
        | "no-linked-zone"
        | "not-prepared"
        | { readonly skipped: RecordedZoneId };
    };

/**
 * Record a script that was just created in the configuration file: its
 * id, then its linked zone. The one place that holds the order of the two
 * writes, which are `deploy --force`'s (through `createRecorded`). `create`
 * records in one write of its own, `recordCreatedHere`.
 *
 * - **The id first.** One `rewrite` of the file that was read: on the text
 *   as it is then, an id found there is not overwritten, and a text the
 *   edit cannot place an id in is left as it is.
 * - **The zone only once the id is written.** A file that lists a zone and
 *   names no script would be a zone set up for a script the next deploy
 *   does not know. The zone is the one `recordableLinkedZone` answers.
 * - A slot handed the failure of its preparation is answered as a write
 *   that was not made, with that failure's reason.
 *
 * It never fails: what became of each write is its answer, and is said as
 * it is learned. It is one region an interrupt does not cut. It dies,
 * before anything is written, on a recordable its preparation did not
 * make. Nothing of the creation's answer reaches the file but the script's
 * id, the zone's id and, when `recordableZoneName` takes it, the zone's
 * name.
 */
export const recordCreation = (
  prepared: CreationPrepared,
  script: Script,
  says: CreationSaid,
): Effect.Effect<CreationRecorded, never, ProjectConfig> => {
  if (Either.isRight(prepared.id) && !Recordable.is(prepared.id.right)) {
    return Effect.dieMessage(
      "recordCreation was given what prepareRecording did not make.",
    );
  }
  if (
    Option.isSome(prepared.zone) &&
    Either.isRight(prepared.zone.value) &&
    !ZoneRecordable.is(prepared.zone.value.right)
  ) {
    return Effect.dieMessage(
      "recordCreation was given what prepareZoneRecording did not make.",
    );
  }
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const config = yield* ProjectConfig;
      // One of the pairs `CreationRecorded` allows, held to it where it is written.
      const answer = (recorded: CreationRecorded): CreationRecorded => recorded;
      // Pure in the script, so known before the id is written: a failure of the id's write says which zone was to follow.
      const linked = recordableLinkedZone(script);
      const toFollow = Option.flatMap(prepared.zone, () =>
        Option.map(linked, (zone) => zone.id),
      );
      type IdFate = CreationRecorded["id"];
      const idNotRecorded = (
        reason: ScriptCreatedNotRecorded["reason"],
        path: string,
      ): Effect.Effect<IdFate> =>
        Effect.as(
          said(() =>
            says.notRecorded(
              new ScriptCreatedNotRecorded({
                id: script.id,
                name: script.name,
                path,
                reason,
                linkedZone: toFollow,
              }),
            ),
          ),
          { not: reason },
        );
      const writeId = (recordable: Recordable): Effect.Effect<IdFate> =>
        Effect.gen(function* () {
          const { file, edit, idIn } = recordable;
          const written = yield* Effect.either(
            config.rewrite(file, recordingChange({ edit, idIn }, script.id)),
          );
          if (Either.isLeft(written)) {
            const refused = written.left;
            return yield* idNotRecorded(
              refused.code === "ENOENT"
                ? { kind: "gone" }
                : { kind: "unavailable", code: refused.code },
              refused.path,
            );
          }
          if (Option.isSome(written.right)) {
            return yield* idNotRecorded(written.right.value, file.path);
          }
          yield* said(() => says.recorded(script, file.path));
          return "written";
        });
      const id = yield* Either.match(prepared.id, {
        onLeft: (failure) =>
          idNotRecorded(
            { kind: "not-recordable", why: failure.reason },
            failure.path,
          ),
        onRight: writeId,
      });

      if (Option.isNone(linked)) return answer({ id, zone: "no-linked-zone" });
      if (Option.isNone(prepared.zone)) {
        return answer({ id, zone: "not-prepared" });
      }
      if (id !== "written") {
        return answer({ id, zone: { skipped: linked.value.id } });
      }
      const zone = linked.value;
      type ZoneFate = Extract<CreationRecorded, { id: "written" }>["zone"];
      const zoneNotRecorded = (
        failure: PullZoneNotRecorded,
      ): Effect.Effect<ZoneFate> =>
        Effect.as(
          said(() => says.zoneNotRecorded(failure)),
          { not: failure.reason },
        );
      const writeZone = (recordable: ZoneRecordable): Effect.Effect<ZoneFate> =>
        Effect.gen(function* () {
          const written = yield* Effect.either(
            Effect.provideService(
              recordZone(recordable, zone.id, zone.name),
              ProjectConfig,
              config,
            ),
          );
          if (Either.isLeft(written)) {
            return yield* zoneNotRecorded(written.left);
          }
          yield* said(() => says.zoneRecorded(zone, recordable.file.path));
          return "written";
        });
      const zoneFate = yield* Either.match(prepared.zone.value, {
        onLeft: (failure) =>
          zoneNotRecorded(
            new PullZoneNotRecorded({
              id: zone.id,
              zone: zone.name,
              path: failure.path,
              reason: { kind: "not-recordable", why: failure.reason },
            }),
          ),
        onRight: writeZone,
      });
      return answer({ id, zone: zoneFate });
    }),
  );
};

/**
 * The zone of a script `createRecorded` creates: what was prepared for its
 * recording, and what is said of that write.
 *
 * `prepared` is the recordable, or the failure of its preparation, kept:
 * a file that cannot take the zone never refuses the creation of a script,
 * whose id is what has to be written. A kept failure is answered, after
 * the creation, as a zone that was not written.
 */
export interface CreatedZoneRecording
  extends Pick<CreationSaid, "zoneRecorded" | "zoneNotRecorded"> {
  readonly prepared: Either.Either<ZoneRecordable, PullZoneNotRecordable>;
}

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
 * The recording is `recordCreation`'s, run inside this region: the id,
 * then, when `zone` is handed in, the script's linked zone. What became of
 * the zone is answered as a value and never fails the creation:
 * `no-linked-zone` when the script has none, `not-prepared` when it has
 * one and no recording of it was handed in, `not` when its preparation
 * had failed or its write did. The failure for an id that was not written
 * names the zone that was to follow.
 * Nothing of the creation's answer reaches the file but the id and what
 * `recordCreation` writes of the zone.
 */
export const createRecorded = (
  recordable: Recordable,
  script: { readonly name: ConfiguredName; readonly kind: CreatableKind },
  says: RecordingSaid,
  zone?: CreatedZoneRecording,
): Effect.Effect<
  {
    readonly script: Script;
    readonly path: string;
    /** What became of the linked zone's write, beside an id that was written. */
    readonly zone: Extract<
      CreationRecorded,
      { readonly id: "written" }
    >["zone"];
  },
  ScriptCreationUnread | RemoteFailure | ScriptCreatedNotRecorded,
  ScriptRepository | ProjectConfig
> => {
  if (!Recordable.is(recordable)) {
    return Effect.dieMessage(
      "createRecorded was given what prepareRecording did not make.",
    );
  }
  if (
    zone !== undefined &&
    Either.isRight(zone.prepared) &&
    !ZoneRecordable.is(zone.prepared.right)
  ) {
    return Effect.dieMessage(
      "createRecorded was given what prepareZoneRecording did not make.",
    );
  }
  const { file } = recordable;
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const repository = yield* ScriptRepository;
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

      const recorded = yield* recordCreation(
        {
          id: Either.right(recordable),
          zone: Option.map(
            Option.fromNullable(zone),
            (given) => given.prepared,
          ),
        },
        created,
        {
          recorded: says.recorded,
          notRecorded: says.notRecorded,
          zoneRecorded: (written, path) =>
            zone === undefined ? Effect.void : zone.zoneRecorded(written, path),
          zoneNotRecorded: (failure) =>
            zone === undefined ? Effect.void : zone.zoneNotRecorded(failure),
        },
      );
      if (recorded.id !== "written") {
        return yield* Effect.fail(
          new ScriptCreatedNotRecorded({
            id: created.id,
            name: created.name,
            path: file.path,
            reason: recorded.id.not,
            // The use case's own word for what was to follow, never worked out again.
            linkedZone:
              typeof recorded.zone === "object"
                ? Option.some(recorded.zone.skipped)
                : Option.none(),
          }),
        );
      }
      return { script: created, path: file.path, zone: recorded.zone };
    }),
  );
};
