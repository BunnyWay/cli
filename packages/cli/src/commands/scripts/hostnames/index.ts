// TODO(effect-migration): the old core client, for the Bunny DNS functions below; it goes when the DNS family moves to Effect.
import { createCoreClient } from "@bunny.net/openapi-client";
import { Effect, Layer, Option, Redacted } from "effect";
// TODO(effect-migration): linking a directory to a DNS zone is the DNS family's, its question included; it moves with that family.
import { autoLinkDnsZone } from "@/commands/dns/interactive.ts";
import {
  BunnyDns,
  BunnyDnsFailed,
  BunnyDnsUnavailable,
  DnsZoneLinkFailed,
  type FoundDnsZone,
} from "@/commands/scripts/domains/bunny-dns.ts";
import {
  ApiCredential,
  accountAccess,
  BUNNY_API_URL,
} from "@/core/effect/credential.ts";
import { LegacyFailure, legacyFailureFrom } from "@/core/effect/legacy.ts";
// TODO(effect-migration): Bunny DNS detection and its two offers are the old stack's, prompts and lines included; they move with the DNS family.
import {
  findBunnyDnsZone,
  findDelegatedZoneCandidate,
  offerBunnyDnsRecord,
  offerBunnyDnsZone,
} from "@/core/hostnames/bunny-dns.ts";
import { logger } from "@/core/logger.ts";
import { VERSION } from "@/core/version.ts";

/**
 * The one seam between the scripting commands and the old stack's API
 * work: the old core client, and Bunny DNS over it.
 *
 * The account comes from `ApiCredential`, resolved once per run, so both
 * stacks send one key to one host and `--verbose` prints one credential
 * line. This is the one place the account key is turned back into a
 * string outside the generated client: the old client takes nothing else.
 */

type OldMatch = NonNullable<Awaited<ReturnType<typeof findBunnyDnsZone>>>;

/** No code and no sentence of the API's: what is left to say. */
const UNKNOWN = "unknown";

/** Where the old client's sentence for a page that is not JSON (a content type other than JSON) starts quoting the body. */
const BODY_EXCERPT = /\s*Body starts with:[\s\S]*$/;

/** A code is a bounded word: nothing longer, and no text. */
const CODE = /^[A-Za-z][A-Za-z0-9_]{2,40}$/;

/**
 * The system's or the runtime's code for what was thrown, on the thrown
 * value or on what it wraps: a bounded word, never text. JSON that does
 * not parse is thrown as a `SyntaxError`, which carries no code: its name
 * stands for one.
 */
const codeOf = (thrown: unknown, depth = 0): string | undefined => {
  if (typeof thrown !== "object" || thrown === null) return undefined;
  const code: unknown = Reflect.get(thrown, "code");
  if (typeof code === "string" && CODE.test(code)) return code;
  if (thrown instanceof SyntaxError) return "SyntaxError";
  const inner: unknown = Reflect.get(thrown, "cause");
  return inner === undefined || depth > 3
    ? undefined
    : codeOf(inner, depth + 1);
};

/**
 * Why a detection read failed, as `--verbose` prints it: the old stack's
 * sentence when the API answered with an error, else a code, else a fixed
 * word. Never the message of anything else that was thrown.
 *
 * The old stack's sentence for a page that is not JSON ends with the
 * start of the body, cut at 200 characters and not redacted: a proxy's
 * page that echoed the key would print it. That part is left out here; the
 * sentence before it says what happened.
 */
export const detectionFailure = (thrown: unknown): BunnyDnsUnavailable =>
  new BunnyDnsUnavailable({
    reason: Option.match(legacyFailureFrom(thrown), {
      onSome: (failure) => failure.message.replace(BODY_EXCERPT, ""),
      onNone: () => codeOf(thrown) ?? UNKNOWN,
    }),
  });

/**
 * How a write the person confirmed failed. An answer of the API's with an
 * error status, or a page that is not JSON under any status, is the old
 * stack's error, kept but for the body it may quote. A failure with a
 * code, or JSON that does not parse (a `SyntaxError`), is
 * `BunnyDnsFailed`. None for anything else: a bug.
 */
export const writeFailure = (
  thrown: unknown,
): Option.Option<LegacyFailure | BunnyDnsFailed> =>
  Option.orElse(
    // Without the body the old client quotes for a page that is not JSON: this is the command's error line, with or without --verbose.
    Option.map(
      legacyFailureFrom(thrown),
      (failure) =>
        new LegacyFailure({
          ...failure,
          message: failure.message.replace(BODY_EXCERPT, ""),
        }),
    ),
    (): Option.Option<LegacyFailure | BunnyDnsFailed> =>
      Option.map(
        Option.fromNullable(codeOf(thrown)),
        (code) => new BunnyDnsFailed({ code }),
      ),
  );

