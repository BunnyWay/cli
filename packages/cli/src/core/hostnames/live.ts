import {
  type PullZoneServices,
  pullZoneLayer,
} from "@bunny.net/scripting/pullzone";
import type { HttpClient } from "@effect/platform";
import { Effect, Layer } from "effect";
import {
  type ApiCredential,
  accountAccess,
  BUNNY_API_URL,
} from "@/core/effect/credential.ts";
import { DnsResolver } from "@/core/effect/dns-resolver.ts";
import { TlsProbe } from "@/core/effect/tls-probe.ts";
import { probeTlsCertificate } from "./client.ts";
import { anyResolverPointsAt, defaultResolvers } from "./dns.ts";

/** The HTTPS probe over the network. The function catches what the handshake throws and answers with one of the three words, so this does not fail. */
export const TlsProbeLive: Layer.Layer<TlsProbe> = Layer.succeed(TlsProbe, {
  probe: (hostname) => Effect.promise(() => probeTlsCertificate(hostname)),
});

/**
 * The DNS check over the network: the system's resolver and a public one.
 * A failed lookup reads as "not yet", so this does not fail. The resolvers
 * are made when the first question is asked, once.
 */
export const DnsResolverLive: Layer.Layer<DnsResolver> = Layer.sync(
  DnsResolver,
  () => {
    let resolvers: ReturnType<typeof defaultResolvers> | undefined;
    return {
      pointsAt: (hostname, target) =>
        Effect.promise(() => {
          resolvers ??= defaultResolvers();
          return anyResolverPointsAt(hostname, target, resolvers);
        }),
    };
  },
);

/** What the custom-domain flow needs besides Bunny DNS and the terminal: the pull zone's hostnames, the DNS check and the HTTPS probe. */
export const hostnameServicesLayer: Layer.Layer<
  PullZoneServices | DnsResolver | TlsProbe,
  never,
  ApiCredential | HttpClient.HttpClient
> = Layer.mergeAll(
  pullZoneLayer(accountAccess(BUNNY_API_URL)),
  DnsResolverLive,
  TlsProbeLive,
);
