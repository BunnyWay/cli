/**
 * The reference mapping from the document a command prints today to the one
 * it prints after the rewrite (declared change D1). It is test code, written
 * from the schemas in `schemas.ts` and from nothing in `src/`: it exists so
 * that every key of every old document is accounted for, as renamed or as
 * dropped on purpose.
 *
 * Decided by the owner on 2026-11-14 (`reviewer/cli.md`): a date the API
 * sends without a zone is UTC. Decided here:
 * - the API's zero date (year 1) means "never" and prints as `null`;
 * - instants print with millisecond precision.
 */
import type { Scenario } from "../harness/scenario.ts";
import type { DocumentName } from "./schemas.ts";

type Json = Record<string, unknown>;

/** Old keys that are dropped on purpose (declared change D1). */
export const DROPPED = {
  script: ["DeploymentKey", "Deleted"],
  release: ["Code", "Deleted"],
} as const;

/** Old key to new key, per object. A key in neither this table nor `DROPPED` fails the mapping. */
export const RENAMED = {
  script: {
    Id: "id",
    Name: "name",
    ScriptType: "type",
    LastModified: "lastModified",
    DefaultHostname: "defaultHostname",
    SystemHostname: "systemHostname",
    CurrentReleaseId: "currentReleaseId",
    LinkedPullZones: "pullZones",
    Integration: "integration",
    IntegrationId: "integration.id",
    RepositoryId: "integration.repositoryId",
    MonthlyRequestCount: "monthlyRequests",
    MonthlyCpuTime: "monthlyCpuTimeMs",
    MonthlyCost: "monthlyCost",
    EdgeScriptVariables: "variables",
    Hostnames: "hostnames",
  },
  pullZone: { Id: "id", PullZoneName: "name", DefaultHostname: "hostname" },
  repository: {
    Id: "id",
    Name: "name",
    Private: "private",
    TemplateUrl: "templateUrl",
  },
  deploy: {
    Branch: "branch",
    InstallCommand: "installCommand",
    BuildCommand: "buildCommand",
    EntryFile: "entryFile",
    CreateWorkflow: "createWorkflow",
  },
  variable: {
    Id: "id",
    Name: "name",
    DefaultValue: "defaultValue",
    Required: "required",
  },
  hostname: {
    Id: "id",
    Value: "hostname",
    IsSystemHostname: "system",
    IsManagedHostname: "managed",
    HasCertificate: "ssl",
    ForceSSL: "forceSSL",
    CertificateProvisionType: "certificateProvisionType",
    CertificateKeyType: "certificateKeyType",
  },
  release: {
    Id: "id",
    Uuid: "uuid",
    Status: "status",
    Author: "author",
    AuthorEmail: "authorEmail",
    Note: "note",
    CommitSha: "commitSha",
    DateReleased: "releasedAt",
    DatePublished: "publishedAt",
  },
  statistics: {
    TotalRequestsServed: "totalRequests",
    TotalCpuUsed: "totalCpuTimeMs",
    AverageCpuTimePerExecution: "averageCpuTimeMs",
    TotalMonthlyCost: "totalMonthlyCost",
    RequestsServedChart: "buckets[].requests",
    AverageCpuTimeChart: "buckets[].averageCpuTimeMs",
    TotalCpuTimeChart: "buckets[].totalCpuTimeMs",
  },
} as const;

const SCRIPT_TYPES = ["dns", "standalone", "middleware"] as const;
const PROVISION_TYPES = ["unknown", "http01", "dns01", "custom", "managed"];
const KEY_TYPES = ["ecdsa", "rsa"];

function accountFor(
  object: Json,
  renamed: Record<string, string>,
  dropped: ReadonlyArray<string> = [],
): void {
  for (const key of Object.keys(object)) {
    if (!(key in renamed) && !dropped.includes(key)) {
      throw new Error(`mapping: old key ${key} is neither renamed nor dropped`);
    }
  }
}

const word = (words: ReadonlyArray<string>, value: unknown): string => {
  const found = words[value as number];
  if (found === undefined) throw new Error(`mapping: no word for ${value}`);
  return found;
};

/** A date as the API sends it, to a UTC instant. No zone means UTC; year 1 means never. */
export function instant(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  if (text.startsWith("0001-")) return null;
  const zoned = /(Z|[+-]\d{2}:\d{2})$/.test(text) ? text : `${text}Z`;
  return new Date(zoned).toISOString();
}

function rename(object: Json, table: Record<string, string>): Json {
  accountFor(object, table);
  return Object.fromEntries(
    Object.entries(object).map(([key, value]) => [table[key], value ?? null]),
  );
}

