# Overlay recipes

The overlay is everything the OpenAPI spec can't say: command names, columns, prompts, secrets, settings groups and business objects. Each product has one file, `generator/overlay/<product>.ts`, and long tables or templates live beside it in `generator/overlay/content/<product>/`. Every key is optional, and the full shape, with comments, is `generator/overlay/types.ts`.

The generator fails on any name your spec doesn't have, so a typo can't ship. After any change here, run `pnpm generate` and commit what it writes.

Not sure which recipe you need? Start with "Which change are you making?" in [CONTRIBUTING.md](../CONTRIBUTING.md#which-change-are-you-making).

- [Commands](#commands)
- [Settings and large bodies](#settings-and-large-bodies)
- [Business objects](#business-objects)
- [bunny.jsonc](#bunnyjsonc)
- [When the spec is wrong](#when-the-spec-is-wrong)
- [A new API](#a-new-api)

Each product's overlay file is `generator/overlay/<product>.ts`, with its long tables and templates in `generator/overlay/content/<product>/`. Every part is optional, and the full shape, with comments, is `generator/overlay/types.ts`. The generator fails on any name your spec doesn't have, so a typo can't ship.

## Commands

What a generated command is called, how it asks for input, and how careful it is.

### Name a command

Every operation your tags own needs a name: map its operationId to the words people type.

```ts
commands: {
  DnsZonePublic_AddRecord: "dns records add",
},
```

Names read `<group> <resource> <verb>`: plural resources (`dns records`, `pullzones blocked-ips`), short verbs (`list`, `get`, `create`, `update`, `delete`; `add` and `remove` for things attached to a resource, like hostnames, referrers and tags; `enable`, `disable`, `reset-<thing>`, `stats`), and no word the group already says (`scripts stats`, not `scripts get-edge-script-statistics`). Where the v0.x CLI has the same operation, use its words (`dns zones dnssec enable`, `db usage`). The MCP tool is the path joined with `_` (`bunny_dns_records_add`) and must stay within 64 characters.

`pnpm generate` fails on an operation without a name, with what it would have been called and the file to edit:

```
GetDnsZoneStatisticsEndpoint_Statistics (tag "DNS Zone") has no command name, so it would be
"bunny dns get-dns-query-statistics" from its summary. Name it in generator/overlay/dns.ts: ...
```

If you need time, list it in your file's `unnamed` (`unnamed: ["GetDnsZoneStatisticsEndpoint_Statistics"]`). It keeps the derived name, `pnpm generate` prints every entry on each run so the debt stays visible, and fails once the operation is named and the entry is stale. Today every list is empty.

### Mark a command destructive

Every HTTP DELETE is. A command that destroys or invalidates something some other way (resetting a key or password, purging a whole cache, removing an entry) goes in `destructive`, by command id:

```ts
destructive: ["storage.zones.reset-password", "storage.zones.reset-read-only-password"],
```

It then asks before running (`--force` without a terminal) and MCP marks its tool `destructiveHint`. The generator fails on a command that only reads, or one that's a delete already.

### Treat a GET as a write

A few GETs change something (requesting a free certificate). Name them in `changingReads`, by command id, and the generator marks them as writes: a dry run records them instead of sending them, `--read-only` MCP leaves them out, and they take `--dry-run`. The generator fails on one that isn't a GET.

```ts
changingReads: ["pullzones.certificates.issue-free"],
```

### Mark a POST safe to retry

Every client retries a request after a dropped connection, a timeout, 429 or 502-504, but only one that's safe to send twice: GET, PUT and DELETE are by their method. A POST or PATCH that sets state rather than adding to it (an update that sets fields, a purge) goes in `idempotent`, by command id, and is retried too:

```ts
idempotent: ["pullzones.update", "pullzones.purge", "purge.url"],
```

Leave out anything that creates, appends, rotates or sends: a retry after a lost answer would do it twice. The generator fails on a command it doesn't have, a read, or a GET, PUT or DELETE.

### Keep a body out of plans

A dry run and `--verbose` print each request's body, with secret fields withheld. A body that's all values, like a container's environment variables (a free-form map, so no field to mark), goes in `withheldBodies` and prints as `<withheld>`:

```ts
withheldBodies: ["apps.containers.set-env"],
```

### Hide an operation

`hidden` takes an operationId, or `"METHOD /path"` for an operation the spec gives none (the generator fails on one that's neither named nor hidden):

```ts
hidden: ["POST /apps/{appId}/exec"],
```

### Pick default columns

A view lists the fields `list` and `get` print, and that agents see:

```ts
views: {
  DnsRecordModel: ["Id", "Type", "Name", "Value", "Ttl"],
},
```

`--fields` picks others and `--full` prints everything, so leave out what people rarely need.

### Ask for missing input in a terminal

Fields are asked in order; `choices` turns a question into a picker over another command's results (`choices: { from: "dns.zones.list", value: "Id", title: "Domain" }`):

```ts
prompts: {
  "dns.records.add": {
    ask: [{ field: "zoneId", message: "DNS zone" }, "Type", "Name", "Value"],
  },
},
```

Without a terminal nothing is asked; a missing required flag is an error. An id whose brand has a lookup (below) is picked from its list already, so `pnpm generate` refuses `choices` on it.

### Let people give a name for an id

If people call your resource by a name (a DNS zone by its domain), say which list finds it and which field is the name, keyed by the id brand (the generated `catalogue/src/generated/ids.ts` lists them):

```ts
idLookups: {
  DnsZoneId: { from: "dns.zones.list", name: "Domain", noun: "DNS zone" },
},
```

Every command and business-object action taking a `DnsZoneId` then takes `example.com` as well as `123`, in the CLI and MCP, with a picker in a terminal; the help, the tool schema and the reference say so. `noun` is for messages (`No DNS zone named "x"`) when the brand's own words (`dns zone`) aren't right. A string id should give `idPattern`, what an id looks like (`"^db_"`), so an id needs no read; without one, every value is checked against the list (an id wins). `value` names the id field when it isn't `Id`. `pnpm generate` fails unless `from` is a list with no path parameters whose rows have the name and the id, and a GET at its path plus `/{id}` takes the brand: a list of something else can't answer for your ids. Nothing to test: `lookup.test.ts` covers the rules and `every-command.test.ts` checks every such argument's help. Matching rules and where it shows are in "Ids are branded" in [docs/architecture.md](architecture.md#resources-generated).

### Give agents a tool up front

Agent mode loads a few tools and leaves the rest to `bunny_search`. Add one only if agents need it often:

```ts
agentTools: {
  "dns.records.add": "Add a record to a DNS zone. Type accepts a name such as A, CNAME or TXT.",
},
```

### Flags are derived, not named

Each body field and parameter becomes a flag by one rule (`generator/naming.ts`, tested in `naming.test.ts`): words split at case changes, acronyms stay whole (`AWSSigningEnabled` is `--aws-signing-enabled`, `ConnectionLimitPerIPCount` is `--connection-limit-per-ip-count`), numbers of two digits or more are words (`--rewrite-404-to-200`), and a short list of mixed-case words stays one (`--optimizer-enable-webp`, `--enable-websockets`). An integer enum takes its names (`--log-forwarding-protocol TCP`), and its help lists them instead of the spec's `0 = UDP` table. A boolean is turned off with `--no-<flag>`, except one named for the negative: `DisableCookies` is `--disable-cookies`, turned off by `--enable-cookies` rather than `--no-disable-cookies` (disable/enable, block/allow, deny/allow, hide/show, exclude/include; if the opposite is already a flag of the command, `--no-` it is). To change a derived flag for everyone, change the rule, not one command.

### Rename a clashing flag

If two inputs of one operation become the same flag, or an input would take one of the CLI's own flags, `pnpm generate` stops and says so. Rename it, and the API still gets its own name:

```ts
flags: { "scripts.logs": { type: "format" } },
```

## Settings and large bodies

Pull zones take 150 settings in one body. These keep that usable.

### Add a settings group

Related settings on one resource become `status`, `enable` / `disable` (switches) and `set` (values) commands, and MCP tools, from data alone:

```ts
settings: {
  "pullzones logging": {
    update: "pullzones.update",
    read: "pullzones.get",
    noun: "logging",
    options: {
      logging: { field: "EnableLogging", description: "Keep access logs" },
      anonymize: { field: "LoggingIPAnonymizationEnabled", description: "Anonymize visitor IPs in the logs" },
    },
    defaults: ["logging"], // what bare `enable` touches; [] makes it name one
    values: {
      format: { field: "LogFormat", description: "Log lines as plain text or JSON" },
      "storage-zone": { field: "LoggingStorageZoneId", description: "The storage zone logs are saved to" },
    },
  },
},
```

Switches are boolean fields of the update body. A value's type comes from the spec: an integer or number, a string, an integer enum (`--format JSON`, read back by name) or a list of strings (`--extensions js,css`). Add `state` when the read model names the field differently, or keeps it on a linked resource. `cdn.ts` has sixteen groups to copy from; `stream.ts`'s token security shows reading state from a linked pull zone and an extra action like `rotate`.

### Pick a large body's flags

A request body with more than 20 fields lists the ones people set as flags; the generator fails without the list and says which file to edit. Required fields are always flags. Everything else goes through `--body` (or a settings group):

```ts
bodyFields: {
  "pullzones.update": ["OriginUrl", "OriginType", "StorageZoneId", "EdgeScriptId", "Type", "EnableAutoSSL"],
},
```

The same list is what an agent's slim schema keeps. A setting people change often belongs in a group, not this list.

## Business objects

Anything that spans several resources or calls. Data goes in the overlay; behaviour goes in `packages/domain`.

### Add a business object

Declare it in `objects` in the owning product's file, run `pnpm generate`, then add its folder in `packages/domain/src/` (`model.ts`, `mapping.ts`, `usecases.ts`, `index.ts`). The step-by-step guide, with a handler example, is "Adding a business object" in [docs/architecture.md](architecture.md#adding-a-business-object). Start from a small existing one, like `pullzones/` or `databases/`.

A field's flag is its key in kebab case (`thumbnailTime` is `--thumbnail-time`), so write `flag` only when it's something else (`{ key: "language", flag: "lang", ... }`), and leave out `fields` on an action that takes none. A field two actions take is a const both use, not a copy (`containerField` in `apps.ts`; `tierField`, which `sites.ts` imports from `storage.ts`).

### Ship a table or template with an action

Content a handler takes as `args` (the Dockerfiles `apps init` writes, DNS record presets, `storage connection --format`'s client configs, `db quickstart`'s snippets, `stream import`'s sources) lives in `generator/overlay/content/<product>/`, not in TypeScript: a JSONC table, with comments, and a file per template (`apps/dockerfiles/node.Dockerfile`). Each table's header says what it holds; adding a language, preset or client is an entry there and its file. The product's overlay reads it with `readTable`, `readText` or `readLines` from `content.ts`. Nothing checks it at compile time, so `packages/domain/src/objects.test.ts` decodes every action's `args` with its handler's Schema, failing on a missing key and on one the Schema doesn't know; a new handler taking `args` adds its Schema there.

### Print a file's contents as the answer

When an action's result includes text meant for another tool's config (`storage connection --format`), name it in `text`. Text output prints that string verbatim, so `>> ~/.s3cfg` works, while JSON still gets the whole document. When a field picks how that text is laid out (`db shell --mode csv`), name the field in `textBy`: given, the text prints even when piped, and JSON leaves it out. The templates themselves are overlay content (`generator/overlay/content/storage/formats.jsonc` and a file per client, passed to the handler through `args`), so a new client is an entry and its template. If the text holds a secret, list its field in `secrets` too.

### Keep a minted credential out of what's printed

An action that makes a token only to save it (`db quickstart`) lists the document field in `secrets` (agents don't see it), in `env` (the CLI offers it to `.env`) and in `unprinted` (the CLI doesn't print it). The generator fails on an `unprinted` field that isn't in both.

### Read or write files on this machine

A business-object action that takes a local file or folder declares the field `local: "file"` or `"directory"` (the CLI reads it into `{ path, bytes }`); one that hands files back says where they are in its result with `writes: "files"`, and the CLI writes them through its safe writer and prints the rest. Either adds `local-files` to the action's `needs`, which keeps it off MCP. `storage files upload` and `download` (in `storage.ts`) show both.

### Use this machine from an action

Say what the action needs, and the generator, the handler's types and every interface follow:

```ts
{
  name: "deploy",
  // ...
  needs: ["git", "probe"], // also "process", "browser", "workspace", "sql", "web"; "local-files" comes from a `local` field
  handler: "sites.deploy",
}
```

In the use case, reach the machine only through the ports in `packages/domain/src/kernel/ports` (`Process`, `Git`, `Browser`, `Probe`, `Workspace`, `Sql`, `Web`, `LocalFile`, `Terminal`, `Remote`, `Vault`), and wait with `waitFor` from `kernel/wait.ts` rather than a loop of your own. A port the action doesn't declare doesn't compile, MCP won't offer an action needing more than `probe` and `web` (the stdio server adds `vault`), and `--dry-run` plans programs, browsers and waits instead of running them. A new kind of local effect is a new port: the service and its planning and test adapters in `kernel/ports`, its live adapter in `packages/cli/src/local.ts`, and a capability in the IR. See "Local effects" in [docs/architecture.md](architecture.md#local-effects).

A field holding another service's credential (an import source's token) sets `secret: true` (asked without echo, never printed or saved) and `env: ["VIMEO_ACCESS_TOKEN"]` (the CLI reads it when the flag is missing; MCP never reads the server's environment). Never put one in bunny.jsonc. An action with a secret field is never an MCP tool, so if agents should run it, put the credentials on an action that saves them to the `Vault` (`stream import connect`, `needs: ["vault"]`), and have the action itself take the connection's name in a field marked `connection: { savedBy: "connect" }` (it needs `vault` too). The stdio MCP server offers it; the CLI also takes a bare source there, with the saving action's credential flags, for one run.

### A command that runs local tools

`scripts init` (in `scripts.ts`, use case `initScript` in `domain/src/scripts/usecases/init.ts`) is the worked example: it clones a template, removes files, runs a package manager and `git init`, then maybe creates the script. The steps:

1. Declare the action in the overlay with every port it uses, and its questions as data (`ask`, with `choices` fixed or from a handler that reads earlier answers through `uses`):

   ```ts
   {
     name: "init",
     target: "none",
     fields: [/* name (positional, `pattern`), type, template (`choices: { handler: "scripts.templates", uses: ["type"] }`), ... */],
     handler: "scripts.init",
     output: "ScriptProject",
     link: true,
     linkIn: "directory", // link the project it made, in its own bunny.jsonc
     needs: ["process", "git", "workspace"],
   }
   ```

2. Write the use case over the ports only: `Git.clone` and `Git.init`, `Workspace` for every file (paths are relative and can't leave the working directory), `Process` for programs (`readOnly: true` for one that changes nothing, like `bun --version`, so a dry run still asks). A child never sees the account key unless the request says `credentials: true`. A tool that fails in a way the person can fix by hand (an install) is a line in the result, not a failure.
3. Test it with the harness's fake machine: `machine.templates` (what a clone copies, written for real into a temporary directory), `machine.programs` (how each program answers) and `machineLog()` (what was cloned, run and opened). Nothing real is spawned or fetched. Check the `--dry-run` plan too: `would run \`git clone …\``. See `scripts.scenarios.test.ts`.
4. Assert MCP doesn't list it (`tools.test.ts`, "local capabilities").

An action that changes a lot but destroys nothing (`stream import start`) says `confirms: true`: its use case asks through `Approval` once it knows how much, and the CLI gives it `--force`, required with nobody to ask. `offers: "<command>"` puts "A new ..." first when its id is picked, made with that command. `tables` names the lists in its result that text output shows a row each.

An action that removes the object it acts on (`sites delete`) says `unlink: true`: once it has run, the CLI drops every entry in the object's bunny.jsonc section holding its id, and a dry run says it would.

A command with no business object behind it (`bunny api`, `open`, `docs`, `skills`) is small CLI code that still goes through the same layers: `withApi` for requests, `gate` for writes, `withLocalEffects` and the `Browser` port for a browser. Where a product's docs and dashboard pages are is overlay data (`docs` and `dashboard` on a group, `dashboard` by id brand), not code.

## bunny.jsonc

### Add a `bunny.jsonc` section

Give the business object a `deploy` block: its section name, read handler, create and update actions, and which keys fill which fields. See "Deploy" in [docs/architecture.md](architecture.md#deploy), and run `pnpm bunny deploy --config examples/deploy/bunny.jsonc --dry-run` to try it.

## When the spec is wrong

### Work around a spec bug

Fix it in your overlay file and report it to the owning team:

| The spec...                                                             | Overlay entry             |
| ----------------------------------------------------------------------- | ------------------------- |
| leaves out a body the API sends                                         | `undeclaredBodies`        |
| says a field can't be null, but it is (any API)                         | `undeclaredNulls`         |
| doesn't mark a secret field                                             | `secretFields`            |
| doesn't declare a secret field the API sends                            | `undeclaredSecretFields`  |
| leaves out a request body that isn't JSON (a zone file as `text/plain`) | `undeclaredRequestBodies` |
| leaves out endpoints the API serves                                     | A hand-cut spec fragment  |

Once the spec declares the secret, the null or the request body, `pnpm generate` fails until you remove the workaround, so those don't linger. Remove an `undeclaredBodies` entry yourself when the spec gains the body.

A hand-cut fragment is a last resort for endpoints that are public but missing from the published spec: an OpenAPI file of its own in `specs/` (only those paths and their schemas, cut from the team's unpublished spec, never written from scratch), and an entry in `SPECS` with `handCut` saying where it came from and what replaces it, instead of a `url`, so `--fetch` leaves it alone. Add it to `scripts/lint-specs.ts`'s list and to the table in [docs/spec-procedure.md](spec-procedure.md). `specs/stream-live.json` is the one there is; delete it once Stream's public spec has live streams.

## A new API

### Add a whole API

Pin its spec, add it to `SPECS` in `generator/specs.ts`, and create its overlay file. See "Adding an API" in [docs/architecture.md](architecture.md#adding-an-api).
