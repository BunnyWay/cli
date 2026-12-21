/**
 * An Edge Script's assets: what lands on the account, pinned to the released
 * CLI's bytes (BunnyWay/cli, `scripts deploy` with `scripts.assets`), and the
 * deploy over in-memory ports.
 */
import { createHash } from "node:crypto";
import {
  type ApiCall,
  ApiRejected,
  accountInMemory,
  apiFake,
  type FilesCall,
  filesInMemory,
  type Invocation,
} from "@bunny.net/catalogue";
import { Effect, Exit, Layer } from "effect";
import { describe, expect, test } from "vitest";
import { localFileInMemory } from "../kernel/ports/index.ts";
import { markerBytes, ruleBody, rulePlan, servesZone, standingOf } from "./mapping/assets.ts";
import { bindingProblem, derivedZoneName, ownsPath, syncPlan } from "./model/assets.ts";
import { deployAssets } from "./usecases/assets.ts";

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex").toUpperCase();

describe("what lands on the account", () => {
  test("the zone's name: sz-, 8 hex of the account's SHA-256, the script's name as a slug", () => {
    expect(derivedZoneName(sha("acct-1"), "My API!")).toBe(`sz-${sha("acct-1").slice(0, 8).toLowerCase()}-my-api`);
    // Cut to 40, then trimmed of hyphens; nothing left is no name.
    expect(derivedZoneName("ABCDEF0123", `${"a".repeat(39)}-b`)).toBe(`sz-abcdef01-${"a".repeat(39)}`);
    expect(derivedZoneName("ABCDEF0123", "!!!")).toBeUndefined();
    expect(bindingProblem("assets/2")).toBeDefined();
    expect(bindingProblem("my-assets")).toBeUndefined();
  });

  test("the marker: one line, no spaces, read strictly", () => {
    expect(new TextDecoder().decode(markerBytes(12))).toBe('{"version":1,"script":12}\n');
    expect(standingOf(undefined, 12)).toEqual({ kind: "unmarked" });
    expect(standingOf(markerBytes(12), 12)).toEqual({ kind: "ours" });
    expect(standingOf(markerBytes(13), 12)).toEqual({ kind: "another", script: 13 });
    const text = (value: string) => new TextEncoder().encode(value);
    expect(standingOf(text('{"version":1,"script":12,"x":1}'), 12)).toEqual({ kind: "unreadable" });
    expect(standingOf(text('{"version":2,"script":12}'), 12)).toEqual({ kind: "unreadable" });
    expect(standingOf(text("not json"), 12)).toEqual({ kind: "unreadable" });
  });

  test("the sync owns no dotted path but .well-known's", () => {
    expect(ownsPath("index.html")).toBe(true);
    expect(ownsPath(".well-known/security.txt")).toBe(true);
    expect(ownsPath(".bunny/assets.json")).toBe(false);
    expect(ownsPath("img/.DS_Store")).toBe(false);
    expect(ownsPath(".well-known/.hidden")).toBe(false);
  });

  test("the sync plan: unchanged by size and checksum, folded names kept", () => {
    const plan = syncPlan(
      [
        { path: "a.txt", size: 1, sha256: "A" },
        { path: "b.txt", size: 1, sha256: "B" },
        { path: "Docs/x.md", size: 1, sha256: "X" },
      ],
      [
        { path: "a.txt", size: 1, checksum: "A" },
        { path: "b.txt", size: 1 },
        { path: "old.txt", size: 3 },
        { path: "A.TXT", size: 1 },
        { path: "docs", size: 1 },
      ],
    );
    expect(plan.unchanged.map((file) => file.path)).toEqual(["a.txt"]);
    // No stored checksum: sent again.
    expect(plan.upload.map((file) => file.path)).toEqual(["b.txt", "Docs/x.md"]);
    expect(plan.remove).toEqual(["old.txt"]);
    expect(plan.keptForFolding).toEqual(["A.TXT"]);
    expect(plan.keptAsDirectory).toEqual(["docs"]);
  });

  test("the rules' bodies are the released CLI's", () => {
    expect(ruleBody("notFound", { id: 12, name: "api" })).toEqual({
      ActionType: "RunEdgeScript",
      ActionParameter1: "12",
      ActionParameter2: "api",
      Triggers: [{ Type: "StatusCode", PatternMatches: ["404"], PatternMatchingType: "MatchAny" }],
      ExtraActions: [{ ActionType: "RetryOrigin" }],
      TriggerMatchingType: "MatchAny",
      Description: "",
      Enabled: true,
    });
    expect(ruleBody("post", { id: 12, name: "api" }, "g")).toMatchObject({
      Guid: "g",
      Triggers: [{ Type: "RequestMethod", PatternMatches: ["POST"] }],
    });
  });

  test("rules are found by shape: kept, updated, taken over, or refused", () => {
    const guid = "0b6c2f1e-1111-4222-8333-944455556666";
    // As `pullzones.get` answers: numbers.
    const rule = (overrides: Record<string, unknown> = {}) => ({
      Guid: guid,
      ActionType: 21,
      ActionParameter1: "12",
      ActionParameter2: "api",
      Triggers: [{ Type: 8, PatternMatches: ["404"], PatternMatchingType: 0 }],
      ExtraActions: [{ ActionType: 24 }],
      TriggerMatchingType: 0,
      Description: "",
      Enabled: true,
      ...overrides,
    });
    const script = { id: 12, name: "api" };
    expect(rulePlan([], "notFound", script)).toEqual({ kind: "notFound", action: "add" });
    expect(rulePlan([rule()], "notFound", script)).toEqual({ kind: "notFound", action: "keep" });
    // The POST rule isn't the 404 one.
    expect(rulePlan([rule()], "post", script)).toEqual({ kind: "post", action: "add" });
    expect(rulePlan([rule({ Enabled: false })], "notFound", script)).toEqual({
      kind: "notFound",
      action: "update",
      guid,
    });
    // A description makes it not exact: the released CLI writes none.
    expect(rulePlan([rule({ Description: "mine" })], "notFound", script).action).toBe("update");
    expect(rulePlan([rule({ ActionParameter1: "7" })], "notFound", script)).toEqual({
      kind: "notFound",
      action: "update",
      guid,
      takesOver: 7,
    });
    expect(rulePlan([rule({ ActionParameter1: "7", ReadOnly: true })], "notFound", script).action).toBe("refuse");
    expect(rulePlan([rule({ Guid: "nope" })], "notFound", script).action).toBe("refuse");
  });

  test("a pull zone serves the zone only with origin type 2 and its id", () => {
    expect(servesZone({ OriginType: 2, StorageZoneId: 5 }, 5)).toBe(true);
    expect(servesZone({ OriginType: 4, StorageZoneId: 5 }, 5)).toBe(false);
    expect(servesZone({ OriginType: 2, StorageZoneId: 6 }, 5)).toBe(false);
  });
});

