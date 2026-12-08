import { afterEach, beforeEach, describe, expect, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Option, Redacted } from "effect";
import { logger } from "@/core/logger.ts";
import {
  ApiCredential,
  accountAccess,
  apiCredentialLayer,
  BUNNY_API_URL,
  requireLogin,
} from "./credential.ts";

/**
 * These cases pass `--api-key`, set the environment's key, or name a profile
 * that should not exist, so none depends on the profile of whoever runs the
 * tests; the last one does read that person's configuration file to learn
 * the profile is not in it. The no-key case runs in
 * a spawned process with its own HOME, in `fixture/fixture.test.ts`.
 */
const NAMES = [
  "BUNNYNET_API_KEY",
  "BUNNYNET_API_URL",
  "BUNNY_API_KEY",
] as const;
let saved: Record<string, string | undefined>;
let scratch: string;

beforeEach(() => {
  saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  for (const name of NAMES) delete process.env[name];
  scratch = mkdtempSync(join(tmpdir(), "bunny-credential-"));
});

afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  rmSync(scratch, { recursive: true, force: true });
});

const withKey = { profile: "default", apiKey: "the-key", verbose: true };

describe("the credential", () => {
  effectTest(
    "is resolved once however many times it is asked for: one verbose line",
    () =>
      Effect.gen(function* () {
        const debug = spyOn(logger, "debug").mockImplementation(() => {});
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => debug.mockRestore()),
        );
        const lines = yield* Effect.gen(function* () {
          expect(debug).toHaveBeenCalledTimes(0);
          yield* accountAccess(BUNNY_API_URL);
          yield* accountAccess("https://other.test");
          yield* requireLogin;
          return debug.mock.calls.map(([message]) => message);
        }).pipe(Effect.provide(apiCredentialLayer(withKey)));
        expect(lines).toEqual(["API key loaded from --api-key flag"]);
      }),
  );

  effectTest("is not resolved by building the layer", () =>
    Effect.gen(function* () {
      const debug = spyOn(logger, "debug").mockImplementation(() => {});
      yield* Effect.addFinalizer(() => Effect.sync(() => debug.mockRestore()));
      yield* Effect.asVoid(ApiCredential).pipe(
        Effect.provide(apiCredentialLayer(withKey)),
      );
      expect(debug).toHaveBeenCalledTimes(0);
    }),
  );

  effectTest(
    "gives the key redacted, and the client's default host unless the environment names another",
    () =>
      Effect.gen(function* () {
        const byDefault = yield* accountAccess("https://default.test").pipe(
          Effect.provide(apiCredentialLayer({ ...withKey, verbose: false })),
        );
        expect(byDefault.baseUrl).toBe("https://default.test");
        expect(Redacted.value(byDefault.credential)).toBe("the-key");
        expect(String(byDefault.credential)).toBe("<redacted>");
        expect(JSON.stringify(byDefault)).not.toContain("the-key");

        process.env.BUNNYNET_API_URL = "http://127.0.0.1:1";
        const overridden = yield* accountAccess("https://default.test").pipe(
          Effect.provide(apiCredentialLayer({ ...withKey, verbose: false })),
        );
        expect(overridden.baseUrl).toBe("http://127.0.0.1:1");
      }),
  );

  effectTest("takes the key from the environment when no flag gives one", () =>
    Effect.gen(function* () {
      process.env.BUNNYNET_API_KEY = "from-the-environment";
      const account = yield* Effect.flatMap(
        ApiCredential,
        (credential) => credential.account,
      ).pipe(
        Effect.provide(
          apiCredentialLayer({ profile: "default", verbose: false }),
        ),
      );
      expect(Option.map(account.credential, Redacted.value)).toEqual(
        Option.some("from-the-environment"),
      );
    }),
  );

  effectTest(
    "a profile that does not exist fails with ProfileNotFound naming it",
    () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(requireLogin).pipe(
          Effect.provide(
            apiCredentialLayer({
              profile: "no-such-profile-7c1e",
              verbose: false,
            }),
          ),
        );
        expect(failure._tag).toBe("ProfileNotFound");
        if (failure._tag !== "ProfileNotFound") return;
        expect(failure.profile).toBe("no-such-profile-7c1e");
      }),
  );
});
