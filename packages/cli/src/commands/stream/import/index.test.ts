import { expect, test } from "bun:test";
import { subcommandIndex } from "./index.ts";

// A flag's value after `import` is no subcommand, so `--source list` still imports.
test("the subcommand is the first word that is neither a flag nor a flag's value", () => {
  expect(subcommandIndex(["status", "--source", "vimeo"])).toBe(0);
  expect(subcommandIndex(["--source", "vimeo", "status"])).toBe(2);
  expect(subcommandIndex(["-o", "json", "list"])).toBe(2);
  expect(subcommandIndex(["--source=vimeo", "list"])).toBe(1);
  expect(subcommandIndex(["--source", "list"])).toBe(-1);
  expect(subcommandIndex(["--dry-run", "--resume"])).toBe(-1);
});
