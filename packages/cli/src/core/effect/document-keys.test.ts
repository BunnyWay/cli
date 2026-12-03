import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Data, Effect, Layer, Option } from "effect";
import { defineCommand } from "@/core/define-command.ts";
import { ApiError, UserError } from "@/core/errors.ts";
import type { GlobalArgs } from "@/core/types.ts";
import {
  effectCommands,
  errorDocument,
  pascalKeys,
} from "./define-effect-command.ts";
import { liveOutput } from "./live.ts";
import { Output } from "./output.ts";
import { runInProcess } from "./testing/run-in-process.ts";

const ARGS: GlobalArgs = {
  profile: "default",
  verbose: false,
  output: "json",
  apiKey: "canary-key-0000",
};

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

/** What `defineCommand` prints and exits with when its handler throws `error` under `--output json`. */
const printedByDefineCommand = async (error: Error, args: GlobalArgs) => {
  const command = defineCommand({
    command: "probe",
    describe: "probe",
    handler: async () => {
      throw error;
    },
  });
  const run = await runInProcess(async () => {
    await command.handler({ ...args, _: [], $0: "bunny" } as never);
  });
  return {
    document: JSON.parse(run.stdout) as Record<string, unknown>,
    exitCode: run.exitCode,
  };
};

const withHint = (error: ApiError, hint: string): ApiError => {
  error.hint = hint;
  return error;
};

/** A configuration directory of the test's own, holding one profile: what a profile is looked up in. */
const CONFIG_HOME = mkdtempSync(join(tmpdir(), "bunny-document-keys-"));
writeFileSync(
  join(CONFIG_HOME, "bunnynet.json"),
  JSON.stringify({ profiles: { work: { api_key: "canary-key-1111" } } }),
);
afterAll(() => rmSync(CONFIG_HOME, { recursive: true, force: true }));

/** Where the key came from, which the credential hint names. */
type Origin = "flag" | "environment" | "profile" | "nowhere";

const ARGS_FROM: Readonly<Record<Origin, GlobalArgs>> = {
  flag: ARGS,
  environment: { ...ARGS, apiKey: undefined },
  profile: { ...ARGS, apiKey: undefined, profile: "work" },
  nowhere: { ...ARGS, apiKey: undefined, profile: "no-such-profile" },
};