// The deploy -----------------------------------------------------------------

const ACCOUNT = "acct-1";
const ZONE = `sz-${sha(ACCOUNT).slice(0, 8).toLowerCase()}-api`;
const script = { id: 12, name: "api", pullZone: 77 };
const zoneWire = (name = ZONE) => ({
  Id: 5,
  Name: name,
  Region: "DE",
  StorageHostname: "storage.bunnycdn.com",
  Password: "pw",
  Deleted: false,
});
const scriptRule = (pattern: "404" | "POST", runs = "12") => ({
  Guid: pattern === "404" ? "0b6c2f1e-1111-4222-8333-944455556666" : "0b6c2f1e-1111-4222-8333-944455557777",
  ActionType: 21,
  ActionParameter1: runs,
  ActionParameter2: "api",
  Triggers: [{ Type: pattern === "404" ? 8 : 9, PatternMatches: [pattern], PatternMatchingType: 0 }],
  ExtraActions: [{ ActionType: 24 }],
  TriggerMatchingType: 0,
  Description: "",
  Enabled: true,
});

interface World {
  /** The account's zones, as the listing answers. */
  readonly zones?: ReadonlyArray<ReturnType<typeof zoneWire>>;
  readonly pullZone?: Record<string, unknown>;
  /** Stored files, keyed `path`, with their checksums. */
  readonly stored?: Record<string, string>;
  readonly marker?: string;
  /** Local files under `public`. */
  readonly local?: Record<string, string>;
  readonly links?: ReadonlyArray<string>;
  readonly binding?: string;
  readonly force?: boolean;
}

