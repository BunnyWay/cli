/**
 * A character that is not seen, or that changes how the text around it
 * reads: a control character, a line or paragraph separator, a mark that
 * sets or overrides the direction of text, a zero-width character, a tag.
 * By code point, so that none of them is written in this file.
 *
 * **A declared copy** of `project/domain/invisible.ts`: a domain file of
 * this context may import neither the scripting model nor the kit, and an
 * asset's name is refused by the same rule a configuration's path is. A
 * test beside this file runs both over one table, so that a change to one
 * alone fails.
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
