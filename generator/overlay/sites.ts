/**
 * Sites: the static site business object, which composes Edge Storage (a
 * zone holding every deploy) and the CDN (a pull zone serving the live one).
 * It has no spec of its own: its handlers call the storage and pull zone
 * commands.
 *
 * Owner: the CLI team, with the Storage and CDN teams (see .github/CODEOWNERS).
 * Specs: none directly; built on specs/core.json (Storage Zone, Pull Zone).
 */
import { FALKENSTEIN, SSD_REGION, tierField } from "./storage.ts";
import type { FieldOverlay, ObjectOverlay, ProductOverlay } from "./types.ts";

/** Site names become zone names, `sites-<name>-<suffix>`; 3 to 47 characters keeps those inside the API's limit. */
const siteName = {
  regex: "[a-z0-9][a-z0-9-]{1,45}[a-z0-9]",
  message: "Use 3-47 lowercase letters, digits and dashes, not starting or ending with a dash",
};

/** A deploy id becomes a storage path and the edge rule's origin path, so its alphabet is a boundary. */
const deployId = {
  regex: "(?!.*\\.\\.)[A-Za-z0-9][A-Za-z0-9._-]{2,62}[A-Za-z0-9]",
  message: "4-64 letters, digits, '-', '_' or '.', starting and ending with a letter or digit, never '..'",
};

/** A custom domain, or a wildcard one: `www.example.com`, `*.example.com`. */
export const hostname = {
  regex: "(\\*\\.)?([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63}\\.?",
  message: "a hostname such as www.example.com",
};

/** The custom domain `domains add` and `remove` take, first on the command line. Shared with scripts. */
export const domainField = (description: string, ask?: string): FieldOverlay => ({
  key: "hostname",
  type: "string",
  required: true,
  positional: true,
  pattern: hostname,
  description,
  ...(ask ? { ask: { message: ask } } : {}),
});

/**
 * How far `domains add` takes a domain: the pull zone's own steps (`connectDomain` in
 * domain/src/pullzones), the same for sites and scripts.
 */
export const domainSteps: ReadonlyArray<FieldOverlay> = [
  {
    key: "ssl",
    type: "boolean",
    default: true,
    description: "Get it a free certificate once its DNS points here (--no-ssl to skip). Default: yes",
  },
  {
    key: "wait",
    type: "boolean",
    default: true,
    description:
      "Wait (up to 10 minutes) for its DNS, then for the certificate. --no-wait adds it and says what's left. Default: yes",
  },
  {
    key: "forceSsl",
    type: "boolean",
    default: true,
    description: "Redirect HTTP to HTTPS once it has a certificate. Default: yes",
  },
];

/**
 * The frameworks `sites build` and `sites ci init` know, by id: the released CLI's presets. What each
 * builds with and where it writes is the site's model (`FRAMEWORKS` in domain/src/sites/model/builds.ts),
 * keyed by these, so one added here doesn't compile until it says how it builds.
 */
const FRAMEWORKS = [
  "analog",
  "angular",
  "astro",
  "brunch",
  "docusaurus",
  "elderjs",
  "eleventy",
  "ember",
  "gatsby",
  "gridsome",
  "hexo",
  "next",
  "nuxt",
  "preact",
  "qwik",
  "react",
  "react-router",
  "solidstart",
  "sveltekit",
  "vite",
  "vitepress",
  "vue",
  "jekyll",
  "hugo",
  "mkdocs",
  "pelican",
  "sphinx",
  "zola",
  "blazor",
  "static",
];

const framework: FieldOverlay = {
  key: "framework",
  type: "choice",
  values: FRAMEWORKS,
  description: "The framework, if detection gets it wrong. Default: detected from package.json and the files here",
};

/** Every part of a site takes its id the same way: the site's storage zone, picked from the sites, or linked. */
const siteId = { name: "site", schema: "StorageZoneId", choices: { handler: "sites.choices" } } as const;

/**
 * A static site, the way the real CLI's `bunny sites` builds one: a storage
 * zone holds every deploy under `deploys/<id>/` and the site's state at
 * `_bunny/site.json`; a pull zone serves it, with edge rules that route
 * requests to the live deploy and block the rest. Its id is the storage
 * zone's. A project links to one through bunny.jsonc's `sites` section.
 */
