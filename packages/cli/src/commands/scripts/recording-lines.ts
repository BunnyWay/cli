import { isAbsolute, relative } from "node:path";
import { CURRENT_VERSION } from "@bunny.net/config";
import type {
  CreatableKind,
  CreatedHere,
  CreationWritten,
  NewScriptNotRecorded,
  PullZoneNotRecordable,
  PullZoneNotRecorded,
  RecordedZone,
  RecordedZoneId,
  ScriptCreatedNotRecorded,
  ScriptId,
  ScriptIdNotRecordable,
} from "@bunny.net/scripting";
import { Option } from "effect";
import { SCHEMA_REF } from "@/core/bunny-config.ts";
import { rerun } from "./config-flag.ts";
import { printableKey } from "./project-config.ts";
import { linkNotRemovedLine } from "./project-script.ts";

/**
 * What the commands that record a script say of its recording in
 * `bunny.jsonc`: the lines `deploy --force`, `create` and `init` share,
 * the reasons a write was not made, in words, and the words of a link
 * file removed beside the file, which `link` and the picker's offer use
 * too. One place, so that the commands cannot come to say the same thing
 * in two ways.
 */

/** A path as the person reads it from `from`, the directory they ran the command in. One that is not absolute is a bare name already: the directory was gone when it was made. */
export const shownFrom = (from: string, path: string): string =>
  isAbsolute(path) ? relative(from, path) : path;

/** The command whose run a file changed during, as its reason names it. */
export type During = "the deploy" | "the creation";

/** Why a file cannot take an id or a zone, found out before anything was written, in words. One closed list. */
export const notRecordableReason = (
  reason: ScriptIdNotRecordable["reason"] | PullZoneNotRecordable["reason"],
): string => {
  switch (reason.kind) {
    case "unavailable":
      return reason.code;
    case "edit":
      return "a comment is where it would go";
  }
};

/** Why a script's id was not written to a file that names no script, in words. One closed list; a file that names a script by now has a sentence of its own. */
export const idNotRecordedReason = (
  reason: Exclude<ScriptCreatedNotRecorded["reason"], { kind: "has-id" }>,
  during: During,
): string => {
  switch (reason.kind) {
    case "unavailable":
      return reason.code;
    case "gone":
      return "the file is no longer there";
    case "changed":
      return `the file changed during ${during}`;
    // A preparation that failed is said in its own words: the file did not change, it never took the write.
    case "not-recordable":
      return notRecordableReason(reason.why);
  }
};

/** Why a pull zone was not written, in words. One closed list. */
export const zoneNotRecordedReason = (
  reason: PullZoneNotRecorded["reason"],
  during: During,
): string => {
  switch (reason.kind) {
    case "unavailable":
    case "gone":
    case "changed":
      return idNotRecordedReason(reason, during);
    case "not-recordable":
      return notRecordableReason(reason.why);
    case "has-id":
      return `the entry names pull zone ${reason.found} now`;
  }
};

/** The id of a script just created is in the file. */
export const wroteIdLine = (path: string): string =>
  `Wrote scripts.id to ${path}. Commit it: without it, deploy --force creates another script.`;

/** What the line of a write says of the link beside the file: where one was removed, it names it, and then "Commit it" would follow the removed file, so the file to commit is named, as the merge's line does. A link that could not be removed has a warning of its own. */
export const removedLinkWords = (
  link: CreatedHere["link"],
  written: string,
  shown: (path: string) => string,
): { readonly removed: string; readonly commit: string } => {
  switch (link.kind) {
    case "removed":
      return {
        removed: ` and removed ${shown(link.path)}`,
        commit: `Commit ${written}`,
      };
    case "not-removed":
    case "none-seen":
      return { removed: "", commit: "Commit it" };
  }
};

/** A script `create` just made is in the file: a file made new, or the `scripts` section of one that was there. One write holds everything, so one line says it, with the link file removed beside it. `shown` words an absolute path for the person. */
export const wroteCreatedLine = (
  id: ScriptId,
  file: Pick<CreatedHere, "path" | "wrote" | "link">,
  shown: (path: string) => string,
): string => {
  const path = shown(file.path);
  const { removed, commit } = removedLinkWords(file.link, path, shown);
  switch (file.wrote) {
    // A file made new had no section before, so without it `deploy --force` would create nothing, and the other case's reason would be false: the line says what the file is for.
    case "file":
      return `Wrote ${path} (script ${id})${removed}. ${commit}: it is what names the script for deploy.`;
    case "section":
      return `Wrote the scripts section of ${path} (script ${id})${removed}. ${commit}: without it, deploy --force creates another script.`;
  }
};

