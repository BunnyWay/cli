import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Scenario } from "../harness/scenario.ts";
import { snapshotPaths, wantsJson } from "../harness/snapshot.ts";
import { SCENARIOS } from "../scenarios/index.ts";
import { PASCAL_DOCUMENTS } from "../scenarios/pascal-documents.ts";
import {
  DROPPED,
  documentOf,
  instant,
  mapRelease,
  mapScript,
  mapShow,
  mapStats,
  statsInstant,
  toTarget,
} from "./mapping.ts";
import { DOCUMENTS, utcInstant } from "./schemas.ts";

const TARGETS_DIR = join(import.meta.dir, "__snapshots__");

const ADDED_LATER =
  "Added with its command, after the targets were written. Its document is held to its schema by the test of every migrated document below.";

const DOCUMENT_ADDED_LATER =
  "The scenario is older than the targets; its command printed no document until it moved. Its document is held to its schema by the test of every migrated document below.";

const ADDED_WITH_THE_RECORDING =
  "Added when the fake API was aligned with a recording, after the targets were written: the answer it prints did not exist in the fake before. Its document is held to its schema by the test of every migrated document below.";

const ERROR_UNTIL_THE_FILE =
  "Its run ended in an error while `create` wrote the link file, and prints the document since 2026-12-04, when `create` began to record in `bunny.jsonc` instead. No target was written for it: a target pins the old command's document, and the old command never reached this one. Its document is held to its schema by the test of every migrated document below.";

/**
 * D1 scenarios with no target document, and why. Everything else that
 * declares D1 and prints JSON has one.
 */
const NO_TARGET: Record<string, string> = {
  "stats/zoned-date-json": ADDED_LATER,
  "create/answer-200-json": ADDED_LATER,
  "create/domain-no-zone-json": ADDED_LATER,
  "create/domain-add-500-json": ADDED_LATER,
  "create/domain-zone-unread-json": ADDED_LATER,
  "create/domain-add-text-answer-json": ADDED_LATER,
  "create/domain-json-at-terminal": ADDED_LATER,
  "create/link-not-json": ADDED_LATER,
  "create/zone-name-without-zone-json": ADDED_LATER,
  "create/domain-zone-drift-json": ADDED_LATER,
  "create/through-symlink": ERROR_UNTIL_THE_FILE,
  "create/state-directory-is-a-file": ERROR_UNTIL_THE_FILE,
  "create/config-no-id-state-directory-is-a-file": ERROR_UNTIL_THE_FILE,
  "create/config-defaults-json": ADDED_LATER,
  "create/type-from-manifest-no-link-json": ADDED_LATER,
  "init/install-fails-json": ADDED_LATER,
  "docs/json": DOCUMENT_ADDED_LATER,
  "stats/not-hourly": ADDED_LATER,
  "stats/quiet-json": ADDED_WITH_THE_RECORDING,
  "stats/quiet-hourly-json": ADDED_WITH_THE_RECORDING,
  "show/unreadable-zone-json": ADDED_LATER,
  "show/zone-outside-the-spec-json": ADDED_LATER,
};

/**
 * Scenarios whose command has migrated: the snapshot's document equals the
 * target. Empty until the first command moves; an entry never leaves.
 *
 * One exception, 2026-12-04: `create/relinks-without-terminal` left, with
 * its target. `create` no longer replaces a link to another script: it
 * refuses before creating, so the scenario prints an error, and a target
 * is parsed as the command's document and cannot hold one. The owner,
 * asked whether to delete the target: "Yes, delete it".
 */
