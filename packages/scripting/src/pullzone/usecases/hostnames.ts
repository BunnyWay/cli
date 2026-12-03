import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect, Either, Option } from "effect";
import {
  type AttachedHostname,
  attachedTo,
  type CertificateNotIssued,
  cnameTargetOf,
  type DomainName,
  HostnameNotOnZone,
  type PullZoneId,
  type PullZoneNotFound,
  type RemovableHostname,
  type ZoneHostname,
} from "../domain/hostname.ts";
import { PullZoneHostnames } from "../ports/pull-zone-hostnames.ts";

/** The name as attached to the zone, read now. */
export const findAttached = (
  zone: PullZoneId,
  name: DomainName,
): Effect.Effect<
  AttachedHostname,
  HostnameNotOnZone | PullZoneNotFound | RemoteFailure,
  PullZoneHostnames
> =>
  Effect.gen(function* () {
    const port = yield* PullZoneHostnames;
    return yield* Option.match(attachedTo(zone, yield* port.list(zone), name), {
      onSome: Effect.succeed,
      onNone: () => Effect.fail(new HostnameNotOnZone({ zone, name })),
    });
  });

/** What adding a name to a zone leaves. */
export interface AddedHostname {
  /** The zone's hostnames, read after the add. */
  readonly hostnames: ReadonlyArray<ZoneHostname>;
  /** Where to point the name with a CNAME; none for a zone without a system hostname. */
  readonly cnameTarget: Option.Option<string>;
  /** The name as the zone lists it. None when the add worked and the listing after it does not show the name yet. */
  readonly attached: Option.Option<AttachedHostname>;
  /** The add itself failed and the zone already had the name: nothing was added now. */
  readonly alreadyAttached: boolean;
}

/**
 * Puts a name on a zone. A name the zone already has is not a failure:
 * when the add fails, whatever it failed with, the zone is read, and a
 * zone that lists the name counts as done, so that a setup left half way
 * can be run again. When the zone does not list it, or cannot be read, the
 * add's own failure stands.
 *
 * An add that worked is a success whatever the listing after it shows,
 * the name absent included. A listing that cannot be read at all is
 * another matter: the zone's hostnames and the CNAME target are what this
 * returns, so that read's failure is the failure, as it was in the old
 * client. (`issueCertificate` tolerates its unreadable check; an add has
 * nothing to hand back without the read.)
 */
export const addHostname = (
  zone: PullZoneId,
  name: DomainName,
): Effect.Effect<
  AddedHostname,
  PullZoneNotFound | RemoteFailure,
  PullZoneHostnames
> =>
  Effect.gen(function* () {
    const port = yield* PullZoneHostnames;
    const added = yield* Effect.either(port.add(zone, name));
    if (Either.isLeft(added)) {
      const listed = yield* Effect.either(port.list(zone));
      const attached = Either.isRight(listed)
        ? attachedTo(zone, listed.right, name)
        : Option.none();
      if (Either.isLeft(listed) || Option.isNone(attached)) {
        return yield* Effect.fail(added.left);
      }
      return {
        hostnames: listed.right,
        cnameTarget: cnameTargetOf(listed.right),
        attached,
        alreadyAttached: true,
      };
    }
    const hostnames = yield* port.list(zone);
    return {
      hostnames,
      cnameTarget: cnameTargetOf(hostnames),
      attached: attachedTo(zone, hostnames, name),
      alreadyAttached: false,
    };
  });

/** A certificate for the hostname, then force SSL set to the value asked: on, or off for one that forced it before. */
export const enableSsl = (
  hostname: AttachedHostname,
  forceSsl: boolean,
): Effect.Effect<
  void,
  CertificateNotIssued | RemoteFailure,
  PullZoneHostnames
> =>
  Effect.gen(function* () {
    const port = yield* PullZoneHostnames;
    yield* port.issueCertificate(hostname);
    yield* port.setForceSsl(hostname, forceSsl);
  });

/** Takes a hostname off its zone. */
export const removeHostname = (
  hostname: RemovableHostname,
): Effect.Effect<void, RemoteFailure, PullZoneHostnames> =>
  Effect.flatMap(PullZoneHostnames, (port) => port.remove(hostname));
