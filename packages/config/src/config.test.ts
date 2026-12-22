// biome-ignore-all lint/suspicious/noTemplateCurlyInString: bunny.jsonc uses ${...} in plain strings
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ref, template } from "@bunny.net/domain";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit } from "effect";
import { describe, expect, test } from "vitest";
import {
  CONFIG_VERSION,
  type Entries,
  entriesOf,
  LINK_SECTIONS,
  linkEntry,
  linkedIds,
  parseConfig,
  resolveEnvironment,
  unlinkEntry,
  writeId,
} from "./config.ts";
import { type DeclareOptions, declarations } from "./declarations.ts";

const FILE = `{
  // The shop
  "version": "2026-12-15",
  "name": "shop",
  "storage": {
    "assets": { "id": 5521, "region": "DE", "tier": "ssd" }
  },
  "pullzones": {
    "cdn": { "id": 98123, "origin": { "storage": "assets" } }
  },
  "environments": {
    "staging": {
      "storage": { "assets": { "id": 6610 } }
    }
  }
}`;

// The resolver only needs services when it mints a token, which these tests stub.
const run = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.runPromiseExit(effect as Effect.Effect<A, E, never>);
const value = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isFailure(exit)) throw new Error(`Expected success: ${JSON.stringify(exit.cause)}`);
  return exit.value;
};

describe("bunny.jsonc", () => {
  test("parses comments and trailing commas", async () => {
    const config = value(await run(parseConfig(FILE)));
    expect(entriesOf(config, "storage")?.assets).toEqual({ id: 5521, region: "DE", tier: "ssd" });
  });

  test("a databases entry says where its migrations are, a key deploy reads past", async () => {
    const config = value(
      await run(
        parseConfig(
          `{ "version": "2026-12-15", "name": "shop", "databases": { "main": { "id": "db_1", "migrations": "db/migrations" } } }`,
        ),
      ),
    );
    expect(entriesOf(config, "databases")?.main).toEqual({ id: "db_1", migrations: "db/migrations" });
    const resolved = value(await run(resolveEnvironment(config)));
    const declared = value(
      await Effect.runPromiseExit(
        declarations(resolved, { root: ".", env: {} }).pipe(Effect.provide(NodeServices.layer)),
      ),
    );
    expect(declared.find((declaration) => declaration.id === "databases.main")?.values).toEqual({});
    const typo = await run(
      parseConfig(`{ "version": "2026-12-15", "name": "shop", "databases": { "main": { "migration": "db" } } }`),
    );
    expect(Exit.isFailure(typo)).toBe(true);
  });

  test("rejects unknown keys, so typos don't silently do nothing", async () => {
    const exit = await run(parseConfig(`{ "version": "2026-12-15", "name": "shop", "storgae": {} }`));
    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("a version this CLI doesn't read is said before the shape is: an older one points at bunny migrate", async () => {
    const older = await run(parseConfig(`{ "version": "2026-05-11", "sites": { "name": "docs", "dir": "dist" } }`));
    expect(JSON.stringify(older)).toContain(
      "bunny.jsonc is version 2026-05-11, the format the released bunny CLI (v0.25 and earlier) writes. Run `bunny migrate`",
    );
    const newer = await run(parseConfig(`{ "version": "2099-01-01", "name": "shop" }`));
    expect(JSON.stringify(newer)).toContain("newer than this CLI reads");
  });

  test("an environment overrides fields but never inherits a top-level id", async () => {
    const config = value(await run(parseConfig(FILE)));
    const staging = value(await run(resolveEnvironment(config, "staging")));

    // storage.assets has its own staging id; pullzones.cdn has none, so it is created for staging.
    expect(staging.sections.storage?.assets).toEqual({ id: 6610, region: "DE", tier: "ssd" });
    expect(staging.sections.pullzones?.cdn).toEqual({ origin: { storage: "assets" } });
    expect(staging.envFile).toBe(".env.staging");
  });

  test("an unknown environment lists the known ones", async () => {
    const config = value(await run(parseConfig(FILE)));
    const exit = await run(resolveEnvironment(config, "prod"));
    expect(exit).toMatchObject({
      cause: { reasons: [{ error: { message: expect.stringContaining("Known: staging") } }] },
    });
  });
});

describe("declarations", () => {
  const declare = async (extra: Record<string, unknown>, env: Record<string, string> = {}, root = ".") => {
    const config = value(await run(resolveEnvironment(value(await run(parseConfig(FILE))))));
    const withExtra = { ...config, sections: { ...config.sections, ...(extra as Record<string, Entries>) } };

    return Effect.runPromiseExit(declarations(withExtra, { root, env }).pipe(Effect.provide(NodeServices.layer)));
  };
  const props = (
    exit: Exit.Exit<ReadonlyArray<{ id: string; values: Record<string, unknown> }>, unknown>,
    id: string,
  ) => value(exit).find((declaration) => declaration.id === id)?.values;

  test("${section.key.output} becomes a ref; other ${NAMES} come from the env file", async () => {
    const exit = await declare(
      {
        scripts: {
          api: { vars: { A: "${pullzones.cdn.url}", B: "${storage.assets.hostname}/${REGION}", C: "plain" } },
        },
      },
      { REGION: "de" },
    );
    expect(props(exit, "scripts.api")?.vars).toEqual({
      A: ref("pullzones.cdn", "url"),
      B: template([ref("storage.assets", "hostname"), "/de"]),
      C: "plain",
    });
  });

  test("a missing env var fails before anything is planned", async () => {
    const exit = await declare({ scripts: { api: { vars: { A: "${NOPE}" } } } });
    expect(JSON.stringify(exit)).toContain("${NOPE} isn't set in .env");
  });

  test("a secret written into bunny.jsonc is refused", async () => {
    const exit = await declare({ scripts: { api: { secrets: { STRIPE_KEY: "sk_live_123" } } } });
    expect(JSON.stringify(exit)).toContain("never the value itself");
  });

  test("a list of secret names reads each from the env file", async () => {
    const exit = await declare({ scripts: { api: { secrets: ["STRIPE_KEY"] } } }, { STRIPE_KEY: "sk" });
    expect(props(exit, "scripts.api")?.secrets).toEqual({ STRIPE_KEY: "sk" });
  });

  test("entry is read into the script's code, as it is", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bunny-deploy-"));
    await writeFile(join(dir, "script.js"), "export default `${greeting}`");
    const exit = await declare({ scripts: { api: { entry: "script.js" } } }, {}, dir);
    const [file] = (props(exit, "scripts.api")?.entry ?? []) as ReadonlyArray<{ path: string; bytes: Uint8Array }>;
    expect(file?.path).toBe("script.js");
    expect(new TextDecoder().decode(file?.bytes)).toBe("export default `${greeting}`");
  });
});

test("new ids are written back without touching comments", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bunny-deploy-"));
  const path = join(dir, "bunny.jsonc");
  await writeFile(path, FILE.replace(`"id": 98123, `, ""));

  await Effect.runPromise(
    writeId(path, ["environments", "staging", "pullzones", "cdn", "id"], 99001).pipe(
      Effect.provide(NodeServices.layer),
    ),
  );
  await Effect.runPromise(writeId(path, ["pullzones", "cdn", "id"], 98123).pipe(Effect.provide(NodeServices.layer)));

  const text = await readFile(path, "utf8");
  expect(text).toContain("// The shop");
  const config = value(await run(parseConfig(text)));
  expect(entriesOf(config, "pullzones")?.cdn?.id).toBe(98123);
  expect(entriesOf(config.environments?.staging, "pullzones")?.cdn?.id).toBe(99001);
});

