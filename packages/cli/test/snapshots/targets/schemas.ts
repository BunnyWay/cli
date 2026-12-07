/**
 * Strict schemas of the JSON documents `bunny scripts` prints after the
 * rewrite (declared change D1). Written before any of that code.
 *
 * Strict means: the exact key set (an unknown key fails), the kind of each
 * value, `null` for an absent value and never an omitted key, dates as ISO
 * 8601 UTC instants, enums as words.
 */
import { z } from "zod";

/** A UTC instant as `Date.prototype.toISOString` prints it: millisecond precision, `Z`. */
export const utcInstant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

export const scriptType = z.enum(["standalone", "middleware", "dns"]);
export const creatableType = z.enum(["standalone", "middleware"]);

const integration = z
  .object({
    Id: z.number().int(),
    RepositoryId: z.number().int().nullable(),
    Repository: z
      .object({
        Id: z.number().int().nullable(),
        Name: z.string().nullable(),
        Private: z.boolean(),
        TemplateUrl: z.string().nullable(),
      })
      .strict()
      .nullable(),
    Deploy: z
      .object({
        Branch: z.string().nullable(),
        InstallCommand: z.string().nullable(),
        BuildCommand: z.string().nullable(),
        EntryFile: z.string().nullable(),
        CreateWorkflow: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();

const scriptFields = {
  Id: z.number().int(),
  Name: z.string(),
  Type: scriptType,
  LastModified: utcInstant.nullable(),
  DefaultHostname: z.string().nullable(),
  SystemHostname: z.string().nullable(),
  CurrentReleaseId: z.number().int().nullable(),
  PullZones: z.array(
    z
      .object({
        Id: z.number().int(),
        Name: z.string(),
        Hostname: z.string(),
      })
      .strict(),
  ),
  Integration: integration.nullable(),
  MonthlyRequests: z.number(),
  MonthlyCpuTimeMs: z.number(),
  MonthlyCost: z.number(),
};

export const hostnameEntry = z
  .object({
    Id: z.number().int(),
    Hostname: z.string(),
    System: z.boolean(),
    Managed: z.boolean(),
    Ssl: z.boolean(),
    ForceSSL: z.boolean(),
    CertificateProvisionType: z.enum([
      "unknown",
      "http01",
      "dns01",
      "custom",
      "managed",
    ]),
    CertificateKeyType: z.enum(["ecdsa", "rsa"]),
  })
  .strict();

export const listDocument = z.array(z.object(scriptFields).strict());

export const showDocument = z
  .object({
    ...scriptFields,
    Variables: z.array(
      z
        .object({
          Id: z.number().int(),
          Name: z.string(),
          DefaultValue: z.string().nullable(),
          Required: z.boolean(),
        })
        .strict(),
    ),
    Hostnames: z.array(hostnameEntry),
  })
  .strict();

export const domainsListDocument = z.array(hostnameEntry);

export const deploymentsListDocument = z.array(
  z
    .object({
      Id: z.number().int(),
      Uuid: z.string().nullable(),
      Status: z.enum(["live", "archived"]),
      Author: z.string().nullable(),
      AuthorEmail: z.string().nullable(),
      Note: z.string().nullable(),
      CommitSha: z.string().nullable(),
      ReleasedAt: utcInstant.nullable(),
      PublishedAt: utcInstant.nullable(),
    })
    .strict(),
);

export const statsDocument = z
  .object({
    From: utcInstant.nullable(),
    To: utcInstant.nullable(),
    Hourly: z.boolean(),
    TotalRequests: z.number(),
    TotalCpuTimeMs: z.number(),
    AverageCpuTimeMs: z.number(),
    TotalMonthlyCost: z.number(),
    Buckets: z.array(
      z
        .object({
          // The key as the API sends it, not re-rendered.
          Time: z.string(),
          Requests: z.number().nullable(),
          AverageCpuTimeMs: z.number().nullable(),
          TotalCpuTimeMs: z.number().nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export const createDocument = z
  .object({
    Id: z.number().int(),
    Name: z.string(),
    Type: creatableType,
    Hostname: z.string().nullable(),
    Linked: z.boolean(),
    CustomDomain: z
      .object({ Hostname: z.string(), CnameTarget: z.string().nullable() })
      .strict()
      .nullable(),
    // Present only when the custom domain could not be added, as today.
    CustomDomainError: z.string().optional(),
  })
  .strict();

// `deploy`'s document. Not one of the redefined documents: it has no target, and is held to this schema by the test of every migrated document.
export const deployDocument = z
  .object({
    Id: z.number().int(),
    File: z.string(),
    Published: z.boolean(),
    // Present only when the deploy created the script: what was created and the file its id was written to.
    Created: z
      .object({
        Id: z.number().int(),
        Name: z.string(),
        Type: creatableType,
        Hostname: z.string().nullable(),
        ConfigFile: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const initDocument = z
  .object({
    Directory: z.string(),
    Type: creatableType,
    Template: z.string(),
    GithubActions: z.boolean(),
    DependenciesInstalled: z.boolean(),
    // Present only when the script was created, as today.
    Script: z
      .object({
        Id: z.number().int(),
        Name: z.string(),
        Hostname: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** `docs`: the page it opens. It printed no document before it moved, so it has no target. */
const docsDocument = z.object({ Url: z.string().url() }).strict();

export const DOCUMENTS = {
  list: listDocument,
  show: showDocument,
  stats: statsDocument,
  "deployments list": deploymentsListDocument,
  "domains list": domainsListDocument,
  create: createDocument,
  deploy: deployDocument,
  init: initDocument,
  docs: docsDocument,
} as const;

export type DocumentName = keyof typeof DOCUMENTS;
