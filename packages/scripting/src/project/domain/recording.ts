import { Either, Option, Schema } from "effect";
import type { CreatableKind, ScriptId } from "../../script/domain/script.ts";
import {
  type ConfiguredName,
  type LinkedInFile,
  zonesOfRun,
} from "./deploy-target.ts";
import { isInvisible } from "./invisible.ts";
import { type LinkRefusal, linkedScriptId, rememberedKind } from "./link.ts";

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

/** What a configuration's root says of its `version`, as whoever knows the file's format found it: one this CLI knows, none, or another value, which is the file's own (escape it before printing). */
export type VersionHere = "known" | "missing" | { readonly unknown: unknown };

/**
 * The working directory's own configuration file, as `create` found it
 * before anything else was done. Plain facts: nothing here reads a file.
 * `Why` is the caller's reason for a file it cannot use, carried through
 * to the refusal; `File` is the caller's handle on a file that is there,
 * carried through to the answer.
 */
export type FileHere<Why, File> =
  /** Nothing has the name in the working directory. */
  | { readonly kind: "absent" }
  /** It is there and cannot say whether it has a `scripts` section: it cannot be read, is blank, or is not an object. */
  | { readonly kind: "unusable"; readonly why: Why }
  /** It has a section, and the section, or the `version` beside it, does not decode. */
  | { readonly kind: "section-invalid"; readonly why: Why }
  /** An object with no section. */
  | {
      readonly kind: "no-section";
      readonly file: File;
      readonly version: VersionHere;
    }
  /** A section that decodes: the script it names, the name and the kind it gives, and the pull zones it lists, in its order. */
  | {
      readonly kind: "section";
      readonly file: File;
      readonly id: Option.Option<ScriptId>;
      readonly name: Option.Option<ConfiguredName>;
      readonly type: Option.Option<CreatableKind>;
      readonly listed: ReadonlyArray<unknown>;
    };

/**
 * The link that counts for a directory `create` runs in, read once, as
 * text. Which link that is, is the family's rule and the caller's lookup:
 * beside the working directory's configuration where that file has a
 * section, the nearest link above otherwise. Both the script it names and
 * the kind it remembers are taken from this one read.
 */
export type LinkThatCounts =
  | { readonly kind: "none" }
  /** It is there and could not be read. */
  | { readonly kind: "unusable"; readonly reason: LinkRefusal }
  /** `beside` is whether it is the working directory's own link file, which sits beside the configuration that is there or is about to be made; false for one found in a directory above. */
  | { readonly kind: "read"; readonly text: string; readonly beside: boolean };

/** What `creationRecord` is asked with. */
export interface CreationFacts<Why, File> {
  readonly file: FileHere<Why, File>;
  readonly link: LinkThatCounts;
  /** What the command's flags gave; none for a flag that was not given. */
  readonly given: {
    readonly name: Option.Option<string>;
    readonly kind: Option.Option<CreatableKind>;
  };
  /** The working directory's name: the script's, when nothing else names it. */
  readonly directoryName: string;
}

/** Why `create` records nothing here, and so creates nothing. A reason, not a sentence. */
export type CreationRefusal<Why> =
  /** The link that counts is there and cannot be read: whether it names a script is not known. */
  | { readonly kind: "link-unusable"; readonly reason: LinkRefusal }
  /** The link that counts names a script: the directory is that script's. */
  | { readonly kind: "linked-elsewhere"; readonly id: ScriptId }
  /** The configuration here cannot be used, with the caller's reason. */
  | { readonly kind: "unusable"; readonly why: Why }
  /** The section here names a script already. */
  | { readonly kind: "names-a-script"; readonly id: ScriptId }
  /** The file here has no section and no `version` a section can be added under: `found` is the value it has, none when it has no `version`. Its `version` is someone else's and is never changed. */
  | { readonly kind: "version"; readonly found: Option.Option<unknown> };

/** Where a new script is recorded: a file made new, a section added to a file that has none, or the missing keys of a section that names no script. */
export type CreationTarget<File> =
  | { readonly row: "new-file" }
  | { readonly row: "add-section"; readonly file: File }
  | { readonly row: "fill-section"; readonly file: File };

/** How `create` records a new script here, decided before anything is created. */
export interface CreationPlan<File> {
  readonly target: CreationTarget<File>;
  /** The name to create under, and what gave it: the flag, else the section's `name`, else the directory's name. */
  readonly name: {
    readonly value: string;
    readonly from: "flag" | "section" | "directory";
  };
  /** The kind to create, and what gave it: the flag, else the section's `type`, else the kind the link that counts remembers. None when nothing gives one: the command asks, or fails. */
  readonly kind: Option.Option<{
    readonly value: CreatableKind;
    readonly from: "flag" | "section" | "link";
  }>;
  /** Which of the two keys beside the id are to be written: one the section has is left as it is. An upper bound: a name the section cannot hold is dropped once the script exists. */
  readonly keys: { readonly name: boolean; readonly type: boolean };
  /** The values of the keys that are left as they are, as the section has them. */
  readonly kept: {
    readonly name: Option.Option<ConfiguredName>;
    readonly type: Option.Option<CreatableKind>;
  };
  /** What becomes of the new script's linked zone in this file, by the rule of every run that creates (`zonesOfRun`): `record` for a list that is absent or empty, `leave` beside one that has entries. */
  readonly linked: LinkedInFile;
  /** Whether a link file was read beside the file that is written. Only then is one removed after the write: a link nobody read is not removed. */
  readonly linkBeside: boolean;
}

