import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const SRC = resolve(import.meta.dir, "..");

/** Runtime imports of a source file: `import type` and dynamic `import()` load nothing up front. */
const importsOf = (source: string): ReadonlyArray<string> =>
  [...source.matchAll(/^import (?!type )[^;]*?from "([^"]+)";/gms)].map(
    (match) => match[1] ?? "",
  );

/** Every package the files reachable from `entry` import before anything is dispatched, by the file that imports it. */
const eagerPackages = (entry: string): Map<string, string> => {
  const seen = new Set<string>();
  const packages = new Map<string, string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const module of importsOf(readFileSync(file, "utf8"))) {
      if (module.startsWith("@/")) walk(join(SRC, module.slice(2)));
      else if (module.startsWith(".")) walk(resolve(dirname(file), module));
      else if (!packages.has(module)) {
        packages.set(module, relative(SRC, file));
      }
    }
  };
  walk(join(SRC, entry));
  return packages;
};

describe("the root", () => {
  test("loads neither parser until it dispatches: yargs and @effect/cli are imported lazily", () => {
    const eager = eagerPackages("main.ts");
    const parsers = [...eager].filter(([module]) =>
      /^(yargs|@effect\/cli)(\/|$)/.test(module),
    );
    expect(parsers).toEqual([]);
  });

  test("a native leaf parses through root/native.ts, never @effect/cli itself", async () => {
    const offenders: string[] = [];
    for await (const rel of new Bun.Glob("commands/**/*.cli.ts").scan(SRC)) {
      const source = readFileSync(join(SRC, rel), "utf8");
      if (/from "@effect\/cli/.test(source)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  test("the walk sees a package imported at runtime and skips a type-only one", () => {
    expect(
      importsOf(
        'import type { Argv } from "yargs";\nimport { Effect } from "effect";\nconst m = await import("@effect/cli");',
      ),
    ).toEqual(["effect"]);
  });
});
