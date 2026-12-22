/**
 * Edge Scripting: scripts, their code, variables, secrets, releases and
 * logs, and the Edge Script business object.
 *
 * Owner: the Edge Scripting team (see .github/CODEOWNERS).
 * Spec: specs/compute.json.
 */
import { domainField, domainSteps, hostname } from "./sites.ts";
import type { FieldOverlay, ObjectOverlay, ProductOverlay } from "./types.ts";

/** The fields `create` and `update` share: what a script runs and is configured with. */
const kind = (initial?: "standalone"): FieldOverlay => ({
  key: "type",
  type: "choice",
  values: ["standalone", "middleware", "dns"],
  ...(initial ? { default: initial } : {}),
  description:
    "standalone answers requests; middleware runs in front of an origin; dns answers DNS queries for the records that name it",
});

/** A DNS script answers DNS queries: it has no pull zone, so no address or domain of its own. */
const DNS_NO_PULL_ZONE = {
  when: [
    { field: "type", equals: "dns" },
    { field: "pullZone", equals: true },
  ],
  message: "A DNS script answers DNS queries, not HTTP, so it takes no pull zone: drop --pull-zone",
};
const code: FieldOverlay = {
  key: "code",
  type: "string",
  local: "file",
  description: "The script's code, from a file. Publishes a release",
};
const variables: FieldOverlay = {
  key: "variables",
  type: "map",
  description: "Variables by name, set to these values",
};
const secrets: FieldOverlay = {
  key: "secrets",
  type: "map",
  description: "Secrets by name, set to these values. They can't be read back",
};

/**
 * Static files served beside the script, as the released CLI's
 * `scripts.assets`: synced into a storage zone that the script's pull zone
 * serves, with the script run for what no file answers and for every POST.
 * The storage zone, its marker and the edge rules are the released CLI's
 * (domain/src/scripts/assets), so either CLI deploys a project the other set up.
 */
const assets: FieldOverlay = {
  key: "assets",
  type: "string",
  local: "directory",
  description:
    "A directory of static files to serve beside the script: synced into a storage zone its pull zone serves, with the script answering what no file does, and every POST. Names starting with a dot stay behind, but for .well-known",
};
const assetsBinding: FieldOverlay = {
  key: "assetsBinding",
  type: "string",
  description:
    "The storage zone the assets go in, by name: made in DE if it's missing. Default: sz-<8 hex of the account>-<script name>, as the released CLI names it",
};
/** `scripts deploy`'s binding: bunny.jsonc's first. */
const deployBinding: FieldOverlay = {
  ...assetsBinding,
  description:
    "The storage zone the assets go in, by name: made in DE if it's missing. Default: assets.binding in bunny.jsonc, else sz-<8 hex of the account>-<script name>, as the released CLI names it",
};

const SCRIPTS = {
  name: "scripts",
  description: "Manage Edge Scripts",
  docs: "https://bunny.net/docs/scripting",
  dashboard: "/scripts",
};

/** The id the script's sub-objects take: `--script` once a positional comes first. */
const scriptId = { name: "script", schema: "ScriptId", choices: { handler: "scripts.choices" } } as const;

/** A variable or secret's name, as `apps env` takes one; upper-cased before it's sent, as the released CLI did, unless the script holds it in another case. */
const variableName: FieldOverlay = {
  key: "name",
  type: "string",
  required: true,
  positional: true,
  description: "The variable's name (upper-cased, unless the script has it in another case)",
  pattern: { regex: "[A-Za-z_][A-Za-z0-9_]*", message: "letters, digits and _, not starting with a digit" },
};

/** The env file `scripts env` reads and writes: the project's own, in the working directory. */
const envFile: FieldOverlay = {
  key: "file",
  type: "string",
  default: ".env",
  description: "The env file, in this directory",
};

/**
 * An Edge Script's variables and secrets, to and from the project's `.env`,
 * as the released CLI's `scripts env pull` and `push`. Its own object so the
 * commands read `scripts env pull`; it takes the script's id and links
 * through the script's own bunny.jsonc section.
 */
