import { Progress } from "@bunny.net/effect-kit";
import { hostnameUrl } from "@bunny.net/scripting/pullzone";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { TlsProbe } from "@/core/effect/tls-probe.ts";

/** One retry: a certificate issued a moment ago can still be rolling out to the edge. */
export const TLS_PROBE_RETRY_DELAY = "5 seconds";

/** The line that says a certificate was issued. */
export const issuedLine = (hostname: string, forceSsl: boolean): string =>
  forceSsl
    ? `SSL certificate issued for ${hostname} and HTTPS forced.`
    : `SSL certificate issued for ${hostname}.`;

/**
 * After a certificate was issued, in text mode: check that the edge
 * answers with one that verifies before saying the hostname is live.
 * Issuance can succeed while serving stays broken, when a wildcard
 * hostname elsewhere on the account answers for a deeper name; that must
 * warn, not claim "Live". A host that cannot be reached at all is not
 * that case, and is reported live.
 */
export const checkHttps = (hostname: string) =>
  Effect.gen(function* () {
    // A wildcard has no name to probe: the issuance is trusted.
    if (hostname.includes("*")) return;
    const output = yield* Output;
    const tls = yield* TlsProbe;
    const seen = yield* Progress.step("Verifying HTTPS...")(
      Effect.gen(function* () {
        const first = yield* tls.probe(hostname);
        if (first !== "bad-certificate") return first;
        yield* Effect.sleep(TLS_PROBE_RETRY_DELAY);
        return yield* tls.probe(hostname);
      }),
    );
    if (seen === "bad-certificate") {
      yield* output.warn(
        `HTTPS for ${hostname} isn't serving a valid certificate yet.`,
      );
      yield* output.dim(
        "  Fresh certificates can take a minute to reach the edge. If this persists, another hostname (often a wildcard on a different pull zone) may be answering for this name.",
      );
      yield* output.dim(`  Check again with: curl -vI https://${hostname}`);
      return;
    }
    yield* output.log(
      `  Live at: ${hostnameUrl({ name: hostname, certified: true })}`,
    );
  });

/** What a person is told once a certificate is issued, in text mode: the line that says so, then the check. */
export const reportIssued = (hostname: string, forceSsl: boolean) =>
  Effect.zipRight(
    Effect.flatMap(Output, (output) =>
      output.success(issuedLine(hostname, forceSsl)),
    ),
    checkHttps(hostname),
  );