const REACHED: ReadonlyArray<string> = [
  "list/json",
  "list/alias-ls",
  "stats/json",
  "stats/linked",
  "stats/date-range-json",
  "stats/hourly-json",
  "stats/no-traffic-json",
  "show/json",
  "show/linked",
  "show/linked-from-subdirectory",
  "show/bare-script-json",
  "show/dns-script-json",
  "show/several-pull-zones",
  "deployments-list/json",
  "deployments-list/alias-ls",
  "deployments-list/linked",
  "deployments-list/first-page-only",
  "domains-list/json",
  "domains-list/alias-ls-linked",
  "domains-list/hidden-hostnames-alias",
  "domains-list/pull-zone-chosen",
  "domains-list/http01-zone-json",
  "create/standalone-json",
  "create/middleware-json",
  "create/name-from-directory",
  "create/type-from-manifest",
  "create/no-pull-zone-no-link",
  "create/pull-zone-name",
  "create/name-taken-json",
  "create/domain-json",
  "create/domain-fails-json",
  "create/verbose-domain",
  "create/json-at-terminal",
  "init/defaults-json",
  "init/middleware-template",
  "init/custom-repo-no-terminal-json",
  "init/custom-repo-asked-under-json",
  "init/deploy-json",
  "init/deploy-fails-json",
];

const targeted = SCENARIOS.filter(
  (scenario) =>
    scenario.declared?.includes("D1") &&
    wantsJson(scenario.args) &&
    documentOf(scenario) !== undefined &&
    !(scenario.id in NO_TARGET),
);

const targetPath = (id: string) => join(TARGETS_DIR, `${id}.target.snap`);

function readTarget(id: string): {
  document: string;
  origin: string;
  json: unknown;
} {
  const text = readFileSync(targetPath(id), "utf-8");
  const split = text.indexOf("\n\n");
  const header = text.slice(0, split);
  return {
    document: /^document: (.+)$/m.exec(header)?.[1] ?? "",
    origin: /^origin: (.+)$/m.exec(header)?.[1] ?? "",
    json: JSON.parse(text.slice(split)),
  };
}

/** The JSON document and the process log of a scenario's snapshot. */
function snapshot(id: string): { json: unknown; installRan: boolean } {
  const text = readFileSync(snapshotPaths(id).feature, "utf-8");
  const marker = "json document, keys sorted:\n";
  const json = JSON.parse(text.slice(text.indexOf(marker) + marker.length));
  return { json, installRan: /^ {2}\S+ install \|/m.test(text) };
}

/** Whether a dependency install runs and exits 0 in the run the target describes. */
function installed(scenario: Scenario, installRan: boolean): boolean {
  const custom = scenario.args.some(
    (arg) => arg === "--template-repo" || arg === "--repo",
  );
  // D4: under JSON a custom repository is neither asked about nor installed.
  if (custom && !scenario.args.includes("--install")) return false;
  return installRan && (scenario.installExitCode ?? 0) === 0;
}

/** What `show --output json` printed before the move: the API's own body. The reference mapping is exercised on it. */
const showBefore = (): Record<string, unknown> =>
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "fixtures", "show-before.json"),
      "utf-8",
    ),
  );

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, entry]) => [key, sorted(entry)]),
        )
      : value;

// One-time derivation of the targets that are not written by hand. It never
// overwrites: the scope check fails on any change to a target.
if (process.env.WRITE_SNAPSHOT_TARGETS === "1") {
  for (const scenario of targeted) {
    const path = targetPath(scenario.id);
    if (existsSync(path)) continue;
    const { json, installRan } = snapshot(scenario.id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      `${[
        `target: ${scenario.id}`,
        `document: ${documentOf(scenario)}`,
        "origin: derived once by the reference mapping from the record of today's output; the mapping is checked against the targets written by hand",
        "",
        JSON.stringify(
          sorted(toTarget(scenario, json, installed(scenario, installRan))),
          null,
          2,
        ),
      ].join("\n")}\n`,
    );
  }
}

