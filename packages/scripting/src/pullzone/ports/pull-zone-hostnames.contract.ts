import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Option } from "effect";
import {
  type AttachedHostname,
  attachedTo,
  type DomainName,
  type PullZoneId,
  removable,
  type ZoneHostname,
} from "../domain/hostname.ts";
import type { PullZoneHostnamesService } from "./pull-zone-hostnames.ts";

/** What a `PullZoneHostnames` contract case is handed. */
export interface PullZoneHostnamesSubject {
  readonly hostnames: PullZoneHostnamesService;
  /**
   * A zone and its hostnames as the account stores them, which is not the
   * order they are listed in: its system hostname is not stored first, and
   * its custom ones are not stored by name.
   */
  readonly zone: {
    readonly id: PullZoneId;
    readonly stored: ReadonlyArray<ZoneHostname>;
  };
  /** An id no pull zone has. */
  readonly missing: PullZoneId;
  /** A name no zone of the account holds, in a spelling with a capital. */
  readonly fresh: DomainName;
  /** A custom hostname of `zone` that has no certificate and does not force SSL. */
  readonly uncertified: DomainName;
  /** Makes the next add be refused by the API. */
  readonly refuseAdd: Effect.Effect<void>;
  /** Makes the certificate request for this name be refused by the API. */
  readonly refuseCertificate: (name: DomainName) => Effect.Effect<void>;
  /** Makes the certificate request for this name be accepted with no certificate landing. */
  readonly silentCertificate: (name: DomainName) => Effect.Effect<void>;
}

/** The name as the zone lists it now; the case fails when the zone does not. */
const attached = (s: PullZoneHostnamesSubject, name: DomainName) =>
  Effect.flatMap(s.hostnames.list(s.zone.id), (hostnames) =>
    Option.match(attachedTo(s.zone.id, hostnames, name), {
      onSome: (found): Effect.Effect<AttachedHostname> => Effect.succeed(found),
      onNone: () =>
        Effect.dieMessage(`the subject's zone does not list ${name}`),
    }),
  );

const entryOf = (s: PullZoneHostnamesSubject, name: DomainName) =>
  Effect.map(attached(s, name), ({ entry }) => entry);