/** What the link that counts settles for `creationRecord`: its refusal, or the kind it remembers and whether it lies beside the file. A function with a declared answer, so a kind of link with no case does not compile. */
const linkSettled = (
  link: LinkThatCounts,
): Either.Either<
  {
    readonly remembered: Option.Option<CreatableKind>;
    readonly beside: boolean;
  },
  CreationRefusal<never>
> => {
  switch (link.kind) {
    case "none":
      return Either.right({ remembered: Option.none(), beside: false });
    case "unusable":
      return Either.left({ kind: "link-unusable", reason: link.reason });
    case "read": {
      const linked = linkedScriptId(link.text);
      if (Option.isSome(linked)) {
        return Either.left({ kind: "linked-elsewhere", id: linked.value });
      }
      return Either.right({
        remembered: rememberedKind(link.text),
        beside: link.beside,
      });
    }
  }
};

/**
 * Whether and how `create` records the script it is about to create in
 * the working directory's configuration: the one rule, asked before
 * anything is created, prompted for or sent. The first row that is true
 * answers.
 *
 * | the working directory                                         | answer                        |
 * | ------------------------------------------------------------- | ----------------------------- |
 * | the file here cannot say whether it has a section             | refused: `unusable(why)`      |
 * | the link that counts cannot be read                           | refused: `link-unusable(why)` |
 * | the link that counts names a script                           | refused: `linked-elsewhere`   |
 * | the file here has a section that does not decode              | refused: `unusable(why)`      |
 * | the file here has a section with an `id`                      | refused: `names-a-script(id)` |
 * | the file here has no section, `version` missing or unknown    | refused: `version(found)`     |
 * | the file here has no section, a known `version`               | `add-section`                 |
 * | the file here has a section with no `id`                      | `fill-section`                |
 * | no file here                                                  | `new-file`                    |
 *
 * The link rows come before every row that has read the file's section: a
 * directory tied to another script by the link that counts is refused
 * whatever its configuration says. They come after the first row because
 * which link counts depends on whether the file here has a section, and a
 * file that cannot say has no link to look up: its own row answers.
 *
 * Each writable answer carries:
 *
 * - the name: the flag, else the section's `name`, else the directory's;
 * - the kind: the flag, else the section's `type`, else the kind the link
 *   that counts remembers (a link that names no script and holds a kind),
 *   else none;
 * - the keys to write beside the id: `name` and `type` unless the section
 *   has them, in which case its values are kept;
 * - `zonesOfRun`'s answer for the linked zone, for a run that creates and
 *   deploys no assets.
 */
export const creationRecord = <Why, File>(
  facts: CreationFacts<Why, File>,
): Either.Either<CreationPlan<File>, CreationRefusal<Why>> => {
  const { file, link, given } = facts;
  if (file.kind === "unusable") {
    return Either.left({ kind: "unusable", why: file.why });
  }
  const settled = linkSettled(link);
  if (Either.isLeft(settled)) return Either.left(settled.left);
  const { remembered, beside: linkBeside } = settled.right;
  const planned = (
    target: CreationTarget<File>,
    section: {
      readonly name: Option.Option<ConfiguredName>;
      readonly type: Option.Option<CreatableKind>;
      readonly listed: ReadonlyArray<unknown>;
    },
  ): CreationPlan<File> => ({
    target,
    name: Option.match(given.name, {
      onSome: (value) => ({ value, from: "flag" }) as const,
      onNone: () =>
        Option.match(section.name, {
          onSome: (value) => ({ value, from: "section" }) as const,
          onNone: () =>
            ({ value: facts.directoryName, from: "directory" }) as const,
        }),
    }),
    kind: Option.orElse(
      Option.map(given.kind, (value) => ({ value, from: "flag" }) as const),
      () =>
        Option.orElse(
          Option.map(
            section.type,
            (value) => ({ value, from: "section" }) as const,
          ),
          () =>
            Option.map(
              remembered,
              (value) => ({ value, from: "link" }) as const,
            ),
        ),
    ),
    keys: {
      name: Option.isNone(section.name),
      type: Option.isNone(section.type),
    },
    kept: { name: section.name, type: section.type },
    linked: zonesOfRun({
      creates: true,
      assets: Option.none(),
      listed: section.listed,
    }).linked,
    linkBeside,
  });
  const nothing = { name: Option.none(), type: Option.none(), listed: [] };
  switch (file.kind) {
    case "section-invalid":
      return Either.left({ kind: "unusable", why: file.why });
    case "section":
      return Option.match(file.id, {
        onSome: (id) => Either.left({ kind: "names-a-script", id } as const),
        onNone: () =>
          Either.right(planned({ row: "fill-section", file: file.file }, file)),
      });
    case "no-section":
      if (file.version === "known") {
        return Either.right(
          planned({ row: "add-section", file: file.file }, nothing),
        );
      }
      return Either.left({
        kind: "version",
        found:
          file.version === "missing"
            ? Option.none()
            : Option.some(file.version.unknown),
      });
    case "absent":
      return Either.right(planned({ row: "new-file" }, nothing));
  }
};