const env: ObjectOverlay = {
  path: ["scripts", "env"],
  singular: "Edge Script",
  description: "An Edge Script's variables and secrets, one at a time or to and from the project's .env",
  id: scriptId,
  section: "scripts",
  actions: [
    {
      name: "list",
      summary: "List an Edge Script's variables with their values, and its secrets' names",
      target: "one",
      readOnly: true,
      handler: "scripts.env.list",
      output: "ScriptEnv",
    },
    {
      name: "set",
      summary: "Set one of an Edge Script's variables, or a secret with --secret",
      target: "one",
      readOnly: false,
      fields: [
        variableName,
        { key: "value", type: "string", required: true, positional: true, description: "Its value" },
        {
          key: "secret",
          type: "boolean",
          default: false,
          description: "Store it as a secret: encrypted, and never readable again",
        },
      ],
      handler: "scripts.env.set",
      output: "ScriptEnv",
    },
    {
      name: "remove",
      summary: "Remove one of an Edge Script's variables or secrets",
      target: "one",
      readOnly: false,
      destructive: true,
      fields: [
        variableName,
        {
          key: "secret",
          type: "boolean",
          default: false,
          description: "Remove the secret, when a variable has the same name",
        },
      ],
      handler: "scripts.env.remove",
      output: "ScriptEnv",
    },
    {
      name: "pull",
      summary: "Write an Edge Script's variables into the project's .env (secrets can't be read back)",
      target: "one",
      // It changes nothing on the account, but it writes a file here, so it plans with --dry-run.
      readOnly: false,
      fields: [envFile],
      needs: ["workspace"],
      handler: "scripts.env.pull",
      output: "EnvPull",
    },
    {
      name: "push",
      summary: "Set an Edge Script's variables and secrets from the project's .env",
      target: "one",
      readOnly: false,
      fields: [
        envFile,
        { key: "only", type: "list", description: "Push only these names. Default: every variable in the file" },
        {
          key: "secrets",
          type: "list",
          description:
            "Names to store as secrets (encrypted, never readable again). Default: names that look like credentials (TOKEN, SECRET, PASSWORD, _KEY...)",
        },
        { key: "plain", type: "list", description: "Names to store as plain variables, whatever they look like" },
      ],
      needs: ["workspace"],
      handler: "scripts.env.push",
      output: "EnvPush",
    },
  ],
};

/**
 * An Edge Script's custom domains, on its own pull zone: the same steps as
 * `sites domains add` (`connectDomain` in domain/src/pullzones), which
 * `scripts init` takes too when asked for a domain.
 */
const domains: ObjectOverlay = {
  path: ["scripts", "domains"],
  singular: "Edge Script",
  description: "An Edge Script's custom domains, with free certificates",
  id: scriptId,
  section: "scripts",
  actions: [
    {
      name: "list",
      summary: "List the hostnames an Edge Script answers on, with which have a certificate",
      target: "one",
      readOnly: true,
      handler: "scripts.domains.list",
      output: "ScriptDomains",
    },
    {
      name: "add",
      summary: "Add a custom domain to an Edge Script, wait for its DNS, then get it a free certificate",
      target: "one",
      readOnly: false,
      fields: [domainField("The domain, e.g. api.example.com", "Domain, e.g. api.example.com"), ...domainSteps],
      needs: ["probe"],
      handler: "scripts.domains.add",
      output: "ScriptDomainChange",
    },
    {
      name: "remove",
      summary: "Remove a custom domain from an Edge Script",
      target: "one",
      readOnly: false,
      destructive: true,
      fields: [domainField("The domain to remove")],
      handler: "scripts.domains.remove",
      output: "ScriptDomainChange",
    },
  ],
};

