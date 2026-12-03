import { describe, expect } from "bun:test";
import {
  BunnyCompute,
  type BunnyComputeService,
} from "@bunny.net/api-client-effect-compute";
import { BunnyCredentials } from "@bunny.net/api-client-effect-runtime";
import { bunnyHttpClient } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Redacted } from "effect";
import { ComputeApi, type ComputeApiService } from "./compute-api.ts";

/**
 * The three operations declared again in `compute-api.ts` are copies. These
 * hold them to the generated ones, so a client upgrade that changes an
 * input, a declared error, a path or the server cannot leave a copy behind
 * unnoticed. The one intended difference, the success schema, is tested in
 * `http-adapters.test.ts`.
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

type Generated = BunnyComputeService;
type GetScript = Generated["getEdgeScriptByIdEndpointGetEdgeScriptById"];
type ListScripts = Generated["listEdgeScriptsEndpointListEdgeScriptsByAccount"];
type ListReleases = Generated["getEdgeScriptReleaseEndpointGetReleases"];

// Each of these is a compile error when the copy and the generated operation part ways.
const sameTypes: {
  readonly getScriptInput: Same<
    Input<ComputeApiService["getScript"]>,
    Input<GetScript>
  >;
  readonly getScriptFailure: Same<
    Failure<ComputeApiService["getScript"]>,
    Failure<GetScript>
  >;
  readonly listScriptsInput: Same<
    Input<ComputeApiService["listScripts"]>,
    Input<ListScripts>
  >;
  readonly listScriptsFailure: Same<
    Failure<ComputeApiService["listScripts"]>,
    Failure<ListScripts>
  >;
  readonly listReleasesInput: Same<
    Input<ComputeApiService["listReleases"]>,
    Input<ListReleases>
  >;
  readonly listReleasesFailure: Same<
    Failure<ComputeApiService["listReleases"]>,
    Failure<ListReleases>
  >;
} = {
  listReleasesInput: true,
  listReleasesFailure: true,
  getScriptInput: true,
  getScriptFailure: true,
  listScriptsInput: true,
  listScriptsFailure: true,
};

// Never read when the tests run: it is here for the typecheck.
void sameTypes;

/** Every request the service sends, answered 404 without leaving the process. */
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

const credentials = {
  accessKey: Redacted.make("a-test-key"),
};

describe("the operations declared again for the Compute client", () => {
  // Their input and declared failures are held by `sameTypes` above, which only the typecheck runs.
  effectTest(
    "send the request the generated operation sends for the same input: server, method, path and query",
    () =>
      Effect.gen(function* () {
        const copies = captured();
        const api = yield* ComputeApi.make().pipe(
          Effect.provide(copies.http),
          Effect.provideService(BunnyCredentials, credentials),
        );
        const generated = captured();
        const client = yield* BunnyCompute.make().pipe(
          Effect.provide(generated.http),
          Effect.provideService(BunnyCredentials, credentials),
        );
        const listing = {
          query: { type: [1, 2], includeLinkedPullzones: true },
        } as const;
        yield* Effect.either(api.getScript({ path: { id: 7 } }));
        yield* Effect.either(api.listScripts(listing));
        const paging = { path: { id: 7 }, query: { page: 2 } } as const;
        yield* Effect.either(api.listReleases({ path: { id: 7 } }));
        yield* Effect.either(api.listReleases(paging));
        yield* Effect.either(
          client.getEdgeScriptByIdEndpointGetEdgeScriptById({
            path: { id: 7 },
          }),
        );
        yield* Effect.either(
          client.listEdgeScriptsEndpointListEdgeScriptsByAccount(listing),
        );
        yield* Effect.either(
          client.getEdgeScriptReleaseEndpointGetReleases({ path: { id: 7 } }),
        );
        yield* Effect.either(
          client.getEdgeScriptReleaseEndpointGetReleases(paging),
        );
        expect(copies.seen).toEqual(generated.seen);
        // What both are, so that two wrong halves cannot agree unseen.
        expect(copies.seen).toEqual([
          "GET https://api.bunny.net/compute/script/7",
          "GET https://api.bunny.net/compute/script?type=1&type=2&includeLinkedPullzones=true",
          "GET https://api.bunny.net/compute/script/7/releases",
          "GET https://api.bunny.net/compute/script/7/releases?page=2",
        ]);
      }),
  );

  effectTest(
    "declare the script route's 404, so a missing script is the operation's own failure and not an undeclared status",
    () =>
      Effect.gen(function* () {
        const { http } = captured();
        const api = yield* ComputeApi.make({
          baseUrl: "http://fake-api.test",
        }).pipe(
          Effect.provide(http),
          Effect.provideService(BunnyCredentials, credentials),
        );
        const failure = yield* Effect.flip(api.getScript({ path: { id: 7 } }));
        expect(failure._tag).toBe("BunnyResponseError");
      }),
  );
});