/** A new script as it is written into a configuration: its id, and of the name, the kind and the linked zone those that are written. */
export interface CreationWritten {
  readonly id: ScriptId;
  readonly name: Option.Option<string>;
  readonly type: Option.Option<CreatableKind>;
  readonly zone: Option.Option<{
    readonly id: RecordedZoneId;
    readonly name: Option.Option<string>;
  }>;
}

/**
 * How a new script is put into a configuration's text, handed in by
 * whoever knows the file's format: the new text, or nothing when it cannot
 * be done. With no text, the whole text of a file made new; with a text
 * that has no section, the section added; with one whose section names no
 * script, the keys put into it.
 */
export type RecordCreated = (
  text: Option.Option<string>,
  written: CreationWritten,
) => Option.Option<string>;

/** What the section of a configuration's text holds of the keys a new script is written with, handed in likewise: none when the text has no section, or does not decode. */
export type CreatedKeysIn = (text: string) => Option.Option<{
  readonly id: Option.Option<ScriptId>;
  readonly name: boolean;
  readonly type: boolean;
  /** How many pull zones the section lists. */
  readonly zones: number;
}>;

/** Why a text was left as it is when a new script was to be recorded in it. */
export type CreationRecordRefusal =
  /** The text does not take the keys that were to be written, and names no script: a section appeared or went, a key that was to be written is there by now, the list has entries by now, or the edit cannot place them. */
  | {
      readonly kind: "changed";
      /** How many pull zones the text's section lists as it now stands, so that whoever words the remedy does not tell anyone to set a list over one that has entries. None when that is not known: the reader finds no section in the text (it has none, or does not decode), or the reader threw. */
      readonly zones: Option.Option<number>;
    }
  /** The text names a script now. It is not overwritten, whether or not it is the same one. */
  | { readonly kind: "has-id"; readonly found: ScriptId };

/**
 * The rule of `create`'s one write to a file that exists, as the change a
 * rewrite of the file is handed. `planned` is what was decided before the
 * creation, with the keys really written:
 *
 * - a text that names a script by now is not overwritten;
 * - a section is added only to a text that has none, and keys are put
 *   only into a section that is there;
 * - a key that was to be written and is there by now is not written a
 *   second time, and a zone is not added to a list that has entries by
 *   now: the text is left as it is;
 * - a text the edit cannot place the keys in is left as it is, and a throw
 *   of what was handed in is such a text.
 *
 * Never throws: a rewrite runs it where a throw would be a defect, once
 * the script exists.
 */
export const creationRecordChange =
  (
    planned: {
      readonly row: "add-section" | "fill-section";
      readonly written: CreationWritten;
    },
    how: { readonly edit: RecordCreated; readonly keysIn: CreatedKeysIn },
  ) =>
  (text: string): Either.Either<string, CreationRecordRefusal> => {
    // What the reader said of the list, kept where the edit's throw can still answer with it.
    let zones = Option.none<number>();
    const changed = (): Either.Either<string, CreationRecordRefusal> =>
      Either.left({ kind: "changed", zones });
    try {
      const { row, written } = planned;
      const held = how.keysIn(text);
      zones = Option.map(held, (keys) => keys.zones);
      if (Option.isSome(held) && Option.isSome(held.value.id)) {
        return Either.left({ kind: "has-id", found: held.value.id.value });
      }
      // A function with a declared answer, so a row with no case does not compile.
      const takes = (): boolean => {
        switch (row) {
          case "add-section":
            return Option.isNone(held);
          case "fill-section": {
            if (Option.isNone(held)) return false;
            const { name, type, zones: listed } = held.value;
            if (Option.isSome(written.name) && name) return false;
            if (Option.isSome(written.type) && type) return false;
            return !(Option.isSome(written.zone) && listed > 0);
          }
        }
      };
      if (!takes()) return changed();
      return Option.match(how.edit(Option.some(text), written), {
        onNone: changed,
        onSome: (edited) => Either.right(edited),
      });
    } catch {
      return changed();
    }
  };

/** The whole text of a configuration made new for a script, or nothing when the edit handed in gives none or throws. Never throws. */
export const creationFileText = (
  written: CreationWritten,
  how: { readonly edit: RecordCreated },
): Option.Option<string> => {
  try {
    return how.edit(Option.none(), written);
  } catch {
    return Option.none();
  }
};
