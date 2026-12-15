import { describe, expect, test } from "bun:test";
import { Data, Effect, Layer, Option } from "effect";
import type { GlobalArgs } from "@/core/types.ts";
import { type NativeLeaf, toLeaf } from "@/root/native.ts";
import { group } from "@/root/tree.ts";
import { effectCommands, pascalKeys } from "./define-effect-command.ts";
import { runFixture } from "./fixture/main.ts";
import { liveOutput } from "./live.ts";
import { Output } from "./output.ts";
import { runInProcess } from "./testing/run-in-process.ts";

describe("pascalKeys", () => {
  test("puts the first letter of every key in capitals, at every depth, and leaves the rest of the key alone", () => {
    expect(
      pascalKeys({
        id: 1,
        forceSSL: true,
        monthlyCpuTimeMs: 2,
        pullZones: [{ id: 3, name: "zone" }],
        integration: { repository: { templateUrl: null } },
      }),
    ).toEqual({
      Id: 1,
      ForceSSL: true,
      MonthlyCpuTimeMs: 2,
      PullZones: [{ Id: 3, Name: "zone" }],
      Integration: { Repository: { TemplateUrl: null } },
    });
  });

  test("leaves values as they are: a word, a name in lower case, null, a list of words", () => {
    expect(
      pascalKeys({ type: "standalone", name: "my-script", note: null }),
    ).toEqual({ Type: "standalone", Name: "my-script", Note: null });
    expect(pascalKeys(["live", "archived"])).toEqual(["live", "archived"]);
    expect(pascalKeys("text")).toBe("text");
    expect(pascalKeys(null)).toBeNull();
  });

  test("keeps the order of the keys and a key that already starts with a capital", () => {
    expect(JSON.stringify(pascalKeys({ b: 1, A: 2, c: 3 }))).toBe(
      '{"B":1,"A":2,"C":3}',
    );
  });

  test("rewrites what JSON.stringify would print: a date is its instant, an Option its JSON form, and what is not printed stays out", () => {
    expect(pascalKeys({ at: new Date(0) })).toEqual({
      At: "1970-01-01T00:00:00.000Z",
    });
    expect(pascalKeys({ held: Option.some(1) })).toEqual({
      Held: { _id: "Option", _tag: "Some", Value: 1 },
    });
    expect(pascalKeys({ kept: 1, dropped: undefined })).toEqual({ Kept: 1 });
    expect(pascalKeys(undefined)).toBeUndefined();
  });

  test("rewrites a key that is data, which is why no document uses data as a key", () => {
    expect(pascalKeys({ mixed_Case: "x" })).toEqual({ Mixed_Case: "x" });
  });
});

class Refused extends Data.TaggedError("Refused") {}
class Missing extends Data.TaggedError("Missing") {}

const family = (documentKeys?: "pascal") =>
  effectCommands({
    layer: () => Layer.succeed(Output, liveOutput),
    errors: {
      Refused: { message: "Refused.", hint: "Do this." },
      Missing: {
        message: "Not found.",
        status: 404,
        field: "Id",
        validationErrors: [{ field: "Name", message: "is required" }],
      },
    },
    ...(documentKeys === undefined ? {} : { documentKeys }),
  });

type Outcome = "document" | "refused" | "missing" | "defect";

const DOCUMENT = { id: 7, pullZones: [{ hostname: "a.test" }] };

const outcomeOf = (
  outcome: Outcome,
): Effect.Effect<typeof DOCUMENT, Refused | Missing> =>
  outcome === "refused"
    ? Effect.fail(new Refused())
    : outcome === "missing"
      ? Effect.fail(new Missing())
      : outcome === "defect"
        ? Effect.die(new TypeError("a bug"))
        : Effect.succeed(DOCUMENT);

const runProbe = (leaf: NativeLeaf, output: GlobalArgs["output"]) =>
  runInProcess(() =>
    runFixture(
      ["probe", "--output", output, "--api-key", "canary-key-0000"],
      group("fixture", { probe: async () => leaf }),
    ),
  );

const runFlow = (
  commands: ReturnType<typeof family>,
  outcome: Outcome,
  output: GlobalArgs["output"] = "json",
  jsonStyle?: "compact",
) => {
  const command = commands.nativeFlow()({
    command: "probe",
    describe: "probe",
    run: () => outcomeOf(outcome),
    json: (result) => result,
    ...(jsonStyle === undefined ? {} : { jsonStyle }),
    errors: {},
  });
  return runProbe(toLeaf(command), output);
};

const runStaged = (commands: ReturnType<typeof family>, outcome: Outcome) => {
  const command = commands.native()({
    command: "probe",
    describe: "probe",
    prepare: () => Effect.succeed({}),
    program: () => outcomeOf(outcome),
    render: () => Effect.void,
    json: (result) => result,
    errors: {},
  });
  return runProbe(toLeaf(command), "json");
};

const PASCAL = { Id: 7, PullZones: [{ Hostname: "a.test" }] };

describe("a family's documentKeys", () => {
  test("pascal: a flow's document is printed with PascalCase keys at every depth", async () => {
    const printed = await runFlow(family("pascal"), "document");
    expect(JSON.parse(printed.stdout)).toEqual(PASCAL);
    expect(printed.exitCode).toBe(0);
  });

  test("pascal: a staged command's document is printed with PascalCase keys too", async () => {
    const printed = await runStaged(family("pascal"), "document");
    expect(JSON.parse(printed.stdout)).toEqual(PASCAL);
    expect(printed.exitCode).toBe(0);
  });

  test("pascal: a document printed on one line has PascalCase keys too", async () => {
    const printed = await runFlow(
      family("pascal"),
      "document",
      "json",
      "compact",
    );
    expect(printed.stdout).toBe(
      '{"Id":7,"PullZones":[{"Hostname":"a.test"}]}\n',
    );
  });

  test("left out: a document is printed as built, by a flow and by a staged command", async () => {
    expect(JSON.parse((await runFlow(family(), "document")).stdout)).toEqual(
      DOCUMENT,
    );
    expect(JSON.parse((await runStaged(family(), "document")).stdout)).toEqual(
      DOCUMENT,
    );
  });

  for (const [name, run] of [
    ["a flow", runFlow],
    ["a staged command", runStaged],
  ] as const) {
    test(`pascal: an error document of ${name} keeps the root's lower-case keys, at every depth, and is the one a family without the option prints`, async () => {
      const refused = await run(family("pascal"), "refused");
      expect(refused.stdout).toBe('{"error":"Refused.","hint":"Do this."}\n');
      expect(refused.exitCode).toBe(1);

      const missing = await run(family("pascal"), "missing");
      expect(JSON.parse(missing.stdout)).toEqual({
        error: "Not found.",
        status: 404,
        field: "Id",
        validationErrors: [{ field: "Name", message: "is required" }],
      });
      expect(missing.exitCode).toBe(1);

      const defect = await run(family("pascal"), "defect");
      expect(defect.stdout).toBe(
        '{"error":"An unexpected error occurred (TypeError)."}\n',
      );
      expect(defect.exitCode).toBe(2);

      for (const outcome of ["refused", "missing", "defect"] as const) {
        expect(await run(family("pascal"), outcome)).toEqual(
          await run(family(), outcome),
        );
      }
    });
  }

  test("pascal: in text mode an error is printed as for any family, and nothing reaches stdout", async () => {
    const pascal = await runFlow(family("pascal"), "refused", "text");
    expect(pascal).toEqual(await runFlow(family(), "refused", "text"));
    expect(pascal.stdout).toBe("");
    expect(pascal.exitCode).toBe(1);
  });
});
