import { describe, expect } from "bun:test";
import { ApiRejected, ApiUnreachable } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Option } from "effect";
import { SEEDED_ZONES, seededPullZones } from "../../testing/account.ts";
import { memoryPullZones } from "../../testing/memory/pull-zone-hostnames.ts";
import {
  type DomainName,
  domainNameFrom,
  removable,
} from "../domain/hostname.ts";
import { PullZoneHostnames } from "../ports/pull-zone-hostnames.ts";
import {
  addHostname,
  enableSsl,
  findAttached,
  HostnameAddedZoneUnread,
  removeHostname,
} from "./hostnames.ts";

const ZONE = SEEDED_ZONES.alpha;
const SYSTEM = "alpha-zone.b-cdn.test";

const named = (text: string): DomainName =>
  Option.getOrThrow(domainNameFrom(text));

const world = () => {
  const memory = memoryPullZones(seededPullZones());
  const provide = Effect.provideService(PullZoneHostnames, memory.hostnames);
  const names = () =>
    (memory.zones().get(ZONE) ?? []).map((hostname) => hostname.name).sort();
  return { memory, provide, names };
};

const refusedAdd = new ApiRejected({
  operation: "add",
  status: 400,
  message: "The hostname is already registered.",
});

const unreachable = new ApiUnreachable({ operation: "list" });

describe("addHostname", () => {
  effectTest(
    "an add that works: the zone as read after it, the CNAME target, the name attached, and not already there",
    () =>
      Effect.gen(function* () {
        const { memory, provide } = world();
        const added = yield* provide(
          addHostname(ZONE, named("New.example.net")),
        );
        expect(added.alreadyAttached).toBe(false);
        expect(added.cnameTarget).toEqual(Option.some(SYSTEM));
        expect(added.hostnames.map((hostname) => hostname.name)).toContain(
          "New.example.net",
        );
        expect(Option.getOrThrow(added.attached).entry.name).toBe(
          "New.example.net",
        );
        expect(memory.calls).toEqual(["add", "list"]);
      }),
  );

  effectTest(
    "the add fails and the zone lists the name: done, already attached, with that one read",
    () =>
      Effect.gen(function* () {
        const { memory, provide, names } = world();
        const before = names();
        memory.faults.push({ operation: "add", failure: refusedAdd });
        const added = yield* provide(
          addHostname(ZONE, named("PLAIN.example.org")),
        );
        expect(added.alreadyAttached).toBe(true);
        expect(added.cnameTarget).toEqual(Option.some(SYSTEM));
        const attached = Option.getOrThrow(added.attached);
        expect(attached.entry.name).toBe("plain.example.org");
        expect(String(attached.name)).toBe("PLAIN.example.org");
        // The read made after the failed add is the one handed back: the zone is not read twice.
        expect(memory.calls).toEqual(["add", "list"]);
        expect(names()).toEqual(before);
      }),
  );

  effectTest(
    "the add fails and the zone does not list the name: the add's own failure",
    () =>
      Effect.gen(function* () {
        const { memory, provide } = world();
        memory.faults.push({ operation: "add", failure: refusedAdd });
        const failure = yield* Effect.flip(
          provide(addHostname(ZONE, named("new.example.net"))),
        );
        expect(failure).toBe(refusedAdd);
      }),
  );

  effectTest(
    "the add fails and the zone cannot be read: the add's own failure, not the read's",
    () =>
      Effect.gen(function* () {
        const { memory, provide } = world();
        memory.faults.push(
          { operation: "add", failure: refusedAdd },
          { operation: "list", failure: unreachable },
        );
        const failure = yield* Effect.flip(
          provide(addHostname(ZONE, named("plain.example.org"))),
        );
        expect(failure).toBe(refusedAdd);
        expect(memory.calls).toEqual(["add", "list"]);
      }),
  );

  effectTest(
    "an add that worked and a listing that does not show the name: a success, with nothing attached",
    () =>
      Effect.gen(function* () {
        const { memory } = world();
        // The add is answered as done and changes nothing: the listing after it lacks the name.
        const service = {
          ...memory.hostnames,
          add: () => Effect.void,
        };
        const added = yield* addHostname(ZONE, named("new.example.net")).pipe(
          Effect.provideService(PullZoneHostnames, service),
        );
        expect(added.alreadyAttached).toBe(false);
        expect(added.attached).toEqual(Option.none());
        expect(added.cnameTarget).toEqual(Option.some(SYSTEM));
      }),
  );

  effectTest(
    "an add that worked and a zone that then cannot be read: a failure that says the name was added, with the read's failure inside",
    () =>
      Effect.gen(function* () {
        const { memory, provide } = world();
        memory.faults.push({ operation: "list", failure: unreachable });
        const failure = yield* Effect.flip(
          provide(addHostname(ZONE, named("new.example.net"))),
        );
        expect(failure).toEqual(
          new HostnameAddedZoneUnread({
            zone: ZONE,
            name: named("new.example.net"),
            cause: unreachable,
          }),
        );
        // The add was sent, and happened.
        expect(memory.calls).toEqual(["add", "list"]);
        expect(
          (memory.zones().get(ZONE) ?? []).map((hostname) => hostname.name),
        ).toContain("new.example.net");
      }),
  );

  effectTest("a zone without a system hostname has no CNAME target", () =>
    Effect.gen(function* () {
      const seeded = seededPullZones();
      const memory = memoryPullZones(
        new Map(seeded).set(
          ZONE,
          (seeded.get(ZONE) ?? []).filter((hostname) => !hostname.system),
        ),
      );
      const added = yield* addHostname(ZONE, named("new.example.net")).pipe(
        Effect.provideService(PullZoneHostnames, memory.hostnames),
      );
      expect(added.cnameTarget).toEqual(Option.none());
    }),
  );
});

