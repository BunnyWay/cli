import { Context, type Effect } from "effect";

/** What an HTTPS handshake with a hostname showed: a certificate that verifies, one that does not, or no answer at all. */
export type TlsProbeResult = "ok" | "bad-certificate" | "unreachable";

export interface TlsProbeService {
  /** One handshake with the hostname. It does not fail: not reaching the host is an answer. */
  readonly probe: (hostname: string) => Effect.Effect<TlsProbeResult>;
}

/** Whether a hostname answers over HTTPS with a certificate that verifies, as seen from this machine. */
export class TlsProbe extends Context.Tag("@bunny.net/cli/TlsProbe")<
  TlsProbe,
  TlsProbeService
>() {}