const sites: ObjectOverlay = {
  path: ["sites"],
  singular: "site",
  description: "Static sites: a storage zone holding every deploy, and a pull zone serving the live one",
  // A site is a storage zone whose state file names its pull zone: finding them reads each zone's files.
  id: siteId,
  section: "sites",
  actions: [
    {
      name: "create",
      summary: "Create a site: a storage zone, the pull zone serving it, its edge rules and state",
      target: "none",
      readOnly: false,
      fields: [
        {
          key: "name",
          type: "string",
          required: true,
          positional: true,
          pattern: siteName,
          description: "Site name; the zones become sites-<name>-<suffix>",
          ask: { message: "Site name" },
        },
        // The storage zone's own tier question.
        tierField,
        {
          key: "region",
          type: "string",
          default: FALKENSTEIN,
          description: `Main storage region code, e.g. NY. Default: ${FALKENSTEIN}`,
          // The storage zone's own question: regions a main zone of the tier picked can live in.
          ask: { message: "Main region", choices: { handler: "storage.main-regions", uses: ["tier"] } },
        },
        {
          key: "domain",
          type: "string",
          description: "A custom domain to add to the site's pull zone",
          ask: { message: "Custom domain, e.g. www.example.com (Enter to skip)" },
        },
      ],
      // The storage zone's invariant, checked on the site's answers before anything is sent.
      rules: [{ invariant: SSD_REGION }],
      handler: "sites.create",
      output: "Site",
      link: true,
    },
    {
      name: "status",
      summary: "Show a site: where it answers, its zones, and which deploy is live",
      target: "one",
      readOnly: true,
      handler: "sites.status",
      output: "Site",
    },
    {
      name: "list",
      summary: "List your sites",
      target: "none",
      readOnly: true,
      handler: "sites.list",
      output: "Sites",
    },
    {
      name: "deploy",
      summary: "Upload a directory as a new deploy and make it live",
      target: "one",
      readOnly: false,
      fields: [
        {
          key: "dir",
          type: "string",
          required: true,
          positional: true,
          local: "directory",
          fromLink: "dir",
          description:
            "The directory to upload, e.g. dist (dotfiles and node_modules stay behind, .well-known goes). Default: the linked site's dir in bunny.jsonc",
        },
        {
          key: "spa",
          type: "boolean",
          fromLink: "spa",
          description:
            "Answer paths with no file with index.html (client-side routing). Default: the linked site's spa in bunny.jsonc, else detected",
        },
        {
          key: "deployId",
          type: "string",
          pattern: deployId,
          description:
            "Name the deploy yourself. Default: the commit's short sha in a clean git repository, else a hash of what's uploaded",
        },
        {
          key: "wait",
          type: "boolean",
          default: true,
          description: "Wait until the edge serves the new deploy (up to 20 seconds), then purge again. Default: yes",
        },
        {
          key: "build",
          type: "boolean",
          default: false,
          description:
            "Build first, as `sites build` does (the detected framework's build, here), then upload the directory it wrote",
        },
        {
          key: "buildCommand",
          type: "string",
          fromLink: "build",
          description:
            "Build with this command instead (run by sh, here); implies --build. Default: the linked site's build in bunny.jsonc",
        },
      ],
      rules: [],
      // The deploy id reads git, the edge is probed until it serves the deploy, and a build runs here: CLI only.
      needs: ["process", "git", "probe", "workspace"],
      handler: "sites.deploy",
      output: "Deploy",
    },
    {
      name: "build",
      summary: "Build the site here: the detected framework's build command, or yours",
      target: "none",
      readOnly: false,
      fields: [
        {
          key: "command",
          type: "string",
          description:
            "The build command (run by sh). Default: the detected framework's, else package.json's build script",
        },
        framework,
      ],
      needs: ["process", "workspace"],
      handler: "sites.build",
      output: "SiteBuild",
    },
    {
      name: "delete",
      summary: "Delete a site: its pull zone, and its storage zone with every deploy",
      target: "one",
      readOnly: false,
      destructive: true,
      fields: [
        {
          key: "keepStorage",
          type: "boolean",
          default: false,
          description: "Keep the storage zone and its files; only the pull zone goes (and the zone stops being a site)",
        },
      ],
      handler: "sites.delete",
      output: "SiteDeleted",
      unlink: true,
    },
  ],
};

