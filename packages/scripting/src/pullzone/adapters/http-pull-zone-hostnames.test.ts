import { describe, expect } from "bun:test";
import { describeCause, describeKnownCause } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Either } from "effect";
import {
  domainNamed,
  SEEDED_ZONES,
  seededAttached,
} from "../../testing/account.ts";
import type { FakeApi } from "../../testing/fake-api/handler.ts";
import { CANARY } from "../../testing/fake-api/seed.ts";
import {
  MOUNTS,
  scriptingOverFake,
  TEST_KEY,
} from "../../testing/over-fake.ts";
import { hostnameUrl, removable } from "../domain/hostname.ts";
import {
  PullZoneHostnames,
  type PullZoneHostnamesService,
} from "../ports/pull-zone-hostnames.ts";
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

/** The four writes: what each sends, what each of the API's answers becomes, and the check after a certificate request. */

const ALPHA = SEEDED_ZONES.alpha;
const PLAIN = "plain.example.org";
const CERTIFICATE = "/pullzone/loadFreeCertificate";
const PAGE = {
  body: "<html>CANARY-proxy-page</html>",
  contentType: "text/html",
};

/** The requests after the zone reads a test made to set itself up. */
const sent = (fake: FakeApi, from = 0) =>
  fake.log
    .slice(from)
    .map((request) => [
      request.method,
      request.path,
      request.query,
      request.body,
      request.accessKey,
    ]);

const plain = () => seededAttached(ALPHA, PLAIN);
const removablePlain = () => Either.getOrThrow(removable(plain()));

type Write = (
  hostnames: PullZoneHostnamesService,
) => Effect.Effect<void, { readonly _tag: string }>;

/** Each write on a hostname the seed holds, with the route a fault for it names. The certificate request is issued for a name whose certificate lands. */
const WRITES: ReadonlyArray<
  readonly [name: string, method: string, path: string | RegExp, write: Write]
> = [
  [
    "add",
    "POST",
    /\/addHostname$/,
    (hostnames) => hostnames.add(ALPHA, domainNamed("New.example.net")),
  ],
  [
    "remove",
    "DELETE",
    /\/removeHostname$/,
    (hostnames) => hostnames.remove(removablePlain()),
  ],
  [
    "setForceSsl",
    "POST",
    /\/setForceSSL$/,
    (hostnames) => hostnames.setForceSsl(plain(), false),
  ],
  [
    "issueCertificate",
    "GET",
    CERTIFICATE,
    (hostnames) => hostnames.issueCertificate(plain()),
  ],
];

