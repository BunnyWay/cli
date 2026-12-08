import { expect, test } from "bun:test";
import { Data } from "effect";
import {
  type ErrorTable,
  messageOf,
  presentedBy,
} from "./define-effect-command.ts";

class Plain extends Data.TaggedError("Plain") {}
class Worded extends Data.TaggedError("Worded")<{ readonly what: string }> {}

const table: ErrorTable<Plain | Worded> = {
  Plain: { message: "A plain refusal.", hint: "A hint." },
  Worded: (failure) => ({
    message: `Refused: ${failure.what}.`,
    detail: "a detail",
  }),
};

test("messageOf gives the message a table has for a failure, fixed or made from it, and nothing else of the entry", () => {
  expect(messageOf(table, new Plain())).toBe("A plain refusal.");
  expect(messageOf(table, new Worded({ what: "this" }))).toBe("Refused: this.");
});

test("messageOf takes only a failure the table has an entry for", () => {
  class Other extends Data.TaggedError("Other") {}
  // @ts-expect-error `Other` has no entry in the table
  const refused = () => messageOf(table, new Other());
  expect(refused).toThrow("No error table entry for Other");
});

test("presentedBy gives the whole entry a table has for a failure, fixed or made from it", () => {
  expect(presentedBy(table, new Plain())).toEqual({
    message: "A plain refusal.",
    hint: "A hint.",
  });
  expect(presentedBy(table, new Worded({ what: "this" }))).toEqual({
    message: "Refused: this.",
    detail: "a detail",
  });
});
