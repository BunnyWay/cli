import { Either, Option, Schema } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import { isInvisible } from "./invisible.ts";

/** How a script's id is put into a configuration's text, handed in by whoever knows the file's format: the new text, or nothing when it cannot be done. */
export type RecordId = (text: string, id: ScriptId) => Option.Option<string>;

/** How a script's id is taken out of a configuration's text, handed in likewise: the new text, or nothing when it cannot be done. */
export type RemoveId = (text: string, id: ScriptId) => Option.Option<string>;

/** The script a configuration's text names by id, handed in likewise: none when it names none. */
export type IdIn = (text: string) => Option.Option<ScriptId>;

/** Why a text was left as it is when an id was to be recorded in it. */
export type RecordingRefusal =
  /** The text does not take the id, and names none. */
  | { readonly kind: "changed" }
  /** The text names a script already. It is not overwritten, whether or not it is the same one. */
  | { readonly kind: "has-id"; readonly found: ScriptId };

/**
 * The rule of every recording of a script's id in a configuration, as the
 * change a rewrite of the file is handed: an id found in the text is not
 * overwritten, a text the edit cannot place the id in is left as it is,
 * and a throw of what was handed in is a text that does not take the id.
 * Never throws.
 */
export const recordingChange =
  (how: { readonly edit: RecordId; readonly idIn: IdIn }, id: ScriptId) =>
  (text: string): Either.Either<string, RecordingRefusal> => {
    try {
      const found = how.idIn(text);
      if (Option.isSome(found)) {
        return Either.left({ kind: "has-id", found: found.value });
      }
      return Option.match(how.edit(text, id), {
        onNone: () => Either.left({ kind: "changed" } as const),
        onSome: (edited) => Either.right(edited),
      });
    } catch {
      return Either.left({ kind: "changed" });
    }
  };

/** Why a text was left as it is when a script's id was to be taken out of it. */
export type RemovalRefusal =
  /** The text does not name that script: nothing is to be taken out. */
  | { readonly kind: "not-named" }
  /** The text names it, and the id cannot be taken out alone. */
  | { readonly kind: "held" };

/** The rule of taking a deleted script's id out of a configuration, as the change a rewrite is handed. Never throws. */
export const removalChange =
  (how: { readonly remove: RemoveId; readonly idIn: IdIn }, id: ScriptId) =>
  (text: string): Either.Either<string, RemovalRefusal> => {
    try {
      const found = how.idIn(text);
      if (Option.isNone(found) || found.value !== id) {
        return Either.left({ kind: "not-named" });
      }
      return Option.match(how.remove(text, id), {
        onNone: () => Either.left({ kind: "held" } as const),
        onSome: (edited) => Either.right(edited),
      });
    } catch {
      return Either.left({ kind: "held" });
    }
  };

/**
 * A pull zone's id as a configuration lists it: a positive whole number.
 * The module's own: the pull-zone context and the script's linked zones
 * have theirs, and whoever hands an id in converts it.
 */
export const RecordedZoneId = Schema.Number.pipe(
  Schema.int(),
  Schema.positive(),
  Schema.brand("RecordedZoneId"),
);
export type RecordedZoneId = typeof RecordedZoneId.Type;

/** A recorded zone's id from a number an API answered or a file held, when it can be one. */
export const recordedZoneIdFrom = (
  value: number,
): Option.Option<RecordedZoneId> => Schema.decodeOption(RecordedZoneId)(value);

/** How many characters of a zone's name are written into a configuration. */
const ZONE_NAME_LENGTH = 60;

/**
 * A pull zone's name as it may be written into a configuration beside the
 * zone's id, or none: then the id is written alone. The name is an API's
 * answer and the file is the person's own, so only what can be read there
 * goes in: not empty, no character that is not seen or that changes how a
 * line reads, and at most 60 characters. Nothing is cut or replaced: a
 * name is written as it is or not at all.
 */