for (const mount of MOUNTS) {
  describe(`the pull-zone adapter's writes, ${mount}`, () => {
    const subject = Effect.map(
      scriptingOverFake(mount),
      ({ fake, services }) => {
        // The seed refuses a certificate for the uncertified hostname, for the snapshots; these tests say when they want that.
        fake.state.certificateRefused.clear();
        return { fake, hostnames: Context.get(services, PullZoneHostnames) };
      },
    );

    effectTest(
      "each write sends one request: its method, its route, the name in the spelling given, and the key",
      () =>
        Effect.gen(function* () {
          const { fake, hostnames } = yield* subject;
          yield* hostnames.add(ALPHA, domainNamed("New.Example.net"));
          const shouting = seededAttached(ALPHA, "PLAIN.example.org");
          yield* hostnames.setForceSsl(shouting, false);
          yield* hostnames.remove(Either.getOrThrow(removable(shouting)));
          expect(sent(fake)).toEqual([
            [
              "POST",
              `/pullzone/${ALPHA}/addHostname`,
              [],
              { Hostname: "New.Example.net" },
              TEST_KEY,
            ],
            [
              "POST",
              `/pullzone/${ALPHA}/setForceSSL`,
              [],
              { Hostname: "PLAIN.example.org", ForceSSL: false },
              TEST_KEY,
            ],
            [
              "DELETE",
              `/pullzone/${ALPHA}/removeHostname`,
              [],
              { Hostname: "PLAIN.example.org" },
              TEST_KEY,
            ],
          ]);
        }),
    );

    effectTest("force SSL sends the value asked, on as well as off", () =>
      Effect.gen(function* () {
        const { fake, hostnames } = yield* subject;
        yield* hostnames.setForceSsl(
          seededAttached(ALPHA, "shop.example.com"),
          true,
        );
        expect(sent(fake)).toEqual([
          [
            "POST",
            `/pullzone/${ALPHA}/setForceSSL`,
            [],
            { Hostname: "shop.example.com", ForceSSL: true },
            TEST_KEY,
          ],
        ]);
      }),
    );

    effectTest(
      "a certificate is asked for by the hostname alone, in the spelling given, and the zone is then read once",
      () =>
        Effect.gen(function* () {
          const { fake, hostnames } = yield* subject;
          yield* hostnames.issueCertificate(
            seededAttached(ALPHA, "Plain.Example.org"),
          );
          expect(sent(fake)).toEqual([
            [
              "GET",
              CERTIFICATE,
              [["hostname", "Plain.Example.org"]],
              undefined,
              TEST_KEY,
            ],
            ["GET", ZONE, [], undefined, TEST_KEY],
          ]);
        }),
    );

    // What the API answers to each write it refuses, as the fake has them. Recorded (`pullzone.json`): the duplicate
    // add, the remove and force SSL for an absent name, force SSL on without a certificate, the certificate for a name
    // on no zone and for a domain that does not point. The `field` values are the fake's own, tied to no fixture.
    // "A name already registered" is recorded for a name on the same zone; the fake answers the same for one held by
    // another zone, which is inference, and both are sent here.
    for (const [name, refuse, status, message, field] of [
      [
        "an add of a name this zone holds",
        (hostnames: PullZoneHostnamesService) =>
          hostnames.add(ALPHA, domainNamed(PLAIN)),
        400,
        "The hostname is already registered.",
        "Hostname",
      ],
      [
        "an add of a name another zone holds",
        (hostnames: PullZoneHostnamesService) =>
          hostnames.add(ALPHA, domainNamed("http01.example.net")),
        400,
        "The hostname is already registered.",
        "Hostname",
      ],
      [
        "force SSL turned on for a hostname without a certificate",
        (hostnames: PullZoneHostnamesService) =>
          hostnames.setForceSsl(plain(), true),
        400,
        "The requested hostname does not support SSL",
        "Hostname",
      ],
      [
        "an add to a zone that is not there",
        (hostnames: PullZoneHostnamesService) =>
          hostnames.add(SEEDED_ZONES.missing, domainNamed("new.example.net")),
        404,
        "The requested Pull Zone was not found",
        "PullZone",
      ],
    ] as const) {
      effectTest(
        `${name} is the API's refusal as it sent it: ${status}, its sentence and its field`,
        () =>
          Effect.gen(function* () {
            const { fake, hostnames } = yield* subject;
            const before = JSON.stringify([...fake.state.pullZones]);
            const failure = yield* Effect.flip(refuse(hostnames));
            expect(failure).toMatchObject({
              _tag: "ApiRejected",
              status,
              message,
              field,
            });
            expect(JSON.stringify([...fake.state.pullZones])).toBe(before);
          }),
      );
    }

    effectTest(
      "a write for a hostname removed since it was read is the API's refusal: a second remove, force SSL (400), a certificate (404, not PullZoneNotFound)",
      () =>
        Effect.gen(function* () {
          const { hostnames } = yield* subject;
          const stale = plain();
          const hostname = removablePlain();
          yield* hostnames.remove(hostname);
          const failures = [
            yield* Effect.flip(hostnames.remove(hostname)),
            yield* Effect.flip(hostnames.setForceSsl(stale, false)),
            yield* Effect.flip(hostnames.issueCertificate(stale)),
          ];
          expect(
            failures.map((failure) => [
              failure._tag,
              "status" in failure && failure.status,
              "field" in failure && failure.field,
            ]),
          ).toEqual([
            ["ApiRejected", 400, "Hostname"],
            ["ApiRejected", 400, "Hostname"],
            ["ApiRejected", 404, "hostname"],
          ]);
          expect(
            failures.map((failure) => "message" in failure && failure.message),
          ).toEqual(Array(3).fill("The requested hostname was not found"));
        }),
    );

    effectTest(
      "a certificate the API refuses for a domain that does not point is its refusal, and the zone is not read after it",
      () =>
        Effect.gen(function* () {
          const { fake, hostnames } = yield* subject;
          fake.state.certificateRefused.add(PLAIN);
          const failure = yield* Effect.flip(
            hostnames.issueCertificate(plain()),
          );
          expect(failure).toMatchObject({
            _tag: "ApiRejected",
            status: 400,
            message: `The domain ${PLAIN} is not pointing to our servers.`,
            field: "hostname",
          });
          expect(fake.log.map((request) => request.path)).toEqual([
            CERTIFICATE,
          ]);
        }),
    );

    effectTest(
      "an invalid name is answered with a 500 and one sentence (recorded for one such name): a rejection with that status and sentence, and no field",
      () =>
        Effect.gen(function* () {
          const { hostnames } = yield* subject;
          const failure = yield* Effect.flip(
            hostnames.add(ALPHA, domainNamed("cli conformance_invalid!")),
          );
          expect(failure).toMatchObject({
            _tag: "ApiRejected",
            status: 500,
            message: "An error has occurred.",
          });
          expect(
            "field" in failure ? failure.field : undefined,
          ).toBeUndefined();
        }),
    );

    for (const [name, method, path, write] of WRITES) {
      for (const [answer, fault] of [
        ["200 with an empty JSON body", { status: 200, body: {} }],
        ["202 with no body", { status: 202 }],
        [
          "201 with a JSON body it does not read",
          { status: 201, body: { Id: 1 } },
        ],
      ] as const) {
        effectTest(`${name} answered ${answer} is done`, () =>
          Effect.gen(function* () {
            const { fake, hostnames } = yield* subject;
            // For the certificate request the check still follows, and needs a certificate to find.
            const held = fake.state.pullZones
              .get(ALPHA)
              ?.Hostnames.find((hostname) => hostname.Value === PLAIN);
            if (held && name === "issueCertificate") held.HasCertificate = true;
            fake.faults.push({ method, path, ...fault });
            yield* write(hostnames);
            if (name === "issueCertificate") {
              expect(fake.log.map((request) => request.path)).toEqual([
                CERTIFICATE,
                ZONE,
              ]);
            }
          }),
        );
      }

      effectTest(
        `${name} answered 200 with a page of text is not done: a drift that quotes none of the page`,
        () =>
          Effect.gen(function* () {
            const { fake, hostnames } = yield* subject;
            fake.faults.push({ method, path, status: 200, ...PAGE });
            const failure = yield* Effect.flip(write(hostnames));
            expect(["ApiDrift", "ApiGarbled"]).toContain(failure._tag);
            expect(failure).toMatchObject({ status: 200 });
            // Nothing follows a request that did not reach the API.
            expect(fake.log.length).toBe(1);
          }),
      );

      effectTest(
        `${name} answered 500 is a rejection that keeps its status`,
        () =>
          Effect.gen(function* () {
            const { fake, hostnames } = yield* subject;
            fake.faults.push({ method, path, status: 500 });
            expect(yield* Effect.flip(write(hostnames))).toMatchObject({
              _tag: "ApiRejected",
              status: 500,
            });
          }),
      );
    }

    for (const [what, body, done] of [
      ["nothing but white space", " \n\t ", true],
      ["JSON", '{"Ok":true}', true],
      ["JSON with white space around it", ' {"Ok":true}\n', true],
      ["a word", "OK", false],
      ["JSON cut short", '{"Ok":', false],
    ] as const) {
      effectTest(
        `a certificate request answered 200 with ${what} is ${done ? "accepted" : "not the API's yes"}`,
        () =>
          Effect.gen(function* () {
            const { fake, hostnames } = yield* subject;
            const held = fake.state.pullZones
              .get(ALPHA)
              ?.Hostnames.find((hostname) => hostname.Value === PLAIN);
            if (held) held.HasCertificate = true;
            fake.faults.push({
              method: "GET",
              path: CERTIFICATE,
              status: 200,
              body,
              contentType: "text/plain",
            });
            const answer = yield* Effect.either(
              hostnames.issueCertificate(plain()),
            );
            expect(Either.isRight(answer)).toBe(done);
            if (Either.isLeft(answer)) {
              expect(answer.left).toMatchObject({
                _tag: "ApiDrift",
                status: 200,
              });
              // Under --verbose it says what was wrong and nothing false: 200 is a status the spec declares here, and the body is not quoted.
              const said = describeCause(answer.left);
              expect(said).toContain("neither empty nor JSON");
              expect(said).not.toContain("not a status the spec declares");
              expect(said).not.toContain(body);
            }
          }),
      );
    }

    describe("the check after a certificate request", () => {
      effectTest(
        "accepted, and the zone shows no certificate on the hostname: CertificateNotIssued, naming it as typed",
        () =>
          Effect.gen(function* () {
            const { fake, hostnames } = yield* subject;
            fake.state.certificateSilent.add(PLAIN);
            const failure = yield* Effect.flip(
              hostnames.issueCertificate(
                seededAttached(ALPHA, "PLAIN.example.org"),
              ),
            );
            expect(failure).toMatchObject({
              _tag: "CertificateNotIssued",
              name: "PLAIN.example.org",
            });
          }),
      );

      effectTest(
        "accepted, and the zone no longer lists the hostname: CertificateNotIssued",
        () =>
          Effect.gen(function* () {
            const { fake, hostnames } = yield* subject;
            fake.faults.push({
              method: "GET",
              path: ZONE,
              status: 200,
              body: {
                Hostnames: [
                  { Id: 1, Value: "other.test", HasCertificate: true },
                ],
              },
            });
            expect(
              (yield* Effect.flip(hostnames.issueCertificate(plain())))._tag,
            ).toBe("CertificateNotIssued");
          }),
      );

      effectTest(
        "a certificate on another hostname of the zone is not one on this hostname",
        () =>
          Effect.gen(function* () {
            const { fake, hostnames } = yield* subject;
            fake.state.certificateSilent.add(PLAIN);
            // The control: the zone does hold certified hostnames.
            expect(
              fake.state.pullZones
                .get(ALPHA)
                ?.Hostnames.filter((hostname) => hostname.HasCertificate)
                .length,
            ).toBe(2);
            expect(
              (yield* Effect.flip(hostnames.issueCertificate(plain())))._tag,
            ).toBe("CertificateNotIssued");
          }),
      );

      for (const [name, fault] of [
        ["answers 500", { status: 500 }],
        ["answers 404", { status: 404 }],
        [
          "does not decode",
          { status: 200, body: { Hostnames: [{ Value: PLAIN }] } },
        ],
        ["is a page of text", { status: 200, ...PAGE }],
        [
          "is JSON cut short",
          {
            status: 200,
            body: '{"Hostnames":[',
            contentType: "application/json",
          },
        ],
      ] as const) {
        effectTest(
          `a zone read that ${name} after the request does not fail it, with or without a certificate landing`,
          () =>
            Effect.gen(function* () {
              for (const silent of [false, true]) {
                const { fake, hostnames } = yield* subject;
                if (silent) fake.state.certificateSilent.add(PLAIN);
                fake.faults.push({ method: "GET", path: ZONE, ...fault });
                yield* hostnames.issueCertificate(plain());
                expect(fake.log.map((request) => request.path)).toEqual([
                  CERTIFICATE,
                  ZONE,
                ]);
              }
            }),
        );
      }
    });
  });
}
