import { Brand, Either, Option } from "effect";
import { type AssetPath, assetPathFrom } from "./asset-path.ts";

/**
 * The id of the script a zone's files are synced for, as the marker holds
 * it. The storage context's own brand: it imports nothing of the scripting
 * model, and a command converts the model's id into this one.
 */
export type MarkedScript = number & Brand.Brand<"MarkedScript">;
const MarkedScript = Brand.nominal<MarkedScript>();

/** A script's id as the marker's, when it is a positive safe integer; none for anything else. */
export const markedScriptFrom = (id: number): Option.Option<MarkedScript> =>
  Number.isSafeInteger(id) && id > 0
    ? Option.some(MarkedScript(id))
    : Option.none();

/**
 * Where the marker is: one fixed path at the zone's root. Under a dot
 * name, so `ownsName` keeps it out of every listing and every plan: a sync
 * never uploads over it as an asset and never removes it.
 */
export const MARKER_PATH: AssetPath = Either.getOrThrow(
  assetPathFrom(".bunny/assets.json"),
);

/** How much of the marker is read, in bytes. A longer file is not a marker. */
export const MARKER_LIMIT = 4 * 1024;

/** The marker of a zone synced for this script: one line of JSON and a newline, the same bytes every time. */
export const markerBytes = (script: MarkedScript): Uint8Array =>
  new TextEncoder().encode(`{"version":1,"script":${script}}\n`);

/**
 * What a zone's marker says to a sync for one script.
 *
 * - `ours`: the zone was last synced for this script.
 * - `unmarked`: the zone has no marker.
 * - `another`: the marker names another script.
 * - `unreadable`: there is a file at the marker's path and it is not a marker.
 */
export type MarkerStanding = "ours" | "unmarked" | "another" | "unreadable";

/** The standings a sync may be planned under. The other two refuse it. */
export type SyncStanding = Extract<MarkerStanding, "ours" | "unmarked">;

/** The script a marker names, when the text is one: an object of exactly the two keys, `version` 1 and `script` a positive safe integer. */
const scriptIn = (bytes: Uint8Array): Option.Option<MarkedScript> => {
  if (bytes.length > MARKER_LIMIT) return Option.none();
  let parsed: unknown;
  try {
    // Fatal: bytes that are not UTF-8 are not a marker, and are not read as one with replacement characters.
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
  } catch {
    return Option.none();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return Option.none();
  }
  if (
    Object.keys(parsed).length !== 2 ||
    !("version" in parsed) ||
    !("script" in parsed) ||
    parsed.version !== 1 ||
    typeof parsed.script !== "number"
  ) {
    return Option.none();
  }
  return markedScriptFrom(parsed.script);
};

/**
 * **The one reading of a marker.** `bytes` is what is at the marker's
 * path, or none when nothing is.
 *
 * The file is JSON, read strictly: an object with exactly the keys
 * `version` and `script`, `version` the number 1, `script` a positive safe
 * integer. Equal to this script's, the zone is `ours`; another such
 * integer, `another`. Everything else is `unreadable`: bytes past
 * `MARKER_LIMIT`, bytes that are not UTF-8, text that is not JSON, another
 * version, a key more or less.
 *
 * It answers a word and nothing of the file: no failure made from its
 * answer can carry a byte of what the zone held.
 */
export const standingOf = (
  bytes: Option.Option<Uint8Array>,
  script: MarkedScript,
): MarkerStanding => {
  if (Option.isNone(bytes)) return "unmarked";
  const named = scriptIn(bytes.value);
  if (Option.isNone(named)) return "unreadable";
  return named.value === script ? "ours" : "another";
};
