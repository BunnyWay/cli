import { describe, expect, test } from "bun:test";
import { posix } from "node:path";
import { Option } from "effect";
import { ScriptId } from "../../script/domain/script.ts";
import { recordsIn } from "../../testing/project-format.ts";
import {
  directoriesBelow,
  NESTED_BUDGET,
  NESTED_DEPTH,
  NESTED_DIRECTORIES,
  type NestedEntry,
  type NestedFile,
  nestedRead,
  nestedRecordOf,
} from "./nested.ts";

/** A tree of directories by path, each with its entries: what an adapter would list. */
const listing =
  (tree: Readonly<Record<string, ReadonlyArray<NestedEntry>>>) =>
  (directory: string): ReadonlyArray<NestedEntry> =>
    tree[directory] ?? [];

const directory = (name: string): NestedEntry => ({ name, kind: "directory" });

describe("the directories below a project", () => {
  test("every real directory below, nearest first, each level in the order of names; not the project's own", () => {
    const found = directoriesBelow(
      "/p",
      posix.join,
      listing({
        "/p": [
          directory("worker"),
          directory("api"),
          { name: "bunny.jsonc", kind: "file" },
        ],
        "/p/api": [directory("src")],
        "/p/worker": [directory(".bunny")],
      }),
    );
    expect(found).toEqual([
      "/p/api",
      "/p/worker",
      "/p/api/src",
      "/p/worker/.bunny",
    ]);
  });

  test("never through a link, never into node_modules or .git, at any depth", () => {
    const found = directoriesBelow(
      "/p",
      posix.join,
      listing({
        "/p": [
          { name: "linked", kind: "link" },
          directory("node_modules"),
          directory(".git"),
          directory("a"),
          { name: "pipe", kind: "other" },
        ],
        "/p/a": [directory("node_modules"), directory(".git"), directory("b")],
        "/p/linked": [directory("inside")],
        "/p/node_modules": [directory("dep")],
      }),
    );
    expect(found).toEqual(["/p/a", "/p/a/b"]);
  });

  test(`to a depth of ${NESTED_DEPTH}, and no deeper`, () => {
    // A chain of directories one below the other, deeper than the bound.
    const tree: Record<string, ReadonlyArray<NestedEntry>> = {};
    let path = "/p";
    for (let depth = 1; depth <= NESTED_DEPTH + 2; depth++) {
      tree[path] = [directory(`d${depth}`)];
      path = posix.join(path, `d${depth}`);
    }
    const found = directoriesBelow("/p", posix.join, listing(tree));
    expect(found.length).toBe(NESTED_DEPTH);
    expect(found.at(-1)?.split("/").length).toBe(NESTED_DEPTH + 2);
  });

  test(`no more than ${NESTED_DIRECTORIES} directories, the nearest kept`, () => {
    const wide = Array.from({ length: NESTED_DIRECTORIES + 5 }, (_, index) =>
      directory(`d${String(index).padStart(6, "0")}`),
    );
    const found = directoriesBelow(
      "/p",
      posix.join,
      listing({ "/p": wide, "/p/d000000": [directory("deeper")] }),
    );
    expect(found.length).toBe(NESTED_DIRECTORIES);
    expect(found).not.toContain("/p/d000000/deeper");
    expect(found.at(-1)).toBe(
      `/p/d${String(NESTED_DIRECTORIES - 1).padStart(6, "0")}`,
    );
  });
});

describe("what the walk does with a file, by its size", () => {
  test("over its own bound it is passed over, whatever remains; over what remains it stops the walk; else it is read", () => {
    expect(NESTED_BUDGET).toBe(8 * 1024 * 1024);
    const rows: ReadonlyArray<readonly [number, number, number]> = [
      [11, 10, 100],
      [11, 10, 0],
      [10, 10, 10],
      [10, 10, 9],
      [0, 10, 0],
      [1, 10, 0],
    ];
    expect(
      rows.map(([size, limit, left]) => nestedRead(size, limit, left)),
    ).toEqual(["pass", "pass", "read", "stop", "read", "stop"]);
  });
});

describe("what a file below a project names", () => {
  const config = (text: string): NestedFile => ({
    kind: "config",
    path: "/p/worker/bunny.jsonc",
    directory: "/p/worker",
    text,
  });
  const link = (text: string): NestedFile => ({
    kind: "link",
    path: "/p/worker/.bunny/script.json",
    directory: "/p/worker",
    text,
  });

  test("a configuration that holds an id, a zone or a binding names them, whether or not it decodes", () => {
    for (const text of [
      "[scripts]\nid=4101",
      "[scripts]\nzone=4102",
      "[scripts]\nbinding=template-assets",
      "[scripts]\nid=4101\ninvalid",
    ]) {
      const named = nestedRecordOf(config(text), recordsIn);
      expect([text, Option.map(named, (record) => record.kind)]).toEqual([
        text,
        Option.some("config"),
      ]);
    }
  });

  test("a configuration with a name alone, one that cannot be read, or one whose reader throws, names nothing", () => {
    for (const text of [
      "[scripts]\nname=template-script",
      "broken",
      "deep-throw",
    ]) {
      expect(nestedRecordOf(config(text), recordsIn)).toEqual(Option.none());
    }
  });

  test("a link file names its script; one that names none is nothing", () => {
    expect(nestedRecordOf(link('{ "id": 4101 }'), recordsIn)).toEqual(
      Option.some({
        kind: "link",
        path: "/p/worker/.bunny/script.json",
        directory: "/p/worker",
        id: ScriptId.make(4101),
      }),
    );
    for (const text of ['{ "scriptType": 1 }', "not json", '{ "id": 0 }']) {
      expect(nestedRecordOf(link(text), recordsIn)).toEqual(Option.none());
    }
  });
});
