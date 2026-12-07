import { describe, expect, test } from "bun:test";
import type { EdgeScriptVariableModel } from "@bunny.net/api-client-effect-compute";
import type { PullZoneModel } from "@bunny.net/api-client-effect-core";
import { Either, ParseResult, Schema } from "effect";
import {
  createFakeApi,
  FROM_SPEC,
  HAND_TYPED,
  ROUTE_PATTERNS,
  specOf,
} from "./handler.ts";
import { ACCOUNT_ID } from "./seed.ts";
import type {
  Part,
  Sent,
  Wire,
  WireHostname,
  WireIntegration,
  WireScript,
  WireStorageZone,
} from "./wire.ts";

/**
 * The fake's success answers against the generated clients, Compute and Core: each one
 * is decoded with the schema of its operation and status, and a key the spec
 * does not have is an error. An answer that does not decode would be a
 * deliberate disagreement, named in `BEYOND_SPEC` with its reason in
 * `wire.ts`; there is none today.
 *
 * This holds the fake to the spec: when a client upgrade changes a schema,
 * the answer that no longer fits fails here. It does not hold the fake to the
 * API: the conformance test does, against a recording. A key left out of an
 * answer passes here, since the spec makes every key optional.
 *
 * One answer has no schema to be decoded with: `GET /user`, which the spec
 * does not have, is typed by hand (`HAND_TYPED`, `WireUser`). It is the
 * only answer allowed to be written against no schema, and this test
 * holds it to its one key instead. What holds it to the operation that
 * reads it is `over-fake.test.ts`, which sends the kit's `Account`
 * through the route.
 */

const KEY = "spec-test-key";

/** Values that do not decode, as `route: path of the value, and what it is`. */
const BEYOND_SPEC: string[] = [];

/** One request and what its answer did against the schema. */
interface Exchange {
  route: string;
  status: number;
  problems: string[];
}

/** What kind of value an answer holds at a path: an excused path must hold the excused value. */
function kindAt(answer: unknown, path: ReadonlyArray<PropertyKey>): string {
  let value = answer;
  for (const part of path) {
    if (typeof value !== "object" || value === null) return "missing";
    value = (value as Record<PropertyKey, unknown>)[part];
  }
  if (value === null) return "null";
  if (value === undefined) return "an unknown key or missing";
  return Array.isArray(value) ? "an array" : `a ${typeof value}`;
}

/** The id of what a create answered. */
function idOf(body: unknown): number {
  if (typeof body === "object" && body !== null && "Id" in body) {
    if (typeof body.Id === "number") return body.Id;
  }
  throw new Error(`no numeric Id in ${JSON.stringify(body)}`);
}

