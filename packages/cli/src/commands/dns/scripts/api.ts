import type { components } from "@bunny.net/openapi-client/generated/compute.d.ts";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import { refuse } from "../effect.ts";
import { SCRIPT_TYPE_DNS } from "./constants.ts";

export type EdgeScript = components["schemas"]["EdgeScriptModel"];

interface ScriptPage {
  readonly Items?: ReadonlyArray<EdgeScript> | null;
  readonly HasMoreItems?: boolean;
}

/** A script by ID, refused unless it is a Scriptable DNS script, so a CDN or Middleware script is never linked, deployed or attached as one. */
export const fetchDnsScript = (id: number) =>
  Effect.gen(function* () {
    const data = (yield* call("dns.scripts.get", { path: { id } })) as
      | EdgeScript
      | undefined;
    if (!data) return yield* refuse(`DNS script ${id} not found.`);
    if (data.ScriptType !== SCRIPT_TYPE_DNS) {
      return yield* refuse(
        `Script ${id} is not a Scriptable DNS script.`,
        "Pass the ID of a DNS script, or create one with `bunny dns scripts create`.",
      );
    }
    return data;
  });

/** Every DNS script on the account, sorted by name. */
export const fetchDnsScripts = Effect.gen(function* () {
  const scripts: EdgeScript[] = [];
  for (let page = 1; ; page++) {
    const data = ((yield* call("dns.scripts.list", {
      query: { type: [SCRIPT_TYPE_DNS], page, perPage: 1000 },
    })) ?? {}) as ScriptPage;
    scripts.push(...(data.Items ?? []));
    if (!data.HasMoreItems) break;
  }
  return scripts.sort((a, b) => (a.Name ?? "").localeCompare(b.Name ?? ""));
});

/** Create a DNS script with no linked pull zone. */
export const createDnsScript = (name: string) =>
  Effect.gen(function* () {
    const data = (yield* call("dns.scripts.create", {
      body: {
        Name: name,
        ScriptType: SCRIPT_TYPE_DNS,
        CreateLinkedPullZone: false,
      },
    })) as EdgeScript | undefined;
    if (data?.Id == null) return yield* refuse("Failed to create DNS script.");
    return { id: data.Id, name: data.Name ?? name };
  });

/** Upload code to a DNS script, as an unpublished deployment. */
export const uploadCode = (id: number, code: string) =>
  Effect.asVoid(
    call("dns.scripts.upload", { path: { id }, body: { Code: code } }),
  );

/** Publish the latest uploaded code as the live release. */
export const publishScript = (id: number) =>
  Effect.asVoid(
    call("dns.scripts.publish", { path: { id, uuid: null }, body: {} }),
  );