export function mapScript(old: Json): Json {
  accountFor(old, RENAMED.script, DROPPED.script);
  const integration = old.Integration as Json | null;
  if (integration) {
    accountFor(integration, {
      IntegrationId: "",
      RepositorySettings: "",
      DeployConfiguration: "",
    });
  }
  const repository = integration?.RepositorySettings as Json | null | undefined;
  const deploy = integration?.DeployConfiguration as Json | null | undefined;
  const mapped: Json = {
    id: old.Id,
    name: old.Name,
    type: word(SCRIPT_TYPES, old.ScriptType),
    lastModified: instant(old.LastModified),
    defaultHostname: old.DefaultHostname ?? null,
    systemHostname: old.SystemHostname ?? null,
    currentReleaseId: old.CurrentReleaseId ?? null,
    pullZones: ((old.LinkedPullZones as Json[] | null) ?? []).map((zone) =>
      rename(zone, RENAMED.pullZone),
    ),
    integration:
      old.IntegrationId == null
        ? null
        : {
            id: old.IntegrationId,
            repositoryId: old.RepositoryId ?? null,
            repository: repository
              ? rename(repository, RENAMED.repository)
              : null,
            deploy: deploy ? rename(deploy, RENAMED.deploy) : null,
          },
    monthlyRequests: old.MonthlyRequestCount,
    monthlyCpuTimeMs: old.MonthlyCpuTime,
    monthlyCost: old.MonthlyCost,
  };
  return mapped;
}

export function mapHostname(old: Json): Json {
  accountFor(old, RENAMED.hostname);
  return {
    id: old.Id,
    hostname: old.Value,
    system: old.IsSystemHostname,
    managed: old.IsManagedHostname,
    ssl: old.HasCertificate,
    forceSSL: old.ForceSSL,
    certificateProvisionType: word(
      PROVISION_TYPES,
      old.CertificateProvisionType,
    ),
    certificateKeyType: word(KEY_TYPES, old.CertificateKeyType),
  };
}

export function mapShow(old: Json): Json {
  return {
    ...mapScript(old),
    variables: ((old.EdgeScriptVariables as Json[] | null) ?? []).map(
      (variable) => rename(variable, RENAMED.variable),
    ),
    hostnames: (old.Hostnames as Json[]).map(mapHostname),
  };
}

export function mapRelease(old: Json): Json {
  accountFor(old, RENAMED.release, DROPPED.release);
  return {
    id: old.Id,
    uuid: old.Uuid ?? null,
    status: old.Status === 1 ? "live" : "archived",
    author: old.Author ?? null,
    authorEmail: old.AuthorEmail ?? null,
    note: old.Note ?? null,
    commitSha: old.CommitSha ?? null,
    releasedAt: instant(old.DateReleased),
    publishedAt: instant(old.DatePublished),
  };
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

/** A `--from` or `--to` value in the grammar of D10, as the instant sent. */
export function statsInstant(value: string | undefined): string | null {
  if (value === undefined) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value;
  return instant(date);
}

export function mapStats(old: Json, args: string[]): Json {
  accountFor(old, RENAMED.statistics);
  const requests = (old.RequestsServedChart as Record<string, number>) ?? {};
  const average = (old.AverageCpuTimeChart as Record<string, number>) ?? {};
  const total = (old.TotalCpuTimeChart as Record<string, number>) ?? {};
  const keys = [
    ...new Set([
      ...Object.keys(requests),
      ...Object.keys(average),
      ...Object.keys(total),
    ]),
  ].sort();
  return {
    from: statsInstant(flag(args, "--from")),
    to: statsInstant(flag(args, "--to")),
    hourly: args.includes("--hourly"),
    totalRequests: old.TotalRequestsServed,
    totalCpuTimeMs: old.TotalCpuUsed,
    averageCpuTimeMs: old.AverageCpuTimePerExecution,
    totalMonthlyCost: old.TotalMonthlyCost,
    buckets: keys.map((time) => ({
      time,
      requests: requests[time] ?? null,
      averageCpuTimeMs: average[time] ?? null,
      totalCpuTimeMs: total[time] ?? null,
    })),
  };
}

/** `create` and `init`: `scriptType` becomes `type`, every other key unchanged. */
function typeAsWord(old: Json): Json {
  const { scriptType, ...rest } = old;
  return { ...rest, type: word(SCRIPT_TYPES, scriptType) };
}

/** Which document a scenario prints, from its arguments. */
export function documentOf(scenario: Scenario): DocumentName | undefined {
  const [family, first, second] = scenario.args;
  if (family !== "scripts") return undefined;
  if (first === "list" || first === "ls") return "list";
  if (first === "show" || first === "stats" || first === "create") return first;
  if (first === "init" || first === "docs") return first;
  if (first === "deployments" && (second === "list" || second === "ls")) {
    return "deployments list";
  }
  if (
    (first === "domains" || first === "hostnames") &&
    (second === "list" || second === "ls")
  ) {
    return "domains list";
  }
  return undefined;
}

/**
 * The document a D1 scenario must print after the rewrite, from what it
 * prints today. `installed` is whether a dependency install ran and exited 0
 * in the run the target describes.
 */
export function toTarget(
  scenario: Scenario,
  today: unknown,
  installed: boolean,
): unknown {
  switch (documentOf(scenario)) {
    case "list":
      return (today as Json[]).map(mapScript);
    case "show":
      return mapShow(today as Json);
    case "deployments list":
      return (today as Json[]).map(mapRelease);
    case "domains list":
      return (today as Json[]).map(mapHostname);
    case "stats":
      return mapStats(today as Json, scenario.args);
    case "create":
      return typeAsWord(today as Json);
    case "init":
      return { ...typeAsWord(today as Json), dependenciesInstalled: installed };
    default:
      throw new Error(`mapping: ${scenario.id} prints no redefined document`);
  }
}
