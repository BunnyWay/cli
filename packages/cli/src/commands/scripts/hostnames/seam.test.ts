import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ProfileNotFound } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Exit, Layer, Option, Redacted } from "effect";
import prompts from "prompts";
import {
  BunnyDns,
  type BunnyDnsService,
} from "@/commands/scripts/domains/bunny-dns.ts";
import { RECORD_TYPES } from "@/core/dns-record-types.ts";
import { ApiCredential } from "@/core/effect/credential.ts";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { VERSION } from "@/core/version.ts";
import { bunnyDnsLive, detectionFailure, writeFailure } from "./index.ts";

/**
 * The live seam, on loopback: the old core client built from the run's
 * credential, and what the old Bunny DNS functions throw turned into the
 * service's failures. The name lookups of `findDelegatedCandidate` are not
 * run here: they would leave the machine.
 */

const KEY = "seam-test-key";

/**
 * Nothing in this file may leave the machine. The old client falls back to
 * the real API when it is given no base URL, so one wrong line in the seam
 * would send these tests' requests there (it happened, on 2026-11-26, to a
 * mutation that removed the base URL). Every request that is not to
 * loopback is refused here, and kept for the test that looks.
 */
const refused: string[] = [];
const realFetch = globalThis.fetch;
beforeAll(() => {
  const guarded = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1") {
      refused.push(url.host);
      return Promise.reject(
        Object.assign(new Error("a test tried to leave the machine"), {
          code: "REFUSED_BY_TEST",
        }),
      );
    }
    return realFetch(input, init);
  };
  globalThis.fetch = Object.assign(guarded, realFetch);
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly key: string | null;
  readonly agent: string | null;
}

/** A loopback API that answers every request the same way, and keeps what it was sent. */
const server = (answer: () => Response) =>
  Effect.map(
    Effect.acquireRelease(
      Effect.sync(() => {
        const seen: Seen[] = [];
        const running = Bun.serve({
          port: 0,
          hostname: "127.0.0.1",
          fetch: (request) => {
            seen.push({
              method: request.method,
              path: new URL(request.url).pathname,
              key: request.headers.get("AccessKey"),
              agent: request.headers.get("User-Agent"),
            });
            return answer();
          },
        });
        return { running, seen };
      }),
      ({ running }) => Effect.promise(() => running.stop(true)),
    ),
    ({ running, seen }) => ({ url: `http://127.0.0.1:${running.port}`, seen }),
  );

/** The address of a port nothing listens on. */
const closedPort = Effect.promise(async () => {
  const running = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(""),
  });
  const url = `http://127.0.0.1:${running.port}`;
  await running.stop(true);
  return url;
});

const seam = (
  apiUrl: Option.Option<string>,
  options: { loggedIn?: boolean; onResolve?: () => void } = {},
) =>
  Layer.provide(
    bunnyDnsLive({ verbose: false }),
    Layer.succeed(ApiCredential, {
      account: Effect.sync(() => {
        options.onResolve?.();
        return {
          credential:
            options.loggedIn === false
              ? Option.none()
              : Option.some(Redacted.make(KEY)),
          apiUrl,
          profile: "default",
        };
      }),
    }),
  );

const withSeam = <A, E>(
  layer: ReturnType<typeof seam>,
  use: (dns: BunnyDnsService) => Effect.Effect<A, E>,
) => Effect.provide(Effect.flatMap(BunnyDns, use), layer);

const NO_ZONES = () => Response.json({ Items: [], HasMoreItems: false });
const BROKEN = () =>
  Response.json({ Message: "An error has occurred." }, { status: 500 });
const A_WORD = /^[A-Za-z][A-Za-z0-9_]{2,40}$/;

describe("the seam's old client", () => {
  effectTest(
    "it is built from the run's credential: the same key, the account's URL, the CLI's user agent",
    () =>
      Effect.gen(function* () {
        const api = yield* server(NO_ZONES);
        const found = yield* withSeam(seam(Option.some(api.url)), (dns) =>
          dns.findZone("shop.example.com"),
        );
        expect(Option.isNone(found)).toBe(true);
        expect(api.seen).toEqual([
          {
            method: "GET",
            path: "/dnszone",
            key: KEY,
            agent: `bunny-cli/${VERSION}`,
          },
        ]);
      }),
  );

  effectTest(
    "the credential is resolved when a method runs, not when the layer is built",
    () =>
      Effect.gen(function* () {
        const api = yield* server(NO_ZONES);
        let resolved = 0;
        const layer = seam(Option.some(api.url), {
          onResolve: () => {
            resolved += 1;
          },
        });
        yield* withSeam(layer, () => Effect.void);
        expect(resolved).toBe(0);
        yield* withSeam(layer, (dns) => dns.findZone("shop.example.com"));
        expect(resolved).toBe(1);
      }),
  );
});

