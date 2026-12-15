import { Progress } from "@bunny.net/effect-kit";
import { Data, Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest, saveManifest } from "@/core/manifest.ts";
import type { OutputFormat } from "@/core/types.ts";
import type { StorageZoneModel } from "./api.ts";
import { STORAGE_MANIFEST, type StorageZoneManifest } from "./constants.ts";

export class StorageZoneNotFound extends Data.TaggedError(
  "StorageZoneNotFound",
)<{ readonly ref: string }> {}

/** No zone was named, none is linked, and nobody can pick one. */
export class StorageZoneRequired extends Data.TaggedError(
  "StorageZoneRequired",
)<Record<never, never>> {}

export class NoStorageZones extends Data.TaggedError("NoStorageZones")<
  Record<never, never>
> {}

/** One zone by ID, passwords included. */
export const getZone = (id: number) =>
  Effect.map(
    call("storage.zones.get", { path: { id } }),
    (value) => value as StorageZoneModel,
  );

/** Every zone, sorted by name; `search` narrows by name on the server. */
export const listZones = (search?: string) =>
  Effect.map(
    call("storage.zones.list", search ? { query: { search } } : {}),
    (value) =>
      [...((value ?? []) as StorageZoneModel[])].sort((a, b) =>
        (a.Name ?? "").localeCompare(b.Name ?? ""),
      ),
  );

/** A numeric ID directly, else the zone whose name matches, re-read by ID so the passwords come with it. */
export const findZone = (nameOrId: string) =>
  Effect.gen(function* () {
    const ref = nameOrId.trim();
    if (!ref) return yield* new StorageZoneRequired();
    if (/^\d+$/.test(ref)) return yield* getZone(Number(ref));
    const match = (yield* listZones(ref)).find(
      (zone) => (zone.Name ?? "").toLowerCase() === ref.toLowerCase(),
    );
    if (!match?.Id) return yield* new StorageZoneNotFound({ ref: nameOrId });
    return yield* getZone(match.Id);
  });

/** Point `.bunny/storage.json` at the zone. */
export const writeStorageManifest = (zone: StorageZoneModel) =>
  Effect.sync(() =>
    saveManifest<StorageZoneManifest>(STORAGE_MANIFEST, {
      id: zone.Id ?? 0,
      name: zone.Name ?? undefined,
    }),
  );

export const linkedZone = Effect.sync(
  () =>
    loadManifest<StorageZoneManifest>(
      STORAGE_MANIFEST,
    ) as Partial<StorageZoneManifest>,
);

export interface ResolveOptions {
  readonly output: OutputFormat;
  /** No picker: a destructive command must not act on a zone nobody named. */
  readonly force?: boolean;
  /** Offer to link the directory to a zone picked from the list. */
  readonly offerLink?: boolean;
  /** Always pick, for `storage link`. */
  readonly ignoreManifest?: boolean;
}

/** The zone named, else the linked one, else one picked from the list when somebody can answer. */
export const resolveZone = (ref: string | undefined, options: ResolveOptions) =>
  Effect.gen(function* () {
    if (ref)
      return yield* Progress.step("Resolving storage zone...")(findZone(ref));

    if (!options.ignoreManifest) {
      const manifest = yield* linkedZone;
      if (manifest.id) {
        return yield* Progress.step("Loading linked storage zone...")(
          getZone(manifest.id),
        );
      }
    }

    const interactivity = yield* Interactivity;
    if (options.force || !(yield* interactivity.canPrompt(options.output))) {
      return yield* new StorageZoneRequired();
    }

    const zones = yield* Progress.step("Fetching storage zones...")(
      listZones(),
    );
    if (zones.length === 0) return yield* new NoStorageZones();

    const prompt = yield* Prompt;
    const id = yield* prompt.select({
      message: "Storage zone:",
      choices: zones.map((zone) => ({
        title: zone.Name ?? String(zone.Id),
        value: zone.Id ?? 0,
      })),
    });
    const zone = yield* Progress.step("Loading storage zone...")(getZone(id));

    if (
      options.offerLink &&
      (yield* prompt.offer({ message: `Link this directory to ${zone.Name}?` }))
    ) {
      yield* writeStorageManifest(zone);
      const output = yield* Output;
      yield* output.success(
        `Linked this directory to storage zone ${zone.Name}.`,
      );
    }
    return zone;
  });
