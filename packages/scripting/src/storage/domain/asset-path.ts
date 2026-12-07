import { Brand, Either, Option } from "effect";
import { isInvisible } from "./invisible.ts";

/** Why a name is not one segment of an asset's path. A reason, not a sentence. */
export type SegmentRefusal =
  | "empty"
  | "dot"
  | "separator"
  | "invisible-character"
  | "ill-formed";

/** One name of an asset's path: a file's, or a directory's on the way to it. */
export type AssetSegment = string & Brand.Brand<"AssetSegment">;
const AssetSegment = Brand.nominal<AssetSegment>();

/** Where an asset is, from the assets directory and from the zone's root alike: segments joined by `/`, never empty. */
export type AssetPath = string & Brand.Brand<"AssetPath">;
const AssetPath = Brand.nominal<AssetPath>();

/**
 * A name as one segment, or why it is not one. Refused, and nothing else:
 * no characters at all, `.` and `..`, a separator of either kind, and a
 * character that is not seen. It is what the storage client refuses, so
 * that no path made here is one the client would not send; the adapter's
 * test holds the two to each other.
 */
export const assetSegmentFrom = (
  name: string,
): Either.Either<AssetSegment, SegmentRefusal> => {
  if (name === "") return Either.left("empty");
  if (name === "." || name === "..") return Either.left("dot");
  if (name.includes("/") || name.includes("\\")) {
    return Either.left("separator");
  }
  if ([...name].some(isInvisible)) return Either.left("invisible-character");
  // A lone surrogate cannot be encoded into a URL: refused here, so that it is a name refused and never a throw where the request is built.
  if (!name.isWellFormed()) return Either.left("ill-formed");
  return Either.right(AssetSegment(name));
};

/**
 * A path as an asset's, or why it is not one: every segment between `/`
 * must be one. So an empty path, a leading or trailing `/` and a doubled
 * `/` are all an empty segment, and the directory form of a path (`a/`)
 * is never an asset's.
 */
export const assetPathFrom = (
  text: string,
): Either.Either<AssetPath, SegmentRefusal> => {
  for (const segment of text.split("/")) {
    const made = assetSegmentFrom(segment);
    if (Either.isLeft(made)) return Either.left(made.left);
  }
  return Either.right(AssetPath(text));
};

/** The path of a name inside a directory; none is the root. */
export const assetPathIn = (
  directory: Option.Option<AssetPath>,
  name: AssetSegment,
): AssetPath =>
  AssetPath(
    Option.match(directory, {
      onNone: () => name,
      onSome: (parent) => `${parent}/${name}`,
    }),
  );

/** The segments of a path, in order. */
export const segmentsOf = (path: AssetPath): ReadonlyArray<AssetSegment> =>
  path.split("/").map((segment) => AssetSegment(segment));

/** The order every list of assets is in: by path, code unit by code unit, so that nothing depends on a locale, a server or a file system. */
export const byPath = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/** A name that was refused, as it may be printed: quoted, cut short, and with every character that is not seen written as its code point. */
export type ShownName = string & Brand.Brand<"ShownName">;
const ShownName = Brand.nominal<ShownName>();

/** How much of a refused name is kept, in characters. */
export const SHOWN_NAME_LENGTH = 60;

/**
 * A name from a listing or from a directory, which is not an asset's and
 * so may hold anything, as a failure may carry it: no longer than the
 * bound, and nothing in it that is not seen or that changes how a line
 * reads.
 */
export const shownName = (name: string): ShownName => {
  const characters = [...name];
  const cut =
    characters.length > SHOWN_NAME_LENGTH
      ? `${characters.slice(0, SHOWN_NAME_LENGTH).join("")}…`
      : name;
  // JSON's own escapes cover the quote, the backslash, a lone surrogate and everything below a space; the rest of what is not seen is written out here.
  return ShownName(
    [...JSON.stringify(cut)]
      .map((character) =>
        isInvisible(character)
          ? `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`
          : character,
      )
      .join(""),
  );
};
