import { describe, expect, test } from "bun:test";
import { isInvisible as ofTheProject } from "../../project/domain/invisible.ts";
import { isInvisible } from "./invisible.ts";

/**
 * The rule is a declared copy (see `invisible.ts`): these hold it to the
 * one it copies.
 */
describe("the copy of the invisible-character rule", () => {
  const point = (code: number) => String.fromCodePoint(code);

  // One table for both: each row says what the rule answers, and both rules must answer it.
  const TABLE: ReadonlyArray<readonly [code: number, invisible: boolean]> = [
    [0x00, true],
    [0x09, true],
    [0x0a, true],
    [0x1b, true],
    [0x1f, true],
    [0x20, false],
    [0x41, false],
    [0x7e, false],
    [0x7f, true],
    [0x85, true],
    [0x9f, true],
    [0xa0, false],
    [0xad, true],
    [0xe9, false],
    [0x61c, true],
    [0x200a, false],
    [0x200b, true],
    [0x200f, true],
    [0x2010, false],
    [0x2027, false],
    [0x2028, true],
    [0x202e, true],
    [0x202f, false],
    [0x205f, false],
    [0x2060, true],
    [0x206f, true],
    [0x2070, false],
    [0xfeff, true],
    [0xfffd, false],
    [0x1f600, false],
    [0xe0000, true],
    [0xe007f, true],
    [0xe0080, false],
  ];

  test.each(TABLE)("U+%s: %p, by both rules", (code, invisible) => {
    expect(isInvisible(point(code))).toBe(invisible);
    expect(ofTheProject(point(code))).toBe(invisible);
  });

  test("the two agree on every code point there is", () => {
    const apart: number[] = [];
    let refused = 0;
    for (let code = 0; code <= 0x10ffff; code += 1) {
      // A lone surrogate is not a code point a string iterates to; `fromCodePoint` still makes one, and both rules read it alike.
      const character = point(code);
      const mine = isInvisible(character);
      if (mine) refused += 1;
      if (mine !== ofTheProject(character)) apart.push(code);
    }
    expect(apart).toEqual([]);
    // The rule refuses something and not everything: a copy that answered one thing for all would agree with nothing real.
    expect(refused).toBe(32 + 33 + 1 + 1 + 5 + 7 + 16 + 1 + 128);
  });
});
