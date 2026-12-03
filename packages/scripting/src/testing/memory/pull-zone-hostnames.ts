import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { type Duration, Effect, Option } from "effect";
import {
  type AttachedHostname,
  attachedTo,
  CertificateNotIssued,
  HostnameId,
  type PullZoneId,
  PullZoneNotFound,
  spentHostname,
  systemFirst,
  type ZoneHostname,
} from "../../pullzone/domain/hostname.ts";
import type { PullZoneHostnamesService } from "../../pullzone/ports/pull-zone-hostnames.ts";
import type { MemoryPullZones, MemoryStore } from "./account.ts";

export type { MemoryPullZones } from "./account.ts";

type Operation = keyof PullZoneHostnamesService;

/**
 * Something the test makes an operation do in place of, or before, its
 * work. The in-memory adapter gives an API failure in no other way: a
 * write the API would refuse is a mistake of the caller's here, and dies.
 */
export interface MemoryFault {
  readonly operation: Operation;
  /** What the call fails with. Left out, the call does its work (after `delay`, if any). */
  readonly failure?: RemoteFailure;
  /** How many matching calls it applies to; all of them when left out. */
  readonly times?: number;
  /** Lets this many matching calls through first. */
  readonly after?: number;
  /** Time that passes on the clock before the answer, failing or not. */
  readonly delay?: Duration.DurationInput;
}

export interface MemoryPullZoneHostnames {
  readonly hostnames: PullZoneHostnamesService;
  /** Faults, tried in order; the first that matches a call applies to it. */
  readonly faults: MemoryFault[];
  /** Names, in lower case, whose certificate request is accepted with no certificate landing. */
  readonly certificateSilent: Set<string>;
  /** The zones as they stand. */
  readonly zones: () => MemoryPullZones;
  /** The calls made, in order, faulted or not. */
  readonly calls: ReadonlyArray<Operation>;
}

/** Why a write died: said in the defect, for the test that reads it. */
const outsideThePromise = (what: string) =>
  Effect.dieMessage(
    `in-memory PullZoneHostnames: ${what}. The port does not promise this write; over the API it is a refusal.`,
  );

/**
 * `PullZoneHostnames` over zones held in memory, with what a test needs to
 * steer it. A failure leaves the zones as they were.
 */
