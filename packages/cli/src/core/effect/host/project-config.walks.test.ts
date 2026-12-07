import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runEffect } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Option } from "effect";
import { findConfigRoot } from "@/core/bunny-config.ts";
import { liveProjectConfig } from "./project-config.ts";

/**
 * Two walks find `bunny.jsonc`: the one `bunny apps` and `bunny sites` use,
 * which asks whether the file exists, and `ProjectConfig`, which reads it.
 * Where both can look they must name the same directory, or `bunny scripts`
 * and `bunny apps` would read different files from one place. Where the
 * nearest file is there and cannot be read they differ on purpose, and the
 * rows say how.
 */
const made: string[] = [];
const previous = process.cwd();
afterEach(() => {
  process.chdir(previous);
  for (const directory of made.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A tree with `project/app` in it; `plant` gets the project and the app directory, and the walks start in the app. */
const walks = async (plant: (project: string, app: string) => void) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bunny-walks-")));
  made.push(root);
  const project = join(root, "project");
  const app = join(project, "app");
  mkdirSync(app, { recursive: true });
  // Entered first: a row may close a directory above, and the walks start inside it.
  process.chdir(app);
  plant(project, app);
  const old = findConfigRoot();
  const found = await runEffect(Effect.either(liveProjectConfig().read()));
  return {
    project,
    app,
    old,
    now: Either.match(found, {
      onLeft: (failure) => `fails: ${failure._tag}`,
      onRight: (file) =>
        Option.match(file, {
          onNone: () => null,
          onSome: ({ path }) => dirname(path),
        }),
    }),
  };
};

describe("the two walks to bunny.jsonc agree where both can look", () => {
  test("none anywhere", async () => {
    const { old, now } = await walks(() => {});
    expect([old, now]).toEqual([null, null]);
  });

  test("a file in the working directory", async () => {
    const { app, old, now } = await walks((_project, here) =>
      writeFileSync(join(here, "bunny.jsonc"), "{}"),
    );
    expect([old, now]).toEqual([app, app]);
  });

  test("a file above", async () => {
    const { project, old, now } = await walks((above) =>
      writeFileSync(join(above, "bunny.jsonc"), "{}"),
    );
    expect([old, now]).toEqual([project, project]);
  });

  test("one in each: the nearest", async () => {
    const { app, old, now } = await walks((above, here) => {
      writeFileSync(join(above, "bunny.jsonc"), "{}");
      writeFileSync(join(here, "bunny.jsonc"), "{}");
    });
    expect([old, now]).toEqual([app, app]);
  });

  test("a link to a file elsewhere: the directory of the link", async () => {
    const { app, old, now } = await walks((above, here) => {
      writeFileSync(join(above, "real.jsonc"), "{}");
      symlinkSync(join(above, "real.jsonc"), join(here, "bunny.jsonc"));
    });
    expect([old, now]).toEqual([app, app]);
  });
});

describe("the two walks differ where the nearest file cannot be read", () => {
  test("a directory of that name: both stop there; the old walk would then fail to read it, the new one fails here", async () => {
    const { app, old, now } = await walks((above, here) => {
      writeFileSync(join(above, "bunny.jsonc"), "{}");
      mkdirSync(join(here, "bunny.jsonc"));
    });
    expect([old, now]).toEqual([app, "fails: ProjectFileUnavailable"]);
  });

  test("a link that leads nowhere: the old walk passes over it for the file above, the new one fails", async () => {
    const { project, old, now } = await walks((above, here) => {
      writeFileSync(join(above, "bunny.jsonc"), "{}");
      symlinkSync(join(above, "absent"), join(here, "bunny.jsonc"));
    });
    expect([old, now]).toEqual([project, "fails: ProjectFileUnavailable"]);
  });

  // Root reads what it may not: these two rows cannot differ there.
  test.skipIf(process.getuid?.() === 0)(
    "a file this user may not open: both stop there; the old walk would then fail to read it, the new one fails here",
    async () => {
      const { app, old, now } = await walks((above, here) => {
        writeFileSync(join(above, "bunny.jsonc"), "{}");
        writeFileSync(join(here, "bunny.jsonc"), "{}");
        chmodSync(join(here, "bunny.jsonc"), 0o000);
      });
      expect([old, now]).toEqual([app, "fails: ProjectFileUnavailable"]);
    },
  );

  // A directory above that may not be searched is not a row: the process cannot say where it is from inside one, so the old walk throws before it looks. `project-config.contract.test.ts` holds the new one to a failure there.

  test("a link that leads back to itself: the old walk passes over it, the new one fails", async () => {
    const { project, old, now } = await walks((above, here) => {
      writeFileSync(join(above, "bunny.jsonc"), "{}");
      symlinkSync(join(here, "bunny.jsonc"), join(here, "bunny.jsonc"));
    });
    expect([old, now]).toEqual([project, "fails: ProjectFileUnavailable"]);
  });
});
