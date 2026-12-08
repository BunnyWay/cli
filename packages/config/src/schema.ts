import { z } from "zod";

export const CURRENT_VERSION = "2026-05-11";

/** The versions of `bunny.jsonc` this CLI can read a `scripts` section under. */
export const KNOWN_VERSIONS: ReadonlyArray<string> = [CURRENT_VERSION];

const VersionSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}$/,
    "version must be an ISO date string (YYYY-MM-DD)",
  );

export const ProbeConfigSchema = z.object({
  type: z.enum(["http", "tcp", "grpc"]),
  path: z.string().optional(),
  port: z.number().optional(),
  initialDelaySeconds: z.number().optional(),
  periodSeconds: z.number().optional(),
  timeoutSeconds: z.number().optional(),
  failureThreshold: z.number().optional(),
  successThreshold: z.number().optional(),
});

export const EndpointConfigSchema = z.object({
  type: z.enum(["cdn", "anycast"]),
  name: z.string().optional(),
  ssl: z.boolean().optional(),
  ports: z
    .array(z.object({ public: z.number().optional(), container: z.number() }))
    .optional(),
});

export const VolumeConfigSchema = z.object({
  name: z.string(),
  mount: z.string(),
  size: z.number(),
});

export const ContainerConfigSchema = z.object({
  image: z.string().optional(),
  dockerfile: z.string().optional(),
  context: z.string().optional(),
  command: z.array(z.string()).optional(),
  registry: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  probes: z
    .object({
      readiness: ProbeConfigSchema.optional(),
      liveness: ProbeConfigSchema.optional(),
      startup: ProbeConfigSchema.optional(),
    })
    .optional(),
  endpoints: z.array(EndpointConfigSchema).optional(),
  volumes: z.array(VolumeConfigSchema).optional(),
});

/**
 * Regions can be specified two ways:
 *
 *   "regions": ["sfo", "lhr"]
 *
 *   or, for the rare case where you need to distinguish "regions bunny.net
 *   is allowed to use" from "regions bunny.net must always have running":
 *
 *   "regions": { "allowed": ["sfo", "lhr", "nyc"], "required": ["sfo"] }
 *
 * Both forms accept the same downstream conversion via `normalizeRegions`.
 */
export const RegionsConfigSchema = z.union([
  z.array(z.string()),
  z.object({
    allowed: z.array(z.string()).optional(),
    required: z.array(z.string()).optional(),
  }),
]);

// Static-site config (`bunny sites`), all optional: `name` links the directory to a site, `dir` is the deploy root, `build` is the command `sites deploy --build` runs, `spa` serves index.html for client-side routes (default: detected from the framework), `keep` is how many of the newest deploys survive each deploy's prune, live and previous always included (0 keeps just those two, "all" never prunes).
export const SiteConfigSchema = z.object({
  name: z.string().optional(),
  dir: z.string().optional(),
  build: z.string().optional(),
  spa: z.boolean().optional(),
  keep: z.union([z.number().int().min(0), z.literal("all")]).optional(),
});

// The `app` block: Magic Containers deploy intent.
export const AppConfigSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  scaling: z.object({ min: z.number(), max: z.number() }).optional(),
  regions: RegionsConfigSchema.optional(),
  containers: z.record(z.string(), ContainerConfigSchema),
});

const DateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// The runtime a script is written for. One kind today; nothing is sent to the API for it yet.
export const ScriptsEngineSchema = z.strictObject({
  kind: z.literal("bunny-deno"),
  compatibilityDate: DateSchema.optional(),
});

// One pull zone of the `scripts` block: its id, a name, or both. With an id, the zone is the one the id names and the name is a label; with a name alone, the zone is one to create under that name. An entry with neither names nothing and is refused.
export const ScriptsPullZoneSchema = z
  .strictObject({
    id: z.number().int().positive().optional(),
    name: z.string().min(1).optional(),
  })
  .refine((entry) => entry.id !== undefined || entry.name !== undefined);

// The rule a list of pull zones broke, carried in a custom issue's `params` so that whoever words the issue never reads a sentence of Zod's.
export type ScriptsPullZonesRule = "id-twice" | "name-twice";

