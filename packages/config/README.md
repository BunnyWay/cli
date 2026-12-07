# @bunny.net/config

> **Experimental**: the `bunny.jsonc` format is extremely experimental and can change at any time, including in patch releases.

Shared Zod schemas, inferred types, JSON Schema, and API conversion functions for `bunny.jsonc`, the single bunny.net project config file. It holds an optional `app` block (Magic Containers), an optional `sites` block (static sites) and an optional `scripts` block (Edge Scripts); all are optional, so a file with any of them validates.

## Installation

```bash
bun add @bunny.net/config
```

Requires `@bunny.net/openapi-client` as a peer dependency (for API type definitions used by conversion functions).

## Example `bunny.jsonc`

```jsonc
{
  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",
  "app": {
    "name": "my-app",
    "scaling": { "min": 1, "max": 3 },
    "regions": {
      "allowed": ["EU-West", "US-East"],
      "required": ["EU-West"],
    },
    "containers": {
      "web": {
        "image": "nginx:latest",
        "endpoints": [
          {
            "type": "cdn",
            "ssl": true,
            "ports": [{ "public": 80, "container": 8080 }],
          },
        ],
      },
    },
  },
}
```

The `$schema` property enables editor autocompletion and validation.

## Schemas and Types

Zod schemas define the config structure. Types are inferred from schemas (single source of truth).

| Schema                  | Type              | Description                                                                                |
| ----------------------- | ----------------- | ------------------------------------------------------------------------------------------ |
| `BunnyConfigSchema`     | `BunnyConfig`     | The whole file; `app`, `sites`, `scripts` all optional                                     |
| `AppConfigSchema`       | `AppConfig`       | The `app` block: name, scaling, regions, containers                                        |
| `SiteConfigSchema`      | `SiteConfig`      | The `sites` block: `name`, `dir`, `build`                                                  |
| `ScriptsConfigSchema`   | `ScriptsConfig`   | The `scripts` block, strict: `id`, `name`, `type`, `main`, `engine`, `pullZones`, `assets` |
| `BunnyAppConfigSchema`  | `BunnyAppConfig`  | `BunnyConfigSchema` narrowed to require an `app` block                                     |
| `ContainerConfigSchema` | `ContainerConfig` | Container: image, env, probes, etc.                                                        |
| `EndpointConfigSchema`  | `EndpointConfig`  | CDN or Anycast endpoint                                                                    |
| `VolumeConfigSchema`    | `VolumeConfig`    | Persistent volume mount                                                                    |
| `ProbeConfigSchema`     | `ProbeConfig`     | Health check probe (http/tcp/grpc)                                                         |

`BunnyConfigSchema` is the permissive root. It carries a `scripts` block without judging it, so the apps and sites commands keep the block when they save and cannot fail on it. `BunnyConfigDocumentSchema` is the root with the strict `scripts` block, and the generated JSON Schema is built from that one (`jsonSchemaText()`; a test compares it with `generated/schema.json`). `BunnyAppConfigSchema` is the root with `app` required, used by the apps commands and the API conversion functions.

`decodeScriptsConfig(text)` reads the `scripts` block from the file's text: `none` when the file has no such block (nothing else of the file is judged then), the typed block, or a list of issues. An issue is a code, a path and what was expected, never a sentence that quotes the file; the caller words it. A file that does not parse whole is refused; `scripts`, `version` or a key inside the block written twice is an issue; and `version` must be one of `KNOWN_VERSIONS`. Nesting deeper than the parser can follow is the issue `too-deep`, and so is a block the parser read whose value is nested too deep to walk: neither reader throws on a depth.

`scripts.pullZones` is a list of the script's pull zones, each a strict `{ id, name }` with at least one of the two: an entry with an `id` is the zone that id names, and a `name` beside it is a label; an entry with a `name` alone is a zone to create under that name. No id is listed twice, and no name twice among the entries without an id. `scripts.assets` is strict too: `directory` (required), `binding` (the storage zone's name) and `uploadMode`, which has one value, `"in-sync"`. An issue inside the list spells the entry with its index, counted from 0: `scripts.pullZones[1].id`. A key written twice is looked for inside each entry and inside `assets` as well.