export const overlay: ProductOverlay = {
  dashboard: { ScriptId: "/scripts/{id}" },

  groups: {
    "Edge Script": SCRIPTS,
    Code: SCRIPTS,
    Variable: SCRIPTS,
    Secret: SCRIPTS,
    Release: SCRIPTS,
    Logs: SCRIPTS,
  },

  commands: {
    ListEdgeScriptsEndpoint_ListEdgeScriptsByAccount: "scripts list",
    GetEdgeScriptByIdEndpoint_GetEdgeScriptById: "scripts get",
    CreateEdgeScriptEndpoint_AddScript: "scripts create",
    UpdateEdgeScriptEndpoint_Update: "scripts update",
    DeleteEdgeScriptEndpoint_Delete: "scripts delete",
    GetEdgeScriptCodeEndpoint_GetCode: "scripts code get",
    UploadEdgeScriptCodeEndpoint_SetCode: "scripts code set",
    UpsertEdgeScriptVariableEndpoint_UpsertEdgeScriptVariable: "scripts variables set",
    AddEdgeScriptVariableEndpoint_AddEdgeScriptVariable: "scripts variables add",
    GetEdgeScriptVariableEndpoint_GetVariable: "scripts variables get",
    UpdateEdgeScriptVariableEndpoint_UpdateVariable: "scripts variables update",
    DeleteEdgeScriptVariableEndpoint_DeleteVariable: "scripts variables delete",
    ListEdgeScriptSecretsEndpoint_ListEdgeScriptSecrets: "scripts secrets list",
    UpsertEdgeScriptSecretEndpoint_UpsertEdgeScriptSecret: "scripts secrets set",
    AddEdgeScriptSecretEndpoint_AddEdgeScriptSecret: "scripts secrets add",
    UpdateEdgeScriptSecretEndpoint_UpdateEdgeScriptSecret: "scripts secrets update",
    DeleteEdgeScriptSecretEndpoint_DeleteSecret: "scripts secrets delete",
    PublishEdgeScriptReleaseEndpoint_Publish: "scripts publish",
    PublishEdgeScriptReleaseEndpoint_Publish2: "scripts releases publish",
    GetEdgeScriptReleaseEndpoint_GetReleases: "scripts releases list",
    GetEdgeScriptActiveReleaseEndpoint_GetCurrentlyActiveReleaseEndpoint: "scripts releases active",
    EdgeScriptStatisticsEndpoint_GetEdgeScriptStatisticsEndpoint: "scripts stats",
    RotateEdgeScriptDeploymentKeyEndpoint_RotateEdgeScriptDeploymentKey: "scripts rotate-deployment-key",
    DisconnectEdgeScriptIntegrationEndpoint_Disconnect: "scripts disconnect-github",
    EdgeScriptLogs_List: "scripts logs",
    EdgeScriptLogs_ListByDate: "scripts logs-by-date",
  },

  // Deploys that used the old key (CI, GitHub) stop working.
  destructive: ["scripts.rotate-deployment-key"],

  // A secret's value, sent when setting one: the API never shows it again, and neither do traces or dry runs.
  secretFields: ["Secret"],

  // A script's source: not a credential, but nothing anyone wants in a pasted log.
  withheldFields: ["Code"],

  idLookups: { ScriptId: { from: "scripts.list", name: "Name", noun: "Edge Script" } },

  flags: { "scripts.logs": { type: "format" }, "scripts.logs-by-date": { type: "format" } },

  objects: [
    {
      path: ["scripts"],
      singular: "Edge Script",
      description: "Edge Scripts: the script, where it answers, its config and what's live",
      // The listing is paged, so reading every page is the handler's job.
      id: { name: "id", schema: "ScriptId", choices: { handler: "scripts.choices" } },
      actions: [
        {
          name: "status",
          summary: "Show one Edge Script: where it answers, its config and what's live",
          target: "one",
          readOnly: true,
          handler: "scripts.status",
          output: "Script",
        },
        // Deploy-only: the generated `scripts create` and `scripts update` keep the commands and tools.
        {
          name: "create",
          summary: "Create an Edge Script with its code, variables and secrets, and publish it",
          target: "none",
          readOnly: false,
          fields: [
            { key: "name", type: "string", required: true, description: "Script name" },
            kind("standalone"),
            {
              key: "pullZone",
              type: "boolean",
              description:
                "Give the script a pull zone of its own, and so an address. Default: yes, but never for a dns script",
            },
            code,
            variables,
            secrets,
            assets,
            assetsBinding,
          ],
          rules: [
            DNS_NO_PULL_ZONE,
            {
              when: [
                { field: "assets", set: true },
                { field: "pullZone", equals: false },
              ],
              message: "Assets are served by the script's pull zone: drop pullZone: false, or the assets",
            },
            {
              when: [
                { field: "assets", set: true },
                { field: "type", equals: "dns" },
              ],
              message: "A DNS script answers DNS queries, so it has no assets to serve",
            },
          ],
          handler: "scripts.create",
          output: "DeployedScript",
        },
        {
          name: "update",
          summary: "Change an Edge Script's type, code, variables or secrets, publishing new code",
          target: "one",
          readOnly: false,
          fields: [kind(), code, variables, secrets, assets, assetsBinding],
          handler: "scripts.update",
          output: "DeployedScript",
        },
        {
          name: "deploy",
          summary: "Upload an Edge Script's code and publish it as the live release",
          target: "one",
          readOnly: false,
          fields: [
            {
              key: "code",
              flag: "file",
              type: "string",
              required: true,
              positional: true,
              local: "file",
              description:
                "The built file to upload, e.g. dist/index.js. Default: the entry bunny.jsonc gives the linked script",
            },
            {
              key: "publish",
              type: "boolean",
              default: true,
              description: "Publish it as the live release; --no-publish only uploads it",
            },
            { key: "note", type: "string", description: "A note on the release" },
            {
              ...assets,
              description: `${assets.description}. Default: assets.directory of the entry bunny.jsonc gives the linked script. Synced before the code is published; --no-publish skips them`,
            },
            deployBinding,
            {
              key: "force",
              type: "boolean",
              default: false,
              description:
                "With assets: go ahead with what a deploy otherwise stops to ask about (making the storage zone, syncing into a zone not marked for this script, removing every stored file, pointing the pull zone at the zone, taking a rule over from another script)",
            },
          ],
          // No build: like the released CLI, it takes the file as built.
          handler: "scripts.deploy",
          output: "CodeDeploy",
        },
        {
          name: "init",
          summary: "Start an Edge Script project from a template, and create the script if you like",
          target: "none",
          readOnly: false,
          fields: [
            {
              key: "name",
              type: "string",
              required: true,
              positional: true,
              pattern: {
                regex: "[A-Za-z0-9][A-Za-z0-9._-]*",
                message: "a new directory's name here: letters, digits, '.', '-' and '_'",
              },
              description: "The project's directory, made here; the script takes its name",
              ask: { message: "Project directory name" },
            },
            {
              ...kind("standalone"),
              ask: {
                message: "Script type",
                when: [{ field: "repo", set: false }],
                choices: {
                  fixed: [
                    { title: "Standalone: handles requests itself", value: "standalone" },
                    { title: "Middleware: runs before and after an origin", value: "middleware" },
                    { title: "DNS: answers DNS queries for a zone's Script records", value: "dns" },
                  ],
                },
              },
            },
            {
              key: "template",
              type: "string",
              description:
                "A starter by name, for the type (Empty, Return JSON, Simple Middleware; for dns: Geo routing, Closest server, Weighted round robin, Failover, Pull zone). Default: Empty",
              ask: {
                message: "Template",
                when: [{ field: "repo", set: false }],
                choices: { handler: "scripts.templates", uses: ["type"] },
              },
            },
            {
              key: "repo",
              type: "string",
              description: "Your own template instead: a git URL, or GitHub's owner/repo",
            },
            {
              key: "githubActions",
              type: "boolean",
              default: false,
              description:
                "Keep the template's GitHub Actions workflow, for deploys from CI (it starts a git repository)",
              // A DNS starter has no workflow to keep.
              ask: {
                message: "Deploy from GitHub Actions?",
                when: [{ field: "type", notEquals: "dns" }],
                initial: false,
              },
            },
            {
              key: "install",
              type: "boolean",
              description:
                "Install dependencies with the package manager the template's lockfile names, else the first on your PATH. Default: yes, but not for --repo, whose install scripts you haven't read",
              ask: { message: "Install dependencies?", initial: true },
            },
            {
              key: "git",
              type: "boolean",
              default: true,
              description: "Start a git repository in it (--no-git to skip)",
              ask: {
                message: "Start a git repository?",
                when: [{ field: "githubActions", notEquals: true }],
                initial: true,
              },
            },
            {
              key: "create",
              type: "boolean",
              default: false,
              description:
                "Create the script on bunny.net (with a pull zone, but for a dns script) and link the project to it",
              ask: { message: "Create the script on bunny.net?", initial: true },
            },
            {
              key: "domain",
              type: "string",
              pattern: hostname,
              description:
                "With --create: a custom domain for it, set up as `scripts domains add` does (DNS waited for, a free certificate)",
              ask: {
                message: "Custom domain (leave blank to skip)",
                when: [
                  { field: "create", equals: true },
                  { field: "type", notEquals: "dns" },
                ],
              },
            },
          ],
          rules: [
            {
              when: [
                { field: "template", set: true },
                { field: "repo", set: true },
              ],
              message: "Give --template or --repo, not both",
            },
            {
              when: [
                { field: "domain", set: true },
                { field: "create", notEquals: true },
              ],
              message: "--domain goes on the script --create makes: add --create",
            },
            {
              when: [
                { field: "domain", set: true },
                { field: "type", equals: "dns" },
              ],
              message:
                "A DNS script has no domain of its own: point a record at it with `bunny dns records add <zone> --type Script --script-id <id>`",
            },
            {
              when: [
                { field: "githubActions", equals: true },
                { field: "type", equals: "dns" },
                { field: "repo", set: false },
              ],
              message: "The DNS starters have no GitHub Actions workflow to keep: drop --github-actions",
            },
          ],
          handler: "scripts.init",
          output: "ScriptProject",
          link: true,
          linkIn: "directory",
          needs: ["process", "git", "workspace", "probe"],
        },
      ],
      deploy: {
        section: "scripts",
        order: 3,
        // The script with its code and secrets' names: what deploy compares, more than status reads.
        read: "scripts.deployed",
        document: "DeployedScript",
        create: "create",
        update: "update",
        name: "name",
        fields: [
          { key: "type", input: "type", at: "kind" },
          { key: "pullZone", input: "pullZone", at: "pullZone" },
          // bunny.jsonc names the file; its contents are the code.
          { key: "entry", input: "code", at: "code" },
          { key: "vars", input: "variables", at: "variables", entries: { key: "name", value: "value" }, late: true },
          { key: "secrets", input: "secrets", at: "secrets", secret: true, late: true },
          // Synced on every deploy; the binding goes with the directory.
          { key: "assets.directory", input: "assets", at: "assets.directory" },
          { key: "assets.binding", input: "assetsBinding", at: "assets.binding" },
        ],
        outputs: { id: "id", name: "name", url: "url" },
      },
    },
    env,
    domains,
  ],
};
