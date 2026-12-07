import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectTest } from "@bunny.net/effect-kit/testing";
import {
  type EndpointRefusal,
  StorageEndpoint,
  StorageEndpointRefused,
} from "@bunny.net/scripting/storage";
import { Effect, Either, Option } from "effect";
import {
  apiCredentialLayer,
  type CredentialArgs,
} from "@/core/effect/credential.ts";
import { STORAGE_URL_VARIABLE, storageEndpoint } from "./storage-endpoint.ts";

/**
 * The reader of the storage endpoint, over the run's real reading of the
 * configuration (`apiCredentialLayer`) and a configuration file of this
 * test's own. Every row is a value: no layer is built from an endpoint
 * here, and nothing is sent.
 */

const NAMES = [
  "BUNNYNET_API_KEY",
  "BUNNYNET_API_URL",
  "BUNNY_API_KEY",
  "BUNNYNET_STORAGE_URL",
  "XDG_CONFIG_HOME",
] as const;
let saved: Record<string, string | undefined>;
let scratch: string;

/** The address of an API that is not production's: a loopback one nothing listens on, and nothing is sent to. */
const ELSEWHERE = "http://127.0.0.1:1";
const LOOPBACK = "http://127.0.0.1:8787";

beforeEach(() => {
  saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  for (const name of NAMES) delete process.env[name];
  // A configuration file of the test's own, found before anyone's real one.
  scratch = mkdtempSync(join(tmpdir(), "bunny-storage-endpoint-"));
  process.env.XDG_CONFIG_HOME = scratch;
  writeFileSync(
    join(scratch, "bunnynet.json"),
    JSON.stringify({
      profiles: {
        default: { api_key: "default-key" },
        moved: { api_key: "moved-key", api_url: ELSEWHERE },
      },
    }),
  );
});

afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  rmSync(scratch, { recursive: true, force: true });
});

type Given = {
  readonly profile?: string;
  /** `--api-key`. */
  readonly flag?: string;
  readonly env?: Partial<Record<(typeof NAMES)[number], string>>;
};

/** What the reader answers: the address in place of the storage hosts (none is the region table), or the reason it refuses with. */
const read = (given: Given) =>
  Effect.suspend(() => {
    Object.assign(process.env, given.env ?? {});
    const args: CredentialArgs = {
      profile: given.profile ?? "default",
      apiKey: given.flag,
      verbose: false,
    };
    return Effect.either(storageEndpoint()).pipe(
      Effect.provide(apiCredentialLayer(args)),
      Effect.map(
        Either.mapBoth({
          onLeft: (refused) => refused.reason,
          onRight: (endpoint) => {
            expect(StorageEndpoint.is(endpoint)).toBe(true);
            return endpoint.override;
          },
        }),
      ),
    );
  });

type Answer = Either.Either<Option.Option<string>, EndpointRefusal>;
const REGION_TABLE: Answer = Either.right(Option.none());
const refused = (reason: EndpointRefusal): Answer => Either.left(reason);
const BY_VARIABLE = refused({ kind: "api-elsewhere", by: "variable" });
const BY_PROFILE = refused({ kind: "api-elsewhere", by: "profile" });

