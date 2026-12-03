import { describe, expect } from "bun:test";
import { effectTest, fakeApi } from "@bunny.net/effect-kit/testing";
import { createCoreClient } from "@bunny.net/openapi-client";
import {
  addHostname,
  enableSsl,
  findAttached,
  listedUrl,
  PullZoneHostnames,
  type PullZoneServices,
  pullZoneLayer,
} from "@bunny.net/scripting/pullzone";
import {
  createFakeApi,
  domainNamed,
  type FakeApi,
  IDS,
  SEEDED_ZONES,
  TEST_KEY,
} from "@bunny.net/scripting/testing";
import { Effect, Either, Layer, Option, Redacted, type Scope } from "effect";
import {
  type CoreClient,
  addHostname as oldAddHostname,
  enableSsl as oldEnableSsl,
  fetchPullZoneHostnames as oldList,
  hostnameUrl as oldUrl,
} from "@/core/hostnames/client.ts";

/**
 * The pull-zone context against the old hostnames client it replaces, on
 * the same fake API over a loopback socket. Each case is one input and one
 * observation made on both sides: the requests sent, in order, and what
 * came of it. Where the two sides word a failure differently, the case
 * says which and compares what does not depend on the wording.
 */

const ZONE = SEEDED_ZONES.alpha;
const PLAIN = "plain.example.org";

interface Observation {
  /** `done`, or what the failure carried that both stacks can say. */
  readonly outcome: unknown;
  /** Method, path, query and body of each request, in order. */
  readonly requests: ReadonlyArray<string>;
}

const requestsOf = (fake: FakeApi): ReadonlyArray<string> =>
  fake.log.map(
    (request) =>
      `${request.method} ${request.path}${request.query
        .map(([key, value]) => ` ${key}=${value}`)
        .join(
          "",
        )}${request.body === undefined ? "" : ` ${JSON.stringify(request.body)}`}`,
  );

/** What a failure of either stack says of the API's answer: its status and sentence, when it has them. */
const refusalOf = (failure: unknown) =>
  typeof failure === "object" && failure !== null
    ? {
        status: "status" in failure ? failure.status : undefined,
        message: "message" in failure ? failure.message : undefined,
      }
    : { status: undefined, message: String(failure) };

type Setup = (fake: FakeApi) => void;

const mounted = (setup: Setup) =>
  Effect.gen(function* () {
    const fake = createFakeApi({ validKeys: [TEST_KEY] });
    setup(fake);
    const mount = yield* fakeApi(fake.handle).served;
    return { fake, mount };
  });

/** Runs the old client's code against a fresh fake. */
const onTheOldClient = <A>(
  setup: Setup,
  run: (client: CoreClient) => Promise<A>,
  outcome: (result: Either.Either<A, unknown>) => unknown,
): Effect.Effect<Observation, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { fake, mount } = yield* mounted(setup);
    const client = createCoreClient({
      apiKey: TEST_KEY,
      baseUrl: mount.baseUrl,
    });
    const result = yield* Effect.promise(() =>
      run(client).then(
        (value) => Either.right(value),
        (thrown: unknown) => Either.left(thrown),
      ),
    );
    return { outcome: outcome(result), requests: requestsOf(fake) };
  });

/** Runs the context's use cases against a fresh fake. */
const onTheContext = <A, E>(
  setup: Setup,
  run: Effect.Effect<A, E, PullZoneServices>,
  outcome: (result: Either.Either<A, E>) => unknown,
): Effect.Effect<Observation, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { fake, mount } = yield* mounted(setup);
    const services = yield* Layer.build(
      Layer.provide(
        pullZoneLayer(
          Effect.succeed({
            credential: Redacted.make(TEST_KEY),
            baseUrl: mount.baseUrl,
          }),
        ),
        mount.http,
      ),
    );
    const result = yield* Effect.either(Effect.provide(run, services));
    return { outcome: outcome(result), requests: requestsOf(fake) };
  });

const doneOrRefusal = <A>(result: Either.Either<A, unknown>) =>
  Either.isRight(result) ? "done" : refusalOf(result.left);

const doneOrFailed = <A>(result: Either.Either<A, unknown>) =>
  Either.isRight(result) ? "done" : "failed";

const nothing: Setup = () => {};

const hostnameOf = (fake: FakeApi, name: string) => {
  const found = fake.state.pullZones
    .get(IDS.alphaZone)
    ?.Hostnames.find((hostname) => hostname.Value === name);
  if (found === undefined) throw new Error(`the fake holds no ${name}`);
  return found;
};

const certificatesGranted: Setup = (fake) => {
  fake.state.certificateRefused.clear();
};

const silent: Setup = (fake) => {
  certificatesGranted(fake);
  fake.state.certificateSilent.add(PLAIN);
};

