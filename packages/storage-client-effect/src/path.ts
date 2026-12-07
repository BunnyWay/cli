import { Either } from "effect";

/** Why a name is not one segment of a storage path. A reason, not a sentence. */
export type SegmentRefusal =
  | "empty"
  | "dot"
  | "separator"
  | "invisible-character"
  | "ill-formed";

/**
 * A character that is not seen, or that changes how the text around it
 * reads: a control character, a line or paragraph separator, a mark that
 * sets or overrides the direction of text, a zero-width character, a tag.
 * By code point, so that none of them is written in this file.
 */
const isInvisible = (character: string): boolean => {
  const code = character.codePointAt(0) ?? 0;
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0xad ||
    code === 0x61c ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x206f) ||
    code === 0xfeff ||
    (code >= 0xe0000 && code <= 0xe007f)
  );
};

/** Whether `name` may be one segment of a path: not empty, not `.` or `..`, no separator of either kind, nothing that is not seen, and text that can be encoded (a lone surrogate cannot, and would throw where the URL is built). */
export const segmentRefusal = (name: string): SegmentRefusal | undefined => {
  if (name === "") return "empty";
  if (name === "." || name === "..") return "dot";
  if (name.includes("/") || name.includes("\\")) return "separator";
  if ([...name].some(isInvisible)) return "invisible-character";
  if (!name.isWellFormed()) return "ill-formed";
  return undefined;
};

/**
 * The segments of a path, or why it is not one. An empty path, a leading
 * or trailing `/` and a doubled `/` are all an empty segment, so the
 * directory form of a path (`a/`) can never be built from here.
 */
export const segmentsOf = (
  path: string,
): Either.Either<ReadonlyArray<string>, SegmentRefusal> => {
  const segments = path.split("/");
  for (const segment of segments) {
    const refusal = segmentRefusal(segment);
    if (refusal !== undefined) return Either.left(refusal);
  }
  return Either.right(segments);
};
