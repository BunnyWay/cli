import type {
  CreatableKind,
  Integration,
  ScriptKind,
  ScriptOverview,
} from "@bunny.net/scripting";
import type {
  UnreadableZone,
  ZoneHostname,
} from "@bunny.net/scripting/pullzone";
import { Effect, Option } from "effect";
import { failureDetail } from "@/core/effect/api-failures.ts";
import { Output } from "@/core/effect/output.ts";

/**
 * The JSON documents `bunny scripts` defines, and the words its tables use
 * for the same values. A document is built here with camelCase keys and
 * printed with PascalCase ones: the family sets `documentKeys` (`family.ts`),
 * and the bridge puts the first letter of every key in capitals. A document
 * must therefore not use data as a key: it would be rewritten. A document has dates as UTC
 * instants, words for kinds, and `null` for a value that is absent: a key
 * is never left out.
 */

const KIND_LABELS: Readonly<Record<ScriptKind, string>> = {
  standalone: "Standalone",
  middleware: "Middleware",
  dns: "DNS",
};

/** A script's kind as a table shows it. */
export const kindLabel = (kind: ScriptKind): string => KIND_LABELS[kind];

/** A value that may be absent, as a document holds it. */
export const orNull = <A>(value: Option.Option<A>): A | null =>
  Option.getOrNull(value);

/** An instant as a document holds it. */
export const instant = (value: Option.Option<Date>): string | null =>
  orNull(Option.map(value, (date) => date.toISOString()));

const integrationDocument = (integration: Integration) => ({
  id: integration.id,
  repositoryId: orNull(integration.repositoryId),
  repository: orNull(
    Option.map(integration.repository, (repository) => ({
      id: orNull(repository.id),
      name: orNull(repository.name),
      private: repository.private,
      templateUrl: orNull(repository.templateUrl),
    })),
  ),
  deploy: orNull(
    Option.map(integration.deploy, (deploy) => ({
      branch: orNull(deploy.branch),
      installCommand: orNull(deploy.installCommand),
      buildCommand: orNull(deploy.buildCommand),
      entryFile: orNull(deploy.entryFile),
      createWorkflow: deploy.createWorkflow,
    })),
  ),
});

/** A script as `list` prints each one, and as `show` starts its own document. Built field by field: nothing of the model reaches a document by being spread into it. */
export const scriptDocument = (script: ScriptOverview) => ({
  id: script.id,
  name: script.name,
  type: script.kind,
  lastModified: instant(script.lastModified),
  defaultHostname: orNull(script.defaultHostname),
  systemHostname: orNull(script.systemHostname),
  currentReleaseId: orNull(script.currentRelease),
  pullZones: script.pullZones.map((zone) => ({
    id: zone.id,
    name: zone.name,
    hostname: zone.hostname,
  })),
  integration: orNull(Option.map(script.integration, integrationDocument)),
  monthlyRequests: script.monthly.requests,
  monthlyCpuTimeMs: script.monthly.cpuTimeMs,
  monthlyCost: script.monthly.cost,
});

/**
 * A script as `create` prints the one it made. `type` is the kind asked
 * for, as a word. `hostname` is where the script answers, with its scheme;
 * `customDomain` holds bare hosts. `customDomainError` is there only when
 * a custom domain was asked for and could not be added: the one key of
 * the family's documents that may be absent, kept so for those who read it.
 */
export const createdDocument = (created: {
  readonly script: Pick<ScriptOverview, "id" | "name">;
  readonly kind: CreatableKind;
  readonly hostname: Option.Option<string>;
  readonly linked: boolean;
  readonly customDomain: Option.Option<{
    readonly hostname: string;
    readonly cnameTarget: Option.Option<string>;
  }>;
  readonly customDomainError: Option.Option<string>;
}) => ({
  id: created.script.id,
  name: created.script.name,
  type: created.kind,
  hostname: orNull(created.hostname),
  linked: created.linked,
  customDomain: orNull(
    Option.map(created.customDomain, (domain) => ({
      hostname: domain.hostname,
      cnameTarget: orNull(domain.cnameTarget),
    })),
  ),
  ...Option.match(created.customDomainError, {
    onNone: () => ({}),
    onSome: (customDomainError) => ({ customDomainError }),
  }),
});

/**
 * A project as `init` prints the one it made. `type` is the kind, as a
 * word; `template` is the catalogue's name for it, or `Custom` for a
 * repository. `dependenciesInstalled` is true only when an install ran and
 * exited 0: false does not say that no code of the template ran. `script`
 * is there only when a script was created for the project, and its
 * `hostname` only when the script has one.
 */
export const initDocument = (made: {
  readonly directory: string;
  readonly kind: CreatableKind;
  readonly template: string;
  readonly githubActions: boolean;
  readonly dependenciesInstalled: boolean;
  readonly script: Option.Option<{
    readonly id: number;
    readonly name: string;
    readonly hostname: Option.Option<string>;
  }>;
}) => ({
  directory: made.directory,
  type: made.kind,
  template: made.template,
  githubActions: made.githubActions,
  dependenciesInstalled: made.dependenciesInstalled,
  ...Option.match(made.script, {
    onNone: () => ({}),
    onSome: (script) => ({
      script: {
        id: script.id,
        name: script.name,
        ...Option.match(script.hostname, {
          onNone: () => ({}),
          onSome: (hostname) => ({ hostname }),
        }),
      },
    }),
  }),
});

/** A hostname as `show` prints each one. No certificate material: the model holds none. */
export const hostnameDocument = (hostname: ZoneHostname) => ({
  id: hostname.id,
  hostname: hostname.name,
  system: hostname.system,
  managed: hostname.managed,
  ssl: hostname.certified,
  forceSSL: hostname.forceSsl,
  certificateProvisionType: hostname.provision,
  certificateKeyType: hostname.key,
});

/**
 * Says, on stderr, which pull zones could not be read. The command goes
 * on without their hostnames. It is said in every format: a JSON document
 * that lists fewer hostnames than the script has must not be the only
 * trace of it. Under `--verbose` a second line says why.
 */
export const warnUnreadable = (
  unreadable: ReadonlyArray<UnreadableZone>,
  verbose: boolean,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    for (const { zone, failure } of unreadable) {
      yield* output.warn(
        `Could not read the hostnames of pull zone ${zone}; they are left out.${verbose ? "" : " Run again with --verbose for the reason."}`,
      );
      if (verbose) {
        yield* output.debug(
          `Failed to fetch hostnames for pull zone ${zone}: ${failureDetail(failure)}`,
        );
      }
    }
  });
