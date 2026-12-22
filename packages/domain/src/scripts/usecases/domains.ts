/** Custom domains, on the script's own pull zone: the pull zone's domain steps, as sites take them. */
import { Effect } from "effect";
import type { ScriptsDomainsAddInput, ScriptsDomainsRemoveInput } from "../../generated/inputs.ts";
import type { ScriptId } from "../../kernel/ids.ts";
import * as PullZones from "../../pullzones/index.ts";
import type { ScriptDomainChange, ScriptDomains } from "../model/script.ts";
import { readScript, withPullZone } from "./script.ts";
import { domainRetry, steps } from "./shared.ts";

export const listDomains = (id: ScriptId) =>
  Effect.map(
    readScript(id),
    (script): ScriptDomains => ({ id: script.id, name: script.name, domains: script.domains }),
  );

export const addDomain = (id: ScriptId, input: ScriptsDomainsAddInput) =>
  Effect.gen(function* () {
    const { script, pullZone } = yield* withPullZone(id);
    const hostname = PullZones.normalHostname(input.hostname);
    const setup = yield* PullZones.connectDomain(pullZone, hostname, {
      certificate: input.ssl,
      wait: input.wait,
      forceSsl: input.forceSsl,
      retry: domainRetry(hostname, id),
    });
    const change: ScriptDomainChange = {
      id,
      name: script.name,
      hostname: setup.hostname,
      setup: steps(setup),
      next: setup.next,
    };
    return change;
  });

export const removeDomain = (id: ScriptId, input: ScriptsDomainsRemoveInput) =>
  Effect.gen(function* () {
    const { script, pullZone } = yield* withPullZone(id);
    const { hostname, removed } = yield* PullZones.disconnectDomain(pullZone, input.hostname);
    const change: ScriptDomainChange = { id, name: script.name, hostname, removed, next: [] };
    return change;
  });
