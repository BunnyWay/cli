import { describe, expect } from "bun:test";
import { describeCause, describeKnownCause } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { SEEDED_ZONES } from "../../testing/account.ts";
import { CANARY } from "../../testing/fake-api/seed.ts";
import {
  MOUNTS,
  scriptingOverFake,
  TEST_KEY,
} from "../../testing/over-fake.ts";
import { hostnameUrl } from "../domain/hostname.ts";
import { PullZoneHostnames } from "../ports/pull-zone-hostnames.ts";
import { READ_PULL_ZONE } from "./core-api.ts";

/** What the HTTP adapter does that the contract cannot state: the request it sends, what it keeps out of the model, and each way an answer can fail it. */

const ZONE = `/pullzone/${SEEDED_ZONES.alpha}`;

for (const mount of MOUNTS) {
  describe(`the pull-zone adapter, ${mount}`, () => {
    effectTest("list sends one read of the zone, with the key", () =>
      Effect.gen(function* () {
        const { fake, services } = yield* scriptingOverFake(mount);
        yield* Context.get(services, PullZoneHostnames).list(
          SEEDED_ZONES.alpha,
        );
        expect(
          fake.log.map((request) => [
            request.method,
            request.path,
            request.query,
            request.accessKey,
          ]),
        ).toEqual([["GET", ZONE, [], TEST_KEY]]);
      }),
    );

    effectTest(
      "the certificate and its key, which the API sends with a hostname, never reach the model",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          // The control: the fake does send them.
          const sent = JSON.stringify([
            ...(fake.state.pullZones.get(SEEDED_ZONES.alpha)?.Hostnames ?? []),
          ]);
          expect(sent).toContain(CANARY.certificate);
          expect(sent).toContain(CANARY.certificateKey);
          const read = Bun.inspect(
            yield* Context.get(services, PullZoneHostnames).list(
              SEEDED_ZONES.alpha,
            ),
          );
          expect(read).not.toContain("CANARY");
        }),
    );

    for (const [name, hostnames, field] of [
      ["a hostname without a name", [{ Id: 1 }], "Hostnames[0].Value"],
      ["a hostname without an id", [{ Value: "a.test" }], "Hostnames[0].Id"],
      [
        "a certificate type the spec does not list",
        [{ Id: 1, Value: "a.test", CertificateProvisionType: 9 }],
        "CertificateProvisionType",
      ],
      [
        "a key type the spec does not list",
        [{ Id: 1, Value: "a.test", CertificateKeyType: 2 }],
        "CertificateKeyType",
      ],
    ] as const) {
      effectTest(
        `${name} is drift naming the operation, and no description of it holds the answer`,
        () =>
          Effect.gen(function* () {
            const { fake, services } = yield* scriptingOverFake(mount);
            fake.faults.push({
              method: "GET",
              path: ZONE,
              status: 200,
              body: {
                Id: SEEDED_ZONES.alpha,
                Hostnames: hostnames.map((hostname) => ({
                  ...hostname,
                  Certificate: CANARY.certificate,
                  CertificateKey: CANARY.certificateKey,
                })),
              },
            });
            const failure = yield* Effect.flip(
              Context.get(services, PullZoneHostnames).list(SEEDED_ZONES.alpha),
            );
            expect(failure).toMatchObject({
              _tag: "ApiDrift",
              operation: READ_PULL_ZONE,
              status: 200,
            });
            expect(describeKnownCause(failure)).toContain(field);
            expect(describeCause(failure)).not.toContain("CANARY");
          }),
      );
    }

    effectTest(
      "a zone with no hostnames, sent as null or not at all, has none; flags left out are off",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const hostnames = Context.get(services, PullZoneHostnames);
          for (const body of [{ Hostnames: null }, {}]) {
            // A fault answers every request to its route until it is taken away.
            fake.faults.length = 0;
            fake.faults.push({ method: "GET", path: ZONE, status: 200, body });
            expect(yield* hostnames.list(SEEDED_ZONES.alpha)).toEqual([]);
          }
          fake.faults.length = 0;
          fake.faults.push({
            method: "GET",
            path: ZONE,
            status: 200,
            body: { Hostnames: [{ Id: 5, Value: "bare.test" }] },
          });
          expect(yield* hostnames.list(SEEDED_ZONES.alpha)).toMatchObject([
            {
              name: "bare.test",
              system: false,
              managed: false,
              certified: false,
              forceSsl: false,
              provision: "unknown",
              key: "ecdsa",
            },
          ]);
        }),
    );

    effectTest(
      "only a certificate makes a hostname secure: forced SSL with no word on a certificate is not one",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "GET",
            path: ZONE,
            status: 200,
            body: {
              Hostnames: [
                { Id: 1, Value: "forced.test", ForceSSL: true },
                {
                  Id: 2,
                  Value: "null.test",
                  ForceSSL: true,
                  HasCertificate: null,
                },
                { Id: 3, Value: "sure.test", HasCertificate: true },
              ],
            },
          });
          const read = yield* Context.get(services, PullZoneHostnames).list(
            SEEDED_ZONES.alpha,
          );
          expect(
            read.map((hostname) => [
              hostname.certified,
              hostname.forceSsl,
              hostnameUrl(hostname),
            ]),
          ).toEqual([
            [false, true, "http://forced.test"],
            [false, true, "http://null.test"],
            [true, false, "https://sure.test"],
          ]);
        }),
    );

    effectTest(
      "a server error is a rejection that keeps its status, not PullZoneNotFound",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({ method: "GET", path: ZONE, status: 500 });
          expect(
            yield* Effect.flip(
              Context.get(services, PullZoneHostnames).list(SEEDED_ZONES.alpha),
            ),
          ).toMatchObject({ _tag: "ApiRejected", status: 500 });
        }),
    );
  });
}
