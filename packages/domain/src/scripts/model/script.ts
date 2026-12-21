/**
 * An Edge Script: what a person means by "my script", modelled over the
 * resources the API spreads it across.
 *
 * | Business object | Resources                                               |
 * | --------------- | ------------------------------------------------------- |
 * | Script             | Edge Script (`scripts.get`)                             |
 * | its address     | the linked pull zone's hostnames (`pullzones.get`)      |
 * | its config      | the script's variables, and its secrets' names          |
 * | what's live     | the active release (`scripts.releases.active`)          |
 *
 * Field types come from the generated wire Schemas where the API has them;
 * the names and rules here are the business's. Nothing in this file talks
 * to the API or prints anything.
 */
import { Schema } from "effect";
import { PullZoneId, ReleaseId, ScriptId } from "../../kernel/ids.ts";
import { ScriptAssets } from "./assets.ts";

/**
 * A deploy's assets as bunny.jsonc gives them (`assets.directory`,
 * `assets.binding`), with what the sync did. A read leaves it out: only the
 * sync can tell what a directory changes.
 */
export const DeployedAssets = Schema.Struct({
  directory: Schema.String,
  binding: Schema.optionalKey(Schema.String),
  synced: Schema.optionalKey(ScriptAssets),
});
export type DeployedAssets = typeof DeployedAssets.Type;

/**
 * Standalone scripts answer requests; middleware runs in front of an origin;
 * a DNS script answers DNS queries for the records that name it (a zone's
 * Script record), with no pull zone or address of its own.
 */
export const ScriptKind = Schema.Literals(["standalone", "middleware", "dns"]);
export type ScriptKind = typeof ScriptKind.Type;

/** A hostname the script answers on. */
export const Domain = Schema.Struct({
  name: Schema.NonEmptyString,
  /** The bunny.net hostname every script gets (`my-script.b-cdn.net`), as opposed to one you added. */
  system: Schema.Boolean,
  /** Has a certificate, so it answers over HTTPS. */
  https: Schema.Boolean,
  forceSsl: Schema.Boolean,
});
export type Domain = typeof Domain.Type;

export const Variable = Schema.Struct({
  name: Schema.NonEmptyString,
  required: Schema.Boolean,
  /** Declared without a value is different from an empty one. */
  value: Schema.OptionFromNullOr(Schema.String),
});
export type Variable = typeof Variable.Type;

export const Release = Schema.Struct({
  id: ReleaseId,
  publishedAt: Schema.OptionFromNullOr(Schema.DateFromString),
  note: Schema.OptionFromNullOr(Schema.String),
});
export type Release = typeof Release.Type;

const unique = (names: ReadonlyArray<string>) => new Set(names.map((name) => name.toLowerCase())).size === names.length;

export const Script = Schema.Struct({
  id: ScriptId,
  name: Schema.NonEmptyString,
  kind: ScriptKind,
  /** The pull zone that serves the script. None until one is linked. */
  pullZone: Schema.OptionFromNullOr(PullZoneId),
  domains: Schema.Array(Domain),
  variables: Schema.Array(Variable),
  /** Names only: a secret's value can't be read back, so the model has none. */
  secrets: Schema.Array(Schema.NonEmptyString),
  /** What's serving traffic. None means the script was never published. */
  release: Schema.OptionFromNullOr(Release),
  updatedAt: Schema.OptionFromNullOr(Schema.DateFromString),
}).check(
  Schema.makeFilter((script) => {
    const issues: Array<Schema.FilterIssue> = [];
    if (script.domains.filter((domain) => domain.system).length > 1) {
      issues.push({ path: ["domains"], issue: "a script has at most one system hostname" });
    }
    if (script.domains.length > 0 && script.pullZone._tag === "None") {
      issues.push({ path: ["domains"], issue: "domains need a linked pull zone" });
    }
    if (!unique(script.domains.map((domain) => domain.name))) {
      issues.push({ path: ["domains"], issue: "a hostname is listed twice" });
    }
    if (!unique([...script.variables.map((variable) => variable.name), ...script.secrets])) {
      issues.push({ path: ["variables"], issue: "a variable or secret name is used twice" });
    }

    return issues;
  }),
);
export type Script = typeof Script.Type;

