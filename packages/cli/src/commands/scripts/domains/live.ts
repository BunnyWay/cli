import { Effect, Layer } from "effect";
import { DnsResolver } from "@/core/effect/dns-resolver.ts";
import { TlsProbe } from "@/core/effect/tls-probe.ts";
// TODO(effect-migration): the handshake check is still the old stack's function; it moves when the shared hostnames module does.
import { probeTlsCertificate } from "@/core/hostnames/client.ts";
// TODO(effect-migration): the DNS check is still the old stack's functions; they move when the shared hostnames module does.
import { anyResolverPointsAt, defaultResolvers } from "@/core/hostnames/dns.ts";

/** The HTTPS probe over the network. The old function catches what the handshake throws and answers with one of the three words, so this does not fail. */
export const TlsProbeLive: Layer.Layer<TlsProbe> = Layer.succeed(TlsProbe, {
  probe: (hostname) => Effect.promise(() => probeTlsCertificate(hostname)),
});

/**
 * The DNS check over the network: the system's resolver and a public one.
 * The old function reads a failed lookup as "not yet", so this does not
 * fail. The resolvers are made when the first question is asked, once.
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
