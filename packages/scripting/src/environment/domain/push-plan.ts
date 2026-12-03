import { Data, Either, Redacted } from "effect";
import {
  type EntryToSet,
  type EnvEntry,
  type EnvName,
  envName,
  findEntry,
  looksSecret,
} from "./env-entry.ts";

/** One line of a `.env` file: a key as written and its value. */
export interface FileEntry {
  readonly key: string;
  readonly value: string;
}

/** Names given to force a kind that the entries to push do not hold. */
export class ForcedNamesAbsent extends Data.TaggedError("ForcedNamesAbsent")<{
  /** Whether they were forced to be secrets, or plain variables. */
  readonly secret: boolean;
  readonly missing: ReadonlyArray<EnvName>;
  /** The keys there are, as written. */
  readonly available: ReadonlyArray<string>;
}> {}

/** Names forced to be a secret and a plain variable at once. */
export class ForcedBothKinds extends Data.TaggedError("ForcedBothKinds")<{
  readonly names: ReadonlyArray<EnvName>;
}> {}

/** Names as a flag lists them: separated by commas, repeated, in any case. */
export const forcedNames = (
  given: string | ReadonlyArray<string> | undefined,
): ReadonlySet<EnvName> =>
  new Set(
    [given ?? []]
      .flat()
      .flatMap((value) => value.split(","))
      .map((value) => value.trim())
      .filter((value) => value !== "")
      .map(envName),
  );

/**
 * Which of the entries are secrets before anyone is asked: a forced secret,
 * then a forced plain variable, then the guess from the name. Answers with
 * the keys as written. Refuses a forced name no entry holds, the secrets
 * first, and then a name forced both ways.
 */
export const guessSecrets = (
  entries: ReadonlyArray<FileEntry>,
  forcedSecret: ReadonlySet<EnvName>,
  forcedPlain: ReadonlySet<EnvName>,
): Either.Either<ReadonlySet<string>, ForcedNamesAbsent | ForcedBothKinds> => {
  const present = new Set(entries.map((entry) => envName(entry.key)));
  for (const [secret, forced] of [
    [true, forcedSecret],
    [false, forcedPlain],
  ] as const) {
    const missing = [...forced].filter((name) => !present.has(name));
    if (missing.length > 0) {
      return Either.left(
        new ForcedNamesAbsent({
          secret,
          missing,
          available: entries.map((entry) => entry.key),
        }),
      );
    }
  }
  const both = [...forcedSecret].filter((name) => forcedPlain.has(name));
  if (both.length > 0) return Either.left(new ForcedBothKinds({ names: both }));
  return Either.right(
    new Set(
      entries
        .map((entry) => entry.key)
        .filter((key) => {
          const name = envName(key);
          if (forcedSecret.has(name)) return true;
          if (forcedPlain.has(name)) return false;
          return looksSecret(key);
        }),
    ),
  );
};

/** What a push does with one entry of the file. */
export type PushStep =
  | {
      readonly _tag: "Write";
      readonly entry: EntryToSet;
      /** Whether the script was read to hold the name already, in either spelling. */
      readonly existing: boolean;
    }
  | {
      readonly _tag: "Skip";
      readonly name: EnvName;
      readonly secret: boolean;
      /** The kind of the entry that holds the name. */
      readonly heldAs: EnvEntry["_tag"];
    };

/**
 * One step per chosen entry, in the file's order. The first entry of the
 * environment whose name is that one without regard to case decides: of the
 * other kind, the entry is skipped; of the same kind, it is an update; none,
 * a creation. A script that holds a variable and a secret of one name is
 * decided by whichever sorts first, which is not what setting one name does
 * (`heldByOtherKind`): both are the commands' rules as they were.
 *
 * "Existing" is what was read, not what the API will do: for a name stored
 * in another spelling the API creates a second entry.
 */
export const pushPlan = (
  chosen: ReadonlyArray<FileEntry>,
  secretKeys: ReadonlySet<string>,
  environment: ReadonlyArray<EnvEntry>,
): ReadonlyArray<PushStep> =>
  chosen.map((entry): PushStep => {
    const name = envName(entry.key);
    const secret = secretKeys.has(entry.key);
    const held = findEntry(environment, name);
    if (held._tag === "Some" && (held.value._tag === "Secret") !== secret) {
      return { _tag: "Skip", name, secret, heldAs: held.value._tag };
    }
    return {
      _tag: "Write",
      entry: secret
        ? { secret, name, value: Redacted.make(entry.value) }
        : { secret, name, value: entry.value },
      existing: held._tag === "Some",
    };
  });
