/**
 * What you can do with a storage zone, through the `Api` port.
 *
 * `create` makes the zone and, when asked, the pull zone that serves it
 * (with a custom hostname on it), which is the pull zone's own `create`.
 * Each step only runs if the one before worked. A failure part-way is
 * `Incomplete`, with what already exists and the zone's id.
 */
import { CommandInputError, read, run, type ZoneAddress } from "@bunny.net/catalogue";
import { Effect } from "effect";
import type { StorageConnectionInput, StorageZonesUpdateInput } from "../generated/inputs.ts";
import { Incomplete, notFoundAs, stoppedAt } from "../kernel/errors.ts";
import type { StorageZoneId } from "../kernel/ids.ts";
import * as PullZones from "../pullzones/index.ts";
import {
  connectionFromZone,
  holdsMainZone,
  renderClientConfig,
  storageZoneFromResources,
  zoneTierName,
} from "./mapping.ts";
import type { ConnectionArgs, CreateRequest, StorageZone, Tier } from "./model.ts";

const OBJECT = "Storage zone";

/** A pull zone the storage zone lists, as it shows it: the address is the pull zone's to say. */
const serving = (pull: { readonly Id?: number; readonly Name?: string | null }) => ({
  id: pull.Id ?? 0,
  name: pull.Name ?? "",
  url: PullZones.pullZoneUrl(pull),
});

/** Where the zone's files are, for the `Files` port: its storage API host, name and password. */
export const zoneAddress = (zone: StorageZone): ZoneAddress => ({
  hostname: zone.connection.hostname,
  zone: zone.name,
  password: zone.connection.password,
});

export const readStorageZone = (id: StorageZoneId) =>
  Effect.gen(function* () {
    const zone = yield* read("storage.zones.get", { params: { id } }).pipe(notFoundAs(OBJECT, id));

    return yield* storageZoneFromResources(zone, (zone.PullZones ?? []).map(serving));
  });

/** How to connect to the zone, with the password only when it's asked for. */
export const readConnection = (id: StorageZoneId, input: StorageConnectionInput, args?: ConnectionArgs) =>
  read("storage.zones.get", { params: { id } }).pipe(
    notFoundAs(OBJECT, id),
    // A client config is useless without the password, so --format implies it.
    Effect.flatMap((zone) =>
      connectionFromZone(zone, { readOnly: input.readOnly, show: input.showPassword || input.format !== undefined }),
    ),
    Effect.flatMap((connection) => {
      if (input.format === undefined || !args) return Effect.succeed(connection);
      const format = args.formats.find((each) => each.id === input.format);
      if (!format) return Effect.fail(new CommandInputError({ message: `No client format "${input.format}"` }));
      const config = renderClientConfig(format, connection, args.sdkRegions);
      return config === undefined
        ? Effect.fail(
            new CommandInputError({
              message: `${connection.username} was made without S3, which can't be turned on later, so ${format.id} can't reach it. Try --format sdk`,
            }),
          )
        : Effect.succeed({ ...connection, format: format.id, config });
    }),
  );

export const createStorageZone = (request: CreateRequest) =>
  Effect.gen(function* () {
    const zone = yield* read("storage.zones.create", {
      params: {},
      body: {
        Name: request.name,
        Region: request.region,
        ZoneTier: zoneTierName(request.tier),
        ...(request.replicas !== undefined ? { ReplicationRegions: request.replicas } : {}),
      },
    });
    const done = { storageZone: { id: zone.Id, name: zone.Name } };
    const made = zone.Id !== undefined ? { made: zone.Id } : {};

    if (!request.pullZone) return yield* storageZoneFromResources(zone, []);

    const pullZone = yield* PullZones.createPullZone({
      name: request.name,
      ...(zone.Id !== undefined ? { originStorage: zone.Id } : {}),
      ...(request.domain ? { domains: [request.domain] } : {}),
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "Incomplete"
          ? new Incomplete({
              step: error.step,
              reason: error.reason,
              completed: { ...done, ...error.completed },
              ...made,
            })
          : stoppedAt("Creating the pull zone", done, zone.Id)(error),
      ),
    );

    return yield* storageZoneFromResources(zone, [{ id: pullZone.id, name: pullZone.name, url: pullZone.url }]);
  });

/** Add replicas (the API never removes one), then read the zone back. */
export const updateStorageZone = (id: StorageZoneId, input: StorageZonesUpdateInput) =>
  Effect.gen(function* () {
    yield* run("storage.zones.update", { params: { id }, body: { ReplicationZones: input.replicas } });

    return yield* readStorageZone(id);
  });

/** Main regions a zone of `tier` can live in, for picking one. */
export const mainRegions = (tier: Tier) =>
  Effect.map(read("storage.regions", { params: {} }), (regions) => {
    const seen = new Set<string>();
    return regions.flatMap((region) => {
      const code = region.Code ?? "";
      if (!code || !holdsMainZone(region, tier) || seen.has(code)) return [];
      seen.add(code);
      return [{ title: `${region.Name ?? code} (${code})`, value: code }];
    });
  });
