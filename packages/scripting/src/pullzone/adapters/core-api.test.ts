import { describe, expect } from "bun:test";
import {
  BunnyCore,
  type BunnyCoreService,
} from "@bunny.net/api-client-effect-core";
import { BunnyCredentials } from "@bunny.net/api-client-effect-runtime";
import { bunnyHttpClient } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Redacted } from "effect";
import { SEEDED_ZONES } from "../../testing/account.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import { PullZoneHostnames } from "../ports/pull-zone-hostnames.ts";
import { CoreApi, type CoreApiService } from "./core-api.ts";

/**
 * The operation declared again in `core-api.ts` is a copy with a narrower
 * answer. These hold it to the generated one, so a client upgrade that
 * changes its input, a declared error, its path or the server cannot leave
 * the copy behind unnoticed, and show what the narrowing is for.
 */

// Equality, not assignability both ways: an optional property added on one side is a difference.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Input<F> = F extends (input: infer I) => unknown ? I : never;
type Failure<F> = F extends (
  input: never,
) => Effect.Effect<unknown, infer E, unknown>
  ? E
  : never;

type Generated = BunnyCoreService["pullZonePublicIndex"];
type GeneratedCertificate =
  BunnyCoreService["pullZonePublicLoadFreeCertificate"];

// Each of these is a compile error when the copy and the generated operation part ways.
const sameTypes: {
  readonly input: Same<Input<CoreApiService["readPullZone"]>, Input<Generated>>;
  readonly failure: Same<
    Failure<CoreApiService["readPullZone"]>,
    Failure<Generated>
  >;
  readonly certificateInput: Same<
    Input<CoreApiService["loadFreeCertificate"]>,
    Input<GeneratedCertificate>
  >;
  readonly certificateFailure: Same<
    Failure<CoreApiService["loadFreeCertificate"]>,
    Failure<GeneratedCertificate>
  >;
} = {
  input: true,
  failure: true,
  certificateInput: true,
  certificateFailure: true,
};

// Never read when the tests run: it is here for the typecheck.
void sameTypes;

const captured = () => {
  const seen: string[] = [];
  const http = bunnyHttpClient({
    userAgent: "scripting-test/0.0.0",
    fetch: async (request) => {
      seen.push(`${request.method} ${request.url}`);
      return new Response(null, { status: 404 });
    },
  });
  return { seen, http };
};

const credentials = { accessKey: Redacted.make("a-test-key") };

describe("the pull-zone read declared again for the core client", () => {
  effectTest(
    "sends the request the generated operation sends for the same input, and declares its 404",
    () =>
      Effect.gen(function* () {
        const copy = captured();
        const api = yield* CoreApi.make().pipe(
          Effect.provide(copy.http),
          Effect.provideService(BunnyCredentials, credentials),
        );
        const generated = captured();
        const client = yield* BunnyCore.make().pipe(
          Effect.provide(generated.http),
          Effect.provideService(BunnyCredentials, credentials),
        );
        const failure = yield* Effect.flip(
          api.readPullZone({ path: { id: 7 } }),
        );
        yield* Effect.either(client.pullZonePublicIndex({ path: { id: 7 } }));
        expect(copy.seen).toEqual(generated.seen);
        expect(copy.seen).toEqual(["GET https://api.bunny.net/pullzone/7"]);
        expect(failure._tag).toBe("BunnyResponseError");
      }),
  );
});

describe("the certificate request declared again for the core client", () => {
  effectTest(
    "sends the request the generated operation sends for the same input, and declares its 404",
    () =>
      Effect.gen(function* () {
        const copy = captured();
        const api = yield* CoreApi.make().pipe(
          Effect.provide(copy.http),
          Effect.provideService(BunnyCredentials, credentials),
        );
        const generated = captured();
        const client = yield* BunnyCore.make().pipe(
          Effect.provide(generated.http),
          Effect.provideService(BunnyCredentials, credentials),
        );
        const input = { query: { hostname: "Shop.example.com" } };
        const failure = yield* Effect.flip(api.loadFreeCertificate(input));
        yield* Effect.either(client.pullZonePublicLoadFreeCertificate(input));
        expect(copy.seen).toEqual(generated.seen);
        expect(copy.seen).toEqual([
          "GET https://api.bunny.net/pullzone/loadFreeCertificate?hostname=Shop.example.com",
        ]);
        expect(failure._tag).toBe("BunnyResponseError");
      }),
  );

  // What the copy is for: the generated operation does not read the body of its 200.
  effectTest(
    "the generated operation takes a page of text under 200 for its empty answer; the copy hands the page over",
    () =>
      Effect.gen(function* () {
        const http = bunnyHttpClient({
          userAgent: "scripting-test/0.0.0",
          fetch: async () =>
            new Response("<html>a proxy</html>", {
              status: 200,
              headers: { "content-type": "text/html" },
            }),
        });
        const input = { query: { hostname: "shop.example.com" } };
        const client = yield* BunnyCore.make().pipe(
          Effect.provide(http),
          Effect.provideService(BunnyCredentials, credentials),
        );
        expect(yield* client.pullZonePublicLoadFreeCertificate(input)).toEqual({
          status: 200,
          value: undefined,
        });
        const api = yield* CoreApi.make().pipe(
          Effect.provide(http),
          Effect.provideService(BunnyCredentials, credentials),
        );
        expect(yield* api.loadFreeCertificate(input)).toEqual({
          status: 200,
          value: "<html>a proxy</html>",
        });
      }),
  );
});

/**
 * A zone with sound hostnames and a property outside its list in the spec.
 * Staging sent one with phase 3, which the client accepts since core 1.4;
 * 9 stands for the next value the spec does not list. The `null`s of the
 * hostname are not recorded anywhere: they are what the adapter lets pass.
 */
const outOfSpec = {
  Id: SEEDED_ZONES.alpha,
  Name: "alpha-zone",
  EdgeScriptExecutionPhase: 9,
  Hostnames: [
    {
      Id: 1,
      Value: "kept.example.org",
      ForceSSL: null,
      IsSystemHostname: false,
      IsManagedHostname: null,
      HasCertificate: null,
      Certificate: null,
      CertificateKey: null,
      CertificateKeyType: null,
      CertificateProvisionType: null,
    },
  ],
};

for (const mount of MOUNTS) {
  describe(`a pull zone the spec does not describe, ${mount}`, () => {
    effectTest(
      "its hostnames are read all the same: nothing but the hostnames is looked at",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "GET",
            path: `/pullzone/${SEEDED_ZONES.alpha}`,
            status: 200,
            body: outOfSpec,
          });
          expect(
            yield* Context.get(services, PullZoneHostnames).list(
              SEEDED_ZONES.alpha,
            ),
          ).toMatchObject([
            {
              name: "kept.example.org",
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
  });
}

describe("the workaround's reason", () => {
  // What the narrowing is for. It goes when a recorded pull-zone session shows real zones decode whole: then delete `core-api.ts`, this file, and build the adapter on `BunnyCore` again.
  effectTest("the generated client refuses that zone whole", () =>
    Effect.gen(function* () {
      const http = bunnyHttpClient({
        userAgent: "scripting-test/0.0.0",
        fetch: async () => Response.json(outOfSpec),
      });
      const client = yield* BunnyCore.make().pipe(
        Effect.provide(http),
        Effect.provideService(BunnyCredentials, credentials),
      );
      const failure = yield* Effect.flip(
        client.pullZonePublicIndex({ path: { id: SEEDED_ZONES.alpha } }),
      );
      expect(failure._tag).toBe("BunnyDecodeError");
    }),
  );
});