// The pull zones of the `scripts` block, in the file's order. No id is listed twice; among the entries with no id, which are zones to create, no name is listed twice. The issue is placed at the later of the two.
export const ScriptsPullZonesSchema = z
  .array(ScriptsPullZoneSchema)
  .superRefine((entries, context) => {
    const ids = new Set<number>();
    const names = new Set<string>();
    const refuse = (
      index: number,
      key: "id" | "name",
      rule: ScriptsPullZonesRule,
    ) =>
      context.addIssue({
        code: "custom",
        path: [index, key],
        params: { rule },
      });
    entries.forEach((entry, index) => {
      if (entry.id !== undefined) {
        if (ids.has(entry.id)) refuse(index, "id", "id-twice");
        ids.add(entry.id);
      } else if (entry.name !== undefined) {
        if (names.has(entry.name)) refuse(index, "name", "name-twice");
        names.add(entry.name);
      }
    });
  });

// The static assets of the `scripts` block, strict: `directory` is what is uploaded, `binding` the storage zone's name, `uploadMode` how the zone is brought to the directory (one way today).
export const ScriptsAssetsSchema = z.strictObject({
  directory: z.string().min(1),
  binding: z.string().min(1).optional(),
  uploadMode: z.literal("in-sync").optional(),
});

// The `scripts` block (`bunny scripts`), strict: `id` is the Edge Script `deploy` deploys to, `main` the built file it uploads. `name` and `type` are what a script is created with when the block has no `id` (`deploy --force`, and `create` where no flag gives them); `create` writes both with the script it makes, and leaves the ones the block has. Beside an `id` they are checked and not used. `pullZones` lists the pull zones of the script and `assets` the directory served beside it. A key lands with the command that acts on it, so an unknown key is refused.
export const ScriptsConfigSchema = z.strictObject({
  id: z.number().int().positive().optional(),
  name: z.string().min(1).optional(),
  type: z.enum(["standalone", "middleware"]).optional(),
  main: z.string().min(1).optional(),
  engine: ScriptsEngineSchema.optional(),
  pullZones: ScriptsPullZonesSchema.optional(),
  assets: ScriptsAssetsSchema.optional(),
});

// The whole `bunny.jsonc` file; every resource block is optional so app-only, sites-only, and combined files all validate. `scripts` is carried and never judged here: the apps and sites commands keep the section when they save and cannot fail on it. `decodeScriptsConfig` applies the strict schema.
export const BunnyConfigSchema = z.object({
  $schema: z.string().optional(),
  version: VersionSchema,
  app: AppConfigSchema.optional(),
  sites: SiteConfigSchema.optional(),
  scripts: z.unknown().optional(),
});

// The file as an editor should see it: the root, with the strict `scripts` block. The JSON Schema is generated from this one.
export const BunnyConfigDocumentSchema = BunnyConfigSchema.extend({
  scripts: ScriptsConfigSchema.optional(),
});

// `BunnyConfigSchema` narrowed to require the `app` block; used by the apps commands and API conversion.
export const BunnyAppConfigSchema = BunnyConfigSchema.extend({
  app: AppConfigSchema,
});

export type BunnyConfig = z.infer<typeof BunnyConfigSchema>;
export type AppConfig = z.infer<typeof AppConfigSchema>;
export type BunnyAppConfig = z.infer<typeof BunnyAppConfigSchema>;
export type SiteConfig = z.infer<typeof SiteConfigSchema>;
export type ScriptsConfig = z.infer<typeof ScriptsConfigSchema>;
export type ContainerConfig = z.infer<typeof ContainerConfigSchema>;
export type EndpointConfig = z.infer<typeof EndpointConfigSchema>;
export type VolumeConfig = z.infer<typeof VolumeConfigSchema>;
export type ProbeConfig = z.infer<typeof ProbeConfigSchema>;
export type RegionsConfig = z.infer<typeof RegionsConfigSchema>;

/**
 * Normalize either regions shape into `{ allowed, required }` for the API.
 *
 * - Array form → both `allowed` and `required` are the same list (the user's
 *   intent is "deploy to these regions, and they are required").
 * - Object form → passed through, with empty arrays as defaults.
 */
export function normalizeRegions(regions: RegionsConfig | undefined): {
  allowed: string[];
  required: string[];
} {
  if (!regions) return { allowed: [], required: [] };
  const upper = (ids: string[] = []) => ids.map((id) => id.toUpperCase());

  if (Array.isArray(regions)) {
    return { allowed: upper(regions), required: upper(regions) };
  }
  return { allowed: upper(regions.allowed), required: upper(regions.required) };
}
