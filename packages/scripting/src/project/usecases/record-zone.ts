import { ProjectConfig, type ProjectConfigFile } from "@bunny.net/effect-kit";
import { Data, Effect, Either, Option } from "effect";
import {
  RecordedZoneId,
  recordableZoneName,
  type ZoneRecording,
  zoneRecordingChange,
} from "../domain/recording.ts";

/**
 * A pull zone could not be recorded in the configuration, found out before
 * anything was created or changed: the file may not be written, or the
 * zone cannot be put into its text.
 */
export class PullZoneNotRecordable extends Data.TaggedError(
  "PullZoneNotRecordable",
)<{
  /** The configuration file. Absolute here; whoever words it makes it relative. */
  readonly path: string;
  readonly reason:
    | { readonly kind: "unavailable"; readonly code: string }
    | { readonly kind: "edit" };
}> {}

/**
 * A pull zone exists and the configuration does not list it by its id: a
 * deploy that creates the zones the file lacks would make another, or
 * would not set this one up.
 */
export class PullZoneNotRecorded extends Data.TaggedError(
  "PullZoneNotRecorded",
)<{
  readonly id: RecordedZoneId;
  /** The zone's name, as the API answered it: print it escaped. */
  readonly zone: string;
  /** The configuration file. Absolute here; whoever words it makes it relative. */
  readonly path: string;
  readonly reason: /** The system refused the file, with its code. A write it cut short can have left the file damaged. */
    | { readonly kind: "unavailable"; readonly code: string }
    /** Nothing has the name any more. */
    | { readonly kind: "gone" }
    /** The text no longer takes the zone: it lists zones by now, or the entry that was read is not there as it was. */
    | { readonly kind: "changed" }
    /** The entry has an id now, written meanwhile. It is not overwritten. */
    | { readonly kind: "has-id"; readonly found: RecordedZoneId }
    /** The file had been found unfit before anything was created, and that failure was kept: nothing was tried and nothing changed. `why` is the preparation's own reason. */
    | {
        readonly kind: "not-recordable";
        readonly why: PullZoneNotRecordable["reason"];
      };
}> {}

const made = Symbol("ZoneRecordable");

/**
 * A configuration file found fit to take a pull zone. Only
 * `prepareZoneRecording` makes one; `recordZone` and `recordCreation`
 * refuse anything else before they write.
 */
export class ZoneRecordable {
  readonly #made = made;
  readonly file: ProjectConfigFile;
  readonly how: ZoneRecording;

  /** @internal */
  constructor(token: typeof made, file: ProjectConfigFile, how: ZoneRecording) {
    if (token !== this.#made) {
      throw new Error("A ZoneRecordable is made by prepareZoneRecording.");
    }
    this.file = file;
    // A copy of its own: what was found fit stays what is recorded with, whatever becomes of the object handed in.
    this.how = Object.freeze({ ...how });
    Object.freeze(this);
  }

  static is(value: unknown): value is ZoneRecordable {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/**
 * An id no entry of the text has, for the dry run: an id the list holds
 * already would be refused for that alone. Never sent anywhere and never
 * written.
 */
const standIn = (how: ZoneRecording, text: string): RecordedZoneId => {
  const held = new Set<number>(
    how.zonesIn(text).flatMap((entry) => Option.toArray(entry.id)),
  );
  let id = 1;
  while (held.has(id)) id += 1;
  return RecordedZoneId.make(id);
};

/**
 * Find out, before anything is created or changed, whether a pull zone can
 * be recorded in the configuration file that was read.
 *
 * - The file is asked writable **first**, which is also what makes a file
 *   object the service did not hand out a defect here.
 * - Then the recording is tried on the text as it was read, under the rule
 *   of every recording of a zone, with a stand-in id and no name.
 *
 * Both can be stale by the time of the recording; they refuse the ordinary
 * cases (a read-only checkout, a text the edit cannot place a zone in)
 * while nothing has been done. What proves a recording is the edit's own
 * law, held where the edit is written, not this dry run.
 */
export const prepareZoneRecording = (
  file: ProjectConfigFile,
  how: ZoneRecording,
): Effect.Effect<ZoneRecordable, PullZoneNotRecordable, ProjectConfig> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    yield* Effect.mapError(
      config.writable(file),
      (refused) =>
        new PullZoneNotRecordable({
          path: refused.path,
          reason: { kind: "unavailable", code: refused.code },
        }),
    );
    // A throw of what was handed in, the reader of the list included, is a text that does not take the zone.
    const tried = yield* Effect.try(() =>
      zoneRecordingChange(how, {
        id: standIn(how, file.text),
        name: Option.none(),
      })(file.text),
    ).pipe(Effect.orElseSucceed(() => Either.left({ kind: "changed" })));
    if (Either.isLeft(tried)) {
      return yield* Effect.fail(
        new PullZoneNotRecordable({
          path: file.path,
          reason: { kind: "edit" },
        }),
      );
    }
    return new ZoneRecordable(made, file, how);
  });

/**
 * Record a pull zone that exists in the configuration file found fit for
 * it: one `rewrite` of the file that was read, on the text as it is then,
 * under the rule of every recording of a zone.
 *
 * What of the API's answer reaches the file: the id, as digits, and for a
 * new entry the name, only when `recordableZoneName` takes it; otherwise
 * the id alone. `name` is also what a failure calls the zone.
 *
 * Not a region of its own: whoever creates the zone holds the creation and
 * this in one, so that an interrupt cannot leave a zone the file does not
 * list.
 */
export const recordZone = (
  recordable: ZoneRecordable,
  id: RecordedZoneId,
  name: string,
): Effect.Effect<void, PullZoneNotRecorded, ProjectConfig> => {
  if (!ZoneRecordable.is(recordable)) {
    return Effect.dieMessage(
      "recordZone was given what prepareZoneRecording did not make.",
    );
  }
  const { file, how } = recordable;
  const notRecorded = (reason: PullZoneNotRecorded["reason"], path: string) =>
    new PullZoneNotRecorded({ id, zone: name, path, reason });
  return Effect.flatMap(ProjectConfig, (config) =>
    config
      .rewrite(
        file,
        zoneRecordingChange(how, { id, name: recordableZoneName(name) }),
      )
      .pipe(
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
      ),
  );
};
