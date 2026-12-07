/**
 * A character that is not seen, or that changes how the text around it
 * reads: a control character, a line or paragraph separator, a mark that
 * sets or overrides the direction of text, a zero-width character, a tag.
 * By code point, so that none of them is written in this file.
 *
 * A rule about text that comes from a file someone else may have written,
 * not about scripts. It lives here because the path a configuration names
 * is its first user (`mainFileFrom`); the CLI's printer of a key's name is
 * the second. An asset's path will be the third, and should take this one
 * rather than write another.
 */
export const isInvisible = (character: string): boolean => {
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
