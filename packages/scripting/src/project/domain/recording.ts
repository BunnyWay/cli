import { Either, Option } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";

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