describe("target documents (D1)", () => {
  test("every redefined document has scenarios, and hand-written targets anchor each one", () => {
    const byDocument = new Map<string, string[]>();
    for (const scenario of targeted) {
      const { document, origin } = readTarget(scenario.id);
      expect(document).toBe(documentOf(scenario) ?? "");
      if (origin.startsWith("written by hand")) {
        byDocument.set(document, [
          ...(byDocument.get(document) ?? []),
          scenario.id,
        ]);
      }
    }
    // `list` is anchored through `show`: a test below ties its items to the hand-written show document.
    expect([...byDocument.keys()].sort()).toEqual([
      "create",
      "deployments list",
      "domains list",
      "init",
      "show",
      "stats",
    ]);
  });

  for (const scenario of targeted) {
    test(`${scenario.id}: the target is valid, and the snapshot either maps to it or has reached it`, () => {
      const target = readTarget(scenario.id);
      const schema = DOCUMENTS[documentOf(scenario) as keyof typeof DOCUMENTS];
      const parsed = schema.safeParse(target.json);
      expect(parsed.error?.issues ?? []).toEqual([]);

      const { json, installRan } = snapshot(scenario.id);
      const reached = Bun.deepEquals(sorted(json), sorted(target.json), true);
      expect(reached).toBe(REACHED.includes(scenario.id));
      if (!reached) {
        expect(
          sorted(toTarget(scenario, json, installed(scenario, installRan))),
        ).toEqual(sorted(target.json));
      }
    });
  }

  test("every document a migrated command prints fits its schema, target or not", () => {
    const migrated = [
      "list",
      "show",
      "stats",
      "deployments list",
      "domains list",
      "create",
      "deploy",
      "delete",
      "init",
      "docs",
    ];
    const checked: string[] = [];
    for (const scenario of SCENARIOS) {
      const document = documentOf(scenario);
      if (document === undefined || !migrated.includes(document)) continue;
      if (!wantsJson(scenario.args)) continue;
      const { json } = snapshot(scenario.id);
      // An error document is not the command's document.
      if (json !== null && typeof json === "object" && "error" in json)
        continue;
      const parsed = DOCUMENTS[document].safeParse(json);
      expect([scenario.id, parsed.error?.issues ?? []]).toEqual([
        scenario.id,
        [],
      ]);
      checked.push(scenario.id);
    }
    expect(checked).toContain("show/unreadable-zone-json");
    expect(checked).toContain("deployments-list/limit-across-pages");
    expect(checked).toContain("stats/zoned-date-json");
    expect(checked).toContain("domains-list/http01-zone-json");
    expect(checked).toContain("init/install-flag-json");
    expect(checked).toContain("docs/json");
    // A deploy that created its script, and one that did not: the key is there for the first alone.
    expect(checked).toContain("deploy/create-forced-json");
    expect(checked).toContain("deploy/configured-json");
    // A deploy with assets: the three keys of a sync.
    expect(checked).toContain("deploy/assets-first-forced");
    // A deletion in a project whose file named the script, with the id taken out and with it held, and one in a project with no file.
    expect(checked).toContain("delete/config-json");
    expect(checked).toContain("delete/config-id-held-json");
    expect(checked).toContain("delete/force-json");
    // The link beside the file: gone, gone with the id, and there and not removed.
    expect(checked).toContain("delete/config-merged-json");
    expect(checked).toContain("delete/config-both-name-it-json");
    expect(checked).toContain(
      "delete/config-link-is-a-directory-id-typed-json",
    );
    expect(checked.length).toBeGreaterThan(20);
  });

  test("a scenario without a target says why, and still declares D1", () => {
    for (const id of Object.keys(NO_TARGET)) {
      const scenario = SCENARIOS.find((candidate) => candidate.id === id);
      expect(scenario?.declared).toContain("D1");
      expect(existsSync(targetPath(id))).toBe(false);
    }
  });

  test("a `list` item is the `show` document without variables and hostnames", () => {
    const list = readTarget("list/json").json as Array<{ Id: number }>;
    const {
      Variables: _v,
      Hostnames: _h,
      ...script
    } = readTarget("show/json").json as Record<string, unknown>;
    expect(sorted(list.find((item) => item.Id === 1001))).toEqual(
      sorted(script),
    );
    expect(list.map((item) => item.Id)).toEqual([1001, 1002, 1003]);
  });

  test("no target prints what D1 stops printing", () => {
    for (const scenario of targeted) {
      const text = readFileSync(targetPath(scenario.id), "utf-8");
      for (const key of [...DROPPED.script, ...DROPPED.release]) {
        expect(text).not.toContain(`"${key}"`);
      }
      expect(text).not.toContain("CANARY");
    }
  });

  test("`create` and `init`: every key but the type is unchanged", () => {
    for (const scenario of targeted) {
      const document = documentOf(scenario);
      if (document !== "create" && document !== "init") continue;
      const { json } = snapshot(scenario.id);
      const { scriptType: _old, ...before } = json as Record<string, unknown>;
      const {
        Type: _new,
        DependenciesInstalled: _added,
        ...after
      } = readTarget(scenario.id).json as Record<string, unknown>;
      if (REACHED.includes(scenario.id)) continue;
      expect(sorted(after)).toEqual(sorted(before));
    }
  });
});

