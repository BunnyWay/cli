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
    id: z.number().int(),
    repositoryId: z.number().int().nullable(),
    repository: z
      .object({
        id: z.number().int().nullable(),
        name: z.string().nullable(),
        private: z.boolean(),
        templateUrl: z.string().nullable(),
      })
      .strict()
      .nullable(),
    deploy: z
      .object({
        branch: z.string().nullable(),
        installCommand: z.string().nullable(),
        buildCommand: z.string().nullable(),
        entryFile: z.string().nullable(),
        createWorkflow: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();

const scriptFields = {
  id: z.number().int(),
  name: z.string(),
  type: scriptType,
  lastModified: utcInstant.nullable(),
  defaultHostname: z.string().nullable(),
  systemHostname: z.string().nullable(),
  currentReleaseId: z.number().int().nullable(),
  pullZones: z.array(
    z
      .object({
        id: z.number().int(),
        name: z.string(),
        hostname: z.string(),
      })
      .strict(),
  ),
  integration: integration.nullable(),
  monthlyRequests: z.number(),
  monthlyCpuTimeMs: z.number(),
  monthlyCost: z.number(),
};

export const hostnameEntry = z
  .object({
    id: z.number().int(),
    hostname: z.string(),
    system: z.boolean(),
    managed: z.boolean(),
    ssl: z.boolean(),
    forceSSL: z.boolean(),
    certificateProvisionType: z.enum([
      "unknown",
      "http01",
      "dns01",
      "custom",
      "managed",
    ]),
    certificateKeyType: z.enum(["ecdsa", "rsa"]),
  })
  .strict();

export const listDocument = z.array(z.object(scriptFields).strict());

export const showDocument = z
  .object({
    ...scriptFields,
    variables: z.array(
      z
        .object({
          id: z.number().int(),
          name: z.string(),
          defaultValue: z.string().nullable(),
          required: z.boolean(),
        })
        .strict(),
    ),
    hostnames: z.array(hostnameEntry),
  })
  .strict();

export const domainsListDocument = z.array(hostnameEntry);

export const deploymentsListDocument = z.array(
  z
    .object({
      id: z.number().int(),
      uuid: z.string().nullable(),
      status: z.enum(["live", "archived"]),
      author: z.string().nullable(),
      authorEmail: z.string().nullable(),
      note: z.string().nullable(),
      commitSha: z.string().nullable(),
      releasedAt: utcInstant.nullable(),
      publishedAt: utcInstant.nullable(),
    })
    .strict(),
);

export const statsDocument = z
  .object({
    from: utcInstant.nullable(),
    to: utcInstant.nullable(),
    hourly: z.boolean(),
    totalRequests: z.number(),
    totalCpuTimeMs: z.number(),
    averageCpuTimeMs: z.number(),
    totalMonthlyCost: z.number(),
    buckets: z.array(
      z
        .object({
          // The key as the API sends it, not re-rendered.
          time: z.string(),
          requests: z.number().nullable(),
          averageCpuTimeMs: z.number().nullable(),
          totalCpuTimeMs: z.number().nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export const createDocument = z
  .object({
    id: z.number().int(),
    name: z.string(),
    type: creatableType,
    hostname: z.string().nullable(),
    linked: z.boolean(),
    customDomain: z
      .object({ hostname: z.string(), cnameTarget: z.string().nullable() })
      .strict()
      .nullable(),
    // Present only when the custom domain could not be added, as today.
    customDomainError: z.string().optional(),
  })
  .strict();

export const initDocument = z
  .object({
    directory: z.string(),
    type: creatableType,
    template: z.string(),
    githubActions: z.boolean(),
    dependenciesInstalled: z.boolean(),
    // Present only when the script was created, as today.
    script: z
      .object({
        id: z.number().int(),
        name: z.string(),
        hostname: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** `docs`: the page it opens. It printed no document before it moved, so it has no target. */
const docsDocument = z.object({ url: z.string().url() }).strict();

export const DOCUMENTS = {
  list: listDocument,
  show: showDocument,
  stats: statsDocument,
  "deployments list": deploymentsListDocument,
  "domains list": domainsListDocument,
  create: createDocument,
  init: initDocument,
  docs: docsDocument,
} as const;

export type DocumentName = keyof typeof DOCUMENTS;
