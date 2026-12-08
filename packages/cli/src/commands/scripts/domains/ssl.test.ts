import { describe, expect } from "bun:test";
import { Progress } from "@bunny.net/effect-kit";
import {
  ApiDrift,
  ApiGarbled,
  ApiRejected,
  ApiUnreachable,
  type RemoteFailure,
} from "@bunny.net/effect-kit/api";
import { effectTest, recordingProgress } from "@bunny.net/effect-kit/testing";
import { PullZoneHostnames } from "@bunny.net/scripting/pullzone";
import {
  domainNamed,
  type MemoryFault,
  memoryPullZones,
  SEEDED_ZONES,
  seededPullZones,
} from "@bunny.net/scripting/testing";
import { Effect, Layer } from "effect";
import { certificateStep } from "./ssl.ts";

/**
 * What `domains ssl` does with a failure of its certificate step: which it
 * rewords as "couldn't issue a certificate", and which it leaves as the
 * family words them. The snapshots hold the sentences and the exit codes.
 */

const INPUT = {
  zone: SEEDED_ZONES.alpha,
  name: domainNamed("plain.example.org"),
  forceSsl: true,
};

const world = (...faults: MemoryFault[]) => {
  const memory = memoryPullZones(seededPullZones());
  memory.faults.push(...faults);
  const progress = recordingProgress();
  const layer = Layer.mergeAll(
    Layer.succeed(PullZoneHostnames, memory.hostnames),
    Layer.succeed(Progress, progress.progress),
  );
  return { memory, progress, layer };
};

const unreachable = new ApiUnreachable({
  operation: "pullZonePublicIndex",
  code: "ECONNREFUSED",
});
const cutShort = new ApiGarbled({
  operation: "pullZonePublicIndex",
  status: 200,
  contentType: "application/json; charset=utf-8",
  excerpt: '{"Hostnames":[',
});
const page = new ApiGarbled({
  operation: "pullZonePublicIndex",
  status: 200,
  contentType: "text/html",
  excerpt: "<html>",
});
const refusedUnreadably = new ApiGarbled({
  operation: "pullZonePublicLoadFreeCertificate",
  status: 400,
  contentType: "application/json",
  excerpt: '{"ErrorKey":',
});
const drift = new ApiDrift({
  operation: "pullZonePublicIndex",
  status: 200,
  cause: undefined,
});
const refused = new ApiRejected({
  operation: "pullZonePublicIndex",
  status: 500,
  message: "Internal server error.",
});

const STEPS = ["list", "issueCertificate", "setForceSsl"] as const;

describe("the certificate step of `domains ssl`", () => {
  effectTest(
    "with nothing failing: the zone read, the certificate, force SSL, under one progress line",
    () =>
      Effect.gen(function* () {
        const { memory, progress, layer } = world();
        expect(yield* certificateStep(INPUT).pipe(Effect.provide(layer))).toBe(
          INPUT,
        );
        expect(memory.calls).toEqual([...STEPS]);
        expect(progress.events()).toEqual([
          { event: "started", label: "Requesting free SSL certificate..." },
          { event: "ended", label: "Requesting free SSL certificate..." },
        ]);
      }),
  );

  for (const operation of STEPS) {
    for (const [what, failure, sentence] of [
      [
        "an API that cannot be reached",
        unreachable,
        "Could not reach the bunny.net API (pullZonePublicIndex): ECONNREFUSED.",
      ],
      [
        "an answer sent as JSON that does not parse",
        cutShort,
        "API returned a 200 response that is not valid JSON.",
      ],
    ] as const) {
      effectTest(
        `${what}, at ${operation}, is reworded: CertificateStepFailed with the hostname and the family's sentence for it`,
        () =>
          Effect.gen(function* () {
            const { memory, layer } = world({ operation, failure });
            const wrapped = yield* Effect.flip(
              certificateStep(INPUT).pipe(Effect.provide(layer)),
            );
            expect(wrapped).toMatchObject({
              _tag: "CertificateStepFailed",
              name: "plain.example.org",
              reason: sentence,
            });
            // Nothing follows the step that failed.
            expect(memory.calls).toEqual(
              STEPS.slice(0, STEPS.indexOf(operation) + 1),
            );
          }),
      );
    }

    for (const [what, failure] of [
      ["a page of text", page],
      ["a refusal whose JSON does not parse", refusedUnreadably],
      ["an answer that does not decode", drift],
      ["a refusal", refused],
    ] as const) {
      effectTest(`${what}, at ${operation}, is left as it is`, () =>
        Effect.gen(function* () {
          const kept: RemoteFailure = failure;
          const { layer } = world({ operation, failure: kept });
          expect(
            yield* Effect.flip(
              certificateStep(INPUT).pipe(Effect.provide(layer)),
            ),
          ).toBe(kept);
        }),
      );
    }
  }

  effectTest(
    "a hostname that is not on the zone, and a certificate that does not land, are not reworded either",
    () =>
      Effect.gen(function* () {
        const { layer } = world();
        expect(
          (yield* Effect.flip(
            certificateStep({
              ...INPUT,
              name: domainNamed("elsewhere.example.net"),
            }).pipe(Effect.provide(layer)),
          ))._tag,
        ).toBe("HostnameNotOnZone");
        const silent = world();
        silent.memory.certificateSilent.add("plain.example.org");
        expect(
          (yield* Effect.flip(
            certificateStep(INPUT).pipe(Effect.provide(silent.layer)),
          ))._tag,
        ).toBe("CertificateNotIssued");
      }),
  );
});
