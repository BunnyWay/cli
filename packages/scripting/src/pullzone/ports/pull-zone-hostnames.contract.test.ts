import { ApiRejected } from "@bunny.net/effect-kit/api";
import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Option } from "effect";
import { SEEDED_ZONES, seededPullZones } from "../../testing/account.ts";
import { memoryPullZones } from "../../testing/memory/pull-zone-hostnames.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import { type DomainName, domainNameFrom } from "../domain/hostname.ts";
import {
  type PullZoneHostnamesSubject,
  pullZoneHostnamesContract,
} from "./pull-zone-hostnames.contract.ts";
import { PullZoneHostnames } from "./pull-zone-hostnames.ts";

const named = (text: string): DomainName =>
  Option.getOrThrow(domainNameFrom(text));

const world = () => ({
  zone: {
    id: SEEDED_ZONES.alpha,
    stored: seededPullZones().get(SEEDED_ZONES.alpha) ?? [],
  },
  missing: SEEDED_ZONES.missing,
  fresh: named("Fresh.example.net"),
  uncertified: named("plain.example.org"),
});

const refused = (operation: string, status: number) =>
  new ApiRejected({ operation, status, message: "Refused by the test." });

runContract(pullZoneHostnamesContract, {
  "in memory": Effect.sync((): PullZoneHostnamesSubject => {
    const memory = memoryPullZones(seededPullZones());
    return {
      hostnames: memory.hostnames,
      ...world(),
      // In memory a refusal is a fault the test injects: the adapter refuses nothing of its own.
      refuseAdd: Effect.sync(() => {
        memory.faults.push({
          operation: "add",
          failure: refused("add", 500),
          times: 1,
        });
      }),
      refuseCertificate: () =>
        Effect.sync(() => {
          memory.faults.push({
            operation: "issueCertificate",
            failure: refused("issueCertificate", 400),
          });
        }),
      silentCertificate: (name) =>
        Effect.sync(() => {
          memory.certificateSilent.add(name.toLowerCase());
        }),
    };
  }),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the core API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ fake, services }): PullZoneHostnamesSubject => {
          // The seed refuses a certificate for the uncertified hostname, for the snapshots; a subject starts without it.
          fake.state.certificateRefused.clear();
          return {
            hostnames: Context.get(services, PullZoneHostnames),
            ...world(),
            // The answer recorded for an add the API fails: a 500 with one sentence (the invalid name's, `pullzone.json`).
            refuseAdd: Effect.sync(() => {
              fake.faults.push({
                method: "POST",
                path: /\/addHostname$/,
                status: 500,
                body: { Message: "An error has occurred." },
                times: 1,
              });
            }),
            // The fake's own refusal, as recorded for a domain that does not point at the zone.
            refuseCertificate: (name) =>
              Effect.sync(() => {
                fake.state.certificateRefused.add(name.toLowerCase());
              }),
            silentCertificate: (name) =>
              Effect.sync(() => {
                fake.state.certificateSilent.add(name.toLowerCase());
              }),
          };
        },
      ),
    ]),
  ),
});
