/**
 * What you can do with a pull zone, through the `Api` port.
 *
 * `create` makes the pull zone, then adds each custom hostname. A failure
 * after the pull zone exists is `Incomplete`, with what exists and its id.
 */
import { CommandInputError, read, run } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import type { PullzonesCreateInput, PullzonesUpdateInput } from "../generated/inputs.ts";
import { Incomplete, notFoundAs, stoppedAt } from "../kernel/errors.ts";
import { idFrom, PullZoneId } from "../kernel/ids.ts";
import { Probe } from "../kernel/ports/index.ts";
import { waitFor } from "../kernel/wait.ts";
import {
  answeredBy,
  CreatedPullZoneWire,
  dnsProbeUrl,
  hostnameEntry,
  originBody,
  pullZoneFromResources,
  systemHostname,
} from "./mapping.ts";
import {
  CERTIFICATE_RETRY_EVERY,
  CERTIFICATE_WAIT,
  DNS_WAIT,
  type DomainOptions,
  type DomainSetup,
  isWildcard,
  normalHostname,
  originOf,
} from "./model.ts";

const OBJECT = "Pull zone";

export const readPullZone = (id: PullZoneId) =>
  Effect.gen(function* () {
    const zone = yield* read("pullzones.get", { params: { id } }).pipe(notFoundAs(OBJECT, id));

    return yield* pullZoneFromResources(zone);
  });

const addHostname = (id: PullZoneId, hostname: string) =>
  run("pullzones.hostnames.add", { params: { id }, body: { Hostname: hostname } });

/**
 * Make a pull zone in front of its origin, then add each hostname. Built
 * from what the create answered and the hostnames added, without reading it back.
 */
export const createPullZone = (input: PullzonesCreateInput) =>
  Effect.gen(function* () {
    const origin = originOf(input);
    const zone = yield* read(
      "pullzones.create",
      { params: {}, body: { Name: input.name, ...(origin ? originBody(origin) : {}) } },
      CreatedPullZoneWire,
    );
    const done = { pullZone: { id: zone.Id, name: zone.Name } };
    const added: Array<string> = [];
    for (const hostname of input.domains ?? []) {
      const step = `Adding ${hostname} to the pull zone`;
      const id = Option.getOrUndefined(idFrom(PullZoneId, zone.Id));
      if (id === undefined) {
        return yield* new Incomplete({ step, reason: "the API didn't say the new pull zone's id", completed: done });
      }
      yield* addHostname(id, hostname).pipe(Effect.mapError(stoppedAt(step, done, id)));
      added.push(hostname);
    }

    return yield* pullZoneFromResources({
      ...zone,
      Hostnames: [...(zone.Hostnames ?? []), ...added.map((Value) => ({ Value, IsSystemHostname: false }))],
    });
  });

/** Point the pull zone at another origin, add hostnames, and read it back. */
export const updatePullZone = (id: PullZoneId, input: PullzonesUpdateInput) =>
  Effect.gen(function* () {
    const origin = originOf(input);
    if (origin) yield* run("pullzones.update", { params: { id }, body: originBody(origin) });
    for (const hostname of input.domains ?? []) yield* addHostname(id, hostname);

    return yield* readPullZone(id);
  });

// Custom domains --------------------------------------------------------------

const readZone = (id: PullZoneId) => read("pullzones.get", { params: { id } }).pipe(notFoundAs(OBJECT, id));

/** Refusals waiting can't fix: the key, its permissions, or a hostname that's gone. */
const WONT_ISSUE: ReadonlyArray<number> = [401, 403, 404];

/** Ask for the free certificate. A refusal (DNS bunny.net can't see yet) is "not yet", unless waiting can't fix it. */
const requestCertificate = (hostname: string) =>
  run("pullzones.certificates.issue-free", { params: { hostname } }).pipe(
    Effect.as(true),
    Effect.catchTag("ApiRejected", (error) =>
      WONT_ISSUE.includes(error.status) ? Effect.fail(error) : Effect.succeed(false),
    ),
  );

/**
 * Put a custom domain on a pull zone and make it serve HTTPS, the steps the
 * released CLI's `domains add` takes, for sites and scripts alike:
 *
 * 1. Add the hostname, unless the pull zone has it already (so a re-run
 *    finishes what an earlier one started).
 * 2. Wait until its DNS reaches this pull zone: the `Probe` port asks the
 *    hostname over plain HTTP until the edge answers with this pull zone's
 *    `CDN-PullZone` header. Nothing here resolves DNS itself.
 * 3. Request the free certificate, and wait until the pull zone has one for
 *    it, asking again now and then (issuance fails while bunny.net still
 *    sees old DNS).
 * 4. Redirect HTTP to HTTPS on it.
 *
 * A dry run records the writes and plans both waits. Without `wait` it stops
 * after the hostname and says what's left; a wait that times out is
 * `Incomplete`, with the command that finishes it.
 */
