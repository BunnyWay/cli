import { Either, Option, Schema } from "effect";
import type { CreatableKind, ScriptId } from "../../script/domain/script.ts";
import {
  type ConfiguredName,
  configuredNameFrom,
  type LinkedInFile,
  zonesOfRun,
} from "./deploy-target.ts";
import { isInvisible } from "./invisible.ts";
import { type LinkRefusal, linkedScriptId, rememberedKind } from "./link.ts";
import { CUSTOM_TEMPLATE_KIND } from "./template.ts";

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
 * The project's own configuration file, as it was found before anything
 * else was done: the run's file for `create`, `link` and the picker's
 * offer (the working directory's `bunny.jsonc`, unless the run was given a
 * file), a new project's for `init`. Plain facts: nothing here
 * reads a file. `Why` is the
 * caller's reason for a file it cannot use, carried through to the
 * refusal; `File` is the handle on a file that is there, carried through
 * to the answer.
 */
export type FileHere<Why, File> =
  /** Nothing has the name in the directory. */
  | { readonly kind: "absent" }
  /** Something is at the name that is not read: a symbolic link, dangling or not, or a file over the bound. Only a new project's file is gathered so (`init`): the run's file is read through a link, as every command reads it. */
  | { readonly kind: "not-plain"; readonly why: "link" | "too-long" }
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
 * The link that counts for the run's file of `create`, read once, as
 * text. Which link that is, is the family's rule and the caller's lookup:
 * beside the run's file where that file has a section, the nearest link
 * above otherwise. When the run was given its file, no link counts, and
 * this is `none`. Both the script it names and
 * the kind it remembers are taken from this one read.
 */
export type LinkThatCounts =
  | { readonly kind: "none" }
  /** It is there and could not be read. */
  | { readonly kind: "unusable"; readonly reason: LinkRefusal }
  /** `beside` is whether it is the link file beside the run's file, there or about to be made; false for one found in a directory above. A link counts only when the run found its file, never when it was given it. */
  | { readonly kind: "read"; readonly text: string; readonly beside: boolean };

/** What `creationRecord` is asked with. Gathered by `prepareCreationRecord` itself, never by a command: the package's entry does not export it. */
export interface CreationFacts<Why, File> {
  readonly file: FileHere<Why, File>;
  readonly link: LinkThatCounts;
  /** What the command was given; none for what it was not given. */
  readonly given: {
    readonly name: Option.Option<string>;
    readonly kind: Option.Option<CreatableKind>;
  };
  /** The name of the run's file's directory (the working directory, unless the run was given a file): the script's, when nothing else names it. */
  readonly directoryName: string;
}

/** Why `create` records nothing here, and so creates nothing. A reason, not a sentence. */
export type CreationRefusal<Why> =
  /** The project's file is a symbolic link, or over the bound: nothing is read through it, so whether it names a script is not known. */
  | { readonly kind: "not-plain"; readonly why: "link" | "too-long" }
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

/** Where a script is recorded, a new one by `create` and `init` or an existing one by `link` and the picker's offer: a file made new, a section added to a file that has none, or the missing keys of a section that names no script. */
export type CreationTarget<File> =
  | { readonly row: "new-file" }
  | { readonly row: "add-section"; readonly file: File }
  | { readonly row: "fill-section"; readonly file: File };

