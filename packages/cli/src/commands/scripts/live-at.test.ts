import { describe, expect } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import {
  HostnameId,
  type ZoneHostname,
  type ZonesHostnames,
} from "@bunny.net/scripting/pullzone";
import { seededAccount } from "@bunny.net/scripting/testing";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import { NO_HOSTNAMES, printLiveAt } from "./live-at.ts";

/**
 * A script names a hostname for its zone, and the zone has hostnames of its
 * own. On the API they are different hosts (the script's is the zone's second
 * hostname, not its system one), and here they are too, so a line that
 * printed the wrong one would show: the snapshots' seeded scripts name their
 * zone's system hostname, where the two read the same.
 */
const seededZone = seededAccount().scripts[0]?.pullZones[0];
if (seededZone === undefined)
  throw new Error("The seeded account has no script with a zone.");
const script = {
  pullZones: [
    { ...seededZone, hostname: "https://the-script.bunny-run.test" },
    // A second zone: the fallback is the first one's hostname, not the last's.
    { ...seededZone, hostname: "https://the-script-second.bunny-run.test" },
  ],
};

const hostname = (
  id: number,
  name: string,
  traits: Partial<ZoneHostname> = {},
): ZoneHostname => ({
  id: HostnameId.make(id),
  name,
  system: false,
  managed: false,
  certified: false,
  certificateStated: true,
  forceSsl: false,
  provision: "unknown",
  key: "ecdsa",
  ...traits,
});

const zones: ZonesHostnames = {
  hostnames: [
    hostname(1, "the-zone.b-cdn.test", { system: true, certified: true }),
    hostname(2, "shop.example.com", { certified: true }),
    hostname(3, "plain.example.org"),
  ],
  unreadable: [],
};

const printed = (read: ZonesHostnames) =>
  Effect.gen(function* () {
    const captured = capturedOutput();
    yield* printLiveAt(script, read, false).pipe(
      Effect.provideService(Output, captured.output),
    );
    return captured.lines();
  });

describe("where a script is live", () => {
  effectTest(
    "with its zone read: the zone's system hostname first, then the zone's others, and nothing of what the script names",
    () =>
      Effect.gen(function* () {
        expect(yield* printed(zones)).toEqual([
          { channel: "info", text: "Live at: https://the-zone.b-cdn.test" },
          { channel: "log", text: "  https://shop.example.com" },
          { channel: "log", text: "  http://plain.example.org" },
        ]);
      }),
  );

  effectTest(
    "with nothing read from its zones: the hostname the script names for its first zone, as the API gave it",
    () =>
      Effect.gen(function* () {
        expect(yield* printed(NO_HOSTNAMES)).toEqual([
          {
            channel: "info",
            text: "Live at: https://the-script.bunny-run.test",
          },
        ]);
      }),
  );

  effectTest("a script with no zone and nothing read prints nothing", () =>
    Effect.gen(function* () {
      const captured = capturedOutput();
      yield* printLiveAt({ pullZones: [] }, NO_HOSTNAMES, false).pipe(
        Effect.provideService(Output, captured.output),
      );
      expect(captured.lines()).toEqual([]);
    }),
  );
});
