import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { ProjectConfig } from "@bunny.net/effect-kit";
import { runEffect } from "@bunny.net/effect-kit/testing";
import { Cause, Effect, Either, Exit, Option } from "effect";
import { runInProcess } from "@/core/effect/testing/run-in-process.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { installGuard } from "../../../test/snapshots/harness/guard.ts";
import {
  ConfigNamesNoScript,
  configFlagErrors,
  configSuffix,
  endsInSeparator,
  isTextFlag,
  projectConfigFlag,
  rerun,
  ScriptsConfigFlagRefused,
  ScriptsConfigNotAFile,
  shellPath,
  whereFrom,
} from "./config-flag.ts";
import { scripts } from "./family.ts";
import { printablePath } from "./project-config.ts";
import { FlagGivenTwice } from "./text-flag.ts";

const flag = (config: unknown) =>
  runEffect(Effect.either(projectConfigFlag({ config })));

describe("projectConfigFlag", () => {
  test("the flag through textFlag: absent and --no-config are none; a list is FlagGivenTwice; empty and a trailing separator are refused, each sentence whole, a zero-width character in the path included; any other name is accepted and resolved once", async () => {
    expect(await runEffect(Effect.either(projectConfigFlag({})))).toEqual(
      Either.right(Option.none()),
    );
    expect(await flag(undefined)).toEqual(Either.right(Option.none()));
    expect(await flag(false)).toEqual(Either.right(Option.none()));
    expect(await flag(["a.jsonc", "b.jsonc"])).toEqual(
      Either.left(new FlagGivenTwice({ flag: "config" })),
    );
    expect(await flag(["a.jsonc", false])).toEqual(
      Either.left(new FlagGivenTwice({ flag: "config" })),
    );

    const empty = await flag("");
    expect(empty).toEqual(
      Either.left(new ScriptsConfigFlagRefused({ given: "", why: "empty" })),
    );
    expect(
      configFlagErrors.ScriptsConfigFlagRefused(
        new ScriptsConfigFlagRefused({ given: "", why: "empty" }),
      ),
    ).toEqual({
      message: "--config takes the path of a configuration file.",
      hint: "Pass --config <path>, or leave it out to use the nearest bunny.jsonc.",
    });

    expect(await flag("apps/api/")).toEqual(
      Either.left(
        new ScriptsConfigFlagRefused({ given: "apps/api/", why: "separator" }),
      ),
    );
    expect(
      configFlagErrors.ScriptsConfigFlagRefused(
        new ScriptsConfigFlagRefused({ given: "apps/api/", why: "separator" }),
      ),
    ).toEqual({
      message:
        "--config apps/api/ ends in a separator, so it cannot name a file.",
      hint: "Pass the path of a file, such as apps/api/bunny.jsonc.",
    });
    // A character nobody sees is written out, in the path and in the example.
    expect(
      configFlagErrors.ScriptsConfigFlagRefused(
        new ScriptsConfigFlagRefused({
          given: "apps/a\u200bpi/",
          why: "separator",
        }),
      ),
    ).toEqual({
      message:
        '--config "apps/a\\u{200b}pi/" ends in a separator, so it cannot name a file.',
      hint: 'Pass the path of a file, such as "apps/a\\u{200b}pi/bunny.jsonc".',
    });

    // Any name: resolved once, against the working directory, and absolute.
    expect(await flag("apps/api/scripts.staging.jsonc")).toEqual(
      Either.right(
        Option.some(resolve(process.cwd(), "apps/api/scripts.staging.jsonc")),
      ),
    );
    expect(await flag("/elsewhere/x.jsonc")).toEqual(
      Either.right(Option.some("/elsewhere/x.jsonc")),
    );
  });

  test("the separator of the system counts too: a trailing backslash is one where it is the system's own, and only there", () => {
    expect(endsInSeparator("apps\\api\\", "\\")).toBe(true);
    expect(endsInSeparator("apps\\api\\", "/")).toBe(false);
    expect(endsInSeparator("apps/api/", "\\")).toBe(true);
    expect(endsInSeparator("apps/api/x.jsonc", "\\")).toBe(false);
  });

  test("isTextFlag: a string, false, a list of those; a number or an object is refused", async () => {
    expect(isTextFlag("a")).toBe(true);
    expect(isTextFlag(false)).toBe(true);
    expect(isTextFlag(["a", false])).toBe(true);
    expect(isTextFlag(3)).toBe(false);
    expect(isTextFlag({ path: "a" })).toBe(false);
    expect(isTextFlag(["a", 3])).toBe(false);
    // What the parser cannot hand over is a defect, never a failure of the flag.
    const exit = await runEffect(Effect.exit(projectConfigFlag({ config: 3 })));
    expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
  });
});