export const connectDomain = (id: PullZoneId, given: string, options: DomainOptions) =>
  Effect.gen(function* () {
    const hostname = normalHostname(given);
    const zone = yield* readZone(id);
    const cname = systemHostname(zone);
    const existing = hostnameEntry(zone, hostname);
    if (existing?.IsSystemHostname) {
      return yield* new CommandInputError({
        message: `${hostname} is the pull zone's own hostname, not a custom domain`,
      });
    }
    if (!existing) yield* run("pullzones.hostnames.add", { params: { id }, body: { Hostname: hostname } });
    const point = `Point ${hostname} at ${cname} with a CNAME record (an ALIAS or flattened CNAME at the apex)`;
    const setup = (rest: Pick<DomainSetup, "dns" | "certificate" | "forceSsl" | "next">): DomainSetup => ({
      hostname,
      pullZone: id,
      cname,
      added: !existing,
      ...rest,
    });
    const forceSsl = run("pullzones.hostnames.force-ssl", {
      params: { id },
      body: { Hostname: hostname, ForceSSL: true },
    });

    if (existing?.HasCertificate) {
      if (options.forceSsl) yield* forceSsl;
      return setup({ dns: "pointing", certificate: "issued", forceSsl: options.forceSsl, next: [] });
    }
    if (!options.certificate || isWildcard(hostname)) {
      const wildcard = isWildcard(hostname)
        ? ["A wildcard needs a certificate of your own: bunny pullzones certificates add"]
        : [];
      return setup({ dns: "not-checked", certificate: "not-requested", forceSsl: false, next: [point, ...wildcard] });
    }
    if (!options.wait) {
      return setup({
        dns: "not-checked",
        certificate: "pending",
        forceSsl: false,
        next: [point, `Then run \`${options.retry}\` again to request its certificate`],
      });
    }

    const done = { hostname: `on pull zone ${id}`, cname };
    const stopped = (step: string) => (error: { readonly message: string }) =>
      new Incomplete({
        step,
        reason: `${error.message}. ${point}, then run \`${options.retry}\` again`,
        completed: done,
      });
    const probe = yield* Probe;
    yield* waitFor({
      what: `${hostname} to reach pull zone ${id} (CNAME ${cname})`,
      // No answer yet (the name doesn't resolve) is "not yet", like an answer from somewhere else.
      poll: (attempt) =>
        probe.get(dnsProbeUrl(hostname, attempt)).pipe(
          Effect.map((answer) => answeredBy(answer.headers)),
          Effect.orElseSucceed(() => undefined),
        ),
      until: (zoneId) => zoneId === String(id),
      describe: (zoneId) =>
        zoneId === undefined ? "no answer" : zoneId === null ? "not served by bunny.net" : `pull zone ${zoneId}`,
      ...DNS_WAIT,
    }).pipe(Effect.mapError(stopped(`Waiting for ${hostname}'s DNS`)));

    const request = requestCertificate(hostname).pipe(
      Effect.mapError((error) =>
        stoppedAt(
          `Requesting ${hostname}'s certificate`,
          done,
        )({ message: `${error.message}. Once that's fixed, run \`${options.retry}\` again` }),
      ),
    );
    yield* request;
    yield* waitFor({
      what: `a certificate for ${hostname}`,
      poll: (attempt) =>
        Effect.gen(function* () {
          if (attempt > 1 && attempt % CERTIFICATE_RETRY_EVERY === 0) yield* request;
          return hostnameEntry(yield* readZone(id), hostname)?.HasCertificate === true;
        }),
      until: (issued) => issued,
      describe: (issued) => (issued ? "issued" : "not yet"),
      ...CERTIFICATE_WAIT,
    }).pipe(
      Effect.catchTag("WaitTimedOut", (error) => Effect.fail(stopped(`Waiting for ${hostname}'s certificate`)(error))),
    );
    if (options.forceSsl) yield* forceSsl;

    return setup({ dns: "pointing", certificate: "issued", forceSsl: options.forceSsl, next: [] });
  });

/** Take a custom domain off a pull zone. Not there is nothing to do; its own hostname can't go. */
export const disconnectDomain = (id: PullZoneId, given: string) =>
  Effect.gen(function* () {
    const hostname = normalHostname(given);
    const existing = hostnameEntry(yield* readZone(id), hostname);
    if (existing?.IsSystemHostname) {
      return yield* new CommandInputError({
        message: `${hostname} is the pull zone's own hostname, and can't be removed`,
      });
    }
    if (existing) yield* run("pullzones.hostnames.remove", { params: { id }, body: { Hostname: hostname } });

    return { hostname, removed: existing !== undefined };
  });
