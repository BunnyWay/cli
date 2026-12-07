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

| Schema                  | Type              | Description                                                         |
| ----------------------- | ----------------- | ------------------------------------------------------------------- |
| `BunnyConfigSchema`     | `BunnyConfig`     | The whole file; `app`, `sites`, `scripts` all optional              |
| `AppConfigSchema`       | `AppConfig`       | The `app` block: name, scaling, regions, containers                 |
| `SiteConfigSchema`      | `SiteConfig`      | The `sites` block: `name`, `dir`, `build`                           |
| `ScriptsConfigSchema`   | `ScriptsConfig`   | The `scripts` block, strict: `id`, `name`, `type`, `main`, `engine` |
| `BunnyAppConfigSchema`  | `BunnyAppConfig`  | `BunnyConfigSchema` narrowed to require an `app` block              |
| `ContainerConfigSchema` | `ContainerConfig` | Container: image, env, probes, etc.                                 |
| `EndpointConfigSchema`  | `EndpointConfig`  | CDN or Anycast endpoint                                             |
| `VolumeConfigSchema`    | `VolumeConfig`    | Persistent volume mount                                             |
| `ProbeConfigSchema`     | `ProbeConfig`     | Health check probe (http/tcp/grpc)                                  |

`BunnyConfigSchema` is the permissive root. It carries a `scripts` block without judging it, so the apps and sites commands keep the block when they save and cannot fail on it. `BunnyConfigDocumentSchema` is the root with the strict `scripts` block, and the generated JSON Schema is built from that one (`jsonSchemaText()`; a test compares it with `generated/schema.json`). `BunnyAppConfigSchema` is the root with `app` required, used by the apps commands and the API conversion functions.

`decodeScriptsConfig(text)` reads the `scripts` block from the file's text: `none` when the file has no such block (nothing else of the file is judged then), the typed block, or a list of issues. An issue is a code, a path and what was expected, never a sentence that quotes the file; the caller words it. A file that does not parse whole is refused; `scripts`, `version` or a key inside the block written twice is an issue; and `version` must be one of `KNOWN_VERSIONS`.

`recordScriptId(text, id)` answers the text with `"id": <id>` added as the first key of its `scripts` block, or nothing when that cannot be done (no block, an `id` already there, a text that does not decode, or a `/* comment */` that opens on the block's first line and closes below it). It makes one insertion and runs no formatter: comments, indentation, line ends and a byte-order mark stay as they are. `isRecordingOf(original, edited, id)` is its law as a predicate: the same file, that id, and one inserted run that is the id and nothing else. `recordScriptId` only answers a text that satisfies it. `scripts.name` and `scripts.type` are what `bunny scripts deploy --force` creates a script with when the block has no `id`.

`removeScriptId(text, id)` is the reverse: the text with the `id` of its `scripts` block taken out, or nothing when that cannot be done (the block's `id` is not `id` or it has none, the text does not decode, or a comment sits between the id and the comma that would go with it). It makes one deletion at one place: the property, the comma that goes with it and, when the property has a line to itself, that line. No formatter runs, and the block stays, also when the id was its only key (`"scripts": {}`). It undoes `recordScriptId`: `removeScriptId(recordScriptId(text, id), id)` is `text`. `isRemovalOf(original, edited, id)` is its law as a predicate: the original names that id, the edited text names none, the file's value is the same apart from `scripts.id`, and the two texts differ by one deleted run that is `"id": <id>`, at most one comma and white space. `removeScriptId` only answers a text that satisfies it. `bunny scripts delete` uses it to take a deleted script out of the project's file. Both functions never throw.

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