const checkUnreadable: Setup = (fake) => {
  fake.faults.push({
    method: "GET",
    path: `/pullzone/${IDS.alphaZone}`,
    status: 500,
    after: 1,
  });
};

/** The context's `domains ssl`: the zone read that finds the name, then the certificate and force SSL. */
const sslOnTheContext = (name: string, force: boolean) =>
  Effect.flatMap(findAttached(ZONE, domainNamed(name)), (attached) =>
    enableSsl(attached, force),
  );

const same = (
  name: string,
  both: () => readonly [
    old: Effect.Effect<Observation, never, Scope.Scope>,
    context: Effect.Effect<Observation, never, Scope.Scope>,
  ],
  check: (observed: Observation) => void,
) =>
  effectTest(name, () =>
    Effect.gen(function* () {
      const [old, context] = both();
      const before = yield* old;
      const after = yield* context;
      expect(after).toEqual(before);
      // And what the two agree on is the thing the case is about, not two empty observations.
      check(after);
    }),
  );

describe("the pull-zone context against the old hostnames client", () => {
  same(
    "a listing is in the same order: the system hostname first, then by name",
    () => {
      const shuffle: Setup = (fake) => {
        fake.state.pullZones.get(IDS.alphaZone)?.Hostnames.push({
          ...hostnameOf(fake, PLAIN),
          Id: 6999,
          Value: "Apex.example.org",
        });
      };
      return [
        onTheOldClient(
          shuffle,
          (client) => oldList(client, ZONE),
          (result) =>
            Either.isRight(result)
              ? result.right.map((hostname) => hostname.Value)
              : "failed",
        ),
        onTheContext(
          shuffle,
          Effect.flatMap(PullZoneHostnames, (port) => port.list(ZONE)),
          (result) =>
            Either.isRight(result)
              ? result.right.map((hostname) => hostname.name)
              : "failed",
        ),
      ];
    },
    (observed) => {
      expect(observed.outcome).toEqual([
        "alpha-zone.b-cdn.test",
        "Apex.example.org",
        PLAIN,
        "shop.example.com",
      ]);
    },
  );

  same(
    "a listing's URLs are the same, a hostname that forces SSL included, with a certificate stated absent or not stated",
    () => {
      const forcing: Setup = (fake) => {
        hostnameOf(fake, PLAIN).ForceSSL = true;
        const unstated = {
          ...hostnameOf(fake, PLAIN),
          Id: 6998,
          Value: "unstated.example.org",
        };
        // Outside the fake's own type, as the spec allows: the API not saying.
        Reflect.set(unstated, "HasCertificate", null);
        fake.state.pullZones.get(IDS.alphaZone)?.Hostnames.push(unstated);
      };
      return [
        onTheOldClient(
          forcing,
          (client) => oldList(client, ZONE),
          (result) =>
            Either.isRight(result)
              ? result.right.map((hostname) =>
                  oldUrl(hostname.Value ?? "", {
                    hasCertificate: hostname.HasCertificate,
                    forceSSL: hostname.ForceSSL,
                  }),
                )
              : "failed",
        ),
        onTheContext(
          forcing,
          Effect.flatMap(PullZoneHostnames, (port) => port.list(ZONE)),
          (result) =>
            Either.isRight(result) ? result.right.map(listedUrl) : "failed",
        ),
      ];
    },
    (observed) => {
      expect(observed.outcome).toEqual([
        "https://alpha-zone.b-cdn.test",
        "http://plain.example.org",
        "https://shop.example.com",
        "https://unstated.example.org",
      ]);
    },
  );

  same(
    "an add gives the same CNAME target and sends the same requests, in the spelling given",
    () => [
      onTheOldClient(
        nothing,
        (client) => oldAddHostname(client, ZONE, "New.example.net"),
        (result) =>
          Either.isRight(result)
            ? [result.right.cnameTarget, result.right.alreadyAttached]
            : "failed",
      ),
      onTheContext(
        nothing,
        addHostname(ZONE, domainNamed("New.example.net")),
        (result) =>
          Either.isRight(result)
            ? [
                Option.getOrUndefined(result.right.cnameTarget),
                result.right.alreadyAttached,
              ]
            : "failed",
      ),
    ],
    (observed) => {
      expect(observed.outcome).toEqual(["alpha-zone.b-cdn.test", false]);
      expect(observed.requests).toEqual([
        `POST /pullzone/${ZONE}/addHostname {"Hostname":"New.example.net"}`,
        `GET /pullzone/${ZONE}`,
      ]);
    },
  );

  same(
    "an add of a hostname the zone has is refused, the zone read once, and it counts as already attached",
    () => [
      onTheOldClient(
        nothing,
        (client) => oldAddHostname(client, ZONE, "PLAIN.example.org"),
        (result) =>
          Either.isRight(result) ? result.right.alreadyAttached : "failed",
      ),
      onTheContext(
        nothing,
        addHostname(ZONE, domainNamed("PLAIN.example.org")),
        (result) =>
          Either.isRight(result) ? result.right.alreadyAttached : "failed",
      ),
    ],
    (observed) => {
      expect(observed.outcome).toBe(true);
      expect(observed.requests.length).toBe(2);
    },
  );

  same(
    "an add that is refused, with a zone that then cannot be read, fails with the add's refusal and not the read's",
    () => {
      const unreadable: Setup = (fake) => {
        fake.faults.push({
          method: "GET",
          path: `/pullzone/${IDS.alphaZone}`,
          status: 503,
        });
      };
      return [
        onTheOldClient(
          unreadable,
          (client) => oldAddHostname(client, ZONE, PLAIN),
          doneOrRefusal,
        ),
        onTheContext(
          unreadable,
          addHostname(ZONE, domainNamed(PLAIN)),
          doneOrRefusal,
        ),
      ];
    },
    (observed) => {
      expect(observed.outcome).toEqual({
        status: 400,
        message: "The hostname is already registered.",
      });
    },
  );

  // The two stacks word this refusal themselves, so the outcome compared is that it failed; the requests say why it matters.
  same(
    "a certificate for a hostname on another zone of the account is refused before any certificate request",
    () => [
      onTheOldClient(
        certificatesGranted,
        (client) => oldEnableSsl(client, ZONE, "beta-zone-a.b-cdn.test", true),
        doneOrFailed,
      ),
      onTheContext(
        certificatesGranted,
        sslOnTheContext("beta-zone-a.b-cdn.test", true),
        doneOrFailed,
      ),
    ],
    (observed) => {
      expect(observed).toEqual({
        outcome: "failed",
        requests: [`GET /pullzone/${ZONE}`],
      });
    },
  );

  same(
    "a certificate request accepted with none landing fails, and force SSL is not sent",
    () => [
      onTheOldClient(
        silent,
        (client) => oldEnableSsl(client, ZONE, PLAIN, true),
        doneOrFailed,
      ),
      onTheContext(silent, sslOnTheContext(PLAIN, true), doneOrFailed),
    ],
    (observed) => {
      expect(observed).toEqual({
        outcome: "failed",
        requests: [
          `GET /pullzone/${ZONE}`,
          `GET /pullzone/loadFreeCertificate hostname=${PLAIN}`,
          `GET /pullzone/${ZONE}`,
        ],
      });
    },
  );

  same(
    "a check after issuing that cannot be read does not fail the issuance: force SSL is sent",
    () => {
      const setup: Setup = (fake) => {
        certificatesGranted(fake);
        checkUnreadable(fake);
      };
      return [
        onTheOldClient(
          setup,
          (client) => oldEnableSsl(client, ZONE, PLAIN, true),
          doneOrRefusal,
        ),
        onTheContext(setup, sslOnTheContext(PLAIN, true), doneOrRefusal),
      ];
    },
    (observed) => {
      expect(observed.outcome).toBe("done");
      expect(observed.requests.at(-1)).toBe(
        `POST /pullzone/${ZONE}/setForceSSL {"Hostname":"${PLAIN}","ForceSSL":true}`,
      );
    },
  );

  same(
    "accepted with none landing and a check that cannot be read: force SSL is sent all the same, and the API's refusal of it is the failure",
    () => {
      const setup: Setup = (fake) => {
        silent(fake);
        checkUnreadable(fake);
      };
      return [
        onTheOldClient(
          setup,
          (client) => oldEnableSsl(client, ZONE, PLAIN, true),
          doneOrRefusal,
        ),
        onTheContext(setup, sslOnTheContext(PLAIN, true), doneOrRefusal),
      ];
    },
    (observed) => {
      expect(observed.outcome).toEqual({
        status: 400,
        message: "The requested hostname does not support SSL",
      });
      expect(observed.requests.length).toBe(4);
    },
  );

  same(
    "force SSL is turned off for a hostname that forced it, after its certificate",
    () => [
      onTheOldClient(
        certificatesGranted,
        (client) => oldEnableSsl(client, ZONE, "shop.example.com", false),
        doneOrRefusal,
      ),
      onTheContext(
        certificatesGranted,
        sslOnTheContext("shop.example.com", false),
        doneOrRefusal,
      ),
    ],
    (observed) => {
      expect(observed.outcome).toBe("done");
      expect(observed.requests.at(-1)).toBe(
        `POST /pullzone/${ZONE}/setForceSSL {"Hostname":"shop.example.com","ForceSSL":false}`,
      );
    },
  );
});
