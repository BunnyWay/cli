import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserError } from "@/core/errors.ts";
import {
  assertCanLink,
  envDirectory,
  findScriptId,
  loadScriptsProject,
  resolveDeployFile,
  resolveScriptId,
} from "./config.ts";

let cwd: string;
let dir: string;

beforeEach(() => {
  cwd = process.cwd();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bunny-scripts-config-")));
  process.chdir(dir);
});

afterEach(() => {
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function writeConfig(scripts: unknown, path = "bunny.jsonc"): void {
  write(path, JSON.stringify({ version: "2026-05-11", scripts }, null, 2));
}

function writeLink(id: number, at = "."): void {
  write(join(at, ".bunny/script.json"), JSON.stringify({ id }));
}

/** The error a call throws, as `{ message, hint }`. */
function failure(run: () => unknown): { message: string; hint?: string } {
  try {
    run();
  } catch (error) {
    if (error instanceof UserError) {
      return { message: error.message, hint: error.hint };
    }
    throw error;
  }
  throw new Error("expected a UserError");
}

describe("findScriptId", () => {
  test("nothing names a script", () => {
    expect(findScriptId(undefined)).toBeUndefined();
    expect(failure(() => resolveScriptId(undefined)).message).toBe(
      "No script ID provided and no linked script found.",
    );
  });

  test("scripts.id of bunny.jsonc", () => {
    writeConfig({ id: 12345 });
    expect(findScriptId(undefined)).toBe(12345);
  });

  test("the link, when there is no bunny.jsonc", () => {
    writeLink(777);
    expect(findScriptId(undefined)).toBe(777);
  });

  test("the link, beside a bunny.jsonc with no scripts block", () => {
    write("bunny.jsonc", '{ "version": "2026-05-11", "sites": {} }');
    writeLink(777);
    expect(findScriptId(undefined)).toBe(777);
  });

  test("the link, beside a scripts block with no id", () => {
    writeConfig({ main: "dist/index.js" });
    writeLink(777);
    expect(findScriptId(undefined)).toBe(777);
  });

  test("scripts.id and a link together stop the command", () => {
    writeConfig({ id: 12345 });
    writeLink(777);
    expect(failure(() => findScriptId(undefined))).toEqual({
      message:
        "bunny.jsonc names script 12345 (scripts.id) and .bunny/script.json links script 777; using both is not supported yet.",
      hint: "Remove one: delete .bunny/script.json, or remove scripts.id from bunny.jsonc.",
    });
  });

  test("they stop it when they name the same script too", () => {
    writeConfig({ id: 12345 });
    writeLink(12345);
    expect(() => findScriptId(undefined)).toThrow("using both");
  });

  test("a link found above the working directory conflicts too", () => {
    writeConfig({ id: 12345 }, "app/bunny.jsonc");
    writeLink(777);
    process.chdir(join(dir, "app"));
    expect(failure(() => findScriptId(undefined)).message).toBe(
      "bunny.jsonc names script 12345 (scripts.id) and ../.bunny/script.json links script 777; using both is not supported yet.",
    );
  });

  test("a typed id wins, and nothing is read", () => {
    writeConfig({ id: 12345 });
    writeLink(777);
    expect(findScriptId(42)).toBe(42);
    write("bunny.jsonc", "{ not json");
    expect(findScriptId(42)).toBe(42);
  });

  test("the nearest bunny.jsonc, from a directory below it", () => {
    writeConfig({ id: 12345 });
    mkdirSync(join(dir, "src/deep"), { recursive: true });
    process.chdir(join(dir, "src/deep"));
    expect(findScriptId(undefined)).toBe(12345);
  });

  test("a nearer bunny.jsonc with no scripts block hides one above", () => {
    writeConfig({ id: 12345 });
    write("app/bunny.jsonc", '{ "version": "2026-05-11" }');
    process.chdir(join(dir, "app"));
    expect(findScriptId(undefined)).toBeUndefined();
  });
});

describe("findScriptId with --config", () => {
  test("reads that file and not the link", () => {
    writeConfig({ id: 12345 }, "deploy/staging.jsonc");
    writeLink(777);
    expect(findScriptId(undefined, "deploy/staging.jsonc")).toBe(12345);
  });

  test("a typed id wins, but the file must still exist", () => {
    writeConfig({ id: 12345 }, "staging.jsonc");
    expect(findScriptId(42, "staging.jsonc")).toBe(42);
    expect(failure(() => findScriptId(42, "missing.jsonc")).message).toBe(
      "missing.jsonc does not exist.",
    );
  });

  test("a file that names no script stops the command", () => {
    write("staging.jsonc", '{ "version": "2026-05-11" }');
    writeLink(777);
    expect(failure(() => findScriptId(undefined, "staging.jsonc"))).toEqual({
      message: "staging.jsonc names no script.",
      hint: "Set scripts.id in staging.jsonc, or pass an ID explicitly.",
    });
  });
});

describe("loadScriptsProject", () => {
  test("no file, or no scripts block, is no project", () => {
    expect(loadScriptsProject()).toBeNull();
    write("bunny.jsonc", '{ "version": "2026-05-11", "app": {} }');
    expect(loadScriptsProject()).toBeNull();
    write("bunny.jsonc", "// nothing here\n");
    expect(loadScriptsProject()).toBeNull();
  });

  test("comments and trailing commas are fine", () => {
    write(
      "bunny.jsonc",
      '{\n  // the script\n  "version": "2026-05-11",\n  "scripts": { "id": 1, },\n}\n',
    );
    expect(loadScriptsProject()).toEqual({
      path: join(dir, "bunny.jsonc"),
      root: dir,
      config: { id: 1 },
    });
  });

  test("a file that does not parse stops the command", () => {
    write("bunny.jsonc", '{\n  "scripts": { "id": 1 \n}');
    expect(failure(() => loadScriptsProject())).toEqual({
      message: "bunny.jsonc is not valid JSONC.",
      hint: "CloseBraceExpected at line 3, column 2.",
    });
  });

  test("a file that holds no object stops the command", () => {
    write("bunny.jsonc", "[1, 2]");
    expect(failure(() => loadScriptsProject()).message).toBe(
      "bunny.jsonc does not hold a JSON object.",
    );
  });

  test("an invalid block lists each issue", () => {
    writeConfig({ id: "12345", extra: true, pullZones: [{}] });
    const { message, hint } = failure(() => loadScriptsProject());
    expect(message).toBe("Invalid `scripts` block in bunny.jsonc.");
    expect(
      hint
        ?.split("\n")
        .map((line) => line.split(":")[0])
        .sort(),
    ).toEqual(["scripts", "scripts.id", "scripts.pullZones.0"]);
  });
});

describe("resolveDeployFile", () => {
  test("the file typed, from the working directory", () => {
    write("out.js", "export default {}");
    expect(resolveDeployFile("out.js", null)).toEqual({
      absPath: join(dir, "out.js"),
      file: "out.js",
    });
    expect(failure(() => resolveDeployFile("nope.js", null)).message).toBe(
      "File not found: nope.js",
    );
  });

  test("scripts.main, from the directory of bunny.jsonc", () => {
    writeConfig({ main: "dist/index.js" });
    write("dist/index.js", "export default {}");
    mkdirSync(join(dir, "src"));
    process.chdir(join(dir, "src"));
    expect(resolveDeployFile(undefined, loadScriptsProject())).toEqual({
      absPath: join(dir, "dist/index.js"),
      file: "../dist/index.js",
    });
  });

  test("a scripts.main that is missing or not a file names the key", () => {
    writeConfig({ main: "dist/index.js" });
    expect(
      failure(() => resolveDeployFile(undefined, loadScriptsProject())).message,
    ).toBe(
      "scripts.main in bunny.jsonc names dist/index.js, which does not exist.",
    );
    mkdirSync(join(dir, "dist/index.js"), { recursive: true });
    expect(
      failure(() => resolveDeployFile(undefined, loadScriptsProject())).message,
    ).toBe(
      "scripts.main in bunny.jsonc names dist/index.js, which is not a file.",
    );
  });

  test("no file typed and no scripts.main", () => {
    writeConfig({ id: 1 });
    expect(
      failure(() => resolveDeployFile(undefined, loadScriptsProject())),
    ).toEqual({
      message: "No file to deploy.",
      hint: "Pass a file, or set scripts.main in bunny.jsonc.",
    });
  });
});

describe("assertCanLink", () => {
  test("refuses beside a bunny.jsonc that names a script", () => {
    writeConfig({ id: 12345 });
    expect(failure(() => assertCanLink("pass --no-link"))).toEqual({
      message:
        "bunny.jsonc names script 12345 (scripts.id); linking this directory as well is not supported yet.",
      hint: "Remove scripts.id from bunny.jsonc to link another script, or pass --no-link.",
    });
  });

  test("allows a block with no id, or no file", () => {
    expect(() => assertCanLink()).not.toThrow();
    writeConfig({ main: "dist/index.js" });
    expect(() => assertCanLink()).not.toThrow();
  });
});

describe("envDirectory", () => {
  test("beside bunny.jsonc when it has a scripts block", () => {
    writeConfig({ id: 1 });
    mkdirSync(join(dir, "src"));
    process.chdir(join(dir, "src"));
    expect(envDirectory(undefined)).toBe(join(dir, ".bunny"));
  });

  test("beside the file --config names, even with a typed id", () => {
    writeConfig({ id: 1 });
    writeConfig({ id: 2 }, "deploy/staging.jsonc");
    expect(envDirectory(undefined, "deploy/staging.jsonc")).toBe(
      join(dir, "deploy/.bunny"),
    );
    expect(envDirectory(42, "deploy/staging.jsonc")).toBe(
      join(dir, "deploy/.bunny"),
    );
  });

  test("the link's directory otherwise", () => {
    writeLink(777);
    mkdirSync(join(dir, "src"));
    process.chdir(join(dir, "src"));
    expect(envDirectory(undefined)).toBe(join(dir, ".bunny"));
  });

  test("a typed id reads no bunny.jsonc, as when finding the script", () => {
    write("app/bunny.jsonc", "{ not json");
    writeLink(777);
    process.chdir(join(dir, "app"));
    expect(envDirectory(42)).toBe(join(dir, ".bunny"));
  });
});