/** What to do about a file that was to be written and is no longer there, with what it is to hold: the form both commands give. */
export const putBackWith = (path: string, what: string): string =>
  `Put ${path} back with ${what}`;

/** The same for keys of the file's `scripts` section. */
export const putBackWithKeys = (path: string, keys: string): string =>
  `${putBackWith(path, keys)} in its scripts section`;

/** The linked zone of a script just created is in the file. */
export const wroteZoneLine = (zone: RecordedZoneId, path: string): string =>
  `Wrote pull zone ${zone} to scripts.pullZones in ${path}.`;

/** The linked zone of a script just created, beside a list that has entries: those entries are the script's zones, and nothing is appended to them. */
export const linkedZoneNotAddedLine = (
  zone: RecordedZone,
  path: string,
): string =>
  `Pull zone ${zone.id} (${printableKey(zone.name)}), linked to the new script, was not added to scripts.pullZones in ${path}, which already has entries.`;

/** One zone as a `pullZones` entry, on one line. */
const zoneEntryText = (
  zone: Option.Option.Value<CreationWritten["zone"]>,
): string =>
  Option.match(zone.name, {
    onNone: () => `{ "id": ${zone.id} }`,
    onSome: (name) => `{ "id": ${zone.id}, "name": ${JSON.stringify(name)} }`,
  });

/** The keys a new script was to be written with, each with its value as JSON writes it, in the order the file has them. */
const writtenKeys = (written: CreationWritten): ReadonlyArray<string> => [
  `"id": ${written.id}`,
  ...Option.match(written.name, {
    onNone: () => [],
    onSome: (name) => [`"name": ${JSON.stringify(name)}`],
  }),
  ...Option.match(written.type, {
    onNone: () => [],
    onSome: (type) => [`"type": ${JSON.stringify(type)}`],
  }),
  ...Option.match(written.zone, {
    onNone: () => [],
    onSome: (zone) => [`"pullZones": [${zoneEntryText(zone)}]`],
  }),
];

/** The section a new script was to be written as, on one line. */
const writtenSection = (written: CreationWritten): string =>
  `"scripts": { ${writtenKeys(written).join(", ")} }`;

/** The whole file a new script was to be written as, on one line. */
const writtenFile = (written: CreationWritten): string =>
  `{ "$schema": ${JSON.stringify(SCHEMA_REF)}, "version": ${JSON.stringify(CURRENT_VERSION)}, ${writtenSection(written)} }`;

/**
 * The warning for a script that exists and is not in `bunny.jsonc`, by why
 * the write was not made and by what was to be written: a whole file, a
 * section, or keys of a section. What it gives to paste is built from the
 * values the write was made with, as JSON writes them. `create` and `init`
 * print it alike.
 */
export const notRecordedLine = (
  failure: NewScriptNotRecorded,
  path: string,
  config: Option.Option<string>,
): string => {
  const { reason, planned } = failure;
  const created = `Script ${printableKey(failure.scriptName)} (${failure.id}) was created, and`;
  const setId = `Set scripts.id to ${failure.id} in it`;
  // The zone that was to be written, as a list to set beside the id.
  const andZone = Option.match(planned.written.zone, {
    onNone: () => "",
    onSome: (zone) => `, and "pullZones": [{ "id": ${zone.id} }]`,
  });
  switch (reason.kind) {
    case "has-id":
      return `${created} ${path} names script ${reason.found} now, and was left as it is. Script ${failure.id} is recorded nowhere: if it is not wanted, delete it with \`${rerun(`delete ${failure.id}`, config)}\`.`;
    // The list is to be set only where the file as it now stands is known to list no zone: entries written meanwhile are someone's, and nothing here says to set a list over them.
    case "changed":
      return `${created} ${path} changed during the creation. ${setId}${
        Option.contains(reason.zones, 0) ? andZone : ""
      }.`;
    // The file exists and is someone else's: it is not to be written over with a whole file.
    case "appeared":
      return `${created} ${path} was not written: a file of that name appeared during the creation and was left as it is. ${setId}${andZone}.`;
    case "unavailable": {
      const notWritten = `${created} ${path} was not written (${reason.code}).`;
      switch (planned.row) {
        // The file is opened before it is written: a write cut short leaves it there, empty or in part, and it is then to be replaced whole.
        case "new-file":
          return `${created} ${path} may be there, incomplete (${reason.code}). Replace it with: ${writtenFile(planned.written)}`;
        case "add-section":
          return `${notWritten} Add to it: ${writtenSection(planned.written)}`;
        case "fill-section":
          return `${notWritten} Add to its scripts section: ${writtenKeys(planned.written).join(", ")}`;
      }
      break;
    }
    // Nothing has the name any more: where a file was there, it is to be put back, and nothing is to be added to what is gone.
    case "gone":
      switch (planned.row) {
        case "new-file":
          return `${created} ${path} was not written (the directory is no longer there). Write it with: ${writtenFile(planned.written)}`;
        case "add-section":
          return `${created} ${path} was not written (the file is no longer there). ${putBackWith(path, writtenSection(planned.written))}`;
        case "fill-section":
          return `${created} ${path} was not written (the file is no longer there). ${putBackWithKeys(path, writtenKeys(planned.written).join(", "))}.`;
      }
  }
};