/** One script in a listing (the `status` picker): what the listing endpoint gives without a read per script. */
export const ScriptSummary = Schema.Struct({
  id: ScriptId,
  name: Schema.NonEmptyString,
  kind: ScriptKind,
  url: Schema.OptionFromNullOr(Schema.String),
  live: Schema.Boolean,
});
export type ScriptSummary = typeof ScriptSummary.Type;

// Behaviour: pure functions over the model.

/** Where the script answers. HTTPS only where there's a certificate; forcing SSL doesn't make one. */
export const addresses = (script: Script) =>
  script.domains.map((domain) => `${domain.https ? "https" : "http"}://${domain.name}`);

/** The address to give people: the first custom domain with a certificate, else the system hostname. */
export const primaryAddress = (script: Script) => {
  const custom = script.domains.find((domain) => !domain.system && domain.https);
  const chosen = custom ?? script.domains.find((domain) => domain.system);

  return chosen ? `${chosen.https ? "https" : "http"}://${chosen.name}` : undefined;
};

/** Required variables with no value: the script will fail on the first request that reads one. */
export const missingVariables = (script: Script) =>
  script.variables
    .filter((variable) => variable.required && variable.value._tag === "None")
    .map((variable) => variable.name);

/**
 * A script as deploy keeps it in step with bunny.jsonc: what it runs and how
 * it's configured. More than `Script` reads (the code), less than it shows
 * (no domains or release).
 */
export const DeployedScript = Schema.Struct({
  id: ScriptId,
  name: Schema.NonEmptyString,
  kind: ScriptKind,
  /** `https://` and the script's default hostname, once it has one. */
  url: Schema.optionalKey(Schema.String),
  /** Has a pull zone of its own (and so an address). */
  pullZone: Schema.Boolean,
  code: Schema.String,
  variables: Schema.Array(Schema.Struct({ name: Schema.NonEmptyString, value: Schema.NullOr(Schema.String) })),
  /** Names only: a secret's value can't be read back. */
  secrets: Schema.Array(Schema.NonEmptyString),
  /** Static files served beside it, once a deploy synced them. */
  assets: Schema.optionalKey(DeployedAssets),
}).check(
  Schema.makeFilter((script) =>
    unique([...script.variables.map((variable) => variable.name), ...script.secrets])
      ? undefined
      : "a variable or secret name is used twice",
  ),
);
export type DeployedScript = typeof DeployedScript.Type;

/** What `scripts deploy` did: the code it uploaded, and whether it's live. */
export const CodeDeploy = Schema.Struct({
  id: ScriptId,
  name: Schema.NonEmptyString,
  /** The size of the code uploaded, in bytes. */
  bytes: Schema.Int,
  /** Published as the live release, or only uploaded (`--no-publish`). */
  published: Schema.Boolean,
  /** Where it answers, once it has an address. */
  url: Schema.optionalKey(Schema.String),
  /** The static files synced and served beside it, with `--assets`. */
  assets: Schema.optionalKey(ScriptAssets),
});
export type CodeDeploy = typeof CodeDeploy.Type;

/** What `scripts env pull` wrote: names only, never the values. */
export const EnvPull = Schema.Struct({
  id: ScriptId,
  name: Schema.NonEmptyString,
  file: Schema.String,
  /** Names added to the file, and names whose value changed. The rest were already there as they are. */
  added: Schema.Array(Schema.String),
  changed: Schema.Array(Schema.String),
  /** Secrets the script has, which can't be read back, so aren't in the file. */
  secretsLeftOut: Schema.Array(Schema.String),
});
export type EnvPull = typeof EnvPull.Type;

/** What `scripts env push` did with each name: values never, secrets or not. */
export const EnvPushed = Schema.Struct({
  name: Schema.NonEmptyString,
  secret: Schema.Boolean,
  action: Schema.Literals(["created", "updated", "skipped"]),
  /** Why it was skipped. */
  reason: Schema.optionalKey(Schema.String),
});
export type EnvPushed = typeof EnvPushed.Type;