/** A site's deploys: list them, publish one (a rollback is publishing an earlier one), delete or prune them. */
const deployments: ObjectOverlay = {
  path: ["sites", "deployments"],
  singular: "site",
  description: "A site's deploys: list, publish (roll back), delete and prune",
  id: siteId,
  section: "sites",
  actions: [
    {
      name: "list",
      summary: "List a site's deploys, newest first, with the live one and the rollback target",
      target: "one",
      readOnly: true,
      handler: "sites.deployments.list",
      output: "SiteDeploys",
    },
    {
      name: "publish",
      summary: "Make one of a site's deploys live: a rollback is publishing an earlier one",
      target: "one",
      readOnly: false,
      // Production changes: it asks, as the released CLI does.
      destructive: true,
      fields: [
        {
          key: "deploy",
          type: "string",
          positional: true,
          pattern: deployId,
          description: "The deploy to publish (see `sites deployments list`)",
        },
        {
          key: "previous",
          type: "boolean",
          description: "Publish the deploy that was live before this one: an instant rollback",
        },
        {
          key: "wait",
          type: "boolean",
          default: true,
          description: "Wait until the edge serves it (up to 20 seconds), then purge again. Default: yes",
        },
      ],
      rules: [
        {
          when: [
            { field: "deploy", set: true },
            { field: "previous", equals: true },
          ],
          message: "Give a deploy or --previous, not both",
        },
        {
          when: [
            { field: "deploy", set: false },
            { field: "previous", notEquals: true },
          ],
          message: "Give the deploy to publish, or --previous to roll back",
        },
      ],
      needs: ["probe"],
      handler: "sites.deployments.publish",
      output: "Published",
    },
    {
      name: "delete",
      summary: "Delete one of a site's deploys: its files and its record",
      target: "one",
      readOnly: false,
      destructive: true,
      fields: [
        {
          key: "deploy",
          type: "string",
          required: true,
          positional: true,
          pattern: deployId,
          description: "The deploy to delete. The live one and the rollback target can't be",
        },
      ],
      handler: "sites.deployments.delete",
      output: "DeploysRemoved",
    },
    {
      name: "prune",
      summary: "Delete a site's old deploys, keeping the newest, the live one and the rollback target",
      target: "one",
      readOnly: false,
      destructive: true,
      fields: [
        {
          key: "keep",
          type: "integer",
          fromLink: "keep",
          description:
            "How many of the newest deploys to keep, besides the live one and the rollback target. Default: the linked site's keep in bunny.jsonc, else the site's own setting, else 0",
        },
      ],
      handler: "sites.deployments.prune",
      output: "DeploysRemoved",
    },
  ],
};

/** A site's custom domains: the hostnames on its pull zone, each with a free certificate. */
const domains: ObjectOverlay = {
  path: ["sites", "domains"],
  singular: "site",
  description: "A site's custom domains, with free certificates",
  id: siteId,
  section: "sites",
  actions: [
    {
      name: "list",
      summary: "List a site's hostnames, with which have a certificate and which is its production URL",
      target: "one",
      readOnly: true,
      handler: "sites.domains.list",
      output: "SiteDomains",
    },
    {
      name: "add",
      summary: "Add a custom domain to a site, wait for its DNS, then get it a free certificate",
      target: "one",
      readOnly: false,
      fields: [domainField("The domain, e.g. www.example.com", "Domain, e.g. www.example.com"), ...domainSteps],
      needs: ["probe"],
      handler: "sites.domains.add",
      output: "SiteDomainChange",
    },
    {
      name: "remove",
      summary: "Remove a custom domain from a site",
      target: "one",
      readOnly: false,
      destructive: true,
      fields: [domainField("The domain to remove")],
      handler: "sites.domains.remove",
      output: "SiteDomainChange",
    },
  ],
};

/** CI for a site: a GitHub Actions workflow that deploys it on every push. */
const ci: ObjectOverlay = {
  path: ["sites", "ci"],
  singular: "site",
  description: "Deploy a site from CI",
  id: siteId,
  section: "sites",
  actions: [
    {
      name: "init",
      summary: "Write a GitHub Actions workflow that builds and deploys a site on every push",
      target: "one",
      readOnly: false,
      fields: [
        framework,
        {
          key: "branch",
          type: "string",
          default: "main",
          description: "The branch whose pushes go live. Default: main",
        },
        {
          key: "dir",
          type: "string",
          description: "The directory the build writes, to deploy. Default: the framework's",
        },
        { key: "overwrite", type: "boolean", default: false, description: "Replace a workflow that's there already" },
      ],
      needs: ["workspace"],
      handler: "sites.ci.init",
      output: "SiteWorkflow",
    },
  ],
};

export const overlay: ProductOverlay = { objects: [sites, deployments, domains, ci] };