/** How `NewScriptNotRecorded` reads, for `create`'s table and `init`'s. What to write by hand is in the warning printed when the write failed: it holds the values, and under JSON it is on stderr. `path` is as the person reads it, put there by the command. */
export const newScriptNotRecordedError = (failure: NewScriptNotRecorded) => ({
  message: `Created script ${printableKey(failure.scriptName)} (${failure.id}), but could not record it in ${failure.path}.`,
  hint: "The script exists: do not create it again.",
});

/** Where `create` recorded, for the lines it prints: the working directory, absolute, as the gather read it, a file above, as the person reads it, and the run's file as a sentence names it (`bunny.jsonc`, or the file given to `--config`). */
export interface Recorded {
  readonly from: string;
  readonly above: Option.Option<string>;
  readonly file: string;
}

/** The warnings of a script that is recorded, from what the use case answered, in order: a key the file keeps with another value, a name left out, a zone left alone, a link that could not be removed, and a file above that is no longer the nearest. `create`'s: `init` says the kept type once, in its own words, and nothing of a name left out. */
export const recordedWarnings = (
  here: CreatedHere,
  kind: CreatableKind,
  paths: Recorded,
): ReadonlyArray<string> => {
  const path = shownFrom(paths.from, here.path);
  // Each fate is read by a function with a declared answer, so a kind with no case does not compile.
  const nameLines = (): ReadonlyArray<string> => {
    switch (here.name.kind) {
      case "kept":
        return here.name.differs
          ? [
              `${path} keeps "name": ${printableKey(here.name.value)}; the script was created as ${printableKey(here.script.name)}.`,
            ]
          : [];
      case "left-out":
        return [
          `The script's name (${printableKey(here.name.asked)}) is not one ${paths.file} can hold; scripts.name was left out.`,
        ];
      case "written":
        return [];
    }
  };
  const typeLines = (): ReadonlyArray<string> => {
    switch (here.type.kind) {
      case "kept":
        return here.type.differs
          ? [
              `${path} keeps "type": "${here.type.value}"; the script was created as "${kind}".`,
            ]
          : [];
      case "written":
        return [];
    }
  };
  const zoneLines = (): ReadonlyArray<string> => {
    switch (here.zone.kind) {
      case "left":
        return [linkedZoneNotAddedLine(here.zone.zone, path)];
      case "written":
      case "none":
      case "not-planned":
        return [];
    }
  };
  const linkLines = (): ReadonlyArray<string> => {
    switch (here.link.kind) {
      case "not-removed":
        return [
          linkNotRemovedLine(
            shownFrom(paths.from, here.link.path),
            here.link.reason,
          ),
        ];
      case "none-seen":
      case "removed":
        return [];
    }
  };
  return [
    ...nameLines(),
    ...typeLines(),
    ...zoneLines(),
    ...linkLines(),
    // A file above was looked for only where none was here: then the file written is one made new.
    ...Option.match(paths.above, {
      onNone: () => [],
      onSome: (above) => [
        `${above} is not used here: this directory now has its own bunny.jsonc.`,
      ],
    }),
  ];
};
