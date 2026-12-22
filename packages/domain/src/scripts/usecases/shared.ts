/** What more than one script use case names: the object, and a domain's steps as `domains add` and `init --domain` report them. */
import type { ScriptId } from "../../kernel/ids.ts";
import type * as PullZones from "../../pullzones/index.ts";

export const OBJECT = "Edge Script";

export const steps = (setup: PullZones.DomainSetup) => ({
  cname: setup.cname,
  added: setup.added,
  dns: setup.dns,
  certificate: setup.certificate,
  forceSsl: setup.forceSsl,
});

export const domainRetry = (hostname: string, id: ScriptId) => `bunny scripts domains add ${hostname} --script ${id}`;