describe("where the seam's old client sends", () => {
  effectTest(
    "with no URL configured it is the real API's host, the one the new client defaults to; this file's guard refuses the request",
    () =>
      Effect.gen(function* () {
        refused.length = 0;
        const failure = yield* Effect.flip(
          withSeam(seam(Option.none()), (dns) =>
            dns.findZone("shop.example.com"),
          ),
        );
        expect(refused).toEqual(["api.bunny.net"]);
        expect(failure).toMatchObject({
          _tag: "BunnyDnsUnavailable",
          reason: "REFUSED_BY_TEST",
        });
      }),
  );
});

describe("a detection read through the seam", () => {
  effectTest(
    "against a port nothing listens on: unavailable, with the system's code and nothing else",
    () =>
      Effect.gen(function* () {
        const url = yield* closedPort;
        const failure = yield* Effect.flip(
          withSeam(seam(Option.some(url)), (dns) =>
            dns.findZone("shop.example.com"),
          ),
        );
        expect(failure._tag).toBe("BunnyDnsUnavailable");
        expect(failure.reason).toMatch(A_WORD);
        expect(failure.reason).not.toBe("unknown");
        expect(failure.reason).not.toContain("127.0.0.1");
      }),
  );

  effectTest("against a 500: unavailable, with the API's sentence", () =>
    Effect.gen(function* () {
      const api = yield* server(BROKEN);
      const failure = yield* Effect.flip(
        withSeam(seam(Option.some(api.url)), (dns) =>
          dns.findZone("shop.example.com"),
        ),
      );
      expect(failure).toMatchObject({
        _tag: "BunnyDnsUnavailable",
        reason: "An error has occurred.",
      });
    }),
  );

  effectTest(
    "against a page that is not JSON: the old stack's sentence, without the body it quotes",
    () =>
      Effect.gen(function* () {
        const api = yield* server(
          () =>
            new Response(`<html>${KEY} CANARY-PAGE-TEXT</html>`, {
              headers: { "content-type": "text/html" },
            }),
        );
        const failure = yield* Effect.flip(
          withSeam(seam(Option.some(api.url)), (dns) =>
            dns.findZone("shop.example.com"),
          ),
        );
        expect(failure.reason).toBe(
          "API returned a non-JSON 200 response (content-type: text/html). This usually means an intermediate proxy or CDN is intercepting the request.",
        );
      }),
  );

  effectTest("with no login: unavailable, and nothing is sent", () =>
    Effect.gen(function* () {
      const api = yield* server(NO_ZONES);
      const failure = yield* Effect.flip(
        withSeam(seam(Option.some(api.url), { loggedIn: false }), (dns) =>
          dns.findZone("shop.example.com"),
        ),
      );
      expect(failure).toMatchObject({
        _tag: "BunnyDnsUnavailable",
        reason: "not logged in",
      });
      expect(api.seen).toEqual([]);
    }),
  );
});