/** Runs `body` with the environment a key of that origin implies, and puts the environment back. */
const from = async <A>(origin: Origin, body: () => Promise<A>): Promise<A> => {
  const saved = {
    key: process.env.BUNNYNET_API_KEY,
    home: process.env.XDG_CONFIG_HOME,
  };
  if (origin === "environment")
    process.env.BUNNYNET_API_KEY = "canary-key-2222";
  else delete process.env.BUNNYNET_API_KEY;
  process.env.XDG_CONFIG_HOME = CONFIG_HOME;
  try {
    return await body();
  } finally {
    if (saved.key === undefined) delete process.env.BUNNYNET_API_KEY;
    else process.env.BUNNYNET_API_KEY = saved.key;
    if (saved.home === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved.home;
  }
};

describe("errorDocument", () => {
  const cases: ReadonlyArray<readonly [string, () => Error, Origin?]> = [
    ["a refusal with a hint", () => new UserError("Refused.", "Do this.")],
    ["a refusal without one", () => new UserError("Refused.")],
    ["a 404 with a field", () => new ApiError("Not found.", 404, "Id")],
    [
      "a 404 with an empty field, which is left out",
      () => new ApiError("Not found.", 404, ""),
    ],
    [
      "a 400 with validation errors",
      () =>
        new ApiError("Invalid.", 400, undefined, [
          { field: "Name", message: "is required" },
        ]),
    ],
    [
      "a 400 with an empty list of validation errors, which is left out",
      () => new ApiError("Invalid.", 400, undefined, []),
    ],
    [
      "an API error with a hint of its own",
      () => withHint(new ApiError("Read failed.", 500), "It was added before."),
    ],
    ["a 401 on a key from the flag", () => new ApiError("Unauthorized.", 401)],
    [
      "a 401 with a hint of its own, which the credential hint replaces",
      () => withHint(new ApiError("Unauthorized.", 401), "Its own hint."),
    ],
    [
      "a 403, which keeps its message and gets the hint",
      () => new ApiError("Forbidden.", 403),
    ],
    [
      "a 403 with a hint of its own, which the credential hint replaces",
      () => withHint(new ApiError("Forbidden.", 403), "Its own hint."),
    ],
    [
      "a 401 on a key from the environment",
      () => new ApiError("Unauthorized.", 401),
      "environment",
    ],
    [
      "a 401 on a key from a profile",
      () => new ApiError("Unauthorized.", 401),
      "profile",
    ],
    [
      "a 401 with no key at all",
      () => new ApiError("Unauthorized.", 401),
      "nowhere",
    ],
    [
      "a 403 on a key from a profile",
      () => new ApiError("Forbidden.", 403),
      "profile",
    ],
    [
      "an unexpected error",
      () => new Error("An unexpected error occurred (TypeError)."),
    ],
  ];

  for (const [name, error, origin = "flag"] of cases) {
    test(`is what defineCommand prints, with the same exit code: ${name}`, async () => {
      const args = ARGS_FROM[origin];
      const printed = await from(origin, () =>
        printedByDefineCommand(error(), args),
      );
      const mirrored = await from(origin, async () =>
        errorDocument(error(), args),
      );
      expect(mirrored.document).toEqual(printed.document);
      expect(Object.keys(mirrored.document)).toEqual(
        Object.keys(printed.document),
      );
      expect<number>(mirrored.exitCode).toBe(printed.exitCode);
    });
  }

  test("the cases name each origin of a key by its own hint, so one cannot stand for another", async () => {
    const hints = new Set<unknown>();
    for (const origin of [
      "flag",
      "environment",
      "profile",
      "nowhere",
    ] as const) {
      const { document } = await from(origin, async () =>
        errorDocument(new ApiError("Unauthorized.", 401), ARGS_FROM[origin]),
      );
      hints.add(document.hint);
    }
    expect(hints.size).toBe(4);
  });

  test("the cases cover every key defineCommand writes", () => {
    const keys = new Set<string>();
    for (const [, error] of cases) {
      for (const key of Object.keys(errorDocument(error(), ARGS).document)) {
        keys.add(key);
      }
    }
    expect([...keys].sort()).toEqual([
      "error",
      "field",
      "hint",
      "status",
      "validationErrors",
    ]);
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

const run = (
  commands: ReturnType<typeof family>,
  outcome: "document" | "refused" | "missing" | "defect",
  output: GlobalArgs["output"] = "json",
) => {
  const command = commands.flow()({
    command: "probe",
    describe: "probe",
    run: (): Effect.Effect<
      { readonly id: number; readonly pullZones: ReadonlyArray<object> },
      Refused | Missing
    > =>
      outcome === "refused"
        ? Effect.fail(new Refused())
        : outcome === "missing"
          ? Effect.fail(new Missing())
          : outcome === "defect"
            ? Effect.die(new TypeError("a bug"))
            : Effect.succeed({ id: 7, pullZones: [{ hostname: "a.test" }] }),
    json: (result) => result,
    errors: {},
  });
  return runInProcess(async () => {
    await command.handler({ ...ARGS, output, _: [], $0: "bunny" } as never);
  }).then(untilExit);
};

/**
 * In a test `process.exit` throws where a process would end. An exit asked
 * for inside a handler is therefore caught by `defineCommand`, which prints
 * the throw as one more error document: a line no real run prints. What a
 * run printed is what came before it.
 */
const untilExit = <Run extends { readonly stdout: string }>(run: Run): Run => ({
  ...run,
  stdout: run.stdout.replace(/\{"error":"process\.exit\(\d+\)"\}\n$/, ""),
});

const runStaged = (
  commands: ReturnType<typeof family>,
  outcome: "document" | "refused",
) => {
  const command = commands.staged()({
    command: "probe",
    describe: "probe",
    prepare: () => Effect.succeed({}),
    program: (): Effect.Effect<{ readonly id: number }, Refused> =>
      outcome === "refused"
        ? Effect.fail(new Refused())
        : Effect.succeed({ id: 7 }),
    render: () => Effect.void,
    json: (result) => ({ id: result.id, pullZones: [{ hostname: "a.test" }] }),
    errors: {},
  });
  return runInProcess(async () => {
    await command.handler({ ...ARGS, _: [], $0: "bunny" } as never);
  }).then(untilExit);
};

describe("a family's documentKeys", () => {
  test("pascal: a staged command prints its document and its error document with PascalCase keys, as a flow does", async () => {
    const printed = await runStaged(family("pascal"), "document");
    expect(JSON.parse(printed.stdout)).toEqual({
      Id: 7,
      PullZones: [{ Hostname: "a.test" }],
    });
    const refused = await runStaged(family("pascal"), "refused");
    expect(refused.stdout).toBe('{"Error":"Refused.","Hint":"Do this."}\n');
    expect(refused.exitCode).toBe(1);
    const plain = await runStaged(family(), "document");
    expect(JSON.parse(plain.stdout)).toEqual({
      id: 7,
      pullZones: [{ hostname: "a.test" }],
    });
  });

  test("pascal: the document is printed with PascalCase keys at every depth", async () => {
    const printed = await run(family("pascal"), "document");
    expect(JSON.parse(printed.stdout)).toEqual({
      Id: 7,
      PullZones: [{ Hostname: "a.test" }],
    });
    expect(printed.exitCode).toBe(0);
  });

  test("left out: the document is printed as built", async () => {
    const printed = await run(family(), "document");
    expect(JSON.parse(printed.stdout)).toEqual({
      id: 7,
      pullZones: [{ hostname: "a.test" }],
    });
  });

  test("pascal: an error document has PascalCase keys, in one line, with the exit code defineCommand gives", async () => {
    const refused = await run(family("pascal"), "refused");
    expect(refused.stdout).toBe('{"Error":"Refused.","Hint":"Do this."}\n');
    expect(refused.exitCode).toBe(1);

    const missing = await run(family("pascal"), "missing");
    expect(JSON.parse(missing.stdout)).toEqual({
      Error: "Not found.",
      Status: 404,
      Field: "Id",
      ValidationErrors: [{ Field: "Name", Message: "is required" }],
    });
    expect(missing.exitCode).toBe(1);

    const defect = await run(family("pascal"), "defect");
    expect(defect.stdout).toBe(
      '{"Error":"An unexpected error occurred (TypeError)."}\n',
    );
    expect(defect.exitCode).toBe(2);
  });

  test("left out: an error document is defineCommand's, key for key", async () => {
    const refused = await run(family(), "refused");
    expect(refused.stdout).toBe('{"error":"Refused.","hint":"Do this."}\n');
    expect(refused.exitCode).toBe(1);
    const defect = await run(family(), "defect");
    expect(defect.stdout).toBe(
      '{"error":"An unexpected error occurred (TypeError)."}\n',
    );
    expect(defect.exitCode).toBe(2);
  });

  test("pascal: in text mode an error is printed by defineCommand as for any family, and nothing reaches stdout", async () => {
    const pascal = await run(family("pascal"), "refused", "text");
    const plain = await run(family(), "refused", "text");
    expect(pascal).toEqual(plain);
    expect(pascal.stdout).toBe("");
    expect(pascal.exitCode).toBe(1);
  });
});