describe("PascalCase keys (D29)", () => {
  const keysOf = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.flatMap(keysOf)
      : value !== null && typeof value === "object"
        ? Object.entries(value).flatMap(([key, held]) => [key, ...keysOf(held)])
        : [];
  // Either spelling: an error printed with the family's keys must read as an error here, and fail below.
  const isError = (json: unknown): boolean =>
    json !== null &&
    typeof json === "object" &&
    !Array.isArray(json) &&
    ("error" in json || "Error" in json);
  const underJson = SCENARIOS.filter(
    (scenario) => scenario.args[0] === "scripts" && wantsJson(scenario.args),
  );

  test("the list of scenarios that print a document of the family is the snapshots', both ways", () => {
    const printing = underJson
      .filter((scenario) => {
        const { json } = snapshot(scenario.id);
        return !isError(json) && keysOf(json).length > 0;
      })
      .map((scenario) => scenario.id);
    expect([...PASCAL_DOCUMENTS].sort()).toEqual(printing.sort());
    expect(printing.length).toBeGreaterThan(100);
  });

  test("every key of a document starts with a capital, at every depth, and every key of an error document does not", () => {
    for (const scenario of underJson) {
      const { json } = snapshot(scenario.id);
      const wrong = keysOf(json).filter((key) =>
        isError(json) ? /^[A-Z]/.test(key) : !/^[A-Z]/.test(key),
      );
      expect([scenario.id, wrong]).toEqual([scenario.id, []]);
    }
  });

  test("D29 is declared on the listed scenarios and on no other, of any command and in any format", () => {
    const declaring = SCENARIOS.filter((scenario) =>
      scenario.declared?.includes("D29"),
    ).map((scenario) => scenario.id);
    expect(declaring.sort()).toEqual([...PASCAL_DOCUMENTS].sort());
  });
});