describe("a confirmed write through the seam", () => {
  const offer = { hostname: "shop.example.com", domain: "example.com" };

  effectTest(
    "against a port nothing listens on: a failure with the system's code, not a defect",
    () =>
      Effect.gen(function* () {
        const url = yield* closedPort;
        prompts.inject([true]);
        const failure = yield* Effect.flip(
          withSeam(seam(Option.some(url)), (dns) => dns.offerZone(offer)),
        );
        expect(failure._tag).toBe("BunnyDnsFailed");
        expect(failure).toMatchObject({ code: expect.stringMatching(A_WORD) });
      }),
  );

  effectTest(
    "against a 500: the API's refusal as the old stack words it, with its status",
    () =>
      Effect.gen(function* () {
        const api = yield* server(BROKEN);
        prompts.inject([true]);
        const failure = yield* Effect.flip(
          withSeam(seam(Option.some(api.url)), (dns) => dns.offerZone(offer)),
        );
        expect(failure).toMatchObject({
          _tag: "LegacyFailure",
          message: "An error has occurred.",
          status: 500,
        });
        expect(api.seen.map((request) => request.method)).toEqual(["POST"]);
      }),
  );

  effectTest(
    "against JSON that does not parse under a success status: a failure with a fixed word",
    () =>
      Effect.gen(function* () {
        // The zone is created (an empty 201 is all the API sends), then looked up: that answer is the broken one.
        let requests = 0;
        const api = yield* server(() => {
          requests += 1;
          return requests === 1
            ? new Response(null, { status: 201 })
            : new Response('{"Items":[', {
                headers: { "content-type": "application/json" },
              });
        });
        prompts.inject([true]);
        const exit = yield* Effect.exit(
          withSeam(seam(Option.some(api.url)), (dns) => dns.offerZone(offer)),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        const failure = yield* Effect.flip(Effect.suspend(() => exit));
        // A `SyntaxError` carries no code: the word is the seam's own, and none of the body.
        expect(failure).toMatchObject({
          _tag: "BunnyDnsFailed",
          code: "SyntaxError",
        });
      }),
  );

  effectTest(
    "against a page that is not JSON under a success status: the old stack's sentence with its status, without the body it quotes there",
    () =>
      Effect.gen(function* () {
        // Under 200, where the old client's sentence ends with the start of the body; under an error status it quotes nothing.
        const api = yield* server(
          () =>
            new Response(`<html>${KEY} CANARY-PAGE-TEXT</html>`, {
              headers: { "content-type": "text/html" },
            }),
        );
        prompts.inject([true]);
        const failure = yield* Effect.flip(
          withSeam(seam(Option.some(api.url)), (dns) => dns.offerZone(offer)),
        );
        expect(failure).toMatchObject({
          _tag: "LegacyFailure",
          status: 200,
          message:
            "API returned a non-JSON 200 response (content-type: text/html). This usually means an intermediate proxy or CDN is intercepting the request.",
        });
        expect(JSON.stringify(failure)).not.toContain("CANARY");
        expect(JSON.stringify(failure)).not.toContain(KEY);
      }),
  );

  effectTest("declined: no zone, and nothing is sent", () =>
    Effect.gen(function* () {
      const api = yield* server(NO_ZONES);
      prompts.inject([false]);
      const zone = yield* withSeam(seam(Option.some(api.url)), (dns) =>
        dns.offerZone(offer),
      );
      expect(Option.isNone(zone)).toBe(true);
      expect(api.seen).toEqual([]);
    }),
  );

  effectTest(
    "with no login: the failure every command words, before anything is asked",
    () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          withSeam(seam(Option.none(), { loggedIn: false }), (dns) =>
            dns.offerZone(offer),
          ),
        );
        expect(failure._tag).toBe("NotLoggedIn");
      }),
  );

  effectTest(
    "a record offered for a zone the service did not find is a bug, and dies",
    () =>
      Effect.gen(function* () {
        const api = yield* server(NO_ZONES);
        const exit = yield* Effect.exit(
          withSeam(seam(Option.some(api.url)), (dns) =>
            dns.offerRecord({
              hostname: "shop.example.com",
              pullZone: 2001,
              zone: {
                id: 1,
                domain: "example.com",
                delegated: true,
                nameservers: [],
              },
            }),
          ),
        );
        expect(Exit.isFailure(exit) && exit.cause._tag).toBe("Die");
      }),
  );
});

describe("from a zone the seam made to its record", () => {
  effectTest(
    "a zone created on the offer is the one the record offer writes to: the two confirmed writes, the read that checks the record, and what the service says of the zone",
    () =>
      Effect.gen(function* () {
        const sent: Array<{ line: string; body: unknown }> = [];
        const running = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              port: 0,
              hostname: "127.0.0.1",
              fetch: async (request) => {
                const url = new URL(request.url);
                const text = await request.text();
                sent.push({
                  line: `${request.method} ${url.pathname}`,
                  body: text === "" ? null : JSON.parse(text),
                });
                const answer = (() => {
                  if (
                    request.method === "POST" &&
                    url.pathname === "/dnszone"
                  ) {
                    return new Response(null, { status: 201 });
                  }
                  if (request.method === "GET" && url.pathname === "/dnszone") {
                    return Response.json({
                      Items: [{ Id: 77, Domain: "example.com" }],
                      HasMoreItems: false,
                    });
                  }
                  if (request.method === "PUT") {
                    return Response.json({}, { status: 201 });
                  }
                  return Response.json({
                    Id: 77,
                    Domain: "example.com",
                    Records: [
                      {
                        Id: 1,
                        Type: RECORD_TYPES.PULLZONE,
                        Name: "shop",
                        LinkName: "2001",
                        Disabled: false,
                      },
                    ],
                  });
                })();
                return answer;
              },
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        );
        // Yes to the zone, yes to the record.
        prompts.inject([true, true]);
        const [zone, record] = yield* withSeam(
          seam(Option.some(`http://127.0.0.1:${running.port}`)),
          (dns) =>
            Effect.gen(function* () {
              const made = yield* dns.offerZone({
                hostname: "shop.example.com",
                domain: "example.com",
              });
              if (Option.isNone(made)) {
                return yield* Effect.dieMessage("the zone offer gave no zone");
              }
              const outcome = yield* dns.offerRecord({
                hostname: "shop.example.com",
                pullZone: 2001,
                zone: made.value,
              });
              return [made.value, outcome] as const;
            }),
        );
        expect(zone).toEqual({
          id: 77,
          domain: "example.com",
          delegated: true,
          nameservers: ["kiki.bunny.net", "coco.bunny.net"],
        });
        expect(record).toBe("created");
        expect(sent).toEqual([
          { line: "POST /dnszone", body: { Domain: "example.com" } },
          { line: "GET /dnszone", body: null },
          {
            line: "PUT /dnszone/77/records",
            body: {
              Type: RECORD_TYPES.PULLZONE,
              Name: "shop",
              PullZoneId: 2001,
            },
          },
          { line: "GET /dnszone/77", body: null },
        ]);
      }),
  );
});

