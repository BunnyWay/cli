/**
 * Typed answers: every command named in full answers with its response
 * type, from the generated client's Schemas (or the IR's, for an API
 * without a client), and `read` checks the answer against it.
 */
import type { StorageZoneModel } from "@bunny.net/api-client-effect-v4-core";
import { Effect, Schema } from "effect";
import { describe, expect, expectTypeOf, test } from "vitest";
import { type Api, type ApiError, apiInMemory, read, responseSchema, run } from "./api.ts";
import { Catalogue } from "./catalogue.ts";
import { StorageZoneId } from "./generated/ids.ts";
import type { CommandResponses } from "./generated/responses.ts";

const zoneId = Schema.decodeUnknownSync(StorageZoneId)(12);

describe("typed answers", () => {
  test("read returns the command's model without being told its Schema", async () => {
    const api = apiInMemory({ "storage.zones.get 12": { value: { Id: 12, Name: "assets", Region: "DE" } } });
    const zone = await Effect.runPromise(
      read("storage.zones.get", { params: { id: zoneId } }).pipe(Effect.provide(api)),
    );
    expectTypeOf(zone).toEqualTypeOf<StorageZoneModel>();
    expect(zone.Name).toBe("assets");
    // @ts-expect-error: a storage zone has no OriginUrl; that's a pull zone's
    expect(zone.OriginUrl).toBeUndefined();
  });

  test("run is typed too; a command named at run time answers unknown", () => {
    expectTypeOf(run("storage.zones.get", { params: { id: zoneId } })).toEqualTypeOf<
      Effect.Effect<StorageZoneModel, ApiError, Api>
    >();
    const named: string = "storage.zones.get";
    expectTypeOf(run(named, { params: { id: 12 } })).toEqualTypeOf<Effect.Effect<unknown, ApiError, Api>>();
  });

  test("a command whose spec declares no body is read with the caller's Schema, never untyped", () => {
    // @ts-expect-error: `pullzones.create` has no declared answer, so read needs a Schema
    read("pullzones.create", { params: {} });
    expectTypeOf(read("pullzones.create", { params: {} }, Schema.Struct({ Id: Schema.Int }))).toEqualTypeOf<
      Effect.Effect<{ readonly Id: number }, ApiError, Api>
    >();
  });

  test("an answer that doesn't fit its command's Schema is drift", async () => {
    const api = apiInMemory({ "storage.zones.get 12": { value: { Id: "twelve" } } });
    const error = await Effect.runPromise(
      read("storage.zones.get", { params: { id: zoneId } }).pipe(Effect.flip, Effect.provide(api)),
    );
    expect(error._tag).toBe("ApiDrift");
    expect(error._tag === "ApiDrift" && error.detail).toMatch(/Id/);
  });

  test("an answer with a null the overlay allows (undeclaredNulls) isn't drift, though the client's Schema says it is", async () => {
    const list = await Effect.runPromise(
      read("apps.list", { params: {} }).pipe(
        Effect.provide(
          apiInMemory({
            "apps.list": {
              value: {
                items: [{ id: "a1", name: "worker", description: "", displayEndpoint: null, status: "active" }],
                meta: { totalItems: 1 },
                cursor: null,
              },
            },
          }),
        ),
      ),
    );
    expect(list.items?.[0]?.displayEndpoint).toBeNull();
  });

  test("an API without a client (Stream) is typed from the IR's JSON Schema and checked with it", async () => {
    type Video = CommandResponses["stream.videos.get"];
    expectTypeOf<Video["guid"]>().toEqualTypeOf<string>();
    expect(responseSchema("stream.videos.get")).toBeDefined();
  });

  test("every command with a declared answer has a type, and a Schema unless its client exports none", () => {
    // The database and Magic Containers clients export their component Schemas, not each operation's answer.
    const exportNone = new Set(["database", "containers"]);
    for (const command of Catalogue.commands) {
      if (!command.response || exportNone.has(command.client)) continue;
      expect(responseSchema(command.id), command.id).toBeDefined();
    }
  });
});