export const EnvPush = Schema.Struct({
  id: ScriptId,
  name: Schema.NonEmptyString,
  file: Schema.String,
  pushed: Schema.Array(EnvPushed),
});
export type EnvPush = typeof EnvPush.Type;

/** `scripts env list`, `set` and `remove`: the variables with their values, the secrets by name. */
export const ScriptEnv = Schema.Struct({
  id: ScriptId,
  name: Schema.NonEmptyString,
  variables: Schema.Array(Schema.Struct({ name: Schema.NonEmptyString, value: Schema.NullOr(Schema.String) })),
  /** Names only: a secret's value can't be read back. */
  secrets: Schema.Array(Schema.NonEmptyString),
});
export type ScriptEnv = typeof ScriptEnv.Type;

/** What a pull zone's domain steps did with a domain, as `domains add` and `scripts init` report it. */
const DomainSteps = Schema.Struct({
  cname: Schema.String,
  added: Schema.Boolean,
  dns: Schema.Literals(["pointing", "not-checked"]),
  certificate: Schema.Literals(["issued", "pending", "not-requested"]),
  forceSsl: Schema.Boolean,
});

export const ScriptDomains = Schema.Struct({
  id: ScriptId,
  name: Schema.NonEmptyString,
  domains: Schema.Array(Domain),
});
export type ScriptDomains = typeof ScriptDomains.Type;

export const ScriptDomainChange = Schema.Struct({
  id: ScriptId,
  name: Schema.NonEmptyString,
  hostname: Schema.NonEmptyString,
  /** For `add`. */
  setup: Schema.optionalKey(DomainSteps),
  /** For `remove`: false when the script's pull zone didn't have it. */
  removed: Schema.optionalKey(Schema.Boolean),
  next: Schema.Array(Schema.String),
});
export type ScriptDomainChange = typeof ScriptDomainChange.Type;

/** A name that holds a credential, by the released CLI's guess: TOKEN, SECRET, PASSWORD, a `_KEY`... */
export const looksSecret = (name: string) =>
  /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|_KEY|^KEY$)/.test(name.toUpperCase());

/** A local file's contents as text: a script's code. */
export const textOf = (files: ReadonlyArray<{ readonly bytes: Uint8Array }>) =>
  files.map((file) => new TextDecoder().decode(file.bytes)).join("");

// Starting a project: `scripts init` --------------------------------------------------

/**
 * A starter project: cloned from its repository, or (a DNS script's, which
 * is one file) written from `files`, where `{name}` is the project's name.
 */
export type Template = {
  readonly name: string;
  readonly description: string;
  readonly type: ScriptKind;
} & ({ readonly repo: string } | { readonly files: Readonly<Record<string, string>> });

/** The runtime's types, for an editor: what a DNS script's `/// <reference>` names. */
const DNS_TYPES = "@bunny.net/scriptable-dns-types";

/** A DNS starter: `handleQuery.js` answering with `answer`, and what an editor needs to check it. */
const dnsStarter = (name: string, description: string, answer: string): Template => ({
  name,
  description,
  type: "dns",
  files: {
    "handleQuery.js": `/// <reference types="${DNS_TYPES}" />

/** @param {DnsRequest} query */
export default function handleQuery(query) {
${answer}
}
`,
    "package.json": `${JSON.stringify(
      {
        name: "{name}",
        private: true,
        type: "module",
        scripts: { typecheck: "tsc --noEmit" },
        devDependencies: { [DNS_TYPES]: "^0.1.0", typescript: "^5" },
      },
      null,
      2,
    )}\n`,
    "tsconfig.json": `${JSON.stringify(
      {
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "bundler",
          allowJs: true,
          checkJs: true,
          noEmit: true,
          strict: true,
          skipLibCheck: true,
          types: [DNS_TYPES],
        },
        include: ["*.js"],
      },
      null,
      2,
    )}\n`,
    ".gitignore": "node_modules/\n",
  },
});