export const pullZoneHostnamesContract =
  defineContract<PullZoneHostnamesSubject>("PullZoneHostnames", {
    "list returns a zone's hostnames, the system hostname first and then by name":
      (s) =>
        Effect.gen(function* () {
          const { stored } = s.zone;
          const customs = stored.filter((hostname) => !hostname.system);
          const byName = [...customs].sort((a, b) =>
            a.name.localeCompare(b.name),
          );
          // The subject must tell the orders apart, or this holds of an adapter that sorts nothing.
          expect(stored[0]?.system).toBe(false);
          expect(customs.length).toBeGreaterThan(1);
          expect(customs).not.toEqual(byName);
          expect(yield* s.hostnames.list(s.zone.id)).toEqual([
            ...stored.filter((hostname) => hostname.system),
            ...byName,
          ]);
        }),
    "a hostname holds whether it has a certificate and of what sort, and nothing of the certificate":
      (s) =>
        Effect.gen(function* () {
          for (const hostname of yield* s.hostnames.list(s.zone.id)) {
            expect(Object.keys(hostname).sort()).toEqual([
              "certificateStated",
              "certified",
              "forceSsl",
              "id",
              "key",
              "managed",
              "name",
              "provision",
              "system",
            ]);
          }
        }),
    "list fails with PullZoneNotFound, naming the zone, when no zone has the id":
      (s) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(s.hostnames.list(s.missing));
          expect(failure._tag).toBe("PullZoneNotFound");
          expect(failure).toMatchObject({ zone: s.missing });
        }),
    "add puts the name on the zone, in the spelling given, with no certificate":
      (s) =>
        Effect.gen(function* () {
          // The spelling must be one a lower-casing adapter would change.
          expect(s.fresh).not.toBe(s.fresh.toLowerCase());
          const before = yield* s.hostnames.list(s.zone.id);
          yield* s.hostnames.add(s.zone.id, s.fresh);
          const after = yield* s.hostnames.list(s.zone.id);
          expect(after.map((hostname) => hostname.name).sort()).toEqual(
            [...before.map((hostname) => hostname.name), s.fresh].sort(),
          );
          expect(yield* entryOf(s, s.fresh)).toMatchObject({
            system: false,
            certified: false,
            forceSsl: false,
          });
        }),
    "an add the API refuses fails, and leaves the zone as it was": (s) =>
      Effect.gen(function* () {
        const before = yield* s.hostnames.list(s.zone.id);
        yield* s.refuseAdd;
        const failure = yield* Effect.flip(s.hostnames.add(s.zone.id, s.fresh));
        expect(failure._tag).toBe("ApiRejected");
        expect(yield* s.hostnames.list(s.zone.id)).toEqual(before);
      }),
    "remove takes the hostname off the zone, and no other": (s) =>
      Effect.gen(function* () {
        const before = yield* s.hostnames.list(s.zone.id);
        const hostname = removable(yield* attached(s, s.uncertified));
        if (Either.isLeft(hostname)) {
          return yield* Effect.dieMessage(
            "the subject's hostname is a system one",
          );
        }
        yield* s.hostnames.remove(hostname.right);
        expect(yield* s.hostnames.list(s.zone.id)).toEqual(
          before.filter(({ name }) => name !== s.uncertified),
        );
        expect(before.length).toBeGreaterThan(1);
      }),
    "issueCertificate leaves a certificate on the hostname, which a list then shows":
      (s) =>
        Effect.gen(function* () {
          const hostname = yield* attached(s, s.uncertified);
          // The control: there was none.
          expect(hostname.entry.certified).toBe(false);
          yield* s.hostnames.issueCertificate(hostname);
          expect(yield* entryOf(s, s.uncertified)).toMatchObject({
            certified: true,
            certificateStated: true,
          });
        }),
    // What this holds: the request each adapter sends, the value read back on and then off, and that the adapters agree.
    // What it rests on: the API's answers once a certificate exists, which no recording shows (the pull-zone session ran
    // without `--issue`; force SSL was recorded read back as false only). A run with `--issue` reopens this clause.
    "force SSL set on a certified hostname reads back on, then off": (s) =>
      Effect.gen(function* () {
        const hostname = yield* attached(s, s.uncertified);
        yield* s.hostnames.issueCertificate(hostname);
        expect(hostname.entry.forceSsl).toBe(false);
        yield* s.hostnames.setForceSsl(hostname, true);
        expect((yield* entryOf(s, s.uncertified)).forceSsl).toBe(true);
        yield* s.hostnames.setForceSsl(hostname, false);
        expect((yield* entryOf(s, s.uncertified)).forceSsl).toBe(false);
      }),
    "a write for a hostname this package did not make is a defect, and the zone is as it was":
      (s) =>
        Effect.gen(function* () {
          const hostname = yield* attached(s, s.uncertified);
          const before = yield* s.hostnames.list(s.zone.id);
          // Each copy type-checks without a cast: the compiler refuses a spread and not `Object.assign`.
          // Plain copies of a hostname that is on the zone: were they taken, each write would go through and show.
          const copied = Object.assign({}, hostname);
          const forged = Object.assign(
            {},
            Either.getOrThrow(removable(hostname)),
          );
          for (const write of [
            s.hostnames.issueCertificate(copied),
            s.hostnames.setForceSsl(copied, false),
            s.hostnames.remove(forged),
          ]) {
            const exit = yield* Effect.exit(write);
            expect(exit._tag === "Failure" && exit.cause._tag).toBe("Die");
          }
          expect(yield* s.hostnames.list(s.zone.id)).toEqual(before);
        }),
    "force SSL turned off on a hostname without a certificate is accepted (recorded)":
      (s) =>
        Effect.gen(function* () {
          const hostname = yield* attached(s, s.uncertified);
          yield* s.hostnames.setForceSsl(hostname, false);
          expect(yield* entryOf(s, s.uncertified)).toMatchObject({
            forceSsl: false,
            certified: false,
          });
        }),
    "a certificate request accepted with no certificate landing fails with CertificateNotIssued, naming the hostname":
      (s) =>
        Effect.gen(function* () {
          const hostname = yield* attached(s, s.uncertified);
          yield* s.silentCertificate(s.uncertified);
          const failure = yield* Effect.flip(
            s.hostnames.issueCertificate(hostname),
          );
          expect(failure._tag).toBe("CertificateNotIssued");
          expect(failure).toMatchObject({ name: s.uncertified });
          expect((yield* entryOf(s, s.uncertified)).certified).toBe(false);
        }),
    "a certificate request the API refuses fails with its refusal, and no certificate lands":
      (s) =>
        Effect.gen(function* () {
          const hostname = yield* attached(s, s.uncertified);
          yield* s.refuseCertificate(s.uncertified);
          const failure = yield* Effect.flip(
            s.hostnames.issueCertificate(hostname),
          );
          expect(failure._tag).toBe("ApiRejected");
          expect((yield* entryOf(s, s.uncertified)).certified).toBe(false);
        }),
    // No clause for what the port does not promise (its docblock lists them): a write for a state the zone is no longer
    // in, an add of a name a zone already holds, an add to a zone that is not there, force SSL turned on without a
    // certificate. Over the API each is the API's refusal, held by the adapter's tests; in memory each dies, held by
    // `testing/memory/pull-zone-hostnames.test.ts`.
  });
