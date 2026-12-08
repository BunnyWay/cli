import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, posix } from "node:path";
import { LEGACY_IMPORTS, type LegacyImport } from "./legacy-imports.ts";

/**
 * The boundaries of the Effect mechanism, checked on the imports each file
 * really makes.
 *
 * Imports are read with `Bun.Transpiler.scanImports`. Measured on Bun 1.4.4:
 * it reports multi-line imports, re-exports, `require` and dynamic imports
 * with a literal specifier; it omits type-only imports; and it does not see
 * a dynamic import whose specifier is computed, so that form is refused
 * outright in the guarded directories. It reports only a module and a kind,
 * so the names imported are read by a second pass over the statements.
 *
 * Every rule is a function over `{ path, source }`, so each has planted
 * offenders below: a rule that cannot fail is not a guard.
 */

const REPO = join(import.meta.dir, "../../../../..");
const CLI_SRC = "packages/cli/src";
const KIT_SRC = "packages/effect-kit/src";
const SCRIPTING_SRC = "packages/scripting/src";
const STORAGE_CLIENT_SRC = "packages/storage-client-effect/src";
const EDGE = `${CLI_SRC}/core/effect`;

interface SourceFile {
  /** Relative to the repository root, with `/` separators. */
  readonly path: string;
  readonly source: string;
}

const transpiler = new Bun.Transpiler({ loader: "ts" });

// ---------------------------------------------------------------------------
// Reading a file's imports
// ---------------------------------------------------------------------------

interface ScannedImport {
  readonly module: string;
  readonly dynamic: boolean;
}

/** Where a relative or aliased specifier points, as a path from the repository root; nothing for a package from the registry. */
const targetOf = (file: SourceFile, module: string): string | undefined => {
  if (module.startsWith(".")) {
    return posix.normalize(posix.join(posix.dirname(file.path), module));
  }
  // Normalised, so `@/core/../core/ui.ts` and `@/core//ui.ts` are the file they load.
  if (module.startsWith("@/")) {
    return posix.normalize(`${CLI_SRC}/${module.slice(2)}`);
  }
  // The CLI by its package name, which resolves to the same files.
  if (module.startsWith("@bunny.net/cli/src/")) {
    return posix.normalize(
      `${CLI_SRC}/${module.slice("@bunny.net/cli/src/".length)}`,
    );
  }
  if (module.startsWith("@bunny.net/scripting/")) {
    return `${SCRIPTING_SRC}/${module.slice("@bunny.net/scripting/".length)}`;
  }
  return undefined;
};

const SPELLINGS: ReadonlyArray<readonly [prefix: string, spelling: string]> = [
  [`${CLI_SRC}/`, "@/"],
  [`${KIT_SRC}/api/`, "@bunny.net/effect-kit/api"],
  [`${KIT_SRC}/testing/`, "@bunny.net/effect-kit/testing"],
  ["packages/effect-kit/", "@bunny.net/effect-kit"],
  ["packages/openapi-client/src/index.ts", "@bunny.net/openapi-client"],
  ["packages/openapi-client/src/", "@bunny.net/openapi-client/"],
  ["packages/openapi-client/", "@bunny.net/openapi-client/"],
  [`${SCRIPTING_SRC}/`, "@bunny.net/scripting/"],
  ["packages/sandbox/", "@bunny.net/sandbox"],
];

const packageOf = (path: string): string =>
  path.split("/").slice(0, 2).join("/");

/**
 * A specifier of this repository as the file it loads. Bun resolves
 * `@/core/ui`, `@/core/ui.js` and `@/core/hostnames` (a directory) as it
 * does `@/core/ui.ts` and `@/core/hostnames/index.ts`, and neither the
 * linter nor `tsc` refuses those forms; a rule that compares names as text
 * would be passed by leaving two letters out. A specifier that points at
 * no file is left as written.
 */
const withExtension = (file: SourceFile, module: string): string => {
  // A package's entry (`@bunny.net/scripting/pullzone`, `@bunny.net/scripting/storage`) is a name, not a path: only the CLI's alias and a relative path are files.
  if (
    !module.startsWith("@/") &&
    !module.startsWith(".") &&
    !module.startsWith("@bunny.net/cli/src/")
  ) {
    return module;
  }
  const target = targetOf(file, module);
  if (target === undefined) return module;
  const isFile = (path: string): boolean => {
    const full = join(REPO, path);
    return existsSync(full) && statSync(full).isFile();
  };
  if (isFile(target)) return module;
  const bare = module
    .replace(/\.(?:js|mjs|cjs|jsx|tsx)$/, "")
    .replace(/\/$/, "");
  const bareTarget = targetOf(file, bare);
  if (bareTarget === undefined) return module;
  if (isFile(`${bareTarget}.ts`)) return `${bare}.ts`;
  if (isFile(`${bareTarget}/index.ts`)) return `${bare}/index.ts`;
  return module;
};

/**
 * One spelling per module, so a rule written for `@/core/hostnames/` also
 * sees `../../core/hostnames/`. A relative import is rewritten to the alias
 * of what it points at, except inside the kit or a family's package, where
 * relative imports are the rule and the layer checks read them as paths.
 */
const spelled = (file: SourceFile, written: string): string => {
  const module = withExtension(file, written);
  if (module.startsWith("@/") || module.startsWith("@bunny.net/cli/src/")) {
    // The alias of the file it loads, whatever was written on the way to it.
    const loaded = targetOf(file, module);
    return loaded?.startsWith(`${CLI_SRC}/`)
      ? `@/${loaded.slice(CLI_SRC.length + 1)}`
      : module;
  }
  if (!module.startsWith(".")) return module;
  const target = targetOf(file, module);
  if (target === undefined) return module;
  const own = packageOf(file.path);
  if (own !== "packages/cli" && target.startsWith(`${own}/`)) return module;
  for (const [prefix, spelling] of SPELLINGS) {
    if (!target.startsWith(prefix)) continue;
    const exact = spelling.endsWith("/") || spelling === "@/";
    return exact ? `${spelling}${target.slice(prefix.length)}` : spelling;
  }
  return module;
};

const scan = (file: SourceFile): ReadonlyArray<ScannedImport> =>
  transpiler.scanImports(file.source).map((found) => ({
    module: spelled(file, found.path),
    dynamic: found.kind === "dynamic-import" || found.kind === "require-call",
  }));

interface Statement {
  readonly module: string;
  /** The names taken from the module, as the module exports them. `default` for a default import. */
  readonly names: ReadonlyArray<string>;
  /** `import * as x` or `export * from`. */
  readonly everything: boolean;
  /** Whether the line above the statement is a `// TODO(effect-migration): …` comment. */
  readonly marked: boolean;
}