describe("the reference mapping", () => {
  test("an old key that is neither renamed nor dropped fails: a field the API adds cannot slip through", () => {
    const json = showBefore();
    expect(() => mapScript({ ...(json as object), NewField: 1 })).toThrow(
      /NewField/,
    );
    expect(() => mapRelease({ Id: 1, Surprise: true })).toThrow(/Surprise/);
  });

  test("a swapped field is caught: the fixtures give every field a distinct value", () => {
    const json = showBefore();
    const swapped = {
      ...(json as Record<string, unknown>),
      DefaultHostname: (json as Record<string, unknown>).SystemHostname,
      SystemHostname: (json as Record<string, unknown>).DefaultHostname,
    };
    const target = readTarget("show/json").json as Record<string, unknown>;
    expect(mapScript(swapped).DefaultHostname).not.toBe(target.DefaultHostname);
    const values = Object.values(
      mapScript(json as Record<string, unknown>),
    ).filter((value) => typeof value === "string" || typeof value === "number");
    expect(new Set(values).size).toBe(values.length);
  });

  // Every targeted scenario has reached its target, so no test above runs the mapping on a snapshot any more. These hold it to the schemas on old documents: the one kept as a fixture, and ones written here in the old commands' form.
  test("the old `show` document maps to one the schema takes, with the keys of the target at every depth", () => {
    const mapped = mapShow(showBefore());
    expect(DOCUMENTS.show.safeParse(mapped).error?.issues ?? []).toEqual([]);
    const keys = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(keys)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value)
                .sort(([a], [b]) => (a < b ? -1 : 1))
                .map(([key, held]) => [key, keys(held)]),
            )
          : typeof value;
    expect(keys(mapped)).toEqual(keys(readTarget("show/json").json));
  });

  test("an old release, an old statistics body and the old `create` and `init` documents map to ones their schemas take", () => {
    const release = mapRelease({
      Id: 3004,
      Uuid: "release-uuid-3004",
      Status: 0,
      Author: "Dana Draft",
      AuthorEmail: null,
      Note: "never published",
      CommitSha: "sha-3004",
      DateReleased: "2026-03-04T04:00:00",
      DatePublished: "0001-01-01T00:00:00",
      Code: "dropped",
      Deleted: false,
    });
    expect(
      DOCUMENTS["deployments list"].safeParse([release]).error?.issues ?? [],
    ).toEqual([]);
    expect(release).toMatchObject({ Status: "archived", PublishedAt: null });
    expect(mapRelease({ Id: 1, Status: 1 }).Status).toBe("live");

    const stats = mapStats(
      {
        TotalRequestsServed: 350,
        TotalCpuUsed: 712,
        AverageCpuTimePerExecution: 2,
        TotalMonthlyCost: 0.5,
        RequestsServedChart: { "2026-03-01T00:00:00Z": 100 },
        AverageCpuTimeChart: {},
        TotalCpuTimeChart: { "2026-03-02T00:00:00Z": 7 },
      },
      ["scripts", "stats", "1001", "--from", "2026-03-01", "--hourly"],
    );
    expect(DOCUMENTS.stats.safeParse(stats).error?.issues ?? []).toEqual([]);
    expect(stats).toMatchObject({
      From: "2026-03-01T00:00:00.000Z",
      To: null,
      Hourly: true,
      Buckets: [
        {
          Time: "2026-03-01T00:00:00Z",
          Requests: 100,
          AverageCpuTimeMs: null,
          TotalCpuTimeMs: null,
        },
        {
          Time: "2026-03-02T00:00:00Z",
          Requests: null,
          AverageCpuTimeMs: null,
          TotalCpuTimeMs: 7,
        },
      ],
    });

    const scenario = (id: string) => {
      const found = SCENARIOS.find((candidate) => candidate.id === id);
      if (found === undefined) throw new Error(`no scenario ${id}`);
      return found;
    };
    const created = toTarget(
      scenario("create/domain-json"),
      {
        id: 9001,
        name: "my-script",
        scriptType: 2,
        hostname: "https://my-script.test",
        linked: true,
        customDomain: { hostname: "shop.example.net", cnameTarget: null },
      },
      false,
    );
    expect(DOCUMENTS.create.safeParse(created).error?.issues ?? []).toEqual([]);
    expect(created).toMatchObject({
      Type: "middleware",
      CustomDomain: { Hostname: "shop.example.net", CnameTarget: null },
    });
    const made = toTarget(
      scenario("init/deploy-json"),
      {
        directory: "my-script",
        scriptType: 1,
        template: "Empty",
        githubActions: false,
        script: { id: 9001, name: "my-script" },
      },
      true,
    );
    expect(DOCUMENTS.init.safeParse(made).error?.issues ?? []).toEqual([]);
    expect(made).toMatchObject({
      Type: "standalone",
      DependenciesInstalled: true,
      Script: { Id: 9001, Name: "my-script" },
    });
  });

  test("dates: no zone is UTC, an offset is converted, extra digits are cut to milliseconds, the zero date is null", () => {
    // Every input is turned into a zoned string before it is parsed, so the machine's zone cannot matter.
    expect(instant("2026-03-04T05:06:07.891")).toBe("2026-03-04T05:06:07.891Z");
    expect(instant("2026-03-04T05:06:07")).toBe("2026-03-04T05:06:07.000Z");
    expect(instant("2026-03-04T05:06:07+02:00")).toBe(
      "2026-03-04T03:06:07.000Z",
    );
    expect(instant("2026-03-04T05:06:07Z")).toBe("2026-03-04T05:06:07.000Z");
    expect(instant("2026-01-02T03:04:05.1234567Z")).toBe(
      "2026-01-02T03:04:05.123Z",
    );
    expect(instant("0001-01-01T00:00:00")).toBeNull();
    expect(instant(null)).toBeNull();
    expect(statsInstant("2026-05-01")).toBe("2026-05-01T00:00:00.000Z");
    expect(statsInstant("2026-05-01T10:00")).toBe("2026-05-01T10:00:00.000Z");
    expect(statsInstant(undefined)).toBeNull();
  });

  test("every enum word of the schemas appears in a target written by hand or in a derived one", () => {
    const all = targeted
      .map((scenario) => readFileSync(targetPath(scenario.id), "utf-8"))
      .join("\n");
    for (const word of [
      "standalone",
      "middleware",
      "dns",
      "unknown",
      "http01",
      "dns01",
      "custom",
      "managed",
      "ecdsa",
      "rsa",
      "live",
      "archived",
    ]) {
      expect(all).toContain(`"${word}"`);
    }
  });

  test("delete's schema: every shape the command can print fits, and a reason is there beside a false and nowhere else", () => {
    const base = { Id: 1, Deleted: true };
    const file = { ConfigFile: "bunny.jsonc" };
    const link = { LinkFile: ".bunny/script.json" };
    const fits = [
      base,
      { ...base, ...file, IdRemoved: true },
      { ...base, ...file, IdRemoved: false, IdNotRemoved: "held" },
      {
        ...base,
        ...file,
        IdRemoved: false,
        IdNotRemoved: "write-failed",
        IdNotRemovedCode: "EROFS",
      },
      {
        ...base,
        ...file,
        IdRemoved: false,
        IdNotRemoved: "write-failed",
        IdNotRemovedCode: "UNKNOWN",
      },
      { ...base, ...link, LinkRemoved: true },
      {
        ...base,
        ...link,
        LinkRemoved: false,
        LinkNotRemoved: "not-removed",
        LinkNotRemovedReason: "EPERM",
      },
      {
        ...base,
        ...link,
        LinkRemoved: false,
        LinkNotRemoved: "not-read",
        LinkNotRemovedReason: "directory-link",
      },
      {
        ...base,
        ...file,
        IdRemoved: true,
        ...link,
        LinkRemoved: true,
      },
    ];
    for (const document of fits) {
      expect([document, DOCUMENTS.delete.safeParse(document).success]).toEqual([
        document,
        true,
      ]);
    }
    const refused = [
      { Id: 1 },
      { ...base, Deleted: false },
      { ...base, Extra: 1 },
      // Half a pair.
      { ...base, ...file },
      { ...base, IdRemoved: true },
      { ...base, ...link },
      { ...base, LinkRemoved: true },
      // A true with a reason.
      { ...base, ...file, IdRemoved: true, IdNotRemoved: "held" },
      {
        ...base,
        ...link,
        LinkRemoved: true,
        LinkNotRemoved: "not-read",
        LinkNotRemovedReason: "EACCES",
      },
      // A false with none, or with half of one.
      { ...base, ...file, IdRemoved: false },
      { ...base, ...file, IdRemoved: false, IdNotRemoved: "write-failed" },
      { ...base, ...link, LinkRemoved: false },
      { ...base, ...link, LinkRemoved: false, LinkNotRemoved: "not-read" },
      // A code where none belongs, a word that is no reason, a code that is not one.
      {
        ...base,
        ...file,
        IdRemoved: false,
        IdNotRemoved: "held",
        IdNotRemovedCode: "EROFS",
      },
      { ...base, ...file, IdRemoved: false, IdNotRemoved: "other" },
      {
        ...base,
        ...file,
        IdRemoved: false,
        IdNotRemoved: "write-failed",
        IdNotRemovedCode: "permission denied",
      },
      {
        ...base,
        ...link,
        LinkRemoved: false,
        LinkNotRemoved: "removed",
        LinkNotRemovedReason: "EACCES",
      },
      {
        ...base,
        ...link,
        LinkRemoved: false,
        LinkNotRemoved: "not-read",
        LinkNotRemovedReason: "a thrown message",
      },
      // Nothing is ever null.
      { ...base, ...file, IdRemoved: null },
    ];
    for (const document of refused) {
      expect([document, DOCUMENTS.delete.safeParse(document).success]).toEqual([
        document,
        false,
      ]);
    }
  });

  test("deploy's document has three shapes by `Assets`: none of it, not synced with no zone key, or the sync with its zones; nothing between them fits", () => {
    const base = { Id: 1001, File: "dist/index.js", Published: true };
    const zone = {
      Id: 4242,
      Name: "my-script",
      Hostname: "https://my-script.b-cdn.test",
      Created: false,
      OriginChanged: true,
    };
    const storageZone = {
      Id: 77,
      Name: "sz-1a2b3c4d-my-script",
      Created: true,
    };
    const synced = {
      Synced: true,
      Uploaded: 12,
      Removed: 3,
      Unchanged: 240,
      NotRemoved: [],
    };
    const whole = {
      ...base,
      PullZones: [zone],
      StorageZone: storageZone,
      Assets: synced,
    };
    const fits = [
      base,
      { ...base, Published: false, Assets: { Synced: false } },
      whole,
      // Removals that failed: the raw paths, and the document is still the result.
      { ...whole, Assets: { ...synced, NotRemoved: ["old/a.css", "b c.txt"] } },
      { ...whole, PullZones: [zone, { ...zone, Id: 4243, Created: true }] },
    ];
    for (const document of fits) {
      expect([document, DOCUMENTS.deploy.safeParse(document).success]).toEqual([
        document,
        true,
      ]);
    }
    const refused = [
      // Not synced beside a zone key.
      { ...base, Assets: { Synced: false }, PullZones: [zone] },
      { ...base, Assets: { Synced: false }, StorageZone: storageZone },
      // Zone keys without `Assets`, and half of them.
      { ...base, PullZones: [zone], StorageZone: storageZone },
      { ...base, PullZones: [zone], Assets: synced },
      { ...base, StorageZone: storageZone, Assets: synced },
      // Synced with a count missing, or with a count beside "not synced".
      { ...whole, Assets: { Synced: true, Uploaded: 1, Removed: 0 } },
      {
        ...whole,
        Assets: { Synced: true, Uploaded: 1, Removed: 0, Unchanged: 0 },
      },
      { ...base, Assets: { Synced: false, Uploaded: 0 } },
      { ...base, Assets: {} },
      // "Synced" alone, with no count and no zone; and "not synced" beside the counts and the zones of a sync.
      { ...base, Assets: { Synced: true } },
      { ...whole, Assets: { ...synced, Synced: false } },
      // A key the document does not have, at the top of each shape.
      { ...whole, Extra: 1 },
      { ...base, Extra: 1 },
      { ...base, Assets: { Synced: false }, Extra: 1 },
      // A sync that set up no zone, a hostname that is no address, a key more.
      { ...whole, PullZones: [] },
      { ...whole, PullZones: [{ ...zone, Hostname: "my-script.b-cdn.test" }] },
      { ...whole, PullZones: [{ ...zone, Rules: 2 }] },
      { ...whole, StorageZone: { ...storageZone, Password: "x" } },
      { ...whole, Assets: { ...synced, NotRemoved: [1] } },
    ];
    for (const document of refused) {
      expect([document, DOCUMENTS.deploy.safeParse(document).success]).toEqual([
        document,
        false,
      ]);
    }
  });

  test("the schema refuses an omitted key, an extra key, a number for an enum and a date that is not a UTC instant", () => {
    const good = readTarget("show/json").json as Record<string, unknown>;
    expect(DOCUMENTS.show.safeParse(good).success).toBe(true);
    const { CurrentReleaseId: _omitted, ...missing } = good;
    expect(DOCUMENTS.show.safeParse(missing).success).toBe(false);
    expect(
      DOCUMENTS.show.safeParse({ ...good, DeploymentKey: "x" }).success,
    ).toBe(false);
    expect(DOCUMENTS.show.safeParse({ ...good, Type: 1 }).success).toBe(false);
    for (const date of [
      "2026-03-04T05:06:07.891",
      "2026-03-04T05:06:07Z",
      "2026-03-04T05:06:07.891+00:00",
    ]) {
      expect(utcInstant.safeParse(date).success).toBe(false);
      expect(
        DOCUMENTS.show.safeParse({ ...good, LastModified: date }).success,
      ).toBe(false);
    }
  });
});