describe("findAttached", () => {
  effectTest("reads the zone and hands back the name as attached", () =>
    Effect.gen(function* () {
      const { memory, provide } = world();
      const attached = yield* provide(
        findAttached(ZONE, named("Shop.Example.com")),
      );
      expect(attached.entry.name).toBe("shop.example.com");
      expect(attached.zone).toBe(ZONE);
      expect(memory.calls).toEqual(["list"]);
    }),
  );

  effectTest(
    "a name the zone does not have is HostnameNotOnZone, with the zone and the name as typed; a name on another zone is not this zone's",
    () =>
      Effect.gen(function* () {
        const { provide } = world();
        for (const name of [
          "Elsewhere.example.net",
          "beta-zone-a.b-cdn.test",
        ]) {
          const failure = yield* Effect.flip(
            provide(findAttached(ZONE, named(name))),
          );
          expect(failure).toMatchObject({
            _tag: "HostnameNotOnZone",
            zone: ZONE,
            name,
          });
        }
      }),
  );

  effectTest("a zone that is not there is PullZoneNotFound", () =>
    Effect.gen(function* () {
      const { provide } = world();
      const failure = yield* Effect.flip(
        provide(findAttached(SEEDED_ZONES.missing, named("a.example.net"))),
      );
      expect(failure._tag).toBe("PullZoneNotFound");
    }),
  );
});

describe("enableSsl", () => {
  for (const force of [true, false]) {
    effectTest(
      `a certificate, then force SSL set to ${force}: in that order, and the zone shows both`,
      () =>
        Effect.gen(function* () {
          const { memory, provide } = world();
          const name = named(force ? "plain.example.org" : "shop.example.com");
          const attached = yield* provide(findAttached(ZONE, name));
          // The control for "off": the hostname forced SSL before.
          expect(attached.entry.forceSsl).toBe(!force);
          yield* provide(enableSsl(attached, force));
          expect(memory.calls).toEqual([
            "list",
            "issueCertificate",
            "setForceSsl",
          ]);
          expect(
            (yield* provide(findAttached(ZONE, name))).entry,
          ).toMatchObject({
            certified: true,
            forceSsl: force,
          });
        }),
    );
  }

  effectTest(
    "no certificate landing fails with CertificateNotIssued, and force SSL is not sent",
    () =>
      Effect.gen(function* () {
        const { memory, provide } = world();
        memory.certificateSilent.add("plain.example.org");
        const attached = yield* provide(
          findAttached(ZONE, named("plain.example.org")),
        );
        const failure = yield* Effect.flip(provide(enableSsl(attached, true)));
        expect(failure._tag).toBe("CertificateNotIssued");
        expect(memory.calls).toEqual(["list", "issueCertificate"]);
      }),
  );

  effectTest(
    "a force SSL the API refuses after the certificate fails with that refusal, and the certificate stays",
    () =>
      Effect.gen(function* () {
        const { memory, provide } = world();
        const refused = new ApiRejected({
          operation: "setForceSsl",
          status: 400,
          message: "The requested hostname does not support SSL",
          field: "Hostname",
        });
        memory.faults.push({ operation: "setForceSsl", failure: refused });
        const name = named("plain.example.org");
        const attached = yield* provide(findAttached(ZONE, name));
        expect(yield* Effect.flip(provide(enableSsl(attached, true)))).toBe(
          refused,
        );
        expect((yield* provide(findAttached(ZONE, name))).entry).toMatchObject({
          certified: true,
          forceSsl: false,
        });
      }),
  );
});

describe("removeHostname", () => {
  effectTest("takes the hostname off its zone", () =>
    Effect.gen(function* () {
      const { provide, names } = world();
      const attached = yield* provide(
        findAttached(ZONE, named("plain.example.org")),
      );
      yield* provide(removeHostname(Either.getOrThrow(removable(attached))));
      expect(names()).toEqual([SYSTEM, "shop.example.com"]);
    }),
  );
});

describe("a hostname this package did not make", () => {
  effectTest(
    "is a defect in the use cases that would write for it: the zone is as it was",
    () =>
      Effect.gen(function* () {
        const { provide, names } = world();
        const attached = yield* provide(
          findAttached(ZONE, named("plain.example.org")),
        );
        const before = names();
        // Neither copy needs a cast: `Object.assign` type-checks where a spread does not.
        // Plain copies of a hostname that is on the zone: were they taken, the certificate would be issued and the name removed.
        const copied = Object.assign({}, attached);
        const forged = Object.assign(
          {},
          Either.getOrThrow(removable(attached)),
        );
        for (const write of [enableSsl(copied, true), removeHostname(forged)]) {
          const exit = yield* Effect.exit(provide(write));
          expect(exit._tag === "Failure" && exit.cause._tag).toBe("Die");
        }
        expect(names()).toEqual(before);
      }),
  );
});
