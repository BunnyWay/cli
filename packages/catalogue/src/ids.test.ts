/**
 * Id brands: generated from the IR, applied by the input codecs, and
 * checked by the compiler on every `read` and `run` a use case makes.
 */
import { Effect, Exit, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { apiFake, run } from "./api.ts";
import { Catalogue, type CommandMeta, findCommand } from "./catalogue.ts";
import { idSchemas, PullZoneId, StorageZoneId } from "./generated/ids.ts";
import { buildInput } from "./operation.ts";

const brandOf = (id: string, param: string) =>
  (findCommand(id) as CommandMeta).params.find((each) => each.name === param)?.brand;

describe("naming", () => {
  test("every parameter that names a pull zone takes the same brand, whatever the spec calls it", () => {
    expect(brandOf("pullzones.get", "id")).toBe("PullZoneId");
    expect(brandOf("pullzones.edge-rules.delete", "pullZoneId")).toBe("PullZoneId");
    expect(brandOf("statistics.safe-hop", "pullZoneId")).toBe("PullZoneId");
  });

  test("nested ids are named for what they are, not for the generic `id`", () => {
    expect(brandOf("dns.records.delete", "zoneId")).toBe("DnsZoneId");
    expect(brandOf("dns.records.delete", "id")).toBe("DnsRecordId");
    expect(brandOf("storage.zones.get", "id")).toBe("StorageZoneId");
    expect(brandOf("stream.libraries.get", "id")).toBe("VideoLibraryId");
    expect(brandOf("db.get", "db_id")).toBe("DatabaseId");
  });

  test("every brand a parameter names exists, with one type", () => {
    const declared = new Map((Catalogue.ids ?? []).map((id) => [id.name, id.type]));
    for (const command of Catalogue.commands) {
      for (const param of command.params) {
        if (!param.brand) continue;
        expect(declared.get(param.brand), `${command.id} {${param.name}}`).toBe(param.type);
        expect(idSchemas[param.brand]).toBeDefined();
      }
    }
  });
});

describe("decoding", () => {
  const build = (id: string, params: Record<string, unknown>) =>
    Effect.runPromiseExit(buildInput(findCommand(id) as CommandMeta, { params }));

  test("an id decodes to its brand, and the number sent is unchanged", async () => {
    const exit = await build("pullzones.get", { id: 7 });
    expect(Exit.isSuccess(exit) && exit.value).toEqual({ path: { id: 7 } });
    expect(Schema.is(PullZoneId)(7)).toBe(true);
  });

  test("an id that can't be one fails before anything is sent", async () => {
    for (const bad of [0, -3]) {
      const exit = await build("pullzones.get", { id: bad });
      expect(Exit.isFailure(exit) ? String(exit.cause) : "succeeded").toMatch(/id:/);
    }
  });
});

describe("the compiler", () => {
  test("a storage zone's id can't be sent where a pull zone's belongs", async () => {
    const zone = Schema.decodeUnknownSync(StorageZoneId)(3);
    const pull = Schema.decodeUnknownSync(PullZoneId)(3);
    const sent: Array<string> = [];
    const api = apiFake((command) => Effect.sync(() => sent.push(command)));
    await Effect.runPromise(run("pullzones.get", { params: { id: pull } }).pipe(Effect.provide(api)));
    // @ts-expect-error: a StorageZoneId is not a PullZoneId
    await Effect.runPromise(run("pullzones.get", { params: { id: zone } }).pipe(Effect.provide(api)));
    // @ts-expect-error: nor is a plain number
    await Effect.runPromise(run("pullzones.get", { params: { id: 3 } }).pipe(Effect.provide(api)));
    // A command named at run time takes any params, as a settings group's does.
    const named: string = "pullzones.get";
    await Effect.runPromise(run(named, { params: { id: 3 } }).pipe(Effect.provide(api)));
    expect(sent).toHaveLength(4);
  });
});