const run = async (world: World) => {
  const calls: Array<ApiCall> = [];
  const filesCalls: Array<FilesCall> = [];
  const store = new Map<string, Uint8Array>();
  const checksums = new Map<string, string>();
  const zoneName = world.zones?.[0]?.Name ?? world.binding ?? ZONE;
  for (const [path, text] of Object.entries(world.stored ?? {})) {
    store.set(`${zoneName}/${path}`, new TextEncoder().encode(text));
    checksums.set(`${zoneName}/${path}`, sha(text));
  }
  if (world.marker !== undefined) store.set(`${zoneName}/.bunny/assets.json`, new TextEncoder().encode(world.marker));
  const local = new Map(
    Object.entries(world.local ?? {}).map(([path, text]) => [`public/${path}`, new TextEncoder().encode(text)]),
  );
  const answer = (command: string, invocation: Invocation) => {
    switch (command) {
      case "storage.zones.list":
        return { Items: world.zones ?? [] };
      case "storage.zones.get":
        return zoneWire(zoneName);
      case "storage.zones.create":
        return { ...zoneWire(String((invocation.body as { Name: string }).Name)) };
      case "pullzones.get":
        return { Id: 77, Name: "api", OriginType: 4, EdgeScriptId: 12, EdgeRules: [], ...world.pullZone };
      case "pullzones.update":
      case "pullzones.edge-rules.upsert":
        return {};
      default:
        return undefined;
    }
  };
  const layer = Layer.mergeAll(
    apiFake((command, invocation) => {
      const value = answer(command, invocation);
      return value === undefined
        ? Effect.fail(new ApiRejected({ operation: command, status: 404, reason: "Not found" }))
        : Effect.succeed(value);
    }, calls),
    accountInMemory(ACCOUNT),
    filesInMemory(store, filesCalls, undefined, checksums),
    localFileInMemory(local),
  );
  const exit = await Effect.runPromiseExit(
    deployAssets(script, {
      directory: {
        path: "public",
        files: Object.entries(world.local ?? {}).map(([path, text]) => ({ path, size: text.length })),
        ...(world.links ? { links: world.links } : {}),
      },
      ...(world.binding ? { binding: world.binding } : {}),
      force: world.force ?? false,
    }).pipe(Effect.provide(layer)),
  );
  const writes = calls.filter((call) => !/\.(get|list)$/.test(call.command));
  return {
    exit,
    store,
    writes: writes.map(({ command, invocation }) => [command, invocation.body]),
    files: filesCalls
      .filter((call) => call.method === "put" || call.method === "remove")
      .map((call) => `${call.method} ${call.key}`),
  };
};

const failure = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit)
    ? (exit.cause.reasons[0] as { error?: { message?: string; hint?: string } } | undefined)?.error
    : undefined;