/** How `create` records a new script here, decided before anything is created. */
export interface CreationPlan<File> {
  readonly target: CreationTarget<File>;
  /** The name to create under, and what gave it: what the command was given (a flag, or for `init` the directory's name), else the section's `name`, else the directory's name. */
  readonly name: {
    readonly value: string;
    readonly from: "given" | "section" | "directory";
  };
  /** The kind to create, and what gave it: what the command was given, else the section's `type`, else the kind the link that counts remembers. None when nothing gives one: the command asks, or fails. */
  readonly kind: Option.Option<{
    readonly value: CreatableKind;
    readonly from: "given" | "section" | "link";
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
 * the run's file: the one rule, asked before anything is created,
 * prompted for or sent. The first row that is true answers.
 *
 * | the run's file                                                | answer                        |
 * | ------------------------------------------------------------- | ----------------------------- |
 * | the file here is a link or over the bound (`init` only)       | refused: `not-plain(why)`     |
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
  if (file.kind === "not-plain") {
    return Either.left({ kind: "not-plain", why: file.why });
  }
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
      onSome: (value) => ({ value, from: "given" }) as const,
      onNone: () =>
        Option.match(section.name, {
          onSome: (value) => ({ value, from: "section" }) as const,
          onNone: () =>
            ({ value: facts.directoryName, from: "directory" }) as const,
        }),
    }),
    kind: Option.orElse(
      Option.map(given.kind, (value) => ({ value, from: "given" }) as const),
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

/** A script as it is written into a configuration, a new one or one `link` records: its id, and of the name, the kind and the linked zone those that are written (`link` writes no zone). */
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
 * The rule of the one write to a file that exists, as the change a rewrite
 * of the file is handed: `create`'s once the script exists, and `link`'s
 * and the offer's once the script is read. `planned` is what was decided
 * before the creation or the request, with the keys really written:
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

/** The run's file as `link` and the offer read it: through a link, as every command reads it, so never `not-plain`. */
export type FileHereRead<Why, File> = Exclude<
  FileHere<Why, File>,
  { readonly kind: "not-plain" }
>;

/** A key the section keeps: its value, and whether that value is another than the script's. */
export interface KeptKey<Kept> {
  readonly kind: "kept";
  readonly value: Kept;
  readonly differs: boolean;
}

/**
 * What becomes of a key the section may keep, when a script is recorded
 * beside it: none when the section has no such key, so that it is written;
 * otherwise the value it keeps, and whether that value is another than the
 * script's (`value`). The one comparison of a kept key, for `create` and
 * for `link`.
 */
export const keptFate = <Value, Kept extends Value>(
  kept: Option.Option<Kept>,
  value: Value,
): Option.Option<KeptKey<Kept>> =>
  Option.map(kept, (held) => ({
    kind: "kept",
    value: held,
    differs: held !== value,
  }));

/** What `existingRecord` is asked with. Gathered by `prepareExistingRecord` itself, never by a command: the package's entry does not export it. */
export interface ExistingFacts<Why, File> {
  readonly file: FileHereRead<Why, File>;
  /** The id the command was given, when it is one a script can have; none otherwise. */
  readonly given: Option.Option<ScriptId>;
}

/** Where an existing script is recorded: as a new script is, or nowhere, since the section names that script already. */
export type ExistingTarget<File> =
  | CreationTarget<File>
  | { readonly row: "already"; readonly file: File; readonly id: ScriptId };

/** How an existing script is recorded here, decided before anything is sent. */
export interface ExistingPlan<File> {
  readonly target: ExistingTarget<File>;
  /** Which of the two keys beside the id are to be written: one the section has is left as it is. An upper bound: a name the section cannot hold is dropped once the script is read. */
  readonly keys: { readonly name: boolean; readonly type: boolean };
  /** The values of the keys that are left as they are, as the section has them. */
  readonly kept: {
    readonly name: Option.Option<ConfiguredName>;
    readonly type: Option.Option<CreatableKind>;
  };
}

/** Why an existing script is not recorded here, and so nothing is sent. A reason, not a sentence. */
export type ExistingRecordRefusal<Why> =
  /** The configuration here cannot be used, with the caller's reason. */
  | { readonly kind: "unusable"; readonly why: Why }
  /** The section here names a script, and it is not the one given, or none was given. */
  | { readonly kind: "names-a-script"; readonly id: ScriptId }
  /** The file here has no section and no `version` a section can be added under: `found` is the value it has, none when it has no `version`. Its `version` is someone else's and is never changed. */
  | { readonly kind: "version"; readonly found: Option.Option<unknown> };

/**
 * Whether and how `link`, or the picker's offer, records an existing
 * script in the run's file: the one rule, asked before anything is sent.
 * The first row that is true answers.
 *
 * | the run's file                                                | answer                        |
 * | ------------------------------------------------------------- | ----------------------------- |
 * | the file here cannot say whether it has a section             | refused: `unusable(why)`      |
 * | the file here has a section that does not decode              | refused: `unusable(why)`      |
 * | the file here has a section whose `id` is the one given       | `already`                     |
 * | the file here has a section with an `id`                      | refused: `names-a-script(id)` |
 * | the file here has no section, `version` missing or unknown    | refused: `version(found)`     |
 * | the file here has no section, a known `version`               | `add-section`                 |
 * | the file here has a section with no `id`                      | `fill-section`                |
 * | no file here                                                  | `new-file`                    |
 *
 * It is a rule of its own beside `creationRecord`: no link counts against
 * it (whatever is at `.bunny/script.json` here is replaced), a section that
 * names the script given is `already`, and nothing is created, so it gives
 * no name or kind to create with.
 *
 * Each answer carries the keys to write beside the id, `name` and `type`
 * unless the section has them, and the values kept.
 */
export const existingRecord = <Why, File>(
  facts: ExistingFacts<Why, File>,
): Either.Either<ExistingPlan<File>, ExistingRecordRefusal<Why>> => {
  const { file, given } = facts;
  const planned = (
    target: ExistingTarget<File>,
    section: {
      readonly name: Option.Option<ConfiguredName>;
      readonly type: Option.Option<CreatableKind>;
    },
  ): ExistingPlan<File> => ({
    target,
    keys: {
      name: Option.isNone(section.name),
      type: Option.isNone(section.type),
    },
    kept: { name: section.name, type: section.type },
  });
  const nothing = { name: Option.none(), type: Option.none() };
  switch (file.kind) {
    case "unusable":
    case "section-invalid":
      return Either.left({ kind: "unusable", why: file.why });
    case "section": {
      if (Option.isNone(file.id)) {
        return Either.right(
          planned({ row: "fill-section", file: file.file }, file),
        );
      }
      const id = file.id.value;
      if (Option.contains(given, id)) {
        return Either.right(
          planned({ row: "already", file: file.file, id }, file),
        );
      }
      return Either.left({ kind: "names-a-script", id });
    }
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

/**
 * What a template's configuration holds of the account it came from, read
 * from every `scripts` the text writes and every time a key is written,
 * whether or not the section decodes. Handed in by whoever knows the
 * file's format (`TemplateRecordsIn`). Each value is the file's own, as
 * written: escape it before printing.
 */
export interface TemplateRecords {
  /** What the section is: none, an object, or another value. */
  readonly section: "absent" | "object" | "not-object";
  /** Every `scripts.id`. */
  readonly ids: ReadonlyArray<unknown>;
  /** How many `scripts.pullZones` keys there are. */
  readonly zoneLists: number;
  /** How many zones they list, together. */
  readonly zones: number;
  /** Every `scripts.assets.binding`. */
  readonly bindings: ReadonlyArray<unknown>;
  /** The template's `scripts.name`, the last one written. */
  readonly name: Option.Option<unknown>;
  /** What blocks taking the records out, when something does. */
  readonly blocked: Option.Option<TemplateRecordsBlock>;
  /** Whether a comment is beside `scripts.name`, so that it cannot be taken out though the records can. */
  readonly nameCommented: boolean;
}

/** Why a template's records cannot be taken out of its configuration. A reason, not a sentence. */
export type TemplateRecordsBlock =
  /** A comment is beside a key to take out, or where its comma would go. */
  | { readonly kind: "comment" }
  /** A key of the section, or of an object or list element in it, is written twice: the decoder's own issue, its path, and the key's name when the schema does not know it (escape it before printing). */
  | {
      readonly kind: "key-twice";
      readonly path: string;
      readonly key: Option.Option<string>;
    }
  /** The file writes `scripts` twice. */
  | { readonly kind: "scripts-twice" }
  /** The section is nested deeper than it can be walked. */
  | { readonly kind: "too-deep" };

/** The records of a configuration's text, handed in by whoever knows the file's format: none when the text is not an object at all. */
export type TemplateRecordsIn = (
  text: string,
) => Option.Option<TemplateRecords>;

/** Whether the records name a key of the account: an id, a pull zone, or a storage zone's binding. The template's name is never one. */
export const namesAccountKey = (held: TemplateRecords): boolean =>
  held.ids.length > 0 || held.zones > 0 || held.bindings.length > 0;

/**
 * How a template's records are taken out of a configuration's text,
 * handed in likewise: every `id`, `pullZones` and `assets.binding` of the
 * section, and its `name` unless it is the text `keep.name`. Nothing when
 * that cannot be done.
 */
export type StripRecords = (
  text: string,
  keep: { readonly name: Option.Option<string> },
) => Option.Option<string>;

/** What a project is recorded with before any script exists: its name and its kind, those that are written. */
export interface ProjectRecord {
  readonly name: Option.Option<ConfiguredName>;
  readonly type: Option.Option<CreatableKind>;
}

/**
 * How a project is put into a configuration's text, handed in by whoever
 * knows the file's format: with no text, the whole text of a file made
 * new; with a text that has no section, the section added; with one whose
 * section names no script, the keys put into it. Nothing when it cannot be
 * done.
 */
export type RecordProject = (
  text: Option.Option<string>,
  record: ProjectRecord,
) => Option.Option<string>;

/** What a configuration's text is, as whoever knows its format judges it: the facts of `FileHere`, without the handle on the file. */
export type TextJudged<Why> =
  | { readonly kind: "unusable"; readonly why: Why }
  | { readonly kind: "section-invalid"; readonly why: Why }
  | { readonly kind: "no-section"; readonly version: VersionHere }
  | {
      readonly kind: "section";
      readonly id: Option.Option<ScriptId>;
      readonly name: Option.Option<ConfiguredName>;
      readonly type: Option.Option<CreatableKind>;
      readonly listed: ReadonlyArray<unknown>;
    };

/** How a text is judged, handed in likewise. Never throws. */
export type JudgeText<Why> = (text: string) => TextJudged<Why>;

/** The kind a new project was given: a catalogue template is always given one; a custom repository is given one by `--type` alone. */
export type KindGiven =
  | { readonly origin: "catalogue"; readonly kind: CreatableKind }
  | { readonly origin: "custom"; readonly kind: Option.Option<CreatableKind> };

/** What the section says of the kind: read, with its `type` or none, or not read (no section could be read). */
export type SectionKind =
  | { readonly read: false }
  | { readonly read: true; readonly type: Option.Option<CreatableKind> };

/** The kind a project is made: `chosen`; and whether the section's `type` names it, so that a later creation from the file makes it. */
export interface ProjectKind {
  readonly chosen: CreatableKind;
  readonly names: boolean;
}

/**
 * The kind of a new project. The given kind, when there is one; for a
 * custom repository without `--type`, the section's `type`, else
 * `standalone` (`CUSTOM_TEMPLATE_KIND`). `names` is whether the section's
 * `type` is that kind: false when it is another, is absent, or could not
 * be read.
 */
export const projectKind = (
  given: KindGiven,
  section: SectionKind,
): ProjectKind => {
  const sectionType = section.read ? section.type : Option.none();
  const chosen: CreatableKind = (() => {
    switch (given.origin) {
      case "catalogue":
        return given.kind;
      case "custom":
        return Option.getOrElse(
          Option.orElse(given.kind, () => sectionType),
          () => CUSTOM_TEMPLATE_KIND,
        );
    }
  })();
  return { chosen, names: Option.contains(sectionType, chosen) };
};

/** The link beside a new project's file, read once: none, unusable, or its text. Always the project's own: no link above is looked for. */
export type LinkBesideProject =
  | { readonly kind: "none" }
  | { readonly kind: "unusable"; readonly reason: LinkRefusal }
  | { readonly kind: "read"; readonly text: string };

/** What `projectRecord` is asked with: the project's file, the link beside it, the kind given, and the directory's name. */
export interface ProjectFacts {
  readonly file:
    | { readonly kind: "absent" }
    | { readonly kind: "not-plain"; readonly why: "link" | "too-long" }
    /** The system refused the read, with its code. */
    | { readonly kind: "unreadable"; readonly code: string }
    | { readonly kind: "text"; readonly text: string };
  readonly link: LinkBesideProject;
  readonly given: KindGiven;
  /** The project directory's name: the name it is recorded under, when the section can hold it. */
  readonly directoryName: string;
}

/** How `projectRecord` reads and changes a text: each handed in by whoever knows the file's format. */
export interface ProjectRecordHow<Why> {
  readonly judge: JudgeText<Why>;
  /** The caller's reason for a file the system would not read. */
  readonly unreadable: (code: string) => Why;
  readonly recordsIn: TemplateRecordsIn;
  readonly strip: StripRecords;
  readonly edit: RecordProject;
  /** Whether the decoder reads a record of an account in the text's section: an `id`, a `pullZones` or an `assets.binding`. The second half of the post-condition. */
  readonly recordsDecoded: (text: string) => boolean;
}

/** The records a write takes out of a template's file, as they were read. */
export interface ProjectRemovals {
  readonly ids: ReadonlyArray<unknown>;
  readonly zoneLists: number;
  readonly zones: number;
  readonly bindings: ReadonlyArray<unknown>;
  /** The template's name, when it is taken out: it is not the directory's. */
  readonly name: Option.Option<unknown>;
}

/** Whether a set of removals takes anything out. An empty one calls no write. */
export const removesAnything = (removals: ProjectRemovals): boolean =>
  removals.ids.length > 0 ||
  removals.zoneLists > 0 ||
  removals.bindings.length > 0 ||
  Option.isSome(removals.name);

/** What becomes of `scripts.name`. */
export type ProjectNameFate =
  /** The section had none: the directory's is written. */
  | { readonly kind: "written"; readonly value: ConfiguredName }
  /** The template's is the directory's: kept, nothing said. */
  | { readonly kind: "kept"; readonly value: ConfiguredName }
  /** The template's is another: replaced by the directory's. */
  | {
      readonly kind: "replaced";
      readonly value: ConfiguredName;
      readonly old: unknown;
    }
  /** The directory's is not one the section can hold: the template's is taken out and none is written. */
  | { readonly kind: "removed"; readonly old: unknown; readonly asked: string }
  /** The directory's is not one the section can hold and there was none: nothing is written. */
  | { readonly kind: "left-out"; readonly asked: string };

/** What becomes of `scripts.type`: written as the chosen kind, or kept as the template wrote it, `differs` saying whether that is another kind. */
export type ProjectTypeFate =
  | { readonly kind: "written"; readonly value: CreatableKind }
  | {
      readonly kind: "kept";
      readonly value: CreatableKind;
      readonly differs: boolean;
    };

/** Whether the template's name is taken out: replaced by the directory's, or removed with none written. */
export const nameTakenOut = (name: ProjectNameFate): boolean => {
  switch (name.kind) {
    case "replaced":
    case "removed":
      return true;
    case "written":
    case "kept":
    case "left-out":
      return false;
  }
};

/** The name put in the section: the directory's, where the section had none or had another. */
const nameWritten = (name: ProjectNameFate): Option.Option<ConfiguredName> => {
  switch (name.kind) {
    case "written":
    case "replaced":
      return Option.some(name.value);
    case "kept":
    case "removed":
    case "left-out":
      return Option.none();
  }
};

/** The kind put in the section: the chosen one, where the template wrote none. */
const typeWritten = (type: ProjectTypeFate): Option.Option<CreatableKind> => {
  switch (type.kind) {
    case "written":
      return Option.some(type.value);
    case "kept":
      return Option.none();
  }
};

/** The template's kind, when the file keeps a `type` that is not the kind made. */
export const keptOfAnother = (
  type: ProjectTypeFate,
): Option.Option<CreatableKind> => {
  switch (type.kind) {
    case "written":
      return Option.none();
    case "kept":
      return type.differs ? Option.some(type.value) : Option.none();
  }
};

/** How `init` records its project, decided before anything is written. */
export interface ProjectPlan {
  readonly row: "new-file" | "add-section" | "fill-section";
  /** What the write takes out of the template's file, as read at the gather; the write takes out what is there then. */
  readonly removals: ProjectRemovals;
  /** The name the strip keeps: the directory's, when the section can hold it. */
  readonly keep: { readonly name: Option.Option<string> };
  /** What is put in. */
  readonly record: ProjectRecord;
  readonly name: ProjectNameFate;
  readonly type: ProjectTypeFate;
  /** The kind as the file will say it once written: a `type` written is the chosen kind, and a kept one names it unless it differs. What step 9 creates, and its refusals word. */
  readonly kind: ProjectKind;
  /** The kind as the file says it before the write: what a refusal of the preparation or the write words, since the file is left without the `type` the plan would write. */
  readonly kindAsFound: ProjectKind;
  /** Whether a link file that names no script was read beside the file: only then is one removed after the write. */
  readonly linkBeside: boolean;
}

/** What an edit handed in did that no row names: a defect, worded without blaming the file. */
export type EditDefect =
  | { readonly kind: "threw"; readonly name: string }
  | { readonly kind: "nothing" };

/** Why `init` records nothing, or nothing more than the removals. A reason, not a sentence. */
export type ProjectRefusalReason<Why> =
  | { readonly kind: "not-plain"; readonly why: "link" | "too-long" }
  | { readonly kind: "unusable"; readonly why: Why }
  /** The template's records cannot be taken out, for the cause the reader found. */
  | { readonly kind: "records-held"; readonly cause: TemplateRecordsBlock }
  /** An account key is held, and the edit took nothing out for no reason a row names: a defect. */
  | { readonly kind: "records-not-taken"; readonly defect: EditDefect }
  /** No account key is held, and the edit could not change the file for no reason a row names: a defect. */
  | { readonly kind: "unchangeable"; readonly defect: EditDefect }
  | { readonly kind: "link-unusable"; readonly reason: LinkRefusal }
  | { readonly kind: "linked-elsewhere"; readonly id: ScriptId }
  /** A comment beside the template's `scripts.name` keeps it from being replaced with `name`. */
  | {
      readonly kind: "name-held";
      readonly old: unknown;
      readonly name: Option.Option<ConfiguredName>;
    }
  | { readonly kind: "version"; readonly found: Option.Option<unknown> }
  /** The file cannot take the write: the system refuses it, or the insertion cannot be placed. */
  | {
      readonly kind: "cannot-take";
      readonly why:
        | { readonly kind: "unavailable"; readonly code: string }
        | { readonly kind: "edit" };
    }
  /** No file, and none can be made, with the system's code. */
  | { readonly kind: "cannot-create"; readonly code: string }
  /** The file changed between the gather and the write: it appeared, went, became a link, or the post-condition failed. */
  | { readonly kind: "changed" };

/**
 * A refusal of `init`'s record, with every fact its sentence needs, each
 * decided here: the command compares nothing.
 */
export interface ProjectRefusal<Why> {
  readonly reason: ProjectRefusalReason<Why>;
  /** The removals written before the refusal is answered (the "yes" column), when there are any. */
  readonly strip: Option.Option<ProjectRemovals>;
  /** The template's records as read; none when the file was not read (a link, too long, too deep to walk). */
  readonly held: Option.Option<TemplateRecords>;
  /** The kind, as the file the refusal leaves says it. */
  readonly projectKind: ProjectKind;
  /** Whether the file as left holds a `scripts.name` other than the directory's; none when that cannot be known. */
  readonly nameStays: Option.Option<boolean>;
  readonly linkBeside: boolean;
}

/** The records of a text as `TemplateRecords` holds them, as removals: everything, the name only when it goes. */
const removalsOf = (
  held: TemplateRecords,
  name: Option.Option<unknown>,
): ProjectRemovals => ({
  ids: held.ids,
  zoneLists: held.zoneLists,
  zones: held.zones,
  bindings: held.bindings,
  name,
});

/** Whether a name as written is the text `name`. */
const isName = (written: unknown, name: Option.Option<string>): boolean =>
  typeof written === "string" && Option.contains(name, written);

/** Whether the records hold a `scripts.name` that is not the directory's, as the section holds that name: the one rule of a template's name that differs, for the plan and for the file a refusal leaves. */
export const templateNameDiffers = (
  held: TemplateRecords,
  directoryName: string,
): boolean =>
  Option.exists(
    held.name,
    (old) => !isName(old, Option.getRight(configuredNameFrom(directoryName))),
  );

/**
 * Whether and how `init` records its project in the project's
 * configuration, decided before anything is written (step 7). Pure: the
 * template's records are planned out first, and the rows below are asked
 * of the text with every account key taken out and the name settled.
 * The first row that is true answers. The column says whether the
 * removals are written before the refusal is answered: yes, no, or
 * n/a when nothing can be taken out or known.
 *
 * | the project's directory                                                  | answer                                            | removals written first |
 * | ------------------------------------------------------------------------ | ------------------------------------------------- | ---------------------- |
 * | a symbolic link, dangling or not, or one that won the race to the open | `not-plain(link)`                                 | no; `held` none        |
 * | over 1 MiB                                                               | `not-plain(too-long)`                             | no; `held` none        |
 * | cannot say: unreadable, blank, not an object, a parse too deep          | `unusable(why)`                                   | n/a                    |
 * | `scripts` is not an object                                               | `unusable(why)`                                   | n/a                    |
 * | a duplicate in `scripts`, or `scripts` twice, an account key held        | `records-held(key-twice \| scripts-twice)`        | no                     |
 * | a duplicate in `scripts`, or `scripts` twice, no account key held        | `unusable(why)`: the decoder's duplicate issue    | n/a                    |
 * | a comment beside an account key                                          | `records-held(comment)`                           | no                     |
 * | a section too deep to walk                                               | `records-held(too-deep)`                          | no; `held` none        |
 * | a defect: the edit answers nothing for a reason no row names             | `records-not-taken`, or `unchangeable` with none held | no                 |
 * | the link beside cannot be read                                           | `link-unusable`                                   | yes                    |
 * | the link beside names a script                                           | `linked-elsewhere(id)`                            | yes                    |
 * | a comment beside the template's `scripts.name`, which is to change       | `name-held`                                       | yes (the account keys) |
 * | the stripped section does not decode                                     | `unusable(why)`                                   | yes                    |
 * | no section, `version` missing or unknown                                 | `version(found)`                                  | empty set: no write    |
 * | no section, known `version`                                              | `add-section { name, type }`                      | —                      |
 * | a section                                                                | `fill-section`                                    | —                      |
 * | no file                                                                  | `new-file { name, type }`                         | —                      |
 *
 * The rows it shares with `creationRecord` (the file cannot say, the link
 * beside, the version) are asked of the same facts.
 *
 * Three refusals are not this table's, since nothing of the gather shows
 * them; `recordProject` decides them at the preparation and the write,
 * from the plan this answers:
 *
 * | at the preparation or the write                                  | answer                       | removals written first |
 * | ---------------------------------------------------------------- | ---------------------------- | ---------------------- |
 * | the insertion cannot be placed in the stripped text (a dry run)  | `cannot-take(edit)`          | yes                    |
 * | no file, and none can be made                                    | `cannot-create(code)`        | n/a                    |
 * | the file appeared, went or became a link, or the post-condition fails | `changed`               | no                     |
 *
 * Every answer carries the kind (`projectKind`): from the section of the
 * stripped text where there is one, from the gathered text before the
 * strip, and as "not read" where the file was not read or cannot say. A
 * plan carries it twice: `kindAsFound`, as the file says it now, and
 * `kind`, as the file will say it once written, the `type` it writes
 * included.
 * Every refusal carries `nameStays`: whether the file, as the refusal
 * leaves it, holds a `scripts.name` other than the directory's; none where
 * that cannot be known (`not-plain`, `unusable` before the strip, and
 * `too-deep`). A throw of what was handed in is the defect row.
 */
export const projectRecord = <Why>(
  facts: ProjectFacts,
  how: ProjectRecordHow<Why>,
): Either.Either<ProjectPlan, ProjectRefusal<Why>> => {
  const { file, link, given, directoryName } = facts;
  const configured = Option.getRight(configuredNameFrom(directoryName));
  const kindOf = (section: SectionKind) => projectKind(given, section);
  const linkBeside =
    link.kind === "read" && Option.isNone(linkedScriptId(link.text));
  const refuse = (
    reason: ProjectRefusalReason<Why>,
    rest: {
      readonly strip?: Option.Option<ProjectRemovals>;
      readonly held?: Option.Option<TemplateRecords>;
      readonly section: SectionKind;
      readonly nameStays: Option.Option<boolean>;
    },
  ): Either.Either<ProjectPlan, ProjectRefusal<Why>> =>
    Either.left({
      reason,
      strip: Option.filter(rest.strip ?? Option.none(), removesAnything),
      held: rest.held ?? Option.none(),
      projectKind: kindOf(rest.section),
      nameStays: rest.nameStays,
      linkBeside,
    });
  const unread: SectionKind = { read: false };
  const sectionKindOf = (judged: TextJudged<Why>): SectionKind => {
    switch (judged.kind) {
      case "section":
        return { read: true, type: judged.type };
      case "no-section":
        return { read: true, type: Option.none() };
      case "unusable":
      case "section-invalid":
        return unread;
    }
  };
  /** The link rows, asked once the removals are planned: they write the removals first. */
  const linkRefusal = (): Option.Option<ProjectRefusalReason<Why>> => {
    switch (link.kind) {
      case "none":
        return Option.none();
      case "unusable":
        return Option.some({ kind: "link-unusable", reason: link.reason });
      case "read":
        return Option.map(linkedScriptId(link.text), (id) => ({
          kind: "linked-elsewhere" as const,
          id,
        }));
    }
  };
  /** The plan for a file made new, a section added, or a section filled. */
  const planned = (
    row: ProjectPlan["row"],
    removals: ProjectRemovals,
    section: {
      readonly name: Option.Option<unknown>;
      readonly type: Option.Option<CreatableKind>;
    },
    kind: ProjectKind,
  ): ProjectPlan => {
    const templateName = section.name;
    const name: ProjectNameFate = Option.match(templateName, {
      onNone: () =>
        Option.match(configured, {
          onSome: (value) => ({ kind: "written", value }) as const,
          onNone: () => ({ kind: "left-out", asked: directoryName }) as const,
        }),
      onSome: (old) =>
        Option.match(configured, {
          onSome: (value) =>
            isName(old, configured)
              ? ({ kind: "kept", value } as const)
              : ({ kind: "replaced", value, old } as const),
          onNone: () =>
            ({ kind: "removed", old, asked: directoryName }) as const,
        }),
    });
    const type: ProjectTypeFate = Option.match(section.type, {
      onSome: (value) =>
        ({ kind: "kept", value, differs: value !== kind.chosen }) as const,
      onNone: () => ({ kind: "written", value: kind.chosen }) as const,
    });
    // The file once written names the kind unless it keeps a `type` of another.
    const written: ProjectKind = {
      chosen: kind.chosen,
      names: Option.isNone(keptOfAnother(type)),
    };
    return {
      row,
      removals,
      keep: { name: configured },
      record: {
        name: nameWritten(name),
        type: typeWritten(type),
      },
      name,
      type,
      kind: written,
      kindAsFound: kind,
      linkBeside,
    };
  };
  const nothing: ProjectRemovals = {
    ids: [],
    zoneLists: 0,
    zones: 0,
    bindings: [],
    name: Option.none(),
  };

  switch (file.kind) {
    case "not-plain":
      return refuse(
        { kind: "not-plain", why: file.why },
        { section: unread, nameStays: Option.none() },
      );
    case "unreadable":
      return refuse(
        { kind: "unusable", why: how.unreadable(file.code) },
        { section: unread, nameStays: Option.none() },
      );
    case "absent":
      return Option.match(linkRefusal(), {
        onSome: (reason) =>
          refuse(reason, { section: unread, nameStays: Option.some(false) }),
        onNone: () =>
          Either.right(
            planned(
              "new-file",
              nothing,
              { name: Option.none(), type: Option.none() },
              kindOf({ read: true, type: Option.none() }),
            ),
          ),
      });
    case "text":
      break;
  }

  const { text } = file;
  let judged: TextJudged<Why>;
  let held: TemplateRecords;
  try {
    judged = how.judge(text);
    if (judged.kind === "unusable") {
      return refuse(
        { kind: "unusable", why: judged.why },
        { section: unread, nameStays: Option.none() },
      );
    }
    const read = how.recordsIn(text);
    if (Option.isNone(read)) {
      return refuse(
        { kind: "unchangeable", defect: { kind: "nothing" } },
        { section: sectionKindOf(judged), nameStays: Option.none() },
      );
    }
    held = read.value;
  } catch (cause) {
    return refuse(
      { kind: "unchangeable", defect: defectOf(cause) },
      { section: unread, nameStays: Option.none() },
    );
  }
  const before = sectionKindOf(judged);
  const nameDiffers = templateNameDiffers(held, directoryName);
  const asRead = { held: Option.some(held), section: before } as const;
  const stays = Option.some(nameDiffers);
  if (held.section === "not-object" && judged.kind === "section-invalid") {
    return refuse(
      { kind: "unusable", why: judged.why },
      { ...asRead, nameStays: stays },
    );
  }
  if (Option.isSome(held.blocked)) {
    const cause = held.blocked.value;
    switch (cause.kind) {
      case "key-twice":
      case "scripts-twice":
        if (!namesAccountKey(held) && judged.kind === "section-invalid") {
          return refuse(
            { kind: "unusable", why: judged.why },
            { ...asRead, nameStays: stays },
          );
        }
        return refuse(
          { kind: "records-held", cause },
          { ...asRead, nameStays: stays },
        );
      case "comment":
        return refuse(
          { kind: "records-held", cause },
          { ...asRead, nameStays: stays },
        );
      case "too-deep":
        return refuse(
          { kind: "records-held", cause },
          { held: Option.none(), section: unread, nameStays: Option.none() },
        );
    }
    // Every block above is refused here, so a block with no case would go on to the strip, and it does not compile.
    cause satisfies never;
  }

  // A comment beside a name that is to change: the account keys are taken out, and the name stays.
  const nameHeld = nameDiffers && held.nameCommented;
  const keep: { readonly name: Option.Option<string> } = nameHeld
    ? {
        name: Option.filter(
          held.name,
          (old): old is string => typeof old === "string",
        ),
      }
    : { name: configured };
  const removals = removalsOf(
    held,
    nameDiffers && !nameHeld ? held.name : Option.none(),
  );
  const defect = (what: EditDefect) =>
    refuse(
      namesAccountKey(held)
        ? { kind: "records-not-taken", defect: what }
        : { kind: "unchangeable", defect: what },
      { ...asRead, nameStays: stays },
    );
  let stripped: string;
  let after: TextJudged<Why>;
  try {
    const answer = how.strip(text, keep);
    if (Option.isNone(answer)) return defect({ kind: "nothing" });
    stripped = answer.value;
    after = how.judge(stripped);
  } catch (cause) {
    return defect(defectOf(cause));
  }
  const yes = {
    held: Option.some(held),
    strip: Option.some(removals),
    section: sectionKindOf(after),
  } as const;
  const linked = linkRefusal();
  if (Option.isSome(linked)) {
    return refuse(linked.value, { ...yes, nameStays: Option.some(nameHeld) });
  }
  if (nameHeld) {
    return refuse(
      {
        kind: "name-held",
        old: Option.getOrUndefined(held.name),
        name: configured,
      },
      { ...yes, nameStays: Option.some(true) },
    );
  }
  const kind = kindOf(sectionKindOf(after));
  switch (after.kind) {
    case "unusable":
    case "section-invalid":
      return refuse(
        { kind: "unusable", why: after.why },
        { ...yes, nameStays: Option.some(false) },
      );
    case "no-section":
      if (after.version === "known") {
        return Either.right(
          planned(
            "add-section",
            removals,
            { name: Option.none(), type: Option.none() },
            kind,
          ),
        );
      }
      return refuse(
        {
          kind: "version",
          found:
            after.version === "missing"
              ? Option.none()
              : Option.some(after.version.unknown),
        },
        { ...yes, nameStays: Option.some(false) },
      );
    case "section":
      return Either.right(
        planned(
          "fill-section",
          removals,
          { name: held.name, type: after.type },
          kind,
        ),
      );
  }
};

/** What a throw of an edit handed in was, by its class's name alone: nothing of its message, which may quote the file. */
const defectOf = (cause: unknown): EditDefect => ({
  kind: "threw",
  name:
    cause instanceof Error
      ? cause.constructor.name
      : typeof cause === "object" && cause !== null
        ? "object"
        : typeof cause,
});

/** Why the text at the write did not take step 7's one write. */
export type ProjectChangeRefusal =
  /** The removals were refused on the text at the write: `held` is what the reader found there (with the cause that appeared since the gather), none when it found nothing. */
  | {
      readonly kind: "records-held";
      readonly held: Option.Option<TemplateRecords>;
    }
  /** The removals were made and the insertion was refused. */
  | { readonly kind: "insertion" }
  /** The edited text still names a record: an edit that is not what it says. */
  | { readonly kind: "changed" }
  /** The change overflowed the stack. */
  | { readonly kind: "too-deep" }
  /** The change threw something else, or an edit answered nothing for no reason the reader names. */
  | {
      readonly kind: "defect";
      readonly defect: EditDefect;
      readonly held: Option.Option<TemplateRecords>;
    };

/**
 * The one write of step 7, as the change a rewrite is handed:
 * the removals, then, unless `removalsOnly`, the insertion of `record`,
 * on the text as it is at the write.
 *
 * - The text at the write is read again for its records: the removals take
 *   out what is there then, and `seen` is told what that was, which is
 *   what a success's lines come from.
 * - Every write passes its post-condition two ways: no record in any
 *   `scripts` the text writes, by the lenient reader, and none where the
 *   decoder reads the section. A text that fails it is `changed`.
 * - It never throws: a `RangeError` is `too-deep`, anything else the
 *   defect, which claims nothing about why.
 */
export const projectRecordChange =
  <Why>(
    planned: {
      readonly keep: { readonly name: Option.Option<string> };
      readonly record: ProjectRecord;
      readonly removalsOnly: boolean;
    },
    how: Pick<
      ProjectRecordHow<Why>,
      "recordsIn" | "strip" | "edit" | "recordsDecoded"
    >,
    seen: (held: Option.Option<TemplateRecords>) => void = () => undefined,
  ) =>
  (text: string): Either.Either<string, ProjectChangeRefusal> => {
    let held = Option.none<TemplateRecords>();
    try {
      held = how.recordsIn(text);
      seen(held);
      const stripped = how.strip(text, planned.keep);
      if (Option.isNone(stripped)) {
        return Option.exists(held, (records) => Option.isSome(records.blocked))
          ? Either.left({ kind: "records-held", held })
          : Either.left({
              kind: "defect",
              defect: { kind: "nothing" },
              held,
            });
      }
      const inserts =
        !planned.removalsOnly &&
        (Option.isSome(planned.record.name) ||
          Option.isSome(planned.record.type));
      const edited = inserts
        ? how.edit(Option.some(stripped.value), planned.record)
        : Option.some(stripped.value);
      if (Option.isNone(edited)) return Either.left({ kind: "insertion" });
      const left = how.recordsIn(edited.value);
      if (
        Option.isNone(left) ||
        left.value.ids.length > 0 ||
        left.value.zoneLists > 0 ||
        left.value.bindings.length > 0 ||
        how.recordsDecoded(edited.value)
      ) {
        return Either.left({ kind: "changed" });
      }
      return Either.right(edited.value);
    } catch (cause) {
      if (cause instanceof RangeError) return Either.left({ kind: "too-deep" });
      return Either.left({ kind: "defect", defect: defectOf(cause), held });
    }
  };

/** A refusal of `init`'s record made at the write: its reason, the records the text at the write held, and whether a name other than the directory's stays. */
export interface RefusalAtWrite<Why> {
  readonly reason: ProjectRefusalReason<Why>;
  readonly held: Option.Option<TemplateRecords>;
  readonly nameStays: Option.Option<boolean>;
}

/**
 * What the text at the write refused, as `init`'s refusal.
 * Pure: the one mapping of a `ProjectChangeRefusal`, but for `insertion`,
 * whose removals the use case writes first. `seen` is what the reader
 * found in the text at the write, which `changed` does not carry. The file
 * is left as it was, so `nameStays` is read from `held`.
 *
 * | at the write                        | reason                       | held       | nameStays     |
 * | ----------------------------------- | ---------------------------- | ---------- | ------------- |
 * | `records-held`, with a cause        | `records-held(cause)`        | as read    | from `held`   |
 * | `records-held`, with none           | `records-not-taken(nothing)` | as read    | from `held`   |
 * | `changed`                           | `changed`                    | `seen`     | from `held`   |
 * | `too-deep`                          | `records-held(too-deep)`     | none       | none          |
 * | `defect`, an account key held       | `records-not-taken(defect)`  | as read    | from `held`   |
 * | `defect`, none held                 | `unchangeable(defect)`       | as read    | from `held`   |
 */
export const refusalAtWrite = <Why>(
  refusal: Exclude<ProjectChangeRefusal, { readonly kind: "insertion" }>,
  seen: Option.Option<TemplateRecords>,
  directoryName: string,
): RefusalAtWrite<Why> => {
  const read = (
    reason: ProjectRefusalReason<Why>,
    held: Option.Option<TemplateRecords>,
  ): RefusalAtWrite<Why> => ({
    reason,
    held,
    nameStays: Option.map(held, (records) =>
      templateNameDiffers(records, directoryName),
    ),
  });
  switch (refusal.kind) {
    case "records-held":
      return read(
        Option.match(
          Option.flatMap(refusal.held, (held) => held.blocked),
          {
            onSome: (cause) => ({ kind: "records-held", cause }),
            onNone: () => ({
              kind: "records-not-taken",
              defect: { kind: "nothing" },
            }),
          },
        ),
        refusal.held,
      );
    case "changed":
      return read({ kind: "changed" }, seen);
    case "too-deep":
      // Nothing could be read of the file at the write: whether a name stays is not known.
      return {
        reason: { kind: "records-held", cause: { kind: "too-deep" } },
        held: Option.none(),
        nameStays: Option.none(),
      };
    case "defect":
      return read(
        Option.exists(refusal.held, namesAccountKey)
          ? { kind: "records-not-taken", defect: refusal.defect }
          : { kind: "unchangeable", defect: refusal.defect },
        refusal.held,
      );
  }
};