describe("links", () => {
  const inDir = async () => {
    const dir = await mkdtemp(join(tmpdir(), "bunny-link-"));
    return { dir, file: join(dir, "bunny.jsonc") };
  };
  const live = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
    Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)) as Effect.Effect<A, never, never>);

  test("a link-only section holds ids, and deploy reads past it", async () => {
    const config = value(
      await run(parseConfig(`{ "version": "2026-12-15", "name": "shop", "sites": { "docs": { "id": 42 } } }`)),
    );
    expect(LINK_SECTIONS).toContain("sites");
    const resolved = value(await run(resolveEnvironment(config)));
    expect(Object.keys(resolved.sections)).not.toContain("sites");
    const bad = await run(parseConfig(`{ "version": "x", "name": "shop", "sites": { "docs": { "region": "DE" } } }`));
    expect(Exit.isFailure(bad)).toBe(true);
  });

  test("linkedIds lists the entries with an id; no file means no links", async () => {
    const { file } = await inDir();
    expect(await live(linkedIds("storage", file))).toEqual([]);
    await writeFile(file, FILE);
    expect(await live(linkedIds("storage", file))).toEqual([
      { key: "assets", id: 5521, entry: expect.objectContaining({ id: 5521 }) },
    ]);
    expect(await live(linkedIds("scripts", file))).toEqual([]);
  });

  test("linkEntry starts a file named after the directory, then adds to it", async () => {
    const { file } = await inDir();
    await live(linkEntry("sites", "docs", 42, file, "My Docs"));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      version: CONFIG_VERSION,
      name: "my-docs",
      sites: { docs: { id: 42 } },
    });
    await live(linkEntry("storage", "assets", 7, file));
    expect(JSON.parse(await readFile(file, "utf8")).storage).toEqual({ assets: { id: 7 } });
  });

  test("unlinkEntry drops the entries holding the id, keeping the rest and the comments", async () => {
    const { file } = await inDir();
    expect(await live(unlinkEntry("sites", 42, file))).toEqual([]);
    await writeFile(
      file,
      `{\n  // the project\n  "version": "${CONFIG_VERSION}",\n  "name": "shop",\n  "sites": { "docs": { "id": 42 }, "blog": { "id": 7 } }\n}\n`,
    );
    expect(await live(unlinkEntry("sites", 42, file))).toEqual(["docs"]);
    const text = await readFile(file, "utf8");
    expect(text).toContain("// the project");
    expect(await live(linkedIds("sites", file))).toEqual([{ key: "blog", id: 7, entry: { id: 7 } }]);
  });
});

