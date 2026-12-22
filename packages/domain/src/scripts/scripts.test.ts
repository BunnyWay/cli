/**
 * The Edge Script, tested over the in-memory `Api` adapter: no
 * HTTP, no CLI. Answers are typed values, as the generated clients decode them.
 */
import {
  type ApiCall,
  ApiRejected,
  accountInMemory,
  apiFake,
  apiInMemory,
  filesInMemory,
  type MemoryAnswer,
} from "@bunny.net/catalogue";
import { Effect, Exit, Layer, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { ScriptId } from "../kernel/ids.ts";
import { localFileInMemory, probeInMemory } from "../kernel/ports/index.ts";
import { instantClock } from "../kernel/testing.ts";
import {
  addDomain,
  CodeDeploy,
  deployCode,
  listScripts,
  missingVariables,
  primaryAddress,
  readScript,
  removeDomain,
  Script,
} from "./index.ts";

const script = {
  Id: 12,
  Name: "api",
  ScriptType: 1,
  CurrentReleaseId: 300,
  LastModified: new Date("2026-12-01T10:00:00Z"),
  LinkedPullZones: [{ Id: 77, PullZoneName: "api", DefaultHostname: "api.b-cdn.net" }],
  EdgeScriptVariables: [
    { Id: 1, Name: "REGION", Required: true, DefaultValue: "eu" },
    { Id: 2, Name: "API_TOKEN_NAME", Required: true, DefaultValue: null },
  ],
} as const;

const zone = {
  Hostnames: [
    { Id: 1, Value: "api.b-cdn.net", IsSystemHostname: true, HasCertificate: true, ForceSSL: false },
    { Id: 2, Value: "api.example.com", IsSystemHostname: false, HasCertificate: true, ForceSSL: true },
    { Id: 3, Value: "staging.example.com", IsSystemHostname: false, HasCertificate: false, ForceSSL: false },
  ],
};

const answers = (overrides: Record<string, MemoryAnswer> = {}): Record<string, MemoryAnswer> => ({
  "scripts.get 12": { value: script },
  "pullzones.get 77": { value: zone },
  "scripts.secrets.list 12": { value: { Secrets: [{ Id: 1, Name: "STRIPE_KEY" }] } },
  "scripts.releases.active 12": {
    value: { Id: 300, DatePublished: new Date("2026-12-02T09:30:00Z"), Note: "Fix CORS" },
  },
  ...overrides,
});

const read = (overrides?: Record<string, MemoryAnswer>, calls: Array<string> = []) =>
  Effect.runPromiseExit(
    readScript(Schema.decodeUnknownSync(ScriptId)(12)).pipe(Effect.provide(apiInMemory(answers(overrides), calls))),
  );

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: unknown } | undefined)?.error : undefined;

describe("reading a script", () => {
  test("joins the script, its pull zone, secrets and live release into one script", async () => {
    const exit = await read();
    expect(Exit.isSuccess(exit)).toBe(true);
    const found = Exit.isSuccess(exit) ? exit.value : undefined;
    // The document an interface prints: the script encoded by its own Schema.
    expect(Schema.encodeSync(Script)(found as Script)).toMatchInlineSnapshot(`
      {
        "domains": [
          {
            "forceSsl": false,
            "https": true,
            "name": "api.b-cdn.net",
            "system": true,
          },
          {
            "forceSsl": true,
            "https": true,
            "name": "api.example.com",
            "system": false,
          },
          {
            "forceSsl": false,
            "https": false,
            "name": "staging.example.com",
            "system": false,
          },
        ],
        "id": 12,
        "kind": "standalone",
        "name": "api",
        "pullZone": 77,
        "release": {
          "id": 300,
          "note": "Fix CORS",
          "publishedAt": "2026-12-02T09:30:00.000Z",
        },
        "secrets": [
          "STRIPE_KEY",
        ],
        "updatedAt": "2026-12-01T10:00:00.000Z",
        "variables": [
          {
            "name": "REGION",
            "required": true,
            "value": "eu",
          },
          {
            "name": "API_TOKEN_NAME",
            "required": true,
            "value": null,
          },
        ],
      }
    `);
  });

  test("a script that was never published has no release, and none is read", async () => {
    const calls: Array<string> = [];
    const exit = await read({ "scripts.get 12": { value: { ...script, CurrentReleaseId: -1 } } }, calls);
    expect(Exit.isSuccess(exit) && exit.value.release._tag).toBe("None");
    expect(calls).not.toContain("scripts.releases.active 12");
  });

  test("a DNS script is one, without a pull zone or an address", async () => {
    const exit = await read({ "scripts.get 12": { value: { ...script, ScriptType: 0, LinkedPullZones: [] } } });
    expect(Exit.isSuccess(exit) && [exit.value.kind, exit.value.pullZone._tag, exit.value.domains]).toEqual([
      "dns",
      "None",
      [],
    ]);
  });

  test("a script the API doesn't have is not found", async () => {
    const { "scripts.get 12": _gone, ...rest } = answers();
    const exit = await Effect.runPromiseExit(
      readScript(Schema.decodeUnknownSync(ScriptId)(12)).pipe(Effect.provide(apiInMemory(rest))),
    );
    expect(failureOf(exit)).toMatchObject({ _tag: "ObjectNotFound", id: 12 });
  });
});

