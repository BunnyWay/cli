import { Effect } from "effect";
import { describe, expect, test } from "vitest";
import { parseDotenv, pullDotenv, readDotenvFile, requireSet, setDotenv } from "./dotenv.ts";
import { type Workspace, workspaceInMemory } from "./ports/index.ts";

describe(".env text", () => {
  test("reads export, quotes and comments; an unclosed quote is set aside, not cut short", () => {
    expect(parseDotenv(`# c\nexport A=1\nB="two words\\n"\nC='x # y'\nD=z # note\nE="open\nnot a line\n`)).toEqual({
      entries: [
        { key: "A", value: "1" },
        { key: "B", value: "two words\n" },
        { key: "C", value: "x # y" },
        { key: "D", value: "z" },
      ],
      unterminated: ["E"],
    });
  });

  test("sets keys where they are, adds the rest, keeps every other line, and says what changed", () => {
    expect(
      setDotenv("# mine\nA=1\nB=2\n", [
        ["B", "2"],
        ["A", "one two"],
        ["C", "3"],
      ]),
    ).toEqual({ text: '# mine\nA="one two"\nB=2\nC=3\n', added: ["C"], changed: ["A"] });
  });
});

describe(".env files, through the Workspace port", () => {
  const run = <A, E>(effect: Effect.Effect<A, E, Workspace>, files: Map<string, string>) =>
    Effect.runPromise(
      Effect.result(effect.pipe(Effect.provide(workspaceInMemory(files, { privateFiles: new Set() })))),
    );

  test("readDotenvFile: the entries, or why it can't push them", async () => {
    const files = new Map([
      [".env", "A=1\nB=2\n"],
      ["open.env", 'A="never closed\n'],
    ]);
    const read = await run(readDotenvFile(".env"), files);
    expect(read._tag === "Success" && read.success).toEqual([
      { key: "A", value: "1" },
      { key: "B", value: "2" },
    ]);
    const missing = await run(readDotenvFile("none.env"), files);
    expect(missing._tag === "Failure" && missing.failure.message).toBe("--file: none.env doesn't exist");
    const open = await run(readDotenvFile("open.env"), files);
    expect(open._tag === "Failure" && open.failure.message).toBe(
      "Unclosed quote in open.env: A. Close it, or the value would be pushed cut short",
    );
  });

  test("requireSet: a flag naming what the file doesn't set is refused", async () => {
    const set = new Set(["A"]);
    expect(await Effect.runPromise(Effect.result(requireSet(".env", "--only", ["A"], set)))).toMatchObject({
      _tag: "Success",
    });
    const refused = await Effect.runPromise(Effect.flip(requireSet(".env", "--plain", ["A", "B", "C"], set)));
    expect(refused.message).toBe("--plain names B, C, which .env doesn't set");
  });

  test("pullDotenv: sets the values, keeps the rest, writes only a change (or a new file) as private", async () => {
    const privateFiles = new Set<string>();
    const files = new Map([[".env", "# mine\nA=1\n"]]);
    const layer = workspaceInMemory(files, { privateFiles });
    const pull = (values: ReadonlyArray<readonly [string, string]>, file = ".env") =>
      Effect.runPromise(pullDotenv(file, values).pipe(Effect.provide(layer)));

    expect(await pull([["A", "1"]])).toEqual({ added: [], changed: [] });
    expect(privateFiles.has(".env")).toBe(false);

    expect(
      await pull([
        ["A", "2"],
        ["B", "x y"],
      ]),
    ).toEqual({ added: ["B"], changed: ["A"] });
    expect(files.get(".env")).toBe('# mine\nA=2\nB="x y"\n');
    expect(privateFiles.has(".env")).toBe(true);

    expect(await pull([], "new.env")).toEqual({ added: [], changed: [] });
    expect(files.get("new.env")).toBe("\n");
  });
});