export const recordableZoneName = (name: string): Option.Option<string> => {
  const characters = [...name];
  return characters.length > 0 &&
    characters.length <= ZONE_NAME_LENGTH &&
    !characters.some(isInvisible)
    ? Option.some(name)
    : Option.none();
};

/** A pull zone as a configuration's text lists it. */
export interface ListedZone {
  readonly id: Option.Option<RecordedZoneId>;
  readonly name: Option.Option<string>;
}

/** The pull zones a configuration's text lists, in its order, handed in by whoever knows the file's format: none when it lists none, has no section or does not decode. */
export type ZonesIn = (text: string) => ReadonlyArray<ListedZone>;

/** How a pull zone is put into a configuration's text that lists none, handed in likewise: the new text, or nothing when it cannot be done. With no name, the id is written alone. */
export type RecordZoneEntry = (
  text: string,
  zone: {
    readonly id: RecordedZoneId;
    readonly name: Option.Option<string>;
  },
) => Option.Option<string>;

/** How an id is put into the entry of a configuration's text that lists a zone by name alone, handed in likewise: the entry is the one at `index`, which must hold exactly `name` and no id. */
export type RecordZoneId = (
  text: string,
  entry: { readonly index: number; readonly name: string },
  id: RecordedZoneId,
) => Option.Option<string>;

/**
 * Which recording of a pull zone is meant, with how it is made:
 *
 * - `entry`: the configuration lists no zone, and takes this one as its
 *   only entry.
 * - `fill`: the configuration lists a zone by name alone, at `index`, and
 *   that entry takes the id of the zone created under the name.
 */
export type ZoneRecording =
  | {
      readonly kind: "entry";
      readonly edit: RecordZoneEntry;
      readonly zonesIn: ZonesIn;
    }
  | {
      readonly kind: "fill";
      readonly index: number;
      readonly name: string;
      readonly edit: RecordZoneId;
      readonly zonesIn: ZonesIn;
    };

/** Why a text was left as it is when a pull zone was to be recorded in it. */
export type ZoneRecordingRefusal =
  /** The text does not take the zone: it lists zones by now, the entry to fill is not the one that was read, or the edit cannot place it. */
  | { readonly kind: "changed" }
  /** The entry to fill has an id already. It is not overwritten, whether or not it is the same one. */
  | { readonly kind: "has-id"; readonly found: RecordedZoneId };

/**
 * The rule of every recording of a pull zone in a configuration, as the
 * change a rewrite of the file is handed:
 *
 * - a new entry goes only into a list that has none: a list that has
 *   entries by now is left as it is, and nothing is appended;
 * - an id goes only into the entry that was read: the one at that index,
 *   still holding that name and no id. An id found there is not
 *   overwritten;
 * - a text the edit cannot place it in is left as it is, and a throw of
 *   what was handed in is such a text.
 *
 * `name` is what a new entry is written with beside the id; an entry to
 * fill keeps the name it has. Never throws.
 */
export const zoneRecordingChange =
  (
    how: ZoneRecording,
    zone: {
      readonly id: RecordedZoneId;
      readonly name: Option.Option<string>;
    },
  ) =>
  (text: string): Either.Either<string, ZoneRecordingRefusal> => {
    const changed = Either.left({ kind: "changed" } as const);
    try {
      const listed = how.zonesIn(text);
      switch (how.kind) {
        case "entry": {
          if (listed.length > 0) return changed;
          return Option.match(how.edit(text, zone), {
            onNone: () => changed,
            onSome: (edited) => Either.right(edited),
          });
        }
        case "fill": {
          const entry = listed[how.index];
          if (entry === undefined) return changed;
          if (!Option.contains(entry.name, how.name)) return changed;
          if (Option.isSome(entry.id)) {
            return Either.left({ kind: "has-id", found: entry.id.value });
          }
          return Option.match(
            how.edit(text, { index: how.index, name: how.name }, zone.id),
            {
              onNone: () => changed,
              onSome: (edited) => Either.right(edited),
            },
          );
        }
      }
    } catch {
      return changed;
    }
  };
