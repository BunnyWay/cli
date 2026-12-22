# Architecture

This is the agreed shape of the CLI and MCP server. It records the decisions behind it, so a pull request can point here and skip relitigating them. If a rule needs to change, change it in this file first.

Everything here is read from one intermediate representation (IR): a versioned, Schema-checked document the generator writes from the OpenAPI specs and the overlay. "IR" below always means it.

If you only read one part, read [Three layers](#three-layers) and [Where new code goes](#where-new-code-goes). The rest is reference you can come back to.

Contents:

- [Three layers](#three-layers): resources (generated), business objects (modelled), interfaces (generic)
- [The IR](#the-ir): the one document every front end reads, and how it's versioned
- [Settings groups](#settings-groups)
- [Product notes](#product-notes): sites, Magic Containers, sandboxes, Edge Scripts, Database, Stream
- [Deploy](#deploy): `bunny deploy` and `bunny.jsonc`
- [Codecs and serialization](#codecs-and-serialization)
- [Effects and layers](#effects-and-layers): the `Api`, `Files` and `Account` ports
- [Local effects](#local-effects): ports for this machine, and what each interface offers
- [Where new code goes](#where-new-code-goes)
- [Adding an API](#adding-an-api)
- [Adding a business object](#adding-a-business-object)
- [Testing](#testing)
- [Decisions](#decisions): settled in review; change them here first
- [Next](#next)

Each package has a short README of its own: [ir](../packages/ir/README.md), [catalogue](../packages/catalogue/README.md), [domain](../packages/domain/README.md), [config](../packages/config/README.md), [mcp](../packages/mcp/README.md), [cli](../packages/cli/README.md).

## Three layers

```mermaid
flowchart TB
  subgraph interfaces["Interfaces: packages/cli, packages/mcp, apps/mcp-edge"]
    direction LR
    i1["gather → decode → decide → run → encode → present<br/>generic for every command and action"]
  end
  subgraph objects["Business objects: packages/domain"]
    direction LR
    o1["what people think in: an Edge Script,<br/>a storage zone and the pull zone serving it"]
    o2["Schemas + invariants, mapping,<br/>use cases, the deploy engine"]
  end
  subgraph resources["Resources: packages/catalogue (generated)"]
    direction LR
    r1["what the API is organised around:<br/>a script, a pull zone, a hostname"]
  end
  subgraph irl["IR: packages/ir"]
    direction LR
    ir1["one versioned document every layer<br/>and every generator reads"]
  end
  interfaces --> objects --> resources --> irl
```

Dependencies only point down. The domain never imports the CLI or MCP, and nothing below the interfaces imports Node, so all of it runs on Edge Scripting.

### Resources: generated

The API speaks in resources, and its OpenAPI spec already describes them. Every operation gets a command and an MCP tool from the spec, named and curated by the overlay. Nobody writes a model for a pull zone by hand: the generated Effect client has its Schema, and each command's input codec is built from the spec.

Spec gaps (a response body the spec leaves out, a field the spec doesn't declare, a request body that isn't JSON, like `dns zones import`'s zone file in `undeclaredRequestBodies`, which the generic executor sends since the generated client can't) are fixed in the overlay, and reported upstream. Anything that takes more than one call, or a field named differently on create and update, is a business object's use case.

**Destructive, and named for agents.** Every HTTP DELETE is destructive. A command that destroys or invalidates something another way (a key or password reset, a whole-cache purge, removing an entry) is named in its product's overlay `destructive`. Either way the CLI asks first (`--force` without a terminal) and MCP marks the tool `destructiveHint`. Tool names are `bunny_` plus the path, at most 64 characters (`MAX_TOOL_NAME` in `@bunny.net/ir`), since many MCP clients refuse longer ones; the generator fails on a longer one, for commands and business-object actions alike.

**Ids are branded.** Every id path parameter gets a brand named for what it identifies, so `/pullzone/{id}` and `/pullzone/{pullZoneId}/edgerules` both take a `PullZoneId`. The generator names it from the path segment before the parameter, cased like the spec's model or another parameter that names the same thing (`pullzone` → `PullZoneModel` → `PullZoneId`; `/dnszone/{zoneId}/records/{id}` → `DnsZoneId`, `DnsRecordId`). The IR records it (`ParamMeta.brand`, `operations.ids`), and the generator emits the brand Schemas and a `CommandIds` map into `catalogue/src/generated/ids.ts`:

- The input codec decodes an id parameter through its brand: a positive whole number, or a non-empty string id (`db_id`). `bunny pullzones get 0` fails before anything is sent.
- `read` and `run` check a named command's id parameters at compile time. `read("pullzones.get", { params: { id } })` only compiles with a `PullZoneId`, so a `StorageZoneId` (or a plain number) can't be sent there. A command named at run time (a settings group's `meta.read`) takes any params.
- `read` and `run` also say what a named command answers with (see "Codecs and serialization"): `read("storage.zones.get", { params: { id } })` is a `StorageZoneModel`.
- The domain kernel (`kernel/ids.ts`) re-exports the same brands, so a business object holds the ids the commands take. An id read from one answer and sent in the next request is branded with `idFrom`, which is none for a missing, zero or `-1` id.

**An id or a name.** People call a DNS zone by its domain and a pull zone by its name, not its number. A brand people refer to by name says where names are, in the overlay of the product that owns it (`idLookups`): the list command that finds one and the field that holds the name.

```ts
idLookups: {
  DnsZoneId: { from: "dns.zones.list", name: "Domain", noun: "DNS zone" },
},
```

The generator checks `from` is a list with no path parameters, that its rows have the name and an `Id`, and that it lists the brand's resource (a GET at its path plus `/{id}` takes the brand: `/dnszone`, `/dnszone/{id}`). A string brand may say what its ids look like (`DatabaseId`: `idPattern: "^db_"`); a list whose rows call the id something else says so (`AppId`: `value: "id"`). It notes the list's `search` parameter, or its cursor parameter when it pages by cursor, and writes it all into the IR as `IdBrand.lookup`. Today: `DnsZoneId`, `PullZoneId`, `StorageZoneId` (zones, sites, `storage files --zone`), `ScriptId`, `VideoLibraryId`, `DatabaseId`, `AppId`.

Every parameter taking such a brand then takes a name, with no code per command: a generated command's path parameters and a business object's id (settings groups' too, which take their resource's brand), in the CLI and MCP alike. `catalogue/lookup.ts` does it, over the `Api` port, before anything is decoded:

- A whole number (or its digits) is an id of an integer brand, as is a value matching a string brand's `idPattern`, and is sent as it is, with no read.
- A string brand without an `idPattern` (an app's ids have no shape of their own) can't tell an id from a name without the list, so every value given is checked against it, and a row whose id it is wins over one whose name it is. That costs one read per command; an id bunny.jsonc links isn't checked. A pattern from the owning team removes the read.
- Anything else is a name. The list is read, narrowed by its `search` parameter when it has one and page by page when it pages, and the row whose name is exactly it gives the id. Failing that, a case-insensitive match, only if one row has it. Several matches fail listing them (`"Assets" matches 2 pull zones: assets (1), ASSETS (2)`); none fails with a hint at the list command. Both are input errors.
- A name is looked up once per run (a `NameCache`: per command in the CLI, per call in MCP).
- A lookup is a read, so it happens in a dry run too, and a dry run given a name needs a key. A destructive command nobody can confirm (no terminal, no `--force`) fails before it, so it sends nothing.
- The input codec takes an integer brand's id as its digits too, since the CLI takes a name-or-id as text; text that isn't digits by then is a name that wasn't looked up, and fails.

Where it shows:

- **CLI**: the argument is text, and its help says `The DNS zone's id, or its Domain`. Left out in a terminal, it's picked from the brand's list (`Name (Id)`). The overlay's `prompts` may name the question, but not give it `choices`: the generator refuses them, since the lookup picks already.
- **bunny.jsonc defaults**: a generated command whose only path parameter takes the id brand of a business object with a section (`pullzones`, `storage` and `sites`, `scripts`, `databases`) takes the id the project links there when it's left out, as the object's actions do: `bunny pullzones get` in a project linking one pull zone. Several linked asks which in a terminal, and fails naming them without one. A command with two path parameters doesn't: which one was left out would be a guess. A business object without a section of its own (a settings group like `pullzones caching`, `storage files`) takes its id the same way, from every section linking its brand: `bunny pullzones caching status` in that project reads its pull zone. The rule is `linkedParam` in `@bunny.net/ir` (`links.ts`), read by the CLI and the reference docs.
- **MCP**: the tool's input schema says the property is `integer` or `string`, with the same description, and `bunny_run`, `bunny_describe` and every tool resolve names the same way. The server's instructions tell agents they needn't list first.
- **Reference docs**: such an argument's type is `id or name (Domain)`, with the list it's looked up in.

### Business objects: modelled

A business object is a thing a person reasons about that the API spreads across several resources. An Edge Script, as a person means it, is the script resource plus the pull zone that serves it, its hostnames, secrets and the release that's live. Its invariants belong to the object, and the API doesn't state them anywhere:

- a script has at most one system hostname
- custom domains need a linked pull zone
- a variable and a secret may share a name, and names may differ only by case, since the API allows both: a read never refuses them, and `scripts env` never makes a new clash

A business object is a set of actions (`status`, `create`, `enable`, `rotate`). Each action declares its fields, their defaults, rules across them, whether it reads or changes anything, its output Schema, and the use case that runs it. The declaration is data in the IR (see "The IR" below); the generator turns its typed part into Schemas (each action's input, each object's id), and the domain registers the code it names, typed by those Schemas. Settings groups (`settings` in the overlay) are spelled out as business objects by the generator and share one set of handlers, so they have no code of their own (see "Settings groups" below).

Each business object lives in its own folder in `packages/domain/src` with four files, one per concern:

| File          | Concern                                                                                                                                                         | May import                                                                                                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model.ts`    | The object as an Effect Schema: types, branded ids, invariants as checks (the IR's, through `kernel/input`'s `rules`). Pure functions over it.                  | `effect`, `kernel/ids`, `kernel/input`, `generated/inputs`, `@bunny.net/framework-detector`                                                                                  |
| `mapping.ts`  | The anti-corruption layer: resource values in, the object's encoded form out, decoded through its Schema. The only file that knows wire shapes.                 | `effect`, generated client Schemas and types, `@bunny.net/stream-import/source`, `model`, `kernel`                                                                           |
| `usecases.ts` | Read and change the object through the ports (`Api`, `Files`, and the local ones its actions need), taking typed input. Effects only, no printing or prompting. | `effect`, `model`, `mapping`, `kernel` (with `kernel/ports`, `kernel/wait`), `generated/inputs`, the ports, `@bunny.net/stream-import-<source>`, another object's `index.ts` |
| `index.ts`    | The handlers the IR names, typed by the generated Schemas: use cases, output Schemas, computed choices, rules too odd for data.                                 | the three above                                                                                                                                                              |

A layer too big for one file may be a folder of that name instead, one concern per file: `apps/model/` and `apps/usecases/` have `console.ts`, `init.ts` and the rest, which `apps/index.ts` imports from directly. A folder's files are held to the layer's rule and may import each other, and importing one of them is importing the layer.

`packages/domain/src/generated/inputs.ts` is written by the generator and never edited. `packages/domain/src/boundaries.test.ts` checks all of this on every run, and that no handler casts its id or re-reads its input.

### Interfaces: generic

Every command and tool goes through the same stages, whether it's generated or a business-object action:

| Stage   | Generated command                                                                                                    | Business-object action                                                |
| ------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Gather  | Flags, positionals, `--body`, overlay `prompts`; a name or a left-out id becomes the id (`lookup.ts`, `bunny.jsonc`) | Flags, plus the action's questions in a terminal; the id the same way |
| Decode  | The command's input codec (`catalogue/codec.ts`)                                                                     | The id brand and the action's generated input Schema                  |
| Decide  | `--dry-run` stops here; destructive asks or `--force`                                                                | `--dry-run` plans instead; destructive asks or `--force`              |
| Run     | `send` through the generated client                                                                                  | The use case, over the `Api` port                                     |
| Encode  | `shape`: default fields, enum names                                                                                  | `Schema.encode` with the action's output Schema                       |
| Present | Text or JSON, exit code                                                                                              | Text or JSON, exit code, then any offer (`--save-env`)                |

```mermaid
flowchart LR
  gather["Gather<br/>flags, positionals,<br/>questions in a terminal"] --> decode["Decode<br/>input codec or<br/>generated input Schema"]
  decode -->|"bad input"| fail["Failure<br/>message + hint, exit 1"]
  decode --> decide{"Decide"}
  decide -->|"--dry-run"| plan["Dry run<br/>a command prints its request;<br/>an action runs over the planning Api port"]
  decide -->|"destructive, no --force,<br/>nobody to ask"| fail
  decide -->|"declined"| cancel["Cancelled., exit 0"]
  decide --> run["Run<br/>send, or the use case<br/>over the Api port"]
  run -->|"API said no"| fail
  run --> encode["Encode<br/>shape, or the output Schema"]
  plan --> present
  encode --> present["Present<br/>text or JSON, exit 0,<br/>then any offer (.env)"]
```

The CLI mounts each business object at its path (`storage zones`, `stream libraries security tokens`) and MCP gives each action a tool (`bunny_storage_zones_create`). On a name clash, the generated command wins, unless the object names it in `replaces`: `storage zones create` is the business object's, `scripts list` stays generated. That rule lives once, in discovery (`domain/src/kernel/discovery.ts`): the CLI's tree, `bunny search`, `bunny schema`, MCP's tools and its `bunny_search` / `bunny_describe` / `bunny_run` all read the same list, so a replaced command is never found, described or run instead of the action that stands in for it. An action's input JSON Schema is the same in `bunny schema`, its tool and `bunny_describe`.

Interfaces own what's local to them: reading flags, prompting, printing, reading a directory, and writing files like `.env` or a link in `bunny.jsonc`. An action only says which document fields an interface may offer to save (`env`), which an agent mustn't see (`secrets`), which of those only `.env` gets and nothing prints (`unprinted`, a token minted for it), which field is a local path the interface reads into `{ path, bytes }` (`local`), which string in the result is the whole answer in text output (`text`, a dotted path, printed verbatim so it can go straight into a file: `storage connection --format rclone`), which part of the result is files the interface writes here (`writes`, a dotted path to `[{ path, bytes }]`, printed without the bytes, through `@bunny.net/config`'s safe writer), whether the result links the project to the object (`link`, an entry in the object's `bunny.jsonc` section), and what it needs from the machine it runs on (`needs`: local files, which a `local` field or `writes` implies, running programs, git, a browser, probing a public URL). The CLI does all of it in `objects.ts`, `object-local.ts` and `local.ts`; an interface that can't provide what an action needs (MCP, for anything but a probe) doesn't offer it. See "Local effects".

**Dry runs.** Every action that changes something takes `--dry-run` (a `dryRun` property on its MCP tool). The use case runs as it would, over the planning adapter of the `Api` port (`catalogue/plan.ts`) instead of the live one:

- Reads go through to the API, so a use case can look up regions or the state it's about to change. A dry run needs a key for that, even when the use case happens to read nothing.
- Writes are decoded with the command's input codec (bad input fails as it would for real), recorded, and never sent. Each is answered with a stand-in built from its response model: the fields the request set, and an `Id`. A create gets a placeholder id, so the next step can use it; the plan shows it as `<id from step 1>`. A write to something that exists answers with its own id.
- The interface prints the writes in order (method, URL, body, with the same secrets withheld as `--verbose`) and exits 0. Destructive actions don't ask, since nothing changes. Local effects are skipped and reported: `would write BUNNY_STORAGE_ZONE, … to .env`, `would link it in bunny.jsonc (sites)`, and from the local ports' planning adapters, ``would run `npm run build` ``, `would open …`, `would wait for the edge to serve deploy 1a2b3c4d`. Programs that only read (`git`) still run, as reads still reach the API.
- A read of something the plan made (a placeholder id) never reaches the API: it answers with that write's stand-in, so `sites create` can read back the pull zone it just planned.
- Files go through `filesPlanning` the same way: reads and listings through, writes and deletes recorded and reported (`would upload 120 files (2 MB) to <zone>/deploys/<id>/`, `would delete <zone>/img/ and everything under it`).
- A command whose body holds values a plan mustn't print (`apps containers set-env`, a free-form map of variables) is named in the overlay's `withheldBodies`: its dry run and `--verbose` trace show `<withheld>` in place of the body.

A stand-in only has what the request said. A use case that branches on a field only the API fills in (a generated password, a status) sees it missing, so its plan may differ from the real run there. Placeholder ids are numbers; a create whose id is a string (`DbId`) gets none.

## The IR

OpenAPI is too low-level to model the interfaces we want to expose, and TypeScript in `packages/domain` is invisible to anything that isn't the CLI. So the generator writes one intermediate document, `packages/ir/src/generated/ir.json`, and every front end reads that. Its Schema is `packages/ir/src/ir.ts`, with each layer in its own file (`operations.ts`, `objects.ts`).

```mermaid
flowchart LR
  specs["specs/*.json"] --> gen["generator/generate.ts"]
  overlay["generator/overlay/"] --> gen
  gen -->|"decoded through Ir<br/>before it's written"| ir[("ir.json")]
  ir -->|"decoded on load"| catalogue["catalogue<br/>CLI, MCP, search, schema"]
  ir --> domain["domain<br/>business objects, handlers, deploy"]
  ir --> config["config<br/>bunny.jsonc, from the deploy blocks"]
  ir --> docs["generator/docs.ts<br/>docs/reference"]
  gen --> typed["generated TypeScript<br/>operations.ts, ids.ts,<br/>responses.ts, inputs.ts"]
  typed -.->|"type-checked against<br/>the Effect clients"| catalogue
```

| Layer        | Holds                                                                                                                                                                                                                                | From                                | Read by                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- | -------------------------------------------------------------------- |
| `operations` | Every API operation as a command: path, tool name, params and body fields as flags, enums by name, response model and view, prompts, agent tools, secrets                                                                            | The specs, named by the overlay     | `@bunny.net/catalogue`, so the CLI, MCP, search, docs                |
| `objects`    | Business objects: path, id (Schema name, where to pick one), actions with fields, questions, rules, env, secrets, `replaces`, and the handler they run; and, for an object `bunny deploy` manages, its `deploy` block (see "Deploy") | The overlay's `objects`, `settings` | `@bunny.net/domain`, then the CLI, MCP and `@bunny.net/config`; docs |

**Validated both ways.** The generator decodes the JSON it's about to write through `Ir` and fails the build if it doesn't fit. Consumers decode it through the same Schema on load (`@bunny.net/ir/data`, about 5 ms), never cast it. `@bunny.net/ir` itself loads no document, so the generator can check a new one before any exists.

**Versioning.** `irVersion` is a single integer, and a decoder only accepts its own. It is 8. A generator in another repo pins the version it speaks.

Bump it for a breaking change: a field removed, renamed or retyped, or a meaning changed. Adding an optional field isn't breaking (decoders ignore keys they don't know), so it doesn't bump, unless a consumer that ignored it would do the wrong thing. An optional field a consumer mustn't ignore is breaking too.

| Version | Changed                                                                                                                                                                                                                                                                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1       | Had a third layer, `resources`, which deploy ran on                                                                                                                                                                                                                                                                                                                                  |
| 2       | Removed `resources`: deploy moved onto business objects' `deploy` blocks. `deploy` and the `list` and `map` field types came with it                                                                                                                                                                                                                                                 |
| 3       | An object's `link` file (`.bunny/site.json`) became `section`: every object a project can point at has a `bunny.jsonc` section, its deploy section or one of its own                                                                                                                                                                                                                 |
| 4       | Command ids renamed by the naming work (`storage.zones.reset-password`, `stream.libraries.*`), a boolean flag's `negation`, an action's `needs` and `writes`, a command's `withheldBody`, and `number` among field types (with `SettingsSpec.values`). Optional, but ignoring them would offer local actions to remote agents, print a download's bytes, or show variables in a plan |
| 5       | The `records` field type (a map of names to small structs, with `fields`, and a deploy field's `records.key`), the `terminal` capability, and an action's `exitCode` and `streams`                                                                                                                                                                                                   |
| 6       | The `remote` capability (a sandbox's shell and files over SSH)                                                                                                                                                                                                                                                                                                                       |
| 7       | The `vault` capability (connections to other services saved on this machine, `stream import`'s)                                                                                                                                                                                                                                                                                      |
| 8       | The `studio` capability (a web page over a database, served on this machine)                                                                                                                                                                                                                                                                                                         |

Added without a bump, because a consumer that ignores them still does something safe: an action's `byAddress` (it takes ids only), `textBy` (it shows the document with its text) and `warning` (it asks with the usual words), a field's `short`, and a session's `argument`, `files`, `set`, `confirm`, `timing`, `history` and `saved` (only an interface with `sql` runs one, and the handler refuses the commands it doesn't know), an action's `unprinted` (it prints a value it would otherwise only save, as it prints any secret for the person who asked), a field's `connection` (it loses the one-run shortcut), an action's `confirms` (it goes ahead unasked, as MCP does), `offers` (nothing new to pick) and `tables` (a list prints as any other), `IdBrand.lookup` (ids only take numbers, as they did), and `pattern`, `local`, `positional`, `default`, `invariants` and a rule's `invariant` (a string flag still works, and a rule naming an invariant spells its clauses out too).

**Data or handler.** A business object is data wherever data can say it, and names code where it can't:

| Concern                              | As data                                                                                             | As a named handler                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Fields, flags, types, allowed values | Always                                                                                              |                                                             |
| A value when none is given           | `default` on a field, filled in when the input is decoded                                           |                                                             |
| Questions and when they're asked     | `ask.message`, `ask.when` clauses, `initial`                                                        |                                                             |
| Choices                              | `fixed`, or `from` a listing (`value`, `title` or `{Field}` template)                               | `{ handler }` when they need logic (`storage.main-regions`) |
| Rules across fields                  | `{ when: [clauses], message }`: `set`, `equals`, `notEquals`                                        | `{ handler }` when clauses can't say it                     |
| Rules the object always holds        | `invariants: { name: { when, message } }`; an action checks one by name                             |                                                             |
| Env offered, secrets, `replaces`     | Always                                                                                              |                                                             |
| A value's shape (a site name)        | `pattern: { regex, message }` on a string field                                                     |                                                             |
| Local input, argument position       | `local: "file" \| "directory" \| "ranges"`, `positional` (several, required first)                  |                                                             |
| Local output                         | `writes`: where in the result the files to write are                                                |                                                             |
| A project pointing at an object      | `section` on the object (or its deploy section), `link: true` on an action                          |                                                             |
| What it needs from the machine       | `needs`: `process`, `git`, `browser`, `probe`, `workspace`, `sql`, `web` (`local-files` is derived) | The use case, typed by it: it reaches only those ports      |
| Id Schema                            | A brand by name (`StorageZoneId`), one of `operations.ids`, generated                               |                                                             |
| An id given by name                  | The brand's `lookup` (`idLookups` in the overlay): list, name field                                 |                                                             |
| Output Schema                        |                                                                                                     | By name (`StorageZone`): the model, with its checks         |
| What an action does                  | `args` for fixed inputs (`settings.send` with `{ body: { ResetToken } }`)                           | Always (`storage.create`, `settings.enable`)                |
| How `bunny deploy` manages it        | `deploy`: section, keys and the action fields they fill, merge, links                               | Its `read` (`storage.status`) and `generated` outputs       |

**From data to Schemas.** The generator writes `packages/domain/src/generated/inputs.ts` from the objects in the IR, as it writes the id brands into `catalogue/src/generated/ids.ts`:

- Each action's input as an Effect Schema and its type (`StorageZonesCreateInput`): a `choice` is its literals, a `pattern` a whole-string match, a `local` field `LocalFiles`, an optional field `optionalKey`, a field with a `default` filled in when it's missing (so the handler's type says it's always there). The rules spelled out as data become one Schema check, the first that holds being the problem, so every interface refuses bad input with the same message before anything runs.
- Each object's invariants (`invariants["storage.ssd-region"]`). An action that names one checks that entry, and the object's model checks the same entry with the same function (`kernel/input.ts`'s `rules`). "SSD only in DE" and the tier names are written once, in `generator/overlay/storage.ts`; `sites create` asks the same `tierField` and checks the same invariant.
- Each object's id Schema (a brand from `operations.ids`, or `PositiveId`), each action's input Schema by action (`storage.zones.create`), and what each choices handler is given (the answers it `uses`, decoded with their defaults).
- A `list` field as an array of non-empty strings, a `map` field as a record of strings.
- `ActionTypes` and `ChoiceTypes`, and `ReadTypes` and `GeneratedTypes` for deploy's handlers: what each handler named in the IR is given. `Handlers` in `kernel/from-ir.ts` is typed by them, so `"storage.create": (_, __, input) => …` gets a `StorageZonesCreateInput`, and a handler that expects another input or id, or a name no action uses, doesn't compile.

The generator checks a default against its field (a value the field takes, not on a required or local field, matching its own pattern), that every invariant an action names exists and tests only that action's fields, and that rule handlers come after the rules spelled out (they're checked after the generated ones, in `kernel/from-ir.ts`).

The domain registers handlers in each object's `index.ts` and builds every object from the IR in `kernel/from-ir.ts`. A name the IR uses that nothing registers fails on load, as does an action the generated file doesn't know (run `pnpm generate`); a handler nothing uses fails a test (`objects.test.ts`).

A `local: "directory"` field reaches its handler as `{ path, files }` (the path is where the local ports work); on the command line it's a path, and the handler's type comes from the generated input Schema.

What's still code, and why: the storage zone's `create` (the zone, then the pull zone use case for the pull zone serving it, each only if the one before worked, `Incomplete` with what exists), the regions a tier can live in (a filter over `storage.regions`), paging through every script to pick one, a domain implying a pull zone (`createRequest` in `storage/model.ts`, a pure function of the typed input), the tiers' wire names (`ZONE_TIERS` in `storage/mapping.ts`, keyed by the generated tier type, so a new tier doesn't compile until it's mapped), and the output Schemas with the invariants clauses can't say (`a zone doesn't replicate to its own main region`).

## Settings groups

A resource with a big settings body (a pull zone's update takes 150 fields) is changed through groups of related settings rather than a flag per field. Each group is data in the overlay's `settings`, keyed by its command path:

| Overlay key | Says                                                                                                                                | Becomes                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `update`    | The command whose body carries the settings (`pullzones.update`)                                                                    | What every change sends                                       |
| `read`      | The command that reads them back (`pullzones.get`)                                                                                  | `status`, and the state printed after every change            |
| `options`   | Switches: flag → boolean body field, and where its state is read when it isn't the same field (`state`, maybe on a linked resource) | `enable` and `disable`, with a flag per switch (none for one) |
| `defaults`  | What bare `enable` / `disable` touch. `[]`: they must name a switch                                                                 | A rule as data, so every interface refuses the same way       |
| `values`    | Values: flag → body field. The type comes from the spec: integer, number, string, an integer enum (its names), a list of strings    | `set`, which takes any of them and needs one                  |
| `actions`   | Fixed bodies (`rotate` sends `{ ResetToken: true }`)                                                                                | One action each                                               |

The generator checks every field against the update body and the read model, types each value, and writes an object with a `settings` block into the IR. The `settings.*` handlers in `packages/domain/src/settings` run every group: `status` reads the resource (and any linked one) and maps an enum's wire value back to its name; a change sends only the fields asked for, an enum by name (the command's codec sends its value), and reads the state back. `--dry-run` reads the state and plans the update. The id is named after the resource's business object when one picks from the same listing (`<pull-zone>`), else the update command's word (`<library>`), and the update command's description lists its groups, so `pullzones update --help` and its tool point at them.

Pull zones have sixteen (`pullzones caching`, `pullzones logging`, `pullzones security tokens`, ...; see the [reference](reference/pullzones.md)); Stream libraries have token authentication and DRM. MCP's agent mode doesn't load them up front (there are dozens of `enable`, `disable` and `set` tools): `bunny_search` finds them, `bunny_run` runs them, and `--mode all` lists them.

**Body flags.** What a group covers needn't be a flag of the generated update too. A body with more than `MAX_BODY_FIELDS` (20) properties lists the fields it shows up front in the overlay's `bodyFields`; they're its only body flags besides the required ones, and what an agent's slim schema keeps (`BodyMeta.common` in the IR, read through `shownBodyFields`). The generator fails on a large body without the list, so no command ships a flag per field again; the rest go through `--body` (whose help says how many it covers) or a group. Today that's `pullzones create` and `update` (9 flags each, from 140 and 139), `stream libraries update` (9, from 56) and `dns records add` and `update` (14, from 20).

## Product notes

How sites, Magic Containers, sandboxes, Edge Scripts, Bunny Database and Bunny Stream fit this design (their business objects, what each needs from the machine, and what's not done) is in [products.md](products.md). Sites are the hardest case and the best worked example.

## Deploy

`bunny deploy` makes an account match `bunny.jsonc`. Each section of the file is a business object with a `deploy` block in the IR, so deploy has no model of its own: it runs the objects' actions.

| `deploy` key | Says                                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `section`    | The section in `bunny.jsonc` (`storage`, `pullzones`, `scripts`, `databases`, `apps`), and `order`, where it comes in a plan           |
| `read`       | A handler that reads one by id, as `document` (an output Schema by name) has it                                                        |
| `create`     | The action that makes one (target `none`), and `update`, the one that changes it (target `one`); `name`, the create field for its name |
| `fields`     | Each key (`regions.primary`): the action field it fills (`input`) and where the document has it (`at`)                                 |
| `outputs`    | What `${section.key.output}` can read, by document path; `generated`, outputs made on demand by a handler (a database's `token`)       |

A field also says how it's compared and sent: `merge` (`grow`: a list that can only gain entries; `add`: entries added, others left alone), `entries` (a map the document holds as `[{ name, value }]`), `link` (it names another entry, and sends that entry's output), `oneOf` (one of several keys under a prefix, such as `origin.storage` or `origin.url`), `late` (an entry can wait for an object made later), `secret` (compared by name, never read back).

```mermaid
flowchart TD
  file["bunny.jsonc<br/>+ environment + env file"] --> cfg["config<br/>parse, merge environment,<br/>resolve ${NAME}, read entry files"]
  cfg -->|"Declarations"| plan["plan<br/>read each id via the object's read handler,<br/>order by links, compare key by key"]
  plan -->|"refusal: can't change,<br/>rule broken, cycle"| stop["Error, nothing written"]
  plan --> show["Print the plan"]
  show -->|"--dry-run"| dry["apply over the planning Api port<br/>print the requests it would send"]
  show -->|"confirm or --force"| apply["apply<br/>create or update per step,<br/>then late entries"]
  apply -->|"each new id"| back["write id back to bunny.jsonc"]
  apply -->|"fails part-way"| inc["Incomplete: what exists,<br/>ids already written back"]
```

Everything else is derived, so there's one place for each rule:

- **What can't change** is a field `create` takes and `update` doesn't (a storage zone's region and tier, a database's storage region).
- **What's required, allowed values and rules across fields** come from decoding the action's input Schema. Deploy refuses an SSD zone outside DE with the storage zone's invariant, word for word what `bunny storage zones create` says.
- The generator checks that sections are unique, that `create` and `update` exist with the right target, that each key fills a field one of them has, that a link names a section and output that exist, and that `oneOf` is only on dotted keys. `objects.test.ts` checks every `at` and output path against the document Schema.

**The engine** (`domain/src/kernel/deploy/`, refs and templates in `kernel/refs.ts`) is generic. `plan` reads every declared id through the object's read handler, four at a time, and encodes it with the document Schema. It orders the entries so an object comes after what it links to or reads (a `late` entry doesn't count), refusing a cycle or a ref to nothing declared, and compares each key by its shape: a scalar, a list that grows or adds, a map per key, secrets by name (all of them with `--update-secrets`), a local file by its text against the document's, a link against the target's id. A local directory (`local: "directory"`, a script's `assets.directory`) is always synced: the plan shows `(sync)`, and the keys beside it (`assets.binding`) go with it uncompared, because the use case works out what changed. The front end lists the directory (`listDirectory`, symbolic links named so the use case can refuse them), and refuses a directory outside the project, the project itself, or one holding a file another key names (the script's `entry`). A new object is checked by decoding its create input, with stand-ins for what isn't made yet. Nothing is written.

`apply` runs each step's `create` with everything that's known, or `update` with only what changed, then sends the `late` entries that waited for later objects, one at a time. A generated output is made the first time something uses it, and once. Each create use case builds its document from what create answered (a database reads itself back, since its create answers only the id), and sets `made` on an `Incomplete` once its main object exists, so the engine reports the new id (written back to `bunny.jsonc`) before it fails.

**The front end** (`packages/config`) owns everything that is `bunny.jsonc`'s own: parsing with comments, the schema (built from the deploy blocks), environments and the rule that an environment never inherits an id, the env file, `${NAME}` substitution, paths that stay inside the project (`insideProject`), secrets that must be references, reading a local file, default names, and writing ids back. It hands the engine `Declaration`s: values by key, the id if there is one, and the name.

**Moving from the v0.x CLI.** The v0.x CLI (v0.25 and earlier) keeps a project in two places: a bunny.jsonc of version `2026-05-11` (one `app` block, one `sites` block, and, from its assets pull request BunnyWay/cli#336, one `scripts` block), and a link per kind in `.bunny/` (`app.json`, `site.json`, `script.json`, `dns-script.json`, `pullzone.json`, `storage.json`, `database.json`, `stream.json`, `dns.json`). This CLI reads neither.

- **The version check.** `parseConfig` checks `version` before the schema runs. An older version fails with a message that names `bunny migrate`; a newer one says to upgrade.
- **The `.bunny/` hint.** A command that finds no link in bunny.jsonc, but finds the v0.x CLI's link file for that kind, says `bunny migrate` moves it.
- **What `bunny migrate` does** (`cli/migrate.ts`, with the mapping in `config/migrate.ts`, which never reads the disk):
  - It builds one entry per object from the old blocks and the links. Ids come from either place.
  - An old-format file is written anew: comments are lost, and a note says so. A current file only gets the entries added, comments kept.
  - An object bunny.jsonc already links is skipped. A taken name gets a suffix.
  - It removes the `.bunny/` files it carried, and `.bunny/` itself once that's empty.
  - It asks first (`--force` skips the question, `--dry-run` only shows).
  - Import credentials the v0.x CLI saved (`$XDG_CONFIG_HOME/bunnynet/stream-import-credentials.json`, else under `~/.config`, per profile) are offered as connections (`cli/migrate-connections.ts`): the run's profile's, saved as `source:default` by the action `stream import connect` runs. One already saved is never replaced, no value is printed, and the old file stays as it is. They belong to the person, not the project, so this works outside one too.
- **What doesn't carry over** is noted, never dropped quietly:
  - an app's probes, its volumes, and endpoints other than a single CDN endpoint with one port (the app keeps them on the account);
  - allowed regions that aren't required;
  - a site's `keep: "all"`;
  - #336's `pullZones` list;
  - `dns.json`, since DNS zones aren't linked in bunny.jsonc.

  A site's `dir`, `build`, `spa` and `keep` do carry over: they're `fromLink` keys of `sites` entries, the defaults for `sites deploy` and `sites deployments prune`.

**Dry runs.** `bunny deploy --dry-run` prints the plan, then runs `apply` over the planning `Api` port and prints the requests it would send (`{ plan, writes, local }` as JSON), with `would write the id of storage.assets to bunny.jsonc` for each new id. A generated output reads as `<generated at deploy>`. The preview is best-effort: a create whose id is a string (a database) gets no placeholder, so it stops there, says so, and still exits 0.

## Codecs and serialization

Each boundary is its own step, owned by one place:

| Step         | Converts                          | Owned by                                                                                                                                 |
| ------------ | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Input        | Typed or sent input → typed input | The command's input codec, or the action's input Schema generated from the IR (`domain/src/generated/inputs.ts`): types, defaults, rules |
| Wire         | HTTP JSON ↔ resource values       | Generated client Schemas, or the IR's response Schema; typed per command (`catalogue/src/generated/responses.ts`)                        |
| Mapping      | Resource values → business object | `mapping.ts`, from the typed models, checked by the object's Schema                                                                      |
| Encoding     | Business object → document        | `Schema.encode` with the action's output Schema                                                                                          |
| Presentation | Document → text or JSON           | `packages/cli/src/output.ts`, or the MCP tool result                                                                                     |

`Option` and `Date` exist only between mapping and encoding, and brands only between decoding and encoding (an id's brand is a type, its value the same number). Nothing outside sees them, and nothing inside the domain sees JSON or an undecoded record: a handler gets the id and input the generated Schemas decoded, and a use case gets typed answers.

**Typed answers.** `generated/responses.ts` maps every command with a declared answer to what it answers with: the union of its client's 2xx response Schemas (`responseSchemas`), or, for an API without a client (Stream), a type built from the IR's JSON Schema. `run(command, …)` returns that type; `read(command, …)` also checks the answer against the Schema, so an answer that doesn't fit (from a fake in a test, a dry run's stand-in, or a client) is `ApiDrift`, as before. Two kinds of call still pass a Schema of the part they read, and the third argument says so:

- a command named at run time: a settings group's `read` and `update` come from the IR, so `settings/usecases.ts` reads them as records (`ResourceWire`) and picks the switch and value fields the IR names;
- a command whose spec declares no body although the API sends one (`pullzones.create`, in `undeclaredBodies`): `pullzones/mapping.ts`'s `CreatedPullZoneWire`.

The database client doesn't export its per-operation response Schemas, so its commands are typed by the client method's return type and `read` doesn't check them again (its client already has).

## Effects and layers

Services are Effect `Context` services, provided at the edge (the reader pattern):

```mermaid
flowchart LR
  uc["use case"] --> api["Api port"]
  uc --> files["Files port"]
  api --> live["apiLive<br/>generated clients"]
  api --> planning["apiPlanning<br/>dry runs"]
  api --> fake["apiFake, apiInMemory,<br/>apiReplay (tests)"]
  files --> flive["filesLive"]
  files --> fplan["filesPlanning"]
  files --> fmem["filesInMemory"]
```

- `Files` (`catalogue/files.ts`): a storage zone's files, addressed by the zone's host, name and password. `filesLive` is the generated storage client; `filesPlanning` records writes for dry runs; `filesInMemory` answers in tests.
- `Account` (`catalogue/account.ts`): the account's id, from `GET /user` (not in the specs), read once and cached. A script's assets zone is named from it.
- `Api` (`catalogue/api.ts`): the one port everything above the generated layer reaches the API through, business objects and deploy alike. `apiLive` runs catalogue commands over the generated clients; `apiPlanning` wraps another adapter for dry runs (reads through, writes recorded); `apiFake` and `apiInMemory` answer in tests.
- `Process`, `Git`, `Browser`, `Probe`, `Workspace`, `Sql`, `Web`, `LocalFile`, `Progress` and `Approval` (`domain/src/kernel/ports`): this machine, and HTTP APIs outside the catalogue. See "Local effects".
- The API clients, credentials and HTTP transport, built from the profile, flags or environment. `clientLayer` (`catalogue/operation.ts`) wraps whatever transport it's given with retries and a per-request timeout (`catalogue/resilience.ts`), so the CLI, both MCP servers and the Edge Script retry the same requests the same way, and a use case never retries an API call itself. What's safe to send twice is decided per request from its method, or for a POST or PATCH from the IR: every command at its path must be marked `idempotent` (from the overlay). Waits go through Effect's `Clock`, so tests run a sequence of 503s on a test clock without sleeping. A probe goes through the same transport and is retried the same way. Retrying is the HTTP layer's job only: `waitFor` polls for a state, it doesn't recover a failed request. A streamed body (a large file to Edge Storage) is never retried by it, since it can't be sent twice; its caller may put it again, which reads the file again. Its attempt's timeout is the usual one plus a second per 256 KiB of it (`MIN_UPLOAD_RATE`), so `--timeout` still bounds the wait for an answer but a large file isn't cut off mid-send.
- Terminal detection, prompting and the exit code.

A use case never builds a client, reads a flag or prints. Swapping a Layer is all a test needs.

## Local effects

Some of what a command does isn't bunny.net at all: it runs a build or a database shell, reads which commit a directory is at, clones a template, changes a project's `.env`, opens a browser, or waits until something outside our control is true (DNS resolving, a certificate issued, a video encoded, the edge serving a new deploy). These go through ports too, so a use case still never touches Node, a dry run still plans instead of acting, a test still fakes all of it, and an interface knows from the IR what an action needs before offering it.

```mermaid
flowchart LR
  uc["use case<br/>(domain)"] --> process["Process"]
  uc --> git["Git"]
  uc --> browser["Browser"]
  uc --> probe["Probe"]
  uc --> workspace["Workspace"]
  uc --> sql["Sql"]
  uc --> terminal["Terminal"]
  uc --> remote["Remote"]
  uc --> vault["Vault"]
  uc --> studio["Studio"]
  uc --> wait["waitFor<br/>(kernel/wait)"]
  wait --> progress["Progress"]
  wait -.->|"dry run"| plan["Planning:<br/>would wait for …"]

  process --> plive["processLive<br/>(cli, Effect's spawner)"]
  process --> pplan["processPlanning<br/>reads run, the rest recorded"]
  process --> pmem["processInMemory"]
  git --> gover["gitOverProcess<br/>(domain, over Process)"]
  git --> gmem["gitInMemory"]
  browser --> blive["browserLive<br/>(cli, the platform's opener)"]
  browser --> bplan["browserPlanning"]
  browser --> bmem["browserInMemory"]
  probe --> phttp["probeHttp<br/>(domain, any HttpClient)"]
  probe --> pmemp["probeInMemory"]
  workspace --> wlive["workspaceLive<br/>(cli, the safe writer)"]
  workspace --> wplan["workspacePlanning<br/>reads pass, changes recorded"]
  workspace --> wmem["workspaceInMemory"]
  sql --> slive["sqlLive<br/>(cli, libSQL over fetch)"]
  sql --> splan["sqlPlanning<br/>reads run, writes recorded"]
  sql --> smem["sqlInMemory"]
  terminal --> tlive["terminalLive<br/>(cli, exec WebSocket, raw mode)"]
  terminal --> tplan["terminalPlanning<br/>picks run, no session"]
  terminal --> tmem["terminalInMemory<br/>a scripted container"]
  remote --> rlive["remoteLive<br/>(cli, SSH and SFTP, ssh2)"]
  remote --> rplan["remotePlanning<br/>lists pass, the rest recorded"]
  remote --> rmem["remoteInMemory<br/>a scripted sandbox"]
  vault --> vlive["vaultLive<br/>(cli, OS keychain over Process, else a 0600 file)"]
  vault --> vplan["vaultPlanning<br/>reads pass, saves recorded"]
  vault --> vmem["vaultInMemory<br/>(tests; vaultWith: one run's)"]
  progress --> prlive["progressLive<br/>(cli, stderr)"]
  progress --> quiet["default: quiet<br/>(MCP, tests)"]
```

| Port        | For                                                                                                                                | Live adapter                                                                                                                       | Dry run                                                                                                  | Tests                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `Process`   | Running a program: args, env, cwd, captured or shown output                                                                        | `processLive` in `cli/local.ts`, over Effect's spawner                                                                             | `processPlanning`: a `readOnly` program runs, others recorded                                            | `processInMemory`                                              |
| `Git`       | The repository a directory is in (root, HEAD sha, dirty); `clone --depth 1` a template, `init` a repository                        | `gitOverProcess` (domain): `git rev-parse`, `git status`, `git clone`, `git init`                                                  | `gitPlanning`: reads run, `would run \`git clone …\`` recorded                                           | `gitInMemory` (a clone can write a template's files)           |
| `Browser`   | Opening an `http(s)` URL for a person                                                                                              | `browserLive` in `cli/local.ts`: `open`, `xdg-open`, `start`                                                                       | `browserPlanning`: `would open …`                                                                        | `browserInMemory`                                              |
| `Probe`     | A public URL's status and headers (never its body)                                                                                 | `probeHttp` (domain), over the run's `HttpClient`                                                                                  | The live one: a probe only reads                                                                         | `probeInMemory`                                                |
| `Workspace` | Files in the working directory while an action runs: a clone's files, a project's `.env`                                           | `workspaceLive` in `cli/local.ts`, over the safe writer (`private` files 0600)                                                     | `workspacePlanning`: reads pass, `would write …`/`would remove …`                                        | `workspaceInMemory`                                            |
| `Sql`       | Statements on a Bunny Database, by its id: one at a time, or a batch in one transaction                                            | `sqlLive` in `cli/sql.ts`: resolves the URL, mints a 30-minute token, libSQL over fetch                                            | `sqlPlanning`: `readOnly` statements run, others recorded                                                | `sqlInMemory` over an engine (`node:sqlite` in CLI tests)      |
| `Web`       | A request to an HTTP API the catalogue doesn't cover (Stream's TUS endpoint, a video platform an import reads)                     | `webHttp` (domain), over the run's raw transport (not the catalogue's retrying client), 30 s per request unless the request says   | `webPlanning`: GET, HEAD and `readOnly` requests are sent, others recorded as `would …` and answered 204 | `webInMemory`                                                  |
| `LocalFile` | A local file a `local: "ranges"` or `"directory"` field names: a byte range, a stream, or its SHA-256 as it's read                 | `localFileLive` in `cli/local.ts`: reads at a position, streams, hashes with `node:crypto` as it reads                             | The live one: it only reads                                                                              | `localFileInMemory` (records each range)                       |
| `Terminal`  | A person's terminal and a session in a running container (`apps console`): picks, output, and a session's frames both ways         | `terminalLive` in `cli/terminal.ts`: the exec request, Node's `WebSocket` (token as the first frame), raw mode, SIGINT, resizes    | `terminalPlanning`: picks still asked, `would open a shell in …`, no session                             | `terminalInMemory` (a scripted container and person)           |
| `Remote`    | A sandbox's shell and files (`sandbox exec`, `ssh`, `files`): a command's exit code and output, a shell, a listing, a copy         | `remoteLive` in `cli/remote.ts`: the app's Anycast address and token, `ssh2`, host keys pinned per app                             | `remotePlanning`: listings pass, `would run …`, `would copy …`                                           | `remoteInMemory` (a scripted sandbox and this machine's files) |
| `Vault`     | Connections to other services saved on this machine, by `source:name`: save, read (values `Redacted`), list (never values), remove | `vaultLive` in `cli/vault.ts`: the OS keychain through `Process` (secret on stdin), else `~/.config/bunny/connections.json` (0600) | `vaultPlanning`: reads and lists pass, `would save …`/`would remove …`                                   | `vaultInMemory`; `vaultWith` holds one run's                   |
| `Studio`    | A web page over a Bunny Database, served on this machine (`db studio`)                                                             | `studioLive` in `cli/studio.ts`: resolves the address and token as `Sql` does, `@bunny.net/database-studio` on 127.0.0.1           | `studioPlanning`: `would serve …`, no token made                                                         | `studioInMemory`                                               |
| `Progress`  | What a wait reports while it waits                                                                                                 | `progressLive` in `cli/local.ts`: lines on stderr when watched                                                                     | The same                                                                                                 | `progressRecorder`                                             |
| `Approval`  | A yes before a large change that destroys nothing (`confirms`), asked by the use case once it knows how large                      | `approval` in `cli/confirm.ts`: asks at a terminal, yes with `--force`; with neither, the run is refused before it starts          | Always yes: the client asks the person                                                                   | Yes, unless provided                                           |

The rules each port keeps:

- **A child never inherits the CLI's credentials.** `processLive` builds the child's environment from the CLI's without `BUNNYNET_API_KEY` or `BUNNY_API_KEY` unless the request says `credentials: true`; what a request sets in `env` is always passed. A build script or a package's install hook doesn't see the account key unasked. `credentials: "stdin"` hands the run's key to the child on its standard input and nowhere else (`docker login --password-stdin`), set by the CLI from the run's credential (`RunCredential`), so the use case never holds it and it's never an argument a plan or `ps` shows. A non-zero exit is a result, not a failure; not being able to start (not installed) is `ProcessFailed`, with a hint. `io: "stream"` shows the child's output on stderr, so stdout stays the command's text or JSON.
- **Only `http(s)` URLs are opened**, by every `Browser` adapter, so a URL built from an API answer can't become a local file or program.
- **A probe carries nothing it wasn't given.** No key, no trace headers, no cache, redirects not followed (a redirect's own headers are the answer), 4 seconds at most. It isn't `Api`, which is the account's API with the account's key.
- **The workspace never leaves the working directory.** Every adapter refuses an absolute path, a drive letter or `..`, so a directory named by a flag or an answer can't reach the rest of the machine; writes are atomic and never through a symbolic link out of it.
- **A database token never reaches a use case.** `Sql` takes a database id; the CLI's adapter reads the database, refuses one that isn't encrypted in transit, and mints a token through the API (`full-access`, or `read-only` when every statement is `readOnly`), caching it per run. The token is never printed, logged or put in a result, and a child process never sees it. An action marked `byAddress` can be given the address and a token instead (`--url`, `--token`, `.env`): the CLI holds them in `RunDatabase` for its adapter, so they're in no input, plan or result either, and the use case still gets an id (the address's host when that's all there is).
- **A web request carries only what it was given.** No account key, no trace headers, no cache. Its timeout is its own (`timeout` on the request, else 30 s), not `--timeout`: a TUS chunk (16 MB, at most 64 MB) gets 10 minutes, and a chunk that fails resumes from the server's offset, so a large upload never rides one long request. A source's 401/403 is a `CommandInputError` naming that source's credentials, never bunny.net's login hint.
- **A console session's token never reaches a use case.** `Terminal.open` takes the app, pod and container; the CLI's adapter asks for the session and holds its URL and token, sends the token as the socket's first frame, and never logs, prints or returns either.
- **A sandbox's agent token never reaches a use case.** `Remote` takes the app and the sandbox's name; the CLI's adapter reads the token from the app, uses it as the SSH password and nothing else, and pins the host key before sending it. A remote command never gets the account key.
- **A connection's values never leave the use case.** `Vault.read` answers `Redacted`; an adapter (`imports/usecases/`) uses them for the source's headers and signatures and keeps them; results, plans, failures and `--verbose` hold the connection's name and field names only. The live adapter hands the keychain a value on standard input (`ProcessRequest.input`), never as an argument. On macOS it's `security -i` reading `add-generic-password … -X <hex>`, then `find-generic-password` (without `-w`) to check it landed, since `security -i` exits 0 regardless; on Linux `secret-tool store`, which reads the secret from stdin. Windows has no built-in keychain program that takes a secret that way (`cmdkey` wants it as an argument), so it uses the file. Elsewhere, when the keychain refuses (no session bus, `secret-tool` not installed), or with `BUNNYNET_CONNECTION_STORE=file`, the values go in the index file, written 0600 through the safe writer. The index (`$XDG_CONFIG_HOME/bunny/connections.json`, else `~/.config/bunny/`) lists every connection, so listing never touches the keychain, and says which store holds it. No native module: the CLI is bundled into single binaries.
- **Git never claims a sha it can't vouch for.** A status git couldn't give counts as dirty; no repository, no commit or no git at all is none.
- **The studio stays on this machine.** `Studio` takes a database id and a port and answers a URL. The adapter listens on 127.0.0.1 only, keeps the database's token, and gives the page a session token of its own. `@bunny.net/database-studio` comes from the workspace: it isn't published, so the bundle is how it ships.
- **An import source is a library's.** What another video platform's API looks like lives once, in `@bunny.net/stream-import-<source>`, which people building their own import use too. The domain takes it from the workspace, so a fix reaches the CLI and the package together. `imports/usecases/packaged.ts` runs a package's adapter with a `fetch` that goes through `Web`, so timeouts, retries, notes, failures and dry runs stay the CLI's; the resuming, confirming and tagging are the CLI's too, never the package's engine. Only a package that runs without Node or its engine may be taken (`@bunny.net/stream-import/source`, not `@bunny.net/stream-import`). Vimeo is the first; the other sources still have their own adapter here.

**Waiting** is one helper, `waitFor` in `kernel/wait.ts`, so every wait behaves the same: it polls an effect until a predicate holds, pausing longer each time (`interval`, times `backoff`, up to `maxInterval`), and fails with `WaitTimedOut` after `timeout`, saying what it waited for, how long, how many tries and what it last saw. `minimum` holds it until a time has passed even once ready (a rule reaching every node). It reports `Started`, each `Polled` try and `Finished` through `Progress`, which the CLI shows on stderr and MCP leaves quiet. In a dry run (`Planning` set by the interface) it polls nothing: it adds `would wait for …` to the plan and answers none. Time comes from Effect's `Clock`, so tests run it on `instantClock`, whose sleeps return at once and are recorded. A poll that can hang bounds itself (the probe's 4 seconds); the timeout is checked between tries, not raced.

**Declared in the IR.** An action says what it needs as data, `needs: ["git", "probe"]`, and the generator adds `local-files` for a `local` field (it's never written by hand). Every action naming one handler must need the same, because the handler is typed by it: `ActionTypes` carries each handler's `needs`, and `Handlers` lets its use case reach only `Api`, `Files` and the ports those open. `sites.deploy` may read git and probe; `storage.create` reaching `Process` doesn't compile (`handlers.test.ts`). Deploy's read and generated-output handlers get bunny.net's ports only. The reference docs list each action's needs.

**What each interface offers.**

| Capability    | CLI | MCP (stdio, HTTP, Edge Script) | Why                                                                                                           |
| ------------- | --- | ------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `local-files` | yes | no                             | The server has no files of the agent's, and a site's bytes don't belong in tool arguments                     |
| `process`     | yes | no                             | Running programs for an agent is a shell, and an agent with a shell runs the CLI                              |
| `git`         | yes | no                             | No repository of the agent's                                                                                  |
| `browser`     | yes | no                             | No person at the server                                                                                       |
| `workspace`   | yes | no                             | The working directory is the agent's machine, not the server's                                                |
| `probe`       | yes | yes                            | Any server can read a public URL (`probeHttp` over the call's client)                                         |
| `sql`         | yes | no                             | Rows of a customer's database would go to the agent's model provider (see "Bunny Database")                   |
| `web`         | yes | yes                            | Any server can call an HTTP API with what the call gives it (`webHttp`)                                       |
| `terminal`    | yes | no                             | A shell in a customer's container is not a tool call, and there's no terminal at the server                   |
| `remote`      | yes | no                             | A sandbox's shell and files are the agent's own tools' job; a sandbox's output would go to the model provider |
| `vault`       | yes | stdio only                     | The connections are the person's, on their machine: the stdio server runs there, a remote one never does      |
| `studio`      | yes | no                             | A page over a customer's rows, for a person's own browser                                                     |

MCP mounts an action only if it offers everything the action needs and the action takes no secret field: `discovery` lists each action's `machine` needs (those outside the IR's `REMOTE_CAPABILITIES`) and whether it `takesSecret`, and `offeredWith(entry, extra)` says whether a server whose host offers `extra` can run it. An action it can't run is no tool, and `bunny_search`, `bunny_describe` and `bunny_run` skip it too. MCP's ports (`Options.ports`, or the live ones) give `Process`, `Git`, `Browser`, `Workspace`, `Sql`, `LocalFile`, `Terminal`, `Remote`, `Vault` and `Studio` as `localUnavailable`, which dies if anything reaches them, and a real `Probe` and `Web`. The CLI offers all of them, live, and swaps in the planning adapters for `--dry-run`.

The one capability a host adds is `vault`, explicitly: `Options.local = { vault }` hands the server a `Vault` layer, which offers `vault` to discovery and goes over `localUnavailable`'s. Only `bunny mcp` over stdio passes it (the CLI's live vault, over its own `Process` and files): it runs on the person's machine, so `stream import start`, `preview` and `connections list|remove` are tools there, naming a connection the person saved, and `connect` isn't (it takes the credentials). `bunny mcp --http` and the Edge Script pass nothing, so they offer none of them, and the Edge bundle has no vault code beyond the port's name. Everything else of this machine stays off every transport: the agent asking has a shell. `tools.test.ts` covers both sides.

**Where a mostly-local command lives.** If it touches bunny.net at all, it's a business-object action like any other: data in the overlay with `needs`, a use case in `packages/domain` over the ports. The local part (run the build, read git, wait for the edge) is in the use case, so its dry run and tests come free and MCP knows not to offer it. Only what is entirely about the terminal, with no account behind it (`bunny login`'s browser flow, shell completions), is CLI code, in `packages/cli`, and it reaches the machine through the same ports and their live adapters (`withLocalEffects`): login opens the dashboard through `Browser`. A use case never spawns, fetches or opens anything itself; `boundaries.test.ts` keeps Node, `HttpClient` and the clients out of it.

**Two ways to files: `local-files` and `Workspace`.** Reading what an action is given is the interface's job, done before the action runs: a `local: "file"` field arrives read, as `LocalFiles` (a script: small), through Effect's own platform `FileSystem` in `cli/object-local.ts`; a `directory` arrives listed (`{ path, files: [{ path, size }] }`) and a `ranges` file stat'ed (`{ path, name, size }`), and the use case reads them through `LocalFile` when their turn comes, so nothing large is ever in memory whole. An upload (`uploadBody`) reads a file of up to 4 MB whole and streams a larger one into `Files.put` (`StreamedBody`, sent with its `Content-Length`); hashes are taken as the file is read. What an action hands back to save (`writes`) is written after it. A dry run reads nothing: `filesPlanning` records sizes and never runs a streamed body. A use case that has to look again, or change files, while it runs uses `Workspace` (`needs: ["workspace"]`): `scripts init` removes the history a template's clone left and edits its `.gitignore`; `scripts env pull` merges into the `.env` already there, readable by you only. A `local` field's default can come from the project's link: `scripts deploy` with no file uploads the `entry` the linked bunny.jsonc entry names.

**Linking a new project.** An action with `link` writes its result's id into the object's bunny.jsonc section; with `linkIn`, into the bunny.jsonc of the directory its result names (`scripts init --create` links the project it just made, not the one it ran in). Two objects taking the same id share a section (`scripts` and `scripts env`), so both find the same linked script.

**Interface commands on the same contract.** `bunny api`, `bunny open` and `bunny docs` have no business object behind them, so they're small commands in `packages/cli`, on the contract every command keeps:

- `bunny api <method> <path>` sends a raw request through the runtime executor the generated clients use (`catalogue/raw.ts`), with the run's credential and transport: the key is sent and redacted the usual way, `--verbose` traces with secrets withheld, a failure is an `ApiFailure` and prints as one. The path must stay on the API's origin, so the key never goes elsewhere. A write is destructive (asks, or needs `--force`), `--dry-run` prints the request. It's not an MCP tool: a raw request would skip what keeps an agent safe (tool groups, hidden operations, secrets kept out of answers, per-operation destructive hints).
- `bunny open` and `bunny docs` read where a product lives from the IR (`GroupMeta.docs` and `.dashboard`, `IdBrand.dashboard`, all overlay data), pick what bunny.jsonc links or what's named, and open it through `Browser`. They print the URL instead with `--print`, JSON output, or where `BrowserReach` says a browser wouldn't reach the person.

## Where new code goes

| You want                                                                                             | Put it in                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A new endpoint                                                                                       | Nothing: `pnpm generate` picks it up from the spec                                                                                              |
| A new API (another product's spec)                                                                   | `SPECS` in `generator/specs.ts`; see "Adding an API" below                                                                                      |
| A better command name, flag, default view, prompt, or settings group                                 | The product's file in `generator/overlay/`                                                                                                      |
| Letting people give a name where an id goes                                                          | `idLookups` in the owning product's file in `generator/overlay/`                                                                                |
| A business object's fields, questions, rules, env, or what it replaces                               | `objects` in the product's file in `generator/overlay/`                                                                                         |
| A long table or template a handler takes (a Dockerfile, a DNS preset, a code snippet)                | A plain file in `generator/overlay/content/<product>/`, read by the product's file                                                              |
| Another front end (docs, an SDK, a Terraform provider)                                               | A generator that reads `@bunny.net/ir/data`, like `generator/docs.ts`                                                                           |
| A spec gap (missing body, odd field)                                                                 | The product's overlay file, plus a report                                                                                                       |
| Something people reason about across several resources                                               | A business object: data in the overlay, handlers in `packages/domain`                                                                           |
| A change that takes several API calls (a zone and the pull zone serving it)                          | A use case on a business object                                                                                                                 |
| Running a program, using git, opening a browser, probing a public URL, changing files in the project | `needs` on the action in the overlay, and the use case over the local ports (`kernel/ports`)                                                    |
| Waiting until something is true (DNS, a certificate, the edge)                                       | `waitFor` (`kernel/wait.ts`) in the use case, polling through a port                                                                            |
| A new kind of local effect                                                                           | A port in `domain/src/kernel/ports` (planning and test adapters there), its live adapter in `packages/cli/src/local.ts`, a capability in the IR |
| A command with no account behind it at all (`login`, completions)                                    | `packages/cli`, reaching the machine through the same ports                                                                                     |
| A request no command covers yet                                                                      | `bunny api` today; a name in the overlay (or a business object) when it's worth a command                                                       |
| Where a product's docs or dashboard pages are                                                        | `docs` and `dashboard` on its group, and `dashboard` by id brand, in the product's overlay file                                                 |
| A new section in `bunny.jsonc`                                                                       | A `deploy` block on the business object, with a read handler                                                                                    |
| A new way of showing or delivering results                                                           | An interface (`packages/cli`, `packages/mcp`)                                                                                                   |

If you're writing a command handler by hand, stop and check which row above it belongs in.

## Adding an API

Each product's API is one pinned spec, `specs/<name>.json`, and one entry in `SPECS` in `generator/specs.ts` (its published URL, and its generated client if there is one). Its commands land in the same IR as the others, named by its own file in the overlay.

1. Download the spec to `specs/<name>.json` (`pnpm generate --fetch` keeps it fresh from then on) and add it to the source table in [spec-procedure.md](spec-procedure.md).
2. Add it to `SPECS`. With a published `@bunny.net/api-client-effect-v4-<name>`, give its package and service: `operations.ts` maps each command to its typed method, and `tsc` checks them. Without one, leave `generated` out: the generic executor runs its commands (below).
3. Add it to `PINNED` in `scripts/lint-specs.ts` and run `pnpm lint:specs`. Errors the team has to fix go in the baseline with `--update-baseline`; tell them.
4. Name it in the overlay: create `generator/overlay/<name>.ts` (`export const overlay: ProductOverlay = { … }`, with a header naming the owning team and the spec), add it to `products` in `generator/overlay/index.ts` and give it a line in `.github/CODEOWNERS`. Then map its tags to a group in `groups`, name every operation in `commands` (the generator fails on one named only by its summary; list any you need time for in `unnamed`), hide what isn't for managing anything in `hidden`, give its main models a `views` entry, and mark secret fields. If its paths name a resource another spec already has a brand for (Stream's `/library/{libraryId}` is core's `VideoLibraryId`), join them in `idAliases`. The generator fails on any name the spec doesn't have.
5. Run `pnpm generate`. It fails if two inputs of one operation would become the same flag, or an input would take one of the CLI's own flags (`--dry-run`, `--output`): rename it in the product overlay's `flags`. `every-command.test.ts` then shows `--help` for every mounted command, so a clash can't ship as a command that crashes. Then run a read-only command against the real API. A shape the spec doesn't describe fails as drift: fix it in the overlay (`undeclaredNulls`, `undeclaredSecretFields`, `undeclaredBodies`) and report it upstream.
6. Add one scenario per new building block to `scenarios.test.ts`. Commands built like the existing ones need none.

**An API without a generated client** (Stream, today) runs through `catalogue/generic.ts`. The generator writes what a client would have known into the IR: the API's base URL and how its key is sent (`operations.apis`, from the spec's security scheme), which operations are public (`anonymous`), each answer's JSON Schema (`response.schema`), and bodies that are a file's bytes (`body.contentType`, sent with `--file`). The executor builds the operation descriptor a generated client would have and hands it to the same runtime executor (`@bunny.net/api-client-effect-v4-runtime`), so requests, key redaction and failures are the same. Answers are decoded with Effect Schemas built from the IR's JSON Schema, so a body that doesn't fit is `ApiDrift` here too. Objects stay open and enums aren't enforced, as with the generated clients. When a client is published, add its package to `SPECS` and the commands move to it with no other change.

**An API with a key per resource.** Stream authenticates with the video library's API key, not the account key. `resourceKeys` in the overlay says so: the path parameter that names the resource (`libraryId`), the read command that answers with its key (`stream.libraries.get`) and the field (`ApiKey`). The generator checks the field is in that command's response and in `secretFields`, and that every non-public operation has the parameter, branded the same as the read command's id (`VideoLibraryId` on both sides), so the key read is always the resource's own. At run time the key is read once per resource and account credential with the account key, held `Redacted`, sent in place of the account key, and read again once if a remembered one is refused (it was rotated). People and agents only ever need the account key; the key itself is never printed, traced or shown to an agent.

## Adding a business object

If it's a group of settings on one resource (switches, values or both), add a `settings` entry to the overlay and stop: the generator spells it out and the `settings.*` handlers run it (see "Settings groups"). Otherwise:

1. Declare it in `objects` in the owning product's file in `generator/overlay/` (`storage.ts`, `scripts.ts`; one built on several products, like `sites.ts`, gets its own file): path, id (a brand name and, if it can be picked, where from), its `invariants`, and each action's fields (with `default`s), questions, rules (or an invariant by name), `env`, `secrets`, `replaces`, and the names of its handler and output. Use data wherever the table in "The IR" allows; name a handler only for what data can't say, and leave a comment saying why. A field or rule another object already declares is imported from its file, not copied (`sites.ts` takes `tierField` and `SSD_REGION` from `storage.ts`), and one written twice in a file is a const. Leave out what the overlay fills in (`resolveObject` in `generator/overlay/merge.ts`): a field's `flag` when it's the key in kebab case, and an action's `fields` when it takes none. A long table or template the handler takes as `args` (Dockerfiles, presets, snippets) is a plain file in `generator/overlay/content/<product>/`, read with `content.ts`, not TypeScript; `objects.test.ts` decodes every action's `args` with its handler's Schema, so a mistake there fails `pnpm check`.
2. Run `pnpm generate`. It checks the declaration against the commands (listings, fields in clauses, defaults, invariants, what `replaces` names) and writes it into the IR, the reference docs and `domain/src/generated/inputs.ts`: the action's input Schema and type (`ThingsCreateInput`), and its handler's entry in `ActionTypes`.
3. Create `packages/domain/src/<name>/` with `model.ts`, `mapping.ts`, `usecases.ts` and `index.ts`.
4. In `model.ts`, write the Schema with branded ids, and the invariants as `Schema.check` filters: the IR's by name (`firstProblem([invariants["things.rule"]], thing)`), plus the ones clauses can't say. Literal types the overlay declares (a choice's values) come from `generated/inputs.ts`, not a second list.
5. In `mapping.ts`, build the object's encoded form from the typed models `read` returns (the generated client's types, `Pick`ed to what you read).
6. In `usecases.ts`, read and change through the `Api` port: `read("things.get", { params: { id } })` is typed and checked; pass a Schema only for a command named at run time or one whose spec has no body. Take the generated input type, not a record. Run independent reads concurrently. A change that stops part-way fails with `Incomplete`, saying what exists.
7. In `index.ts`, export `handlers`: the outputs, actions, choices and rules the declaration names, typed by the generated Schemas. Add them to `mergeHandlers` in `src/index.ts`. A handler is the use case applied to what it's given, no parsing:

   ```ts
   export const handlers: Handlers = {
     outputs: { Thing },
     actions: {
       // id: ThingId, input: ThingsCreateInput, both decoded, defaults filled in, rules checked.
       "things.create": (_, __, input) => createThing(input),
       "things.status": (_, id) => readThing(id),
     },
   };
   ```

8. Test it over `apiInMemory`: one test per invariant, one for the happy path with an inline snapshot of the encoded document.

The CLI commands, MCP tools, prompts, output contract and reference page come with it.

## Testing

Which test to write for which change, the generator checks, and what each test level covers are in [testing.md](testing.md). One scenario covers each building block; a new generated command or business object reuses them.

## Decisions

These came out of review and are settled:

- **DDD applies to business objects, and resources are generated.** APIs are for resources, and the domain models the business objects built from them. The API's resources stay generated from the spec.
- **Modelling doesn't mean writing by hand.** Business objects are declared once, as data in the IR, and every interface derives from them. Code is for behaviour data can't express, registered by name.
- **One IR, many generators.** The specs are an input, not the model. Everything a front end needs is in the versioned IR, so a new front end reads it instead of the specs or our TypeScript.
- **Codecs are separate from serialization**, one step per boundary, as in the table above.
- **Typed at every boundary, from the IR.** A handler gets the id and input the generated Schemas decoded (defaults filled in, rules checked) and a use case gets typed answers, so the domain never re-parses a record. A rule is stated once in the IR and checked from that entry wherever it applies.
- **Commands don't mix concerns.** Every command runs the same stages, and each stage does one thing.
- **Functional core, layered shell.** Pure functions in `model.ts`, effects in use cases, services as Layers provided by the interfaces.
- **This machine is ports too.** Programs, git, a browser and probing a public URL go through ports with planning and test adapters, an action declares which it needs in the IR, and an interface offers only what it can provide. Waiting is one kernel helper.
- **Credentials are the interface's.** `bunny login`, `logout`, `whoami` and `config` are about this machine, not an API resource, so they live in `packages/cli` and aren't MCP tools: an MCP connection brings its own key. Profiles stay in the current CLI's `~/.config/bunnynet.json`, in its format, and are chosen per run (`--profile`, `BUNNYNET_PROFILE`), never saved as "current", so both CLIs always agree on which account a command acts on.
- **`bunny api` is the CLI's alone.** It's on the same runtime, credential, redaction and failure contract as every command, but an MCP tool sending any request would bypass tool groups, hidden operations and secret shaping, so agents get the generated tools (and `bunny_run`) instead.
- **A session's state is the interface's.** What `db shell` keeps while a person types (the output mode, masking, timing, the last statement) and between runs (history, saved views) isn't about the database, so it's in `packages/cli` (`session.ts`, `session-files.ts`), named by the action's `session` in the IR, and a use case only ever runs one entry. Those files are in the CLI's config folder, outside the working directory, so `Workspace` can't reach them and doesn't need to: the CLI uses Effect's `FileSystem`, as it does for profiles, rather than a new port.
- **A project points at its objects through `bunny.jsonc`, never `.bunny/`.** One file holds every id a project uses, by name and per environment. An entry with an id is the default for every action that takes one, whether or not `bunny deploy` manages that kind of object (a site's section only links). Linking writes an entry; there's no second place for ids to disagree with.

## Next

- **Brands for ids in bodies and responses.** Path parameters are branded; a body field like `StorageZoneId` and the `Id` in a generated response are still plain numbers, so a use case brands them with `idFrom`. The spec could say which fields are ids (an `x-id` extension), and the generator brand those too.
- **Typed undeclared bodies.** `undeclaredBodies` could name the model the API really sends (`pullzones.create` → `PullZoneModel`), so `read` types and checks it like any other answer instead of taking the caller's Schema.
- **Stand-ins from the response Schema.** A dry run's stand-in has the fields the request set. Building it from the generated response Schema's defaults would let use cases that branch on API-filled fields plan the same path as a real run.
