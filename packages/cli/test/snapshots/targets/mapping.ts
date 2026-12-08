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
    Id: "Id",
    Name: "Name",
    ScriptType: "Type",
    LastModified: "LastModified",
    DefaultHostname: "DefaultHostname",
    SystemHostname: "SystemHostname",
    CurrentReleaseId: "CurrentReleaseId",
    LinkedPullZones: "PullZones",
    Integration: "Integration",
    IntegrationId: "Integration.Id",
    RepositoryId: "Integration.RepositoryId",
    MonthlyRequestCount: "MonthlyRequests",
    MonthlyCpuTime: "MonthlyCpuTimeMs",
    MonthlyCost: "MonthlyCost",
    EdgeScriptVariables: "Variables",
    Hostnames: "Hostnames",
  },
  pullZone: { Id: "Id", PullZoneName: "Name", DefaultHostname: "Hostname" },
  repository: {
    Id: "Id",
    Name: "Name",
    Private: "Private",
    TemplateUrl: "TemplateUrl",
  },
  deploy: {
    Branch: "Branch",
    InstallCommand: "InstallCommand",
    BuildCommand: "BuildCommand",
    EntryFile: "EntryFile",
    CreateWorkflow: "CreateWorkflow",
  },
  variable: {
    Id: "Id",
    Name: "Name",
    DefaultValue: "DefaultValue",
    Required: "Required",
  },
  hostname: {
    Id: "Id",
    Value: "Hostname",
    IsSystemHostname: "System",
    IsManagedHostname: "Managed",
    HasCertificate: "Ssl",
    ForceSSL: "ForceSSL",
    CertificateProvisionType: "CertificateProvisionType",
    CertificateKeyType: "CertificateKeyType",
  },
  release: {
    Id: "Id",
    Uuid: "Uuid",
    Status: "Status",
    Author: "Author",
    AuthorEmail: "AuthorEmail",
    Note: "Note",
    CommitSha: "CommitSha",
    DateReleased: "ReleasedAt",
    DatePublished: "PublishedAt",
  },
  statistics: {
    TotalRequestsServed: "TotalRequests",
    TotalCpuUsed: "TotalCpuTimeMs",
    AverageCpuTimePerExecution: "AverageCpuTimeMs",
    TotalMonthlyCost: "TotalMonthlyCost",
    RequestsServedChart: "Buckets[].Requests",
    AverageCpuTimeChart: "Buckets[].AverageCpuTimeMs",
    TotalCpuTimeChart: "Buckets[].TotalCpuTimeMs",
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
    Id: old.Id,
    Name: old.Name,
    Type: word(SCRIPT_TYPES, old.ScriptType),
    LastModified: instant(old.LastModified),
    DefaultHostname: old.DefaultHostname ?? null,
    SystemHostname: old.SystemHostname ?? null,
    CurrentReleaseId: old.CurrentReleaseId ?? null,
    PullZones: ((old.LinkedPullZones as Json[] | null) ?? []).map((zone) =>
      rename(zone, RENAMED.pullZone),
    ),
    Integration:
      old.IntegrationId == null
        ? null
        : {
            Id: old.IntegrationId,
            RepositoryId: old.RepositoryId ?? null,
            Repository: repository
              ? rename(repository, RENAMED.repository)
              : null,
            Deploy: deploy ? rename(deploy, RENAMED.deploy) : null,
          },
    MonthlyRequests: old.MonthlyRequestCount,
    MonthlyCpuTimeMs: old.MonthlyCpuTime,
    MonthlyCost: old.MonthlyCost,
  };
  return mapped;
}

export function mapHostname(old: Json): Json {
  accountFor(old, RENAMED.hostname);
  return {
    Id: old.Id,
    Hostname: old.Value,
    System: old.IsSystemHostname,
    Managed: old.IsManagedHostname,
    Ssl: old.HasCertificate,
    ForceSSL: old.ForceSSL,
    CertificateProvisionType: word(
      PROVISION_TYPES,
      old.CertificateProvisionType,
    ),
    CertificateKeyType: word(KEY_TYPES, old.CertificateKeyType),
  };
}

export function mapShow(old: Json): Json {
  return {
    ...mapScript(old),
    Variables: ((old.EdgeScriptVariables as Json[] | null) ?? []).map(
      (variable) => rename(variable, RENAMED.variable),
    ),
    Hostnames: (old.Hostnames as Json[]).map(mapHostname),
  };
}

export function mapRelease(old: Json): Json {
  accountFor(old, RENAMED.release, DROPPED.release);
  return {
    Id: old.Id,
    Uuid: old.Uuid ?? null,
    Status: old.Status === 1 ? "live" : "archived",
    Author: old.Author ?? null,
    AuthorEmail: old.AuthorEmail ?? null,
    Note: old.Note ?? null,
    CommitSha: old.CommitSha ?? null,
    ReleasedAt: instant(old.DateReleased),
    PublishedAt: instant(old.DatePublished),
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
    From: statsInstant(flag(args, "--from")),
    To: statsInstant(flag(args, "--to")),
    Hourly: args.includes("--hourly"),
    TotalRequests: old.TotalRequestsServed,
    TotalCpuTimeMs: old.TotalCpuUsed,
    AverageCpuTimeMs: old.AverageCpuTimePerExecution,
    TotalMonthlyCost: old.TotalMonthlyCost,
    Buckets: keys.map((time) => ({
      Time: time,
      Requests: requests[time] ?? null,
      AverageCpuTimeMs: average[time] ?? null,
      TotalCpuTimeMs: total[time] ?? null,
    })),
  };
}

/** `create` and `init`: `scriptType` becomes `type`, every other key unchanged. */
function typeAsWord(old: Json): Json {
  const { scriptType, ...rest } = old;
  return pascal({ ...rest, type: word(SCRIPT_TYPES, scriptType) }) as Json;
}

/** The first letter of every key in capitals, at every depth (the owner's ruling of 2026-11-27). Written here, like the rest of the mapping, from nothing in `src/`. */
function pascal(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(pascal);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, held]) => [
      key.slice(0, 1).toUpperCase() + key.slice(1),
      pascal(held),
    ]),
  );
}

/** Which document a scenario prints, from its arguments. */
export function documentOf(scenario: Scenario): DocumentName | undefined {
  const [family, first, second] = scenario.args;
  if (family !== "scripts") return undefined;
  if (first === "list" || first === "ls") return "list";
  if (first === "show" || first === "stats" || first === "create") return first;
  if (first === "init" || first === "docs" || first === "deploy") return first;
  if (first === "delete" || first === "rm") return "delete";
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
      return { ...typeAsWord(today as Json), DependenciesInstalled: installed };
    default:
      throw new Error(`mapping: ${scenario.id} prints no redefined document`);
  }
}