describe("the failures of --config", () => {
  test("a missing file and a directory, each sentence whole, a zero-width character escaped", () => {
    expect(
      configFlagErrors.ScriptsConfigNotAFile(
        new ScriptsConfigNotAFile({
          path: "apps/none/x.jsonc",
          found: "nothing",
        }),
      ),
    ).toEqual({
      message: "apps/none/x.jsonc does not exist.",
      hint: "Check the path given to --config, or leave it out to use the nearest bunny.jsonc.",
    });
    expect(
      configFlagErrors.ScriptsConfigNotAFile(
        new ScriptsConfigNotAFile({ path: "apps/api", found: "directory" }),
      ),
    ).toEqual({
      message: "apps/api is a directory, not a configuration file.",
      hint: "Pass the path of a file to --config.",
    });
    expect(
      configFlagErrors.ScriptsConfigNotAFile(
        new ScriptsConfigNotAFile({
          path: "a\u200bpi.jsonc",
          found: "nothing",
        }),
      ).message,
    ).toBe('"a\\u{200b}pi.jsonc" does not exist.');
  });

  test("a file that names no script: the remedy links with --config, shell-quoted, and the id by how the command takes one", () => {
    const of = (argument: "positional" | "flag" | "deploy", path: string) =>
      configFlagErrors.ConfigNamesNoScript(
        new ConfigNamesNoScript({
          path,
          argument,
          config: Option.some(path),
        }),
      );
    expect(of("positional", "apps/api/scripts.jsonc")).toEqual({
      message: "apps/api/scripts.jsonc names no script.",
      hint: "Run `bunny scripts link --config apps/api/scripts.jsonc`, or pass an id; `bunny scripts list` shows the ids.",
    });
    expect(of("flag", "apps/my api/x.jsonc")).toEqual({
      message: "apps/my api/x.jsonc names no script.",
      hint: "Run `bunny scripts link --config 'apps/my api/x.jsonc'`, or pass --id; `bunny scripts list` shows the ids.",
    });
    expect(of("deploy", "x.jsonc").hint).toBe(
      "Run `bunny scripts link --config x.jsonc`, or pass --id; `bunny scripts list` shows the ids.",
    );
  });
});

