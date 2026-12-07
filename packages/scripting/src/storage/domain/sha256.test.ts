import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { type Sha256, sha256From } from "./sha256.ts";

describe("sha256From", () => {
  const UPPER =
    "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855";

  test.each([
    ["upper case", UPPER],
    ["lower case", UPPER.toLowerCase()],
    ["mixed case", `${UPPER.slice(0, 32).toLowerCase()}${UPPER.slice(32)}`],
  ])("a checksum in %s is the one checksum, in upper case", (_what, text) => {
    expect(sha256From(text)).toEqual(Option.some(UPPER as Sha256));
  });

  test.each([
    ["nothing", ""],
    ["63 characters", UPPER.slice(1)],
    ["65 characters", `${UPPER}0`],
    ["a letter that is not hexadecimal", `G${UPPER.slice(1)}`],
    ["a space before it", ` ${UPPER.slice(1)}`],
    ["a line end after it", `${UPPER}\n`],
    ["a prefix", `0x${UPPER.slice(2)}`],
    ["a SHA-1", "DA39A3EE5E6B4B0D3255BFEF95601890AFD80709"],
    ["64 digits of another script", "٠".repeat(64)],
  ])("%s is no checksum", (_what, text) => {
    expect(sha256From(text)).toEqual(Option.none());
  });
});
