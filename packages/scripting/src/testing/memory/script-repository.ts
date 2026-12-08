import { Effect, Option } from "effect";
import { HostnameId, PullZoneId } from "../../pullzone/domain/hostname.ts";
import {
  byName,
  isCreatable,
  LinkedPullZoneId,
  type ListedScript,
  type Script,
  ScriptId,
  ScriptNotFound,
} from "../../script/domain/script.ts";
import type { ScriptRepositoryService } from "../../script/ports/script-repository.ts";
import { type MemoryAccount, type MemoryStore, storeOf } from "./account.ts";

/** `ScriptRepository` over an account held in memory. It never fails for a reason the domain has no name for. */
export const memoryScriptRepository = (
  source: MemoryAccount | MemoryStore,
): ScriptRepositoryService => {
  const store = storeOf(source);
  return {
    list: Effect.sync(() =>
      store.account.scripts
        .flatMap(({ variables: _variables, ...script }): ListedScript[] => {
          const { kind } = script;
          return isCreatable(kind) ? [{ ...script, kind }] : [];
        })
        .sort(byName),
    ),
    get: (id) =>
      Effect.suspend(() => {
        const found = store.account.scripts.find((script) => script.id === id);
        return found === undefined
          ? Effect.fail(new ScriptNotFound({ id }))
          : Effect.succeed(found);
      }),
    create: ({ name, kind, pullZone }) =>
      Effect.sync(() => {
        // An id no script, zone or hostname of the store has, as the API gives a new one to each.
        let last = Math.max(
          9000,
          ...store.account.scripts.map((script) => script.id),
          ...[...store.zones.keys()],
          ...[...store.zones.values()].flatMap((held) =>
            held.map((hostname) => hostname.id),
          ),
        );
        const next = () => ++last;
        const id = ScriptId.make(next());
        // As recorded for a creation with a pull zone: the zone answers to two hostnames, both managed, its system one and the one the script gives as its own.
        const zone = Option.map(pullZone, (asked) => {
          const zoneName = Option.getOrElse(asked.name, () => `${name}-zone`);
          const managed = {
            managed: true,
            certified: true,
            certificateStated: true,
            forceSsl: false,
            provision: "managed",
            key: "ecdsa",
          } as const;
          const zoneId = next();
          const system = `${zoneName}.b-cdn.test`;
          const own = `${zoneName}.bunny-run.test`;
          store.zones = new Map(store.zones).set(PullZoneId.make(zoneId), [
            {
              ...managed,
              id: HostnameId.make(next()),
              name: system,
              system: true,
            },
            {
              ...managed,
              id: HostnameId.make(next()),
              name: own,
              system: false,
            },
          ]);
          // The zone under its name, with no origin stated and no rule, as the fake API makes one for a script.
          store.zoneSettings = new Map(store.zoneSettings).set(
            PullZoneId.make(zoneId),
            {
              name: zoneName,
              originType: undefined,
              storageZoneId: undefined,
              rules: [],
            },
          );
          return {
            id: LinkedPullZoneId.make(zoneId),
            name: zoneName,
            system,
            own,
          };
        });
        const created: Script = {
          id,
          name,
          kind,
          lastModified: Option.some(new Date("2026-03-05T10:20:30.000Z")),
          defaultHostname: Option.map(zone, ({ own }) => `https://${own}`),
          systemHostname: Option.map(zone, ({ system }) => `https://${system}`),
          currentRelease: Option.none(),
          pullZones: Option.match(zone, {
            onNone: () => [],
            onSome: ({ id: zoneId, name: zoneName, own }) => [
              { id: zoneId, name: zoneName, hostname: `https://${own}` },
            ],
          }),
          integration: Option.none(),
          monthly: { requests: 0, cpuTimeMs: 0, cost: 0 },
          variables: [],
        };
        // A name already in use is not refused: a second script of that name is made, as recorded.
        store.account = {
          ...store.account,
          scripts: [...store.account.scripts, created],
        };
        return created;
      }),
    delete: (id) =>
      Effect.suspend(() => {
        const { account } = store;
        if (!account.scripts.some((script) => script.id === id)) {
          return Effect.fail(new ScriptNotFound({ id }));
        }
        const without = <V>(map: ReadonlyMap<typeof id, V>) =>
          new Map([...map].filter(([held]) => held !== id));
        store.account = {
          scripts: account.scripts.filter((script) => script.id !== id),
          secrets: without(account.secrets),
          releases: without(account.releases),
          statistics: without(account.statistics),
        };
        return Effect.void;
      }),
  };
};