Every `bunny scripts` command decodes the block with `decodeScriptsConfig`, the two keys included; `bunny scripts deploy` is the one that acts on them. `deploy --force` writes `pullZones` with `recordPullZone`, below; `bunny scripts create` and `bunny scripts init --deploy` write it with `withCreatedScript`, further down, and `bunny scripts init` removes a template's with `withoutTemplateRecords`.

`recordScriptId(text, id)` answers the text with `"id": <id>` added as the first key of its `scripts` block, or nothing when that cannot be done (no block, an `id` already there, a text that does not decode, or a `/* comment */` that opens on the block's first line and closes below it). It makes one insertion and runs no formatter: comments, indentation, line ends and a byte-order mark stay as they are. `isRecordingOf(original, edited, id)` is its law as a predicate: the same file, that id, and one inserted run that is the id and nothing else. `recordScriptId` only answers a text that satisfies it. `scripts.name` and `scripts.type` are what `bunny scripts deploy --force` creates a script with when the block has no `id`, and what `bunny scripts create` takes as its defaults there.

`removeScriptId(text, id)` is the reverse: the text with the `id` of its `scripts` block taken out, or nothing when that cannot be done (the block's `id` is not `id` or it has none, the text does not decode, or a comment sits between the id and the comma that would go with it). It makes one deletion at one place: the property, the comma that goes with it and, when the property has a line to itself, that line. No formatter runs, and the block stays, also when the id was its only key (`"scripts": {}`). It undoes `recordScriptId`: `removeScriptId(recordScriptId(text, id), id)` is `text`. `isRemovalOf(original, edited, id)` is its law as a predicate: the original names that id, the edited text names none, the file's value is the same apart from `scripts.id`, and the two texts differ by one deleted run that is `"id": <id>`, at most one comma and white space. `removeScriptId` only answers a text that satisfies it. `bunny scripts delete` uses it to take a deleted script out of the project's file. Both functions never throw.

Two more edits record a pull zone, each with its law, and each makes one insertion, runs no formatter and never throws:

- `recordPullZone(text, { id, name? })` is for a block with no `pullZones` key or an empty list. It adds `"pullZones": [{ "id": <id>, "name": <name> }]` as the last key of the block, or the entry alone inside the empty list; with no name handed in the entry is `{ "id": <id> }`. The name is written as JSON writes a string. It answers nothing when the list has an entry (it never appends), when the text does not decode (`"pullZones": null` included), or when the place cannot be used: a comment that follows the last key with no comma between them would come to follow the new key, so that text is refused. `isPullZoneRecordingOf(original, edited, zone)` is its law: the original lists no pull zone, the edited text lists exactly that one, the file's value is the same apart from `scripts.pullZones`, the two texts differ by one inserted run in one of those fixed forms (with at most one comma on each side and white space round it), and the JSON string reads as exactly the name handed in.
- `recordPullZoneId(text, index, name, id)` is for the entry at `index` that holds exactly that `name` and no `id`. It adds `"id": <id>` as the first key of that entry, placed as `recordScriptId` places a script's id. It answers nothing when there is no such entry, when it holds another name or has an id, or when another entry has that id. `isPullZoneIdRecordingOf(original, edited, index, name, id)` is its law: the entry held that name and no id, holds both afterwards, the file's value is the same apart from that entry's `id`, and the two texts differ by one inserted run that is `"id": <id>`, at most one comma after it and white space.

Each edit only answers a text that satisfies its law.

`bunny scripts create` and `bunny scripts link` record a script with one reader and one edit:

- `scriptsRootOf(text)` says what the root of a file says of its `version`, whether or not there is a `scripts` block (`decodeScriptsConfig` answers `none` for a blank file and for one with no block, and judges `version` only beside a block; whether there is a block is its to say). It answers `blank` (only white space and comments), `invalid` with the decoder's own issue (`syntax`, `too-deep`, `root-not-object`; `too-deep` also for a `version` that is not the known one and is nested too deep for its value to be handed over), or `object` with `version` (`known`, `missing`, or `unknown` with the value found, which is the file's own: escape it before printing; a `version` written twice is `unknown`).
- `withCreatedScript(text, { schema, id, name?, type?, zone? })` answers the text with the new script in it, in one of three forms. With no text: the whole text of a new file, `$schema` then `version` then `scripts`, two-space indented, with a line break at the end. With an object that has no `scripts` key: the block as the root's new last key; the file's `version` is not touched, so a file whose version is missing or unknown takes no block. With a block that has no `id`: the id, the name and the type as its first keys, where `recordScriptId` puts an id, and the zone where `recordPullZone` puts one. It answers nothing when that cannot be done: the text is blank or does not decode, the block has an `id` or one of the keys handed in (a `pullZones` with entries, for a zone), or a place an insertion would go cannot be used. Whether it can be done does not depend on the values handed in. No formatter runs on a file that exists, strings are written as JSON writes them, and it never throws.
- `isCreatedScriptInsertionOf(original, edited, created)` is its law: `edited` decodes to `original` plus exactly the keys handed in, with exactly those values, and every byte outside the inserted runs is as it was. `withCreatedScript` only answers a text that satisfies it.
- `withCreatedScript`'s `id` is optional: `bunny scripts init` records a project before any script exists, with `name` and `type` alone.
- `templateRecordsOf(text)` is the lenient reader of what a template's `bunny.jsonc` holds of its own account (`TemplateRecords`): every `scripts.id`, how many `pullZones` lists and zones, every `scripts.assets.binding` and every `scripts.name`, from every `scripts` the file writes, whether or not it decodes, and what blocks taking them out (`TemplateRecordsBlock`: a comment beside a key, a key written twice as the decoder reports it, `scripts` written twice, or a value nested too deep to walk). It answers nothing for a text that is not a JSONC object. Keys are matched by their decoded name, so an escaped `"id"` is `id`; the keys are reached by the section's fixed paths alone, and nothing recurses over the file's nodes. Each value is the file's own: escape it before printing.
- `withoutTemplateRecords(text, { name? })` answers the text with those records taken out (`TemplateRecordsRemoved`: the text and the runs taken out): every `scripts.id`, `scripts.pullZones` and `scripts.assets.binding`, and `scripts.name` unless it is the text `name`. It works on a root and one `scripts`, both objects, whether or not the section decodes; each key goes in one deletion, with its comma, and every other byte stays. It answers nothing when `scripts` is written twice or is not an object, a key of the section is written twice (in `assets` and the `pullZones` elements too), or a comment is beside a key to take out. It never throws.
- `isTemplateRecordsRemovalOf(original, removed, keep)` is its law: `removed.text` is `original` with exactly the reported runs taken out, every comment kept, the section's value without the records, and no record of an account left, neither in any `scripts` by `templateRecordsOf` nor where `decodeScriptsConfig` reads the section. `withoutTemplateRecords` only answers a text that satisfies it.

```typescript
import { BunnyConfigSchema, type BunnyConfig } from "@bunny.net/config";

// Validate a whole bunny.jsonc (app-only, sites-only, or combined)
const config = BunnyConfigSchema.parse(data);
```

## API Conversion Functions

Convert between local config format and the Magic Containers API:

```typescript
import { apiToConfig, configToAddRequest, configToPatchRequest } from "@bunny.net/config";

// API response -> local config
const config = apiToConfig(apiResponse);

// Local config -> API create request
const addRequest = configToAddRequest(config);

// Local config -> API update request (with existing app for diffing)
const patchRequest = configToPatchRequest(config, existingApp);
```

## Utilities

```typescript
import { parseImageRef } from "@bunny.net/config";

const { imageName, imageNamespace, imageTag } = parseImageRef(
  "registry.example.com/myorg/api:v1.2",
);
```

## JSON Schema

The generated JSON Schema lives at `generated/schema.json` and is committed to git. To regenerate after changing Zod schemas:

```bash
bun run generate:schema
```
