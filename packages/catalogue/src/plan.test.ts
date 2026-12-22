/**
 * The planning adapter: reads reach the port it wraps, writes never do.
 * Each write is recorded as the request it would be and answered with a
 * stand-in, so the next step can use what the last one "made".
 */
import { Effect, Exit, Layer, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { type Api, apiInMemory, read, run } from "./api.ts";
import { DnsZoneId, PullZoneId, ScriptId, VideoLibraryId } from "./generated/ids.ts";
import { apiPlanning, describePlan, makePlan } from "./plan.ts";

const planned = <A, E>(effect: Effect.Effect<A, E, Api>, keys: Array<string>) => {
  const plan = makePlan();
  const layer = Layer.provide(
    apiPlanning(plan),
    apiInMemory({ "storage.regions": { value: [{ Code: "DE", Name: "Falkenstein" }] } }, keys),
  );

  return Effect.runPromiseExit(effect.pipe(Effect.provide(layer))).then((exit) => ({ exit, plan }));
};

describe("planning", () => {
  test("reads go through; writes are recorded and never reach the API", async () => {
    const keys: Array<string> = [];
    const { exit, plan } = await planned(
      Effect.gen(function* () {
        const regions = yield* run("storage.regions", { params: {} });
        const zone = yield* read(
          "storage.zones.create",
          { params: {}, body: { Name: "assets", Region: "DE", ZoneTier: "Standard" } },
          Schema.Struct({ Id: Schema.Int, Name: Schema.String, ZoneTier: Schema.Int }),
        );
        const pull = yield* read(
          "pullzones.create",
          { params: {}, body: { Name: "assets", OriginType: "StorageZone", StorageZoneId: zone.Id } },
          Schema.Struct({ Id: Schema.Int }),
        );
        yield* run("pullzones.hostnames.add", {
          params: { id: Schema.decodeUnknownSync(PullZoneId)(pull.Id) },
          body: { Hostname: "cdn.example.com" },
        });

        return { regions, zone };
      }),
      keys,
    );

    expect(keys).toEqual(["storage.regions"]);
    expect(Exit.isSuccess(exit) && exit.value).toMatchObject({
      regions: [{ Code: "DE" }],
      // The stand-in: what the request set (enum names decoded, as the API would), and a placeholder id.
      zone: { Name: "assets", ZoneTier: 0, Id: expect.any(Number) },
    });
    expect(describePlan(plan)).toMatchInlineSnapshot(`
      [
        {
          "body": {
            "Name": "assets",
            "Region": "DE",
            "ZoneTier": 0,
          },
          "command": "storage.zones.create",
          "method": "POST",
          "step": 1,
          "url": "https://api.bunny.net/storagezone",
        },
        {
          "body": {
            "Name": "assets",
            "OriginType": 2,
            "StorageZoneId": "<id from step 1>",
          },
          "command": "pullzones.create",
          "method": "POST",
          "step": 2,
          "url": "https://api.bunny.net/pullzone",
        },
        {
          "body": {
            "Hostname": "cdn.example.com",
          },
          "command": "pullzones.hostnames.add",
          "method": "POST",
          "step": 3,
          "url": "https://api.bunny.net/pullzone/<id from step 2>/addHostname",
        },
      ]
    `);
  });

  test("a write to something that exists answers with its id, not a placeholder", async () => {
    const { exit } = await planned(
      run("stream.libraries.update", {
        params: { id: Schema.decodeUnknownSync(VideoLibraryId)(12) },
        body: { EnableTokenAuthentication: true },
      }),
      [],
    );
    expect(Exit.isSuccess(exit) && exit.value).toMatchObject({ Id: 12 });
  });

  test("secrets in a planned body are withheld, as in --verbose", async () => {
    const { plan } = await planned(
      run("scripts.code.set", { params: { id: Schema.decodeUnknownSync(ScriptId)(5) }, body: { Code: "secret()" } }),
      [],
    );
    expect(describePlan(plan)[0]?.body).toEqual({ Code: "<withheld>" });
  });

  test("a write whose input doesn't decode fails the plan, as it would fail the run", async () => {
    const { exit, plan } = await planned(
      run("dns.records.add", { params: { zoneId: Schema.decodeUnknownSync(DnsZoneId)(1) }, body: { Type: "NOPE" } }),
      [],
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(plan.writes).toEqual([]);
  });
});
