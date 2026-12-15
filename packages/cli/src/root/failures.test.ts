import { expect, test } from "bun:test";
import { presentedBy } from "@/core/effect/define-effect-command.ts";
import { CommandLineRejected, rootErrors, UnknownFlags } from "./failures.ts";
import { readInvocation } from "./globals.ts";

const unknown = new UnknownFlags({
  command: "scripts list",
  flags: ["outptu"],
  known: ["output", "profile"],
});

test("an unknown flag suggests the nearest flag and the leaf's help, on two lines in text", () => {
  const text = presentedBy(
    rootErrors(readInvocation(["scripts", "list", "--outptu"])),
    unknown,
  );
  expect(text).toEqual({
    message: "Unknown argument: outptu",
    hint: "Did you mean --output?\nRun `bunny scripts list --help` for usage.",
  });
});

test("in a JSON document the hint is one line, as yargs wrote it", () => {
  const json = presentedBy(
    rootErrors(readInvocation(["scripts", "list", "--outptu", "-o", "json"])),
    unknown,
  );
  expect(json.hint).toBe(
    "Did you mean --output? Run `bunny scripts list --help` for usage.",
  );
});

test("a rejected command line keeps the parser's sentence and points at the leaf's help", () => {
  const rejected = presentedBy(
    rootErrors(readInvocation(["scripts", "stats", "abc"])),
    new CommandLineRejected({
      command: "scripts stats",
      message: "Invalid value for id: expected a number.",
    }),
  );
  expect(rejected).toEqual({
    message: "Invalid value for id: expected a number.",
    hint: "Run `bunny scripts stats --help` for usage.",
  });
});