const confirmedWrite = <A>(
  run: () => Promise<A>,
): Effect.Effect<A, LegacyFailure | BunnyDnsFailed> =>
  Effect.tryPromise({ try: run, catch: (thrown) => thrown }).pipe(
    Effect.catchAll((thrown) =>
      Option.match(writeFailure(thrown), {
        onSome: (failure) => Effect.fail(failure),
        onNone: () => Effect.die(thrown),
      }),
    ),
  );

/** Bunny DNS over the old stack. The credential is resolved inside each method, so a command that never reaches one resolves nothing. */
export const bunnyDnsLive = (args: {
  readonly verbose: boolean;
}): Layer.Layer<BunnyDns, never, ApiCredential> =>
  Layer.effect(
    BunnyDns,
    Effect.map(ApiCredential, (credential) => {
      const oldClient = Effect.map(
        Effect.provideService(
          accountAccess(BUNNY_API_URL),
          ApiCredential,
          credential,
        ),
        (access) =>
          createCoreClient({
            apiKey: Redacted.value(access.credential),
            baseUrl: access.baseUrl,
            verbose: args.verbose,
            userAgent: `bunny-cli/${VERSION}`,
            onDebug: (message) => logger.debug(message, true),
          }),
      );
      // The old functions pass their own match from one call to the next; the service's value stands for it.
      const matches = new WeakMap<FoundDnsZone, OldMatch>();
      const found = (match: OldMatch): FoundDnsZone => {
        const zone: FoundDnsZone = {
          id: match.zoneId,
          domain: match.zoneDomain,
          delegated: match.delegated,
          nameservers: [...match.nameservers],
        };
        matches.set(zone, match);
        return zone;
      };
      return {
        findZone: (hostname) =>
          Effect.flatMap(oldClient, (client) =>
            Effect.tryPromise({
              try: () => findBunnyDnsZone(client, hostname),
              catch: detectionFailure,
            }),
          ).pipe(
            Effect.map((match) =>
              Option.map(Option.fromNullable(match), found),
            ),
            Effect.catchTags({
              NotLoggedIn: () =>
                Effect.fail(
                  new BunnyDnsUnavailable({ reason: "not logged in" }),
                ),
              ProfileNotFound: () =>
                Effect.fail(
                  new BunnyDnsUnavailable({ reason: "profile not found" }),
                ),
            }),
          ),
        findDelegatedCandidate: (hostname) =>
          Effect.map(
            Effect.tryPromise({
              try: () => findDelegatedZoneCandidate(hostname),
              catch: detectionFailure,
            }),
            Option.fromNullable,
          ),
        offerZone: ({ hostname, domain }) =>
          Effect.flatMap(oldClient, (client) =>
            confirmedWrite(() =>
              offerBunnyDnsZone({ client, hostname, domain }),
            ),
          ).pipe(
            Effect.map((match) =>
              Option.map(Option.fromNullable(match), found),
            ),
          ),
        linkDirectory: (zone) =>
          Effect.tryPromise({
            try: () => autoLinkDnsZone({ id: zone.id, domain: zone.domain }),
            catch: (thrown) => thrown,
          }).pipe(
            Effect.catchAll(
              (
                thrown,
              ): Effect.Effect<never, LegacyFailure | DnsZoneLinkFailed> => {
                const legacy = legacyFailureFrom(thrown);
                if (Option.isSome(legacy)) return Effect.fail(legacy.value);
                const code = codeOf(thrown);
                // A file that cannot be written has a code; anything else is a bug.
                return code === undefined
                  ? Effect.die(thrown)
                  : Effect.fail(
                      new DnsZoneLinkFailed({ domain: zone.domain, code }),
                    );
              },
            ),
          ),
        offerRecord: ({ hostname, pullZone, zone }) =>
          Effect.flatMap(oldClient, (client) => {
            const match = matches.get(zone);
            return match === undefined
              ? Effect.dieMessage(
                  "offerRecord was given a zone this service did not find",
                )
              : confirmedWrite(() =>
                  offerBunnyDnsRecord({
                    client,
                    hostname,
                    pullZoneId: pullZone,
                    match,
                  }),
                );
          }),
      };
    }),
  );