describe("a record write refused after it was confirmed", () => {
  effectTest(
    "is the API's refusal as the old stack words it, not a defect",
    () =>
      Effect.gen(function* () {
        const running = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              port: 0,
              hostname: "127.0.0.1",
              fetch: (request) => {
                const url = new URL(request.url);
                if (request.method === "POST" && url.pathname === "/dnszone") {
                  return new Response(null, { status: 201 });
                }
                if (request.method === "GET" && url.pathname === "/dnszone") {
                  return Response.json({
                    Items: [{ Id: 77, Domain: "example.com" }],
                    HasMoreItems: false,
                  });
                }
                return Response.json(
                  { Message: "The record could not be saved." },
                  { status: 400 },
                );
              },
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        );
        prompts.inject([true, true]);
        const failure = yield* Effect.flip(
          withSeam(
            seam(Option.some(`http://127.0.0.1:${running.port}`)),
            (dns) =>
              Effect.flatMap(
                dns.offerZone({
                  hostname: "shop.example.com",
                  domain: "example.com",
                }),
                (made) =>
                  dns.offerRecord({
                    hostname: "shop.example.com",
                    pullZone: 2001,
                    zone: Option.getOrThrow(made),
                  }),
              ),
          ),
        );
        expect(failure).toMatchObject({
          _tag: "LegacyFailure",
          message: "The record could not be saved.",
          status: 400,
        });
      }),
  );
});

describe("linking the directory to a DNS zone, through the seam", () => {
  const zone = {
    id: 77,
    domain: "example.com",
    delegated: true,
    nameservers: [],
  };
  /** Run with the working directory moved to a temporary one, and moved back. */
  const inDirectory = <A, E>(use: (directory: string) => Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory("seam-link");
      const before = process.cwd();
      yield* Effect.acquireRelease(
        Effect.sync(() => process.chdir(directory)),
        () => Effect.sync(() => process.chdir(before)),
      );
      return yield* use(directory);
    });

  effectTest(
    "writes the zone's id and domain to the directory's DNS link file, and sends nothing",
    () =>
      inDirectory((directory) =>
        Effect.gen(function* () {
          refused.length = 0;
          yield* withSeam(seam(Option.none()), (dns) =>
            dns.linkDirectory(zone),
          );
          expect(
            JSON.parse(
              readFileSync(join(directory, ".bunny/dns.json"), "utf-8"),
            ),
          ).toEqual({ id: 77, domain: "example.com" });
          expect(refused).toEqual([]);
        }),
      ),
  );

  effectTest(
    "a link file that cannot be written is a failure with the system's code and the zone's domain, not a defect and not a Bunny DNS request's",
    () =>
      inDirectory((directory) =>
        Effect.gen(function* () {
          // A file where the state directory should be: the directory cannot be made.
          writeFileSync(join(directory, ".bunny"), "in the way");
          const failure = yield* Effect.flip(
            withSeam(seam(Option.none()), (dns) => dns.linkDirectory(zone)),
          );
          expect(failure).toMatchObject({
            _tag: "DnsZoneLinkFailed",
            domain: "example.com",
            code: expect.stringMatching(A_WORD),
          });
        }),
      ),
  );
});