describe("remedies", () => {
  test("shellPath: safe paths as they are; a space, a quote, `;` and `$(` single-quoted; an invisible character escaped", () => {
    expect(shellPath("apps/api/scripts.staging.jsonc")).toBe(
      "apps/api/scripts.staging.jsonc",
    );
    expect(shellPath("../@scope/x+y-z_1.jsonc")).toBe(
      "../@scope/x+y-z_1.jsonc",
    );
    expect(shellPath("apps/my api/x.jsonc")).toBe("'apps/my api/x.jsonc'");
    expect(shellPath("it's.jsonc")).toBe("'it'\\''s.jsonc'");
    expect(shellPath("a;rm -rf x.jsonc")).toBe("'a;rm -rf x.jsonc'");
    expect(shellPath("$(touch x).jsonc")).toBe("'$(touch x).jsonc'");
    expect(shellPath("a\u200bb.jsonc")).toBe(`'"a\\u{200b}b.jsonc"'`);
  });

  test("shellPath: pasted into sh, nothing of the path is expanded, with or without a character that is not seen", () => {
    const hidden = "\u200b";
    const paths = [
      "apps/x$(echo INJECTED).jsonc",
      "apps/x`echo INJECTED`.jsonc",
      "apps/$HOME.jsonc",
      "apps/x\\y'z.jsonc",
    ];
    for (const plain of paths) {
      for (const path of [plain, plain.replace(".jsonc", `${hidden}.jsonc`)]) {
        const quoted = shellPath(path);
        // What sh makes of the word, run here and nowhere else: printf alone, under the alarm.
        const ran = Bun.spawnSync(
          [
            "perl",
            "-e",
            "alarm shift; exec @ARGV",
            "10",
            "sh",
            "-c",
            `printf %s ${quoted}`,
          ],
          {
            env: {
              PATH: process.env.PATH ?? "/usr/bin:/bin",
              HOME: "/nonexistent",
            },
          },
        );
        expect(ran.exitCode).toBe(0);
        // Unexpanded: the path itself, or, with the hidden character, its escaped form.
        expect(ran.stdout.toString()).toBe(
          path === plain ? plain : printablePath(path),
        );
      }
    }
  });

  test("shellPath: a relative path that starts with - is written ./ first, so that it is not read as a flag", () => {
    expect(shellPath("-x.jsonc")).toBe("./-x.jsonc");
    expect(shellPath("--config")).toBe("./--config");
    expect(shellPath("-a b.jsonc")).toBe("'./-a b.jsonc'");
  });

  test("rerun and configSuffix: the bare command, and --config only when the run was given a file", () => {
    expect(rerun("env remove <name> --force", Option.none())).toBe(
      "bunny scripts env remove <name> --force",
    );
    expect(rerun("link", Option.some("apps/my api/x.jsonc"))).toBe(
      "bunny scripts link --config 'apps/my api/x.jsonc'",
    );
    expect(configSuffix(Option.none())).toBe("");
    expect(configSuffix(Option.some("x.jsonc"))).toBe(" --config x.jsonc");
  });

  test("whereFrom: the directory of the file, or this directory", () => {
    expect(whereFrom("x.jsonc")).toBe("this directory");
    expect(whereFrom("apps/api/x.jsonc")).toBe("apps/api");
    expect(whereFrom("../x.jsonc")).toBe("..");
  });
});

const ARGS: GlobalArgs = {
  profile: "default",
  verbose: false,
  output: "json",
  apiKey: "canary-key-0000",
};

describe("the family's layer", () => {
  test("the bridge's run: a malformed --config fails before the command's first stage; a command without the flag builds the unbound layer", async () => {
    // The family's real layer is built here, clients included: every host but loopback is refused while it runs, and nothing at all is expected.
    const attempts: string[] = [];
    const removeGuard = installGuard((line) => attempts.push(line));
    try {
      await bridge();
    } finally {
      removeGuard();
    }
    expect(attempts).toEqual([]);
  });
});

const bridge = async () => {
  {
    const stages: string[] = [];
    const probe = scripts.staged<{ config?: unknown }>()({
      command: "probe",
      describe: "probe",
      prepare: () =>
        Effect.sync(() => {
          stages.push("prepare");
          return {};
        }),
      program: () =>
        Effect.flatMap(ProjectConfig, (config) => config.runFile()),
      render: () => Effect.void,
      json: (run) => run,
      errors: {},
    });
    const ran = (config?: unknown) =>
      runInProcess(async () => {
        await probe.handler({
          ...ARGS,
          ...(config === undefined ? {} : { config }),
          _: [],
          $0: "bunny",
        });
      });

    const trailing = await ran("/elsewhere/apps/api/");
    expect(JSON.parse(trailing.stdout)).toEqual({
      error:
        "--config /elsewhere/apps/api/ ends in a separator, so it cannot name a file.",
      hint: "Pass the path of a file, such as /elsewhere/apps/api/bunny.jsonc.",
    });
    expect(trailing.exitCode).toBe(1);
    const twice = await ran(["/a.jsonc", "/b.jsonc"]);
    expect(JSON.parse(twice.stdout)).toEqual({
      error: "--config was given more than once.",
      hint: "Pass it once.",
    });
    expect(stages).toEqual([]);

    // The layer resolves against the process's own working directory: an absolute path is resolved to itself.
    const bound = await ran("/elsewhere/apps/api/scripts.jsonc");
    expect(JSON.parse(bound.stdout)).toEqual({
      Path: "/elsewhere/apps/api/scripts.jsonc",
      Directory: "/elsewhere/apps/api",
      Given: true,
    });
    const unbound = await ran();
    expect(JSON.parse(unbound.stdout)).toEqual({
      Path: resolve(process.cwd(), "bunny.jsonc"),
      Directory: resolve(process.cwd()),
      Given: false,
    });
    expect(stages).toEqual(["prepare", "prepare"]);
  }
};