describe("invariants", () => {
  test("two system hostnames break the model, with the rule named", async () => {
    const exit = await read({
      "pullzones.get 77": {
        value: {
          Hostnames: [
            { Value: "a.b-cdn.net", IsSystemHostname: true },
            { Value: "b.b-cdn.net", IsSystemHostname: true },
          ],
        },
      },
    });
    expect(failureOf(exit)).toMatchObject({ _tag: "InvalidObject" });
    expect(String((failureOf(exit) as { issue: string }).issue)).toContain("at most one system hostname");
  });

  test("a variable and a secret can share a name, in the same case or another, as the API allows", async () => {
    const exit = await read({
      "scripts.secrets.list 12": { value: { Secrets: [{ Name: "REGION" }, { Name: "region" }] } },
    });
    expect(Exit.isSuccess(exit) && exit.value.secrets).toEqual(["REGION", "region"]);
  });

  test("ids are positive whole numbers", () => {
    for (const bad of [0, -1, 1.5, "12"]) {
      expect(Schema.is(ScriptId)(bad)).toBe(false);
    }
  });
});

describe("behaviour", () => {
  test("the primary address is the first custom domain with a certificate", async () => {
    const exit = await read();
    const found = Exit.isSuccess(exit) ? exit.value : undefined;
    expect(primaryAddress(found as Script)).toBe("https://api.example.com");
    expect(missingVariables(found as Script)).toEqual(["API_TOKEN_NAME"]);
  });
});

describe("the default hostname", () => {
  // As the API answers: the pull zone calls only its own b-cdn.net address a system hostname.
  const hostnames = [
    { Id: 1, Value: "api-x1.b-cdn.net", IsSystemHostname: true, HasCertificate: true, ForceSSL: false },
    { Id: 2, Value: "api-x1.bunny.run", IsSystemHostname: false, HasCertificate: true, ForceSSL: false },
  ];

  test("the script's *.bunny.run default hostname is its system hostname, in place of the pull zone's", async () => {
    const exit = await read({
      "scripts.get 12": { value: { ...script, DefaultHostname: "https://api-x1.bunny.run" } },
      "pullzones.get 77": { value: { Hostnames: hostnames } },
    });
    const found = Exit.isSuccess(exit) ? exit.value : undefined;
    expect(found?.domains.map((domain) => [domain.name, domain.system])).toEqual([["api-x1.bunny.run", true]]);
    expect(primaryAddress(found as Script)).toBe("https://api-x1.bunny.run");
  });

  test("named by the linked pull zone when the script doesn't say, and kept beside custom domains", async () => {
    const exit = await read({
      "scripts.get 12": {
        value: { ...script, LinkedPullZones: [{ Id: 77, DefaultHostname: "https://edge.example.net" }] },
      },
      "pullzones.get 77": {
        value: {
          Hostnames: [
            { Value: "api-x1.b-cdn.net", IsSystemHostname: true },
            { Value: "edge.example.net", IsSystemHostname: false, HasCertificate: true },
            { Value: "api.example.com", IsSystemHostname: false, HasCertificate: true },
          ],
        },
      },
    });
    const found = Exit.isSuccess(exit) ? exit.value : undefined;
    expect(found?.domains.map((domain) => [domain.name, domain.system])).toEqual([
      ["edge.example.net", true],
      ["api.example.com", false],
    ]);
  });
});

describe("listing scripts", () => {
  test("one row per script from the listing alone, DNS scripts too, by name", async () => {
    const calls: Array<string> = [];
    const page = {
      Items: [
        script,
        { Id: 13, Name: "dns-rules", ScriptType: 0 },
        { Id: 14, Name: "auth", ScriptType: 2, CurrentReleaseId: -1, LinkedPullZones: [] },
      ],
      HasMoreItems: false,
    };
    const rows = await Effect.runPromise(
      listScripts.pipe(Effect.provide(apiInMemory({ "scripts.list": { value: page } }, calls))),
    );
    expect(rows.map((row) => [row.name, row.kind, row.live, row.url._tag])).toEqual([
      ["api", "standalone", true, "Some"],
      ["auth", "middleware", false, "None"],
      ["dns-rules", "dns", false, "None"],
    ]);
    expect(calls).toEqual(["scripts.list"]);
  });
});

/** What a deploy without assets never reaches, provided because one with assets does. */
const noAssets = Layer.mergeAll(accountInMemory(), filesInMemory(new Map()), localFileInMemory(new Map()));