const STATEMENT =
  /^[ \t]*(?:import|export)\b([^;'"]*?)\bfrom\s*["']([^"']+)["']/gm;
const TODO_MARK = /^\s*\/\/\s*TODO\(effect-migration\):\s*\S/;

const namesOf = (clause: string): ReadonlyArray<string> => {
  const braces = clause.match(/\{([^}]*)\}/);
  const named = (braces?.[1] ?? "")
    .split(",")
    .map((specifier) => specifier.trim())
    .filter((specifier) => specifier !== "" && !/^type\s/.test(specifier))
    .map((specifier) => specifier.split(/\s+as\s+/)[0] ?? specifier);
  const beforeBraces = clause.replace(/\{[^}]*\}/, "").replace(/,/g, " ");
  const hasDefault = /^\s*[A-Za-z_$][\w$]*\s*$/.test(beforeBraces);
  return hasDefault ? ["default", ...named] : named;
};

/** The value-importing statements of a file: `import … from` and `export … from`, type-only ones left out. */
const statements = (file: SourceFile): ReadonlyArray<Statement> => {
  const lines = file.source.split("\n");
  return [...file.source.matchAll(STATEMENT)].flatMap((match) => {
    const clause = match[1] ?? "";
    if (/^\s*type\s+[{*\w]/.test(clause)) return [];
    const line = file.source.slice(0, match.index).split("\n").length - 1;
    return [
      {
        module: spelled(file, match[2] ?? ""),
        names: namesOf(clause),
        everything: clause.includes("*"),
        marked: TODO_MARK.test(lines[line - 1] ?? ""),
      },
    ];
  });
};

/**
 * Every module a file names in an import or a re-export, type-only ones
 * included. `scanImports` leaves those out, and a type crossing a layer is
 * a dependency too: a generated model in a port's signature is the thing
 * the layers exist to prevent.
 */
const named = (file: SourceFile): ReadonlyArray<string> => [
  ...new Set([
    ...scan(file).map((found) => found.module),
    ...[...file.source.matchAll(STATEMENT)].map((match) =>
      spelled(file, match[2] ?? ""),
    ),
    // `import("x").Type` in a type position: no statement, and nothing at run time.
    ...[...file.source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)].map(
      (match) => spelled(file, match[1] ?? ""),
    ),
  ]),
];

/** Code as it runs: comments and types gone, so a mention in prose is not a use. */
const code = (file: SourceFile): string =>
  transpiler.transformSync(file.source);

const resolved = targetOf;

// ---------------------------------------------------------------------------
// What a specifier is
// ---------------------------------------------------------------------------

const isGeneratedClient = (module: string): boolean =>
  /^@bunny\.net\/api-client-effect(-|$|\/)/.test(module);
const isPlatform = (module: string): boolean =>
  module === "@effect/platform" || module.startsWith("@effect/platform/");
const isScripting = (module: string): boolean =>
  module === "@bunny.net/scripting" ||
  module.startsWith("@bunny.net/scripting/");
const isOldClientPackage = (module: string): boolean =>
  module === "@bunny.net/openapi-client" ||
  module.startsWith("@bunny.net/openapi-client/");
const isClientFactory = (name: string): boolean =>
  /^create\w+Client$/.test(name);
const isPromptsLibrary = (module: string): boolean => module === "prompts";
/** A package's fakes and fixtures: for tests, never for the binary. */
const isTestingEntry = (module: string): boolean =>
  /^@bunny\.net\/(effect-kit|scripting)\/testing(\/|$)/.test(module) ||
  module.startsWith(`${KIT_SRC}/testing/`) ||
  module.startsWith(`${SCRIPTING_SRC}/testing/`);
const isKitApi = (module: string): boolean =>
  module === "@bunny.net/effect-kit/api";
/** The kit's entries for code that ships: its main one and `api`. Its `testing` entry is not one. */
const isKit = (module: string): boolean =>
  module === "@bunny.net/effect-kit" || isKitApi(module);
const isEdge = (module: string): boolean => module.startsWith("@/core/effect/");
const isBuiltin = (module: string): boolean =>
  module.startsWith("node:") || builtinModules.includes(module);

/** Whether `module`, imported from a file of the package rooted at `root`, reaches the CLI or leaves the package. */
const leavesPackage = (
  file: SourceFile,
  module: string,
  root: string,
): boolean => {
  if (module.startsWith("@/")) return true;
  if (module === "@bunny.net/cli" || module.startsWith("@bunny.net/cli/")) {
    return true;
  }
  const target = resolved(file, module);
  return target !== undefined && !target.startsWith(`${root}/`);
};

const isTest = (path: string): boolean =>
  path.endsWith(".test.ts") || path.endsWith(".contract.ts");

/**
 * Whether a file loads a module whose name is computed. `scanImports` does
 * not report that form, so it is found by counting: more `import(` or
 * `require(` in the code than literal ones reported.
 */
const hasComputedImport = (file: SourceFile): boolean => {
  const written = code(file).match(/\b(?:import|require)\s*\(/g)?.length ?? 0;
  return written > scan(file).filter((found) => found.dynamic).length;
};

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

/** A command stays above the clients and the transport: it reaches an API through its family's package. */
const commandRule = (file: SourceFile): ReadonlyArray<string> => [
  // The kit's `api` entry is not named in any form, a type included: a command takes a failure's type from the edge's table.
  ...(named(file).some(isKitApi) &&
  !scan(file).some(({ module }) => isKitApi(module))
    ? [`${file.path}: a command imports a type from @bunny.net/effect-kit/api`]
    : []),
  ...scan(file).flatMap(({ module }) => {
    if (isGeneratedClient(module)) {
      return [`${file.path}: a command imports the generated client ${module}`];
    }
    if (isPlatform(module)) {
      return [`${file.path}: a command imports ${module}`];
    }
    if (isKitApi(module)) {
      return [`${file.path}: a command imports @bunny.net/effect-kit/api`];
    }
    if (isTestingEntry(module)) {
      return [
        `${file.path}: a command imports ${module}, a package's test entry`,
      ];
    }
    return [];
  }),
];

/** The kit is headless and below everything: no `Bun` outside its testing entry, no scripting, no CLI, no prompts. */
const kitRule = (file: SourceFile): ReadonlyArray<string> => {
  const found: string[] = [];
  const testing =
    file.path.startsWith(`${KIT_SRC}/testing/`) || isTest(file.path);
  if (!testing && /\bBun\b/.test(code(file))) {
    found.push(`${file.path}: the kit uses Bun outside testing/`);
  }
  if (hasComputedImport(file)) {
    found.push(`${file.path}: a dynamic import with a computed specifier`);
  }
  for (const { module } of scan(file)) {
    if (isScripting(module)) {
      found.push(`${file.path}: the kit imports ${module}`);
    }
    if (leavesPackage(file, module, "packages/effect-kit")) {
      found.push(`${file.path}: the kit imports ${module}, outside the kit`);
    }
    if (isPromptsLibrary(module)) {
      found.push(`${file.path}: the kit imports the prompts library`);
    }
  }
  return found;
};

const SCHEMA_LIBRARIES = /^(zod|@bunny\.net\/config)(\/|$)/;

/**
 * Every module a file names in an import, a re-export or a require, read
 * from the source with its comments taken out and not from the transpiled
 * code: transpiling drops a type-only import. What this reading does not
 * see, for every rule built on it (the Zod rule, and the edge's rule on
 * command files): a dynamic import whose specifier is a template literal
 * or is computed, and an import that follows a `/*` written inside a
 * string on an earlier line, which is taken for a comment's opening.
 */
const specifiersIn = (file: SourceFile): ReadonlyArray<string> =>
  [
    ...file.source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .matchAll(
        /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g,
      ),
  ].map((match) => match[1] ?? "");

/**
 * Zod stops at the command. A family's package and the kit decode with
 * Effect `Schema`; a configuration is decoded by `@bunny.net/config` at the
 * CLI's edge and handed to the package as the package's own values. A
 * type-only import is refused too: a Zod type in a port's signature is the
 * library in the model. Read from the source text (`specifiersIn`).
 */
const schemaLibraryRule = (file: SourceFile): ReadonlyArray<string> => {
  const specifiers = specifiersIn(file);
  return specifiers
    .filter((module) => SCHEMA_LIBRARIES.test(module))
    .map(
      (module) => `${file.path}: imports ${module}; Zod stops at the command`,
    );
};

const scriptingLayer = (
  path: string,
): { module: string; layer: string } | undefined => {
  if (!path.startsWith(`${SCRIPTING_SRC}/`)) return undefined;
  const [module, layer] = path.slice(SCRIPTING_SRC.length + 1).split("/");
  return module === undefined || layer === undefined
    ? undefined
    : { module, layer };
};

const MODEL_LAYERS: ReadonlyArray<string> = ["domain", "ports", "usecases"];

/** A context housed in the scripting package beside the scripting model, behind an entry of its own. */
interface HousedContext {
  /** Its directory under the package's `src/`, which is also its entry's name. */
  readonly module: string;
  /** What a finding calls it. */
  readonly name: string;
}

/**
 * The contexts the scripting package houses beside its model: pull zones
 * and storage. Neither imports the model, the model imports neither, and
 * they do not import each other; a command joins them.
 */
const CONTEXTS: ReadonlyArray<HousedContext> = [
  { module: "pullzone", name: "pull-zone" },
  { module: "storage", name: "storage" },
];

/** Whether `module`, as `file` names it, is a file or the entry of the context. */
const isOfContext = (
  file: SourceFile,
  module: string,
  context: HousedContext,
): boolean =>
  resolved(file, module)?.startsWith(`${SCRIPTING_SRC}/${context.module}/`) ===
    true ||
  module === `@bunny.net/scripting/${context.module}` ||
  module.startsWith(`@bunny.net/scripting/${context.module}/`);

/** The scripting package is headless, and its layers point inward only. */
const scriptingRule = (file: SourceFile): ReadonlyArray<string> => {
  const found: string[] = [];
  if (/\bBun\b/.test(code(file)) && !isTest(file.path)) {
    found.push(`${file.path}: the scripting package uses Bun`);
  }
  if (hasComputedImport(file)) {
    found.push(`${file.path}: a dynamic import with a computed specifier`);
  }
  const here = scriptingLayer(file.path);
  for (const module of named(file)) {
    if (leavesPackage(file, module, "packages/scripting")) {
      found.push(
        `${file.path}: the scripting package imports ${module}, outside the package`,
      );
    }
    if (module === "yargs" || module.startsWith("yargs/")) {
      found.push(`${file.path}: the scripting package imports yargs`);
    }
    if (isPromptsLibrary(module)) {
      found.push(
        `${file.path}: the scripting package imports the prompts library`,
      );
    }
    // The context a module belongs to, when it is one of a context that has an entry of its own.
    const context = CONTEXTS.find((one) => isOfContext(file, module, one));
    if (file.path === `${SCRIPTING_SRC}/index.ts` && context !== undefined) {
      found.push(
        `${file.path}: the package's entry file names ${module}, of the ${context.name} context, which has an entry of its own`,
      );
    }
    if (here === undefined || isTest(file.path)) continue;
    const target = resolved(file, module);
    const there = target === undefined ? undefined : scriptingLayer(target);
    if (here.layer === "domain") {
      const isEffect = module === "effect" || module.startsWith("effect/");
      if (!isEffect && there?.layer !== "domain") {
        found.push(
          `${file.path}: a domain file imports ${module}, which is neither effect nor a domain file`,
        );
      }
    }
    if (here.layer === "ports") {
      // A port names the domain and the kit, and nothing a use case makes: a value a port takes is a domain class whose maker is off the entry.
      const isEffect = module === "effect" || module.startsWith("effect/");
      if (!isEffect && !isKit(module) && there?.layer !== "domain") {
        found.push(
          `${file.path}: a ports file imports ${module}, which is neither effect, the kit nor a domain file`,
        );
      }
    }
    if (here.layer === "ports" || here.layer === "usecases") {
      if (isGeneratedClient(module) || isPlatform(module)) {
        found.push(`${file.path}: a ${here.layer} file imports ${module}`);
      }
      if (isBuiltin(module)) {
        found.push(`${file.path}: a ${here.layer} file imports ${module}`);
      }
      if (there?.layer === "adapters") {
        found.push(
          `${file.path}: a ${here.layer} file imports the adapter ${module}`,
        );
      } else if (
        target?.startsWith(`${SCRIPTING_SRC}/`) === true &&
        !MODEL_LAYERS.includes(there?.layer ?? "")
      ) {
        // The package's layer file and its test fixtures reach the adapters.
        found.push(
          `${file.path}: a ${here.layer} file imports ${module}, which is outside the model's layers`,
        );
      }
    }
    const own = CONTEXTS.find((one) => one.module === here.module);
    if (own !== undefined) {
      // Anything of the package outside the context's directory: another module, the other context, or the package's own entry file, which re-exports them.
      const other =
        (target?.startsWith(`${SCRIPTING_SRC}/`) === true &&
          !target.startsWith(`${SCRIPTING_SRC}/${own.module}/`)) ||
        module === "@bunny.net/scripting" ||
        (context !== undefined && context !== own);
      if (other) {
        found.push(
          `${file.path}: the ${own.name} context imports ${module}, another module of the package`,
        );
      }
    }
    if (
      [...MODEL_LAYERS, "adapters"].includes(here.layer) &&
      own === undefined &&
      context !== undefined
    ) {
      found.push(
        `${file.path}: the scripting model imports ${module}, of the ${context.name} context; a command joins the two`,
      );
    }
  }
  return found;
};

/** The CLI's edge is every family's: no scripting in it, no command of any family, and no client of the old stack. */
const edgeRule = (file: SourceFile): ReadonlyArray<string> => {
  const found: string[] = [];
  // Counted on the code, so a test whose strings hold `import(` would be read as one: tests are left out.
  if (!isTest(file.path) && hasComputedImport(file)) {
    found.push(`${file.path}: a dynamic import with a computed specifier`);
  }
  for (const { module, dynamic } of scan(file)) {
    if (isScripting(module)) {
      found.push(`${file.path}: core/effect imports ${module}`);
    }
    if (module === "@/core/client-options.ts") {
      found.push(`${file.path}: core/effect imports clientOptions`);
    }
    if (dynamic && isOldClientPackage(module)) {
      found.push(
        `${file.path}: core/effect loads ${module} dynamically, so what it takes cannot be read`,
      );
    }
  }
  // A command is what the edge serves, never what it is built on: a test of the edge that ran a family's command would bring that family's package in by the back door. Read from the source text, which sees an import of types alone.
  // This file is left out: the offenders it plants for its rules are strings that name command files, and the source text cannot tell them from imports.
  const commands = new Set(
    file.path === `${EDGE}/boundary.test.ts`
      ? []
      : specifiersIn(file).filter((module) =>
          targetOf(file, module)?.startsWith(`${CLI_SRC}/commands/`),
        ),
  );
  for (const module of commands) {
    found.push(`${file.path}: core/effect imports the command file ${module}`);
  }
  for (const statement of statements(file)) {
    if (!isOldClientPackage(statement.module)) continue;
    if (statement.everything) {
      found.push(
        `${file.path}: core/effect imports everything from ${statement.module}`,
      );
    }
    for (const name of statement.names.filter(isClientFactory)) {
      found.push(
        `${file.path}: core/effect imports the client factory ${name}`,
      );
    }
  }
  return found;
};

/**
 * The account key is revealed in one place, when a request is sent, inside
 * the generated client's runtime. Nothing here turns it back into a string.
 */
const revealsIn = (file: SourceFile): number =>
  isTest(file.path)
    ? 0
    : (code(file).match(/\bRedacted\s*\.\s*value\b/g) ?? []).length;

const revealRule = (file: SourceFile): ReadonlyArray<string> =>
  revealsIn(file) === 0 ? [] : [`${file.path}: reveals a redacted value`];

/** What the storage client may import: Effect, the platform's HTTP client, the test runner in a test, and its own files. */
const STORAGE_CLIENT_MAY_IMPORT = /^(effect|@effect\/platform)(\/|$)/;

/** The helper every test of the storage client builds its transport with: the platform's fetch client behind a guard that refuses any host but a loopback literal. */
const STORAGE_CLIENT_GUARD = `${STORAGE_CLIENT_SRC}/testing/guarded.ts`;

/**
 * The storage client is a dependency that can be swapped for a published
 * one: it imports nothing of the workspace, tests included, so that
 * nothing of `bunny scripts`, the kit or the CLI can come to depend on
 * how it is built. It is headless like the packages that use it, and a
 * test of it never builds a transport of its own: the client's table of
 * hosts is production's, and only the guarded transport refuses them.
 */
const storageClientRule = (file: SourceFile): ReadonlyArray<string> => {
  const found: string[] = [];
  if (/\bBun\b/.test(code(file)) && !isTest(file.path)) {
    found.push(`${file.path}: the storage client uses Bun outside a test`);
  }
  if (hasComputedImport(file)) {
    found.push(`${file.path}: a dynamic import with a computed specifier`);
  }
  for (const module of specifiersIn(file)) {
    if (module.startsWith(".")) {
      if (leavesPackage(file, module, "packages/storage-client-effect")) {
        found.push(
          `${file.path}: the storage client imports ${module}, outside the package`,
        );
      }
      continue;
    }
    if (STORAGE_CLIENT_MAY_IMPORT.test(module)) continue;
    if (module === "bun:test" && isTest(file.path)) continue;
    found.push(`${file.path}: the storage client imports ${module}`);
  }
  if (
    isTest(file.path) &&
    file.path !== `${STORAGE_CLIENT_SRC}/testing/guarded.test.ts`
  ) {
    const text = code(file);
    const buildsAClient = /\bmake\s*\(/.test(text);
    const guarded = specifiersIn(file).some(
      (module) => targetOf(file, module) === STORAGE_CLIENT_GUARD,
    );
    if (buildsAClient && !guarded) {
      found.push(
        `${file.path}: a test builds a storage client without the loopback guard`,
      );
    }
    if (/\bFetchHttpClient\b/.test(text)) {
      found.push(`${file.path}: a test builds a transport of its own`);
    }
  }
  return found;
};

/** Whether `module`, as `file` names it, is the storage client: by its package name, an entry of it, or a relative path into it. `SPELLINGS` has no entry for the package, so the relative form is resolved here. */
const isStorageClient = (file: SourceFile, module: string): boolean =>
  module === "@bunny.net/storage-client-effect" ||
  module.startsWith("@bunny.net/storage-client-effect/") ||
  (module.startsWith(".") &&
    targetOf(file, module)?.startsWith("packages/storage-client-effect/") ===
      true);

/**
 * The files outside the storage client's own package that may import it:
 * the one adapter built on it, that adapter's test (which holds the
 * context's rule on names to the client's, and plants the client's
 * failures), and the helper that builds a transport behind the client's
 * loopback guard.
 */
const STORAGE_CLIENT_IMPORTERS: ReadonlyArray<string> = [
  `${SCRIPTING_SRC}/storage/adapters/http-stored-assets.ts`,
  `${SCRIPTING_SRC}/storage/adapters/http-stored-assets.test.ts`,
  `${SCRIPTING_SRC}/testing/storage.ts`,
];

/**
 * The storage client is behind one adapter, so that it can be swapped for
 * a published one by changing that file: nothing else of the workspace
 * imports it, a type included. Read from the source text
 * (`specifiersIn`), which sees a type-only import and a dynamic one with a
 * literal specifier; this file is left out, since the offenders it plants
 * are strings that name the package.
 */
const storageClientImporterRule = (file: SourceFile): ReadonlyArray<string> => {
  if (file.path.startsWith("packages/storage-client-effect/")) return [];
  if (STORAGE_CLIENT_IMPORTERS.includes(file.path)) return [];
  if (file.path === `${EDGE}/boundary.test.ts`) return [];
  return [
    ...new Set(
      specifiersIn(file).filter((module) => isStorageClient(file, module)),
    ),
  ].map(
    (module) =>
      `${file.path}: imports the storage client (${module}); only the storage adapter may`,
  );
};

/** The one file of the scripting package and of `commands/scripts/` that may make a `bunny.jsonc` by its directory: `init`'s project, through `creatableInProject` and `madeInProject`. */
const PROJECT_FILE = `${SCRIPTING_SRC}/project/usecases/project-file.ts`;

/** A call of `ProjectConfig.createIn` or `creatableIn`, by a member's name. */
const CREATE_IN_CALL = /\.\s*(?:createIn|creatableIn)\s*\(/;

/**
 * A run's file is made with `createHere`, never by a directory: `createIn`
 * and `creatableIn` serve `init`'s fetched project alone, and are called
 * in one file, `PROJECT_FILE`, which checks the project with `spent`.
 * Read over the code of each non-test file of the scripting package and
 * of `commands/scripts/` (a command reaches `ProjectConfig` through the
 * kit's main entry), comments gone.
 *
 * What it does not see, and is known: a call through an alias
 * (`const make = config.createIn`) or a computed name, and a call from a
 * file outside those two trees.
 */
const createInRule = (file: SourceFile): ReadonlyArray<string> => {
  if (isTest(file.path)) return [];
  const inTrees =
    file.path.startsWith(`${SCRIPTING_SRC}/`) ||
    file.path.startsWith(`${CLI_SRC}/commands/scripts/`);
  if (!inTrees || file.path === PROJECT_FILE) return [];
  return CREATE_IN_CALL.test(code(file))
    ? [
        `${file.path}: calls createIn or creatableIn; only ${PROJECT_FILE} may, for init's project`,
      ]
    : [];
};

/** The helper every test of the storage context builds its HTTP adapter, its layer or a client with: the CLI's transport behind the loopback guard, and the fake storage host's listener. */
const SCRIPTING_STORAGE_HELPER = `${SCRIPTING_SRC}/testing/storage.ts`;

/**
 * A test of the storage context never sends a request to a host that is
 * not a loopback literal: the client's table of hosts is production's. So
 * a test that builds an HTTP adapter of the context (the files' or the
 * marker's, or the marker's read or write on their own) or the storage
 * layer, or that imports the client at all, imports one of the two
 * helpers that put a transport behind the guard (the scripting side's, or
 * the client's own), and none names a transport of its own. A test that
 * calls `zoneMarkerOverListener` builds the marker's adapter too: the name
 * is what the listener rule looks for, so one a test made for itself,
 * over a transport of its own choosing, is refused here.
 *
 * What it does not see, and is known: a test that imports the helper and
 * still hands the adapter another `HttpClient` it was given from
 * elsewhere, and a request made with `fetch` itself.
 */
const storageTestRule = (file: SourceFile): ReadonlyArray<string> => {
  const text = code(file);
  const found: string[] = [];
  const builds =
    /\b(?:httpStoredAssets|httpZoneMarker|markerRead|markerWrite|storageLayer|zoneMarkerOverListener)\s*\(/.test(
      text,
    ) || specifiersIn(file).some((module) => isStorageClient(file, module));
  const helped = specifiersIn(file).some(
    (module) =>
      targetOf(file, module) === SCRIPTING_STORAGE_HELPER ||
      targetOf(file, module) === STORAGE_CLIENT_GUARD ||
      module === "@bunny.net/storage-client-effect/testing",
  );
  if (builds && !helped) {
    found.push(
      `${file.path}: a test builds the storage adapter, the storage layer or a storage client without a loopback helper`,
    );
  }
  if (/\b(?:FetchHttpClient|bunnyHttpClient)\b/.test(text)) {
    found.push(`${file.path}: a test builds a transport of its own`);
  }
  return found;
};

/**
 * A contract is run by each file that should run it: the file exists and
 * hands this contract, by name, to `runContract`. The kit cannot import the
 * CLI, so a host service's contract has one run in each, and nothing else
 * would notice one going missing.
 */
const contractRunRule = (
  contract: SourceFile,
  runs: ReadonlyArray<{
    readonly path: string;
    readonly source: string | undefined;
  }>,
): ReadonlyArray<string> => {
  const name = contract.source.match(/export const (\w+Contract)\b/)?.[1];
  if (name === undefined) return [`${contract.path}: exports no contract`];
  const runsIt = new RegExp(`\\brunContract\\(\\s*${name}\\b`);
  return runs
    .filter((run) => run.source === undefined || !runsIt.test(run.source))
    .map((run) => `${run.path} does not run ${name}`);
};

const DECLARES_SERVICE =
  /\b(?:Context\s*\.\s*(?:Tag|GenericTag|Reference)|Effect\s*\.\s*(?:Tag|Service))\s*[(<]|\bextends\s+(?:Tag|GenericTag|Reference|Service)\s*[(<]|\bGenericTag\s*[(<]/;

/** A port of the scripting package that reaches the machine and not the API: it has no HTTP side. */
interface HostPort {
  /** The port's file. */
  readonly port: string;
  /** The test that runs its contract on its real adapter: the one beside it, or one elsewhere. */
  readonly adapterRun: string;
  /** What that test must name: the adapter, and for one elsewhere what it runs on. */
  readonly names: ReadonlyArray<string>;
  /** The key the adapter's subject has in that test's `runContract` call. The rule looks for the key in the call, whole-line and block comments apart; it does not read what stands under it. */
  readonly label: string;
}

/**
 * The host ports, each with where its contract meets its real adapter.
 * `TemplateSource`'s adapter is `git clone`: on a scripted runner the
 * contract would test the script, so it runs in the CLI, on the CLI's own
 * process runner and a real `git`.
 */
const HOST_PORTS: ReadonlyArray<HostPort> = [
  {
    port: `${SCRIPTING_SRC}/project/ports/project-files.ts`,
    adapterRun: `${SCRIPTING_SRC}/project/ports/project-files.contract.test.ts`,
    names: ["fsProjectFiles"],
    label: "on disk",
  },
  {
    port: `${SCRIPTING_SRC}/project/ports/package-managers.ts`,
    adapterRun: `${SCRIPTING_SRC}/project/ports/package-managers.contract.test.ts`,
    names: ["probingPackageManagers"],
    label: "by probing, on scripted probes",
  },
  {
    port: `${SCRIPTING_SRC}/project/ports/template-source.ts`,
    adapterRun: `${CLI_SRC}/commands/scripts/template-source.contract.test.ts`,
    names: ["gitTemplateSource", "liveProcessRunner"],
    label: "over git, on the CLI's process runner",
  },
  {
    port: `${SCRIPTING_SRC}/storage/ports/local-assets.ts`,
    adapterRun: `${SCRIPTING_SRC}/storage/ports/local-assets.contract.test.ts`,
    names: ["fsLocalAssets"],
    label: "on disk",
  },
];

/**
 * A port of the scripting package whose HTTP adapter does not speak to the
 * API: its contract cannot run over the fake API's two mounts, and runs
 * over a listener of its own instead (the owner's ruling, 2026-12-03).
 */
interface ListenerPort {
  /** The port's file. */
  readonly port: string;
  /** What the test beside it must name: the helper that builds the HTTP adapter over the listener. */
  readonly names: ReadonlyArray<string>;
  /** The key the adapter's subject has in that test's `runContract` call. */
  readonly label: string;
}

/**
 * The ports tested over a listener of their own. `StoredAssets` and
 * `ZoneMarker` speak to a storage host, which is another host with
 * another credential: each one's adapter (`adapters/http-stored-assets.ts`,
 * `adapters/http-zone-marker.ts`) runs over the fake storage host's
 * listener, built by a helper of `testing/storage.ts`, and over nothing
 * else.
 */
const LISTENER_PORTS: ReadonlyArray<ListenerPort> = [
  {
    port: `${SCRIPTING_SRC}/storage/ports/stored-assets.ts`,
    names: ["storedAssetsOverListener"],
    label: "over the storage listener",
  },
  {
    port: `${SCRIPTING_SRC}/storage/ports/zone-marker.ts`,
    names: ["zoneMarkerOverListener"],
    label: "over the storage listener",
  },
];

/** The key every in-memory subject has in a `runContract` call that also names another run by its key. */
const IN_MEMORY_LABEL = "in memory";

/**
 * The `runContract` call of a contract in a test's source, with its
 * comments taken out: an entry commented out in place is not an entry.
 * Read from the source and not from `code()`: a label is a string, which
 * `code()` blanks.
 */
const liveCallOf = (
  contract: SourceFile,
  run: SourceFile | undefined,
): string | undefined => {
  const name = contract.source.match(/export const (\w+Contract)\b/)?.[1];
  if (run === undefined || name === undefined) return undefined;
  return run.source
    .match(
      new RegExp(
        `\\brunContract\\(\\s*${name}\\b[\\s\\S]*?\\n\\}\\);|\\brunContract\\(\\s*${name}\\b[^;]*;`,
      ),
    )?.[0]
    ?.replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
};

/**
 * Every port of the scripting package has a contract, run by the test
 * beside it against the in-memory adapter and against the HTTP adapter
 * over the fake API. A port is any service the package declares, however
 * it declares it; one declared outside `<module>/ports/` is refused, so
 * that none can be put where this rule would not look.
 *
 * A host port, named in `hostPorts`, has no HTTP side: its contract runs
 * in memory beside it and on its real adapter in the test the list names:
 * that test must name the adapter, and its `runContract` call must have an
 * entry under the label the list gives. What the rule does not see, and is
 * known: what stands under that label (the in-memory subject under the
 * adapter's label passes), a label left in a comment that follows code on
 * the same line, an adapter named in an expression that runs
 * nothing, and an HTTP adapter under another file name. It catches an
 * adapter's run that is deleted or commented out, not one that is faked.
 * The list is no way round the HTTP run: a port that has an HTTP adapter
 * (`<module>/adapters/http-<port>.ts`) is refused on it.
 * `others` holds the files outside the package that such a test may be.
 *
 * A third case, named in `listenerPorts` (the owner's ruling of
 * 2026-12-03): a port whose HTTP adapter speaks to a host that is not the
 * API. Its contract runs in memory and over that host's own listener, in
 * the test beside it: the `runContract` call must have an entry under
 * `"in memory"` and one under the label the list gives, the test must name
 * the helper that builds the adapter over the listener, and it must not
 * loop over the fake API's mounts. A port on that list must have an HTTP
 * adapter. What it does not see is what the host case does not see: what
 * stands under a label.
 */
const portContractRule = (
  files: ReadonlyArray<SourceFile>,
  hostPorts: ReadonlyArray<HostPort> = [],
  others: ReadonlyArray<SourceFile> = [],
  listenerPorts: ReadonlyArray<ListenerPort> = [],
): ReadonlyArray<string> =>
  files
    .filter(
      (file) =>
        file.path.startsWith(`${SCRIPTING_SRC}/`) &&
        !file.path.startsWith(`${SCRIPTING_SRC}/testing/`) &&
        !isTest(file.path) &&
        DECLARES_SERVICE.test(code(file)),
    )
    .flatMap((port) => {
      const inPorts = new RegExp(
        `^${SCRIPTING_SRC}/[^/]+/ports/[^/]+\\.ts$`,
      ).test(port.path);
      if (!inPorts) {
        return [
          `${port.path} declares a service outside <module>/ports/, where its contract would not be looked for`,
        ];
      }
      const stem = port.path.slice(0, -".ts".length);
      const contract = files.find(
        (file) => file.path === `${stem}.contract.ts`,
      );
      if (contract === undefined) return [`${port.path} has no contract`];
      const runPath = `${stem}.contract.test.ts`;
      const run = files.find((file) => file.path === runPath);
      const missing = contractRunRule(contract, [
        { path: runPath, source: run?.source },
      ]);
      if (missing.length > 0 || run === undefined) return missing;
      const inMemory = /\bmemory[A-Z]\w*\(/.test(run.source)
        ? []
        : [`${runPath} does not run the contract against an in-memory adapter`];
      const host = hostPorts.find((entry) => entry.port === port.path);
      if (host !== undefined) {
        const adapterRun = [...files, ...others].find(
          (file) => file.path === host.adapterRun,
        );
        const unrun = contractRunRule(contract, [
          { path: host.adapterRun, source: adapterRun?.source },
        ]);
        const unnamed =
          adapterRun === undefined
            ? []
            : host.names
                .filter(
                  (name) => !new RegExp(`\\b${name}\\b`).test(code(adapterRun)),
                )
                .map(
                  (name) =>
                    `${host.adapterRun} does not run the contract on ${name}`,
                );
        const live = liveCallOf(contract, adapterRun);
        const unlabelled =
          live === undefined || live.includes(JSON.stringify(host.label))
            ? []
            : [
                `${host.adapterRun} does not run the contract under ${JSON.stringify(host.label)}`,
              ];
        const stem = posix.basename(port.path, ".ts");
        const httpAdapter = `${posix.dirname(posix.dirname(port.path))}/adapters/http-${stem}.ts`;
        const dodging = files.some((file) => file.path === httpAdapter)
          ? [
              `${port.path} is listed as a host port and has an HTTP adapter, ${httpAdapter}: it owes the HTTP run`,
            ]
          : [];
        return [...inMemory, ...unrun, ...unnamed, ...unlabelled, ...dodging];
      }
      const listener = listenerPorts.find((entry) => entry.port === port.path);
      if (listener !== undefined) {
        const stem = posix.basename(port.path, ".ts");
        const httpAdapter = `${posix.dirname(posix.dirname(port.path))}/adapters/http-${stem}.ts`;
        // The list is no way round the fake API's mounts for a port that has no HTTP adapter of its own to run.
        const adapterless = files.some((file) => file.path === httpAdapter)
          ? []
          : [
              `${port.path} is listed as tested over its own listener and has no HTTP adapter, ${httpAdapter}`,
            ];
        const unnamed = listener.names
          .filter((name) => !new RegExp(`\\b${name}\\b`).test(code(run)))
          .map(
            (name) =>
              `${runPath} does not run the contract on what ${name} builds`,
          );
        const live = liveCallOf(contract, run);
        const unlabelled = [IN_MEMORY_LABEL, listener.label]
          .filter((label) => live?.includes(JSON.stringify(label)) !== true)
          .map(
            (label) =>
              `${runPath} does not run the contract under ${JSON.stringify(label)}`,
          );
        // Its runs are the two named, and no storage test loops over the fake API's mounts.
        const mounted = /\bMOUNTS\b/.test(code(run))
          ? [
              `${runPath} loops over the fake API's mounts: the port's adapter does not speak to the API`,
            ]
          : [];
        return [
          ...inMemory,
          ...adapterless,
          ...unnamed,
          ...unlabelled,
          ...mounted,
        ];
      }
      return [
        ...inMemory,
        ...(/\bscriptingOverFake\(/.test(run.source) &&
        /\bMOUNTS\b/.test(run.source)
          ? []
          : [
              `${runPath} does not run the contract against the HTTP adapter on both mounts of the fake API`,
            ]),
      ];
    });

/**
 * `Account` is the kit's one service outside `host/`: it speaks to the
 * API, so the CLI has no second implementation of it to run a contract
 * on. Its contract is in the kit beside it, and the test beside that runs
 * it twice: on the test implementation commands' tests are given
 * (`fixedAccount`), and on the live layer over a listener of the test's
 * own. The rule holds that the contract file is there, that the run file
 * hands it to `runContract`, and that the call has an entry under each of
 * the two labels, comments apart.
 *
 * **Its limit**: it is written for this one service. No rule asks a
 * contract of any other service of the kit outside `host/`: one declared
 * there tomorrow would pass unnoticed. And as for a host port, it does
 * not see what stands under a label.
 */
const ACCOUNT_CONTRACT = `${KIT_SRC}/api/account.contract.ts`;
const ACCOUNT_RUN = `${KIT_SRC}/api/account.contract.test.ts`;
const ACCOUNT_LABELS: ReadonlyArray<string> = [
  "the test implementation",
  "the live layer over a listener",
];

const accountContractRule = (
  files: ReadonlyArray<SourceFile>,
): ReadonlyArray<string> => {
  const contract = files.find((file) => file.path === ACCOUNT_CONTRACT);
  if (contract === undefined) return [`${ACCOUNT_CONTRACT} is missing`];
  const run = files.find((file) => file.path === ACCOUNT_RUN);
  const unrun = contractRunRule(contract, [
    { path: ACCOUNT_RUN, source: run?.source },
  ]);
  if (unrun.length > 0 || run === undefined) return unrun;
  const live = liveCallOf(contract, run);
  return ACCOUNT_LABELS.filter(
    (label) => live?.includes(JSON.stringify(label)) !== true,
  ).map(
    (label) =>
      `${ACCOUNT_RUN} does not run the contract under ${JSON.stringify(label)}`,
  );
};

// ---------------------------------------------------------------------------
// The legacy list
// ---------------------------------------------------------------------------

/**
 * The commands on the Effect bridge: those that import the edge or a
 * family's package, and those that import such a command file, so a command
 * that takes its family from a sibling file is on the bridge too.
 */
const bridgeCommands = (
  files: ReadonlyArray<SourceFile>,
): ReadonlyArray<SourceFile> => {
  const on = new Set(
    files
      .filter((file) =>
        scan(file).some(({ module }) => isEdge(module) || isScripting(module)),
      )
      .map((file) => file.path),
  );
  for (let grew = true; grew; ) {
    grew = false;
    for (const file of files) {
      if (on.has(file.path)) continue;
      const reaches = scan(file).some(({ module }) => {
        const target = targetOf(file, module);
        return target !== undefined && on.has(target);
      });
      if (reaches) {
        on.add(file.path);
        grew = true;
      }
    }
  }
  return files.filter((file) => on.has(file.path));
};

/** The names of `module` that belong to the old stack, among those a statement takes. */
const guardedNames = (statement: Statement): ReadonlyArray<string> => {
  const { module, names } = statement;
  if (
    module.startsWith("@/core/hostnames/") ||
    module.startsWith("@/commands/dns/") ||
    isOldScriptingHelper(module)
  ) {
    return names;
  }
  if (isOldClientPackage(module)) return names.filter(isClientFactory);
  if (module === "@/core/client-options.ts") {
    return names.filter((name) => name === "clientOptions");
  }
  return [];
};

/** The old helpers of the scripting commands. Both files are gone, `interactive.ts` since every command that picked a script moved and `api.ts` since `init` did; their names stay guarded so that they do not come back. */
const isOldScriptingHelper = (module: string): boolean =>
  module === "@/commands/scripts/api.ts" ||
  module === "@/commands/scripts/interactive.ts";

const isGuardedModule = (module: string): boolean =>
  isOldScriptingHelper(module) ||
  module.startsWith("@/core/hostnames/") ||
  module.startsWith("@/commands/dns/") ||
  isOldClientPackage(module) ||
  module === "@/core/client-options.ts";

const key = (entry: Pick<LegacyImport, "file" | "module" | "symbol">) =>
  `${entry.file} imports ${entry.symbol} from ${entry.module}`;

/** Compare what bridge commands import from the old stack with the checked-in list, both ways. */
const legacyRule = (
  files: ReadonlyArray<SourceFile>,
  list: ReadonlyArray<LegacyImport>,
): ReadonlyArray<string> => {
  const found: string[] = [];
  const listed = new Set<string>();
  for (const entry of list) {
    if (listed.has(key(entry)))
      found.push(`LEGACY_IMPORTS lists twice: ${key(entry)}`);
    listed.add(key(entry));
  }
  const seen = new Set<string>();
  for (const file of bridgeCommands(files)) {
    const relative = file.path.slice(CLI_SRC.length + 1);
    const read = statements(file);
    if (hasComputedImport(file)) {
      found.push(`${file.path}: a dynamic import with a computed specifier`);
    }
    for (const { module, dynamic } of scan(file)) {
      if (!isGuardedModule(module)) continue;
      if (dynamic) {
        found.push(
          `${file.path}: imports ${module} dynamically, so its names cannot be listed`,
        );
      } else if (!read.some((statement) => statement.module === module)) {
        found.push(
          `${file.path}: imports ${module} in a form whose names cannot be read`,
        );
      }
    }
    for (const statement of read) {
      if (statement.everything && isGuardedModule(statement.module)) {
        found.push(
          `${file.path}: imports everything from ${statement.module}; name what is used so it can be listed`,
        );
      }
      for (const symbol of guardedNames(statement)) {
        const entry = { file: relative, module: statement.module, symbol };
        seen.add(key(entry));
        if (!listed.has(key(entry))) {
          found.push(
            `${key(entry)}, which is on the old stack and not in LEGACY_IMPORTS`,
          );
        } else if (!statement.marked) {
          found.push(
            `${key(entry)} without a // TODO(effect-migration): comment on the line above`,
          );
        }
      }
    }
  }
  for (const entry of list) {
    if (!seen.has(key(entry))) {
      found.push(
        `LEGACY_IMPORTS lists an import that is gone, remove the entry: ${key(entry)}`,
      );
    }
  }
  return found;
};

// ---------------------------------------------------------------------------
// The process guard
// ---------------------------------------------------------------------------

/**
 * In the scripting commands and the scripting package, a process is
 * started through the kit's `ProcessRunner` and a browser opened through
 * the `Browser` service, whose live implementations give the child none of
 * the credentials. So no file there starts one itself, in the spellings the
 * planted offenders below list. Test files and contract files are not read.
 *
 * What it does not see, and is known: a module that starts processes and
 * is not one of the CLI's own files (`SPAWNING_MODULES` is a list by
 * name; a test below holds it to every file of the CLI outside this family
 * that calls `Bun.spawn`, so a new one fails until it is listed, but a
 * package from the registry that spawns is not seen); and whatever reaches `Bun` or `process` through `any`. A command on the
 * bridge that imports the old stack is caught by `legacyRule` first.
 */
const SPAWNING_MODULES: ReadonlyArray<string> = [
  "@/core/package-manager.ts",
  "@/core/git.ts",
  "@/core/docker.ts",
  "@/commands/apps/docker.ts",
  "@/commands/sandbox/ssh-exec.ts",
  "@/commands/sites/build.ts",
  "@/commands/sandbox/ssh.ts",
  "@/commands/sandbox/exec.ts",
  "@/commands/sites/ci/scaffold.ts",
  "@/commands/dns/scripts/init.ts",
  "@bunny.net/sandbox",
];

const PROCESS_BUILTINS: ReadonlyArray<string> = [
  "child_process",
  "node:child_process",
  "cluster",
  "node:cluster",
];

/** Files excepted from the rule: none since `scripts docs` moved. The tree test fails an entry that does not offend. */
const PROCESS_EXCEPTIONS: ReadonlyMap<string, string> = new Map();

const processRule = (file: SourceFile): ReadonlyArray<string> => {
  if (isTest(file.path)) return [];
  const found: string[] = [];
  const source = code(file);
  if (/\bBun\s*(?:\?\.|\.)\s*(?:spawn|spawnSync|\$)/.test(source)) {
    found.push(`${file.path}: starts a process with Bun`);
  }
  if (/\bBun\s*(?:\?\.)?\s*\[/.test(source)) {
    found.push(`${file.path}: indexes Bun, which can name spawn`);
  }
  // `const { spawn } = Bun`, `const b = Bun`, `(Bun)`, `f(Bun)`: Bun handed on as a value, not used by a member.
  if (/\bBun\b(?!\s*(?:\?\.|\.|\[))/.test(source)) {
    found.push(`${file.path}: takes Bun as a value, which can be destructured`);
  }
  if (/\bglobalThis\s*(?:\?\.|\.)\s*Bun\b|\bglobalThis\s*\[/.test(source)) {
    found.push(`${file.path}: reaches Bun through globalThis`);
  }
  if (/\bBun\s*(?:\?\.|\.)\s*openInEditor\b/.test(source)) {
    found.push(`${file.path}: starts an editor with Bun.openInEditor`);
  }
  // The routes to a built-in module, or to another program, that are not an import.
  if (/\bgetBuiltinModule\b/.test(source)) {
    found.push(`${file.path}: loads a built-in module with getBuiltinModule`);
  }
  if (/\bcreateRequire\b/.test(source)) {
    found.push(`${file.path}: makes a require with createRequire`);
  }
  if (/\bimport\s*\.\s*meta\s*\.\s*require\b/.test(source)) {
    found.push(`${file.path}: loads a module with import.meta.require`);
  }
  if (/\bexecve\b/.test(source)) {
    found.push(`${file.path}: replaces the process with execve`);
  }
  for (const { module } of scan(file)) {
    if (PROCESS_BUILTINS.includes(module)) {
      found.push(`${file.path}: imports ${module}`);
    }
    if (SPAWNING_MODULES.includes(spelled(file, module))) {
      found.push(
        `${file.path}: imports ${spelled(file, module)}, which starts processes itself`,
      );
    }
  }
  const taken = (module: string): ReadonlyArray<string> => [
    ...statements(file)
      .filter((statement) => statement.module === module)
      .flatMap((statement) => (statement.everything ? ["*"] : statement.names)),
    // A dynamic import or a `require` takes everything.
    ...scan(file)
      .filter((found) => spelled(file, found.module) === module)
      .filter(
        (found) =>
          found.dynamic ||
          !statements(file).some((statement) => statement.module === module),
      )
      .map(() => "*"),
  ];
  if (
    taken("bun").some((name) =>
      ["spawn", "spawnSync", "$", "*", "default"].includes(name),
    )
  ) {
    found.push(`${file.path}: imports a way to start a process from "bun"`);
  }
  if (
    taken("@/core/ui.ts").some((name) => name === "openBrowser" || name === "*")
  ) {
    found.push(
      `${file.path}: imports openBrowser from @/core/ui.ts, which gives the browser the credentials`,
    );
  }
  return found;
};

/** The files the process guard reads. The storage client is among them: it holds a storage zone's password. */
const processGuarded = (): ReadonlyArray<SourceFile> => [
  ...filesUnder(`${CLI_SRC}/commands/scripts`),
  ...filesUnder(SCRIPTING_SRC),
  ...filesUnder(STORAGE_CLIENT_SRC),
];

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

const filesUnder = (directory: string): ReadonlyArray<SourceFile> => {
  const root = join(REPO, directory);
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.includes("node_modules"))
    .map((name) => ({
      path: posix.join(directory, name.split("\\").join("/")),
      source: readFileSync(join(root, name), "utf8"),
    }));
};

const commandFiles = (): ReadonlyArray<SourceFile> =>
  filesUnder(`${CLI_SRC}/commands`).filter(
    (file) => !file.path.endsWith(".test.ts"),
  );

/** Every `.ts` file of every package of the workspace, whatever directory it is in (`src`, `test`, `scripts`, `bin`, `examples`), and the repository's own scripts. What a build left under `dist` is not the workspace's own writing. */
const workspaceFiles = (): ReadonlyArray<SourceFile> => [
  ...filesUnder("packages").filter(
    (file) => !/\/dist\//.test(file.path) && !file.path.endsWith(".d.ts"),
  ),
  ...filesUnder("scripts"),
];

describe("the tree", () => {
  test("commands import no generated client, no transport and not the kit's api entry", () => {
    const files = commandFiles();
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap(commandRule)).toEqual([]);
  });

  test("the kit uses no Bun outside testing, and imports neither scripting, the CLI nor prompts", () => {
    const files = filesUnder(KIT_SRC);
    expect(files.length).toBeGreaterThan(10);
    expect(files.flatMap(kitRule)).toEqual([]);
  });

  test("the scripting package is headless and its layers point inward", () => {
    const files = filesUnder(SCRIPTING_SRC);
    expect(files.length).toBeGreaterThan(20);
    expect(files.flatMap(scriptingRule)).toEqual([]);
  });

  test("neither the kit nor the scripting package imports Zod or the configuration package, tests included", () => {
    const files = [...filesUnder(KIT_SRC), ...filesUnder(SCRIPTING_SRC)];
    expect(files.length).toBeGreaterThan(30);
    expect(files.flatMap(schemaLibraryRule)).toEqual([]);
  });

  test("the storage client imports nothing of the workspace, uses no Bun outside tests, and every test of it goes through the loopback guard", () => {
    const files = filesUnder(STORAGE_CLIENT_SRC);
    expect(files.length).toBeGreaterThan(6);
    expect(files.flatMap(storageClientRule)).toEqual([]);
  });

  test("the storage client reveals a redacted value in one file, once: where the zone's password goes into its header", () => {
    const files = filesUnder(STORAGE_CLIENT_SRC);
    expect(files.flatMap(revealRule)).toEqual([
      `${STORAGE_CLIENT_SRC}/client.ts: reveals a redacted value`,
    ]);
    expect(
      revealsIn(
        files.find(
          (file) => file.path === `${STORAGE_CLIENT_SRC}/client.ts`,
        ) ?? {
          path: "",
          source: "",
        },
      ),
    ).toBe(1);
  });

  test("each host service's contract is run in memory by the kit and against the live implementation by the CLI", () => {
    const contracts = filesUnder(`${KIT_SRC}/host`).filter((file) =>
      file.path.endsWith(".contract.ts"),
    );
    expect(contracts.length).toBeGreaterThan(3);
    const read = (path: string) => {
      const absolute = join(REPO, path);
      return {
        path,
        source: existsSync(absolute)
          ? readFileSync(absolute, "utf8")
          : undefined,
      };
    };
    expect(
      contracts.flatMap((contract) => {
        const name = posix.basename(contract.path, ".ts");
        return contractRunRule(contract, [
          read(`${KIT_SRC}/host/${name}.test.ts`),
          read(`${EDGE}/host/${name}.test.ts`),
        ]);
      }),
    ).toEqual([]);
  });

  test("the kit's Account has a contract, run by the test beside it on the test implementation and on the live layer over a listener", () => {
    const files = filesUnder(`${KIT_SRC}/api`);
    expect(files.length).toBeGreaterThan(10);
    expect(accountContractRule(files)).toEqual([]);
  });

  test("each port of the scripting package has a contract, run in memory and over HTTP by the test beside it", () => {
    const files = filesUnder(SCRIPTING_SRC);
    const ports = files.filter(
      (file) => /\/ports\/[^/]+\.ts$/.test(file.path) && !isTest(file.path),
    );
    expect(ports.length).toBeGreaterThan(1);
    expect(
      portContractRule(
        files,
        HOST_PORTS,
        filesUnder(`${CLI_SRC}/commands/scripts`),
        LISTENER_PORTS,
      ),
    ).toEqual([]);
    // Every host port named is a port that exists: a stale entry would exempt nothing and say nothing.
    expect(
      [...HOST_PORTS, ...LISTENER_PORTS].filter(
        (entry) => !files.some((file) => file.path === entry.port),
      ),
    ).toEqual([]);
    // No port is on both lists: each has one way its contract meets its adapter.
    expect(
      LISTENER_PORTS.filter((entry) =>
        HOST_PORTS.some((host) => host.port === entry.port),
      ),
    ).toEqual([]);
  });

  test("createIn and creatableIn are called in project-file.ts alone, which exists and calls both", () => {
    const files = [
      ...filesUnder(SCRIPTING_SRC),
      ...filesUnder(`${CLI_SRC}/commands/scripts`),
    ];
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap(createInRule)).toEqual([]);
    // The allowance names a file that is there and still makes the calls it allows: renamed or emptied, it has to go.
    const allowed = files.find((file) => file.path === PROJECT_FILE);
    expect(allowed).toBeDefined();
    const text = allowed === undefined ? "" : code(allowed);
    expect(/\.\s*createIn\s*\(/.test(text)).toBe(true);
    expect(/\.\s*creatableIn\s*\(/.test(text)).toBe(true);
  });

  test("the storage client is imported by the storage adapter, its test and the loopback helper, and by no other file of the workspace", () => {
    const files = workspaceFiles();
    expect(files.length).toBeGreaterThan(500);
    expect(files.flatMap(storageClientImporterRule)).toEqual([]);
    // An exception that names no file, or a file that no longer imports the client, has to go.
    expect(
      STORAGE_CLIENT_IMPORTERS.filter(
        (path) =>
          !files.some(
            (file) =>
              file.path === path &&
              specifiersIn(file).some((module) =>
                isStorageClient(file, module),
              ),
          ),
      ),
    ).toEqual([]);
  });

  test("a test of the storage context that builds the HTTP adapter, the layer or a client goes through the loopback helper, and none builds a transport of its own", () => {
    // Tests and contracts alike: a contract file is run by a test and can build a transport as well as one.
    const tests = filesUnder(`${SCRIPTING_SRC}/storage`).filter((file) =>
      isTest(file.path),
    );
    expect(tests.length).toBeGreaterThan(10);
    expect(
      tests.filter((file) => file.path.endsWith(".contract.ts")).length,
    ).toBe(4);
    expect(tests.flatMap(storageTestRule)).toEqual([]);
    // The helper is there, and is what builds the guarded transport.
    const helper = filesUnder(`${SCRIPTING_SRC}/testing`).find(
      (file) => file.path === SCRIPTING_STORAGE_HELPER,
    );
    expect(code(helper ?? { path: "", source: "" })).toMatch(
      /\bisLoopback\s*\(/,
    );
  });

  test("bunfig.toml holds the release age and excludes exactly the three client packages the owner named", () => {
    // The scope check lets this file change with scripting work, so what it may say is held here (reviewer/security.md).
    const config = Bun.TOML.parse(
      readFileSync(join(REPO, "bunfig.toml"), "utf8"),
    ) as { install?: Record<string, unknown> };
    expect(config.install).toEqual({
      minimumReleaseAge: 259200,
      minimumReleaseAgeExcludes: [
        "@bunny.net/api-client-effect-runtime",
        "@bunny.net/api-client-effect-core",
        "@bunny.net/api-client-effect-compute",
      ],
    });
  });

  test("core/effect imports no scripting, no command file, no client factory and no clientOptions", () => {
    const files = filesUnder(EDGE);
    expect(files.length).toBeGreaterThan(10);
    expect(files.flatMap(edgeRule)).toEqual([]);
  });

  test("nothing in the kit or in core/effect reveals a redacted value", () => {
    expect(
      [...filesUnder(KIT_SRC), ...filesUnder(EDGE)].flatMap(revealRule),
    ).toEqual([]);
  });

  test("a redacted value is revealed in two files: the adapter that sends a script secret, and the seam that hands the account key to the old client", () => {
    expect(
      [
        ...filesUnder(SCRIPTING_SRC),
        ...filesUnder(`${CLI_SRC}/commands/scripts`),
      ].flatMap(revealRule),
    ).toEqual([
      `${SCRIPTING_SRC}/environment/adapters/http-environment-repository.ts: reveals a redacted value`,
      `${CLI_SRC}/commands/scripts/hostnames/index.ts: reveals a redacted value`,
    ]);
  });

  test("the seam reveals once, and the legacy list names it as the one file that takes a client factory", () => {
    const seam = `${CLI_SRC}/commands/scripts/hostnames/index.ts`;
    const source = filesUnder(`${CLI_SRC}/commands/scripts`).find(
      (file) => file.path === seam,
    );
    expect(revealsIn(source ?? { path: seam, source: "" })).toBe(1);
    expect(
      LEGACY_IMPORTS.filter((entry) =>
        /^create\w+Client$/.test(entry.symbol),
      ).map((entry) => entry.file),
    ).toEqual(["commands/scripts/hostnames/index.ts"]);
  });

  test("bridge commands import from the old stack exactly what LEGACY_IMPORTS lists", () => {
    expect(legacyRule(commandFiles(), LEGACY_IMPORTS)).toEqual([]);
  });

  test("nothing in the scripting commands or the scripting package starts a process or opens a browser itself in a spelling the guard knows", () => {
    const files = processGuarded().filter((file) => !isTest(file.path));
    expect(files.length).toBeGreaterThan(80);
    expect(
      files
        .filter((file) => !PROCESS_EXCEPTIONS.has(file.path))
        .flatMap(processRule),
    ).toEqual([]);
    // An exception that no longer offends, or names no file, has to go: the list only shrinks.
    for (const path of PROCESS_EXCEPTIONS.keys()) {
      const file = files.find((candidate) => candidate.path === path);
      expect([
        path,
        file === undefined ? 0 : processRule(file).length > 0,
      ]).toEqual([path, true]);
    }
  });
});

// ---------------------------------------------------------------------------
// Planted offenders: each rule shown red, beside the same file without the offence
// ---------------------------------------------------------------------------

const planted = (path: string, source: string): SourceFile => ({
  path,
  source,
});

describe("createInRule", () => {
  const call =
    "export const made = (config, directory) => config.createIn(directory, text);";
  test("a createIn call in a use case of the scripting package is refused", () => {
    expect(
      createInRule(
        planted(`${SCRIPTING_SRC}/project/usecases/record-here.ts`, call),
      ),
    ).toEqual([
      `${SCRIPTING_SRC}/project/usecases/record-here.ts: calls createIn or creatableIn; only ${PROJECT_FILE} may, for init's project`,
    ]);
    expect(
      createInRule(
        planted(
          `${SCRIPTING_SRC}/project/usecases/record-here.ts`,
          "export const asked = (config, d) => config . creatableIn (d);",
        ),
      ),
    ).toHaveLength(1);
  });

  test("a createIn call in a command under commands/scripts/ is refused", () => {
    expect(
      createInRule(planted(`${CLI_SRC}/commands/scripts/link.ts`, call)),
    ).toEqual([
      `${CLI_SRC}/commands/scripts/link.ts: calls createIn or creatableIn; only ${PROJECT_FILE} may, for init's project`,
    ]);
  });

  test("the same call in project-file.ts, in a test, in a comment, or outside the two trees passes; createHere passes anywhere", () => {
    expect(createInRule(planted(PROJECT_FILE, call))).toEqual([]);
    expect(
      createInRule(
        planted(`${SCRIPTING_SRC}/project/usecases/record-here.test.ts`, call),
      ),
    ).toEqual([]);
    expect(
      createInRule(
        planted(
          `${SCRIPTING_SRC}/project/usecases/record-here.ts`,
          "// config.createIn(directory) is init's\nexport const x = 1;",
        ),
      ),
    ).toEqual([]);
    expect(
      createInRule(planted(`${CLI_SRC}/commands/apps/init.ts`, call)),
    ).toEqual([]);
    expect(
      createInRule(
        planted(
          `${SCRIPTING_SRC}/project/usecases/record-here.ts`,
          "export const made = (config, text) => config.createHere(text);",
        ),
      ),
    ).toEqual([]);
  });
});

describe("commandRule", () => {
  const command = (source: string) =>
    planted(`${CLI_SRC}/commands/things/list.ts`, source);

  test.each([
    "@bunny.net/scripting/testing",
    "@bunny.net/effect-kit/testing",
  ])("fails a command that imports %s, which would put fixtures in the binary", (module) => {
    expect(
      commandRule(
        command(`import { fake } from "${module}";\nexport const x = fake;`),
      ).join("\n"),
    ).toContain("a package's test entry");
  });

  test("fails a command that takes a type from the kit's api entry, and one that takes a value", () => {
    expect(
      commandRule(
        command(
          `import type { NotLoggedIn } from "@bunny.net/effect-kit/api";\nexport type X = NotLoggedIn;`,
        ),
      ),
    ).toEqual([
      `${CLI_SRC}/commands/things/list.ts: a command imports a type from @bunny.net/effect-kit/api`,
    ]);
    expect(
      commandRule(
        command(
          `import { NotLoggedIn } from "@bunny.net/effect-kit/api";\nexport const x = NotLoggedIn;`,
        ),
      ),
    ).toEqual([
      `${CLI_SRC}/commands/things/list.ts: a command imports @bunny.net/effect-kit/api`,
    ]);
  });

  test("passes a command that goes through its family and the edge", () => {
    expect(
      commandRule(
        command(
          `import { things } from "@bunny.net/things";\nimport { Output } from "@/core/effect/output.ts";\nimport type { HttpClient } from "@effect/platform";\nexport const x = [things, Output];`,
        ),
      ),
    ).toEqual([]);
  });

  test.each([
    [
      `import { BunnyCompute } from "@bunny.net/api-client-effect-compute";`,
      "generated client @bunny.net/api-client-effect-compute",
    ],
    [
      `import {\n  BunnyCredentials,\n} from "@bunny.net/api-client-effect-runtime";`,
      "generated client @bunny.net/api-client-effect-runtime",
    ],
    [
      `import { HttpClient } from "@effect/platform";`,
      "imports @effect/platform",
    ],
    [
      `import * as Fetch from "@effect/platform/FetchHttpClient";`,
      "imports @effect/platform/FetchHttpClient",
    ],
    [
      `import { apiClient } from "@bunny.net/effect-kit/api";`,
      "imports @bunny.net/effect-kit/api",
    ],
    [
      `export const load = () => import("@bunny.net/effect-kit/api");`,
      "imports @bunny.net/effect-kit/api",
    ],
    [
      `export { bunnyHttpClient } from "@bunny.net/effect-kit/api";`,
      "imports @bunny.net/effect-kit/api",
    ],
    [
      `import { apiClient } from "../../../../effect-kit/src/api/index.ts";`,
      "imports @bunny.net/effect-kit/api",
    ],
    [
      `import { toApiFailure } from "../../../../effect-kit/src/api/mapper.ts";`,
      "imports @bunny.net/effect-kit/api",
    ],
  ])("fails %s", (source, expected) => {
    const found = commandRule(command(`${source}\nexport const used = 1;`));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(expected);
  });
});

describe("processRule", () => {
  const command = (source: string) =>
    planted(`${CLI_SRC}/commands/scripts/thing.ts`, source);

  test("passes a file that starts nothing: Bun used for a file, the runner and the browser service, and prose that names spawn", () => {
    expect(
      processRule(
        command(
          `// Never Bun.spawn here, nor child_process.\nimport { ProcessRunner } from "@bunny.net/effect-kit";\nimport { Browser } from "@/core/effect/browser.ts";\nimport { confirm } from "@/core/ui.ts";\nimport type { Subprocess } from "bun";\nexport const x = [ProcessRunner, Browser, confirm, Bun.file("a"), Bun.version];`,
        ),
      ),
    ).toEqual([]);
  });

  test("does not read a test file", () => {
    expect(
      processRule(
        planted(
          `${CLI_SRC}/commands/scripts/thing.test.ts`,
          `export const run = () => Bun.spawn(["x"]);`,
        ),
      ),
    ).toEqual([]);
  });

  test.each([
    [`export const run = () => Bun.spawn(["x"]);`, "starts a process with Bun"],
    [
      `export const run = () => Bun.spawnSync(["x"]);`,
      "starts a process with Bun",
    ],
    ["export const run = () => Bun.$`ls`;", "starts a process with Bun"],
    [
      `export const run = () => Bun?.spawn(["x"]);`,
      "starts a process with Bun",
    ],
    [`export const run = () => Bun["spawn"](["x"]);`, "indexes Bun"],
    [
      `const { spawn } = Bun;\nexport const run = () => spawn(["x"]);`,
      "takes Bun as a value",
    ],
    [
      `const runtime = Bun;\nexport const run = () => runtime.spawn(["x"]);`,
      "takes Bun as a value",
    ],
    [
      `export const run = () => globalThis.Bun.spawn(["x"]);`,
      "through globalThis",
    ],
    [
      `export const run = () => globalThis["Bun"].spawn(["x"]);`,
      "through globalThis",
    ],
    [`import { spawn } from "bun";\nexport const run = spawn;`, 'from "bun"'],
    [`import { $ } from "bun";\nexport const run = $;`, 'from "bun"'],
    [`import * as bun from "bun";\nexport const run = bun;`, 'from "bun"'],
    [
      `export const run = async () => (await import("bun")).spawn(["x"]);`,
      'from "bun"',
    ],
    [
      `import { spawn } from "child_process";\nexport const run = spawn;`,
      "imports child_process",
    ],
    [
      `import { execFile } from "node:child_process";\nexport const run = execFile;`,
      "imports node:child_process",
    ],
    [
      `const { fork } = require("node:child_process");\nexport const run = fork;`,
      "imports node:child_process",
    ],
    [
      `import cluster from "cluster";\nexport const run = cluster;`,
      "imports cluster",
    ],
    [
      `import cluster from "node:cluster";\nexport const run = cluster;`,
      "imports node:cluster",
    ],
    [
      `import { detectPackageManager } from "@/core/package-manager.ts";\nexport const run = detectPackageManager;`,
      "@/core/package-manager.ts",
    ],
    [
      `import { gitInit } from "../../core/git.ts";\nexport const run = gitInit;`,
      "@/core/git.ts",
    ],
    [
      `import { docker } from "@/core/docker.ts";\nexport const run = docker;`,
      "@/core/docker.ts",
    ],
    [
      `import { confirm, openBrowser } from "@/core/ui.ts";\nexport const run = [confirm, openBrowser];`,
      "openBrowser",
    ],
    [
      `import * as ui from "@/core/ui.ts";\nexport const run = ui;`,
      "openBrowser",
    ],
    [
      `export const run = async () => (await import("@/core/ui.ts")).openBrowser("x");`,
      "openBrowser",
    ],
  ])("fails %p", (source, reason) => {
    const found = processRule(command(source));
    expect(found.join("\n")).toContain(reason);
  });

  test.each([
    [
      `import { gitInit } from "@/core/git";\nexport const run = gitInit;`,
      "@/core/git.ts",
    ],
    [
      `import { detectPackageManager } from "@/core/package-manager.js";\nexport const run = detectPackageManager;`,
      "@/core/package-manager.ts",
    ],
    [
      `import { gitInit } from "../../core/git";\nexport const run = gitInit;`,
      "@/core/git.ts",
    ],
    [
      `import { openBrowser } from "@/core/ui";\nexport const run = openBrowser;`,
      "openBrowser",
    ],
    [
      `import { openBrowser } from "@/core/ui.js";\nexport const run = openBrowser;`,
      "openBrowser",
    ],
    [
      `import { build } from "@/commands/sites/build.ts";\nexport const run = build;`,
      "@/commands/sites/build.ts",
    ],
    [
      `import { exec } from "@/commands/sandbox/ssh-exec";\nexport const run = exec;`,
      "@/commands/sandbox/ssh-exec.ts",
    ],
    [
      `import { docker } from "@/commands/apps/docker.ts";\nexport const run = docker;`,
      "@/commands/apps/docker.ts",
    ],
    [
      `import { Sandbox } from "@bunny.net/sandbox";\nexport const run = Sandbox;`,
      "@bunny.net/sandbox",
    ],
    [`export const run = () => Bun.openInEditor("a.ts");`, "openInEditor"],
    [
      `export const run = () => process.getBuiltinModule("node:child_process").spawn("x");`,
      "getBuiltinModule",
    ],
    [
      `import { createRequire } from "node:module";\nexport const run = () => createRequire(import.meta.url)("child_process");`,
      "createRequire",
    ],
    [`export const run = () => process.execve("/bin/sh", ["sh"]);`, "execve"],
  ])("fails %p, a spelling without its extension or a route that is no import", (source, reason) => {
    expect(processRule(command(source)).join("\n")).toContain(reason);
  });

  test.each([
    [
      `import { openBrowser } from "@/core/../core/ui.ts";\nexport const run = openBrowser;`,
      "openBrowser",
    ],
    [
      `import { openBrowser } from "@/core//ui.ts";\nexport const run = openBrowser;`,
      "openBrowser",
    ],
    [
      `import { openBrowser } from "@/./core/ui";\nexport const run = openBrowser;`,
      "openBrowser",
    ],
    [
      `import { gitInit } from "@/commands/../core/git.ts";\nexport const run = gitInit;`,
      "@/core/git.ts",
    ],
    [
      `import { openBrowser } from "@bunny.net/cli/src/core/ui.ts";\nexport const run = openBrowser;`,
      "openBrowser",
    ],
    [
      `import { gitInit } from "@bunny.net/cli/src/core/git";\nexport const run = gitInit;`,
      "@/core/git.ts",
    ],
    [
      `import { Sandbox } from "../../../../sandbox/src/index.ts";\nexport const run = Sandbox;`,
      "@bunny.net/sandbox",
    ],
    [
      `export const run = () => import.meta.require("node:child_process").spawn("x");`,
      "import.meta.require",
    ],
    [
      `import { ssh } from "@/commands/sandbox/ssh.ts";\nexport const run = ssh;`,
      "@/commands/sandbox/ssh.ts",
    ],
    [
      `import { exec } from "@/commands/sandbox/exec.ts";\nexport const run = exec;`,
      "@/commands/sandbox/exec.ts",
    ],
    [
      `import { scaffold } from "@/commands/sites/ci/scaffold.ts";\nexport const run = scaffold;`,
      "@/commands/sites/ci/scaffold.ts",
    ],
    [
      `import { init } from "@/commands/dns/scripts/init.ts";\nexport const run = init;`,
      "@/commands/dns/scripts/init.ts",
    ],
  ])("fails %p, a path that is not normalised, the CLI by its package name, or a module added to the list", (source, reason) => {
    expect(processRule(command(source)).join("\n")).toContain(reason);
  });

  test("the list of spawning modules names every file outside this family that calls Bun.spawn today", () => {
    const spawning = filesUnder(CLI_SRC)
      .filter((file) => !isTest(file.path))
      .filter((file) => !file.path.startsWith(`${CLI_SRC}/commands/scripts/`))
      .filter((file) => !file.path.startsWith(`${CLI_SRC}/core/effect/`))
      .filter((file) => /\bBun\s*\.\s*(?:spawn|spawnSync|\$)/.test(code(file)))
      .map((file) => `@/${file.path.slice(CLI_SRC.length + 1)}`);
    expect(spawning.length).toBeGreaterThan(5);
    expect(
      spawning.filter((module) => !SPAWNING_MODULES.includes(module)),
      // `core/ui.ts` starts the browser, and is refused by the one export that does it, not as a whole: its prompts are what every command asks with.
    ).toEqual(["@/core/ui.ts"]);
  });

  test("reads the scripting package as it reads the commands", () => {
    expect(
      processRule(
        planted(
          `${SCRIPTING_SRC}/project/adapters/git.ts`,
          `export const run = () => Bun.spawn(["git"]);`,
        ),
      ).length,
    ).toBe(1);
  });
});

describe("kitRule", () => {
  const host = (source: string) => planted(`${KIT_SRC}/host/thing.ts`, source);

  test("passes a kit file on effect, the platform and its own files, with Bun named only in prose", () => {
    expect(
      kitRule(
        host(
          `// Never Bun.spawn here.\nimport { Effect } from "effect";\nimport { other } from "../api/other.ts";\nexport const x = [Effect, other];`,
        ),
      ),
    ).toEqual([]);
  });

  test("passes a dynamic import whose specifier is written out", () => {
    expect(
      kitRule(
        host(
          'export const a = () => import("./a.ts");\nexport const b = () => import(`./b.ts`);',
        ),
      ),
    ).toEqual([]);
  });

  test("passes Bun in the testing entry and in a test", () => {
    expect(
      kitRule(
        planted(`${KIT_SRC}/testing/serve.ts`, `export const s = Bun.serve;`),
      ),
    ).toEqual([]);
    expect(
      kitRule(
        planted(`${KIT_SRC}/host/thing.test.ts`, `export const s = Bun.file;`),
      ),
    ).toEqual([]);
  });

  test.each([
    [`export const run = () => Bun.spawn(["x"]);`, "uses Bun outside testing/"],
    [
      `export const read = (p: string) => globalThis.Bun.file(p);`,
      "uses Bun outside testing/",
    ],
    [
      `import { model } from "@bunny.net/scripting";\nexport const m = model;`,
      "imports @bunny.net/scripting",
    ],
    [
      `import { model } from "@bunny.net/scripting/pullzone";\nexport const m = model;`,
      "imports @bunny.net/scripting/pullzone",
    ],
    [
      `import { logger } from "@/core/logger.ts";\nexport const l = logger;`,
      "imports @/core/logger.ts, outside the kit",
    ],
    [
      `import { logger } from "../../../cli/src/core/logger.ts";\nexport const l = logger;`,
      "outside the kit",
    ],
    [
      `import prompts from "prompts";\nexport const p = prompts;`,
      "imports the prompts library",
    ],
    [
      `export const load = (name: string) => import("./" + name);`,
      "computed specifier",
    ],
    [
      [
        "export const load = (name: string) => import(`./$",
        "{name}.ts`);",
      ].join(""),
      "computed specifier",
    ],
    [
      `export const load = (name: string) => require(name);`,
      "computed specifier",
    ],
  ])("fails %s", (source, expected) => {
    expect(kitRule(host(source)).join("\n")).toContain(expected);
  });
});

describe("storageClientRule", () => {
  const clean = `import { HttpClient } from "@effect/platform";\nimport { Effect } from "effect";\nimport { baseOf } from "./regions.ts";\nexport const x = [HttpClient, Effect, baseOf];`;

  test("a file that imports Effect, the platform and its own files passes", () => {
    expect(
      storageClientRule(planted(`${STORAGE_CLIENT_SRC}/client.ts`, clean)),
    ).toEqual([]);
    expect(
      storageClientRule(
        planted(
          `${STORAGE_CLIENT_SRC}/client.test.ts`,
          `import { test } from "bun:test";\nimport { make } from "./index.ts";\nimport { guardedHttp } from "./testing/guarded.ts";\ntest("x", () => { make({} as never); void guardedHttp; });`,
        ),
      ),
    ).toEqual([]);
  });

  test.each([
    [
      "the kit",
      `import { settledOnce } from "@bunny.net/effect-kit/api";\nexport const x = settledOnce;`,
      "imports @bunny.net/effect-kit/api",
    ],
    [
      "the scripting package",
      `import type { ScriptId } from "@bunny.net/scripting";\nexport type X = ScriptId;`,
      "imports @bunny.net/scripting",
    ],
    [
      "a file of another package, by a relative path",
      `import { x } from "../../scripting/src/index.ts";\nexport const y = x;`,
      "outside the package",
    ],
    ["Zod", `import { z } from "zod";\nexport const x = z;`, "imports zod"],
    [
      "the storage SDK",
      `import * as sdk from "@bunny.net/storage-sdk";\nexport const x = sdk;`,
      "imports @bunny.net/storage-sdk",
    ],
    [
      "a node builtin",
      `import { readFileSync } from "node:fs";\nexport const x = readFileSync;`,
      "imports node:fs",
    ],
    [
      "the test runner outside a test",
      `import { test } from "bun:test";\nexport const x = test;`,
      "imports bun:test",
    ],
    [
      "Bun",
      `export const x = () => Bun.serve({ fetch: () => new Response() });`,
      "uses Bun outside a test",
    ],
    [
      "a computed import",
      `export const x = (name: string) => import(name);`,
      "computed specifier",
    ],
  ])("a source file that reaches %s is refused", (_what, source, said) => {
    const found = storageClientRule(
      planted(`${STORAGE_CLIENT_SRC}/planted.ts`, source),
    );
    expect(found.length).toBeGreaterThan(0);
    expect(found.join("\n")).toContain(said);
  });

  test("a test that builds a client without the guard, or a transport of its own, is refused; the guard's own test is not asked", () => {
    const unguarded = `import { test } from "bun:test";\nimport { make } from "./index.ts";\ntest("x", () => { make({} as never); });`;
    expect(
      storageClientRule(
        planted(`${STORAGE_CLIENT_SRC}/planted.test.ts`, unguarded),
      ),
    ).toEqual([
      `${STORAGE_CLIENT_SRC}/planted.test.ts: a test builds a storage client without the loopback guard`,
    ]);
    const own = `import { test } from "bun:test";\nimport { FetchHttpClient } from "@effect/platform";\nimport { guardedHttp } from "./testing/guarded.ts";\ntest("x", () => { void FetchHttpClient; void guardedHttp; });`;
    expect(
      storageClientRule(planted(`${STORAGE_CLIENT_SRC}/planted.test.ts`, own)),
    ).toEqual([
      `${STORAGE_CLIENT_SRC}/planted.test.ts: a test builds a transport of its own`,
    ]);
  });
});

describe("schemaLibraryRule", () => {
  const homes = [
    ["the kit", `${KIT_SRC}/host/thing.ts`],
    ["the scripting package", `${SCRIPTING_SRC}/project/adapters/thing.ts`],
    [
      "a test of the scripting package",
      `${SCRIPTING_SRC}/project/domain/thing.test.ts`,
    ],
  ] as const;

  test.each(
    homes,
  )("passes a file of %s on effect, with Zod named only in prose", (_name, path) => {
    expect(
      schemaLibraryRule(
        planted(
          path,
          `// Not zod: Schema.\nimport { Schema } from "effect";\nimport { zodiac } from "./zodiac.ts";\nexport const x = [Schema, zodiac];`,
        ),
      ),
    ).toEqual([]);
  });

  test.each(
    homes,
  )("fails a file of %s that takes a value from Zod or from the configuration package", (_name, path) => {
    expect(
      schemaLibraryRule(
        planted(
          path,
          `import { z } from "zod";\nimport { decodeScriptsConfig } from "@bunny.net/config";\nexport const x = [z, decodeScriptsConfig];`,
        ),
      ).length,
    ).toBe(2);
  });

  test.each(
    homes,
  )("fails a file of %s that takes only a type", (_name, path) => {
    expect(
      schemaLibraryRule(
        planted(
          path,
          `import type { ZodType } from "zod/v4";\nimport type { ScriptsConfig } from "@bunny.net/config";\nexport type X = [ZodType, ScriptsConfig];`,
        ),
      ).length,
    ).toBe(2);
  });

  test("fails a re-export, a dynamic import and an import for effect", () => {
    const path = `${KIT_SRC}/host/thing.ts`;
    for (const source of [
      `export { z } from "zod";`,
      `export const load = () => import("zod");`,
      `import "zod";`,
    ]) {
      expect(schemaLibraryRule(planted(path, source)).length).toBe(1);
    }
  });
});

describe("portContractRule, the pull-zone context's port for a zone's origin and rules", () => {
  const zonesPort = `${SCRIPTING_SRC}/pullzone/ports/pull-zones.ts`;
  const zonesRun = `${SCRIPTING_SRC}/pullzone/ports/pull-zones.contract.test.ts`;

  test("PullZones is on neither list: its adapter speaks to the account's API, so it owes the run on both mounts of the fake API", () => {
    expect(HOST_PORTS.filter((entry) => entry.port === zonesPort)).toEqual([]);
    expect(LISTENER_PORTS.filter((entry) => entry.port === zonesPort)).toEqual(
      [],
    );
    // Its adapter is over the generated core client, and is named as the storage context's is.
    const files = filesUnder(SCRIPTING_SRC);
    expect(
      [
        `${SCRIPTING_SRC}/pullzone/adapters/core-pull-zones.ts`,
        `${SCRIPTING_SRC}/pullzone/adapters/http-pull-zones.ts`,
      ].map((path) => files.some((file) => file.path === path)),
    ).toEqual([true, false]);
  });

  test("its port fails the rule with no contract, without the run over the fake API, on one mount only, and with no in-memory run", () => {
    const files = filesUnder(SCRIPTING_SRC).filter(
      (file) =>
        file.path === zonesPort ||
        file.path === `${SCRIPTING_SRC}/pullzone/ports/pull-zones.contract.ts`,
    );
    expect(files).toHaveLength(2);
    const withRun = (source: string) =>
      portContractRule(
        [...files, planted(zonesRun, source)],
        HOST_PORTS,
        [],
        LISTENER_PORTS,
      ).join("\n");
    const memory = `"in memory": memoryPullZonesPort(store, storage).zones`;
    const mounted = `...Object.fromEntries(MOUNTS.map((mount) => [mount, scriptingOverFake(mount)]))`;
    // The control: in memory and on both mounts.
    expect(
      withRun(
        `runContract(pullZonesContract, {\n  ${memory},\n  ${mounted},\n});`,
      ),
    ).toBe("");
    expect(withRun(`runContract(pullZonesContract, { ${memory} });`)).toContain(
      "does not run the contract against the HTTP adapter on both mounts of the fake API",
    );
    expect(
      withRun(
        `runContract(pullZonesContract, {\n  ${memory},\n  "over a loopback socket": scriptingOverFake("over a loopback socket"),\n});`,
      ),
    ).toContain(
      "does not run the contract against the HTTP adapter on both mounts of the fake API",
    );
    expect(
      withRun(`runContract(pullZonesContract, {\n  ${mounted},\n});`),
    ).toContain("does not run the contract against an in-memory adapter");
    // The run of the context's other contract is not a run of this one.
    expect(
      withRun(
        `runContract(pullZoneHostnamesContract, {\n  ${memory},\n  ${mounted},\n});`,
      ),
    ).toContain("does not run pullZonesContract");
    // Without its contract file, the port has none: the hostnames port's contract beside it does not stand in.
    expect(
      portContractRule(
        files.filter((file) => file.path === zonesPort),
        HOST_PORTS,
        [],
        LISTENER_PORTS,
      ),
    ).toEqual([`${zonesPort} has no contract`]);
    // The tree's own run is the one judged above, under the labels the others carry.
    const run = filesUnder(SCRIPTING_SRC).find(
      (file) => file.path === zonesRun,
    );
    expect(run?.source).toContain(`"in memory"`);
    expect(run?.source).toContain("`the core API, $");
  });

  test("the port's use cases declare no service: a tag put beside them would be refused, since its contract would not be looked for there", () => {
    for (const path of [
      "pullzone/usecases/carry-out-pull-zone.ts",
      "pullzone/usecases/create-pull-zone.ts",
      "pullzone/usecases/plan-pull-zone.ts",
      "pullzone/adapters/core-pull-zones.ts",
      "pullzone/domain/pull-zone.ts",
      "pullzone/domain/script-rule.ts",
    ]) {
      expect(
        portContractRule([
          planted(
            `${SCRIPTING_SRC}/${path}`,
            `import { Context } from "effect";\nexport class Rules extends Context.Tag("Rules")<Rules, {}>() {}`,
          ),
        ]),
      ).toEqual([
        `${SCRIPTING_SRC}/${path} declares a service outside <module>/ports/, where its contract would not be looked for`,
      ]);
    }
    // The tree's own files of those names declare none.
    const files = filesUnder(SCRIPTING_SRC);
    expect(
      files
        .filter(
          (file) =>
            file.path.startsWith(`${SCRIPTING_SRC}/pullzone/`) &&
            !isTest(file.path) &&
            DECLARES_SERVICE.test(code(file)),
        )
        .map((file) => file.path)
        .sort(),
    ).toEqual([
      `${SCRIPTING_SRC}/pullzone/ports/pull-zone-hostnames.ts`,
      zonesPort,
    ]);
  });
});

describe("scriptingRule", () => {
  const at = (path: string, source: string) =>
    planted(`${SCRIPTING_SRC}/${path}`, source);

  test.each([
    ["script/domain/script.ts", "a domain file imports"],
    ["script/ports/repository.ts", "a ports file imports"],
    ["script/usecases/show.ts", "a usecases file imports"],
  ])("fails a generated type named in %s, though the import is type-only", (path, expected) => {
    const model = "@bunny.net/api-client-effect-compute";
    for (const source of [
      `import type { EdgeScriptModel } from "${model}";\nexport interface Script { readonly wire: EdgeScriptModel }`,
      `import { type EdgeScriptModel } from "${model}";\nexport interface Script { readonly wire: EdgeScriptModel }`,
      `export type { EdgeScriptModel } from "${model}";`,
      `export type Leak = import("${model}").EdgeScriptModel;`,
    ]) {
      expect(scriptingRule(at(path, source)).join("\n")).toContain(
        `${expected} ${model}`,
      );
    }
  });

  test.each([
    ["../../live.ts", "the package's layer file"],
    ["../../testing/account.ts", "a test fixture"],
    ["../../index.ts", "the package's entry file"],
  ])("fails a use case or a port importing %s (%s), which reaches the adapters", (module) => {
    for (const path of [
      "script/usecases/show.ts",
      "script/ports/repository.ts",
    ]) {
      expect(
        scriptingRule(
          at(
            path,
            `import { thing } from "${module}";\nexport const x = thing;`,
          ),
        ).join("\n"),
      ).toContain("which is outside the model's layers");
    }
  });

  test("passes each layer importing only inward", () => {
    expect(
      [
        at(
          "script/domain/script.ts",
          `import { Schema } from "effect";\nimport { id } from "./id.ts";\nimport { kind } from "../../release/domain/kind.ts";\nexport const x = [Schema, id, kind];`,
        ),
        at(
          "script/ports/repository.ts",
          `import { Context } from "effect";\nimport { script } from "../domain/script.ts";\nimport { ApiFailure } from "@bunny.net/effect-kit/api";\nexport const x = [Context, script, ApiFailure];`,
        ),
        // A port of one module of the scripting model names another module's domain, and the kit's main entry.
        at(
          "release/ports/repository.ts",
          `import type { ScriptId } from "../../script/domain/script.ts";\nimport type { ProcessNotStarted } from "@bunny.net/effect-kit";\nexport type X = [ScriptId, ProcessNotStarted];`,
        ),
        at(
          "script/usecases/show.ts",
          `import { repository } from "../ports/repository.ts";\nexport const x = repository;`,
        ),
        at(
          "script/adapters/http.ts",
          `import { BunnyCompute } from "@bunny.net/api-client-effect-compute";\nimport { readFileSync } from "node:fs";\nimport { repository } from "../ports/repository.ts";\nexport const x = [BunnyCompute, readFileSync, repository];`,
        ),
        at(
          "pullzone/domain/hostname.ts",
          `import { Schema } from "effect";\nimport { zone } from "./zone.ts";\nexport const x = [Schema, zone];`,
        ),
        at(
          "storage/domain/asset.ts",
          `import { Option } from "effect";\nimport { path } from "./asset-path.ts";\nexport const x = [Option, path];`,
        ),
        at(
          "storage/usecases/sync.ts",
          `import { assets } from "../ports/stored-assets.ts";\nimport { plan } from "../domain/sync-plan.ts";\nexport const x = [assets, plan];`,
        ),
        // A test of the storage context may read the scripting model: the parity test of the copied rule does.
        at(
          "storage/domain/invisible.test.ts",
          `import { isInvisible } from "../../project/domain/invisible.ts";\nexport const x = isInvisible;`,
        ),
        at(
          "script/domain/script.test.ts",
          `import { expect } from "bun:test";\nexport const x = expect;`,
        ),
      ].flatMap(scriptingRule),
    ).toEqual([]);
  });

  test.each([
    [
      "script/domain/script.ts",
      `import { readFileSync } from "node:fs";\nexport const x = readFileSync;`,
      "a domain file imports node:fs",
    ],
    [
      "script/domain/script.ts",
      `import { repository } from "../ports/repository.ts";\nexport const x = repository;`,
      "a domain file imports ../ports/repository.ts",
    ],
    [
      "script/domain/script.ts",
      `import { ApiRejected } from "@bunny.net/effect-kit/api";\nexport const x = ApiRejected;`,
      "a domain file imports @bunny.net/effect-kit/api",
    ],
    [
      "script/ports/repository.ts",
      `import { BunnyCompute } from "@bunny.net/api-client-effect-compute";\nexport const x = BunnyCompute;`,
      "a ports file imports @bunny.net/api-client-effect-compute",
    ],
    [
      "script/usecases/show.ts",
      `import { HttpClient } from "@effect/platform";\nexport const x = HttpClient;`,
      "a usecases file imports @effect/platform",
    ],
    [
      "script/usecases/show.ts",
      `import { join } from "node:path";\nexport const x = join;`,
      "a usecases file imports node:path",
    ],
    [
      "script/usecases/show.ts",
      `import { http } from "../adapters/http.ts";\nexport const x = http;`,
      "a usecases file imports the adapter ../adapters/http.ts",
    ],
    [
      "script/ports/repository.ts",
      `import { memory } from "../adapters/memory.ts";\nexport const x = memory;`,
      "a ports file imports the adapter ../adapters/memory.ts",
    ],
    [
      "storage/ports/local-assets.ts",
      `import type { AssetsDirectory } from "../usecases/judged-directory.ts";\nexport type X = AssetsDirectory;`,
      "a ports file imports ../usecases/judged-directory.ts, which is neither effect, the kit nor a domain file",
    ],
    [
      "script/ports/repository.ts",
      `import { show } from "../usecases/show.ts";\nexport const x = show;`,
      "a ports file imports ../usecases/show.ts, which is neither effect, the kit nor a domain file",
    ],
    [
      "script/ports/repository.ts",
      `import type { Other } from "./other.ts";\nexport type X = Other;`,
      "a ports file imports ./other.ts, which is neither effect, the kit nor a domain file",
    ],
    [
      "pullzone/ports/pull-zones.ts",
      `import { fixedAccount } from "@bunny.net/effect-kit/testing";\nexport const x = fixedAccount;`,
      "a ports file imports @bunny.net/effect-kit/testing, which is neither effect, the kit nor a domain file",
    ],
    [
      "pullzone/domain/hostname.ts",
      `import { id } from "../../script/domain/id.ts";\nexport const x = id;`,
      "the pull-zone context imports ../../script/domain/id.ts",
    ],
    [
      "script/domain/script.ts",
      `import type { PullZoneId } from "../../pullzone/domain/hostname.ts";\nexport type Zone = PullZoneId;`,
      "the scripting model imports ../../pullzone/domain/hostname.ts, of the pull-zone context",
    ],
    [
      "release/usecases/list.ts",
      `import { hostnamesOfZones } from "../../pullzone/usecases/zone-hostnames.ts";\nexport const x = hostnamesOfZones;`,
      "the scripting model imports ../../pullzone/usecases/zone-hostnames.ts, of the pull-zone context",
    ],
    [
      "script/adapters/wire.ts",
      `import { PullZoneId } from "../../pullzone/index.ts";\nexport const x = PullZoneId;`,
      "the scripting model imports ../../pullzone/index.ts, of the pull-zone context",
    ],
    [
      "index.ts",
      `export { PullZoneId } from "./pullzone/domain/hostname.ts";`,
      "the package's entry file names ./pullzone/domain/hostname.ts, of the pull-zone context",
    ],
    [
      "index.ts",
      `export { PullZoneId } from "@bunny.net/scripting/pullzone";`,
      "the package's entry file names @bunny.net/scripting/pullzone, of the pull-zone context",
    ],
    [
      "script/adapters/wire.ts",
      `import { PullZoneId } from "@bunny.net/scripting/pullzone";\nexport const x = PullZoneId;`,
      "the scripting model imports @bunny.net/scripting/pullzone, of the pull-zone context",
    ],
    [
      "release/usecases/list.ts",
      `import type { ZoneHostname } from "@bunny.net/scripting/pullzone/domain/hostname.ts";\nexport type X = ZoneHostname;`,
      "the scripting model imports @bunny.net/scripting/pullzone/domain/hostname.ts, of the pull-zone context",
    ],
    [
      "pullzone/adapters/http.ts",
      `import { id } from "@bunny.net/scripting";\nexport const x = id;`,
      "the pull-zone context imports @bunny.net/scripting",
    ],
    [
      "script/adapters/http.ts",
      `import { logger } from "@/core/logger.ts";\nexport const x = logger;`,
      "imports @/core/logger.ts, outside the package",
    ],
    [
      "script/adapters/http.ts",
      `import { ui } from "../../../../cli/src/core/ui.ts";\nexport const x = ui;`,
      "outside the package",
    ],
    [
      "script/usecases/show.ts",
      `import yargs from "yargs";\nexport const x = yargs;`,
      "imports yargs",
    ],
    [
      "script/usecases/show.ts",
      `import prompts from "prompts";\nexport const x = prompts;`,
      "imports the prompts library",
    ],
    [
      "script/adapters/files.ts",
      `export const x = () => Bun.file("a");`,
      "uses Bun",
    ],
    [
      "script/adapters/files.ts",
      `export const x = (n: string) => import(n);`,
      "computed specifier",
    ],
    [
      "script/usecases/show.ts",
      `import { readFileSync } from "fs";\nexport const x = readFileSync;`,
      "a usecases file imports fs",
    ],
    [
      "script/usecases/show.ts",
      `import { http } from "@bunny.net/scripting/script/adapters/http.ts";\nexport const x = http;`,
      "a usecases file imports the adapter @bunny.net/scripting/script/adapters/http.ts",
    ],
    [
      "pullzone/adapters/http.ts",
      `import { script } from "../../index.ts";\nexport const x = script;`,
      "the pull-zone context imports ../../index.ts",
    ],
    // The storage context, under each rule that names the pull-zone context.
    [
      "storage/domain/asset.ts",
      `import { id } from "../../script/domain/id.ts";\nexport const x = id;`,
      "the storage context imports ../../script/domain/id.ts",
    ],
    [
      "storage/domain/invisible.ts",
      `export { isInvisible } from "../../project/domain/invisible.ts";`,
      "the storage context imports ../../project/domain/invisible.ts",
    ],
    [
      "storage/adapters/http.ts",
      `import { id } from "@bunny.net/scripting";\nexport const x = id;`,
      "the storage context imports @bunny.net/scripting",
    ],
    [
      "storage/adapters/http.ts",
      `import { script } from "../../index.ts";\nexport const x = script;`,
      "the storage context imports ../../index.ts",
    ],
    [
      "storage/usecases/sync.ts",
      `import type { PullZoneId } from "../../pullzone/domain/hostname.ts";\nexport type Zone = PullZoneId;`,
      "the storage context imports ../../pullzone/domain/hostname.ts, another module of the package",
    ],
    [
      "storage/usecases/sync.ts",
      `import { PullZoneId } from "@bunny.net/scripting/pullzone";\nexport const x = PullZoneId;`,
      "the storage context imports @bunny.net/scripting/pullzone, another module of the package",
    ],
    [
      "pullzone/usecases/hostnames.ts",
      `import type { ZoneName } from "../../storage/domain/access.ts";\nexport type Zone = ZoneName;`,
      "the pull-zone context imports ../../storage/domain/access.ts, another module of the package",
    ],
    [
      "pullzone/usecases/hostnames.ts",
      `import { ownsName } from "@bunny.net/scripting/storage";\nexport const x = ownsName;`,
      "the pull-zone context imports @bunny.net/scripting/storage, another module of the package",
    ],
    // The files of `PullZones`, each under the way it could reach out: a storage zone's id and a script's id cross as the context's own brands, and the rules' codes as plain numbers.
    [
      "pullzone/domain/pull-zone.ts",
      `import type { StorageZoneId } from "../../storage/domain/storage-zone.ts";\nexport type Origin = StorageZoneId;`,
      "the pull-zone context imports ../../storage/domain/storage-zone.ts, another module of the package",
    ],
    [
      "pullzone/domain/script-rule.ts",
      `import type { ScriptId } from "../../script/domain/script.ts";\nexport type Runs = ScriptId;`,
      "the pull-zone context imports ../../script/domain/script.ts, another module of the package",
    ],
    [
      "pullzone/domain/script-rule.ts",
      `import type { EdgeRuleV2Model } from "@bunny.net/api-client-effect-core";\nexport type Rule = typeof EdgeRuleV2Model.Type;`,
      "a domain file imports @bunny.net/api-client-effect-core",
    ],
    [
      "pullzone/domain/pull-zone.ts",
      `import type { RemoteFailure } from "@bunny.net/effect-kit/api";\nexport type Cause = RemoteFailure;`,
      "a domain file imports @bunny.net/effect-kit/api",
    ],
    [
      "pullzone/ports/pull-zones.ts",
      `import type { PullZoneModel } from "@bunny.net/api-client-effect-core";\nexport type Zone = typeof PullZoneModel.Type;`,
      "a ports file imports @bunny.net/api-client-effect-core",
    ],
    [
      "pullzone/usecases/carry-out-pull-zone.ts",
      `import { corePullZones } from "../adapters/core-pull-zones.ts";\nexport const x = corePullZones;`,
      "a usecases file imports the adapter ../adapters/core-pull-zones.ts",
    ],
    [
      "pullzone/usecases/create-pull-zone.ts",
      `import { createStorageZone } from "@bunny.net/scripting/storage";\nexport const x = createStorageZone;`,
      "the pull-zone context imports @bunny.net/scripting/storage, another module of the package",
    ],
    [
      "pullzone/usecases/plan-pull-zone.ts",
      `import { PlannedSync } from "../../storage/usecases/plan-zone-sync.ts";\nexport const x = PlannedSync;`,
      "the pull-zone context imports ../../storage/usecases/plan-zone-sync.ts, another module of the package",
    ],
    [
      "pullzone/adapters/core-pull-zones.ts",
      `import { StorageCoreApi } from "../../storage/adapters/core-api.ts";\nexport const x = StorageCoreApi;`,
      "the pull-zone context imports ../../storage/adapters/core-api.ts, another module of the package",
    ],
    [
      "pullzone/adapters/core-pull-zones.ts",
      `import type { Script } from "../../script/domain/script.ts";\nexport type Runs = Script;`,
      "the pull-zone context imports ../../script/domain/script.ts, another module of the package",
    ],
    [
      "script/domain/script.ts",
      `import type { ZoneName } from "../../storage/domain/access.ts";\nexport type Zone = ZoneName;`,
      "the scripting model imports ../../storage/domain/access.ts, of the storage context",
    ],
    [
      "release/usecases/list.ts",
      `import { syncPlan } from "../../storage/domain/sync-plan.ts";\nexport const x = syncPlan;`,
      "the scripting model imports ../../storage/domain/sync-plan.ts, of the storage context",
    ],
    [
      "script/adapters/wire.ts",
      `import { ownsName } from "../../storage/index.ts";\nexport const x = ownsName;`,
      "the scripting model imports ../../storage/index.ts, of the storage context",
    ],
    [
      "script/adapters/wire.ts",
      `import { ownsName } from "@bunny.net/scripting/storage";\nexport const x = ownsName;`,
      "the scripting model imports @bunny.net/scripting/storage, of the storage context",
    ],
    [
      "release/usecases/list.ts",
      `import type { AssetPath } from "@bunny.net/scripting/storage/domain/asset-path.ts";\nexport type X = AssetPath;`,
      "the scripting model imports @bunny.net/scripting/storage/domain/asset-path.ts, of the storage context",
    ],
    [
      "index.ts",
      `export { ownsName } from "./storage/domain/asset.ts";`,
      "the package's entry file names ./storage/domain/asset.ts, of the storage context",
    ],
    [
      "index.ts",
      `export { ownsName } from "@bunny.net/scripting/storage";`,
      "the package's entry file names @bunny.net/scripting/storage, of the storage context",
    ],
    [
      "storage/domain/asset.ts",
      `import { Redacted } from "@bunny.net/effect-kit/api";\nexport const x = Redacted;`,
      "a domain file imports @bunny.net/effect-kit/api",
    ],
  ])("fails %s: %s", (path, source, expected) => {
    expect(scriptingRule(at(path, source)).join("\n")).toContain(expected);
  });
});

describe("edgeRule", () => {
  const edge = (source: string) => planted(`${EDGE}/thing.ts`, source);

  test("passes the edge on the old stack's prompts, logger and errors, and on a type from the client package", () => {
    expect(
      edgeRule(
        edge(
          `import { prompts } from "@/core/ui.ts";\nimport { redactSecrets } from "@bunny.net/openapi-client/middleware";\nimport type { createCoreClient } from "@bunny.net/openapi-client";\nexport const x = [prompts, redactSecrets];`,
        ),
      ),
    ).toEqual([]);
  });

  test.each([
    [
      `import { model } from "@bunny.net/scripting";\nexport const x = model;`,
      "core/effect imports @bunny.net/scripting",
    ],
    [
      `import { createCoreClient } from "@bunny.net/openapi-client";\nexport const x = createCoreClient;`,
      "the client factory createCoreClient",
    ],
    [
      `import {\n  ApiError,\n  createComputeClient as make,\n} from "@bunny.net/openapi-client";\nexport const x = [ApiError, make];`,
      "the client factory createComputeClient",
    ],
    [
      `import * as clients from "@bunny.net/openapi-client";\nexport const x = clients;`,
      "imports everything from @bunny.net/openapi-client",
    ],
    [
      `export { createCoreClient } from "@bunny.net/openapi-client";`,
      "the client factory createCoreClient",
    ],
    [
      `import { clientOptions } from "@/core/client-options.ts";\nexport const x = clientOptions;`,
      "core/effect imports clientOptions",
    ],
    [
      `import { clientOptions } from "../client-options.ts";\nexport const x = clientOptions;`,
      "core/effect imports clientOptions",
    ],
    [
      `import { createCoreClient } from "../../../../openapi-client/src/index.ts";\nexport const x = createCoreClient;`,
      "the client factory createCoreClient",
    ],
    [
      `export const load = async () => (await import("@bunny.net/openapi-client")).createCoreClient;`,
      "loads @bunny.net/openapi-client dynamically",
    ],
    [
      `export const load = () => require("@bunny.net/openapi-client").createCoreClient;`,
      "loads @bunny.net/openapi-client dynamically",
    ],
    [
      `export const load = (name: string) => import("@bunny.net/" + name);`,
      "computed specifier",
    ],
    [
      `import { runDeploy } from "@/commands/scripts/deploy.ts";\nexport const x = runDeploy;`,
      "core/effect imports the command file @/commands/scripts/deploy.ts",
    ],
    [
      `import type { DeployArgs } from "@/commands/scripts/deploy.ts";\nexport type X = DeployArgs;`,
      "core/effect imports the command file",
    ],
    [
      `import { runDeploy } from "../../commands/scripts/deploy.ts";\nexport const x = runDeploy;`,
      "core/effect imports the command file",
    ],
    [
      `export const load = async () => (await import("@/commands/apps/deploy.ts")).x;`,
      "core/effect imports the command file",
    ],
  ])("fails %s", (source, expected) => {
    expect(edgeRule(edge(source)).join("\n")).toContain(expected);
  });

  test("a command file is refused from a test of the edge too", () => {
    expect(
      edgeRule(
        planted(
          `${EDGE}/fixture/fixture.test.ts`,
          `import { runDeploy } from "@/commands/scripts/deploy.ts";\nexport const x = runDeploy;`,
        ),
      ).join("\n"),
    ).toContain("core/effect imports the command file");
  });
});

describe("revealRule", () => {
  test("counts every reveal of a file, which is how the seam is held to one", () => {
    const twice = planted(
      `${CLI_SRC}/commands/scripts/hostnames/index.ts`,
      `import { Redacted } from "effect";\n// Never Redacted.value in a comment counts.\nexport const k = (r: Redacted.Redacted<string>) => [Redacted.value(r), Redacted . value(r)];`,
    );
    expect(revealsIn(twice)).toBe(2);
    expect(
      revealsIn(planted(`${CLI_SRC}/commands/x.test.ts`, twice.source)),
    ).toBe(0);
  });

  test("passes a file that keeps the key redacted, and a test that reads one", () => {
    expect(
      revealRule(
        planted(
          `${EDGE}/credential.ts`,
          `import { Redacted } from "effect";\n// Never Redacted.value here.\nexport const k = Redacted.make("k");`,
        ),
      ),
    ).toEqual([]);
    expect(
      revealRule(
        planted(
          `${EDGE}/credential.test.ts`,
          `import { Redacted } from "effect";\nexport const k = Redacted.value(Redacted.make("k"));`,
        ),
      ),
    ).toEqual([]);
  });

  test("fails a file that turns the key back into a string", () => {
    expect(
      revealRule(
        planted(
          `${EDGE}/credential.ts`,
          `import { Redacted } from "effect";\nexport const k = (r: Redacted.Redacted<string>) => Redacted.value(r);`,
        ),
      ),
    ).toEqual([`${EDGE}/credential.ts: reveals a redacted value`]);
  });
});

describe("portContractRule", () => {
  const PORT = `${SCRIPTING_SRC}/thing/ports/thing-repository.ts`;
  const port = planted(
    PORT,
    `export class ThingRepository extends Context.Tag("Thing")<ThingRepository, {}>() {}`,
  );
  const contract = planted(
    `${SCRIPTING_SRC}/thing/ports/thing-repository.contract.ts`,
    `export const thingRepositoryContract = defineContract("ThingRepository", {});`,
  );
  const run = (source: string) =>
    planted(
      `${SCRIPTING_SRC}/thing/ports/thing-repository.contract.test.ts`,
      source,
    );
  const BOTH = `runContract(thingRepositoryContract, { "in memory": memoryThings(account), ...Object.fromEntries(MOUNTS.map((mount) => [mount, scriptingOverFake(mount)])) });`;

  test("passes a port with a contract run in memory and over HTTP on both mounts", () => {
    expect(portContractRule([port, contract, run(BOTH)])).toEqual([]);
  });

  test("ignores a file that declares no service, an adapter's helper and a test fixture", () => {
    expect(
      portContractRule([
        planted(
          `${SCRIPTING_SRC}/thing/domain/thing.ts`,
          `export const x = 1;`,
        ),
        planted(
          `${SCRIPTING_SRC}/thing/ports/failure.ts`,
          `// Context.Tag( is only mentioned here\nexport type Failure = string;`,
        ),
        planted(
          `${SCRIPTING_SRC}/testing/stub.ts`,
          `export class Stub extends Context.Tag("Stub")<Stub, {}>() {}`,
        ),
      ]),
    ).toEqual([]);
  });

  test("fails a port with no contract", () => {
    expect(portContractRule([port])).toEqual([`${PORT} has no contract`]);
  });

  test("fails a port whose contract no test runs", () => {
    expect(portContractRule([port, contract]).join("\n")).toContain(
      "does not run thingRepositoryContract",
    );
    expect(
      portContractRule([
        port,
        contract,
        run(`// thingRepositoryContract is run somewhere else`),
      ]).join("\n"),
    ).toContain("does not run thingRepositoryContract");
  });

  test("fails a run that leaves out the in-memory adapter, or the HTTP adapter, or one mount", () => {
    const withoutMemory = `runContract(thingRepositoryContract, Object.fromEntries(MOUNTS.map((mount) => [mount, scriptingOverFake(mount)])));`;
    const withoutHttp = `runContract(thingRepositoryContract, { "in memory": memoryThings(account) });`;
    const oneMount = `runContract(thingRepositoryContract, { "in memory": memoryThings(account), http: scriptingOverFake("in memory") });`;
    expect(
      portContractRule([port, contract, run(withoutMemory)]).join("\n"),
    ).toContain("against an in-memory adapter");
    for (const source of [withoutHttp, oneMount]) {
      expect(
        portContractRule([port, contract, run(source)]).join("\n"),
      ).toContain("against the HTTP adapter on both mounts");
    }
  });

  describe("a host port", () => {
    const ADAPTER_RUN = `${CLI_SRC}/commands/things/thing.contract.test.ts`;
    const beside: HostPort = {
      port: PORT,
      adapterRun: `${SCRIPTING_SRC}/thing/ports/thing-repository.contract.test.ts`,
      names: ["fsThings"],
      label: "on disk",
    };
    const elsewhere: HostPort = {
      port: PORT,
      adapterRun: ADAPTER_RUN,
      names: ["gitThings", "liveProcessRunner"],
      label: "git",
    };
    const MEMORY = `runContract(thingRepositoryContract, { "in memory": memoryThings(files) });`;

    test("passes with its contract run in memory and on its adapter, beside it or in the test named", () => {
      expect(
        portContractRule(
          [
            port,
            contract,
            run(
              `runContract(thingRepositoryContract, { "in memory": memoryThings(files), "on disk": fsThings });`,
            ),
          ],
          [beside],
        ),
      ).toEqual([]);
      expect(
        portContractRule(
          [port, contract, run(MEMORY)],
          [elsewhere],
          [
            planted(
              ADAPTER_RUN,
              `runContract(thingRepositoryContract, { "git": gitThings(liveProcessRunner) });`,
            ),
          ],
        ),
      ).toEqual([]);
    });

    test("fails without the in-memory run, without the adapter's run, and when that run names another adapter or runner", () => {
      expect(
        portContractRule(
          [
            port,
            contract,
            run(`runContract(thingRepositoryContract, { disk: fsThings });`),
          ],
          [beside],
        ).join("\n"),
      ).toContain("against an in-memory adapter");
      expect(
        portContractRule([port, contract, run(MEMORY)], [beside]).join("\n"),
      ).toContain("does not run the contract on fsThings");
      expect(
        portContractRule([port, contract, run(MEMORY)], [elsewhere]).join("\n"),
      ).toContain(`${ADAPTER_RUN} does not run thingRepositoryContract`);
      expect(
        portContractRule(
          [port, contract, run(MEMORY)],
          [elsewhere],
          [
            planted(
              ADAPTER_RUN,
              `// gitThings is named in a comment only\nrunContract(thingRepositoryContract, { "git": scripted(liveProcessRunner) });`,
            ),
          ],
        ).join("\n"),
      ).toContain("does not run the contract on gitThings");
      expect(
        portContractRule(
          [port, contract, run(MEMORY)],
          [elsewhere],
          [
            planted(
              ADAPTER_RUN,
              `runContract(thingRepositoryContract, { "git": gitThings(memoryProcessRunner()) });`,
            ),
          ],
        ).join("\n"),
      ).toContain("does not run the contract on liveProcessRunner");
    });

    test("fails an adapter that is named and not run: built in the file, and left out of the call", () => {
      expect(
        portContractRule(
          [
            port,
            contract,
            run(
              `const onDisk = fsThings;\nrunContract(thingRepositoryContract, { "in memory": memoryThings(files) });`,
            ),
          ],
          [beside],
        ).join("\n"),
      ).toContain('does not run the contract under "on disk"');
    });

    test("fails an entry that is commented out in place, on a line or in a block", () => {
      for (const commented of [
        `// "on disk": fsThings,`,
        `/* "on disk": fsThings, */`,
      ]) {
        expect(
          portContractRule(
            [
              port,
              contract,
              run(
                `const onDisk = fsThings;\nrunContract(thingRepositoryContract, {\n  "in memory": memoryThings(files),\n  ${commented}\n});`,
              ),
            ],
            [beside],
          ).join("\n"),
        ).toContain('does not run the contract under "on disk"');
      }
    });

    test("fails a port with an HTTP adapter that is put on the list to skip its HTTP run", () => {
      expect(
        portContractRule(
          [
            port,
            contract,
            run(
              `runContract(thingRepositoryContract, { "in memory": memoryThings(files), "on disk": fsThings });`,
            ),
            planted(
              `${SCRIPTING_SRC}/thing/adapters/http-thing-repository.ts`,
              `export const httpThings = 1;`,
            ),
          ],
          [beside],
        ).join("\n"),
      ).toContain("is listed as a host port and has an HTTP adapter");
    });

    test("a port that is not on the list still owes the HTTP run", () => {
      expect(
        portContractRule([port, contract, run(MEMORY)], []).join("\n"),
      ).toContain("against the HTTP adapter on both mounts");
    });
  });

  test.each([
    [
      "Context.GenericTag",
      `export const Things = Context.GenericTag<Things>("Things");`,
    ],
    [
      "Effect.Tag",
      `export class Things extends Effect.Tag("Things")<Things, {}>() {}`,
    ],
    [
      "Effect.Service",
      `export class Things extends Effect.Service<Things>()("Things", {}) {}`,
    ],
    [
      "Context.Reference",
      `export class Things extends Context.Reference<Things>()("Things", { defaultValue: () => 1 }) {}`,
    ],
    [
      "Tag imported by name from effect/Context",
      `import { Tag } from "effect/Context";\nexport class Things extends Tag("Things")<Things, {}>() {}`,
    ],
    [
      "GenericTag imported by name",
      `import { GenericTag } from "effect/Context";\nexport const Things = GenericTag<Things>("Things");`,
    ],
  ])("sees a port declared with %s", (_, source) => {
    expect(portContractRule([planted(PORT, source)])).toEqual([
      `${PORT} has no contract`,
    ]);
  });

  test.each([
    "thing/ports/http/thing-repository.ts",
    "thing/usecases/thing-repository.ts",
    "thing/domain/thing-repository.ts",
    "thing/adapters/thing-repository.ts",
    "live.ts",
  ])("fails a service declared in %s, where no contract would be looked for", (path) => {
    expect(
      portContractRule([planted(`${SCRIPTING_SRC}/${path}`, port.source)]).join(
        "\n",
      ),
    ).toContain("declares a service outside <module>/ports/");
  });
});

describe("portContractRule, a port tested over a listener of its own", () => {
  const PORT = `${SCRIPTING_SRC}/thing/ports/thing-store.ts`;
  const RUN = `${SCRIPTING_SRC}/thing/ports/thing-store.contract.test.ts`;
  const port = planted(
    PORT,
    `export class ThingStore extends Context.Tag("ThingStore")<ThingStore, {}>() {}`,
  );
  const contract = planted(
    `${SCRIPTING_SRC}/thing/ports/thing-store.contract.ts`,
    `export const thingStoreContract = defineContract("ThingStore", {});`,
  );
  const adapter = planted(
    `${SCRIPTING_SRC}/thing/adapters/http-thing-store.ts`,
    `export const httpThingStore = 1;`,
  );
  const run = (source: string) => planted(RUN, source);
  const listed: ListenerPort = {
    port: PORT,
    names: ["thingsOverListener"],
    label: "over the thing listener",
  };
  const BOTH = `runContract(thingStoreContract, {\n  "in memory": memoryThings(state),\n  "over the thing listener": thingsOverListener(),\n});`;
  const found = (
    source: string,
    files: ReadonlyArray<SourceFile> = [adapter],
  ) =>
    portContractRule(
      [port, contract, run(source), ...files],
      [],
      [],
      [listed],
    ).join("\n");

  test("passes with its contract run in memory and over the listener, by the helper named", () => {
    expect(found(BOTH)).toBe("");
  });

  test("fails without the run over the listener, and with that entry commented out in place", () => {
    const MEMORY = `runContract(thingStoreContract, { "in memory": memoryThings(state) });\nconst unused = thingsOverListener;`;
    expect(found(MEMORY)).toContain(
      'does not run the contract under "over the thing listener"',
    );
    for (const commented of [
      `// "over the thing listener": thingsOverListener(),`,
      `/* "over the thing listener": thingsOverListener(), */`,
    ]) {
      expect(
        found(
          `const over = thingsOverListener;\nrunContract(thingStoreContract, {\n  "in memory": memoryThings(state),\n  ${commented}\n});`,
        ),
      ).toContain('does not run the contract under "over the thing listener"');
    }
  });

  test("fails without the in-memory run: no in-memory adapter, or none under its label", () => {
    expect(
      found(
        `runContract(thingStoreContract, { "over the thing listener": thingsOverListener() });`,
      ),
    ).toContain("against an in-memory adapter");
    expect(
      found(
        `const memory = memoryThings(state);\nrunContract(thingStoreContract, { "over the thing listener": thingsOverListener() });`,
      ),
    ).toContain('does not run the contract under "in memory"');
  });

  test("fails a run over the listener that the helper did not build", () => {
    expect(
      found(
        `// thingsOverListener is named in a comment only\nrunContract(thingStoreContract, { "in memory": memoryThings(state), "over the thing listener": ownTransport() });`,
      ),
    ).toContain("does not run the contract on what thingsOverListener builds");
  });

  test("fails a run that loops over the fake API's mounts", () => {
    expect(
      found(
        `runContract(thingStoreContract, { "in memory": memoryThings(state), "over the thing listener": thingsOverListener(), ...Object.fromEntries(MOUNTS.map((mount) => [mount, scriptingOverFake(mount)])) });`,
      ),
    ).toContain("loops over the fake API's mounts");
  });

  test("fails a port put on the list that has no HTTP adapter: the list is no way round the two mounts", () => {
    expect(found(BOTH, [])).toContain(
      "is listed as tested over its own listener and has no HTTP adapter",
    );
  });

  test("a port that is not on the list still owes the HTTP run on both mounts", () => {
    expect(
      portContractRule([port, contract, run(BOTH), adapter]).join("\n"),
    ).toContain("against the HTTP adapter on both mounts");
  });

  test("the list names the two storage ports, each with the helper that builds its adapter over the storage listener", () => {
    expect(LISTENER_PORTS).toEqual([
      {
        port: `${SCRIPTING_SRC}/storage/ports/stored-assets.ts`,
        names: ["storedAssetsOverListener"],
        label: "over the storage listener",
      },
      {
        port: `${SCRIPTING_SRC}/storage/ports/zone-marker.ts`,
        names: ["zoneMarkerOverListener"],
        label: "over the storage listener",
      },
    ]);
  });

  test("each listed port's adapter and helper are there: the adapter under the name the rule derives, the helper exported by the loopback helper's file", () => {
    const files = filesUnder(SCRIPTING_SRC);
    const helper = files.find((file) => file.path === SCRIPTING_STORAGE_HELPER);
    for (const entry of LISTENER_PORTS) {
      const stem = posix.basename(entry.port, ".ts");
      const adapter = `${SCRIPTING_SRC}/storage/adapters/http-${stem}.ts`;
      expect([adapter, files.some((file) => file.path === adapter)]).toEqual([
        adapter,
        true,
      ]);
      for (const name of entry.names) {
        expect([
          name,
          new RegExp(`\\bexport const ${name}\\b`).test(helper?.source ?? ""),
        ]).toEqual([name, true]);
      }
    }
  });

  test("the marker's port fails the rule without its run over the listener, and with a helper of another name", () => {
    const zonePort = `${SCRIPTING_SRC}/storage/ports/zone-marker.ts`;
    const zoneRun = `${SCRIPTING_SRC}/storage/ports/zone-marker.contract.test.ts`;
    const files = filesUnder(SCRIPTING_SRC).filter(
      (file) =>
        file.path === zonePort ||
        file.path ===
          `${SCRIPTING_SRC}/storage/ports/zone-marker.contract.ts` ||
        file.path === `${SCRIPTING_SRC}/storage/adapters/http-zone-marker.ts`,
    );
    expect(files).toHaveLength(3);
    const entry = LISTENER_PORTS.filter((one) => one.port === zonePort);
    const withRun = (source: string) =>
      portContractRule(
        [...files, planted(zoneRun, source)],
        [],
        [],
        entry,
      ).join("\n");
    // The control: both runs, by the helper named.
    expect(
      withRun(
        `runContract(zoneMarkerContract, {\n  "in memory": memoryStoredAssets(state).marker,\n  "over the storage listener": zoneMarkerOverListener(),\n});`,
      ),
    ).toBe("");
    expect(
      withRun(
        `runContract(zoneMarkerContract, { "in memory": memoryStoredAssets(state).marker });`,
      ),
    ).toContain('does not run the contract under "over the storage listener"');
    expect(
      withRun(
        `runContract(zoneMarkerContract, {\n  "in memory": memoryStoredAssets(state).marker,\n  "over the storage listener": storedAssetsOverListener(),\n});`,
      ),
    ).toContain(
      "does not run the contract on what zoneMarkerOverListener builds",
    );
  });
});

describe("portContractRule, the storage context's port that speaks to the API", () => {
  const zonesPort = `${SCRIPTING_SRC}/storage/ports/storage-zones.ts`;
  const zonesRun = `${SCRIPTING_SRC}/storage/ports/storage-zones.contract.test.ts`;

  test("StorageZones is on neither list: its adapter speaks to the account's API, so it owes the run on both mounts of the fake API", () => {
    expect(HOST_PORTS.filter((entry) => entry.port === zonesPort)).toEqual([]);
    expect(LISTENER_PORTS.filter((entry) => entry.port === zonesPort)).toEqual(
      [],
    );
    // Its adapter is over the generated core client, and is not named as a storage host's is.
    const files = filesUnder(SCRIPTING_SRC);
    expect(
      [
        `${SCRIPTING_SRC}/storage/adapters/core-storage-zones.ts`,
        `${SCRIPTING_SRC}/storage/adapters/http-storage-zones.ts`,
      ].map((path) => files.some((file) => file.path === path)),
    ).toEqual([true, false]);
  });

  test("its port fails the rule without the run over the fake API, on one mount only, and with no in-memory run", () => {
    const files = filesUnder(SCRIPTING_SRC).filter(
      (file) =>
        file.path === zonesPort ||
        file.path ===
          `${SCRIPTING_SRC}/storage/ports/storage-zones.contract.ts`,
    );
    expect(files).toHaveLength(2);
    const withRun = (source: string) =>
      portContractRule(
        [...files, planted(zonesRun, source)],
        HOST_PORTS,
        [],
        LISTENER_PORTS,
      ).join("\n");
    const memory = `"in memory": memoryStorageZones(state).zones`;
    const mounted = `...Object.fromEntries(MOUNTS.map((mount) => [mount, scriptingOverFake(mount)]))`;
    // The control: in memory and on both mounts.
    expect(
      withRun(
        `runContract(storageZonesContract, {\n  ${memory},\n  ${mounted},\n});`,
      ),
    ).toBe("");
    expect(
      withRun(`runContract(storageZonesContract, { ${memory} });`),
    ).toContain(
      "does not run the contract against the HTTP adapter on both mounts of the fake API",
    );
    expect(
      withRun(
        `runContract(storageZonesContract, {\n  ${memory},\n  "over a loopback socket": scriptingOverFake("over a loopback socket"),\n});`,
      ),
    ).toContain(
      "does not run the contract against the HTTP adapter on both mounts of the fake API",
    );
    expect(
      withRun(`runContract(storageZonesContract, {\n  ${mounted},\n});`),
    ).toContain("does not run the contract against an in-memory adapter");
    // The tree's own run is the one judged above, under the labels the others carry.
    const run = filesUnder(SCRIPTING_SRC).find(
      (file) => file.path === zonesRun,
    );
    expect(run?.source).toContain(`"in memory"`);
    expect(run?.source).toContain("`the core API, $");
  });
});

describe("accountContractRule", () => {
  const contract = planted(
    ACCOUNT_CONTRACT,
    `export const accountContract = defineContract("Account", {});`,
  );
  const run = (source: string) => planted(ACCOUNT_RUN, source);
  const both = `runContract(accountContract, {
  "the test implementation": Effect.succeed(fixed),
  "the live layer over a listener": Effect.succeed(live),
});`;

  test("passes with the contract run under both labels", () => {
    expect(accountContractRule([contract, run(both)])).toEqual([]);
  });

  test("fails without the contract file, and with one that exports no contract", () => {
    expect(accountContractRule([run(both)])).toEqual([
      `${ACCOUNT_CONTRACT} is missing`,
    ]);
    expect(
      accountContractRule([
        planted(ACCOUNT_CONTRACT, `export const cases = {};`),
        run(both),
      ]),
    ).toEqual([`${ACCOUNT_CONTRACT}: exports no contract`]);
  });

  test("fails without the run file, and with one that runs another contract or names this one without running it", () => {
    const unrun = [`${ACCOUNT_RUN} does not run accountContract`];
    expect(accountContractRule([contract])).toEqual(unrun);
    expect(
      accountContractRule([
        contract,
        run(both.replace("accountContract", "progressContract")),
      ]),
    ).toEqual(unrun);
    expect(
      accountContractRule([
        contract,
        run(`import { accountContract } from "./account.contract.ts";`),
      ]),
    ).toEqual(unrun);
  });

  test("fails a run that leaves out either label, or has its entry commented out in place", () => {
    const fixedOnly = `runContract(accountContract, {
  "the test implementation": Effect.succeed(fixed),
});`;
    const liveOnly = `runContract(accountContract, {
  "the live layer over a listener": Effect.succeed(live),
});`;
    const commented = `runContract(accountContract, {
  "the test implementation": Effect.succeed(fixed),
  // "the live layer over a listener": Effect.succeed(live),
});`;
    const blocked = `runContract(accountContract, {
  /* "the test implementation": Effect.succeed(fixed), */
  "the live layer over a listener": Effect.succeed(live),
});`;
    const noLive = [
      `${ACCOUNT_RUN} does not run the contract under "the live layer over a listener"`,
    ];
    const noFixed = [
      `${ACCOUNT_RUN} does not run the contract under "the test implementation"`,
    ];
    expect(accountContractRule([contract, run(fixedOnly)])).toEqual(noLive);
    expect(accountContractRule([contract, run(commented)])).toEqual(noLive);
    expect(accountContractRule([contract, run(liveOnly)])).toEqual(noFixed);
    expect(accountContractRule([contract, run(blocked)])).toEqual(noFixed);
  });

  test("a label named outside the call is not an entry of it", () => {
    const elsewhere = `const labels = ["the live layer over a listener"];
runContract(accountContract, {
  "the test implementation": Effect.succeed(fixed),
});`;
    expect(accountContractRule([contract, run(elsewhere)])).toEqual([
      `${ACCOUNT_RUN} does not run the contract under "the live layer over a listener"`,
    ]);
  });

  test("the tree's two files fail it when either label is taken out of the real run", () => {
    const files = filesUnder(`${KIT_SRC}/api`);
    const real = files.find((file) => file.path === ACCOUNT_RUN);
    if (real === undefined) throw new Error(`${ACCOUNT_RUN} is missing`);
    for (const label of ACCOUNT_LABELS) {
      // The label is in the real file, so taking it out is a change.
      expect(real.source).toContain(JSON.stringify(label));
      expect(
        accountContractRule([
          ...files.filter((file) => file.path !== ACCOUNT_RUN),
          run(real.source.replace(JSON.stringify(label), `"another label"`)),
        ]),
      ).toEqual([
        `${ACCOUNT_RUN} does not run the contract under ${JSON.stringify(label)}`,
      ]);
    }
  });
});

describe("storageClientImporterRule", () => {
  const CLIENT = "@bunny.net/storage-client-effect";

  test("passes the adapter, its test and the helper, and the client's own files", () => {
    for (const path of [
      ...STORAGE_CLIENT_IMPORTERS,
      `${STORAGE_CLIENT_SRC}/client.test.ts`,
    ]) {
      expect(
        storageClientImporterRule(
          planted(
            path,
            `import { make } from "${CLIENT}";\nimport { guardedHttp } from "${CLIENT}/testing";\nexport const x = [make, guardedHttp];`,
          ),
        ),
      ).toEqual([]);
    }
  });

  test("passes a file that names the client only in prose, or imports the context that is built on it", () => {
    expect(
      storageClientImporterRule(
        planted(
          `${CLI_SRC}/commands/scripts/storage-regions.test.ts`,
          `// Not ${CLIENT}: the context hands its table on.\nimport { STORAGE_REGIONS } from "@bunny.net/scripting/storage";\nexport const x = STORAGE_REGIONS;`,
        ),
      ),
    ).toEqual([]);
  });

  test.each([
    [
      "a command",
      `${CLI_SRC}/commands/scripts/deploy.ts`,
      `import { make } from "${CLIENT}";\nexport const x = make;`,
    ],
    [
      "a command, for a type alone",
      `${CLI_SRC}/commands/scripts/deploy.ts`,
      `import type { StorageClient } from "${CLIENT}";\nexport type X = StorageClient;`,
    ],
    [
      "the edge",
      `${EDGE}/host/storage.ts`,
      `import { regions } from "${CLIENT}";\nexport const x = regions;`,
    ],
    [
      "the kit",
      `${KIT_SRC}/api/storage.ts`,
      `export { make } from "${CLIENT}";`,
    ],
    [
      "a use case of the storage context",
      `${SCRIPTING_SRC}/storage/usecases/plan-assets.ts`,
      `import { baseOf } from "${CLIENT}";\nexport const x = baseOf;`,
    ],
    [
      "the storage context's other adapter",
      `${SCRIPTING_SRC}/storage/adapters/fs-local-assets.ts`,
      `import { segmentRefusal } from "${CLIENT}";\nexport const x = segmentRefusal;`,
    ],
    [
      "the marker's adapter, which is built on the files' adapter and on no client",
      `${SCRIPTING_SRC}/storage/adapters/http-zone-marker.ts`,
      `import { make } from "${CLIENT}";\nexport const x = make;`,
    ],
    [
      "the marker's adapter, for a type alone",
      `${SCRIPTING_SRC}/storage/adapters/http-zone-marker.ts`,
      `import type { DownloadFailure } from "${CLIENT}";\nexport type X = DownloadFailure;`,
    ],
    [
      "the test of the marker's adapter",
      `${SCRIPTING_SRC}/storage/adapters/http-zone-marker.test.ts`,
      `import { StorageClientNotFound } from "${CLIENT}";\nexport const x = StorageClientNotFound;`,
    ],
    [
      "a test of the storage context that is not the adapter's",
      `${SCRIPTING_SRC}/storage/adapters/base-for.test.ts`,
      `import { baseOf } from "${CLIENT}";\nexport const x = baseOf;`,
    ],
    [
      "the test of the regions in the CLI",
      `${CLI_SRC}/commands/scripts/storage-regions.test.ts`,
      `import { regions } from "${CLIENT}";\nexport const x = regions;`,
    ],
    [
      "a file that takes the client's testing entry",
      `${SCRIPTING_SRC}/testing/over-fake.ts`,
      `import { guardedHttp } from "${CLIENT}/testing";\nexport const x = guardedHttp;`,
    ],
    [
      "a file that reaches it by a relative path",
      `${SCRIPTING_SRC}/storage/domain/asset-path.ts`,
      `import { segmentsOf } from "../../../../storage-client-effect/src/path.ts";\nexport const x = segmentsOf;`,
    ],
    [
      "a file that loads it dynamically",
      `${SCRIPTING_SRC}/live.ts`,
      `export const load = () => import("${CLIENT}");`,
    ],
    [
      "another package of the workspace",
      "packages/sandbox/src/index.ts",
      `import { make } from "${CLIENT}";\nexport const x = make;`,
    ],
    [
      "a script of a package, outside its src",
      "packages/config/scripts/probe.ts",
      `import { make } from "${CLIENT}";\nexport const x = make;`,
    ],
    [
      "a file of the CLI's bin",
      "packages/cli/bin/probe.ts",
      `import { make } from "${CLIENT}";\nexport const x = make;`,
    ],
  ])("fails %s", (_what, path, source) => {
    const found = storageClientImporterRule(planted(path, source));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("imports the storage client");
    expect(found[0]).toContain("only the storage adapter may");
  });
});

describe("storageTestRule", () => {
  const at = (source: string) =>
    planted(`${SCRIPTING_SRC}/storage/adapters/planted.test.ts`, source);
  const UNHELPED =
    "a test builds the storage adapter, the storage layer or a storage client without a loopback helper";

  test("passes a test that builds nothing: a domain table, a use case on the in-memory ports", () => {
    expect(
      storageTestRule(
        at(
          `import { test } from "bun:test";\nimport { memoryStoredAssets } from "../../testing/memory/stored-assets.ts";\nimport { syncPlan } from "../domain/sync-plan.ts";\n// httpStoredAssets( and bunnyHttpClient are named in a comment only.\ntest("x", () => { void memoryStoredAssets; void syncPlan; });`,
        ),
      ),
    ).toEqual([]);
  });

  test("passes a test that builds the adapter through the scripting helper, or a client through the client's own guard", () => {
    expect(
      storageTestRule(
        at(
          `import { test } from "bun:test";\nimport { segmentsOf } from "@bunny.net/storage-client-effect";\nimport { storedAssetsOverListener } from "../../testing/storage.ts";\ntest("x", () => { void segmentsOf; void storedAssetsOverListener; });`,
        ),
      ),
    ).toEqual([]);
    expect(
      storageTestRule(
        at(
          `import { test } from "bun:test";\nimport { make } from "@bunny.net/storage-client-effect";\nimport { guardedHttp } from "@bunny.net/storage-client-effect/testing";\ntest("x", () => { void make; void guardedHttp; });`,
        ),
      ),
    ).toEqual([]);
    // The marker's adapter, built by the helper that is imported from the helper's file.
    expect(
      storageTestRule(
        at(
          `import { test } from "bun:test";\nimport { zoneMarkerOverListener } from "../../testing/storage.ts";\ntest("x", () => { void zoneMarkerOverListener(); });`,
        ),
      ),
    ).toEqual([]);
  });

  test.each([
    [
      "the HTTP adapter",
      `import { httpStoredAssets } from "./http-stored-assets.ts";\nexport const x = (e: never, h: never) => httpStoredAssets(e, h);`,
    ],
    [
      "the storage layer",
      `import { storageLayer } from "../live.ts";\nexport const x = (e: never) => storageLayer(e);`,
    ],
    [
      "the marker's HTTP adapter",
      `import { httpZoneMarker } from "./http-zone-marker.ts";\nexport const x = (e: never, h: never) => httpZoneMarker(e, h);`,
    ],
    [
      "the marker's read on its own",
      `import { markerRead } from "./http-stored-assets.ts";\nexport const x = (e: never, h: never) => markerRead(e, h);`,
    ],
    [
      "the marker's write on its own",
      `import { markerWrite } from "./http-stored-assets.ts";\nexport const x = (e: never, h: never) => markerWrite(e, h);`,
    ],
    [
      "the marker's adapter under the helper's name, made by the test for itself",
      `import { httpZoneMarker } from "./http-zone-marker.ts";\nconst zoneMarkerOverListener = (e: never, h: never) => httpZoneMarker(e, h);\nexport const x = (e: never, h: never) => zoneMarkerOverListener(e, h);`,
    ],
    [
      "something of its own under the helper's name, which the listener rule would take for the helper's",
      `const zoneMarkerOverListener = () => ownTransport();\nexport const x = zoneMarkerOverListener();`,
    ],
    [
      "a storage client",
      `import { make } from "@bunny.net/storage-client-effect";\nexport const x = make;`,
    ],
    [
      "a storage client, reached by a relative path",
      `import { make } from "../../../../storage-client-effect/src/index.ts";\nexport const x = make;`,
    ],
  ])("fails a test that builds %s without a helper", (_what, source) => {
    expect(storageTestRule(at(source))).toEqual([
      `${SCRIPTING_SRC}/storage/adapters/planted.test.ts: ${UNHELPED}`,
    ]);
  });

  test.each([
    [
      "the platform's fetch client",
      `import { FetchHttpClient } from "@effect/platform";\nimport { storedAssetsOverListener } from "../../testing/storage.ts";\nexport const x = [FetchHttpClient.layer, storedAssetsOverListener];`,
    ],
    [
      "the CLI's transport, unguarded",
      `import { bunnyHttpClient } from "@bunny.net/effect-kit/api";\nimport { storedAssetsOverListener } from "../../testing/storage.ts";\nexport const x = [bunnyHttpClient({ userAgent: "x" }), storedAssetsOverListener];`,
    ],
  ])("fails a test that builds a transport of its own, with %s, though it imports the helper", (_what, source) => {
    expect(storageTestRule(at(source))).toEqual([
      `${SCRIPTING_SRC}/storage/adapters/planted.test.ts: a test builds a transport of its own`,
    ]);
  });

  test("a contract file is read as a test is: one that builds a transport of its own is refused", () => {
    const source = `import { FetchHttpClient } from "@effect/platform";\nexport const x = FetchHttpClient.layer;`;
    expect(
      storageTestRule(
        planted(`${SCRIPTING_SRC}/storage/ports/planted.contract.ts`, source),
      ),
    ).toEqual([
      `${SCRIPTING_SRC}/storage/ports/planted.contract.ts: a test builds a transport of its own`,
    ]);
  });

  test("the tree's files the importer rule reads are every package's, in any directory, and not a build's output", () => {
    const paths = workspaceFiles().map((file) => file.path);
    for (const root of [
      "packages/cli/src/",
      "packages/cli/test/",
      "packages/config/scripts/",
      "scripts/",
    ]) {
      expect([root, paths.some((path) => path.startsWith(root))]).toEqual([
        root,
        true,
      ]);
    }
    expect(
      paths.filter((path) => /\/(dist|node_modules)\//.test(path)),
    ).toEqual([]);
  });
});

describe("contractRunRule", () => {
  const contract = planted(
    `${KIT_SRC}/host/thing.contract.ts`,
    `export const thingContract = defineContract("Thing", {});`,
  );
  const memory = `${KIT_SRC}/host/thing.contract.test.ts`;
  const live = `${EDGE}/host/thing.contract.test.ts`;
  const running = `runContract(thingContract, { "in memory": subject });`;

  test("passes a contract run by both files", () => {
    expect(
      contractRunRule(contract, [
        { path: memory, source: running },
        {
          path: live,
          source: `runContract(\n  thingContract,\n  { live },\n);`,
        },
      ]),
    ).toEqual([]);
  });

  test.each([
    ["a file that does not exist", undefined],
    ["a file that runs another contract", `runContract(otherContract, {});`],
    [
      "a file that imports the contract and never runs it",
      `import { thingContract } from "x";`,
    ],
    [
      "a file that names it only in a comment after another run",
      `runContract(otherContract, {}); // thingContract`,
    ],
  ])("fails %s", (_name, source) => {
    expect(
      contractRunRule(contract, [
        { path: memory, source: running },
        { path: live, source },
      ]),
    ).toEqual([`${live} does not run thingContract`]);
  });

  test("fails a contract file that exports no contract", () => {
    expect(
      contractRunRule(planted(contract.path, `export const thing = 1;`), []),
    ).toEqual([`${contract.path}: exports no contract`]);
  });
});

describe("legacyRule, on the scripting commands' own old helpers", () => {
  const FILE = "commands/scripts/show.ts";
  const moved = (source: string) =>
    planted(
      `${CLI_SRC}/${FILE}`,
      `import { scripts } from "@/commands/scripts/family.ts";\nimport { effectCommands } from "@/core/effect/define-effect-command.ts";\n${source}\nexport const used = [scripts, effectCommands];`,
    );

  test.each([
    ["@/commands/scripts/api.ts", "fetchScript"],
    ["./api.ts", "fetchScript"],
    ["@/commands/scripts/interactive.ts", "selectScript"],
    ["./interactive.ts", "scriptSelectorBuilder"],
  ])("fails a command on the bridge that takes %s's %s without listing it", (module, symbol) => {
    expect(
      legacyRule(
        [
          moved(
            `import { ${symbol} } from "${module}";\nexport const x = ${symbol};`,
          ),
        ],
        [],
      ).join("\n"),
    ).toContain(`imports ${symbol} from @/commands/scripts/`);
  });

  test.each([
    [
      `import * as old from "./api.ts";\nexport const x = old;`,
      "imports everything from",
    ],
    [`export const x = () => import("./interactive.ts");`, "dynamically"],
  ])("fails a form of import whose names cannot be listed: %s", (source, expected) => {
    expect(legacyRule([moved(source)], []).join("\n")).toContain(expected);
  });

  test("passes a type taken from them, which is not code that runs", () => {
    expect(
      legacyRule(
        [
          moved(
            `import type { ScriptSelectorArgs } from "./interactive.ts";\nexport type A = ScriptSelectorArgs;`,
          ),
        ],
        [],
      ),
    ).toEqual([]);
  });
});

describe("legacyRule", () => {
  const FILE = "commands/things/add.ts";
  const bridge = `import { effectCommands } from "@/core/effect/define-effect-command.ts";\n`;
  const command = (source: string) =>
    planted(
      `${CLI_SRC}/${FILE}`,
      `${bridge}${source}\nexport const used = effectCommands;`,
    );
  const listed = (module: string, symbol: string): LegacyImport => ({
    file: FILE,
    module,
    symbol,
    reason: "planted",
  });
  const DNS = "@/core/hostnames/bunny-dns.ts";
  const TODO =
    "// TODO(effect-migration): Bunny DNS stays on the old client.\n";

  test("passes a listed import that carries its comment", () => {
    expect(
      legacyRule(
        [command(`${TODO}import { findZone } from "${DNS}";`)],
        [listed(DNS, "findZone")],
      ),
    ).toEqual([]);
  });

  test("ignores a command that is not on the bridge, whatever it imports", () => {
    expect(
      legacyRule(
        [
          planted(
            `${CLI_SRC}/commands/storage/domains.ts`,
            `import { setupHostname } from "@/core/hostnames/flow.ts";\nexport const x = setupHostname;`,
          ),
        ],
        [],
      ),
    ).toEqual([]);
  });

  test("ignores a type-only import from the old stack", () => {
    expect(
      legacyRule(
        [
          command(
            `import type { CoreClient } from "@/core/hostnames/client.ts";\nimport { type Zone } from "${DNS}";`,
          ),
        ],
        [],
      ),
    ).toEqual([]);
  });

  test.each([
    ["@/core/hostnames/bunny-dns", "@/core/hostnames/bunny-dns.ts"],
    ["@/core/hostnames/bunny-dns.js", "@/core/hostnames/bunny-dns.ts"],
    ["@/core/hostnames", "@/core/hostnames/index.ts"],
    ["@/core/client-options", "@/core/client-options.ts"],
    ["@/core/../core/client-options.ts", "@/core/client-options.ts"],
    ["@/core//hostnames/bunny-dns.ts", "@/core/hostnames/bunny-dns.ts"],
    ["@bunny.net/cli/src/core/client-options.ts", "@/core/client-options.ts"],
  ])("fails an unlisted import written as %p, read as the file it loads", (written, loaded) => {
    const name = loaded.endsWith("client-options.ts")
      ? "clientOptions"
      : "findBunnyDnsZone";
    const found = legacyRule(
      [command(`${TODO}import { ${name} } from "${written}";`)],
      [],
    );
    expect(found.join("\n")).toContain(
      `imports ${name} from ${loaded}, which is on the old stack`,
    );
  });

  test("fails an import that is not listed", () => {
    expect(
      legacyRule([command(`${TODO}import { findZone } from "${DNS}";`)], []),
    ).toEqual([
      `${FILE} imports findZone from ${DNS}, which is on the old stack and not in LEGACY_IMPORTS`,
    ]);
  });

  test("fails a listed import that is gone", () => {
    expect(legacyRule([command(``)], [listed(DNS, "findZone")])).toEqual([
      `LEGACY_IMPORTS lists an import that is gone, remove the entry: ${FILE} imports findZone from ${DNS}`,
    ]);
  });

  test("fails a second name added to an import line that is already listed", () => {
    expect(
      legacyRule(
        [command(`${TODO}import { findZone, createRecord } from "${DNS}";`)],
        [listed(DNS, "findZone")],
      ),
    ).toEqual([
      `${FILE} imports createRecord from ${DNS}, which is on the old stack and not in LEGACY_IMPORTS`,
    ]);
  });

  test("reads an aliased import by the name the module exports", () => {
    expect(
      legacyRule(
        [command(`${TODO}import {\n  findZone as lookup,\n} from "${DNS}";`)],
        [listed(DNS, "lookup")],
      ),
    ).toEqual([
      `${FILE} imports findZone from ${DNS}, which is on the old stack and not in LEGACY_IMPORTS`,
      `LEGACY_IMPORTS lists an import that is gone, remove the entry: ${FILE} imports lookup from ${DNS}`,
    ]);
  });

  test("reads a re-export like an import", () => {
    expect(
      legacyRule([command(`export { findZone } from "${DNS}";`)], []),
    ).toEqual([
      `${FILE} imports findZone from ${DNS}, which is on the old stack and not in LEGACY_IMPORTS`,
    ]);
  });

  test("refuses an import of everything", () => {
    expect(
      legacyRule(
        [command(`import * as dns from "${DNS}";\nexport const d = dns;`)],
        [],
      ),
    ).toEqual([
      `${CLI_SRC}/${FILE}: imports everything from ${DNS}; name what is used so it can be listed`,
    ]);
  });

  test("refuses a dynamic import", () => {
    expect(
      legacyRule([command(`export const load = () => import("${DNS}");`)], []),
    ).toEqual([
      `${CLI_SRC}/${FILE}: imports ${DNS} dynamically, so its names cannot be listed`,
    ]);
  });

  test("fails a listed import whose comment is missing", () => {
    expect(
      legacyRule(
        [command(`import { findZone } from "${DNS}";`)],
        [listed(DNS, "findZone")],
      ),
    ).toEqual([
      `${FILE} imports findZone from ${DNS} without a // TODO(effect-migration): comment on the line above`,
    ]);
  });

  test("guards the old client factories, clientOptions and the dns commands, and nothing else of those modules", () => {
    expect(
      legacyRule(
        [
          command(
            `import { ApiError, createCoreClient } from "@bunny.net/openapi-client";\nimport { clientOptions } from "@/core/client-options.ts";\nimport { autoLinkDnsZone } from "@/commands/dns/zone/link.ts";\nimport { logger } from "@/core/logger.ts";`,
          ),
        ],
        [],
      ),
    ).toEqual([
      `${FILE} imports createCoreClient from @bunny.net/openapi-client, which is on the old stack and not in LEGACY_IMPORTS`,
      `${FILE} imports clientOptions from @/core/client-options.ts, which is on the old stack and not in LEGACY_IMPORTS`,
      `${FILE} imports autoLinkDnsZone from @/commands/dns/zone/link.ts, which is on the old stack and not in LEGACY_IMPORTS`,
    ]);
  });

  test("sees an old module and the edge under a relative spelling", () => {
    expect(
      legacyRule(
        [
          planted(
            `${CLI_SRC}/${FILE}`,
            `import { effectCommands } from "../../core/effect/define-effect-command.ts";\nimport { findZone } from "../../core/hostnames/bunny-dns.ts";\nexport const x = [effectCommands, findZone];`,
          ),
        ],
        [],
      ),
    ).toEqual([
      `${FILE} imports findZone from ${DNS}, which is on the old stack and not in LEGACY_IMPORTS`,
    ]);
  });

  test("counts a command that reaches the bridge only through its family's file", () => {
    const family = planted(
      `${CLI_SRC}/commands/things/family.ts`,
      `${bridge}export const family = effectCommands;`,
    );
    const viaFamily = (specifier: string) =>
      planted(
        `${CLI_SRC}/${FILE}`,
        `import { family } from "${specifier}";\nimport { findZone } from "${DNS}";\nexport const x = [family, findZone];`,
      );
    for (const specifier of ["./family.ts", "@/commands/things/family.ts"]) {
      expect(legacyRule([family, viaFamily(specifier)], [])).toEqual([
        `${FILE} imports findZone from ${DNS}, which is on the old stack and not in LEGACY_IMPORTS`,
      ]);
    }
    // The control: the same command beside a family file that is not on the bridge.
    expect(
      legacyRule(
        [
          planted(
            `${CLI_SRC}/commands/things/family.ts`,
            `export const family = 1;`,
          ),
          viaFamily("./family.ts"),
        ],
        [],
      ),
    ).toEqual([]);
  });

  test("counts a command that imports a family's package and not the edge", () => {
    expect(
      legacyRule(
        [
          planted(
            `${CLI_SRC}/${FILE}`,
            `import { show } from "@bunny.net/scripting";\nimport { findZone } from "${DNS}";\nexport const x = [show, findZone];`,
          ),
        ],
        [],
      ),
    ).toEqual([
      `${FILE} imports findZone from ${DNS}, which is on the old stack and not in LEGACY_IMPORTS`,
    ]);
  });

  test("refuses an import of an old module for its side effects, and a computed import", () => {
    expect(legacyRule([command(`import "${DNS}";`)], [])).toEqual([
      `${CLI_SRC}/${FILE}: imports ${DNS} in a form whose names cannot be read`,
    ]);
    expect(
      legacyRule(
        [
          command(
            `export const load = (n: string) => import("@/core/hostnames/" + n);`,
          ),
        ],
        [],
      ),
    ).toEqual([
      `${CLI_SRC}/${FILE}: a dynamic import with a computed specifier`,
    ]);
  });

  test("fails an entry listed twice", () => {
    expect(
      legacyRule(
        [command(`${TODO}import { findZone } from "${DNS}";`)],
        [listed(DNS, "findZone"), listed(DNS, "findZone")],
      ),
    ).toEqual([
      `LEGACY_IMPORTS lists twice: ${FILE} imports findZone from ${DNS}`,
    ]);
  });
});

describe("how imports are read", () => {
  test("scanImports sees what the rules rely on, on this Bun", () => {
    const seen = scan(
      planted(
        "probe.ts",
        [
          `import { a } from "single-line";`,
          `import {\n  b,\n} from "multi-line";`,
          `import type { T } from "type-only";`,
          `import { type U } from "inline-type-only";`,
          `import { unused } from "unused-value";`,
          `export { e } from "re-export";`,
          `const lazy = await import("dynamic-literal");`,
          `const computed = await import("dynamic-" + a);`,
          `// import { x } from "commented-out";`,
          `export const used = [a, b, lazy, computed];`,
        ].join("\n"),
      ),
    );
    expect(seen).toEqual([
      { module: "single-line", dynamic: false },
      { module: "multi-line", dynamic: false },
      { module: "unused-value", dynamic: false },
      { module: "re-export", dynamic: false },
      { module: "dynamic-literal", dynamic: true },
    ]);
  });
});