describe("a profile that does not exist, at the seam", () => {
  const noProfile = Layer.provide(
    bunnyDnsLive({ verbose: false }),
    Layer.succeed(ApiCredential, {
      account: Effect.fail(new ProfileNotFound({ profile: "work" })),
    }),
  );

  effectTest("a detection read is unavailable, with fixed words", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        withSeam(noProfile, (dns) => dns.findZone("shop.example.com")),
      );
      expect(failure).toMatchObject({
        _tag: "BunnyDnsUnavailable",
        reason: "profile not found",
      });
    }),
  );

  effectTest("an offer fails with it, as every command words it", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        withSeam(noProfile, (dns) =>
          dns.offerZone({
            hostname: "shop.example.com",
            domain: "example.com",
          }),
        ),
      );
      expect(failure).toMatchObject({
        _tag: "ProfileNotFound",
        profile: "work",
      });
    }),
  );
});

describe("what a Bunny DNS failure may say", () => {
  const SECRET = "connect to 10.1.2.3 with key CANARY failed";
  const coded = (code: unknown, message = SECRET) =>
    Object.assign(new Error(message), { code });
  const apiError = {
    isUserError: true,
    message: "Zone limit reached.",
    status: 400,
  };

  test("a detection read: the API's sentence, else a code that is one bounded word, on the thrown value or on what it wraps, else a fixed word; never another message", () => {
    const reasons = (thrown: unknown) => detectionFailure(thrown).reason;
    expect(reasons(apiError)).toBe("Zone limit reached.");
    expect(reasons(coded("ECONNRESET"))).toBe("ECONNRESET");
    expect(reasons(coded("ConnectionRefused"))).toBe("ConnectionRefused");
    expect(reasons(coded("Malformed_HTTP_Response"))).toBe(
      "Malformed_HTTP_Response",
    );
    expect(reasons(new Error(SECRET, { cause: coded("ENOTFOUND") }))).toBe(
      "ENOTFOUND",
    );
    expect(reasons(new SyntaxError(SECRET))).toBe("SyntaxError");
    // Not a word, too long, too short, not a string: no code.
    for (const code of [
      "E CONN",
      "see https://example.com",
      `E${"X".repeat(41)}`,
      "EX",
      42,
      "9LIVES",
    ]) {
      expect([code, reasons(coded(code))]).toEqual([code, "unknown"]);
    }
    expect(reasons(new Error(SECRET))).toBe("unknown");
    expect(reasons(SECRET)).toBe("unknown");
    expect(reasons(undefined)).toBe("unknown");
    // Four wrappings down is still looked at; five is not.
    const four = [1, 2, 3, 4].reduce<unknown>(
      (cause) => new Error(SECRET, { cause }),
      coded("EFOURTH"),
    );
    expect(reasons(four)).toBe("EFOURTH");
    // A code too deep to be the failure's own is not looked for.
    const deep = [1, 2, 3, 4, 5].reduce<unknown>(
      (cause) => new Error(SECRET, { cause }),
      coded("EDEEP"),
    );
    expect(reasons(deep)).toBe("unknown");
  });

  test("a confirmed write: the API's refusal kept but for a body it quotes, a code or JSON that does not parse as BunnyDnsFailed, and nothing for anything else, which is a bug", () => {
    expect(Option.getOrThrow(writeFailure(apiError))).toMatchObject({
      _tag: "LegacyFailure",
      message: "Zone limit reached.",
      status: 400,
    });
    expect(Option.getOrThrow(writeFailure(coded("ECONNRESET")))).toEqual(
      expect.objectContaining({ _tag: "BunnyDnsFailed", code: "ECONNRESET" }),
    );
    expect(
      Option.getOrThrow(writeFailure(new SyntaxError(SECRET))),
    ).toMatchObject({ _tag: "BunnyDnsFailed", code: "SyntaxError" });
    // The old functions also wrap a failure in a sentence of their own: a body quoted anywhere in it goes, with what follows.
    expect(
      Option.getOrThrow(
        writeFailure({
          isUserError: true,
          message:
            "Added a PullZone record for shop.example.com, but couldn't remove the old CNAME record: API returned a non-JSON 200 response (content-type: text/html). Body starts with: <html>CANARY</html>",
        }),
      ).message,
    ).toBe(
      "Added a PullZone record for shop.example.com, but couldn't remove the old CNAME record: API returned a non-JSON 200 response (content-type: text/html).",
    );
    expect(Option.isNone(writeFailure(new Error(SECRET)))).toBe(true);
    expect(Option.isNone(writeFailure(new TypeError(SECRET)))).toBe(true);
    expect(Option.isNone(writeFailure(coded("not a code")))).toBe(true);
    for (const thrown of [coded("ECONNRESET"), new SyntaxError(SECRET)]) {
      expect(
        JSON.stringify(Option.getOrThrow(writeFailure(thrown))),
      ).not.toContain("CANARY");
    }
  });
});