describe("where a project's paths and variables come from", () => {
  const declared = async (entry: Record<string, unknown>, options: Partial<DeclareOptions> = {}) => {
    const parent = await mkdtemp(join(tmpdir(), "bunny-paths-"));
    const root = join(parent, "shop");
    await mkdir(root);
    await writeFile(join(parent, "shared.js"), "export default {}");
    await symlink(join(parent, "shared.js"), join(root, "linked.js"));
    const config = value(
      await run(parseConfig(JSON.stringify({ version: CONFIG_VERSION, name: "shop", scripts: { web: entry } }))),
    );
    const resolved = value(await run(resolveEnvironment(config)));
    return Effect.runPromiseExit(
      declarations(resolved, { root, env: {}, ...options }).pipe(Effect.provide(NodeServices.layer)),
    );
  };
  const message = (exit: Exit.Exit<unknown, unknown>) =>
    Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: { message?: string } }).error?.message : undefined;

  test("an entry file is inside the project, links followed", async () => {
    for (const entry of ["../shared.js", "linked.js"]) {
      expect(message(await declared({ entry }))).toContain(`scripts.web.entry: ${entry} isn't inside the project`);
    }
  });

  test("the variables read are collected, and a missing one says where it was looked for", async () => {
    const used = new Set<string>();
    value(await declared({ vars: { MODE: "${MODE}" } }, { env: { MODE: "live", OTHER: "x" }, used }));
    expect([...used]).toEqual(["MODE"]);
    expect(message(await declared({ secrets: ["KEY"] }, { envFrom: ".env" }))).toContain("isn't set in .env");
  });
});

describe("a script's assets directory", () => {
  /** A project with `index.js`, `public/` (a page, a dotfile, a link) and the scripts entry given. */
  const project = async (entry: Record<string, unknown>) => {
    const root = await mkdtemp(join(tmpdir(), "bunny-assets-"));
    await mkdir(join(root, "public", "img"), { recursive: true });
    await writeFile(join(root, "index.js"), "export default {}");
    await writeFile(join(root, "public", "index.html"), "<h1>hi</h1>");
    await writeFile(join(root, "public", ".env"), "SECRET=1");
    await symlink(join(root, "index.js"), join(root, "public", "img", "linked.js"));
    const resolved = value(
      await run(
        resolveEnvironment(
          value(
            await run(parseConfig(JSON.stringify({ version: CONFIG_VERSION, name: "shop", scripts: { web: entry } }))),
          ),
        ),
      ),
    );
    return Effect.runPromiseExit(declarations(resolved, { root, env: {} }).pipe(Effect.provide(NodeServices.layer)));
  };
  const message = (exit: Exit.Exit<unknown, unknown>) =>
    Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: { message?: string } }).error?.message : undefined;

  test("is listed, not read, with its links, and the binding beside it", async () => {
    const exit = await project({ entry: "index.js", assets: { directory: "public", binding: "my-assets" } });
    const [declared] = value(exit);
    const assets = declared?.values["assets.directory"] as { path: string; files: unknown; links: unknown };
    expect(assets.path.endsWith("/public")).toBe(true);
    // Dotfiles are listed: what the sync owns is the action's to say.
    expect(assets.files).toEqual([
      { path: ".env", size: 8 },
      { path: "img/linked.js", size: 17 },
      { path: "index.html", size: 11 },
    ]);
    expect(assets.links).toEqual(["img/linked.js"]);
    expect(declared?.values["assets.binding"]).toBe("my-assets");
  });

  test("has to be a directory inside the project that doesn't hold the script's entry", async () => {
    expect(message(await project({ assets: { directory: "../elsewhere" } }))).toMatch(
      /^scripts\.web\.assets\.directory: \.\.\/elsewhere isn't inside the project/,
    );
    expect(message(await project({ assets: { directory: "." } }))).toBe(
      "scripts.web.assets.directory: the project itself would be published: name a directory inside it",
    );
    expect(message(await project({ entry: "public/index.html", assets: { directory: "public" } }))).toBe(
      "scripts.web.assets.directory: public holds public/index.html (entry), which would be published with it",
    );
    expect(message(await project({ assets: { directory: "missing" } }))).toBe(
      "scripts.web.assets.directory: missing doesn't exist",
    );
    expect(message(await project({ assets: { directory: "index.js" } }))).toBe(
      "scripts.web.assets.directory: index.js isn't a directory",
    );
  });
});