async function send(
  fake: ReturnType<typeof createFakeApi>,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ exchange: Exchange; body: unknown; tied: boolean }> {
  const response = await fake.handle(
    new Request(`http://fake.test${path}`, {
      method,
      headers: { AccessKey: KEY, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  const text = await response.text();
  const answer: unknown = text === "" ? undefined : JSON.parse(text);
  const route = `${method} ${path
    .replace(/\?.*$/, "")
    .replace(/release-uuid-\d+/, "{uuid}")
    .replace(/\/\d+/g, "/{id}")}`;
  const schema = specOf(response);
  const problems: string[] = [];
  if (schema !== undefined) {
    const decoded = Schema.decodeUnknownEither(schema)(answer, {
      onExcessProperty: "error",
      errors: "all",
    });
    if (Either.isLeft(decoded)) {
      for (const issue of ParseResult.ArrayFormatter.formatErrorSync(
        decoded.left,
      )) {
        const where = issue.path
          .map((part) => (typeof part === "number" ? "[n]" : String(part)))
          .join(".");
        problems.push(`${where} is ${kindAt(answer, issue.path)}`);
      }
    }
  }
  // A value inside a nullable array is reported twice, once as "the array is not null": keep the deepest.
  const deepest = problems.filter((problem) => {
    const path = problem.replace(/ is .*$/, "");
    return !problems.some((other) => other.startsWith(`${path}.`));
  });
  return {
    exchange: { route, status: response.status, problems: deepest },
    body: answer,
    tied: schema !== undefined,
  };
}

describe("the fake's answers against the generated clients", () => {
  test("every success answer with a body decodes, the named disagreements aside, and every route is reached", async () => {
    const fake = createFakeApi({ validKeys: [KEY] });
    const seeded = [...fake.state.scripts.keys()];
    const first = seeded[0];
    const sent: Exchange[] = [];
    const untied: string[] = [];
    const go = async (method: string, path: string, body?: unknown) => {
      const result = await send(fake, method, path, body);
      sent.push(result.exchange);
      const { status } = result.exchange;
      if (status >= 200 && status < 300 && result.body !== undefined) {
        if (!result.tied) untied.push(result.exchange.route);
      }
      return result.body;
    };

    await go("GET", "/compute/script");
    await go("GET", "/compute/script?includeLinkedPullzones=true");
    for (const id of seeded) {
      await go("GET", `/compute/script/${id}`);
      await go("GET", `/compute/script/${id}/releases`);
      await go("GET", `/compute/script/${id}/statistics`);
      await go("GET", `/compute/script/${id}/statistics?hourly=true`);
      await go("GET", `/compute/script/${id}/secrets`);
    }
    // The paged listing is another branch of the same route.
    fake.state.pagedReleases = true;
    for (const id of seeded) {
      await go("GET", `/compute/script/${id}/releases?page=1&perPage=2`);
    }
    fake.state.pagedReleases = false;
    const created = idOf(
      await go("POST", "/compute/script", { Name: "spec-test", ScriptType: 1 }),
    );
    const variable = idOf(
      await go("PUT", `/compute/script/${first}/variables`, {
        Name: "SPEC_TEST",
        DefaultValue: "value",
        Required: false,
      }),
    );
    await go("PUT", `/compute/script/${first}/variables`, {
      Name: "SPEC_TEST",
      DefaultValue: "again",
    });
    const secret = idOf(
      await go("PUT", `/compute/script/${first}/secrets`, {
        Name: "SPEC_TEST",
        Secret: "value",
      }),
    );
    await go("PUT", `/compute/script/${first}/secrets`, {
      Name: "SPEC_TEST",
      Secret: "again",
    });
    await go("GET", `/compute/script/${first}/secrets`);
    await go("POST", `/compute/script/${created}/code`, {
      Code: "export default {};",
    });
    await go("POST", `/compute/script/${created}/publish`, {});
    await go("GET", `/compute/script/${created}/releases`);
    const uuid = fake.state.scripts.get(created)?.releases[0]?.Uuid;
    await go("POST", `/compute/script/${created}/publish/${uuid}`, {});
    await go("GET", `/compute/script/${created}`);
    await go("DELETE", `/compute/script/${first}/variables/${variable}`);
    await go("DELETE", `/compute/script/${first}/secrets/${secret}`);
    await go("DELETE", `/compute/script/${created}`);

    // The Core routes: pull zones and their hostnames, storage zones, DNS zones.
    const zones = [...fake.state.pullZones.keys()];
    const zone = zones[0];
    const hostname = "spec-test.example.com";
    for (const id of zones) await go("GET", `/pullzone/${id}`);
    await go("POST", `/pullzone/${zone}/addHostname`, { Hostname: hostname });
    // The certificate first: Force SSL is refused for a hostname without one.
    await go("GET", `/pullzone/loadFreeCertificate?hostname=${hostname}`);
    await go("POST", `/pullzone/${zone}/setForceSSL`, {
      Hostname: hostname,
      ForceSSL: true,
    });
    await go("GET", `/pullzone/${zone}`);
    await go("DELETE", `/pullzone/${zone}/removeHostname`, {
      Hostname: hostname,
    });
    // The pull-zone routes of a deploy with assets, written from the generated client: a zone that serves from the seeded storage zone is created, repointed, and given a rule that is then updated; the list and the read then answer a zone with its origin and its rules.
    const storageZone = fake.state.storageZones[0]?.Id;
    await go("POST", "/pullzone", {
      Name: "spec-test-zone",
      OriginType: 2,
      StorageZoneId: storageZone,
    });
    await go("POST", `/pullzone/${zone}`, {
      OriginType: 2,
      StorageZoneId: storageZone,
    });
    const rule = {
      ActionType: 21,
      ActionParameter1: String(first),
      ActionParameter2: "spec-test",
      Triggers: [{ Type: 8, PatternMatches: ["404"], PatternMatchingType: 0 }],
      ExtraActions: [{ ActionType: 24 }],
      TriggerMatchingType: 0,
      Description: "",
      Enabled: true,
    };
    await go("POST", `/pullzone/${zone}/edgerules/addOrUpdate`, rule);
    const guid = fake.state.pullZones.get(Number(zone))?.EdgeRules?.[0]?.Guid;
    expect(typeof guid).toBe("string");
    await go("POST", `/pullzone/${zone}/edgerules/addOrUpdate`, {
      ...rule,
      Guid: guid,
      Enabled: false,
    });
    await go("GET", "/pullzone");
    await go("GET", "/pullzone?search=spec-test-zone");
    await go("GET", `/pullzone/${zone}`);
    // Last on the zone: nothing after this reads it.
    await go("DELETE", `/pullzone/${zone}`);
    // A zone the fake creates is read back too: by the list, and by its id.
    await go("POST", "/storagezone", { Name: "spec-test", Region: "DE" });
    await go("GET", "/storagezone");
    expect(fake.state.storageZones).toHaveLength(2);
    for (const storage of fake.state.storageZones) {
      await go("GET", `/storagezone/${storage.Id}`);
    }
    // The seeded account has no DNS zone: an empty page would decode whatever a zone held.
    fake.state.dnsZones.push({ Id: 1, Domain: "spec-test.example" });
    await go("GET", "/dnszone");
    // Typed by hand: the one answer with no schema, held to its one key.
    expect(await go("GET", "/user")).toEqual({ AccountId: ACCOUNT_ID });

    // Nothing in the session failed: a refused request would hide its route's answer.
    expect(sent.filter((one) => one.status >= 300)).toEqual([]);
    // An answer with a body is written against its schema, the hand-typed ones aside: those and no other.
    expect(untied).toEqual([...HAND_TYPED]);
    // A hand-typed route is one nothing records, and is listed as such.
    expect(HAND_TYPED.filter((route) => !FROM_SPEC.includes(route))).toEqual(
      [],
    );
    // Every route of the fake answered at least once.
    const unreached = ROUTE_PATTERNS.filter(
      ({ method, pattern }) =>
        !fake.log.some(
          (entry) => entry.method === method && pattern.test(entry.path),
        ),
    );
    expect(unreached).toEqual([]);

    const disagreements = [
      ...new Set(
        sent.flatMap((one) =>
          one.problems.map((problem) => `${one.route}: ${problem}`),
        ),
      ),
    ].sort();
    expect(disagreements).toEqual(BEYOND_SPEC);
  });
});

describe("the fake's wire types", () => {
  test("a narrowing the spec does not accept, and a key it does not have, do not compile", () => {
    type Variable = Wire<typeof EdgeScriptVariableModel>;
    type Unchanged = Record<never, never>;
    // @ts-expect-error the spec's `Name` is text or null, never a number
    type WrongKind = Sent<Variable, { Name: number }>;
    // @ts-expect-error the spec has no `Nmae`
    type WrongKey = Sent<Variable, { Nmae: string }>;
    // @ts-expect-error `Beyond` names a key of the spec
    type WrongBeyond = Sent<Variable, Record<never, never>, { Nmae: null }>;
    // @ts-expect-error `Beyond` is for what the spec does not accept, and it accepts null here
    type NotBeyond = Sent<Variable, Record<never, never>, { Name: null }>;
    // @ts-expect-error a key is narrowed or beyond, not both
    type Twice = Sent<Variable, { Name: string }, { Name: number }>;
    // Every key is required, one written as optional in `Narrowed` included.
    type Optional = Sent<Variable, { Name?: string }>;
    // @ts-expect-error `Name` is missing
    const noName: Optional = { Id: 1, Required: false, DefaultValue: null };
    // @ts-expect-error `Required` and `DefaultValue` are missing
    const partial: Sent<Variable, { Name: string }> = { Id: 1, Name: "A" };
    // A nested part of a script's integration is whole too.
    const settings: NonNullable<WireIntegration["RepositorySettings"]> = {
      Id: 1,
      Name: "repository",
      // @ts-expect-error `Private` is not text
      Private: "yes",
      TemplateUrl: null,
    };
    // A disagreement is real: a variable whose name may be a number is not a variable of the spec.
    const fits = (_: Variable): void => {};
    const beyond = {} as Sent<Variable, Unchanged, { Name: number }>;
    // @ts-expect-error `Name` is a number here
    fits(beyond);
    // A script's integration is the whole one, not the spec's with optional keys.
    // @ts-expect-error an integration needs its three keys
    const integration: WireScript["Integration"] = {};
    // A key written as optional in `Beyond` is required too.
    type OptionalBeyond = Sent<Variable, Unchanged, { Name?: number }>;
    // @ts-expect-error `Name` is missing
    const noNameBeyond: OptionalBeyond = {
      Id: 1,
      Required: false,
      DefaultValue: null,
    };
    expect(Object.keys(integration ?? {})).toEqual([]);
    expect(noNameBeyond.Id).toBe(1);
    // `Part` keeps some keys of a model, under the same two rules.
    type Zone = Wire<typeof PullZoneModel>;
    // @ts-expect-error the spec's `Name` is text or null
    type PartWrongKind = Part<Zone, { Id: number; Name: number }>;
    // @ts-expect-error the spec has no `Nmae`
    type PartWrongKey = Part<Zone, { Id: number; Nmae: string }>;
    // @ts-expect-error `Name` is kept, so it is required
    const noZoneName: Part<Zone, { Id: number; Name?: string }> = { Id: 1 };
    expect(noZoneName.Id).toBe(1);
    // A storage zone's pull zones are the fake's two keys, both required.
    // @ts-expect-error `Name` is missing
    const linked: WireStorageZone["PullZones"][number] = { Id: 1 };
    // A hostname is held whole.
    // @ts-expect-error nine keys are missing
    const hostname: WireHostname = { Id: 1 };
    expect([linked.Id, hostname.Id]).toEqual([1, 1]);
    const heldParts: [PartWrongKind?, PartWrongKey?] = [];
    expect(heldParts).toEqual([]);
    const held: [WrongKind?, WrongKey?, WrongBeyond?, NotBeyond?, Twice?] = [];
    expect(held).toEqual([]);
    expect([noName.Id, partial.Id, settings.Id]).toEqual([1, 1, 1]);
  });
});
