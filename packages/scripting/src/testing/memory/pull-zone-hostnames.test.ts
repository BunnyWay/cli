import { describe, expect } from "bun:test";
import { ApiRejected, type RemoteFailure } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Cause, Effect, Either, Exit, Fiber, Option, TestClock } from "effect";
import {
  type AttachedHostname,
  attachedTo,
  type DomainName,
  domainNameFrom,
  type PullZoneId,
  removable,
} from "../../pullzone/domain/hostname.ts";
import { SEEDED_ZONES, seededPullZones } from "../account.ts";
import { memoryPullZones } from "./pull-zone-hostnames.ts";

/**
 * What the in-memory `PullZoneHostnames` does that the contract has no
 * clause for. A write the port does not promise dies here, where the API
 * refuses: a use-case test cannot then pass on a write the API would turn
 * down. This is unlike the in-memory `remove` of an environment entry and
 * `publish`, which change nothing and succeed.
 */

const ZONE = SEEDED_ZONES.alpha;

const named = (text: string): DomainName =>
  Option.getOrThrow(domainNameFrom(text));

const world = () => {
  const memory = memoryPullZones(seededPullZones());
  const attached = (name: string, zone: PullZoneId = ZONE): AttachedHostname =>
    Option.getOrThrow(
      attachedTo(zone, memory.zones().get(zone) ?? [], named(name)),
    );
  return { memory, attached };
};

/** The exit is a die, not a failure, and its message says what was asked. */
const expectDied = (exit: Exit.Exit<unknown, unknown>, saying: string) => {
  expect(Exit.isFailure(exit)).toBe(true);
  if (!Exit.isFailure(exit)) return;
  expect(Cause.failures(exit.cause).pipe((failures) => [...failures])).toEqual(
    [],
  );
  expect(Cause.isDie(exit.cause)).toBe(true);
  expect(Cause.pretty(exit.cause)).toContain(saying);
};

const refused = (operation: string, status = 400): RemoteFailure =>
  new ApiRejected({ operation, status, message: "Refused by the test." });

describe("writes the port does not promise die, and leave the zones as they were", () => {
  effectTest("an add of a name the zone already holds, in any case", () =>
    Effect.gen(function* () {
      const { memory } = world();
      const before = memory.zones();
      expectDied(
        yield* Effect.exit(
          memory.hostnames.add(ZONE, named("PLAIN.example.org")),
        ),
        "which a zone already holds",
      );
      expect(memory.zones()).toBe(before);
    }),
  );

  effectTest("an add of a name another zone holds", () =>
    Effect.gen(function* () {
      const { memory } = world();
      const before = memory.zones();
      expectDied(
        yield* Effect.exit(
          memory.hostnames.add(ZONE, named("http01.example.net")),
        ),
        "which a zone already holds",
      );
      expect(memory.zones()).toBe(before);
    }),
  );

  effectTest("an add to a zone that is not there", () =>
    Effect.gen(function* () {
      const { memory } = world();
      const before = memory.zones();
      expectDied(
        yield* Effect.exit(
          memory.hostnames.add(SEEDED_ZONES.missing, named("new.example.net")),
        ),
        "which is not there",
      );
      expect(memory.zones()).toBe(before);
    }),
  );

  effectTest(
    "a remove, a certificate and force SSL for a hostname removed since it was read",
    () =>
      Effect.gen(function* () {
        const { memory, attached } = world();
        const stale = attached("plain.example.org");
        const hostname = Either.getOrThrow(removable(stale));
        yield* memory.hostnames.remove(hostname);
        const after = memory.zones();
        expectDied(
          yield* Effect.exit(memory.hostnames.remove(hostname)),
          "no longer holds",
        );
        expectDied(
          yield* Effect.exit(memory.hostnames.issueCertificate(stale)),
          "no longer holds",
        );
        for (const on of [true, false]) {
          expectDied(
            yield* Effect.exit(memory.hostnames.setForceSsl(stale, on)),
            "no longer holds",
          );
        }
        expect(memory.zones()).toBe(after);
      }),
  );

  effectTest(
    "force SSL turned on for a hostname without a certificate dies; turned off, it succeeds",
    () =>
      Effect.gen(function* () {
        const { memory, attached } = world();
        const before = memory.zones();
        const plain = attached("plain.example.org");
        expectDied(
          yield* Effect.exit(memory.hostnames.setForceSsl(plain, true)),
          "which has no certificate",
        );
        expect(memory.zones()).toBe(before);
        // The control, as recorded: off without a certificate is accepted.
        yield* memory.hostnames.setForceSsl(plain, false);
        expect(attached("plain.example.org").entry.forceSsl).toBe(false);
      }),
  );

  effectTest(
    "on without a certificate is decided from the zone as it stands, not from the value passed",
    () =>
      Effect.gen(function* () {
        const { memory, attached } = world();
        // Read before the certificate: the value says "not certified" for good.
        const readBefore = attached("plain.example.org");
        yield* memory.hostnames.issueCertificate(readBefore);
        expect(readBefore.entry.certified).toBe(false);
        yield* memory.hostnames.setForceSsl(readBefore, true);
        expect(attached("plain.example.org").entry).toMatchObject({
          certified: true,
          forceSsl: true,
        });
      }),
  );
});