describe("deploying code (scripts deploy)", () => {
  const id = Schema.decodeUnknownSync(ScriptId)(12);
  const file = [{ path: "index.js", bytes: new TextEncoder().encode("export default {}") }];
  /** The memory answers, and every write recorded with what it sent. */
  const deploy = (input: { publish: boolean; note?: string }, publish: MemoryAnswer = { value: undefined }) => {
    const calls: Array<ApiCall> = [];
    const memory = answers({ "scripts.code.set 12": { value: undefined }, "scripts.publish 12": publish });
    const layer = apiFake((command, invocation) => {
      const key = `${command} ${String(invocation.params.id)}`;
      const answer = memory[key];
      if (!answer) return Effect.fail(new ApiRejected({ operation: command, status: 404, reason: "Not found" }));
      return "fail" in answer ? Effect.fail(answer.fail) : Effect.succeed(answer.value);
    }, calls);
    return Effect.runPromiseExit(
      deployCode(id, { code: file, force: false, ...input }).pipe(Effect.provide(Layer.merge(layer, noAssets))),
    ).then((exit) => ({
      exit,
      writes: calls.filter((call) => !call.command.match(/\.(get|list|active)$/)),
    }));
  };

  test("reads the script, uploads the file, then publishes it; the document says where it answers", async () => {
    const { exit, writes } = await deploy({ publish: true });
    expect(writes.map(({ command, invocation }) => [command, invocation.body])).toEqual([
      ["scripts.code.set", { Code: "export default {}" }],
      ["scripts.publish", { Note: "bunny scripts deploy" }],
    ]);
    expect(Exit.isSuccess(exit) && Schema.encodeSync(CodeDeploy)(exit.value)).toEqual({
      id: 12,
      name: "api",
      bytes: 17,
      published: true,
      url: "https://api.example.com",
    });
  });

  test("--no-publish only uploads; a note goes on the release", async () => {
    expect((await deploy({ publish: false })).writes.map((call) => call.command)).toEqual(["scripts.code.set"]);
    const noted = await deploy({ publish: true, note: "v2" });
    expect(noted.writes[1]?.invocation.body).toEqual({ Note: "v2" });
  });

  test("a publish that fails is Incomplete: the code is uploaded, not live", async () => {
    const { exit } = await deploy(
      { publish: true },
      { fail: new ApiRejected({ operation: "scripts.publish", status: 400, reason: "Bad" }) },
    );
    expect(failureOf(exit)).toMatchObject({
      _tag: "Incomplete",
      step: "Publishing",
      completed: { code: "uploaded to Edge Script 12, not live" },
    });
  });

  test("a script that isn't there fails before anything is sent", async () => {
    const calls: Array<string> = [];
    const exit = await Effect.runPromiseExit(
      deployCode(Schema.decodeUnknownSync(ScriptId)(99), { code: file, publish: true, force: false }).pipe(
        Effect.provide(Layer.merge(apiInMemory(answers(), calls), noAssets)),
      ),
    );
    expect(failureOf(exit)).toMatchObject({ _tag: "ObjectNotFound" });
    expect(calls).toEqual(["scripts.get 99"]);
  });
});

describe("custom domains (scripts domains)", () => {
  const id = Schema.decodeUnknownSync(ScriptId)(12);

  test("on the script's own pull zone, with the pull zone's steps; a timeout says how to finish", async () => {
    const calls: Array<string> = [];
    const clock = instantClock();
    const exit = await Effect.runPromiseExit(
      addDomain(id, { hostname: "staging.example.com", ssl: true, wait: true, forceSsl: true }).pipe(
        Effect.provide(apiInMemory(answers(), calls)),
        Effect.provide(probeInMemory(() => undefined)),
        clock.provide,
      ),
    );
    // staging.example.com is on pull zone 77 already: not added again, and its DNS is waited for.
    expect(calls).not.toContain("pullzones.hostnames.add 77");
    expect(failureOf(exit)).toMatchObject({
      _tag: "Incomplete",
      reason: expect.stringContaining("then run `bunny scripts domains add staging.example.com --script 12` again"),
    });
  });

  test("a domain with its certificate already is done; a script without a pull zone has nowhere for one", async () => {
    const calls: Array<string> = [];
    const done = await Effect.runPromise(
      addDomain(id, { hostname: "api.example.com", ssl: true, wait: true, forceSsl: false }).pipe(
        Effect.provide(apiInMemory(answers(), calls)),
        Effect.provide(probeInMemory(() => undefined)),
      ),
    );
    expect(done).toMatchObject({
      hostname: "api.example.com",
      setup: { added: false, certificate: "issued" },
      next: [],
    });
    const bare = await Effect.runPromiseExit(
      removeDomain(id, { hostname: "api.example.com" }).pipe(
        Effect.provide(apiInMemory(answers({ "scripts.get 12": { value: { ...script, LinkedPullZones: [] } } }))),
      ),
    );
    expect(failureOf(bare)).toMatchObject({ message: expect.stringContaining("api has no pull zone") });
  });
});