export const memoryPullZones = (
  source: MemoryPullZones | MemoryStore,
): MemoryPullZoneHostnames => {
  // Over a store, the zones are the store's: a zone a script's creation made is read here. Over a seed, a copy of its own.
  const store: Pick<MemoryStore, "zones"> =
    "account" in source ? source : { zones: new Map(source) };
  const faults: MemoryFault[] = [];
  const seen = new Map<MemoryFault, number>();
  const calls: Operation[] = [];
  const certificateSilent = new Set<string>();

  const faultFor = (operation: Operation): MemoryFault | undefined => {
    for (const fault of faults) {
      if (fault.operation !== operation) continue;
      const count = seen.get(fault) ?? 0;
      seen.set(fault, count + 1);
      const after = fault.after ?? 0;
      if (count < after) continue;
      if (fault.times !== undefined && count >= after + fault.times) continue;
      return fault;
    }
    return undefined;
  };

  /** One call of the port: counted, then faulted or done. */
  const call = <A, E>(
    operation: Operation,
    work: Effect.Effect<A, E>,
  ): Effect.Effect<A, E | RemoteFailure> =>
    Effect.suspend(() => {
      calls.push(operation);
      const fault = faultFor(operation);
      if (fault === undefined) return work;
      const answer: Effect.Effect<A, E | RemoteFailure> =
        fault.failure === undefined ? work : Effect.fail(fault.failure);
      return fault.delay === undefined
        ? answer
        : Effect.zipRight(Effect.sleep(fault.delay), answer);
    });

  /** The zone's entry for an attached hostname, as the zone stands now. */
  const current = (hostname: AttachedHostname) =>
    Option.map(
      attachedTo(
        hostname.zone,
        store.zones.get(hostname.zone) ?? [],
        hostname.name,
      ),
      ({ entry }) => entry,
    );

  const replace = (
    zone: PullZoneId,
    change: (held: ReadonlyArray<ZoneHostname>) => ReadonlyArray<ZoneHostname>,
  ): void => {
    store.zones = new Map(store.zones).set(
      zone,
      change(store.zones.get(zone) ?? []),
    );
  };

  const change = (
    hostname: AttachedHostname,
    entry: ZoneHostname,
    to: Partial<ZoneHostname>,
  ): void =>
    replace(hostname.zone, (held) =>
      held.map((candidate) =>
        candidate.id === entry.id ? { ...candidate, ...to } : candidate,
      ),
    );

  const nextId = (): HostnameId =>
    HostnameId.make(
      Math.max(
        0,
        ...[...store.zones.values()].flatMap((held) =>
          held.map(({ id }) => id),
        ),
      ) + 1,
    );

  const hostnames: PullZoneHostnamesService = {
    list: (zone) =>
      call(
        "list",
        Effect.suspend(() => {
          const held = store.zones.get(zone);
          return held === undefined
            ? Effect.fail(new PullZoneNotFound({ zone }))
            : Effect.succeed([...held].sort(systemFirst));
        }),
      ),
    add: (zone, name) =>
      call(
        "add",
        Effect.suspend(() => {
          if (!store.zones.has(zone)) {
            return outsideThePromise(
              `an add to zone ${zone}, which is not there`,
            );
          }
          const taken = [...store.zones.entries()].some(([id, held]) =>
            Option.isSome(attachedTo(id, held, name)),
          );
          if (taken) {
            return outsideThePromise(
              `an add of ${name}, which a zone already holds`,
            );
          }
          const id = nextId();
          replace(zone, (held) => [
            ...held,
            {
              id,
              name,
              system: false,
              managed: false,
              certified: false,
              certificateStated: true,
              forceSsl: false,
              provision: "unknown",
              key: "ecdsa",
            },
          ]);
          return Effect.void;
        }),
      ),
    remove: (given) =>
      Effect.suspend(() => {
        const { attached } = spentHostname(given);
        return call(
          "remove",
          Effect.suspend(() =>
            Option.match(current(attached), {
              onNone: () =>
                outsideThePromise(
                  `a remove of ${attached.name}, which zone ${attached.zone} no longer holds`,
                ),
              onSome: (entry) => {
                replace(attached.zone, (held) =>
                  held.filter((candidate) => candidate.id !== entry.id),
                );
                return Effect.void;
              },
            }),
          ),
        );
      }),
    setForceSsl: (given, on) =>
      Effect.suspend(() => {
        const hostname = spentHostname(given);
        return call(
          "setForceSsl",
          Effect.suspend(() =>
            Option.match(current(hostname), {
              onNone: () =>
                outsideThePromise(
                  `force SSL for ${hostname.name}, which zone ${hostname.zone} no longer holds`,
                ),
              onSome: (entry) => {
                // Decided from the zone as it stands, not from the value passed, which was read before any certificate.
                if (on && !entry.certified) {
                  return outsideThePromise(
                    `force SSL turned on for ${hostname.name}, which has no certificate`,
                  );
                }
                change(hostname, entry, { forceSsl: on });
                return Effect.void;
              },
            }),
          ),
        );
      }),
    issueCertificate: (given) =>
      Effect.suspend(() => {
        const hostname = spentHostname(given);
        return call(
          "issueCertificate",
          Effect.suspend(() =>
            Option.match(current(hostname), {
              onNone: () =>
                outsideThePromise(
                  `a certificate for ${hostname.name}, which zone ${hostname.zone} no longer holds`,
                ),
              onSome: (entry) => {
                if (certificateSilent.has(hostname.name.toLowerCase())) {
                  return Effect.fail(
                    new CertificateNotIssued({ name: hostname.name }),
                  );
                }
                // Both together: "not stated, yet certified" is a state nothing means.
                change(hostname, entry, {
                  certified: true,
                  certificateStated: true,
                  provision: "http01",
                });
                return Effect.void;
              },
            }),
          ),
        );
      }),
  };

  return {
    hostnames,
    faults,
    certificateSilent,
    zones: () => store.zones,
    calls,
  };
};

/** `PullZoneHostnames` over zones held in memory. */
export const memoryPullZoneHostnames = (
  source: MemoryPullZones | MemoryStore,
): PullZoneHostnamesService => memoryPullZones(source).hostnames;
