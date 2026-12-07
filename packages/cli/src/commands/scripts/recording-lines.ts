import type {
  PullZoneNotRecordable,
  PullZoneNotRecorded,
  RecordedZone,
  RecordedZoneId,
  ScriptCreatedNotRecorded,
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

/** The linked zone of a script just created is in the file. */
export const wroteZoneLine = (zone: RecordedZoneId, path: string): string =>
  `Wrote pull zone ${zone} to scripts.pullZones in ${path}.`;

/** The linked zone of a script just created, beside a list that has entries: those entries are the script's zones, and nothing is appended to them. */
export const linkedZoneNotAddedLine = (
  zone: RecordedZone,
  path: string,
): string =>
  `Pull zone ${zone.id} (${printableKey(zone.name)}), linked to the new script, was not added to scripts.pullZones in ${path}, which already has entries.`;
