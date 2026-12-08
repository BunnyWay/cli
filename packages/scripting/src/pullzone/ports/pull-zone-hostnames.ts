import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect } from "effect";
import type {
  AttachedHostname,
  CertificateNotIssued,
  DomainName,
  PullZoneId,
  PullZoneNotFound,
  RemovableHostname,
  ZoneHostname,
} from "../domain/hostname.ts";

/**
 * A zone's hostnames, read and written.
 *
 * What the writes do not promise, because the port cannot know it: a write
 * for a state the zone is no longer in (a hostname removed twice, a
 * certificate or force SSL for one removed since it was read), an `add` of
 * a name a zone of the account already holds, an `add` to a zone that does not exist,
 * and force SSL turned on for a hostname that has no certificate. Over the
 * API each is the API's refusal, as it sent it. An `AttachedHostname` says
 * the name was on the zone when it was read, and nothing about now.
 */
export interface PullZoneHostnamesService {
  /** The hostnames of one pull zone: the system hostname first, then by name. */
  readonly list: (
    zone: PullZoneId,
  ) => Effect.Effect<
    ReadonlyArray<ZoneHostname>,
    PullZoneNotFound | RemoteFailure
  >;
  /** Puts the name on the zone, in the spelling given. A list of the zone then shows it. */
  readonly add: (
    zone: PullZoneId,
    name: DomainName,
  ) => Effect.Effect<void, RemoteFailure>;
  /** Takes the hostname off its zone. A list of the zone then does not show it. */
  readonly remove: (
    hostname: RemovableHostname,
  ) => Effect.Effect<void, RemoteFailure>;
  /** Makes the hostname redirect HTTP to HTTPS, or stop doing so. A list of the zone then shows the value given. */
  readonly setForceSsl: (
    hostname: AttachedHostname,
    on: boolean,
  ) => Effect.Effect<void, RemoteFailure>;
  /**
   * Has a free certificate issued for the hostname. When it succeeds, a
   * list of the zone that can be read shows a certificate on that
   * hostname; `CertificateNotIssued` when the API accepted the request and
   * the list shows none. A list that cannot be read after the request does
   * not fail it: the request was accepted, and that is all that is known.
   */
  readonly issueCertificate: (
    hostname: AttachedHostname,
  ) => Effect.Effect<void, CertificateNotIssued | RemoteFailure>;
}

/** The hostnames the account's pull zones answer to. */
export class PullZoneHostnames extends Context.Tag(
  "@bunny.net/scripting/PullZoneHostnames",
)<PullZoneHostnames, PullZoneHostnamesService>() {}
