import type {
  CreatedHere,
  PullZoneNotRecordable,
  PullZoneNotRecorded,
  RecordedZone,
  RecordedZoneId,
  ScriptCreatedNotRecorded,
  ScriptId,
  ScriptIdNotRecordable,
} from "@bunny.net/scripting";
import { printableKey } from "./project-config.ts";

/**
 * What the commands that create a script say of its recording in
 * `bunny.jsonc`: the lines `deploy --force` and `create` share, and the
 * reasons a write was not made, in words. One place, so that the two
 * commands cannot come to say the same thing in two ways.
 */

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
const removedLinkWords = (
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
