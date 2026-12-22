# @bunny.net/ir

The intermediate representation: one versioned document that every front end reads (the CLI, the MCP server, `bunny deploy`, the reference docs), so none of them reads OpenAPI.

```mermaid
flowchart LR
  gen["generator/generate.ts"] -->|"decodes before writing"| json[("src/generated/ir.json")]
  json -->|"decodes on load"| data["@bunny.net/ir/data"]
```

| Import               | Gives                                                                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@bunny.net/ir`      | The Schema (`src/ir.ts`, with its layers in `src/operations.ts` and `src/objects.ts`) and `IR_VERSION`. Loads no document, so the generator can check a new one. |
| `@bunny.net/ir/data` | The generated document, decoded through the Schema (`ir`).                                                                                                       |

Two layers: `operations` (every API call as a command) and `objects` (business objects, with a `deploy` block for those `bunny deploy` manages). An action says what it needs from the machine it runs on in `needs` (`Capability`: `local-files`, `process`, `git`, `browser`, `probe`, `workspace`, `sql`, `web`, `terminal`, `remote`, `vault`), so each interface knows what it can offer; `REMOTE_CAPABILITIES` is what a server can. An action that hands back files to write says where in its result (`writes`), which implies `local-files`. Groups may say where their docs and dashboard listing are, and id brands their dashboard page for one (`bunny open`, `bunny docs`). An action with `link` may link in the directory its result names (`linkIn`). A `records` field is a map of names to small structs (an app's containers), compared by name by deploy. An action may name the key of its result that is the process's exit code (`exitCode`) and say it streamed its output (`streams`). A field may name a saved connection (`connection: { savedBy }`). Bump `IR_VERSION` (now 7) for a breaking change. See "The IR" in [docs/architecture.md](../../docs/architecture.md#the-ir).

`src/generated/ir.json` is written by `pnpm generate`. Never edit it.