describe("the certificate", () => {
  effectTest(
    "issuing states the certificate and sets it together, and touches no other hostname",
    () =>
      Effect.gen(function* () {
        const { memory, attached } = world();
        const others = () =>
          (memory.zones().get(ZONE) ?? []).filter(
            (hostname) => hostname.name !== "plain.example.org",
          );
        const before = others();
        yield* memory.hostnames.issueCertificate(attached("plain.example.org"));
        expect(attached("plain.example.org").entry).toMatchObject({
          certified: true,
          certificateStated: true,
        });
        expect(others()).toEqual(before);
      }),
  );

  effectTest(
    "no hostname, seeded or written, is certified without it being stated",
    () =>
      Effect.gen(function* () {
        const { memory, attached } = world();
        yield* memory.hostnames.add(ZONE, named("new.example.net"));
        yield* memory.hostnames.issueCertificate(attached("new.example.net"));
        yield* memory.hostnames.add(ZONE, named("second.example.net"));
        const all = [...memory.zones().values()].flat();
        expect(all.length).toBeGreaterThan(6);
        expect(
          all.filter(
            (hostname) => hostname.certified && !hostname.certificateStated,
          ),
        ).toEqual([]);
      }),
  );

  effectTest(
    "the silent switch holds for the name given, in any case, and for no other",
    () =>
      Effect.gen(function* () {
        const { memory, attached } = world();
        memory.certificateSilent.add("plain.example.org");
        yield* memory.hostnames.add(ZONE, named("new.example.net"));
        const before = memory.zones();
        const failure = yield* Effect.flip(
          memory.hostnames.issueCertificate(attached("PLAIN.example.org")),
        );
        expect(failure).toMatchObject({
          _tag: "CertificateNotIssued",
          name: "PLAIN.example.org",
        });
        expect(memory.zones()).toBe(before);
        yield* memory.hostnames.issueCertificate(attached("new.example.net"));
        expect(attached("new.example.net").entry.certified).toBe(true);
      }),
  );
});

describe("faults", () => {
  for (const operation of [
    "list",
    "add",
    "remove",
    "setForceSsl",
    "issueCertificate",
  ] as const) {
    effectTest(
      `a fault on ${operation} fails that call with the failure chosen and leaves the zones as they were`,
      () =>
        Effect.gen(function* () {
          const { memory, attached } = world();
          const shop = attached("shop.example.com");
          const failure = refused(operation, 403);
          memory.faults.push({ operation, failure });
          const before = memory.zones();
          const calls: Record<
            typeof operation,
            Effect.Effect<unknown, unknown>
          > = {
            list: memory.hostnames.list(ZONE),
            add: memory.hostnames.add(ZONE, named("new.example.net")),
            remove: memory.hostnames.remove(Either.getOrThrow(removable(shop))),
            setForceSsl: memory.hostnames.setForceSsl(shop, false),
            issueCertificate: memory.hostnames.issueCertificate(shop),
          };
          expect(yield* Effect.flip(calls[operation])).toBe(failure);
          expect(memory.zones()).toBe(before);
          // The others are untouched by it.
          for (const [other, call] of Object.entries(calls)) {
            if (other !== operation && other !== "remove") yield* call;
          }
        }),
    );
  }

  effectTest(
    "`times` bounds a fault, and `after` lets calls through first",
    () =>
      Effect.gen(function* () {
        const { memory } = world();
        const failure = refused("list", 500);
        memory.faults.push({ operation: "list", failure, after: 1, times: 2 });
        const outcomes: string[] = [];
        for (let call = 0; call < 5; call++) {
          const exit = yield* Effect.either(memory.hostnames.list(ZONE));
          outcomes.push(Either.isRight(exit) ? "read" : "failed");
        }
        expect(outcomes).toEqual(["read", "failed", "failed", "read", "read"]);
      }),
  );

  effectTest(
    "the first fault that matches a call applies; a spent one gives way to the next",
    () =>
      Effect.gen(function* () {
        const { memory } = world();
        const first = refused("list", 401);
        const second = refused("list", 400);
        memory.faults.push(
          { operation: "list", failure: first, times: 1 },
          { operation: "list", failure: second },
        );
        expect(yield* Effect.flip(memory.hostnames.list(ZONE))).toBe(first);
        expect(yield* Effect.flip(memory.hostnames.list(ZONE))).toBe(second);
      }),
  );

  effectTest.clocked(
    "a delay holds the answer for the time stated on the clock, failing or not",
    () =>
      Effect.gen(function* () {
        for (const failure of [undefined, refused("list", 500)]) {
          const { memory } = world();
          memory.faults.push({
            operation: "list",
            delay: "3 seconds",
            ...(failure === undefined ? {} : { failure }),
          });
          const fiber = yield* Effect.fork(
            Effect.either(memory.hostnames.list(ZONE)),
          );
          yield* TestClock.adjust("2999 millis");
          expect(Option.isNone(yield* Fiber.poll(fiber))).toBe(true);
          yield* TestClock.adjust("1 millis");
          const answer = yield* Fiber.join(fiber);
          expect(Either.isLeft(answer)).toBe(failure !== undefined);
        }
      }),
  );

  effectTest("every call is counted, in order, faulted or not", () =>
    Effect.gen(function* () {
      const { memory } = world();
      memory.faults.push({ operation: "add", failure: refused("add") });
      yield* memory.hostnames.list(ZONE);
      yield* Effect.either(
        memory.hostnames.add(ZONE, named("new.example.net")),
      );
      yield* memory.hostnames.list(ZONE);
      expect(memory.calls).toEqual(["list", "add", "list"]);
    }),
  );
});