/** The released CLI's starters, by type. `Empty` is the default for each. */
export const TEMPLATES: ReadonlyArray<Template> = [
  {
    name: "Empty",
    description: "An empty Edge Script project",
    repo: "https://github.com/BunnyWay/es-empty-script",
    type: "standalone",
  },
  {
    name: "Return JSON",
    description: "A script that returns JSON responses",
    repo: "https://github.com/BunnyWay/es-return-json",
    type: "standalone",
  },
  {
    name: "Empty",
    description: "An empty Edge Script project",
    repo: "https://github.com/BunnyWay/es-empty-script",
    type: "middleware",
  },
  {
    name: "Simple Middleware",
    description: "A simple middleware example",
    repo: "https://github.com/BunnyWay/es-simple-middleware",
    type: "middleware",
  },
  // The released CLI's `dns scripts init` examples.
  dnsStarter("Empty", "Answer with a single A record", `  return new ARecord("203.0.113.10", 30);`),
  dnsStarter(
    "Geo routing",
    "Answer by the client's country",
    `  if (query.request.geoLocation.country === "DE") {
    return new ARecord("203.0.113.20", 30);
  }
  return new ARecord("203.0.113.10", 30);`,
  ),
  dnsStarter(
    "Closest server",
    "Route to the nearest location",
    `  const servers = [
    new Server("203.0.113.10", 40.69, -74.18),
    new Server("203.0.113.11", 52.31, 4.76),
    new Server("203.0.113.12", -37.67, 144.85),
  ];
  return RoutingEngine.getClosestServer(servers, query.request.geoLocation, true);`,
  ),
  dnsStarter(
    "Weighted round robin",
    "Spread load by weight",
    `  const servers = [
    new Server("203.0.113.10", 40.69, -74.18, 100),
    new Server("203.0.113.11", 52.31, 4.76, 50),
  ];
  return RoutingEngine.getWeightedRandom(servers, true);`,
  ),
  dnsStarter(
    "Failover",
    "Answer with a healthy IP",
    `  if (Monitoring.getStatus("203.0.113.10").isOnline) {
    return new ARecord("203.0.113.10", 30);
  }
  return new ARecord("203.0.113.11", 30);`,
  ),
  dnsStarter("Pull zone", "Map the answer to a pull zone", `  return new PullZoneRecord("my-pull-zone");`),
];

/** A `--repo` as git takes it: GitHub's `owner/repo` shorthand becomes its URL, anything else is as given. */
export const templateRepo = (repo: string) => (/^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}` : repo);

/** Package managers by the lockfile that names them, bun first when there's more than one. */
export const LOCKFILES: ReadonlyArray<readonly [file: string, manager: string]> = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

/** Package managers tried on the PATH when the lockfile's isn't there, in order. */
export const PACKAGE_MANAGERS: ReadonlyArray<string> = ["bun", "pnpm", "yarn", "npm"];

/** What `scripts init` made: the project, and the script when it created one. */
export const ScriptProject = Schema.Struct({
  /** The project's directory, here. */
  directory: Schema.NonEmptyString,
  type: ScriptKind,
  /** The starter's name, or the repository a `--repo` named. */
  template: Schema.String,
  githubActions: Schema.Boolean,
  /** The package manager that installed the dependencies; absent when nothing was installed. */
  installedWith: Schema.optionalKey(Schema.String),
  /** A git repository was started in it. */
  git: Schema.Boolean,
  /** The script created for it, when `--create`. */
  id: Schema.optionalKey(ScriptId),
  name: Schema.optionalKey(Schema.NonEmptyString),
  url: Schema.optionalKey(Schema.String),
  /** The custom domain `--domain` set up, as far as it got; what's left is in `next`. */
  domain: Schema.optionalKey(Schema.Struct({ hostname: Schema.NonEmptyString, ...DomainSteps.fields })),
  /** What's left to do by hand: an install that failed, the secret CI deploys need, a domain's DNS. */
  next: Schema.Array(Schema.String),
});
export type ScriptProject = typeof ScriptProject.Type;