describe("storageEndpoint", () => {
  const rows: ReadonlyArray<
    readonly [what: string, given: Given, answer: Answer]
  > = [
    ["nothing given: the region table", {}, REGION_TABLE],
    [
      "the API moved by the variable: refused, saying so",
      { env: { BUNNYNET_API_URL: ELSEWHERE } },
      BY_VARIABLE,
    ],
    [
      "the API moved by the variable to production's own address: refused all the same",
      { env: { BUNNYNET_API_URL: "https://api.bunny.net" } },
      BY_VARIABLE,
    ],
    [
      "the API moved by a profile: refused, saying so",
      { profile: "moved" },
      BY_PROFILE,
    ],
    [
      "both the variable and a profile: the variable is what moved it",
      { profile: "moved", env: { BUNNYNET_API_URL: ELSEWHERE } },
      BY_VARIABLE,
    ],
    [
      "an empty variable is unset: the region table",
      { env: { BUNNYNET_API_URL: "" } },
      REGION_TABLE,
    ],
    [
      "an empty variable beside a profile that moves the API: the profile moved it",
      { profile: "moved", env: { BUNNYNET_API_URL: "" } },
      BY_PROFILE,
    ],
    [
      "--api-key beside a profile with an api_url: the profile is not read, so the region table",
      { profile: "moved", flag: "flag-key" },
      REGION_TABLE,
    ],
    [
      "BUNNYNET_API_KEY beside such a profile: the profile is not read either",
      { profile: "moved", env: { BUNNYNET_API_KEY: "environment-key" } },
      REGION_TABLE,
    ],
    [
      "--api-key beside the variable: the variable still moves the API",
      { flag: "flag-key", env: { BUNNYNET_API_URL: ELSEWHERE } },
      BY_VARIABLE,
    ],
    [
      "a profile that does not exist: refused with its own reason, naming it",
      { profile: "no-such-profile-4b7d" },
      refused({ kind: "profile-not-found", profile: "no-such-profile-4b7d" }),
    ],
    [
      "a profile that does not exist, beside a storage address: still refused for the profile",
      {
        profile: "no-such-profile-4b7d",
        env: { BUNNYNET_STORAGE_URL: LOOPBACK },
      },
      refused({ kind: "profile-not-found", profile: "no-such-profile-4b7d" }),
    ],
    [
      "a profile that does not exist, beside --api-key: the profile is not asked for",
      { profile: "no-such-profile-4b7d", flag: "flag-key" },
      REGION_TABLE,
    ],
    // The storage address.
    [
      "a loopback storage address, the API at production: that address",
      { env: { BUNNYNET_STORAGE_URL: LOOPBACK } },
      Either.right(Option.some(LOOPBACK)),
    ],
    [
      "a loopback storage address, the API moved by the variable: that address",
      { env: { BUNNYNET_STORAGE_URL: LOOPBACK, BUNNYNET_API_URL: ELSEWHERE } },
      Either.right(Option.some(LOOPBACK)),
    ],
    [
      "a loopback storage address, the API moved by a profile: that address",
      { profile: "moved", env: { BUNNYNET_STORAGE_URL: LOOPBACK } },
      Either.right(Option.some(LOOPBACK)),
    ],
    [
      "a storage address that is not loopback: refused",
      { env: { BUNNYNET_STORAGE_URL: "https://storage.example" } },
      refused({ kind: "override-refused" }),
    ],
    [
      "a storage address that is a name for loopback: refused",
      { env: { BUNNYNET_STORAGE_URL: "http://localhost:8787" } },
      refused({ kind: "override-refused" }),
    ],
    [
      "a storage address that is not loopback, the API moved: refused for the address, not for the API",
      {
        env: {
          BUNNYNET_STORAGE_URL: "https://storage.example",
          BUNNYNET_API_URL: ELSEWHERE,
        },
      },
      refused({ kind: "override-refused" }),
    ],
    [
      "an empty storage address is unset: the region table",
      { env: { BUNNYNET_STORAGE_URL: "" } },
      REGION_TABLE,
    ],
    [
      "an empty storage address, the API moved: refused as with none",
      { env: { BUNNYNET_STORAGE_URL: "", BUNNYNET_API_URL: ELSEWHERE } },
      BY_VARIABLE,
    ],
  ];

  for (const [what, given, answer] of rows) {
    effectTest(what, () =>
      Effect.gen(function* () {
        expect(yield* read(given)).toEqual(answer);
      }),
    );
  }

  effectTest(
    "a refused storage address is in no refusal: the variable can be named, never its value",
    () =>
      Effect.gen(function* () {
        const CANARY = "storage-url-credential-canary";
        process.env.BUNNYNET_STORAGE_URL = `http://user:${CANARY}@127.0.0.1:8787`;
        const failure = yield* Effect.flip(storageEndpoint()).pipe(
          Effect.provide(
            apiCredentialLayer({ profile: "default", verbose: false }),
          ),
        );
        expect(failure).toEqual(
          new StorageEndpointRefused({ reason: { kind: "override-refused" } }),
        );
        expect(
          `${JSON.stringify(failure)}${Bun.inspect(failure, { depth: 10 })}${String(failure)}`,
        ).not.toContain(CANARY);
      }),
  );

  effectTest(
    "the variables are read when the endpoint is asked for, from the environment handed in",
    () =>
      Effect.gen(function* () {
        const variables: Record<string, string | undefined> = {};
        const endpoint = storageEndpoint(() => variables).pipe(
          Effect.provide(
            apiCredentialLayer({
              profile: "default",
              apiKey: "flag-key",
              verbose: false,
            }),
          ),
          Effect.map((made) => made.override),
        );
        expect(yield* endpoint).toEqual(Option.none());
        variables[STORAGE_URL_VARIABLE] = LOOPBACK;
        expect(yield* endpoint).toEqual(Option.some(LOOPBACK));
        // The process's own variable is not what was asked.
        process.env.BUNNYNET_STORAGE_URL = "http://127.0.0.1:9999";
        expect(yield* endpoint).toEqual(Option.some(LOOPBACK));
      }),
  );
});

describe("the storage context is wired into one command", () => {
  const DIRECTORY = import.meta.dir;
  const sources = readdirSync(DIRECTORY, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .map((name) => ({
      name: name.split("\\").join("/"),
      source: readFileSync(join(DIRECTORY, name), "utf8"),
    }));

  // A literal list: `deploy` is the one command that deploys assets, the plan it makes is beside it, the family's layer provides the ports, and the reader says where storage is reached. Its limit: a static `from` is what is looked for, in an import or a re-export; a dynamic import, or the context reached through a file that re-exports it under another name, is not seen.
  test("only the family's layer, deploy, its plan, the reader and their tests import the storage context or the reader", () => {
    expect(sources.length).toBeGreaterThan(40);
    const importing = sources
      .filter(
        ({ source }) =>
          /from\s+["']@bunny\.net\/scripting\/storage["']/.test(source) ||
          /from\s+["'][^"']*storage-endpoint(?:\.ts)?["']/.test(source),
      )
      .map(({ name }) => name)
      .sort();
    expect(importing).toEqual([
      "assets-plan.test.ts",
      "assets-plan.ts",
      "deploy.test.ts",
      "deploy.ts",
      "family.ts",
      "storage-endpoint.test.ts",
      "storage-endpoint.ts",
      "storage-regions.test.ts",
    ]);
  });
});