describe("deploying a script's assets", () => {
  const site = {
    "index.html": "<h1>hi</h1>",
    "img/logo.svg": "<svg/>",
    ".env": "SECRET=1",
    ".well-known/security.txt": "x",
  };

  test("a first deploy stops, without --force, saying what it would do", async () => {
    const { exit, writes, files } = await run({ local: site });
    expect(failure(exit)?.message).toBe(
      [
        "This deploy needs a confirmation. It would:",
        `  create the storage zone ${ZONE}`,
        `  point pull zone api at the storage zone ${ZONE}, in place of its origin`,
      ].join("\n"),
    );
    expect(failure(exit)?.hint).toBe("Pass --force to go ahead.");
    expect([writes, files]).toEqual([[], []]);
  });

  test("with --force: the zone in DE, the marker first, the files, then the pull zone's origin and two rules", async () => {
    const { exit, writes, files, store } = await run({ local: site, force: true });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(writes).toEqual([
      ["storage.zones.create", { Name: ZONE, Region: "DE" }],
      ["pullzones.update", { OriginType: "StorageZone", StorageZoneId: 5 }],
      ["pullzones.edge-rules.upsert", ruleBody("notFound", script)],
      ["pullzones.edge-rules.upsert", ruleBody("post", script)],
    ]);
    // The marker before any file; dotfiles stay behind, but for .well-known.
    expect(files[0]).toBe(`put ${ZONE}/.bunny/assets.json`);
    expect(files.slice(1).sort()).toEqual([
      `put ${ZONE}/.well-known/security.txt`,
      `put ${ZONE}/img/logo.svg`,
      `put ${ZONE}/index.html`,
    ]);
    expect(new TextDecoder().decode(store.get(`${ZONE}/.bunny/assets.json`))).toBe('{"version":1,"script":12}\n');
    expect(Exit.isSuccess(exit) && exit.value).toMatchObject({
      storageZone: { id: 5, name: ZONE, created: true },
      pullZone: { id: 77, originChanged: true },
      uploaded: 3,
      removed: 0,
      unchanged: 0,
    });
  });

  test("a second deploy asks nothing: unchanged files stay, old ones go, the marker and the dotfiles stay", async () => {
    const { exit, writes, files } = await run({
      zones: [zoneWire()],
      pullZone: { OriginType: 2, StorageZoneId: 5, EdgeRules: [scriptRule("404"), scriptRule("POST")] },
      marker: '{"version":1,"script":12}\n',
      stored: { "index.html": "<h1>old</h1>", "img/logo.svg": "<svg/>", "old.css": "x", ".config": "kept" },
      local: { "index.html": "<h1>hi</h1>", "img/logo.svg": "<svg/>" },
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(writes).toEqual([]);
    expect(files).toEqual([`put ${ZONE}/index.html`, `remove ${ZONE}/old.css`]);
    expect(Exit.isSuccess(exit) && exit.value).toMatchObject({ uploaded: 1, removed: 1, unchanged: 1 });
  });

  test("a zone marked for another script, or with a marker that can't be read, is refused even with --force", async () => {
    const another = await run({
      zones: [zoneWire()],
      marker: '{"version":1,"script":99}\n',
      local: site,
      force: true,
    });
    expect(failure(another.exit)?.message).toBe(
      `The storage zone ${ZONE} holds the assets of script 99 (.bunny/assets.json)`,
    );
    const garbled = await run({ zones: [zoneWire()], marker: "{", local: site, force: true });
    expect(failure(garbled.exit)?.message).toContain("can't be read");
    expect([...another.files, ...garbled.files]).toEqual([]);
  });

  test("a rule running another script, and a zone with files and no marker, are asked about", async () => {
    const { exit } = await run({
      zones: [zoneWire("mine")],
      binding: "mine",
      pullZone: { OriginType: 2, StorageZoneId: 5, EdgeRules: [scriptRule("404", "7")] },
      stored: { "x.txt": "x" },
      local: site,
    });
    expect(failure(exit)?.message).toBe(
      [
        "This deploy needs a confirmation. It would:",
        "  sync into the storage zone mine, which holds 1 files and isn't marked for this script",
        "  make the 404 rule of pull zone api run this script, where it runs script 7",
      ].join("\n"),
    );
  });

  test("a symbolic link in the directory stops it before anything is read", async () => {
    const { exit, files } = await run({ local: site, links: ["img/logo.svg"], force: true });
    expect(failure(exit)?.message).toBe("public/img/logo.svg is a symbolic link");
    expect(files).toEqual([]);
  });

  test("a script without a pull zone has nothing to serve its assets", async () => {
    const exit = await Effect.runPromiseExit(
      deployAssets({ id: 12, name: "api" }, { directory: { path: "public", files: [] }, force: true }).pipe(
        Effect.provide(
          Layer.mergeAll(
            apiFake(() => Effect.die("unreached")),
            accountInMemory(),
            filesInMemory(new Map()),
            localFileInMemory(new Map()),
          ),
        ),
      ),
    );
    expect(failure(exit)?.message).toBe("api has no pull zone, so nothing can serve its assets");
  });
});
