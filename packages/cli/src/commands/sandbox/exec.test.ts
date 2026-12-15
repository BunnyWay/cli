import { describe, expect, test } from "bun:test";
import { splitRemoteCommand } from "./exec.ts";

describe("splitRemoteCommand", () => {
  test("hands the remote command's own flags to the remote command", () => {
    expect(splitRemoteCommand(["box", "ls", "-la"])).toEqual([
      "box",
      "--",
      "ls",
      "-la",
    ]);
  });

  test("keeps exec's flags before the command, values included", () => {
    expect(
      splitRemoteCommand(["box", "--cwd", "/tmp", "--env=A=1", "ls", "--cwd"]),
    ).toEqual(["box", "--cwd", "/tmp", "--env=A=1", "--", "ls", "--cwd"]);
  });

  test("leaves an explicit separator alone", () => {
    expect(splitRemoteCommand(["box", "--timeout", "30", "--", "bun"])).toEqual(
      ["box", "--timeout", "30", "--", "bun"],
    );
  });
});
